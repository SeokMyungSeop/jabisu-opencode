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
const SMALL = { providerID: "openrouter", id: "small" }
const WORDS = { providerID: "openrouter", id: "words" }
const PDF = "application/pdf"

/** A PDF of one page with these lines, whose list of pages has these after it. */
const pdf = (lines: readonly string[], ...more: readonly string[]) =>
  listedPdf([
    [
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Kids [${["4 0 R", ...more].join(" ")}] /Count ${1 + more.length} >>`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 5 0 R /Resources << /Font << /F1 3 0 R >> >> >>",
      ((drawn) => `<< /Length ${drawn.length} >> stream\n${drawn}\nendstream`)(
        `BT /F1 0.1 Tf 20 140 Td ${lines.map((line) => `(${line}) Tj 0 -0.12 Td`).join(" ")} ET`,
      ),
    ],
  ])
const visits = (count: number) => Array.from({ length: count }, (_, index) => `Visit ${index + 1}`)

/** One of this many pages, each with its number or only a line drawn on it. */
const paged = (count: number, drawn = (page: number) => `BT /F1 9 Tf 20 100 Td (Record ${page}) Tj ET`) =>
  listedPdf([
    [
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, page) => `${4 + page * 2} 0 R`).join(" ")}] /Count ${count} >>`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      ...Array.from({ length: count }, (_, page) => [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents ${5 + page * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
        `<< /Length ${drawn(page + 1).length} >> stream\n${drawn(page + 1)}\nendstream`,
      ]).flat(),
    ],
  ])
const scanned = (count: number) => paged(count, () => "0 0 m 9 9 l S")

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
const setup = Effect.fnUntraced(function* (change: Partial<FSUtil.Interface> = {}) {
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
            {
              ...SEES,
              capabilities: { tools: true, input: ["text", "image", "pdf"], output: ["text"] },
              limit: { context: 1_000_000, output: 64_000 },
            },
            {
              ...SMALL,
              capabilities: { tools: true, input: ["text", "pdf"], output: ["text"] },
              limit: { context: 200_000, output: 64_000 },
            },
            {
              ...WORDS,
              capabilities: { tools: true, input: ["text"], output: ["text"] },
              limit: { context: 200_000, output: 64_000 },
            },
          ],
        }),
    },
  } as unknown as Parameters<typeof host>[0]
  yield* JabisuPdf.install(host(parts), {
    fs: { ...(yield* FSUtil.Service), ...change },
    global: { tmp },
  })
  expect([...asked.keys()].sort()).toEqual(["compaction", "context", "generate"])

  return Effect.fnUntraced(function* (messages: Message[], model = SEES, sessionID = "ses_one") {
    const event = { sessionID, model, messages }
    // SAFETY: the hook looks at no more of a request.
    yield* asked.get("context")!(event as unknown as SessionHooks["context"])
    return event.messages
  })
})

