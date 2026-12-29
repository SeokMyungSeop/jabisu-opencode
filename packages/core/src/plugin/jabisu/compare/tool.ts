export * as CompareTool from "./tool.js"

import { ToolFailure } from "@opencode/ai"
import { DocumentText } from "@opencode/util/document-text"
import { Hash } from "@opencode/util/hash"
import { Effect, Schema } from "effect"
import path from "path"
import { Mime } from "../../../mime.js"
import type { Tool } from "../../../tool.js"
import { DocumentExtract } from "../document-extract.js"
import { FileName } from "../file-name.js"
import { AmendmentHwpx } from "../law/amendment-hwpx.js"
import { LawAmendment } from "../law/amendment.js"
import type { LawTools } from "../law/tools.js"
import { DocumentBlocks } from "./blocks.js"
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
  /** Saves under the name asked for, or one beside it when that is taken. */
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

const textOf = (line: LawAmendment.Line) => line.map((segment) => segment.text).join("")

const short = (text: string, length: number) => (text.length > length ? `${text.slice(0, length).trim()}…` : text)

/** One side of a change on one line, the changed words in ⟦ ⟧ and long unchanged stretches cut. */
function sideText(line: LawAmendment.Line) {
  const long = textOf(line).length > LONG

  return line
    .map((segment, index) => {
      if (segment.underline) return `⟦${segment.text}⟧`
      if (!long || segment.text.length <= 2 * AROUND) return segment.text
      const [head, tail] = [segment.text.slice(0, AROUND), segment.text.slice(-AROUND)]

      return index === 0 ? `…${tail}` : index === line.length - 1 ? `${head}…` : `${head}…${tail}`
    })
    .join("")
}

const placeOf = (at: { readonly place: string; readonly page?: number }) =>
  [at.page ? `${at.page}쪽` : "", at.place].filter(Boolean).join(", ")

function changeText(
  change: DocumentCompare.Change,
  unit: DocumentCompare.Result["unit"],
  number: number,
  previous: DocumentCompare.Change | undefined,
) {
  const moved = change.kind === "moved"
  const labels = [
    KIND[change.kind],
    ...(change.gap ? ["글자는 같고 칸이나 간격이 다름"] : []),
    ...(change.kind === "changed" && change.numbers ? ["숫자"] : []),
  ]
  const place =
    moved && change.from ? `${placeOf(change.from) || "처음"} → ${placeOf(change) || "처음"}` : placeOf(change)
  const head = [
    `${number}. [${labels.join("·")}]${place ? ` ${place}` : ""}`,
    // What the columns are called, once for the rows of one table.
    ...(change.head && change.head !== previous?.head ? [`   표 첫 줄: ${short(change.head, LONG)}`] : []),
  ]
  // Marks tell the words that changed from the ones around them; a paragraph that is all new needs none.
  const side = change.kind === "changed" || unit === "word" ? sideText : textOf
  const [before, after] = [side(change.before), side(change.after)]

  if (moved && before === after) return [...head, `   ${after}`].join("\n")

  return [...head, ...(before ? [`   전: ${before}`] : []), ...(after ? [`   후: ${after}`] : [])].join("\n")
}

/** A document read for comparing: its text, and the pages of a PDF that have none. */
interface Read {
  readonly source: DocumentBlocks.Source
  readonly bytes: Uint8Array
  readonly blank: readonly number[]
  readonly format?: DocumentText.Format | "pdf"
}

