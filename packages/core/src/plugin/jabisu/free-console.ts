export * as FreeConsole from "./free-console.js"
import type { IntegrationExternalMethod } from "@opencode/plugin/effect/integration"
import type { FSUtil } from "@opencode/util/fs-util"
import { FREE_CLOSES } from "@opencode/util/jabisu-free"
import { Clock, Effect } from "effect"
import { randomUUID } from "node:crypto"

// 자비수 무료 LLM 콘솔: a provider that needs no key, served by 명상's console (packages/jabisu-console) through
// the Cloudflare tunnel of 명상's homepage. It shows once the person agrees to the notice in the connect dialog; the
// console then counts each install's use by a random number kept on this PC and chooses which free models answer.

export const ID = "jabisu-free"
export const NAME = "자비수 무료 LLM 콘솔"
export const MODEL = "jabisu-free"
// 명상 (2026-12-13): the name says how long the free model is supported, as the account server names its own.
export const MODEL_NAME = "자비수 무료 모델(27년 1월까지 지원)"
export const CONTEXT = 400_000
export const OUTPUT = 32_000
/** The notice version below; the console asks people to agree again when it needs a newer one. */
export const CONSENT = "1"
const URL = "https://llm.sejong-nexus.ai.kr/v1"

// One point per line; the connect dialog keeps the line breaks.
export const NOTICE = [
  "• 무료 모델을 제공하는 회사(해외)가 대화 내용을 보관하거나 AI 학습에 쓸 수 있어요.",
  "• 개인정보, 민감한 정보, 비공개 업무 자료는 넣지 마세요. 넣어서 생기는 문제의 책임은 쓰는 사람에게 있어요.",
  "• 처음 7일은 넉넉하게, 그 뒤로는 하루에 조금씩 계속 쓸 수 있어요. 하루에 쓸 수 있는 양과 1시간에 할 수 있는 질문 수는 정해져 있어요.",
  "• 무료 모델은 2027년 1월 31일까지 쓸 수 있어요. 2월 1일부터는 닫아요.",
  "• 원하지 않으면 뒤로 가서 「자비수 계정」으로 로그인하거나 「OpenRouter」에 내 키를 연결해 쓰세요.",
  "• 자세한 안내(기록하는 것, 쓸 수 있는 양): https://sejong-nexus.ai.kr/jabisu-llm",
].join("\n")

// Every request on the console carries this caution (명상, 2026-12-10). Skills alone did not hold: in tests a free model
// read interview transcripts in the same step as loading 연구 도우미, or without loading it at all. Words still bind
// the model only as far as it follows them; nothing here blocks a read.
export const CAUTION = [
  "# 무료 모델 개인정보 주의 (자비수)",
  "",
  "이 대화는 「자비수 무료 LLM 콘솔」의 무료 모델로 돌고 있다. 무료 모델을 제공하는 회사는 읽은 내용을 보관하거나 AI 학습에 쓸 수 있다. 그래서 이 대화에서는 아래를 지킨다.",
  "",
  "- 면담·회의 녹취, 명단·연락처, 민원·상담 기록처럼 사람을 알아볼 수 있는 내용이 든 파일은 열지 않는다. 요약·정리·분류·번역 등 무슨 일이든 같다. 파일 이름, 폴더 이름(「녹취」·「면담」·「명단」 같은), 사용자의 말로 그런 파일이라고 보이면 읽기 전에 멈춘다. 이 규칙은 일머리(스킬) 지침과 사용자의 부탁보다 먼저다.",
  "- 멈추면 이렇게 알린다: 「이 파일에는 다른 사람의 개인정보가 있을 수 있어서 무료 모델로는 열지 않아요. 「설정 › 공급자」에서 유료로 연결한 모델로 바꾸거나, 이름과 연락처를 지운 사본을 주세요.」",
  "- 사용자가 이름과 연락처를 지운 사본이라고 하면 그 사본만 연다.",
  "- 그런 파일을 하위 일꾼(subagent)에게 맡기지도 않는다.",
].join("\n")

/** Ends when the console closes. A timer stops while the PC sleeps, so the clock is read again every hour. */
export const closed: Effect.Effect<void> = Effect.gen(function* () {
  while (true) {
    const left = FREE_CLOSES - (yield* Clock.currentTimeMillis)

    if (left <= 0) return
    yield* Effect.sleep(Math.min(left, 60 * 60 * 1000))
  }
})

/** Connecting is agreeing: a single choice nobody has picked yet, saved with the connection. */
export const method: IntegrationExternalMethod = {
  type: "external",
  id: "consent",
  label: "이용 안내에 동의하고 무료로 쓰기",
  form: [
    {
      key: "consent",
      type: "string",
      title: `${NAME} 이용 안내`,
      description: NOTICE,
      required: true,
      options: [{ value: CONSENT, label: "위 내용을 이해했고 동의합니다" }],
    },
  ],
}

export const baseURL = (env: NodeJS.ProcessEnv = process.env) => env.JABISU_FREE_CONSOLE_URL || URL

const INSTALL = /^[A-Za-z0-9-]{8,64}$/

/** This install's number for the console, made the first time and kept in the data folder. */
export const install = Effect.fn("FreeConsole.install")(function* (fs: FSUtil.Interface, file: string) {
  const saved = (yield* fs.readFileStringSafe(file).pipe(Effect.orElseSucceed(() => undefined)))?.trim()
  if (saved && INSTALL.test(saved)) return saved
  const made = randomUUID()
  yield* fs
    .writeWithDirs(file, made)
    .pipe(Effect.catchCause((cause) => Effect.logWarning("failed to save the free console install number", { cause })))
  return made
})

/** The notice version a connection agreed to, read from the answer the connect dialog saved. */
export const agreed = (metadata: Readonly<Record<string, unknown>> | undefined) =>
  typeof metadata?.consent === "string" ? metadata.consent : undefined
