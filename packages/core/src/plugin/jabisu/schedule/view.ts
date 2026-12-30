export * as ScheduleView from "./view.js"

import type { FSUtil } from "@opencode/util/fs-util"
import type { Global } from "@opencode/util/global"
import { Effect, Schema } from "effect"
import path from "path"
import type { Session } from "../../../session.js"
import { SessionSchema } from "../../../session/schema.js"
import { FreeConsole } from "../free-console.js"
import { ScheduleRunner } from "./runner.js"
import { ScheduleStore } from "./store.js"
import { ScheduleTool } from "./tool.js"
import { ScheduleWhen } from "./when.js"

// What the app's 「예약」 window shows and does, over the same file as the tools and the runner.

export class ScheduleError extends Schema.TaggedError<ScheduleError>()("Jabisu.ScheduleError", {
  reason: Schema.String,
}) {}

type Ref = { readonly providerID: string; readonly id: string }

export interface Dependencies {
  readonly fs: FSUtil.Interface
  readonly global: Pick<Global.Interface, "data" | "config">
  readonly sessions: Session.Interface
  /** The model the engine starts a conversation with, for a person who has had none yet. */
  readonly initial?: Effect.Effect<ScheduleStore.Schedule["model"]>
  /** The models that can be used now, which one used last week may not be among. */
  readonly offered?: Effect.Effect<readonly (Ref & { readonly name: string })[]>
  /** What a model and its provider are called, also where it cannot be used now. */
  readonly called?: Effect.Effect<(model: Ref) => { readonly name: string; readonly provider: string } | undefined>
}

/** Runs shown for each schedule. */
const RUNS = 5
/** How many conversations are looked through for the latest of the person's own, and how many times. */
const LOOKED = { limit: 100, pages: 20 }
/** The latest AIs of the person's shown to choose from, since hundreds can be connected. */
const LATEST = 5

const fail = (reason: string) => new ScheduleError({ reason })

const within = <A, E>(deps: Dependencies, body: (store: ScheduleStore.Store) => Effect.Effect<A, E>) =>
  Effect.suspend((): Effect.Effect<A, E | ScheduleError> => {
    const store = ScheduleStore.open(deps.global)
    if (!store) return Effect.fail(fail("예약을 저장할 곳을 열지 못했어요."))
    return body(store).pipe(Effect.ensuring(Effect.sync(() => store.close())))
  })

const month = (now: Date) => new Date(now.getFullYear(), now.getMonth(), 1).getTime()

const key = (item: Ref) => `${item.providerID}/${item.id}`

/** Which AIs may work on a schedule now, and what the person knows each by. */
const known = Effect.fnUntraced(function* (deps: Dependencies) {
  const offered = deps.offered && (yield* deps.offered)
  const called = deps.called && (yield* deps.called)
  const now = offered && new Set(offered.map(key))
  // The app leaves this mark out of the names it shows as well.
  const plain = (name: string) => name.replace("(latest)", "").trim()

  return {
    // The free console is shared by everyone, so nothing may come round on it by itself.
    usable: (item: Ref) => item.providerID !== FreeConsole.ID && (now?.has(key(item)) ?? true),
    name: (item: Ref) => {
      const own = called?.(item)
      if (!own) return ScheduleTool.named(item.id)
      const name = plain(own.name)
      const twin = offered?.some((other) => other.providerID !== item.providerID && plain(other.name) === name)
      return twin ? `${name} (${own.provider})` : name
    },
  }
})

type Known = Effect.Success<ReturnType<typeof known>>

const listed = (deps: Dependencies, store: ScheduleStore.Store, now: Date) =>
  Effect.gen(function* () {
    const all = yield* known(deps)
    const next = yield* model(deps, all)
    return { ...(yield* every(store, now, all)), ...(next ? { model: all.name(next) } : {}) }
  })

const every = (store: ScheduleStore.Store, now: Date, all: Known) =>
  Effect.promise(async () => ({
    spent: store.spent(month(now)),
    schedules: await Promise.all(
      store.list().map(async ({ failures: _, created: __, services, model, ...schedule }) => ({
        ...schedule,
        ...(services.length ? { unasked: services } : {}),
        ...(model ? { model: all.name(model) } : {}),
        says: ScheduleWhen.say(schedule.when, now),
        perDay: ScheduleWhen.perDay(schedule.when),
        spent: store.spent(month(now), schedule.id),
        runs: await Promise.all(
          store
            .runs({ schedule: schedule.id, limit: RUNS })
            .map(async ({ schedule: _, seen: __, directory: ___, kept, ...run }) => ({
              ...run,
              changed: kept ? await ScheduleRunner.changed(kept) : [],
              back: kept ? await ScheduleRunner.back(kept) : false,
            })),
        ),
      })),
    ),
  }))

