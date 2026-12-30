import { expect } from "bun:test"
import { Media, Message, ToolResultPart } from "@opencode/ai"
import { JabisuPdf } from "@opencode/core/plugin/jabisu/pdf"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { FSUtil } from "@opencode/util/fs-util"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect } from "effect"
import { readFile } from "node:fs/promises"
import { listedPdf } from "../fixture/pdf"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { host } from "./host"

const it = testEffect(LayerNode.compile(FSUtil.node))

type Asked = (event: SessionHooks["context"]) => Effect.Effect<void>

const SEES = { providerID: "openrouter", id: "sees" }
const WORDS = { providerID: "openrouter", id: "words" }
const PDF = "application/pdf"

/** A PDF of one page with these lines, whose list of pages has this many more that are not there. */
const pdf = (lines: readonly string[], gone = 0) =>
  listedPdf([
    [
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Kids [4 0 R${" 99 0 R".repeat(gone)}] /Count ${1 + gone} >>`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 5 0 R /Resources << /Font << /F1 3 0 R >> >> >>",
      ((drawn) => `<< /Length ${drawn.length} >> stream\n${drawn}\nendstream`)(
        `BT /F1 0.1 Tf 20 140 Td ${lines.map((line) => `(${line}) Tj 0 -0.12 Td`).join(" ")} ET`,
      ),
    ],
  ])
const visits = (count: number) => Array.from({ length: count }, (_, index) => `Visit ${index + 1}`)

const SHORT = pdf(visits(3))
const LONG = pdf(visits(250))
const CUT = SHORT.subarray(0, SHORT.indexOf("5 0 obj"))
const KEY = "0123456789abcdef".repeat(4)
const LOCKED = Buffer.from(
  SHORT.toString().replace(
    "/Root 1 0 R",
    `/Root 1 0 R /ID [<${KEY}> <${KEY}>] /Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${KEY}> /U <${KEY}> >>`,
  ),
)

const attached = (bytes: Uint8Array, name = "대장.pdf") => ({
  type: "media" as const,
  media: Media.base64(Buffer.from(bytes).toString("base64"), PDF),
  filename: name,
})

/** What a model is sent of a conversation, by each of the requests that hold one. */
const setup = Effect.gen(function* () {
  const tmp = (yield* tmpdirScoped()).path
  const asked = new Map<string, Asked>()
  // SAFETY: only these two are asked of the engine.
  const parts = {
    session: { hook: (name: string, hook: Asked) => Effect.sync(() => void asked.set(name, hook)) },
    model: {
      list: () =>
        Effect.succeed({
          location: undefined,
          data: [
            { ...SEES, capabilities: { tools: true, input: ["text", "image", "pdf"], output: ["text"] } },
            { ...WORDS, capabilities: { tools: true, input: ["text"], output: ["text"] } },
          ],
        }),
    },
  } as unknown as Parameters<typeof host>[0]
  yield* JabisuPdf.install(host(parts), { fs: yield* FSUtil.Service, global: { tmp } })
  expect([...asked.keys()].sort()).toEqual(["compaction", "context", "generate"])

  return Effect.fnUntraced(function* (messages: Message[], model = SEES, sessionID = "ses_one") {
    const event = { sessionID, model, messages }
    // SAFETY: the hook looks at no more of a request.
    yield* asked.get("context")!(event as unknown as SessionHooks["context"])
    return event.messages
  })
})

const said = (message: Message | undefined) =>
  (message?.content ?? []).map((part) => (part.type === "text" ? part.text : part.type))

it.live("sends no model a PDF that its provider would refuse, with all that is asked from then on", () =>
  Effect.gen(function* () {
    const request = yield* setup
    const messages = [
      Message.user([Message.text("몇 건이야?"), attached(CUT), attached(LOCKED, "잠긴 대장.pdf"), attached(SHORT)]),
      Message.assistant("세 개를 받았어요."),
      Message.user("다시 봐 줘"),
    ]
    const sent = yield* request(messages)
    expect(said(sent[0])).toEqual([
      "몇 건이야?",
      expect.stringMatching(/^ERROR: Cannot read "대장\.pdf": it is cut short or damaged .*downloaded or sent again/),
      expect.stringMatching(
        /^ERROR: Cannot read "잠긴 대장\.pdf": it is password-protected .*do not ask for the password/,
      ),
      "media",
    ])
    expect(sent.slice(1)).toEqual(messages.slice(1))

    // Where the pages break off a provider may refuse it too, so what can be read is sent in its place.
    const [broken] = yield* request([Message.user([attached(pdf(visits(3), 2))])])
    expect(said(broken)).toEqual([expect.stringContaining("그 뒤에 쪽이 더 있었을 수도 있어요.")])
    expect(said(broken)[0]).toContain("Visit 3")
  }),
)

it.live("looks as well at the PDFs an earlier version read into a conversation", () =>
  Effect.gen(function* () {
    const request = yield* setup
    const read = (bytes: Uint8Array) =>
      Message.tool(
        ToolResultPart.make({
          id: "call",
          name: "read",
          result: {
            type: "content",
            value: [
              { type: "text", text: "PDF read successfully" },
              {
                type: "file",
                uri: `data:${PDF};base64,${Buffer.from(bytes).toString("base64")}`,
                mime: PDF,
                name: "대장.pdf",
              },
            ],
          },
        }),
      )
    const [cut, long] = yield* request([read(CUT), read(LONG)])
    expect(cut!.content[0]).toMatchObject({
      result: {
        value: [
          { type: "text", text: "PDF read successfully" },
          { type: "text", text: expect.stringContaining('Cannot read "대장.pdf": it is cut short') },
        ],
      },
    })
    // The read tool itself told where the text of this one is.
    expect(long).toEqual(read(LONG))
  }),
)

it.live("tells of the text of a long PDF, which each conversation has for itself", () =>
  Effect.gen(function* () {
    const request = yield* setup
    const message = Message.user([attached(LONG)])
    const [sent] = yield* request([message])
    expect(said(sent)).toEqual(["media", expect.stringMatching(/^Attached PDF "대장\.pdf": Its text is also in /)])
    const file = /also in (.+?\.txt)/.exec(said(sent)[1]!)![1]!
    expect(yield* Effect.promise(() => readFile(file, "utf8"))).toMatch(/Visit 1\n[^]*Visit 250$/)

    // The same words each time, or a provider would take in all of the conversation anew.
    expect(said((yield* request([message]))[0])).toEqual(said(sent))
    expect(said((yield* request([message], SEES, "ses_two"))[0])[1]).not.toContain(file)
    expect(said((yield* request([Message.user([attached(SHORT)])]))[0])).toEqual(["media"])
  }),
)

it.live("gives a model that takes no PDF the text of one that was sent to another", () =>
  Effect.gen(function* () {
    const request = yield* setup
    const [short] = yield* request([Message.user([attached(SHORT)])], WORDS)
    expect(said(short)).toEqual(['The PDF "대장.pdf" as text:\n\n## 쪽 1\nVisit 1\nVisit 2\nVisit 3'])

    const lines = visits(1_000).map((line) => `${line} ${"of a guest ".repeat(8)}`)
    const [long] = yield* request([Message.user([attached(pdf(lines))])], WORDS)
    const text = said(long)[0]!
    expect(Buffer.byteLength(text)).toBeLessThan(52 * 1024)
    // It ends with a whole line.
    expect(text.slice(-400)).toMatch(/guest\n\n\[This is only its beginning\. All of the text is in .+\.txt:/)
    const file = /All of the text is in (.+?\.txt)/.exec(text)![1]!
    expect(yield* Effect.promise(() => readFile(file, "utf8"))).toContain("\nVisit 1000 of a guest")

    // One of scans has no text, and the engine says itself that this model cannot see it.
    const scan = Message.user([attached(pdf([]))])
    expect(yield* request([scan], WORDS)).toEqual([scan])
    expect(yield* request([scan])).toEqual([scan])
  }),
)
