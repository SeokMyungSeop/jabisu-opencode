export * as ScheduleRunner from "./runner.js"

import type { FSUtil } from "@opencode/util/fs-util"
import type { Global } from "@opencode/util/global"
import { Clock, Effect } from "effect"
import { constants, type Stats } from "node:fs"
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import path from "path"
import type { Instance } from "../../../instance/service.js"
import { Location } from "../../../location.js"
import { Model } from "../../../model.js"
import { Permission } from "../../../permission.js"
import { Provider } from "../../../provider.js"
import { AbsolutePath } from "../../../schema.js"
import type { Session } from "../../../session.js"
import { SessionSchema } from "../../../session/schema.js"
import { JabisuSafety } from "../safety.js"
import { ScheduleAlone } from "./alone.js"
import { ScheduleBrought } from "./brought.js"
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
  /** How long one that was cut short is given to stop. */
  stop: 10_000,
}

/** Runs that failed in a row before a schedule is paused. */
const FAILURES = 3
/** Runs that work at once. One that waits for approval does not count, so that it holds up no other. */
const TOGETHER = 2
/** A 작업실 larger than this is not kept as a whole before its first command. */
const KEEP = { bytes: 200 * 1024 * 1024, files: 3_000, days: 30 }
/** So many files of which nothing is kept are looked at before the first command, which waits for it a second or so. */
const LOOKED = 20_000
/** What a program that has a document open holds beside it, which no one can copy and goes when it is closed. */
const HOLDS = /^(?:~\$|thumbs\.db$)/i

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
  /** Ends the runs of engines that are gone. What they changed can still be put back. */
  const clear = Effect.fnUntraced(function* (alive: (pid: number) => boolean) {
    for (const run of store.abandoned(yield* Clock.currentTimeMillis, alive)) {
      const kept = path.join(folder(deps.global), String(run.id))
      // What the command it was at brought and steers an AI would be followed by the next conversation there.
      yield* Effect.promise(() => ScheduleBrought.recover(kept, run.directory).catch(() => undefined))
      if (!(yield* Effect.promise(() => settle(kept, run.directory).catch(() => false)))) continue
      const aside = yield* Effect.promise(() => ScheduleBrought.told(kept, run.directory))
      const note = [store.run(run.id)?.note, ...aside].filter(Boolean).join("\n")
      store.record(run.id, { kept, ...(aside.length ? { note } : {}) })
    }
  })
  // A run this process's number is on was left by an earlier one that had the same.
  yield* clear((pid) => pid !== process.pid && running(pid))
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
          note: "순서를 기다리는 동안 멈춰서 하지 않았어요.",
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
    // Another engine beside this one may end while this one goes on.
    yield* clear((pid) => pid === process.pid || running(pid))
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

/** The AI of a schedule, as a conversation takes it. */
export const ref = ({ providerID, id, variant }: NonNullable<ScheduleStore.Schedule["model"]>) =>
  Model.Ref.make({
    providerID: Provider.ID.make(providerID),
    id: Model.ID.make(id),
    ...(variant ? { variant: Model.VariantID.make(variant) } : {}),
  })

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
        skipped ? `일하는 동안 시간이 된 ${skipped}번은 건너뛰었어요.` : undefined,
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
    ...(schedule.model ? { model: ref(schedule.model) } : {}),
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
    active: deps.sessions.active,
    began: started,
    sites: new Set(ScheduleAlone.sitesIn(schedule.text)),
    found: new Set(),
    read: new Set(),
    pictures: ScheduleAlone.pictures(schedule.text),
    services: new Set(schedule.services),
    hosts: new Set(ScheduleAlone.hostsIn(schedule.text)),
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
        const active = yield* deps.sessions.active
        yield* Effect.promise(() => ScheduleBrought.cut(alone, active))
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

    if (cut) {
      yield* deps.sessions.interrupt(session.id)
      // What it was at stops a moment later.
      yield* deps.sessions.wait(session.id).pipe(Effect.timeout(pace.stop), Effect.ignore)
    }
    return { cut, refused: waited.refused }
  })
  const result = yield* watched.pipe(
    Effect.ensuring(Effect.promise(() => ScheduleBrought.over(alone).finally(() => ScheduleAlone.end(alone)))),
    Effect.catchCause((cause) => Effect.succeed({ cut: undefined, refused: [] as string[], cause })),
  )
  const info = yield* deps.sessions.get(session.id).pipe(Effect.orElseSucceed(() => undefined))
  const helpers = yield* deps.sessions.list({ parentID: session.id, limit: 50 }).pipe(
    Effect.map((page) => page.data),
    Effect.orElseSucceed(() => []),
  )

  store.record(run, { cost: [...(info ? [info] : []), ...helpers].reduce((sum, item) => sum + item.cost, 0) })
  const aside = yield* Effect.promise(() => ScheduleBrought.told(alone.folder, alone.directory, alone))
  const kept = yield* Effect.promise(() => settle(alone.folder, alone.directory).catch(() => alone.kept.size > 0))
  if (kept) store.record(run, { kept: alone.folder })
  const lost = yield* Effect.promise(() => losses(alone).catch(() => undefined))
  const unkept = [...aside, lost].filter(Boolean).join("\n") || undefined
  if (!info) return yield* over("stopped", "그 대화가 지워져서 멈췄어요.", unkept)
  if (result.cut) return yield* over("stopped", result.cut, unkept)
  if ("cause" in result || info.outcome === "failed")
    return yield* over("failed", yield* reason(deps, session.id), unkept)
  if (info.outcome === "interrupted") return yield* over("stopped", "하던 일이 중간에 멈췄어요.", unkept)
  if (result.refused.length) return yield* over("partly", `허락을 못 받아 뺀 일: ${result.refused.join(", ")}`, unkept)
  // The conversation ends well where the person says no, though what was asked for may not have been made.
  if (yield* declined(deps, session.id))
    return yield* over("partly", "허락하지 않은 곳에서 멈췄어요. 이어서 하려면 대화를 열어 말해 주세요.", unkept)
  return yield* over("done", undefined, unkept)
})