export const list = (deps: Dependencies) => within(deps, (store) => listed(deps, store, new Date()))

/** So many of the models the person last used, however many conversations their schedules have begun since. */
const latest = Effect.fnUntraced(
  function* (deps: Dependencies, all: Known, most: number) {
    const { limit, pages } = LOOKED
    const found = new Map<string, NonNullable<ScheduleStore.Schedule["model"]>>()
    let page = yield* deps.sessions.list({ parentID: null, limit, order: "desc" })
    for (let looked = 1; ; looked++) {
      for (const { model, metadata } of page.data) {
        // What a schedule's own conversation went on with is not what the person chose.
        if (!model || metadata?.schedule !== undefined || !all.usable(model) || found.has(key(model))) continue
        found.set(key(model), model)
        if (found.size === most) return [...found.values()]
      }
      if (page.data.length < limit || !page.cursor.next || looked === pages) return [...found.values()]
      page = yield* deps.sessions.list({ limit, cursor: page.cursor.next })
    }
  },
  Effect.orElseSucceed(() => []),
)

/** The model a first conversation would start with. */
const first = Effect.fnUntraced(function* (deps: Dependencies, all: Known) {
  const model = deps.initial && (yield* deps.initial)
  return model && all.usable(model) ? model : undefined
})

/** The model for a schedule made outside a conversation unless another is chosen. */
const model = Effect.fnUntraced(function* (deps: Dependencies, all: Known) {
  const [last] = yield* latest(deps, all, 1)
  return last ?? (yield* first(deps, all))
})

/** The AIs to choose from for a schedule, or for a new one: the first is the one it works with unless another is. */
export const models = (deps: Dependencies, id?: string) =>
  within(deps, (store) =>
    Effect.gen(function* () {
      const schedule = id === undefined ? undefined : store.get(id)
      if (id !== undefined && !schedule) return yield* fail("그런 예약이 없어요.")
      const all = yield* known(deps)
      const found = [schedule?.model, ...(yield* latest(deps, all, LATEST)), yield* first(deps, all)]
      return [...new Map(found.flatMap((item) => (item ? [[key(item), item] as const] : []))).values()].map((item) => ({
        providerID: item.providerID,
        id: item.id,
        name: all.name(item),
        usable: all.usable(item),
      }))
    }),
  )

/** The AI the person chose, set as they last talked with it. */
const picked = Effect.fnUntraced(function* (deps: Dependencies, { providerID, id }: Ref) {
  if (providerID === FreeConsole.ID)
    return yield* fail("무료 콘솔로는 일을 예약할 수 없어요. 「쓸 AI」에서 다른 AI를 골라 주세요.")
  const all = yield* known(deps)
  if (!all.usable({ providerID, id }))
    return yield* fail(
      "고른 AI를 지금 쓸 수 없어요. 「쓸 AI」에서 다른 AI를 고르거나, 설정 → 공급자에서 그 AI가 연결돼 있는지 봐 주세요.",
    )
  const used = yield* latest(deps, all, LATEST)
  return used.find((item) => key(item) === key({ providerID, id })) ?? { providerID, id }
})

