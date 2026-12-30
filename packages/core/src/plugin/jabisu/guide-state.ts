export * as GuideState from "./guide-state.js"

import { Message } from "@opencode/ai"
import type { Context as PluginContext } from "@opencode/plugin/effect/plugin"
import type { Model } from "@opencode/schema/model"
import type { FSUtil } from "@opencode/util/fs-util"
import type { Global } from "@opencode/util/global"
import { Effect, Predicate } from "effect"
import { ScheduleStore } from "./schedule/store.js"
import { WorkSettings } from "./work/settings.js"

// What a person's 자비수 is like now, told with the manual when it is opened. Without it a model that was asked which
// version this is or whether something is turned on could only say where to look, or went through the app's own files for
// minutes, where the person's sign-ins are. It costs nothing in conversations that do not open the manual.

export const SKILL = "jabisu-guide"

export interface State {
  readonly version: string
  /** The AI services that are connected, by name; none when they cannot be told, as one of them is answering. */
  readonly providers: readonly string[]
  readonly folders: { readonly received: readonly string[]; readonly saved: readonly string[] }
  /** Nothing when the file that holds them cannot be read. */
  readonly schedules?: { readonly all: number; readonly paused: number }
}

/**
 * Stands in the manual where the model is told. The manual stays in a conversation whose model the person changes, and
 * the next model took the name and the eyes of the one before for its own, also when told that they may have changed. So
 * each request gets the line of the model it goes to.
 */
export const ANSWERING = "- 이 대화에서 답하는 AI 모델: 맨 위 「Your Model」에 적힌 것."

const listed = (folders: readonly string[]) => folders.join(", ") || "정하지 않음"

const SEES = "입력창 아래에서 사진과 PDF를 볼 수 있는 모델(OpenRouter를 연결했으면 Claude Haiku 5.5)로 바꿔야 한다"

const reads = ({ input }: Model.Info["capabilities"]) => {
  const [image, pdf] = ["image", "pdf"].map((kind) => input.some((item) => item.startsWith(kind)))
  if (image && pdf) return "사진과 스캔한 PDF도 볼 수 있다"
  if (image)
    return `사진은 볼 수 있다. 스캔한 PDF는 바로 보지 못하고, 이 PC에 파이썬이 있으면 안에 든 그림을 꺼내서 읽는다(조금 더 걸린다). 바로 보려면 ${SEES}`
  return `사진과 스캔한 PDF는 못 본다. 보려면 ${SEES}`
}

export const answering = (model: Pick<Model.Info, "name" | "capabilities">) =>
  `- 이 대화에서 답하는 AI 모델: ${model.name}. ${reads(model.capabilities)}`

const counted = (schedules: State["schedules"]) => {
  if (!schedules) return "지금은 알 수 없다. 왼쪽 목록의 「예약」에서 본다"
  return `${schedules.all}개${schedules.paused ? ` (그 가운데 멈춰 둔 것 ${schedules.paused}개)` : ""}`
}

export const text = (state: State) =>
  [
    "## 지금 상태",
    "",
    "설명서를 열면서 확인한 것이다. 물은 것에 맞는 줄만 쉬운 말로 답한다. 그 뒤에 폴더나 예약을 바꿨다고 하면 설명서를 다시 열어 새로 확인한다.",
    "",
    `- 자비수 버전: ${state.version} (더 새로운 버전이 있는지는 모른다. 설정 → 환경 설정 → 업데이트의 「지금 확인」에서 본다)`,
    ANSWERING,
    `- 연결된 AI 서비스: ${state.providers.join(", ") || "지금은 알 수 없다. 설정 → 공급자에서 본다"}`,
    `- 업무 비서의 받은 파일 폴더: ${listed(state.folders.received)}`,
    `- 업무 비서의 업무 저장 폴더: ${listed(state.folders.saved)}`,
    "- 두 폴더를 정하고 바꾸는 곳: 설정 → 환경 설정 → 업무 비서",
    `- 만들어 둔 예약: ${counted(state.schedules)}`,
    "",
    "다른 설정(「창을 닫아도 뒤에서 기다리기」, 알림과 소리, 대화 연동, 로그인한 계정 등)이 어떻게 되어 있는지는 볼 수 없다. 봐 달라고 하면 볼 수 없다고 하고 어디서 보는지 알려 준다. 알아내려고 자비수의 설정 파일, 기록, 데이터베이스를 뒤지지 않는다.",
  ].join("\n")