// What the reader of each kind of file passes over, which would otherwise look like nothing changed there.
const UNREAD: Partial<Record<DocumentText.Format | "pdf", string>> = {
  docx: "워드 파일에서 저절로 매겨지는 번호와 링크 주소는 읽지 못했고, 변경 내용 추적은 모두 받아들인 것으로 보았다.",
  doc: "옛 워드(.doc) 파일에서 저절로 매겨지는 번호, 링크 주소, 양식 칸의 체크 표시, 표의 합친 칸은 읽지 못했고, 변경 내용 추적은 모두 받아들인 것으로 보았다.",
  hwpx: "한글 파일의 메모, 숨은 설명, 글맵시, 링크 주소는 읽지 못했다.",
  hwp: "한글 파일의 메모, 숨은 설명, 글맵시, 링크 주소는 읽지 못했다.",
  sheet: "엑셀 파일은 칸에 보이는 값과 메모만 견주었다. 수식, 차트, 합친 칸, 숨김 표시는 견주지 않았다.",
  ppt: "옛 파워포인트(.ppt) 파일의 차트 숫자는 읽지 못했다.",
  pdf: "PDF는 글자의 차례만 견주었다. ○ 표시나 값이 표의 다른 칸으로 옮겨진 것은 나오지 않을 수 있고, 내용이 같아도 차례가 다르게 읽혀 바뀐 곳으로 나올 수 있다.",
}

/** What to call the two documents: their file names, with the folder too when both have the same one. */
function titles(before: string, after: string): readonly [string, string] {
  const [one, other] = [path.basename(before), path.basename(after)]
  if (one !== other) return [one, other]
  const within = (file: string) => path.join(path.basename(path.dirname(file)), path.basename(file))

  return [within(before), within(after)]
}

/** The first item of which only the number changed, on each side. */
const renumbered = (result: DocumentCompare.Result) =>
  result.renumbered.slice(0, 1).map((change) => ({
    before: `「${short(textOf(change.before), 24)}」`,
    after: `「${short(textOf(change.after), 24)}」`,
  }))

/** What was found but is not in the list, and what the comparison did not look at. */
function limits(result: DocumentCompare.Result, sides: readonly (readonly [name: string, read: Read])[]) {
  return {
    counted: [
      ...(result.spacing ? [`띄어쓰기·줄바꿈·따옴표 모양만 다른 곳 ${result.spacing}곳`] : []),
      ...renumbered(result).map(
        ({ before, after }) =>
          `내용은 같고 앞의 번호만 밀린 항목 ${result.renumbered.length}개(처음 것: ${before} → ${after})`,
      ),
      ...(result.blank.before === result.blank.after
        ? []
        : [`빈 표 줄의 수(전 ${result.blank.before}줄, 후 ${result.blank.after}줄)`]),
      ...(result.folios ? [`PDF의 쪽 번호로 본 숫자 ${result.folios}개`] : []),
    ],
    unread: [
      "그림과 도장, 그림 속 글자, 취소선·글꼴·색 같은 모양은 견주지 않았다.",
      ...new Set(sides.flatMap(([, read]) => (read.format && UNREAD[read.format] ? [UNREAD[read.format]!] : []))),
      ...sides.flatMap(([title, read]) =>
        read.blank.length
          ? [`「${title}」의 ${read.blank.join(", ")}쪽은 글자가 없는 쪽(스캔한 그림일 수 있음)이라 견주지 못했다.`]
          : [],
      ),
      ...(result.unmarked
        ? [`문서가 길어 ${result.unmarked}곳은 바뀐 낱말을 표시하지 못하고 문단을 통째로 보였다.`]
        : []),
    ],
  }
}

const count = (result: DocumentCompare.Result, kind: DocumentCompare.Change["kind"]) =>
  result.changes.filter((change) => change.kind === kind).length

const withNumbers = (result: DocumentCompare.Result) =>
  result.changes.filter((change) => change.kind === "changed" && change.numbers).length