export const save = (
  deps: Dependencies,
  input: Pick<ScheduleStore.Schedule, "kind" | "name" | "text" | "when" | "directory"> & {
    readonly id?: string
    /** The AI to work with; without it, a new one takes the one last used and a changed one keeps its own. */
    readonly model?: Ref
  },
) =>
  within(deps, (store) =>
    Effect.gen(function* () {
      const now = new Date()
      const old = input.id === undefined ? undefined : store.get(input.id)
      if (input.id !== undefined && !old) return yield* fail("그런 예약이 없어요.")
      // A time that is kept as it was may have passed, as that of a schedule done once has.
      const same = old && JSON.stringify(old.when) === JSON.stringify(input.when)
      const wrong = ScheduleTool.problem(input, now, same)
      if (wrong) return yield* fail(wrong)
      const directory = path.resolve(input.directory)
      if (input.kind === "work" && !(yield* deps.fs.isDir(directory)))
        return yield* fail(`작업실 폴더가 없어요: ${input.directory}`)
      const content = { name: input.name.trim(), text: input.text.trim(), directory }

      if (old) {
        // The one it has stays, though it cannot be used now, since only its name or its time may have been changed.
        const other = input.model && old.model && key(input.model) === key(old.model) ? undefined : input.model
        const chosen = other && old.kind === "work" ? { model: yield* picked(deps, other) } : {}
        store.change(old.id, { ...content, ...(same ? {} : { when: input.when }), ...chosen }, now.getTime())
      } else {
        const own = input.model
          ? picked(deps, input.model)
          : known(deps).pipe(Effect.flatMap((all) => model(deps, all)))
        const chosen = input.kind === "work" ? yield* own : undefined
        if (input.kind === "work" && !chosen)
          return yield* fail(
            "어떤 AI로 할지 정할 수 없어요. 설정 → 공급자에서 AI를 연결하거나, 연결한 AI로 새 대화를 한 번 한 뒤에 다시 해 주세요. (무료 콘솔로는 일을 예약할 수 없어요.)",
          )
        store.add(
          { ...content, kind: input.kind, when: input.when, services: [], ...(chosen ? { model: chosen } : {}) },
          now.getTime(),
        )
      }
      return yield* listed(deps, store, now)
    }),
  )

export const act = (deps: Dependencies, id: string, action: "pause" | "resume" | "now" | "stop" | "remove") =>
  within(deps, (store) =>
    Effect.gen(function* () {
      const now = new Date()
      const schedule = store.get(id)
      if (!schedule) return yield* fail("그런 예약이 없어요.")
      const working = store.runs({ schedule: id, limit: 1 }).some((run) => ScheduleStore.active(run.outcome))
      if (action === "now" && working) return yield* fail("이미 하고 있어요.")
      if (working && (action === "stop" || action === "remove")) store.wish(id, "stop")
      if (action === "remove") store.remove(id)
      if (action === "now") store.wish(id, "now")
      if (action === "pause") store.change(id, { status: "paused" }, now.getTime())
      if (action === "resume" && store.change(id, { status: "active" }, now.getTime())?.status === "done")
        return yield* fail("정한 시간이 이미 지났어요. 「고치기」에서 새 시간을 정해 주세요.")
      return yield* listed(deps, store, now)
    }),
  )

/** Puts back the files a run changed; doing it again brings back what the run made of them. */
export const restore = (deps: Dependencies, id: number) =>
  within(deps, (store) =>
    Effect.gen(function* () {
      const run = store.run(id)
      if (!run?.kept) return yield* fail("남겨 둔 파일이 없어요.")
      const { kept, directory } = run
      return yield* Effect.tryPromise({
        try: () => ScheduleRunner.restore(kept, directory),
        catch: () => fail("파일을 되돌리지 못했어요."),
      })
    }),
  )

/**
 * Asks a run's conversation to go on with what it left undone, now that the person is there to approve it. It does so
 * with the AI its schedule has by now, since the one it began with may be why it failed, unless the person chose one
 * in the conversation itself.
 */
export const resume = (deps: Dependencies, id: number) =>
  within(deps, (store) =>
    Effect.gen(function* () {
      const run = store.run(id)
      if (!run?.session || ScheduleStore.active(run.outcome)) return yield* fail("이어서 할 대화가 없어요.")
      const sessionID = SessionSchema.ID.make(run.session)
      const model = store.get(run.schedule)?.model
      yield* Effect.gen(function* () {
        const chosen = yield* deps.sessions.messages({ sessionID, type: "model-switched", limit: 1 })
        if (model && !chosen.length) yield* deps.sessions.switchModel({ sessionID, model: ScheduleRunner.ref(model) })
        yield* deps.sessions.prompt({
          sessionID,
          text: "이제 제가 앞에 있어요. 못 한 일이나 하다가 멈춘 일을 마저 해 주세요.",
        })
      }).pipe(Effect.mapError(() => fail("그 대화가 없어졌어요.")))
      store.record(id, { outcome: "continued", seen: true })
      return { session: run.session }
    }),
  )

/** What the person should hear of and has not. */
export const news = (deps: Dependencies) =>
  within(deps, (store) =>
    Effect.sync(() =>
      store.news().flatMap((run) => {
        const schedule = store.get(run.schedule)
        if (!schedule) return []
        return [
          {
            schedule: schedule.id,
            name: schedule.name,
            kind: schedule.kind,
            text: schedule.text,
            outcome: run.outcome,
            ...(run.session ? { session: run.session } : {}),
            ...(run.note ? { note: run.note } : {}),
          },
        ]
      }),
    ),
  )
