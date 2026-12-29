export * as CompareTool from "./tool.js"

import { ToolFailure } from "@opencode/ai"
import { DocumentText } from "@opencode/util/document-text"
import { Effect, Schema } from "effect"
import path from "path"
import { Mime } from "../../../mime.js"
import type { Tool } from "../../../tool.js"
import { DocumentExtract } from "../document-extract.js"
import { AmendmentHwpx } from "../law/amendment-hwpx.js"
import { LawAmendment } from "../law/amendment.js"
import type { LawTools } from "../law/tools.js"
import { DocumentCompare } from "./documents.js"

// 「문서 두 개 견주기」: last year's plan beside this year's, or a contract before and after the other side's edits. The
// two files are read as the read tool reads them and compared on this PC, so a model has only to explain the list.
// The idea of comparing two versions and saying what the comparison did not cover is from REA (morluto/rea, MIT).

export const name = "doc_compare"

type Context = Pick<Tool.Context, "sessionID" | "agent" | "messageID" | "id">

export interface Dependencies {
  /** Opens a file the user may let this session read, with the same approval as the read tool. */
  readonly open: (
    file: string,
    context: Context,
  ) => Effect.Effect<{ readonly size: number; readonly bytes: Effect.Effect<Uint8Array, ToolFailure> }, ToolFailure>
  readonly save: LawTools.Save
}

export const Input = Schema.Struct({
  before: Schema.String.annotate({ description: "The earlier document, such as last year's plan or the first draft" }),
  after: Schema.String.annotate({ description: "The later document" }),
  from: Schema.optional(Schema.Number).annotate({
    description: "The number of the first change to list, to go on from where an earlier call stopped (default: 1)",
  }),
  file: Schema.optional(Schema.String).annotate({
    description:
      "A file name to also save all the changes under as a Hangul table of before and after, such as 변경 대비표.hwpx; only when the user wants a file",
  }),
})

export const Output = Schema.Struct({
  changed: Schema.Number,
  added: Schema.Number,
  removed: Schema.Number,
  moved: Schema.Number,
  numbers: Schema.Number,
  same: Schema.Number,
  file: Schema.optional(Schema.String),
})

const KIND = { changed: "고침", added: "더함", removed: "뺌", moved: "자리 옮김" } satisfies Record<
  DocumentCompare.Change["kind"],
  string
>

/** The most text one call lists; a long list goes on in the next call. */
export const MAX_LENGTH = 24_000

// Unchanged text kept on either side of a change in a long paragraph.
const AROUND = 40
const LONG = 240

/** One side of a change on one line, the changed words in ⟦ ⟧ and long unchanged stretches cut. */
function sideText(line: LawAmendment.Line, all: boolean) {
  const long = line.reduce((sum, segment) => sum + segment.text.length, 0) > LONG

  return line
    .map((segment, index) => {
      if (segment.underline) return all ? segment.text : `⟦${segment.text}⟧`
      if (!long || segment.text.length <= 2 * AROUND) return segment.text
      const [head, tail] = [segment.text.slice(0, AROUND), segment.text.slice(-AROUND)]

      return index === 0 ? `…${tail}` : index === line.length - 1 ? `${head}…` : `${head}…${tail}`
    })
    .join("")
}

function changeText(change: DocumentCompare.Change, number: number) {
  const labels = [KIND[change.kind], ...(change.kind === "changed" && change.numbers ? ["숫자"] : [])]
  const place = [change.page ? `${change.page}쪽` : "", change.place].filter(Boolean).join(", ")
  const head = `${number}. [${labels.join("·")}]${place ? ` ${place}` : ""}`

  if (change.kind === "moved") return [head, `   ${sideText(change.after, true)}`].join("\n")

  return [
    head,
    ...(change.before.length ? [`   전: ${sideText(change.before, change.kind !== "changed")}`] : []),
    ...(change.after.length ? [`   후: ${sideText(change.after, change.kind !== "changed")}`] : []),
  ].join("\n")
}

/** A document read for comparing: its text, and the pages of a PDF that have none. */
interface Read {
  readonly source: DocumentCompare.Source
  readonly blank: readonly number[]
  readonly format?: DocumentText.Format
}

// What the reader of each kind of file passes over, which would otherwise look like nothing changed there.
const UNREAD: Partial<Record<DocumentText.Format, string>> = {
  docx: "워드 파일의 머리말·꼬리말·각주·메모는 읽지 못해 견주지 않았고, 변경 내용 추적은 모두 받아들인 것으로 보았다.",
  doc: "워드 파일의 머리말·꼬리말·각주·메모는 읽지 못해 견주지 않았다.",
  hwpx: "한글 파일의 메모와 숨은 설명은 견주지 않았다.",
  hwp: "한글 파일의 메모와 숨은 설명은 견주지 않았다.",
  sheet: "엑셀 파일은 칸에 보이는 값만 견주었다. 수식과 메모는 견주지 않았다.",
}