export interface Dependencies {
  readonly fs: FSUtil.Interface
  readonly global: Global.Interface
}

export const read = Effect.fn("GuideState.read")(function* (ctx: PluginContext, deps: Dependencies) {
  const models = yield* ctx.model.list().pipe(
    Effect.map((result) => result.data),
    Effect.orElseSucceed(() => []),
  )
  const providers = yield* ctx.provider.list().pipe(
    Effect.map((result) => result.data),
    Effect.orElseSucceed(() => []),
  )
  const { received, saved } = yield* WorkSettings.read(deps)
  const schedules = yield* Effect.sync(() => scheduled(deps.global)).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("failed to count the schedules for the manual", { cause }).pipe(Effect.as(undefined)),
    ),
  )

  return {
    version: ctx.app.version,
    // One that is connected but has no model to offer is of no use to the person.
    providers: providers
      .filter((provider) => models.some((model) => model.providerID === provider.id))
      .map((provider) => provider.name),
    folders: { received, saved },
    ...(schedules
      ? {
          schedules: {
            all: schedules.length,
            paused: schedules.filter((schedule) => schedule.status === "paused").length,
          },
        }
      : {}),
  } satisfies State
})

/** The schedules still to be done. Opening the file would make one for a person who has none. */
const scheduled = (global: Global.Interface) => {
  if (!ScheduleStore.there(global)) return []
  const store = ScheduleStore.open(global)
  try {
    return store?.list().filter((schedule) => schedule.status !== "done")
  } finally {
    store?.close()
  }
}

/** Whether a message holds the manual with its state. */
const holds = (message: Message) =>
  message.content.some(
    (part) =>
      part.type === "tool-result" &&
      part.result.type === "content" &&
      part.result.value.some((item) => item.type === "text" && item.text.includes(ANSWERING)),
  )

const filled = (message: Message, line: string) =>
  new Message({
    ...message,
    content: message.content.map((part) => {
      if (part.type !== "tool-result" || part.result.type !== "content") return part
      const value = part.result.value.map((item) =>
        item.type === "text" ? { ...item, text: item.text.replace(ANSWERING, () => line) } : item,
      )
      return { ...part, result: { ...part.result, value } }
    }),
  })

/** Tells the state with the manual, each time it is opened, and in it the model of each request. */
export const install = Effect.fn("GuideState.install")(function* (ctx: PluginContext, deps: Dependencies) {
  yield* ctx.tool.hook("execute.after", (event) =>
    Effect.gen(function* () {
      if (event.tool !== "skill" || event.status !== "completed") return
      if (!Predicate.isObject(event.input) || event.input.id !== SKILL) return
      const said = text(yield* read(ctx, deps))
      const { content = [] } = event.result
      event.result = {
        ...event.result,
        content: [
          ...(typeof content === "string" ? [{ type: "text" as const, text: content }] : content),
          { type: "text", text: said },
        ],
      }
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("failed to tell the state with the manual", { cause }))),
  )
  yield* ctx.session.hook("context", (event) =>
    Effect.gen(function* () {
      if (!event.messages.some(holds)) return
      const { data } = yield* ctx.model.list()
      const model = data.find((item) => item.providerID === event.model.providerID && item.id === event.model.id)
      if (!model) return
      const line = answering(model)
      event.messages = event.messages.map((message) => (holds(message) ? filled(message, line) : message))
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("failed to tell the model in the manual", { cause }))),
  )
})
