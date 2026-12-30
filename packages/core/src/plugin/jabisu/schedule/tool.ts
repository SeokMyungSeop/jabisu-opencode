export * as ScheduleTool from "./tool.js"

import { ToolFailure } from "@opencode/ai"
import { Effect, Schema } from "effect"
import path from "path"
import type { Tool } from "../../../tool.js"
import { ScheduleStore } from "./store.js"
import { ScheduleWhen } from "./when.js"

// 「매주 월요일 9시에 …해 줘」: a schedule is made from a conversation, and the person sees when, what and what it costs on a
// card before it is kept. The same store is changed in the app's 「예약」 window.

type Context = Pick<Tool.Context, "sessionID" | "agent" | "messageID" | "id">

type Ref = { readonly providerID: string; readonly id: string }

export interface Dependencies {
  readonly store: () => ScheduleStore.Store | undefined
  readonly directory: string
  /** The model the conversation uses now. */
  readonly model: (context: Context) => Effect.Effect<ScheduleStore.Schedule["model"]>
  /** What the person knows a model by, as the 「예약」 window shows it. */
  readonly title: (model: Ref) => Effect.Effect<string>
  /** A provider whose models may not work on a schedule, with the reason; the free console is shared by everyone. */
  readonly refused: (providerID: string) => string | undefined
  /** Shows the person the card; fails when they do not want it. */
  readonly ask: (action: Action, card: Card, context: Context) => Effect.Effect<void, ToolFailure>
}

/** What the card says, a line for each. */
export interface Card {
  readonly name: string
  readonly kind: ScheduleStore.Kind
  readonly when: string
  readonly first: string
  readonly text: string
  readonly perDay: number
  readonly model?: string
  /** The 작업실 it works in, by its folder's name. */
  readonly room?: string
  readonly services: readonly string[]
}

/**
 * What keeping a schedule, and changing what one does or removing it, are asked under; only a person may answer, whatever
 * else is approved automatically.
 */
export const ACTIONS = ["schedule_add", "schedule_change", "schedule_remove"] as const
export type Action = (typeof ACTIONS)[number]

const NO_STORE = new ToolFailure({ message: "예약을 저장할 곳을 열지 못했어요. (No schedules here.)" })

export const AddInput = Schema.Struct({
  name: Schema.String.annotate({ description: "A short Korean name for the list, such as 받은 문서 표로 정리" }),
  kind: Schema.Literals(["work", "remind"]).annotate({
    description:
      "work: a new conversation does it at that time, at the user's cost each time. remind: only shows `text` as a notification, free",
  }),
  when: ScheduleWhen.When,
  text: Schema.String.annotate({
    description:
      "For work: the whole request as the user would type it into a new conversation, with every detail needed, since that conversation knows nothing of this one (which files or folder, what to make, how to name it), in the user's own plain words and without names of tools or skills, since the user reads it before agreeing. For remind: the words to show",
  }),
  services: Schema.optional(Schema.Array(Schema.String)).annotate({
    description: "MCP servers the request itself asks to use, such as a mail server to send with; leave out otherwise",
  }),
})

export const AddOutput = Schema.Struct({ id: Schema.String, when: Schema.String, next: Schema.String })

export const ListInput = Schema.Struct({})

const Item = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.String,
  when: Schema.String,
  status: Schema.String,
  next: Schema.optional(Schema.String),
  last: Schema.optional(Schema.String),
  // The connected services it uses without asking.
  unasked: Schema.optional(Schema.Array(Schema.String)),
})

export const ListOutput = Schema.Struct({ schedules: Schema.Array(Item) })

export const ChangeInput = Schema.Struct({
  id: Schema.String.annotate({ description: "From schedule_list" }),
  action: Schema.Literals(["pause", "resume", "now", "stop", "remove", "edit"]).annotate({
    description: "now: once now, besides its times. stop: the run at work. edit: with the fields below",
  }),
  name: Schema.optional(Schema.String),
  when: Schema.optional(ScheduleWhen.When),
  text: Schema.optional(Schema.String),
})

export const ChangeOutput = Schema.Struct({ id: Schema.String, status: Schema.String })

