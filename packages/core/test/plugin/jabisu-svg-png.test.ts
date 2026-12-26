import { describe, expect, test } from "bun:test"
import { SvgPng } from "@opencode/core/plugin/jabisu/svg/png"
import { SvgTool } from "@opencode/core/plugin/jabisu/svg/tool"
import { Tool } from "@opencode/core/tool"
import { Agent } from "@opencode/schema/agent"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { ToolFailure } from "@opencode/ai"
import { Effect, Exit } from "effect"

const FONT = "font-family=\"'Malgun Gothic', '맑은 고딕', sans-serif\""
const BOX = (text: string, width = 400) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 120" ${FONT}>
  <rect x="10" y="10" width="${width - 20}" height="100" rx="12" fill="#E8F0FE" stroke="#1A56DB" stroke-width="2"/>
  <text x="30" y="70" font-size="28" fill="#111827">${text}</text>
</svg>`

/** The pixels per metre a PNG's pHYs chunk records, or undefined without one. */
function perMetre(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  for (let at = 8; at + 8 <= png.length; at += 12 + view.getUint32(at))
    if (String.fromCharCode(...png.subarray(at + 4, at + 8)) === "pHYs") return view.getUint32(at + 8)
  return undefined
}

describe("drawing an SVG as a PNG for 한글 documents", () => {
  test("draws Hangul with the PC's Korean fonts at the asked width and print resolution", async () => {
    const drawn = await SvgPng.draw(BOX("민원 처리 절차"), 800)
    expect(drawn.width).toBe(800)
    expect(drawn.height).toBe(240)
    expect([...drawn.png.subarray(1, 4)].map((byte) => String.fromCharCode(byte)).join("")).toBe("PNG")
    expect(perMetre(drawn.png)).toBe(Math.round(300 / 0.0254))
    expect(drawn.warnings).toEqual([])
    if (process.platform === "win32") expect(drawn.fonts).toContain("malgun.ttf")
  })

  test("warns when text runs past the drawing's edge", async () => {
    const drawn = await SvgPng.draw(BOX("이 문장은 상자보다 훨씬 길어서 그림 밖으로 나가 버립니다", 300), 600)
    expect(drawn.warnings.some((warning) => warning.includes("past the drawing's edges"))).toBe(true)
  })

  test("warns about what older 한글 versions or this renderer do not draw", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(https://fonts.example/x.css);</style><foreignObject/><text>가</text><image href="https://example.com/a.png"/></svg>`
    expect(SvgPng.cautions(svg)).toHaveLength(5)
    expect(SvgPng.cautions(BOX("가"))).toEqual([])
  })

  test("refuses a drawing so tall it would take gigabytes", async () => {
    const tall = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 1000" ${FONT}><rect width="10" height="1000"/></svg>`
    await expect(SvgPng.draw(tall, 2000)).rejects.toThrow("lower the viewBox height")
  })

  test("leaves bytes that are not a PNG alone", () => {
    const bytes = new Uint8Array([1, 2, 3])
    expect(SvgPng.withDpi(bytes, 300)).toBe(bytes)
  })
})

describe("svg_png", () => {
  const context = {
    sessionID: Session.ID.make("ses_svg"),
    agent: Agent.ID.make("build"),
    messageID: SessionMessage.ID.make("msg_svg"),
    id: Tool.CallID.make("call_svg"),
  }

  const run = async (size: number, refused?: string) => {
    const did: string[] = []
    const tool = SvgTool.tool({
      open: () =>
        refused
          ? Effect.fail(new ToolFailure({ message: refused }))
          : Effect.succeed({
              size,
              text: Effect.sync(() => {
                did.push("read")
                return BOX("접수")
              }),
            }),
      save: (file) =>
        Effect.sync(() => {
          did.push("saved")
          return file
        }),
    })
    const exit = await Effect.runPromiseExit(tool.execute({ svg: "절차.svg", width: 400 }, context))
    return { did, exit }
  }

  test("refuses an SVG over 5 MB before reading it", async () => {
    const { did, exit } = await run(SvgTool.MAX_SVG + 1)
    expect(Exit.isFailure(exit)).toBe(true)
    // The person reads this under the tool's card, so it says so in Korean too.
    expect(String(exit)).toContain("5 MB보다 커서")
    expect(String(exit)).toContain("larger than 5 MB")
    expect(did).toEqual([])
  })

  test("saves nothing when the file is missing or reading it is refused", async () => {
    const { did, exit } = await run(100, "그림 파일을 읽지 못했어요: 절차.svg")
    expect(Exit.isFailure(exit)).toBe(true)
    expect(String(exit)).toContain("읽지 못했어요")
    expect(did).toEqual([])
  })

  test("reads, draws and saves one at the limit", async () => {
    const { did, exit } = await run(SvgTool.MAX_SVG)
    expect(exit).toMatchObject({ value: { output: { file: "절차.png", width: 400 } } })
    expect(did).toEqual(["read", "saved"])
  })
})