/** What to call the two documents: their file names, with the folder too when both have the same one. */
function titles(before: string, after: string): readonly [string, string] {
  const [one, other] = [path.basename(before), path.basename(after)]
  if (one !== other) return [one, other]
  const within = (file: string) => path.join(path.basename(path.dirname(file)), path.basename(file))

  return [within(before), within(after)]
}

/** What the comparison did not look at, which a list of changes alone would hide. */
function limits(result: DocumentCompare.Result, sides: readonly (readonly [name: string, read: Read])[]) {
  const loose = sides.some(([, read]) => read.source.loose)

  return [
    "그림과 도장, 그림 속 글자, 글꼴·색·쪽 모양은 견주지 않았다.",
    ...new Set(sides.flatMap(([, read]) => (read.format && UNREAD[read.format] ? [UNREAD[read.format]!] : []))),
    ...(result.spacing ? [`띄어쓰기·줄바꿈·따옴표 모양만 다른 곳 ${result.spacing}곳은 목록에 넣지 않았다.`] : []),
    ...(result.renumbered.length
      ? [
          `내용은 같고 번호만 밀린 항목 ${result.renumbered.length}개는 목록에 넣지 않았다(처음 것: ${sideText(result.renumbered[0]!.before, true).slice(0, 24).trim()}… → ${sideText(result.renumbered[0]!.after, true).slice(0, 24).trim()}…).`,
        ]
      : []),
    ...(result.folios ? [`PDF 쪽의 맨 위나 맨 아래에 숫자만 있는 줄 ${result.folios}개는 쪽 번호로 보고 뺐다.`] : []),
    ...sides.flatMap(([title, read]) =>
      read.blank.length
        ? [`「${title}」의 ${read.blank.join(", ")}쪽은 글자가 없는 쪽(스캔한 그림일 수 있음)이라 견주지 못했다.`]
        : [],
    ),
    ...(loose ? ["PDF는 표와 문단의 차례가 다르게 읽힐 수 있어, 내용이 같아도 바뀐 곳으로 나올 수 있다."] : []),
  ]
}

const count = (result: DocumentCompare.Result, kind: DocumentCompare.Change["kind"]) =>
  result.changes.filter((change) => change.kind === kind).length

export function toModelContent(input: {
  readonly names: readonly [before: string, after: string]
  readonly result: DocumentCompare.Result
  readonly limits: readonly string[]
  readonly from: number
  readonly saved?: string
}) {
  const { result, from } = input
  const unit = result.unit === "word" ? "낱말" : "문단·표 줄"
  const listed: string[] = []
  let length = 0

  for (const change of result.changes.slice(from - 1)) {
    const text = changeText(change, from + listed.length)

    // Always one, however long, so that going on from here gets past it.
    if (listed.length && length + text.length > MAX_LENGTH) break
    listed.push(text)
    length += text.length
  }
  const next = from + listed.length
  const total = result.changes.length

  return [
    `「${input.names[0]}」(${unit} ${result.before}개)와 「${input.names[1]}」(${result.after}개)를 이 PC에서 끝까지 견주었다. 같은 것 ${result.same}개.`,
    total
      ? `달라진 곳 ${total}곳: 고침 ${count(result, "changed")}(숫자가 바뀐 곳 ${result.changes.filter((change) => change.kind === "changed" && change.numbers).length}), 더함 ${count(result, "added")}, 뺌 ${count(result, "removed")}, 자리 옮김 ${count(result, "moved")}.`
      : "글자가 달라진 곳은 없다.",
    ...(listed.length ? ["", ...listed] : []),
    "",
    ...(next <= total
      ? [
          `${total}곳 가운데 ${next - 1}번까지만 보였다. 나머지는 from: ${next}(으)로 다시 불러 본다. 다 보기 전에는 「모두」라고 말하지 않는다.`,
        ]
      : []),
    "견주지 않은 것(사용자에게도 알린다):",
    ...input.limits.map((limit) => `- ${limit}`),
    ...(input.saved ? ["", `한글 파일로 저장했다: ${input.saved}`] : []),
    ...(total
      ? [
          "",
          "사용자에게는 숫자·날짜·금액이 바뀐 곳을 먼저, 나머지를 뒤에 알린다. 줄여서 알리면 몇 곳을 뺐는지 말한다. ⟦ ⟧는 바뀐 말을 표시한 것이니 답에는 굵게 바꿔 쓴다.",
        ]
      : []),
  ].join("\n")
}

