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

export interface Dependencies {
  readonly fs: FSUtil.Interface
  readonly global: Pick<Global.Interface, "data" | "config">
  readonly sessions: Session.Interface
  /** The model the engine starts a conversation with, for a person who has had none yet. */
  readonly initial?: Effect.Effect<ScheduleStore.Schedule["model"]>
  /** The models that can be used now, which one used last week may not be among. */
  readonly offered?: Effect.Effect<readonly { readonly providerID: string; readonly id: string }[]>
}

/** Runs shown for each schedule. */
const RUNS = 5
/** How many conversations are looked through for the last one of the person's, and how many times. */
const LOOKED = { limit: 100, pages: 20 }

const fail = (reason: string) => new ScheduleError({ reason })

const within = <A, E>(deps: Dependencies, body: (store: ScheduleStore.Store) => Effect.Effect<A, E>) =>
  Effect.suspend((): Effect.Effect<A, E | ScheduleError> => {
    const store = ScheduleStore.open(deps.global)
    if (!store) return Effect.fail(fail("예약을 저장할 곳을 열지 못했어요."))
    return body(store).pipe(Effect.ensuring(Effect.sync(() => store.close())))
  })

const month = (now: Date) => new Date(now.getFullYear(), now.getMonth(), 1).getTime()

const listed = (deps: Dependencies, store: ScheduleStore.Store, now: Date) =>
  Effect.gen(function* () {
    const next = yield* model(deps)
    return { ...(yield* every(store, now)), ...(next ? { model: ScheduleTool.named(next.id) } : {}) }
  })

const every = (store: ScheduleStore.Store, now: Date) =>
  Effect.promise(async () => ({
    spent: store.spent(month(now)),
    schedules: await Promise.all(
      store.list().map(async ({ failures: _, created: __, services, model, ...schedule }) => ({
        ...schedule,
        ...(services.length ? { unasked: services } : {}),
        ...(model ? { model: ScheduleTool.named(model.id) } : {}),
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

/** The model the person last used, however many conversations their schedules have begun since. */
const chosen = Effect.fnUntraced(function* (deps: Dependencies) {
  const { limit, pages } = LOOKED
  const offered = deps.offered && new Set((yield* deps.offered).map((item) => `${item.providerID}/${item.id}`))
  const usable = (item: { readonly providerID: string; readonly id: string }) =>
    item.providerID !== FreeConsole.ID && (offered?.has(`${item.providerID}/${item.id}`) ?? true)
  let page = yield* deps.sessions.list({ parentID: null, limit, order: "desc" })
  for (let looked = 1; ; looked++) {
    const found = page.data.find(
      // What a schedule's own conversation went on with is not what the person chose.
      (session) => session.model && usable(session.model) && session.metadata?.schedule === undefined,
    )
    if (found || page.data.length < limit || !page.cursor.next || looked === pages) return found?.model
    page = yield* deps.sessions.list({ limit, cursor: page.cursor.next })
  }
})

/**
 * The model for a schedule made outside a conversation: the one last used in one, or else the one a first conversation
 * would start with. The free console may not work on schedules.
 */
const model = (deps: Dependencies) =>
  Effect.gen(function* () {
    const last = yield* chosen(deps).pipe(Effect.orElseSucceed(() => undefined))
    if (last || !deps.initial) return last
    const first = yield* deps.initial
    return first?.providerID === FreeConsole.ID ? undefined : first
  })

export const save = (
  deps: Dependencies,
  input: Pick<ScheduleStore.Schedule, "kind" | "name" | "text" | "when" | "directory"> & { readonly id?: string },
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

      if (old) store.change(old.id, { ...content, ...(same ? {} : { when: input.when }) }, now.getTime())
      else {
        const chosen = input.kind === "work" ? yield* model(deps) : undefined
        if (input.kind === "work" && !chosen)
          return yield* fail(
            "어떤 AI로 할지 정할 수 없어요. 설정 → 공급자에서 AI를 연결하거나, 연결한 AI로 대화를 한 번 한 뒤에 다시 해 주세요. (무료 콘솔로는 일을 예약할 수 없어요.)",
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

/** Asks a run's conversation to go on with what it left undone, now that the person is there to approve it. */
export const resume = (deps: Dependencies, id: number) =>
  within(deps, (store) =>
    Effect.gen(function* () {
      const run = store.run(id)
      if (!run?.session || ScheduleStore.active(run.outcome)) return yield* fail("이어서 할 대화가 없어요.")
      const sessionID = SessionSchema.ID.make(run.session)
      yield* deps.sessions
        .prompt({ sessionID, text: "이제 제가 앞에 있어요. 못 한 일이나 하다가 멈춘 일을 마저 해 주세요." })
        .pipe(Effect.mapError(() => fail("그 대화가 없어졌어요.")))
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