export function toModelContent(input: {
  readonly names: readonly [before: string, after: string]
  readonly result: DocumentCompare.Result
  readonly limits: ReturnType<typeof limits>
  /** The two files are the same to the last byte. */
  readonly identical: boolean
  readonly from: number
  readonly saved?: { readonly file: string; readonly renamed: boolean }
}) {
  const { result, from } = input
  const unit = result.unit === "word" ? "낱말" : "문단·표 줄"

  if (input.identical)
    return `「${input.names[0]}」와 「${input.names[1]}」는 그림과 모양까지 똑같은 파일이다(파일 내용이 한 바이트도 다르지 않다).`
  const listed: string[] = []
  let length = 0

  for (const change of result.changes.slice(from - 1)) {
    const text = changeText(
      change,
      result.unit,
      from + listed.length,
      listed.length ? result.changes[from + listed.length - 2] : undefined,
    )

    // Always one, however long, so that going on from here gets past it.
    if (listed.length && length + text.length > MAX_LENGTH) break
    listed.push(text)
    length += text.length
  }
  const next = from + listed.length
  const total = result.changes.length

  return [
    `「${input.names[0]}」(${unit} ${result.before}개)와 「${input.names[1]}」(${result.after}개)의 글을 이 PC에서 견주었다. 같은 것 ${result.same}개.`,
    total
      ? `달라진 곳 ${total}곳: 고침 ${count(result, "changed")}(숫자가 바뀐 곳 ${withNumbers(result)}), 더함 ${count(result, "added")}, 뺌 ${count(result, "removed")}, 자리 옮김 ${count(result, "moved")}.`
      : `읽은 글에서 달라진 내용은 없다. 그러나 똑같은 파일은 아니다. 아래에 적은 것이 다를 수 있으니, 사용자에게 「같은 문서」라고 잘라 말하지 말고 「글 내용은 같다」고만 한다.`,
    ...(listed.length ? ["", ...listed] : []),
    ...(next <= total
      ? [
          "",
          `${total}곳 가운데 ${next - 1}번까지만 보였다. 나머지는 from: ${next}(으)로 다시 불러 본다. 다 보기 전에는 「모두」라고 말하지 않는다.`,
        ]
      : []),
    ...(input.limits.counted.length
      ? ["", "다르지만 목록에 넣지 않은 것(사용자에게도 알린다):", ...input.limits.counted.map((item) => `- ${item}`)]
      : []),
    "",
    "견주지 않은 것(사용자에게도 알린다):",
    ...input.limits.unread.map((item) => `- ${item}`),
    ...(input.saved
      ? [
          "",
          `한글 파일로 저장했다: ${input.saved.file}${input.saved.renamed ? " (같은 이름의 파일이 이미 있어 덮어쓰지 않고 새 이름으로 저장했다. 사용자에게 이 이름을 알린다.)" : ""}`,
        ]
      : []),
    ...(total
      ? [
          "",
          "사용자에게는 숫자·날짜·금액이 바뀐 곳을 먼저, 나머지를 뒤에 알린다. 줄여서 알리면 몇 곳을 뺐는지 말한다. ⟦ ⟧는 바뀐 말을 표시한 것이니 답에는 굵게 바꿔 쓴다.",
        ]
      : []),
  ].join("\n")
}

/** The changes as a table of before and after, each under the heading it is in, then what is only counted. */
function table(names: readonly [string, string], result: DocumentCompare.Result) {
  const plain = (text: string): LawAmendment.Line => [{ text, underline: false }]
  const rows = result.changes.map((change) => {
    const [from, to] = [placeOf(change.from ?? change), placeOf(change)]
    // Only what changed inside a paragraph is underlined; a paragraph added or removed says so on the other side.
    const side = (line: LawAmendment.Line) =>
      change.kind === "changed" || result.unit === "word"
        ? line
        : line.map((segment) => ({ ...segment, underline: false }))
    const notes = [
      ...(change.kind === "moved" ? [plain("(자리를 옮김)")] : []),
      ...(change.gap ? [plain("(글자는 같고 칸이나 간격이 다름)")] : []),
    ]

    return {
      before: [
        ...(from ? [plain(`[${from}]`)] : []),
        change.before.length ? side(change.before) : plain(LawAmendment.ADDED),
      ],
      after: [
        ...(to ? [plain(`[${to}]`)] : []),
        change.after.length ? side(change.after) : plain(LawAmendment.REMOVED),
        ...notes,
      ],
    }
  })
  return AmendmentHwpx.document(
    [path.parse(names[1]).name, "변경 대비표"],
    [
      ...rows,
      ...renumbered(result).map(({ before, after }) => ({
        before: [plain(`(번호만 밀린 항목 ${result.renumbered.length}개)`), plain(`처음 것: ${before}`)],
        after: [plain("내용이 같아 하나하나 적지 않음"), plain(`처음 것: ${after}`)],
      })),
    ].map((row) => [row]),
    ["바뀌기 전", "바뀐 뒤"],
  )
}

