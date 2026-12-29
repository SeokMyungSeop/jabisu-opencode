export * as ScheduleRunner from "./runner.js"

import type { FSUtil } from "@opencode/util/fs-util"
import type { Global } from "@opencode/util/global"
import { Clock, Effect } from "effect"
import { copyFile, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises"
import path from "path"
import type { Instance } from "../../../instance/service.js"
import { Location } from "../../../location.js"
import { Model } from "../../../model.js"
import { Permission } from "../../../permission.js"
import { Provider } from "../../../provider.js"
import { AbsolutePath } from "../../../schema.js"
import type { Session } from "../../../session.js"
import type { SessionSchema } from "../../../session/schema.js"
import { ScheduleAlone } from "./alone.js"
import { ScheduleStore } from "./store.js"
import { ScheduleWhen } from "./when.js"

// Does what is due while the engine runs. A time that passed while the PC or 자비수 was off is caught up once, late,
// however many were missed. (From OpenCode's own automations, MIT, come that rule, taking a run before doing it so that
// two engines do not both do it, and pausing one whose folder is gone.)

export interface Dependencies {
  readonly fs: FSUtil.Interface
  readonly global: Pick<Global.Interface, "data" | "config">
  readonly sessions: Session.Interface
  readonly instances: Instance.Interface
  /** Shorter in tests. */
  readonly pace?: Partial<typeof PACE>
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

export const PACE = {
  /** How often what is due, and what waits for approval, is looked at. */
  look: 2_000,
  /** How long an approval is waited for before the run goes on without it. */
  wait: 24 * HOUR,
  /** How long a run may work, not counting the time it waited. */
  work: 2 * HOUR,
}

/** Runs that failed in a row before a schedule is paused. */
const FAILURES = 3
/** Runs that work at once. One that waits for approval does not count, so that it holds up no other. */
const TOGETHER = 2
/** A 작업실 larger than this is not kept as a whole before its first command. */
const KEEP = { bytes: 200 * 1024 * 1024, files: 3_000, days: 30 }
const SKIPPED = new Set(["node_modules", ".git", ".jabisu"])

// Asked for from the app or a conversation, to be done at the next look.
const wanted = new Set<string>()
const stopped = new Set<string>()

/** Does a schedule once now, whatever its time. */
export const now = (id: string) => void wanted.add(id)
/** Stops the run a schedule has at work. */
export const stop = (id: string) => void stopped.add(id)

export const folder = (global: Pick<Global.Interface, "data">) => path.join(global.data, "jabisu", "schedule", "kept")

export const run = Effect.fn("ScheduleRunner.run")(function* (deps: Dependencies) {
  const store = ScheduleStore.open(deps.global)
  if (!store) return
  const pace = { ...PACE, ...deps.pace }
  const busy = new Set<string>()
  const working = new Set<number>()

  yield* Effect.addFinalizer(() => Effect.sync(() => store.close()))
  // A run this process's number is on was left by an earlier one that had the same. What it changed can still be put back.
  for (const run of store.abandoned(yield* Clock.currentTimeMillis, (pid) => pid !== process.pid && running(pid))) {
    const kept = path.join(folder(deps.global), String(run.id))
    if (yield* Effect.promise(() => settle(kept, run.directory).catch(() => false))) store.record(run.id, { kept })
  }
  yield* Effect.promise(() => forget(folder(deps.global)))

  const begin = (schedule: ScheduleStore.Schedule, due: number) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis

      if (schedule.kind === "remind") {
        store.record(store.begin(schedule, due, at, "reminded"), { ended: at })
        return
      }
      // The one before is still at it, so this time is passed over.
      if (busy.has(schedule.id)) return
      busy.add(schedule.id)
      yield* Effect.gen(function* () {
        while (working.size >= TOGETHER) yield* Effect.sleep(pace.look)
        yield* work(deps, store, schedule, due, pace, working)
      }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("a schedule's run broke off", { cause })),
        Effect.ensuring(Effect.sync(() => busy.delete(schedule.id))),
        Effect.forkScoped,
      )
    })

  yield* Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis

    for (const id of [...wanted]) {
      wanted.delete(id)
      const schedule = store.get(id)
      if (schedule) yield* begin(schedule, at)
    }
    for (const schedule of store.due(at)) if (store.claim(schedule, at)) yield* begin(schedule, schedule.due!)
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("schedules could not be looked at", { cause })),
    Effect.andThen(Effect.sleep(pace.look)),
    Effect.forever,
  )
})

