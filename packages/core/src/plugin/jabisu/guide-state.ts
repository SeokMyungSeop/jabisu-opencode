export * as GuideState from "./guide-state.js"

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
  /** The model that is answering. */
  readonly model?: Pick<Model.Info, "name" | "capabilities">
  /** The AI services that are connected, by name. */
  readonly providers: readonly string[]
  readonly folders: { readonly received: readonly string[]; readonly saved: readonly string[] }
  readonly schedules: { readonly all: number; readonly paused: number }
}

const listed = (folders: readonly string[]) => folders.join(", ") || "정하지 않음"

const reads = ({ input }: Model.Info["capabilities"]) => {
  const [image, pdf] = ["image", "pdf"].map((kind) => input.some((item) => item.startsWith(kind)))
  if (image && pdf) return "사진과 스캔한 PDF도 볼 수 있다"
  if (image) return "사진은 볼 수 있다. PDF는 안에 든 글자만 읽고, 스캔한 PDF는 못 읽는다"
  return "사진과 스캔한 PDF는 못 본다. 보려면 입력창 아래에서 사진을 볼 수 있는 모델로 바꿔야 한다"
}

export const text = (state: State) =>
  [
    "## 지금 상태",
    "",
    "방금 확인한 것이다. 물은 것에 맞는 줄만 쉬운 말로 답한다.",
    "",
    `- 자비수 버전: ${state.version} (더 새로운 버전이 있는지는 모른다. 설정 → 환경 설정 → 업데이트의 「지금 확인」에서 본다)`,
    ...(state.model ? [`- 이 대화에서 답하는 AI 모델: ${state.model.name}. ${reads(state.model.capabilities)}`] : []),
    `- 연결된 AI 서비스: ${state.providers.join(", ") || "없음"}`,
    `- 업무 비서의 받은 파일 폴더: ${listed(state.folders.received)}`,
    `- 업무 비서의 업무 저장 폴더: ${listed(state.folders.saved)}`,
    `- 만들어 둔 예약: ${state.schedules.all}개${state.schedules.paused ? ` (그 가운데 멈춰 둔 것 ${state.schedules.paused}개)` : ""}`,
    "",
    "다른 설정(「창을 닫아도 뒤에서 기다리기」, 알림과 소리, 대화 연동, 로그인한 계정 등)이 어떻게 되어 있는지는 볼 수 없다. 봐 달라고 하면 볼 수 없다고 하고 어디서 보는지 알려 준다. 알아내려고 자비수의 설정 파일, 기록, 데이터베이스를 뒤지지 않는다.",
  ].join("\n")

export interface Dependencies {
  readonly fs: FSUtil.Interface
  readonly global: Global.Interface
}

export const read = Effect.fn("GuideState.read")(function* (
  ctx: PluginContext,
  deps: Dependencies,
  sessionID: Parameters<PluginContext["session"]["get"]>[0]["sessionID"],
) {
  const session = yield* ctx.session.get({ sessionID }).pipe(Effect.orElseSucceed(() => undefined))
  const models = yield* ctx.model.list().pipe(
    Effect.map((result) => result.data),
    Effect.orElseSucceed(() => []),
  )
  const providers = yield* ctx.provider.list().pipe(
    Effect.map((result) => result.data),
    Effect.orElseSucceed(() => []),
  )
  const { received, saved } = yield* WorkSettings.read(deps)
  const schedules = yield* Effect.sync(() => {
    const store = ScheduleStore.open(deps.global)
    try {
      return (store?.list() ?? []).filter((schedule) => schedule.status !== "done")
    } finally {
      store?.close()
    }
  }).pipe(Effect.catchCause(() => Effect.succeed([])))
  const at = session?.model

  return {
    version: ctx.app.version,
    ...(at ? { model: models.find((model) => model.providerID === at.providerID && model.id === at.id) } : {}),
    // One that is connected but has no model to offer is of no use to the person.
    providers: providers
      .filter((provider) => models.some((model) => model.providerID === provider.id))
      .map((provider) => provider.name),
    folders: { received, saved },
    schedules: {
      all: schedules.length,
      paused: schedules.filter((schedule) => schedule.status === "paused").length,
    },
  } satisfies State
})

/** Tells the state with the manual, each time it is opened. */
export const install = (ctx: PluginContext, deps: Dependencies) =>
  ctx.tool.hook("execute.after", (event) =>
    Effect.gen(function* () {
      if (event.tool !== "skill" || event.status !== "completed") return
      if (!Predicate.isObject(event.input) || event.input.id !== SKILL) return
      const said = text(yield* read(ctx, deps, event.sessionID))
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