export const OUTCOMES = {
  queued: "순서를 기다리는 중",
  running: "하는 중",
  waiting: "허락을 기다리는 중",
  done: "마침",
  partly: "일부만 마침",
  failed: "실패",
  stopped: "멈춤",
  continued: "대화에서 이어 함",
  reminded: "알림",
} satisfies Record<ScheduleStore.Outcome, string>

/** What a schedule does at its time, as the 「예약」 window calls it, and whether that costs anything. */
const DOES = {
  work: "일 시키기(할 때마다 요금이 든다)",
  remind: "알려 주기(요금이 들지 않는다)",
} satisfies Record<ScheduleStore.Kind, string>

/** What a schedule cannot be, for the person to read; `kept` when its time is left as it was. */
export function problem(input: Pick<typeof AddInput.Type, "name" | "text" | "when">, now: Date, kept = false) {
  if (!input.name.trim()) return "이름을 정해 주세요."
  if (!input.text.trim()) return "무엇을 할지 적어 주세요."
  return kept ? undefined : ScheduleWhen.problem(input.when, now)
}

// Said where it is needed and not in what the tools take, which every conversation pays for.
const OTHER_AI =
  "예약에 쓸 AI를 바꿔 달라고 할 때만 알린다: 대화에서는 바꿀 수 없다. 예약을 새로 만들거나 지우지 말고, 왼쪽 목록의 「예약」에서 그 예약의 「고치기」를 누르고 「쓸 AI」를 바꾼 뒤 「저장」을 누르라고 알려 준다."

/**
 * What a person knows an AI by: its name, with its service's where another that can be used has the same one, or its own
 * part of its id where it has no name.
 */