const running = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Another user's process is there, though this one may not signal it.
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

const work = (
  deps: Dependencies,
  store: ScheduleStore.Store,
  schedule: ScheduleStore.Schedule,
  due: number,
  pace: typeof PACE,
  working: Set<number>,
) =>
  Effect.gen(function* () {
    const run = store.begin(schedule, due, yield* Clock.currentTimeMillis, "running")
    working.add(run)
    yield* carry(deps, store, schedule, run, due, pace, working).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          const ended = yield* Clock.currentTimeMillis
          store.record(run, { outcome: "failed", ended, note: "일을 시작하지 못했거나 뜻밖의 오류로 멈췄어요." })
          store.result(schedule.id, true, FAILURES, `${FAILURES}번 잇달아 실패해서 멈췄어요.`)
          yield* Effect.logWarning("a schedule's run broke off", { cause })
        }),
      ),
      Effect.ensuring(Effect.sync(() => void working.delete(run))),
    )
  })

const carry = Effect.fn("ScheduleRunner.carry")(function* (
  deps: Dependencies,
  store: ScheduleStore.Store,
  schedule: ScheduleStore.Schedule,
  run: number,
  due: number,
  pace: typeof PACE,
  working: Set<number>,
) {
  const started = yield* Clock.currentTimeMillis
  const late =
    started - due > ScheduleStore.LATE
      ? `${ScheduleWhen.sayDate(new Date(due), new Date(started))}에 할 일이었는데, 그때 자비수가 꺼져 있어서 늦게 했어요.`
      : undefined
  stopped.delete(schedule.id)
  const over = (outcome: ScheduleStore.Outcome, note?: string) =>
    Effect.gen(function* () {
      const notes = [note, late].filter((line) => line !== undefined).join("\n")
      store.record(run, { outcome, ended: yield* Clock.currentTimeMillis, note: notes || null! })
      if (outcome !== "stopped")
        store.result(
          schedule.id,
          outcome === "failed",
          FAILURES,
          `${FAILURES}번 잇달아 실패해서 멈췄어요. ${note ?? ""}`.trim(),
        )
    })

  if (!(yield* deps.fs.isDir(schedule.directory))) {
    yield* over("failed", "작업실 폴더가 없어졌어요.")
    return store.pause(schedule.id, `작업실 폴더가 없어졌어요: ${schedule.directory}`)
  }
  const session = yield* deps.sessions.create({
    location: Location.Ref.make({ directory: AbsolutePath.make(schedule.directory) }),
    title: `${schedule.name} · ${ScheduleWhen.sayDate(new Date(started), new Date(started))}`,
    ...(schedule.model
      ? {
          model: Model.Ref.make({
            providerID: Provider.ID.make(schedule.model.providerID),
            id: Model.ID.make(schedule.model.id),
            ...(schedule.model.variant ? { variant: Model.VariantID.make(schedule.model.variant) } : {}),
          }),
        }
      : {}),
    metadata: { schedule: schedule.id },
    // No one is there to answer, and a run that could make schedules could outlive what it was asked.
    permissions: ["question", "schedule_add", "schedule_change"].map((action) => ({
      action,
      resource: "*",
      effect: "deny" as const,
    })),
  })
  store.record(run, { session: session.id })
  const alone: ScheduleAlone.Alone = {
    run,
    directory: schedule.directory,
    sites: new Set(ScheduleAlone.sitesIn(schedule.text)),
    read: new Set(),
    pictures: ScheduleAlone.pictures(schedule.text),
    services: new Set(schedule.services),
    folder: path.join(folder(deps.global), String(run)),
    kept: new Set(),
    whole: false,
    large: false,
  }
  ScheduleAlone.begin(session.id, alone)
  const members = new Set<string>([session.id])

  const watched = Effect.gen(function* () {
    yield* deps.sessions.prompt({ sessionID: session.id, text: schedule.text })
    const waited = { total: 0, since: undefined as number | undefined, refused: [] as string[] }

    const watch = Effect.gen(function* () {
      for (;;) {
        yield* Effect.sleep(pace.look)
        const at = yield* Clock.currentTimeMillis

        if (stopped.delete(schedule.id)) return "사람이 멈췄어요."
        const pending = yield* Permission.Service.use((permission) => permission.list()).pipe(
          deps.instances.provide(session),
          Effect.orElseSucceed(() => []),
        )
        const asked = pending.filter(
          (request) => members.has(request.sessionID) || ScheduleAlone.of(request.sessionID) === alone,
        )

        if (!asked.length) {
          if (waited.since !== undefined) {
            waited.total += at - waited.since
            waited.since = undefined
            working.add(run)
            store.record(run, { outcome: "running", note: null! })
          }
          if (at - started - waited.total > pace.work) return "2시간이 넘어 멈췄어요."
          continue
        }
        if (waited.since === undefined) {
          waited.since = at
          working.delete(run)
          store.record(run, { outcome: "waiting", note: asked.map(said).join("\n") })
        }
        if (at - waited.since < pace.wait) continue
        for (const request of asked) {
          waited.refused.push(said(request))
          yield* Permission.Service.use((permission) =>
            permission.reply({
              requestID: request.id,
              reply: "reject",
              message:
                "사용자가 자리에 없어 허락을 받지 못했다. 이 일은 빼고 나머지를 마친 뒤, 끝에 못 한 일로 적는다.",
            }),
          ).pipe(deps.instances.provide(session), Effect.ignore)
        }
      }
    })
    const cut = yield* Effect.raceFirst(deps.sessions.wait(session.id).pipe(Effect.as(undefined)), watch)

    if (cut) yield* deps.sessions.interrupt(session.id)
    return { cut, refused: waited.refused }
  })
  const result = yield* watched.pipe(
    Effect.ensuring(Effect.sync(() => ScheduleAlone.end(session.id))),
    Effect.catchCause((cause) => Effect.succeed({ cut: undefined, refused: [] as string[], cause })),
  )
  const info = yield* deps.sessions.get(session.id).pipe(Effect.orElseSucceed(() => undefined))
  const helpers = yield* deps.sessions.list({ parentID: session.id, limit: 50 }).pipe(
    Effect.map((page) => page.data),
    Effect.orElseSucceed(() => []),
  )

  store.record(run, { cost: [...(info ? [info] : []), ...helpers].reduce((sum, item) => sum + item.cost, 0) })
  const kept = yield* Effect.promise(() => settle(alone.folder, alone.directory).catch(() => alone.kept.size > 0))
  if (kept) store.record(run, { kept: alone.folder })
  if (!info) return yield* over("stopped", "그 대화가 지워져서 멈췄어요.")
  if (result.cut) return yield* over("stopped", result.cut)
  if ("cause" in result || info.outcome === "failed") return yield* over("failed", yield* reason(deps, session.id))
  if (info.outcome === "interrupted") return yield* over("stopped", "하던 일이 중간에 멈췄어요.")
  const notes = [
    ...(result.refused.length ? [`허락을 못 받아 뺀 일: ${result.refused.join(", ")}`] : []),
    ...(alone.large ? ["작업실이 커서(200MB 넘음) 고치기 전 파일을 남기지 못했어요."] : []),
  ]
  return yield* over(result.refused.length ? "partly" : "done", notes.join("\n") || undefined)
})