const NAMES: Readonly<Record<string, string>> = {
  shell: "명령 실행",
  edit: "파일 고치기",
  webfetch: "인터넷 주소 열기",
  make_image: "그림 만들기",
  external_directory: "폴더 열기",
  read: "파일 읽기",
  glob: "파일 찾기",
  grep: "파일 속 찾기",
}

/** What waits for approval: the reason a run asks, or else what is asked. */
const said = (request: Permission.Request) => {
  const asked = request.resources.join(", ")
  // The whole of it stands on the card in the conversation; what is cut here has to look cut.
  const what = `${NAMES[request.action] ?? request.action}: ${asked.length > 300 ? `${asked.slice(0, 300)}…` : asked}`
  return request.message ? `${request.message} (${what})` : what
}

/** Whether a run ended where the person did not allow what it was about to do. */
const declined = (deps: Dependencies, session: SessionSchema.ID) =>
  deps.sessions.messages({ sessionID: session, limit: 5, order: "desc" }).pipe(
    Effect.map((messages) => {
      const last = messages.find((message) => message.type === "assistant")
      const part = last?.type === "assistant" ? last.content.at(-1) : undefined
      return part?.type === "tool" && part.state.status === "error" && part.state.error.type === "aborted"
    }),
    Effect.orElseSucceed(() => false),
  )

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
    "정해 둔 AI를 지금 쓸 수 없어요. 먼저 설정 → 공급자에서 AI가 연결돼 있는지 봐 주세요. 연결돼 있는데도 안 되면 「예약」 창에서 이 예약의 「고치기」를 누르고, 「쓸 AI」에서 다른 AI를 고른 뒤 「저장」을 눌러 주세요. 예약이 멈춰 있으면 「다시 시작」도 눌러 주세요.",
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
  if (relative) await once(alone, relative)
}

/** One that comes meanwhile waits for the same, or it would change the file while it is copied. */
function once(alone: ScheduleAlone.Alone, relative: string) {
  // Windows takes names that differ in the size of their letters for one file.
  const key = relative.toLowerCase()
  if (alone.kept.has(key)) return alone.copying?.get(key)
  alone.kept.add(key)
  const copying = (alone.copying ??= new Map())
  const copied = copy(alone, relative, key).finally(() => copying.delete(key))
  copying.set(key, copied)
  return copied
}

const miss = (alone: ScheduleAlone.Alone, name: string, stamp?: string) =>
  void (alone.missed ??= new Map()).set(name.toLowerCase(), { name, stamp })

async function copy(alone: ScheduleAlone.Alone, relative: string, key: string) {
  const [source, target] = [path.join(alone.directory, relative), path.join(alone.folder, WAS, relative)]
  const now = await stamp(source)
  const before = alone.missed?.get(key)
  // A file that is made anew has nothing to keep.
  if (now === undefined || HOLDS.test(path.basename(relative))) return
  if (!(await there(target))) {
    // Once it is no longer what it was when it could not be kept, that is lost, and a later one is not what it was.
    const done =
      (!before || before.stamp === now) &&
      (await mkdir(path.dirname(target), { recursive: true })
        .then(() => copyFile(source, target, constants.COPYFILE_EXCL))
        .then(
          () => true,
          () =>
            rm(target, { force: true }).then(
              () => false,
              () => false,
            ),
        ))
    if (!done) {
      if (!before) miss(alone, relative, now)
      return void alone.kept.delete(key)
    }
  }
  alone.missed?.delete(key)
}