export function tool(deps: Dependencies) {
  // The next call for a long list goes on in the one the first call made.
  let last: { readonly key: string; readonly result: DocumentCompare.Result } | undefined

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
    const format = Mime.detect(bytes) === "application/pdf" ? "pdf" : DocumentText.detect(file, bytes)

    return {
      source: {
        text: extracted.text,
        converted: format !== undefined,
        loose: format === "pdf",
        sheet: format === "sheet" || (!format && /\.csv$/i.test(file)),
      },
      bytes,
      blank: extracted.blank,
      ...(format ? { format } : {}),
    } satisfies Read
  })

  const compare = (before: Read, after: Read) => {
    const key = [before, after]
      .map((read) => `${Hash.fast(Buffer.from(read.bytes))} ${read.format} ${read.source.sheet}`)
      .join(" ")
    if (last?.key === key) return Effect.succeed(last.result)

    return Effect.try({
      try: () => {
        const result = DocumentCompare.compare(before.source, after.source)
        last = { key, result }
        return result
      },
      catch: (error) =>
        new ToolFailure({
          message:
            error instanceof DocumentBlocks.TooLong
              ? `문서가 너무 길어(${error.lines.toLocaleString("en-US")}줄이 넘음) 이 도구로는 견주지 못해요. 나눠서 견주거나, 목록이면 이름이나 번호 칸으로 줄을 맞춰 견주는 스크립트를 쓰세요. (Too long; nothing was compared.)`
              : "두 문서를 견주다가 멈췄어요. (The comparison failed; nothing was compared.)",
          error,
        }),
    })
  }

  return {
    name,
    options: { codemode: false },
    description:
      "Compare the text of two versions of a document (hwp, hwpx, doc, docx, pdf, xlsx, pptx, txt, md, csv) on this PC and list the paragraphs and table rows that were changed, added, removed or moved, with the changed words marked and changed numbers flagged. Use it whenever the user asks what is different between two files, such as 「작년 것과 뭐가 달라졌어?」, 「수정본에서 바뀐 곳 찾아 줘」, 「두 계약서 비교해 줘」. It says what it could not compare, such as pictures; when that matters, look at both files with the read tool as well. It can also save the changes as a Hangul table, always as a new file. For the text of laws and ordinances use law_compare and law_amend instead.",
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
        const result = yield* compare(before, after)

        if (from > Math.max(1, result.changes.length))
          return yield* new ToolFailure({ message: `There are only ${result.changes.length} changes.` })
        const names = titles(input.before, input.after)
        const saved =
          input.file !== undefined && (result.changes.length || result.renumbered.length)
            ? yield* deps.save(input.file, table(names, result), context)
            : undefined

        return {
          output: {
            changed: count(result, "changed"),
            added: count(result, "added"),
            removed: count(result, "removed"),
            moved: count(result, "moved"),
            numbers: withNumbers(result),
            same: result.same,
            ...(saved ? { file: saved } : {}),
          },
          content: [
            toModelContent({
              names,
              result,
              limits: limits(result, [
                [names[0], before],
                [names[1], after],
              ]),
              identical: Buffer.compare(before.bytes, after.bytes) === 0,
              from,
              ...(saved ? { saved: { file: saved, renamed: FileName.renamed(input.file!, saved) } } : {}),
            }),
            ...(input.file !== undefined && !saved ? ["달라진 내용이 없어 파일은 만들지 않았다."] : []),
          ].join("\n\n"),
        }
      }),
  }
}