const NAMES: Readonly<Record<string, string>> = {
  shell: "명령 실행",
  edit: "파일 고치기",
  webfetch: "인터넷 주소 열기",
  make_image: "그림 만들기",
}

/** What waits for approval: the reason a run asks, or else what is asked. */
const said = (request: Permission.Request) => {
  const what = `${NAMES[request.action] ?? request.action}: ${request.resources.join(", ").slice(0, 160)}`
  return request.message ? `${request.message} (${what})` : what
}

/** What the last answer of a run that failed says went wrong. */
const reason = (deps: Dependencies, session: SessionSchema.ID) =>
  deps.sessions.messages({ sessionID: session, limit: 5, order: "desc" }).pipe(
    Effect.map((messages) => {
      const error = messages.flatMap((message) => ("error" in message && message.error ? [message.error] : []))[0]
      return error ? `오류: ${error.message.slice(0, 300)}` : "일을 끝내지 못했어요."
    }),
    Effect.orElseSucceed(() => "일을 끝내지 못했어요."),
  )

/** Keeps a file of the 작업실 as it is, once in a run. */
export async function keep(alone: ScheduleAlone.Alone, file: string) {
  const relative = ScheduleAlone.within(alone, file)
  if (!relative || alone.kept.has(relative)) return
  alone.kept.add(relative)
  const target = path.join(alone.folder, relative)

  await mkdir(path.dirname(target), { recursive: true })
    .then(() => copyFile(path.join(alone.directory, relative), target))
    // A file that is made anew has nothing to keep.
    .catch(() => undefined)
}