/** How large a file is and when it was written; nothing when it is not there. */
const stamp = (file: string) =>
  stat(file).then(mark, (error: unknown) =>
    error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")
      ? undefined
      : "unknown",
  )
const mark = (info: Stats) => `${info.size}:${info.mtimeMs}`

/**
 * Keeps the whole 작업실 before the first command, since what a script changes cannot be told beforehand. What could not
 * be kept, such as a file another program held for a moment, is tried again before each one after it.
 */
export function keepAll(alone: ScheduleAlone.Alone) {
  // A second command that comes meanwhile waits for the same.
  alone.whole = alone.whole
    ? alone.whole.then(async (large) => {
        for (const { name, stamp } of large ? [] : [...(alone.missed?.values() ?? [])])
          if (stamp) await once(alone, name)
        return large
      })
    : whole(alone).then((large) => (alone.large = large))
  return alone.whole
}

/**
 * Where the files are that were in the 작업실 before a run's first command; nothing when it is too large to keep or
 * a file could not be, since the run would then take that one for its own.
 */
export const before = (alone: ScheduleAlone.Alone) =>
  alone.whole !== undefined && alone.large === undefined && !alone.missed?.size
    ? path.join(alone.folder, WAS)
    : undefined

/** What a program is told of a run, to know a file that was there before it and is not kept. */
export const since = (alone: ScheduleAlone.Alone) => ({
  began: alone.began,
  ...(alone.missed?.size && !alone.large ? { was: path.join(alone.folder, WAS) } : {}),
})

/** Whether a file or a folder of the 작업실 came about in the run, so that nothing is lost with it. */
export async function made(alone: ScheduleAlone.Alone, file: string) {
  await alone.whole
  const [relative, was] = [ScheduleAlone.within(alone, file), before(alone)]
  if (!relative || !was || relative.split(path.sep).some((part) => ScheduleAlone.UNKEPT.has(part.toLowerCase())))
    return false
  return !(await there(path.join(was, relative)))
}

async function whole(alone: ScheduleAlone.Alone) {
  const files: string[] = []
  const loose: string[] = []
  let bytes = 0
  const walk = async (directory: string): Promise<string | undefined> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => undefined)
    if (!entries) miss(alone, path.relative(alone.directory, directory))
    for (const entry of entries ?? []) {
      const file = path.join(directory, entry.name)
      const kind = entry.isDirectory() ? "folder" : entry.isFile() ? "file" : await leads(alone, file)
      if (kind === "out") alone.joined = true
      if (JabisuSafety.steers(path.relative(alone.directory, file))) alone.steers = true
      if (kind === "folder" && ScheduleAlone.UNKEPT.has(entry.name.toLowerCase())) loose.push(file)
      else if (kind === "folder") {
        const large = await walk(file)
        if (large) return large
      }
      if (kind !== "file") continue
      bytes += (await stat(file).catch(() => undefined))?.size ?? 0
      if (files.push(path.relative(alone.directory, file)) > KEEP.files)
        return `작업실에 파일이 ${KEEP.files.toLocaleString("ko-KR")}개가 넘어서`
      if (bytes > KEEP.bytes) return `작업실이 ${KEEP.bytes / 1024 / 1024}MB를 넘어서`
    }
    return undefined
  }
  const large = await walk(alone.directory)
  if (large) return large
  for (const file of files) await once(alone, file)
  alone.loose = { folders: loose, files: await survey(loose) }
  return undefined
}

/**
 * What an entry is that says it is neither a folder nor a file: a way "out" of the 작업실, or nothing to mind, since what
 * it leads to in here is kept by its own name, and a folder no one may look into is gone through by no command either.
 * One that leads nowhere else after all, as a file that is still in the cloud may, is what it is.
 */
async function leads(alone: ScheduleAlone.Alone, file: string) {
  const info = await stat(file).catch(() => undefined)
  if (!info) return "out"
  const [folder, at] = [ScheduleAlone.real(path.dirname(file)), ScheduleAlone.real(file)]
  if (folder && at && at.toLowerCase() === path.join(folder, path.basename(file)).toLowerCase())
    return info.isDirectory() ? "folder" : info.isFile() ? "file" : undefined
  if (ScheduleAlone.within(alone, file)) return undefined
  return info.isDirectory() && !(await readdir(file).catch(() => undefined)) ? undefined : "out"
}

