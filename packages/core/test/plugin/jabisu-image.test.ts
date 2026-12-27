import { describe, expect, test } from "bun:test"
import { ToolFailure } from "@opencode/ai"
import { ImageTool } from "@opencode/core/plugin/jabisu/image/tool"
import { Tool } from "@opencode/core/tool"
import { Agent } from "@opencode/schema/agent"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Effect, Exit } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"

const context = {
  sessionID: Session.ID.make("ses_image"),
  agent: Agent.ID.make("build"),
  messageID: SessionMessage.ID.make("msg_image"),
  id: Tool.CallID.make("call_image"),
}
const PNG = new Uint8Array([137, 80, 78, 71, 1, 2, 3])

function setup(options: { key?: string; status?: number; refuse?: boolean; there?: string[] } = {}) {
  const sent: { url: string; body: Record<string, unknown>; authorization?: string }[] = []
  const saved: { file: string; bytes: Uint8Array }[] = []
  const asked: string[] = []
  const http = HttpClient.make((request, url) => {
    const body = request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "{}"
    sent.push({ url: url.href, body: JSON.parse(body), authorization: request.headers.authorization })
    const answer = options.status
      ? { error: { message: "no credit" } }
      : { data: [{ b64_json: Buffer.from(PNG).toString("base64"), media_type: "image/png" }], usage: { cost: 0.0407 } }
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, new Response(JSON.stringify(answer), { status: options.status ?? 200 })),
    )
  })
  const tool = ImageTool.tool({
    http,
    key: Effect.succeed("key" in options ? options.key : "sk-test"),
    ask: () =>
      Effect.suspend(() => {
        asked.push("asked")
        return options.refuse ? Effect.fail(new ToolFailure({ message: "The user did not approve." })) : Effect.void
      }),
    save: (file, bytes) =>
      Effect.sync(() => {
        saved.push({ file, bytes })
        return file
      }),
    exists: (file) => Effect.succeed(options.there?.includes(file) ?? false),
  })
  const run = (input: typeof ImageTool.Input.Type) => Effect.runPromiseExit(tool.execute(input, context))
  return { sent, saved, asked, run }
}

describe("make_image", () => {
  test("sends the words exactly and keeps the picture's bytes as they came", async () => {
    const { sent, saved, asked, run } = setup()
    const exit = await run({
      prompt: "A green poster",
      words: ["2027년 주민참여예산 설명회", " "],
      shape: "portrait",
      file: "그림/포스터.png",
    })
    expect(exit).toMatchObject({ value: { output: { file: "그림/포스터.png", cost: 0.0407 } } })
    expect(asked).toEqual(["asked"])
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      url: "https://openrouter.ai/api/v1/images",
      authorization: "Bearer sk-test",
      body: { model: ImageTool.MODEL, aspect_ratio: "2:3", n: 1, output_format: "png" },
    })
    expect(sent[0]?.body.prompt).toBe(
      'A green poster\n\nWrite exactly this text and nothing else, spelled as given:\n"2027년 주민참여예산 설명회"',
    )
    expect(saved).toEqual([{ file: "그림/포스터.png", bytes: PNG }])
    expect(ImageTool.request({ prompt: "A tree" })).toContain("Write no text")
  })

  test("never writes over an earlier picture", async () => {
    const { saved, run } = setup({ there: ["포스터.png", "포스터 (2).png"] })
    await run({ prompt: "A tree", file: "포스터.png" })
    expect(saved.map((item) => item.file)).toEqual(["포스터 (3).png"])
  })

  test("sends nothing without a key or an approval, and says in Korean what to do", async () => {
    const none = setup({ key: undefined })
    expect(String(await none.run({ prompt: "A tree", file: "나무.png" }))).toContain("OpenRouter를 연결해 주세요")
    expect([none.asked, none.sent]).toEqual([[], []])

    const refused = setup({ refuse: true })
    expect(Exit.isFailure(await refused.run({ prompt: "A tree", file: "나무.png" }))).toBe(true)
    expect([refused.sent, refused.saved]).toEqual([[], []])
  })

  test("asks once and tells why when OpenRouter refuses", async () => {
    const { sent, saved, run } = setup({ status: 402 })
    const exit = String(await run({ prompt: "A tree", file: "나무.png" }))
    expect(exit).toContain("그림을 만들지 못했어요")
    expect(exit).toContain("add credit")
    expect(sent).toHaveLength(1)
    expect(saved).toEqual([])
  })

  test("stops a conversation that keeps making pictures", async () => {
    const { sent, run } = setup()
    for (let index = 0; index < ImageTool.HOURLY; index++) await run({ prompt: "A tree", file: `나무${index}.png` })
    expect(String(await run({ prompt: "A tree", file: "나무 끝.png" }))).toContain("1시간에")
    expect(sent).toHaveLength(ImageTool.HOURLY)
  })
})