/** The changes as a table of before and after, each under the heading it is in. */
function table(names: readonly [string, string], changes: readonly DocumentCompare.Change[]) {
  const plain = (text: string): LawAmendment.Line => [{ text, underline: false }]

  return AmendmentHwpx.document(
    [path.parse(names[1]).name, "변경 대비표"],
    changes.map((change) => {
      const place = [change.page ? `${change.page}쪽` : "", change.place].filter(Boolean).join(", ")
      const head = place ? [plain(`[${place}]`)] : []
      const moved = change.kind === "moved"
      // Only what changed inside a paragraph is underlined; a paragraph added or removed says so on the other side.
      const side = (line: LawAmendment.Line) =>
        change.kind === "changed" ? line : line.map((segment) => ({ ...segment, underline: false }))

      return [
        {
          before: [...head, change.before.length ? side(change.before) : plain(LawAmendment.ADDED)],
          after: [
            ...head,
            change.after.length ? side(change.after) : plain(LawAmendment.REMOVED),
            ...(moved ? [plain("(자리를 옮김)")] : []),
          ],
        },
      ]
    }),
    ["바뀌기 전", "바뀐 뒤"],
  )
}

export function tool(deps: Dependencies) {
  const read = Effect.fn("CompareTool.read")(function* (file: string, context: Context) {
    const opened = yield* deps.open(file, context)

    if (opened.size > DocumentText.MAX_DOCUMENT_BYTES)
      return yield* new ToolFailure({
        message: `「${file}」은(는) ${DocumentText.MAX_DOCUMENT_BYTES / 1024 / 1024} MB보다 커서 견주지 못했어요. (The document is too large to compare.)`,
      })
    const bytes = yield* opened.bytes
    const extracted = yield* DocumentExtract.fromBytes(file, bytes)

    if (extracted.status !== "ready")
      return yield* new ToolFailure({
        message: `「${file}」의 글을 읽지 못해 견주지 못했어요: ${extracted.reason}`,
      })
    const pdf = Mime.detect(bytes) === "application/pdf"
    const format = pdf ? undefined : DocumentText.detect(file, bytes)

    return {
      source: {
        text: extracted.text,
        converted: pdf || format !== undefined,
        loose: pdf,
      },
      blank: extracted.blank,
      ...(format ? { format } : {}),
    } satisfies Read
  })

  return {
    name,
    options: { codemode: false },
    description:
      "Compare two versions of a document (hwp, hwpx, doc, docx, pdf, xlsx, pptx, txt, md, csv) and list every paragraph and table row that was changed, added, removed or moved, with the changed words marked and changed numbers flagged. Runs on this PC and leaves nothing out, unlike reading both documents, so use it whenever the user asks what is different between two files, such as 「작년 것과 뭐가 달라졌어?」, 「수정본에서 바뀐 곳 찾아 줘」, 「두 계약서 비교해 줘」. It can also save the changes as a Hangul table. For the text of laws and ordinances use law_compare and law_amend instead.",
    input: Input,
    output: Output,
    execute: (input: typeof Input.Type, context?: Context) =>
      Effect.gen(function* () {
        if (!context) return yield* new ToolFailure({ message: "This session cannot read files." })
        if (input.file !== undefined && !/\.hwpx$/i.test(input.file))
          return yield* new ToolFailure({ message: "file must end in .hwpx" })
        const from = input.from ?? 1

        if (!Number.isInteger(from) || from < 1)
          return yield* new ToolFailure({ message: "from must be a whole number from 1" })
        const before = yield* read(input.before, context)
        const after = yield* read(input.after, context)
        const result = DocumentCompare.compare(before.source, after.source)

        if (from > Math.max(1, result.changes.length))
          return yield* new ToolFailure({ message: `There are only ${result.changes.length} changes.` })
        const names = titles(input.before, input.after)
        const saved =
          input.file !== undefined && result.changes.length
            ? yield* deps.save(input.file, table(names, result.changes), context)
            : undefined

        return {
          output: {
            changed: count(result, "changed"),
            added: count(result, "added"),
            removed: count(result, "removed"),
            moved: count(result, "moved"),
            numbers: result.changes.filter((change) => change.kind === "changed" && change.numbers).length,
            same: result.same,
            ...(saved ? { file: saved } : {}),
          },
          content: toModelContent({
            names,
            result,
            limits: limits(result, [
              [names[0], before],
              [names[1], after],
            ]),
            from,
            ...(saved ? { saved } : {}),
          }),
        }
      }),
  }
}
