export * as ScheduleRunner from "./runner.js"

import type { FSUtil } from "@opencode/util/fs-util"
import type { Global } from "@opencode/util/global"
import { Clock, Effect } from "effect"
import { constants } from "node:fs"
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import path from "path"
import type { Instance } from "../../../instance/service.js"
import { Location } from "../../../location.js"
import { Model } from "../../../model.js"
import { Permission } from "../../../permission.js"
import { Provider } from "../../../provider.js"
import { AbsolutePath } from "../../../schema.js"
import type { Session } from "../../../session.js"
import { SessionSchema } from "../../../session/schema.js"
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

export const folder = (global: Pick<Global.Interface, "data">) => path.join(global.data, "jabisu", "schedule", "kept")

export const run = Effect.fn("ScheduleRunner.run")(function* (deps: Dependencies) {
  const pace = { ...PACE, ...deps.pace }
  // Most people, and every engine that lives for one command, have no schedules: nothing is made or held open for them.
  while (!ScheduleStore.there(deps.global)) yield* Effect.sleep(pace.look)
  const store = ScheduleStore.open(deps.global)
  if (!store) return
  // The schedules that have a run, and the 작업실 of each run at work.
  const busy = new Set<string>()
  const working = new Map<number, string>()
  // The times that came while the run before was still at it.
  const missed = new Map<string, number>()

  yield* Effect.addFinalizer(() => Effect.sync(() => store.close()))
  // A run this process's number is on was left by an earlier one that had the same. What it changed can still be put back.
  for (const run of store.abandoned(yield* Clock.currentTimeMillis, (pid) => pid !== process.pid && running(pid))) {
    const kept = path.join(folder(deps.global), String(run.id))
    if (yield* Effect.promise(() => settle(kept, run.directory).catch(() => false))) store.record(run.id, { kept })
  }
  yield* Effect.promise(() => forget(folder(deps.global)))

  /** Waits until a run may begin, and returns its schedule as it is by then; nothing when it is no longer to be done. */
  const turn = Effect.fnUntraced(function* (id: string, run: number, asked: boolean) {
    for (;;) {
      const at = yield* Clock.currentTimeMillis
      const schedule = store.get(id)
      // One that was removed took its runs with it.
      if (!schedule) return undefined
      if (store.grant(id, "stop") || (!asked && schedule.status === "paused")) {
        store.record(run, {
          outcome: "stopped",
          ended: at,
          note: "차례를 기다리는 동안 멈춰서 하지 않았어요.",
          seen: true,
        })
        return undefined
      }
      // Two at once in one 작업실 could not be told apart afterwards.
      const place = schedule.directory.toLowerCase()
      if (working.size < TOGETHER && ![...working.values()].includes(place)) return schedule
      yield* Effect.sleep(pace.look)
    }
  })

  const begin = (schedule: ScheduleStore.Schedule, due: number, asked = false) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis

      if (schedule.kind === "remind") {
        store.record(store.begin(schedule, due, at, "reminded"), {
          ended: at,
          note: late(due, at, "알릴 것이었는데, 그때 자비수가 꺼져 있어서 지금 알려요."),
        })
        return
      }
      if (busy.has(schedule.id)) {
        if (!asked) missed.set(schedule.id, (missed.get(schedule.id) ?? 0) + 1)
        return
      }
      busy.add(schedule.id)
      store.grant(schedule.id, "stop")
      const run = store.begin(schedule, due, at, "queued")
      yield* turn(schedule.id, run, asked).pipe(
        Effect.flatMap((current) =>
          current ? work(deps, store, current, run, due, pace, working, missed) : Effect.void,
        ),
        Effect.catchCause((cause) => Effect.logWarning("a schedule's run broke off", { cause })),
        Effect.ensuring(
          Effect.sync(() => {
            busy.delete(schedule.id)
            missed.delete(schedule.id)
          }),
        ),
        Effect.forkScoped,
      )
    })

  yield* Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis

    for (const id of store.wanted()) {
      if (!store.grant(id, "now")) continue
      const schedule = store.get(id)
      if (schedule) yield* begin(schedule, at, true)
    }
    for (const schedule of store.due(at)) if (store.claim(schedule, at)) yield* begin(schedule, schedule.due!)
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("schedules could not be looked at", { cause })),
    Effect.andThen(Effect.sleep(pace.look)),
    Effect.forever,
  )
})