export function title(
  item: Ref,
  own: { readonly name: string; readonly provider: string } | undefined,
  offered: readonly (Ref & { readonly name: string })[] = [],
) {
  if (!own) return item.id.replace(/^.*\//, "")
  // The app leaves this mark out of the names it shows as well.
  const plain = (name: string) => name.replace("(latest)", "").trim()
  const name = plain(own.name)
  const twin = offered.some((other) => other.providerID !== item.providerID && plain(other.name) === name)
  return twin ? `${name} (${own.provider})` : name
}

/** What a person is shown of a schedule before it is kept, changed or removed. */
const cardOf = (
  schedule: Omit<ScheduleStore.Schedule, "id" | "status" | "failures" | "created">,
  now: Date,
  model: string | undefined,
): Card => {
  const next = ScheduleWhen.next(schedule.when, now)
  return {
    name: schedule.name,
    kind: schedule.kind,
    when: ScheduleWhen.say(schedule.when, now),
    first: next ? ScheduleWhen.sayDate(next, now) : "이미 지남",
    text: schedule.text,
    perDay: ScheduleWhen.perDay(schedule.when),
    ...(model ? { model } : {}),
    ...(schedule.kind === "work" ? { room: path.basename(schedule.directory) } : {}),
    services: schedule.services,
  }
}

export function tools(deps: Dependencies) {
  const ask = (action: Action, schedule: Parameters<typeof cardOf>[0], now: Date, context: Context) =>
    Effect.gen(function* () {
      const model = schedule.model && (yield* deps.title(schedule.model))
      yield* deps.ask(action, cardOf(schedule, now, model), context)
    })

  const within = <A>(body: (store: ScheduleStore.Store) => Effect.Effect<A, ToolFailure>) =>
    Effect.suspend(() => {
      const store = deps.store()
      if (!store) return Effect.fail(NO_STORE)
      return body(store).pipe(Effect.ensuring(Effect.sync(() => store.close())))
    })

  const add = {
    name: "schedule_add",
    options: { codemode: false },
    description: [
      "Keep something to be done at a set time: 「매주 월요일 9시에 받은 문서를 표로 정리해 줘」, 「매일 아침 …」, 「내일 3시에 … 알려 줘」. The user sees a card with the time, the request and the cost, and only then is it kept; do not ask in words as well.",
      "A work schedule runs in a new conversation in this 작업실 with the model used now, and may read, search the web, and make and change files there; it asks before deleting, moving or changing files outside. It runs only while 자비수 is on. Closing the window turns 자비수 off, unless the user has turned on 설정 → 환경 설정 → 자비수 바로 부르기 → 「창을 닫아도 뒤에서 기다리기」, which is off at first. Schedules are kept all the same, and what was missed while it was off is done once when it is next opened.",
      "When you have just told the user of a deadline in their paper, you may offer once to remind them of it, and add it with kind remind if they say yes.",
    ].join(" "),
    input: AddInput,
    output: AddOutput,
    execute: (input: typeof AddInput.Type, context?: Context) =>
      Effect.gen(function* () {
        if (!context) return yield* new ToolFailure({ message: "This session cannot keep schedules." })
        const now = new Date()
        const wrong = problem(input, now)
        if (wrong) return yield* new ToolFailure({ message: wrong })
        const model = input.kind === "work" ? yield* deps.model(context) : undefined
        const refused = model && deps.refused(model.providerID)
        if (refused) return yield* new ToolFailure({ message: refused })
        const next = ScheduleWhen.next(input.when, now)
        if (!next) return yield* new ToolFailure({ message: "그 시간은 다시 오지 않아요." })
        const [when, first] = [ScheduleWhen.say(input.when, now), ScheduleWhen.sayDate(next, now)]
        const made = {
          kind: input.kind,
          name: input.name.trim(),
          when: input.when,
          text: input.text.trim(),
          directory: deps.directory,
          ...(model ? { model } : {}),
          services: input.services ?? [],
        }

        yield* ask("schedule_add", made, now, context)

        return yield* within((store) =>
          Effect.sync(() => {
            const schedule = store.add(made, now.getTime())

            return {
              output: { id: schedule.id, when, next: ScheduleWhen.local(next) },
              content: [
                `예약했다: 「${schedule.name}」 ${when}, 처음은 ${first}.`,
                "사용자에게 짧게 알린다: 언제 처음 하는지, 왼쪽 목록의 「예약」에서 보고 고치고 멈출 수 있다는 것, 자비수가 꺼져 있으면 다음에 켰을 때 한 번 한다는 것(창을 닫아도 하게 하려면 설정 → 환경 설정 → 「자비수 바로 부르기」의 「창을 닫아도 뒤에서 기다리기」).",
              ].join("\n"),
            }
          }),
        )
      }),
  }

  const list = {
    name: "schedule_list",
    options: { codemode: false },
    description:
      "List what the user has set to be done at a time, with when each is next due and what came of the last run.",
    input: ListInput,
    output: ListOutput,
    execute: () =>
      within((store) =>
        Effect.sync(() => {
          const now = new Date()
          const schedules = store.list().map((schedule) => {
            const [last] = store.runs({ schedule: schedule.id, limit: 1 })
            return {
              id: schedule.id,
              name: schedule.name,
              kind: schedule.kind,
              when: ScheduleWhen.say(schedule.when, now),
              status: schedule.status,
              ...(schedule.services.length ? { unasked: schedule.services } : {}),
              ...(schedule.due === undefined ? {} : { next: ScheduleWhen.sayDate(new Date(schedule.due), now) }),
              ...(last
                ? {
                    last: `${ScheduleWhen.sayDate(new Date(last.started), now)} ${OUTCOMES[last.outcome]}${last.note ? ` (${last.note})` : ""}`,
                  }
                : {}),
            }
          })

          return {
            output: { schedules },
            content: schedules.length
              ? [
                  ...schedules.map((item) =>
                    [
                      `- 「${item.name}」 (${item.id}) ${item.when}`,
                      DOES[item.kind],
                      item.status === "active" ? `다음: ${item.next}` : item.status === "paused" ? "멈춰 둠" : "끝남",
                      ...(item.last ? [`지난번: ${item.last}`] : []),
                      ...(item.unasked ? [`묻지 않고 쓸 서비스: ${item.unasked.join(", ")}`] : []),
                    ].join(" · "),
                  ),
                  ...(schedules.some((item) => item.kind === "work") ? [OTHER_AI] : []),
                ].join("\n")
              : "예약이 하나도 없다. 어느 작업실에서 만든 것이든 모두 여기에 나온다. 폴더나 대화 저장 파일을 뒤지지 말고, 왼쪽 목록의 「예약」에 저장된 것이 없다고 알린 뒤 무엇을 말하는지 묻는다. 창을 닫거나 PC를 꺼도 예약은 지워지지 않는다.",
          }
        }),
      ),
  }

  const change = {
    name: "schedule_change",
    options: { codemode: false },
    description:
      "Pause, resume, run once now, stop the run at work, edit or remove one of the user's schedules, when they ask for it. The user sees a card before a new text or time is kept and before one is removed; do not ask in words as well. Removing one leaves the conversations and files it made.",
    input: ChangeInput,
    output: ChangeOutput,
    execute: (input: typeof ChangeInput.Type, context?: Context) =>
      within((store) =>
        Effect.gen(function* () {
          const schedule = store.get(input.id)
          if (!schedule) return yield* new ToolFailure({ message: `그런 예약이 없어요: ${input.id}` })
          if (!context) return yield* new ToolFailure({ message: "This session cannot change schedules." })
          const working = store
            .runs({ schedule: schedule.id, limit: 1 })
            .some((run) => ScheduleStore.active(run.outcome))
          const now = new Date()
          const done = (status: string, content: string) => ({ output: { id: schedule.id, status }, content })

          switch (input.action) {
            case "remove":
              yield* ask("schedule_remove", schedule, now, context)
              if (working) store.wish(schedule.id, "stop")
              store.remove(schedule.id)
              return done("removed", `「${schedule.name}」 예약을 지웠다. 만든 대화와 파일은 그대로 있다.`)
            case "stop":
              if (!working) return done(schedule.status, `「${schedule.name}」은(는) 지금 하고 있지 않다.`)
              store.wish(schedule.id, "stop")
              return done(schedule.status, `「${schedule.name}」의 지금 하던 일을 멈춘다. 예약은 그대로다.`)
            case "now":
              if (working) return done(schedule.status, `「${schedule.name}」은(는) 이미 하고 있다.`)
              store.wish(schedule.id, "now")
              return done(schedule.status, `「${schedule.name}」을(를) 새 대화에서 지금 한 번 시작한다.`)
            case "edit": {
              // What it cannot take is dropped from its input, and nothing done would be told as done.
              if (input.name === undefined && input.text === undefined && input.when === undefined)
                return yield* new ToolFailure({ message: `바꿀 이름, 시간, 할 일이 없다. ${OTHER_AI}` })
              const next = {
                name: input.name ?? schedule.name,
                text: input.text ?? schedule.text,
                when: input.when ?? schedule.when,
              }
              const wrong = problem(next, now, input.when === undefined)
              if (wrong) return yield* new ToolFailure({ message: wrong })
              // Another name changes nothing of what is done.
              if (input.text !== undefined || input.when !== undefined)
                yield* ask("schedule_change", { ...schedule, ...next }, now, context)
              const changed = store.change(
                schedule.id,
                {
                  ...(input.name ? { name: input.name.trim() } : {}),
                  ...(input.text ? { text: input.text.trim() } : {}),
                  ...(input.when ? { when: input.when } : {}),
                },
                now.getTime(),
              )!
              return done(changed.status, `「${changed.name}」을(를) 고쳤다: ${ScheduleWhen.say(changed.when, now)}.`)
            }
            default: {
              const changed = store.change(
                schedule.id,
                { status: input.action === "pause" ? "paused" : "active" },
                now.getTime(),
              )!
              return done(
                changed.status,
                changed.status === "active"
                  ? `「${changed.name}」을(를) 다시 시작했다. 다음은 ${ScheduleWhen.sayDate(new Date(changed.due!), now)}.`
                  : changed.status === "paused"
                    ? `「${changed.name}」을(를) 멈춰 두었다.`
                    : `「${changed.name}」의 시간은 이미 지나서 다시 시작할 수 없다. 새 시간을 정해야 한다.`,
              )
            }
          }
        }),
      ),
  }

  return { add, list, change }
}