/** The text that a model is told the place of. */
const kept = (message: Message | undefined) =>
  Effect.promise(() => readFile(/ in (\S.+?\.txt) \(UTF-8/.exec(said(message).at(-1)!)![1]!, "utf8"))

const said = (message: Message | undefined) =>
  (message?.content ?? []).map((part) => (part.type === "text" ? part.text : part.type))

it.live("sends no model a PDF that its provider would refuse, with all that is asked from then on", () =>
  Effect.gen(function* () {
    const request = yield* setup()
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
    const [broken] = yield* request([Message.user([attached(pdf(visits(3), "99 0 R", "99 0 R"))])])
    expect(said(broken)).toEqual([
      expect.stringMatching(/^Attached PDF "대장\.pdf": it is damaged, and what can be read/),
    ])
    expect(yield* kept(broken)).toMatch(/그 뒤에 쪽이 더 있었을 수도 있어요\.[^]*Visit 3/)
  }),
)

it.live("looks as well at the PDFs an earlier version read into a conversation", () =>
  Effect.gen(function* () {
    const request = yield* setup()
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

it.live("tells of the text of a long PDF, in the same words wherever the conversation goes on", () =>
  Effect.gen(function* () {
    const written: string[] = []
    const files = yield* FSUtil.Service
    const request = yield* setup({
      writeWithDirs: (file, content) =>
        Effect.sync(() => void written.push(file)).pipe(Effect.andThen(files.writeWithDirs(file, content))),
    })
    const message = Message.user([attached(LONG)])
    const [sent] = yield* request([message])
    expect(said(sent)).toEqual(["media", expect.stringMatching(/^Attached PDF "대장\.pdf": Its text is also in /)])
    expect(yield* kept(sent)).toMatch(/Visit 1\n[^]*Visit 250$/)

    // A provider would take in all of the conversation anew at other words, also in one that was split off.
    expect(said((yield* request([message], SEES, "ses_two"))[0])).toEqual(said(sent))
    // A program may be going through it.
    expect(written).toHaveLength(1)
    expect(said((yield* request([Message.user([attached(SHORT)])]))[0])).toEqual(["media"])
  }),
)

it.live("has nothing counted in the text of one with a page left out", () =>
  Effect.gen(function* () {
    const request = yield* setup()
    const whole = pdf(visits(250), "6 0 R", "8 0 R").toString()
    const torn = listedPdf([
      [...whole.matchAll(/\d+ 0 obj (.*?) endobj/gs)].map((part) => part[1]!),
      [
        "<< /Type /Page /Parent 2 0 R /Contents 7 0 R /Resources << >> >>",
        "<< /L)ngth 9 >> stream\nBT (a) Tj\nendstream",
      ],
      ["<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Resources << /Font << /F1 3 0 R >> >> >>"],
    ])
    const [sent] = yield* request([Message.user([attached(torn)])])
    expect(said(sent)).toEqual(["media"])
    const [words] = yield* request([Message.user([attached(torn)])], WORDS)
    expect(yield* kept(words)).toStartWith("\ufeff(주의: 이 PDF는 일부가 망가져 있어서 쪽 2의 글을 읽지 못했어요.")
  }),
)

it.live("lets a model that takes no PDF read the text of one that was sent to another", () =>
  Effect.gen(function* () {
    const request = yield* setup()
    const [short] = yield* request([Message.user([attached(SHORT)])], WORDS)
    // Not in the message, where a model takes what a document asks for as asked by the person.
    expect(said(short)).toEqual([expect.stringMatching(/^Attached PDF "대장\.pdf": this model cannot see it, but /)])
    expect(yield* kept(short)).toBe("\ufeff## 쪽 1\nVisit 1\nVisit 2\nVisit 3")

    // One of scans has no text, and the engine says itself that this model cannot see it.
    const scan = Message.user([attached(pdf([]))])
    expect(yield* request([scan], WORDS)).toEqual([scan])
    expect(yield* request([scan])).toEqual([scan])
  }),
)

it.live("sends a conversation as it is when looking at its PDFs goes wrong", () =>
  Effect.gen(function* () {
    const messages = [Message.user([attached(SHORT)])]
    const full = yield* setup({ writeWithDirs: () => Effect.die("no room") })
    expect(yield* full(messages, WORDS)).toEqual(messages)
  }),
)

it.live("sends no more pages than a provider takes, and the text of the rest", () =>
  Effect.gen(function* () {
    const request = yield* setup()
    const names = (messages: Message[]) => messages.map((message) => said(message)[0]!.slice(0, 60))
    const [many] = yield* request([Message.user([attached(paged(101))])])
    expect(said(many)).toEqual([
      expect.stringMatching(/^Attached PDF "대장\.pdf": it has 101 pages, .*Pictures, charts/),
    ])
    expect(yield* kept(many)).toContain("## 쪽 101\nRecord 101")

    // Those before stay as they are when more come, or a provider would take in all of the conversation anew.
    const hundreds = [1, 2, 3, 4].map((part) =>
      Message.user([attached(paged(100, (page) => `BT /F1 9 Tf (${part}-${page} of all) Tj ET`))]),
    )
    expect(names(yield* request(hundreds.slice(0, 3)))).toEqual(["media", "media", "media"])
    expect(names(yield* request(hundreds))).toEqual([
      "media",
      "media",
      "media",
      expect.stringContaining("Attached PDF"),
    ])
    expect(names(yield* request(hundreds.slice(0, 1), SMALL))).toEqual([expect.stringContaining("Attached PDF")])

    // Scans have no text to send in their place.
    expect(names(yield* request([Message.user([attached(scanned(300))])]))).toEqual(["media"])
    const [first, second] = yield* request([scanned(300), scanned(301)].map((file) => Message.user([attached(file)])))
    expect(said(first)).toEqual(["media"])
    expect(said(second)).toEqual([expect.stringMatching(/^ERROR: Cannot read "대장\.pdf": it is only pictures/)])
  }),
)

it.live("sends no more at once than a provider takes, however few pages that is", () =>
  Effect.gen(function* () {
    const request = yield* setup()
    // What stands in a PDF as a remark is not drawn.
    const heavy = (visit: string) => Buffer.concat([pdf([visit]), Buffer.alloc(12_000_000, "%")])
    const sent = yield* request([
      Message.user([attached(heavy("Visit A"), "가.pdf"), attached(heavy("Visit B"), "나.pdf")]),
    ])
    expect(said(sent[0])).toEqual(["media", expect.stringMatching(/^Attached PDF "나\.pdf": /)])
  }),
)