/** Keeps the whole 작업실 before the first command, since what a script changes cannot be told beforehand. */
export async function keepAll(alone: ScheduleAlone.Alone) {
  if (alone.whole) return
  alone.whole = true
  const files: string[] = []
  let bytes = 0
  const walk = async (directory: string): Promise<boolean> => {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name) && !(await walk(file))) return false
        continue
      }
      if (!entry.isFile()) continue
      bytes += (await stat(file).catch(() => undefined))?.size ?? 0
      if (files.push(file) > KEEP.files || bytes > KEEP.bytes) return false
    }
    return true
  }

  if (!(await walk(alone.directory))) return void (alone.large = true)
  for (const file of files) await keep(alone, file)
}

/** Lets go of what was kept in a folder but did not change in the 작업실; whether anything is left. */
export async function settle(kept: string, directory: string) {
  let left = false

  for (const file of await changed(kept)) {
    if (await same(path.join(kept, file), path.join(directory, file))) await rm(path.join(kept, file), { force: true })
    else left = true
  }
  if (!left) await rm(kept, { recursive: true, force: true })
  return left
}

const same = async (one: string, other: string) => {
  const [left, right] = await Promise.all([one, other].map((file) => stat(file).catch(() => undefined)))
  if (!left || !right || left.size !== right.size) return false
  const [then, now] = await Promise.all([readFile(one), readFile(other)]).catch(() => [undefined, undefined])
  return !!then && !!now && then.equals(now)
}

/** The files a run changed that are kept as they were, by their path in the 작업실. */
export async function changed(folder: string): Promise<readonly string[]> {
  const walk = async (directory: string): Promise<string[]> =>
    (
      await Promise.all(
        (await readdir(directory, { withFileTypes: true }).catch(() => [])).map((entry) => {
          const target = path.join(directory, entry.name)
          return entry.isDirectory() ? walk(target) : [target]
        }),
      )
    ).flat()

  return (await walk(folder)).map((file) => path.relative(folder, file)).toSorted()
}

/**
 * Puts the files a run changed back as they were. What they are now is kept in their place, so that doing it again
 * brings back what the run made. Returns the files put back.
 */
export async function restore(kept: string, directory: string) {
  const files = await changed(kept)

  for (const file of files) {
    const [then, now, aside] = [path.join(kept, file), path.join(directory, file), path.join(kept, `${file}.바꾸는중`)]
    await rename(then, aside)
    await copyFile(now, then).catch(() => undefined)
    await mkdir(path.dirname(now), { recursive: true })
    await copyFile(aside, now)
    await rm(aside, { force: true })
  }
  return files
}

/** Clears what was kept longer ago than files are kept for. */
async function forget(root: string) {
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const target = path.join(root, entry.name)
    const info = await stat(target).catch(() => undefined)
    if (info && Date.now() - info.mtimeMs > KEEP.days * 24 * HOUR)
      await rm(target, { recursive: true, force: true }).catch(() => undefined)
  }
}