/** That something is done long after its time, for the person to read; nothing when it is not. */
const late = (due: number, at: number, what: string) =>
  at - due > ScheduleStore.LATE ? `${ScheduleWhen.sayDate(new Date(due), new Date(at))}에 ${what}` : undefined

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
  run: number,
  due: number,
  pace: typeof PACE,
  working: Map<number, string>,
  missed: ReadonlyMap<string, number>,
) =>
  Effect.gen(function* () {
    store.record(run, { outcome: "running", started: yield* Clock.currentTimeMillis, directory: schedule.directory })
    working.set(run, schedule.directory.toLowerCase())
    yield* carry(deps, store, schedule, run, due, pace, working, missed).pipe(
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
  working: Map<number, string>,
  missed: ReadonlyMap<string, number>,
) {
  const started = yield* Clock.currentTimeMillis
  const place = schedule.directory.toLowerCase()
  const over = (outcome: ScheduleStore.Outcome, ...notes: readonly (string | undefined)[]) =>
    Effect.gen(function* () {
      const skipped = missed.get(schedule.id)
      const said = [
        ...notes,
        late(due, started, "할 일이었는데, 그때 자비수가 꺼져 있어서 늦게 했어요."),
        skipped ? `하는 동안 온 차례 ${skipped}번은 건너뛰었어요.` : undefined,
      ].filter((line) => line !== undefined)
      store.record(run, { outcome, ended: yield* Clock.currentTimeMillis, note: said.join("\n") || null! })
      if (outcome !== "stopped")
        store.result(
          schedule.id,
          outcome === "failed",
          FAILURES,
          `${FAILURES}번 잇달아 실패해서 멈췄어요. ${notes[0] ?? ""}`.trim(),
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
    found: new Set(),
    read: new Set(),
    pictures: ScheduleAlone.pictures(schedule.text),
    services: new Set(schedule.services),
    folder: path.join(folder(deps.global), String(run)),
    kept: new Set(),
  }
  ScheduleAlone.begin(session.id, alone)
  // What a helper does is a part of it, and its conversation goes on when the helper is done.
  const settled = Effect.gen(function* () {
    for (;;) {
      yield* deps.sessions.wait(session.id)
      const at = yield* deps.sessions.active
      const helper = ScheduleAlone.members(alone).find((id) => at.has(SessionSchema.ID.make(id)))
      if (helper === undefined) return undefined
      yield* deps.sessions.wait(SessionSchema.ID.make(helper)).pipe(Effect.ignore)
      yield* Effect.sleep(pace.look)
    }
  })

  const watched = Effect.gen(function* () {
    yield* deps.sessions.prompt({ sessionID: session.id, text: schedule.text })
    const waited = { total: 0, since: undefined as number | undefined, refused: [] as string[] }

    const watch = Effect.gen(function* () {
      for (;;) {
        yield* Effect.sleep(pace.look)
        const at = yield* Clock.currentTimeMillis

        if (store.grant(schedule.id, "stop")) return "사람이 멈췄어요."
        const pending = yield* Permission.Service.use((permission) => permission.list()).pipe(
          deps.instances.provide(session),
          Effect.orElseSucceed(() => []),
        )
        const asked = pending.filter((request) => ScheduleAlone.of(request.sessionID) === alone)

        if (!asked.length) {
          if (waited.since !== undefined) {
            waited.total += at - waited.since
            waited.since = undefined
            working.set(run, place)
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
    const cut = yield* Effect.raceFirst(settled, watch)

    if (cut) yield* deps.sessions.interrupt(session.id)
    return { cut, refused: waited.refused }
  })
  const result = yield* watched.pipe(
    Effect.ensuring(Effect.sync(() => ScheduleAlone.end(alone))),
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
  const unkept = alone.large && `${alone.large}, 명령으로 바꾼 파일은 고치기 전 모습을 남기지 못했어요.`
  if (!info) return yield* over("stopped", "그 대화가 지워져서 멈췄어요.", unkept)
  if (result.cut) return yield* over("stopped", result.cut, unkept)
  if ("cause" in result || info.outcome === "failed")
    return yield* over("failed", yield* reason(deps, session.id), unkept)
  if (info.outcome === "interrupted") return yield* over("stopped", "하던 일이 중간에 멈췄어요.", unkept)
  return yield* over(
    result.refused.length ? "partly" : "done",
    result.refused.length ? `허락을 못 받아 뺀 일: ${result.refused.join(", ")}` : undefined,
    unkept,
  )
})

const NAMES: Readonly<Record<string, string>> = {
  shell: "명령 실행",
  edit: "파일 고치기",
  webfetch: "인터넷 주소 열기",
  make_image: "그림 만들기",
}

/** What waits for approval: the reason a run asks, or else what is asked. */
const said = (request: Permission.Request) => {
  const asked = request.resources.join(", ")
  // The whole of it stands on the card in the conversation; what is cut here has to look cut.
  const what = `${NAMES[request.action] ?? request.action}: ${asked.length > 300 ? `${asked.slice(0, 300)}…` : asked}`
  return request.message ? `${request.message} (${what})` : what
}

/** What the last answer of a run that failed says went wrong. */
const reason = (deps: Dependencies, session: SessionSchema.ID) =>
  deps.sessions.messages({ sessionID: session, limit: 5, order: "desc" }).pipe(
    Effect.map((messages) => {
      const error = messages.flatMap((message) => ("error" in message && message.error ? [message.error] : []))[0]
      return error ? explained(error) : "일을 끝내지 못했어요."
    }),
    Effect.orElseSucceed(() => "일을 끝내지 못했어요."),
  )

// What the providers say when they turn a request away, by what the person can do about it.
const TROUBLES: readonly [RegExp, string][] = [
  [
    /model (?:unavailable|not found)|no endpoints found|not a valid model|does not exist/i,
    "정해 둔 AI 모델을 지금 쓸 수 없어요. 다른 모델로 예약을 새로 만들어 주세요.",
  ],
  [
    /insufficient|credits?\b|quota|limit exceeded|\b402\b/i,
    "AI를 쓰는 돈(크레딧)이나 한도를 다 썼어요. 충전하거나 한도를 늘려 주세요.",
  ],
  [
    /unauthor|invalid.{0,12}key|user not found|\b401\b/i,
    "AI 연결 키가 맞지 않아요. 설정 → 공급자에서 다시 연결해 주세요.",
  ],
  [/rate.?limit|too many requests|\b429\b/i, "AI 회사가 요청이 많다고 잠시 막았어요."],
  [/fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|socket/i, "인터넷이 끊겼거나 AI 회사에 닿지 못했어요."],
]

const explained = (error: { readonly message: string }) => {
  const known = TROUBLES.find(([pattern]) => pattern.test(error.message))
  return known ? `${known[1]} (${error.message.slice(0, 120)})` : `오류: ${error.message.slice(0, 300)}`
}

// What a run changed is kept in a folder of its own: the files as they were in `was`, never written over, and once they
// are put back, what the run had made of them in `made`. Anything that would take the place of either goes to `older`.
const WAS = "was"
const MADE = "made"
const OLDER = "older"
/** Lists the files that are back as they were. */
const BACK = "back.json"

/** Keeps a file of the 작업실 as it is, once in a run. */
export async function keep(alone: ScheduleAlone.Alone, file: string) {
  const relative = ScheduleAlone.within(alone, file)
  // Windows takes names that differ in the size of their letters for one file.
  if (!relative || alone.kept.has(relative.toLowerCase())) return
  alone.kept.add(relative.toLowerCase())
  const target = path.join(alone.folder, WAS, relative)

  const source = path.join(alone.directory, relative)
  await mkdir(path.dirname(target), { recursive: true })
    .then(() => copyFile(source, target, constants.COPYFILE_EXCL))
    // A file that is made anew has nothing to keep. One that is there and cannot be read is not the run's own.
    .catch(async () => {
      if (!(await there(target)) && (await there(source))) alone.missed = true
    })
}

/** Keeps the whole 작업실 before the first command, since what a script changes cannot be told beforehand. */
export function keepAll(alone: ScheduleAlone.Alone) {
  // A second command that comes meanwhile waits for the same.
  alone.whole ??= whole(alone).then((large) => (alone.large = large))
  return alone.whole
}

/**
 * Where the files are that were in the 작업실 before a run's first command; nothing when it is too large to keep or
 * a file could not be, since the run would then take that one for its own.
 */
export const before = (alone: ScheduleAlone.Alone) =>
  alone.whole !== undefined && alone.large === undefined && !alone.missed ? path.join(alone.folder, WAS) : undefined

/** Whether a file or a folder of the 작업실 came about in the run, so that nothing is lost with it. */
export async function made(alone: ScheduleAlone.Alone, file: string) {
  await alone.whole
  const [relative, was] = [ScheduleAlone.within(alone, file), before(alone)]
  if (!relative || !was || relative.split(path.sep).some((part) => SKIPPED.has(part))) return false
  return !(await there(path.join(was, relative)))
}

async function whole(alone: ScheduleAlone.Alone) {
  const files: string[] = []
  let bytes = 0
  const walk = async (directory: string): Promise<string | undefined> => {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        const large = SKIPPED.has(entry.name) ? undefined : await walk(file)
        if (large) return large
        continue
      }
      if (!entry.isFile()) continue
      bytes += (await stat(file).catch(() => undefined))?.size ?? 0
      if (files.push(file) > KEEP.files) return `작업실에 파일이 ${KEEP.files.toLocaleString("ko-KR")}개가 넘어서`
      if (bytes > KEEP.bytes) return `작업실이 ${KEEP.bytes / 1024 / 1024}MB를 넘어서`
    }
    return undefined
  }
  const large = await walk(alone.directory)
  if (large) return large
  for (const file of files) await keep(alone, file)
  return undefined
}

/** Lets go of what was kept in a folder but did not change in the 작업실; whether anything is left. */
export async function settle(kept: string, directory: string) {
  let left = false

  for (const file of await changed(kept)) {
    const was = path.join(kept, WAS, file)
    if (await same(was, path.join(directory, file))) await rm(was, { force: true })
    else left = true
  }
  if (!left) await rm(kept, { recursive: true, force: true })
  return left
}

const there = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  )

const same = async (one: string, other: string) => {
  const [left, right] = await Promise.all([one, other].map((file) => stat(file).catch(() => undefined)))
  if (!left || !right || left.size !== right.size) return false
  const [then, now] = await Promise.all([readFile(one), readFile(other)]).catch(() => [undefined, undefined])
  return !!then && !!now && then.equals(now)
}

/** The files a run changed that are kept as they were, by their path in the 작업실. */
export async function changed(kept: string): Promise<readonly string[]> {
  const root = path.join(kept, WAS)
  const walk = async (directory: string): Promise<string[]> =>
    (
      await Promise.all(
        (await readdir(directory, { withFileTypes: true }).catch(() => [])).map((entry) => {
          const target = path.join(directory, entry.name)
          return entry.isDirectory() ? walk(target) : [target]
        }),
      )
    ).flat()

  return (await walk(root)).map((file) => path.relative(root, file)).toSorted()
}

const returned = (kept: string): Promise<Set<string>> =>
  readFile(path.join(kept, BACK), "utf8").then(
    (text) => new Set(JSON.parse(text) as string[]),
    () => new Set(),
  )

/** Whether all a run changed is back as it was. */
export async function back(kept: string) {
  const [files, done] = await Promise.all([changed(kept), returned(kept)])
  return files.length > 0 && files.every((file) => done.has(file))
}

/**
 * Puts the files a run changed back as they were, or, once all are, what the run made of them. One that another program
 * holds open is left as it is and named in `left`: doing it again does only those.
 */
export async function restore(kept: string, directory: string) {
  const files = await changed(kept)
  const done = await returned(kept)
  const again = files.length > 0 && files.every((file) => done.has(file))
  const result = { files: [] as string[], left: [] as string[], again }

  for (const file of files) {
    if (!again && done.has(file)) continue
    if (
      !(await exchange(kept, directory, file, again).then(
        () => true,
        () => false,
      ))
    ) {
      result.left.push(file)
      continue
    }
    if (again) done.delete(file)
    else done.add(file)
    await writeFile(path.join(kept, BACK), JSON.stringify([...done]))
    result.files.push(file)
  }
  return result
}

async function exchange(kept: string, directory: string, file: string, again: boolean) {
  const now = path.join(directory, file)
  const [from, into] = again ? [MADE, WAS] : [WAS, MADE]
  // The run had deleted it. It is not deleted again.
  if (again && !(await there(path.join(kept, MADE, file)))) return

  if ((await there(now)) && !(await same(now, path.join(kept, into, file)))) {
    const slot = path.join(kept, into, file)
    if (await there(slot)) {
      const aside = path.join(kept, OLDER, `${Date.now()}-${into}`, file)
      await mkdir(path.dirname(aside), { recursive: true })
      await rename(slot, aside)
    }
    await mkdir(path.dirname(slot), { recursive: true })
    await copyFile(now, slot)
  }
  // Beside it first, then in its place at once: a file held open stays as it is and never half written.
  const beside = `${now}.자비수-되돌리기`
  await mkdir(path.dirname(now), { recursive: true })
  await copyFile(path.join(kept, from, file), beside)
  await rename(beside, now).catch(async (error: unknown) => {
    await rm(beside, { force: true })
    throw error
  })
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
