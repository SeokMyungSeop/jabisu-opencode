import { expect } from "bun:test"
import { GuideState } from "@opencode/core/plugin/jabisu/guide-state"
import { ScheduleStore } from "@opencode/core/plugin/jabisu/schedule/store"
import { WorkSettings } from "@opencode/core/plugin/jabisu/work/settings"
import { Message } from "@opencode/ai"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import type { ToolHooks } from "@opencode/plugin/effect/tool"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect } from "effect"
import fs from "fs/promises"
import path from "path"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { host } from "./host"

const it = testEffect(LayerNode.compile(FSUtil.node))

type After = (event: ToolHooks["execute.after"]) => Effect.Effect<void>
type Asked = (event: SessionHooks["context"]) => Effect.Effect<void>

const FLASH = "deepseek/deepseek-v4.1-flash"
const HAIKU = "anthropic/claude-haiku-5.5"
const model = (id: string, name: string, input: readonly string[]) => ({
  providerID: "openrouter",
  id,
  name,
  capabilities: { tools: true, input, output: ["text"] },
})
const MODELS = Effect.succeed({
  location: undefined,
  data: [
    model(FLASH, "DeepSeek V4.1 Flash", ["text", "image"]),
    model(HAIKU, "Claude Haiku 5.5", ["text", "image", "pdf"]),
    model("words", "글만 읽는 모델", ["text"]),
  ],
})

/** What the manual comes with for a person, told by the hooks of the engine's tools and requests. */
const setup = Effect.fnUntraced(function* (models: Effect.Effect<unknown, Error> = MODELS) {
  const home = (yield* tmpdirScoped()).path
  const global = Global.make({ home, data: path.join(home, "data"), config: path.join(home, "config") })
  const files = yield* FSUtil.Service
  const after: After[] = []
  const asked: Asked[] = []
  // SAFETY: the state asks for these lists, and nothing else of the engine.
  const parts = {
    app: { name: "jabisu", version: "1.7.1", channel: "jabisu" },
    session: { hook: (_: string, hook: Asked) => Effect.sync(() => void asked.push(hook)) },
    model: { list: () => models },
    provider: {
      list: () =>
        Effect.succeed({
          location: undefined,
          data: [
            { id: "openrouter", name: "OpenRouter" },
            { id: "idle", name: "쓸 모델이 없는 곳" },
          ],
        }),
    },
    tool: { hook: (_: string, hook: After) => Effect.sync(() => void after.push(hook)) },
  } as unknown as Parameters<typeof host>[0]
  yield* GuideState.install(host(parts), { fs: files, global })

  const open = Effect.fnUntraced(function* (tool: string = "skill", id: string = GuideState.SKILL) {
    const event = { tool, status: "completed", input: { id }, result: { content: "설명서 본문" } }
    for (const hook of after) yield* hook(event as unknown as ToolHooks["execute.after"])
    return event.result.content as string | readonly { readonly type: "text"; readonly text: string }[]
  })
  /** What a request to a model holds of a conversation in which the manual was opened before. */
  const request = Effect.fnUntraced(function* (id: string, content: Effect.Success<ReturnType<typeof open>>) {
    const messages = [
      Message.user("자비수 버전 뭐야?"),
      Message.tool({ id: "call", name: "skill", result: { type: "content", value: content } }),
    ]
    const event = { model: { providerID: "openrouter", id }, messages }
    for (const hook of asked) yield* hook(event as unknown as SessionHooks["context"])
    expect(event.messages[0]).toBe(messages[0]!)
    return JSON.stringify(event.messages[1])
  })
  return { global, open, request }
})

it.live("tells with the manual what this person's 자비수 is like", () =>
  Effect.gen(function* () {
    const { global, open } = yield* setup()
    yield* Effect.promise(async () => {
      await fs.mkdir(path.dirname(WorkSettings.file(global)), { recursive: true })
      await fs.writeFile(WorkSettings.file(global), JSON.stringify({ received: ["D:\\받은 파일"], saved: [] }))
    })
    const store = ScheduleStore.open(global)!
    const when = { type: "days", days: ["월"], times: ["09:00"] } as const
    // More at work than stopped, or it could be told of the others and no one would notice.
    const [kept, , , over] = ["일지", "브리핑", "주간 보고", "한 번 하고 끝난 것"].map((name) =>
      store.add({ name, kind: "work", when, text: "써 줘", directory: global.home, services: [] }, Date.now()),
    )
    store.change(kept!.id, { status: "paused" }, Date.now())
    store.change(over!.id, { status: "done" }, Date.now())
    store.close()

    const content = yield* open()
    expect(content).toHaveLength(2)
    const [manual, state] = [...content].map((part) => (typeof part === "string" ? part : part.text))
    expect(manual).toBe("설명서 본문")
    expect(state).toContain("자비수 버전: 1.7.1")
    expect(state).toContain("연결된 AI 서비스: OpenRouter\n")
    expect(state).toContain("받은 파일 폴더: D:\\받은 파일\n")
    expect(state).toContain("업무 저장 폴더: 정하지 않음\n")
    expect(state).toContain("두 폴더를 정하고 바꾸는 곳: 설정 → 환경 설정 → 업무 비서\n")
    expect(state).toContain("만들어 둔 예약: 3개 (그 가운데 멈춰 둔 것 1개)")
    expect(state).toContain("데이터베이스를 뒤지지 않는다")

    // It comes with nothing else, so other conversations cost no more.
    expect(yield* open("skill", "hwpx")).toBe("설명서 본문")
    expect(yield* open("read", GuideState.SKILL)).toBe("설명서 본문")
  }),
)

it.live("tells the model that each request goes to, also when the manual was opened with another one", () =>
  Effect.gen(function* () {
    const { open, request } = yield* setup()
    const manual = yield* open()
    const haiku = yield* request(HAIKU, manual)
    expect(haiku).toContain("AI 모델: Claude Haiku 5.5. 사진과 스캔한 PDF도 볼 수 있다")
    const flash = yield* request(FLASH, manual)
    expect(flash).toContain("AI 모델: DeepSeek V4.1 Flash. 사진은 볼 수 있다. 스캔한 PDF는 바로 보지 못하고")
    expect(flash).not.toContain("Haiku 5.5. ")
    expect(yield* request("words", manual)).toContain("글만 읽는 모델. 사진과 스캔한 PDF는 못 본다")
    // One that is on no list is still known by the name every request begins with.
    expect(yield* request("unlisted", manual)).toContain("「Your Model」에 적힌 것")
  }),
)

it.live("opens the manual also when the state cannot be told, and does not take what it cannot read for none", () =>
  Effect.gen(function* () {
    expect(yield* (yield* setup(Effect.die("no models"))).open()).toBe("설명서 본문")

    const { global, open } = yield* setup(Effect.fail(new Error("no models")))
    const state = Effect.map(open(), (content) => JSON.stringify(content))
    const none = yield* state
    expect(none).toContain("연결된 AI 서비스: 지금은 알 수 없다")
    expect(none).toContain("만들어 둔 예약: 0개")
    // A person who has no schedules gets no file for them by asking about 자비수.
    expect(ScheduleStore.there(global)).toBe(false)

    yield* Effect.promise(async () => {
      await fs.mkdir(path.dirname(ScheduleStore.file(global)), { recursive: true })
      await fs.writeFile(ScheduleStore.file(global), Buffer.alloc(8192, 7))
    })
    expect(yield* state).toContain("만들어 둔 예약: 지금은 알 수 없다")
  }),
)
