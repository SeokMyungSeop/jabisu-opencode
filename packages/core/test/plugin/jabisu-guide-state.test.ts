import { expect } from "bun:test"
import { GuideState } from "@opencode/core/plugin/jabisu/guide-state"
import { ScheduleStore } from "@opencode/core/plugin/jabisu/schedule/store"
import { WorkSettings } from "@opencode/core/plugin/jabisu/work/settings"
import type { Context } from "@opencode/plugin/effect/plugin"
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

/** What the manual comes with for a person with these models, told by the hook of the engine's tools. */
const setup = Effect.fnUntraced(function* (input: readonly string[] | "broken") {
  const home = (yield* tmpdirScoped()).path
  const global = Global.make({ home, data: path.join(home, "data"), config: path.join(home, "config") })
  const files = yield* FSUtil.Service
  const hooks: After[] = []
  const model = {
    providerID: "openrouter",
    id: "deepseek/deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    capabilities: { tools: true, input, output: ["text"] },
  }
  const list = <A>(data: A) => Effect.succeed({ location: undefined, data })
  // SAFETY: the state asks for these lists and this conversation, and nothing else of the engine.
  const parts = {
    app: { name: "jabisu", version: "1.7.1", channel: "jabisu" },
    session: { get: () => Effect.succeed({ model: { providerID: model.providerID, id: model.id } }) },
    model: { list: () => (input === "broken" ? Effect.die("no models") : list([model])) },
    provider: {
      list: () =>
        list([
          { id: "openrouter", name: "OpenRouter" },
          { id: "idle", name: "쓸 모델이 없는 곳" },
        ]),
    },
    tool: { hook: (_: string, hook: After) => Effect.sync(() => void hooks.push(hook)) },
  } as unknown as Partial<Context>
  yield* GuideState.install(host(parts as Parameters<typeof host>[0]), { fs: files, global })
  const open = Effect.fnUntraced(function* (tool: string, id: string) {
    const event = { tool, status: "completed", input: { id }, result: { content: "설명서 본문" } }
    for (const hook of hooks) yield* hook(event as unknown as ToolHooks["execute.after"])
    return event.result.content as string | readonly { readonly text: string }[]
  })
  return { global, open }
})

it.live("tells with the manual what this person's 자비수 is like", () =>
  Effect.gen(function* () {
    const { global, open } = yield* setup(["text"])
    yield* Effect.promise(async () => {
      await fs.mkdir(path.dirname(WorkSettings.file(global)), { recursive: true })
      await fs.writeFile(WorkSettings.file(global), JSON.stringify({ received: ["D:\\받은 파일"], saved: [] }))
    })
    const store = ScheduleStore.open(global)!
    const when = { type: "days", days: ["월"], times: ["09:00"] } as const
    const [kept] = ["일지", "브리핑"].map((name) =>
      store.add({ name, kind: "work", when, text: "써 줘", directory: global.home, services: [] }, Date.now()),
    )
    store.change(kept!.id, { status: "paused" }, Date.now())
    store.close()

    const content = yield* open("skill", GuideState.SKILL)
    expect(content).toHaveLength(2)
    const [manual, state] = [...content].map((part) => (typeof part === "string" ? part : part.text))
    expect(manual).toBe("설명서 본문")
    expect(state).toContain("자비수 버전: 1.7.1")
    expect(state).toContain("DeepSeek V4.1 Flash. 사진과 스캔한 PDF는 못 본다")
    expect(state).toContain("연결된 AI 서비스: OpenRouter\n")
    expect(state).toContain("받은 파일 폴더: D:\\받은 파일\n")
    expect(state).toContain("업무 저장 폴더: 정하지 않음\n")
    expect(state).toContain("만들어 둔 예약: 2개 (그 가운데 멈춰 둔 것 1개)")
    expect(state).toContain("데이터베이스를 뒤지지 않는다")

    // It comes with nothing else, so other conversations cost no more.
    expect(yield* open("skill", "hwpx")).toBe("설명서 본문")
    expect(yield* open("read", GuideState.SKILL)).toBe("설명서 본문")
  }),
)

it.live("says which files a model can see, and opens the manual also when the state cannot be told", () =>
  Effect.gen(function* () {
    const said = Effect.fnUntraced(function* (input: Parameters<typeof setup>[0]) {
      return JSON.stringify(yield* (yield* setup(input)).open("skill", GuideState.SKILL))
    })
    expect(yield* said(["text", "image", "pdf"])).toContain("사진과 스캔한 PDF도 볼 수 있다")
    expect(yield* said(["text", "image"])).toContain("사진은 볼 수 있다. PDF는 안에 든 글자만 읽고")
    expect(yield* said("broken")).toBe(JSON.stringify("설명서 본문"))
  }),
)