/** The files in folders, folder by folder, and how each is. What is joined to elsewhere is left out. */
async function* each(folders: readonly string[]) {
  const left = [...folders]
  for (let directory = left.pop(); directory !== undefined; directory = left.pop()) {
    const here = directory
    const entries = await readdir(here, { withFileTypes: true }).catch(() => [])
    left.push(...entries.flatMap((entry) => (entry.isDirectory() ? [path.join(here, entry.name)] : [])))
    yield await Promise.all(
      entries.flatMap((entry) => {
        const file = path.join(here, entry.name)
        return entry.isFile()
          ? [
              stat(file).then(
                (info) => ({ file, info }),
                () => undefined,
              ),
            ]
          : []
      }),
    )
  }
}

/** How each file of the folders nothing is kept of is; nothing when they are too many to look at before a command. */
async function survey(folders: readonly string[]) {
  const found = new Map<string, string>()
  for await (const files of each(folders)) {
    for (const item of files) if (item) found.set(item.file, mark(item.info))
    if (found.size > LOOKED) return undefined
  }
  return found
}

/** Looks anew at the folders nothing is kept of, after a command the person let go on. */
export async function look(alone: ScheduleAlone.Alone) {
  if ((await alone.whole) || !alone.loose) return
  alone.loose = { folders: alone.loose.folders, files: await survey(alone.loose.folders) }
  alone.looked = Date.now()
}

/** What a run may have changed that cannot be put back, for the person to read. */
async function losses(alone: ScheduleAlone.Alone) {
  // One that could not be read but is as it was has lost nothing.
  const names = (
    await Promise.all(
      [...(alone.missed?.values() ?? [])].map(async ({ name, stamp: then }) =>
        then !== undefined && (await stamp(path.join(alone.directory, name))) === then ? [] : [name || "작업실"],
      ),
    )
  ).flat()
  const said = [
    alone.large && `${alone.large}, 명령으로 바꾼 파일은 고치기 전 모습을 남기지 못했어요.`,
    names.length
      ? `${names
          .slice(0, 3)
          .map((name) => `「${name}」`)
          .join(", ")}${names.length > 3 ? ` 등 ${names.length}개` : ""}의 고치기 전 모습을 남기지 못했어요.`
      : undefined,
    await strayed(alone),
  ]
  return said.filter(Boolean).join("\n") || undefined
}

/** Says when files changed meanwhile in the folders nothing is kept of. */
async function strayed(alone: ScheduleAlone.Alone) {
  const { folders = [], files } = alone.loose ?? {}
  const began = alone.looked ?? alone.began ?? Infinity
  const gone = new Set(files?.keys())
  const found: string[] = []
  // Git writes this one anew when it is only asked how things are.
  const own = (file: string) => /[\\/]\.git[\\/](?:.+[\\/])?index$/i.test(file)
  const kept = (file: string) => alone.kept.has(path.relative(alone.directory, file).toLowerCase())
  for await (const batch of each(folders))
    for (const item of batch) {
      if (!item) continue
      gone.delete(item.file)
      const { birthtimeMs, ctimeMs } = item.info
      const then = files?.get(item.file)
      // Of too many to look at beforehand, the file itself says when it came about and when it changed.
      // A new one takes the place of nothing, but Git runs what comes to be among its hooks.
      const hook = /[\\/]\.git[\\/]hooks[\\/]/i.test(item.file)
      const touched = files
        ? then === undefined
          ? hook
          : then !== mark(item.info)
        : (hook || birthtimeMs < began) && ctimeMs >= began
      if (touched) found.push(item.file)
    }
  const changed = [...found, ...gone].filter(
    (file) => !own(file) && !kept(file) && !ScheduleBrought.returned(alone, file),
  )
  if (!changed.length) return undefined
  const places = new Set(
    changed
      .flatMap((file) => folders.find((folder) => ScheduleAlone.under(folder, file)) ?? [])
      .map((folder) => path.basename(folder)),
  )
  return `그동안 ${[...places].map((name) => `「${name}」`).join(", ")} 폴더의 파일 ${changed.length}개도 바뀌었는데, 이 폴더는 고치기 전 모습을 남기지 않아 되돌릴 수 없어요.`
}

/** Lets go of what was kept in a folder but did not change in the 작업실; whether anything is left. */
export async function settle(kept: string, directory: string) {
  let left = await there(path.join(kept, ScheduleBrought.ASIDE))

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
  // Windows lets nothing take the place of a file marked as only for reading, so the mark is off for that moment.
  const mode = (await stat(now).catch(() => undefined))?.mode
  const marked = mode !== undefined && !(mode & 0o200)
  if (marked) await Promise.all([chmod(beside, mode), chmod(now, mode | 0o200)])
  await rename(beside, now).catch(async (error: unknown) => {
    await rm(beside, { force: true })
    if (marked) await chmod(now, mode)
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
