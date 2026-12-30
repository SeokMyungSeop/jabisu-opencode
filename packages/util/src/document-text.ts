export * as DocumentText from "./document-text.js"

import { Parser } from "htmlparser2"
import type { CellObject, WorkBook, WorkSheet } from "xlsx"

// Converts office and Hangul documents to Markdown-like text. It uses only web platform APIs, so the read tool and
// the app's file preview share one converter.

export type Format = "docx" | "pptx" | "hwpx" | "sheet" | "hwp" | "doc" | "ppt"

/** An expected reason a document has no readable text, reported as its own message; `kind` is for a screen to say it. */
export class Unreadable extends Error {
  constructor(
    message: string,
    readonly kind: "locked" | "sealed" | "old" | "large" | "damaged" = "damaged",
  ) {
    super(message)
  }
}

const locked = () => new Unreadable("it is password-protected (encrypted)", "locked")
// A model that is not told what to do takes the file apart for a minute, though the person may have it whole again.
export const ruined = () =>
  new Unreadable(
    "it is cut short or damaged (끊겼거나 망가진 파일), so its text cannot be read; say so and that it should be downloaded or sent again, and take it apart for what is left only when the user asks for that",
  )

/**
 * What a plain text file says when it is in an older encoding than UTF-8, and which one that is. Notepad's and Excel's
 * older Korean files, such as a CSV saved from Excel, are in code page 949, and a file saved as 유니코드 starts with a
 * mark that says it is UTF-16; some programs leave that out. A letter cut in two, as some leave at the end of a field,
 * breaks in either, so the one with fewer broken letters is right.
 */
export function oldText(bytes: Uint8Array) {
  const wide =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : unmarkedUtf16(bytes)
  if (wide) return { label: "UTF-16 text file", text: new TextDecoder(wide).decode(bytes) }
  if (bytes.includes(0) || isUtf8(bytes)) return undefined
  const broken = (text: string) => text.split("\ufffd").length
  const text = new TextDecoder("euc-kr").decode(bytes)
  return broken(text) < broken(new TextDecoder().decode(bytes)) ? { label: CODE_PAGE_949, text } : undefined
}

const CODE_PAGE_949 = "code page 949 text file"

/** Whether a plain text file is in the older Korean encoding, by the rule `oldText` reads it with. */
export const isOldKorean = (bytes: Uint8Array) => oldText(bytes)?.label === CODE_PAGE_949

// What Korean and English texts are written with. Of a binary file read as UTF-16 something soon falls outside.
const PLAIN_TEXT =
  /^[\t\n\r\x20-\x7e\xa0\xa7\xa9\xab\xae\xb0-\xb3\xb7\xbb\xd7\xf7\u2000-\u206f\u20a9\u20ac\u2100-\u27bf\u3000-\u303f\u3130-\u318f\u3200-\u33ff\u4e00-\u9fff\uac00-\ud7a3\uff00-\uffef\u{1f300}-\u{1faff}]+$/u
// Only the beginning decides, so that a file is the same whether it was read in part or whole.
const UTF16_SAMPLE = 64 * 1024

/**
 * Which way round a text file is in UTF-16 when it has no mark to say so. Spaces, digits and line ends have a zero for
 * their higher half, on the one side of each pair or on the other.
 */
function unmarkedUtf16(bytes: Uint8Array) {
  if (bytes.length < 16 || !bytes.includes(0)) return undefined
  const sample = bytes.subarray(0, UTF16_SAMPLE)
  if (sample.length % 2) return undefined
  const zeros = [0, 0]
  for (let index = 0; index < sample.length; index++) if (sample[index] === 0) zeros[index % 2]++
  // Some Hangul, such as 가, have a zero for their lower half, so the side with more of them does not settle it alone.
  return (["utf-16be", "utf-16le"] as const).find(
    (label, side) =>
      zeros[side] >= sample.length / 20 && PLAIN_TEXT.test(new TextDecoder(label).decode(sample, { stream: true })),
  )
}

/** Whether bytes are UTF-8 as far as they go; a last letter cut in two by the end of a chunk is. */
function isUtf8(bytes: Uint8Array) {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true })
    return true
  } catch {
    return false
  }
}

// Converters hold the whole file, and each decompressed part, in memory.
export const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024
// A workbook of a few megabytes unpacks to far more: 150,000 rows of 14 cells to some 80 MiB.
const MAX_SHEET_BYTES = 512 * 1024 * 1024

export const LABELS = {
  docx: "Word document",
  pptx: "PowerPoint presentation",
  hwpx: "HWPX document",
  sheet: "spreadsheet",
  hwp: "HWP document",
  doc: "Word 97-2003 document",
  ppt: "PowerPoint 97-2003 presentation",
} satisfies Record<Format, string>

const EXTENSIONS = new Map<string, Format>([
  ["docx", "docx"],
  ["docm", "docx"],
  ["dotx", "docx"],
  ["dotm", "docx"],
  ["pptx", "pptx"],
  ["pptm", "pptx"],
  ["ppsx", "pptx"],
  ["potx", "pptx"],
  ["hwpx", "hwpx"],
  ["xlsx", "sheet"],
  ["xlsm", "sheet"],
  ["xlsb", "sheet"],
  ["xltx", "sheet"],
  ["ods", "sheet"],
  ["xls", "sheet"],
  ["xlt", "sheet"],
  ["hwp", "hwp"],
  ["hwt", "hwp"],
  ["doc", "doc"],
  ["dot", "doc"],
  ["ppt", "ppt"],
  ["pps", "ppt"],
  ["pot", "ppt"],
])
const ZIPPED = new Set<Format>(["docx", "pptx", "hwpx", "sheet"])
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]
const COMPOUND_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const HWP_MAGIC = Array.from(new TextEncoder().encode("HWP Document File"))

/** The format a file's extension names, when its leading bytes are that format's container. */
export function detect(file: string, bytes: Uint8Array) {
  const name = file.split(/[\\/]/).pop() ?? ""
  const format = EXTENSIONS.get(name.slice(name.lastIndexOf(".") + 1).toLowerCase())
  if (format === undefined || !name.includes(".")) return
  // Encrypted Office Open XML files are compound files too; `text` reports them as protected.
  if (startsWith(bytes, COMPOUND_MAGIC)) return format
  if (startsWith(bytes, ZIP_MAGIC) && ZIPPED.has(format)) return format
  // HWP 3.0 and older are not compound files; `text` reports them as unsupported.
  if (format === "hwp" && startsWith(bytes, HWP_MAGIC)) return format
}

/** The format of a document from its contents alone, for bytes that arrive without a file name. */
export async function sniff(bytes: Uint8Array): Promise<Format | undefined> {
  if (startsWith(bytes, HWP_MAGIC)) return "hwp"
  if (startsWith(bytes, ZIP_MAGIC)) {
    const names = new Set(zip(bytes).names)
    if (names.has("Contents/section0.xml") || names.has("Contents/content.hpf")) return "hwpx"
    if (names.has("word/document.xml")) return "docx"
    if (names.has("ppt/presentation.xml")) return "pptx"
    if (names.has("xl/workbook.xml") || names.has("xl/workbook.bin") || names.has("content.xml")) return "sheet"
    // One whose download broke off may have its sheets and not the list of them.
    if ([...names].some((name) => SHEET_PART.test(name))) return "sheet"
    return
  }
  if (!startsWith(bytes, COMPOUND_MAGIC)) return
  const { streams } = compound(bytes)
  if (streams.has("/FileHeader")) return "hwp"
  if (streams.has("/WordDocument")) return "doc"
  if (streams.has("/PowerPoint Document")) return "ppt"
  if (streams.has("/Workbook") || streams.has("/Book")) return "sheet"
  if (streams.has("/EncryptedPackage")) throw locked()
}

export async function text(format: Format, bytes: Uint8Array) {
  if (format === "sheet") return sheet(bytes)
  if (!startsWith(bytes, COMPOUND_MAGIC)) {
    if (format === "hwp")
      throw new Unreadable("HWP 3.0 and older documents are not supported; save it as HWPX first", "old")
    const archive = zip(bytes)
    const read = await (format === "docx" ? docx(archive) : format === "pptx" ? pptx(archive) : hwpx(archive))
    return told(
      read,
      [...(spoiled(archive) ? [SPOILED] : []), ...(archive.cut ? [CUT] : [])],
      archive.cut ? CUT : archive.damaged() ? DAMAGED : undefined,
    )
  }
  if (format === "docx" || format === "pptx" || format === "hwpx") throw locked()
  const { streams, damaged } = compound(bytes)
  if (streams.has("/EncryptedPackage")) throw locked()
  if (format !== "hwp") return told(format === "doc" ? doc(streams) : ppt(streams), [], damaged ? DAMAGED : undefined)
  const body = hwpBody(streams)
  return told(
    body.sections.map(hwpSection).join("\n\n"),
    body.spoiled ? [SPOILED] : [],
    damaged || body.damaged ? DAMAGED : undefined,
  )
}

/** A document's text, between what to know of it first, as a long one is read a part at a time, and at its end. */
function told(text: string, before: readonly string[], after: string | undefined) {
  if (after && !text.trim()) throw ruined()
  return [...before, text, ...(after ? [after] : [])].join("\n\n")
}

// A compound file is a small disk: a table says which sector follows which, and a directory which streams there are.
// SheetJS's reader of it never ends on some damaged ones, so this one follows no chain for longer than the file is.
const NO_SECTOR = 0xfffffffa

/** The streams of a compound file by their path, such as "/BodyText/Section0", and whether some are cut short. */
function compound(bytes: Uint8Array) {
  const data = view(bytes)
  const streams = new Map<string, Uint8Array>()
  if (bytes.length < 512) throw ruined()
  const [sector, small] = [1 << data.getUint16(30, true), 1 << data.getUint16(32, true)]
  if ((sector !== 512 && sector !== 4096) || small !== 64) throw ruined()
  const count = Math.ceil(bytes.length / sector) - 1
  const at = (id: number) => (id + 1) * sector
  let damaged = false

  // The sectors that hold the table itself: the first 109 stand in the header, the rest in a chain of their own.
  const held: number[] = []
  const hold = (offset: number, entries: number) => {
    for (let index = 0; index < entries && offset + index * 4 + 4 <= bytes.length; index++) {
      const id = data.getUint32(offset + index * 4, true)
      if (id < count) held.push(id)
    }
  }
  hold(76, 109)
  for (let id = data.getUint32(68, true), left = count; id < count && left > 0; left--) {
    hold(at(id), sector / 4 - 1)
    id = at(id) + sector <= bytes.length ? data.getUint32(at(id) + sector - 4, true) : NO_SECTOR
  }
  const table = new Uint32Array((held.length * sector) / 4).fill(NO_SECTOR)
  held.forEach((id, index) => {
    for (let entry = 0; entry < sector / 4 && at(id) + entry * 4 + 4 <= bytes.length; entry++)
      table[(index * sector) / 4 + entry] = data.getUint32(at(id) + entry * 4, true)
  })

  /** What a chain of sectors holds, up to a size; shorter when the chain breaks off. */
  const follow = (
    first: number,
    next: Uint32Array,
    source: Uint8Array,
    start: (id: number) => number,
    unit: number,
    size: number,
  ) => {
    const wanted = Math.min(size, source.length)
    const output = new Uint8Array(wanted)
    let length = 0
    // One that goes round in a circle ends as well, with as much as was wanted.
    for (let id = first; id < next.length && length < wanted; id = next[id]) {
      const piece = source.subarray(start(id), Math.min(start(id) + unit, start(id) + wanted - length))
      if (piece.length === 0) break
      output.set(piece, length)
      length += piece.length
    }
    return output.subarray(0, length)
  }
  const large = (first: number, size: number) => follow(first, table, bytes, at, sector, size)

  const directory = large(data.getUint32(48, true), bytes.length)
  const entries = Array.from({ length: Math.floor(directory.length / 128) }, (_, index) => {
    const entry = directory.subarray(index * 128, index * 128 + 128)
    const values = view(entry)
    const letters = Math.min(64, values.getUint16(64, true))
    return {
      name: UTF16.decode(entry.subarray(0, Math.max(0, letters - 2))),
      type: entry[66],
      beside: [values.getUint32(68, true), values.getUint32(72, true)],
      child: values.getUint32(76, true),
      first: values.getUint32(116, true),
      size: values.getUint32(120, true),
    }
  })
  const root = entries.find((entry) => entry.type === 5)
  const smallTable = large(data.getUint32(60, true), bytes.length)
  const smallNext = new Uint32Array(Math.floor(smallTable.length / 4))
  for (let index = 0; index < smallNext.length; index++) smallNext[index] = view(smallTable).getUint32(index * 4, true)
  const smalls = root ? large(root.first, root.size) : new Uint8Array()

  const seen = new Set<number>()
  const take = (index: number, folder: string) => {
    const entry = entries[index]
    if (!entry || entry.size === 0 || streams.has(`${folder}/${entry.name}`)) return
    const content =
      entry.size < data.getUint32(56, true)
        ? follow(entry.first, smallNext, smalls, (id) => id * small, small, entry.size)
        : large(entry.first, entry.size)
    if (content.length < entry.size) damaged = true
    if (content.length) streams.set(`${folder}/${entry.name}`, content)
  }
  const walk = (first: number, folder: string) => {
    const waiting = [first]
    for (let index = waiting.pop(); index !== undefined; index = waiting.pop()) {
      const entry = entries[index]
      if (!entry || seen.has(index)) continue
      seen.add(index)
      waiting.push(...entry.beside)
      if (entry.type === 1) {
        walk(entry.child, `${folder}/${entry.name}`)
        continue
      }
      // What a folder leads to is one of these two; anything else has lost what it is.
      if (entry.type !== 2) damaged = true
      take(index, folder)
    }
  }
  if (root) walk(root.child, "")
  // What the directory's own links no longer reach is still there under its name.
  entries.forEach((entry, index) => {
    if (entry.type !== 2 || entry.size === 0 || seen.has(index)) return
    damaged = true
    take(index, "")
  })
  if (streams.size === 0) throw ruined()
  return { streams, damaged }
}

/** Text SheetJS read a byte at a time, as it does newer comments, put back together; any other text as it is. */
function utf8(text: string) {
  if (!/[\x80-\xff]/.test(text) || /[^\x00-\xff]/.test(text)) return text
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(text, (letter) => letter.charCodeAt(0)))
  } catch {
    return text
  }
}

type SheetCell = CellObject & { readonly c?: readonly { readonly t?: string }[] }

// As far as a sheet goes. A damaged file may put a cell billions of columns away.
const MAX_SHEET_COLUMNS = 16_384
const MAX_SHEET_ROWS = 1_048_576
// How much of a cell, and of its row, stands beside a comment to tell which row it is on.
const MAX_BRIEF_CELL = 40
const MAX_BRIEF_ROW = 200
// How many places a note about a sheet names before it only counts them.
const MAX_NAMED = 10
// Models that counted lines to the row of a comment took it for one on the wrong row, or said so of a right one.
const COMMENTS_NOTE = "(「」 안이 메모가 달린 칸의 값이고, 괄호 안이 그 줄이에요. 번호는 시트의 행 번호예요.)"

/** What a sheet's part tells that SheetJS leaves out. */
type SheetPart = {
  /** The cells with a formula and no result. */
  readonly unsolved: readonly string[]
  /** The last row before the damage, of a sheet that lost its end. */
  readonly last?: number
  /** The last row it had, where it says so. */
  readonly whole?: number
  /** Whether no row could be kept because their texts are lost. */
  readonly nameless?: boolean
  /** Whether what its dates are told from numbers by is lost. */
  readonly unstyled?: boolean
}

async function sheet(bytes: Uint8Array) {
  const { CFB, read, utils } = await import("xlsx")
  const { NumberFormat } = await import("./number-format.js")
  const archive = startsWith(bytes, ZIP_MAGIC) ? zip(bytes, MAX_SHEET_BYTES) : undefined
  const old = startsWith(bytes, COMPOUND_MAGIC) ? compound(bytes) : undefined
  // An old workbook is a stream in its container, which SheetJS takes as it is. One saved for Excel 95 and 97 both has
  // a stream for each, of which the later one, in Unicode, is right wherever it is read.
  const named = (name: string) => [...(old?.streams ?? [])].find(([path]) => path.slice(1).toLowerCase() === name)?.[1]
  const book = named("workbook") ?? named("book")
  if (book && (book[0] !== 0x09 || book[1] > 0x08)) throw ruined()
  const say = book ? sheetText(book) : (text: string) => text
  let short = false
  const sheetParts = new Map<string, SheetPart>()
  const links = archive && (await relationships(archive, SHEET_LIST))
  let mended: ReturnType<typeof relisted>
  // SheetJS's own reader of containers never ends on some that are not as they say, so what it gets is packed anew with
  // what was read.
  const packed = async (lost: readonly string[]) => {
    if (archive) {
      const parts = new Map<string, Uint8Array>(lost.map((name) => [name, NOTHING]))
      const torn: string[] = []
      // Pictures say nothing here, and are most of what a large workbook holds.
      for await (const [name, content] of archive.parts(/\.(?:xml|rels|bin)$/i)) {
        parts.set(name, content)
        const whole = !/\.xml$/i.test(name) || closed(content)
        if (!whole) short = true
        if (!SHEET_PART.test(name)) continue
        sheetParts.set(name, { unsolved: unsolved(content) })
        if (!whole || archive.damaged()) torn.push(name)
      }
      // Of a list of texts that lost its end SheetJS takes none, and a cell that names one it has not fails the sheet.
      if (archive.torn.get(SHEET_TEXTS) === "cut")
        parts.set(SHEET_TEXTS, new TextEncoder().encode(soundTexts(UTF8.decode(parts.get(SHEET_TEXTS)))))
      const styles = UTF8.decode(parts.get(SHEET_STYLES))
      const numbered = NumberFormat.numbered(styles).styles
      if (numbered !== styles) parts.set(SHEET_STYLES, new TextEncoder().encode(numbered))
      const strings = torn.length ? parts.get(SHEET_TEXTS) : undefined
      const texts = strings && closed(strings) ? (UTF8.decode(strings).match(/<(?:\w+:)?si[\s/>]/g)?.length ?? 0) : 0
      for (const name of torn) {
        const rows = UTF8.decode(parts.get(name))
        const nameless = namesLost(rows, texts)
        const sound = soundRows(rows, texts, nameless)
        if (!sound) {
          if (nameless) sheetParts.set(name, { unsolved: [], nameless })
          continue
        }
        const content = new TextEncoder().encode(sound.text)
        parts.set(name, content)
        sheetParts.set(name, { unsolved: unsolved(content), last: sound.last, whole: sound.whole })
      }
      if (!archive.damaged()) return store(parts)
      const sound = (name: string) => parts.has(name) && parts.get(name) !== NOTHING && !archive.torn.has(name)
      mended = relisted(parts, archive.names, links ?? new Map(), sound(SHEET_KINDS))
      if (!sound(SHEET_STYLES))
        for (const [name, part] of sheetParts)
          if (/\ss=["'][1-9]/.test(UTF8.decode(parts.get(name)))) sheetParts.set(name, { ...part, unstyled: true })
      return store(parts)
    }
    const container = CFB.utils.cfb_new({})
    for (const [name, content] of old?.streams ?? []) CFB.utils.cfb_add(container, name, content)
    return new Uint8Array(CFB.write(container, { type: "buffer" }))
  }
  const open = async (lost: readonly string[]): Promise<{ workbook: WorkBook; damaged: boolean }> => {
    if (book) NumberFormat.load()
    const content = book ?? (await packed(lost))
    // Of a Buffer, where there is one, SheetJS makes text with half the memory.
    const source =
      typeof Buffer === "undefined" ? content : Buffer.from(content.buffer, content.byteOffset, content.length)
    try {
      const { value, bounded } = withBoundedReads(() =>
        read(source, {
          type: book ? "buffer" : "array",
          dense: true,
          cellFormula: false,
          cellNF: true,
          cellHTML: false,
          bookVBA: false,
        }),
      )
      return { workbook: value, damaged: bounded || short || lost.length > 0 || !!old?.damaged || !!archive?.damaged() }
    } catch (error) {
      // It gives the whole workbook up for one part that is not there, such as its styles.
      // What it says of a damaged record it throws as plain text.
      const reason = error instanceof Error ? error.message : String(error)
      const name = /^Cannot find file (.+) in zip$/.exec(reason)?.[1]
      if (name && !lost.includes(name)) return open([...lost, name])
      throw /password|encrypt/i.test(reason) ? locked() : ruined()
    }
  }
  const { workbook, damaged } = await open([])
  // A workbook has a sheet at the least, so one without any is not empty but has lost the list of them.
  if (!workbook.SheetNames.length) throw ruined()
  let far = false
  const date1904 = !!workbook.Workbook?.WBProps?.date1904
  const openDocument = workbook.bookType === "ods"
  const said = (cell: SheetCell | undefined) => {
    if (cell === undefined || cell.v === undefined || cell.v === null) return ""
    // Such a file holds what each cell shows, and SheetJS makes up a format for a date whose own it does not find.
    if (openDocument && cell.w) return cell.w
    const { t: type, v: value } = cell
    const code = say(String(cell.z ?? "General"))
    if (type === "n" && typeof value === "number" && (!cell.w || NumberFormat.misread(code)))
      return NumberFormat.write(code, value, date1904) ?? NumberFormat.write("General", value) ?? String(value)
    if (type === "s" && typeof value === "string" && NumberFormat.misread(code))
      return NumberFormat.write(code, say(value)) ?? say(value)
    return say(cell.w ?? utils.format_cell(cell))
  }
  const sheets = workbook.SheetNames.map((name, index) => {
    const content: WorkSheet | undefined = workbook.Sheets[name]
    const link = (workbook.Workbook?.Sheets?.[index] as { readonly id?: string } | undefined)?.id
    // Without what says which part a sheet is, SheetJS takes them in their order.
    const part = sheetParts.get((mended?.links ?? links)?.get(link ?? "")?.target ?? sheetAt(index))
    const title = [
      `## 시트: ${say(name)}${workbook.Workbook?.Sheets?.[index]?.Hidden ? " (숨김)" : ""}`,
      ...(mended?.unnamed.has(name) ? [UNNAMED] : []),
      ...(part?.unstyled && !part.nameless ? [UNSTYLED] : []),
    ].join("\n")
    if (part?.nameless) return `${title}\n${NAMELESS}`
    if (!content) return `${title}\n(이 시트는 읽지 못했어요.)`
    const start = content["!ref"] ? utils.decode_range(content["!ref"]).s.c : 0
    const rows: string[] = []
    const comments: string[] = []
    // Rows as Excel numbers them: the first and the last with a value, and the runs between of those without.
    let first = 0
    let latest = 0
    const blank: (readonly [from: number, to: number])[] = []
    // Only the rows and cells there are: SheetJS's own text goes over each cell between the first and the last, and two
    // far apart make billions of them.
    const cells: readonly (readonly SheetCell[])[] = content["!data"] ?? []
    if (cells.length > MAX_SHEET_ROWS) far = true
    for (let r = 0; r < Math.min(cells.length, MAX_SHEET_ROWS); r++) {
      const row = cells[r]
      if (!row) continue
      if (row.length > MAX_SHEET_COLUMNS) far = true
      let line = ""
      let last = start
      const noted: { readonly at: string; readonly column: number; readonly text: string }[] = []
      for (let c = 0; c < Math.min(row.length, MAX_SHEET_COLUMNS); c++) {
        const cell = row[c]
        if (!cell) continue
        if (cell.c)
          for (const comment of cell.c) {
            // Of an old workbook SheetJS takes as many letters as the comment has bytes, half of them of what comes after
            // it: how it is to look, which begins with a zero.
            const text = say(utf8((comment.t ?? "").split("\0", 1)[0]))
              .trim()
              .replace(/\s*\n\s*/g, " ")
            if (text) noted.push({ at: utils.encode_cell({ r, c }), column: c, text })
          }
        const text = c < start ? "" : said(cell)
        if (!text) continue
        line += ",".repeat(c - last) + quoted(text)
        last = c
      }
      if (noted.length) {
        // An address alone does not lead to a line here: these are not numbered as the rows are, and some are left out.
        const cells = Array.from({ length: Math.min(row.length, MAX_SHEET_COLUMNS) - start }, (_, index) =>
          quoted(cut(said(row[start + index]).replace(/\s+/g, " "), MAX_BRIEF_CELL)),
        )
        const brief = cut(cells.join(",").replace(/,+$/, ""), MAX_BRIEF_ROW) || (damaged ? "" : "값 없음")
        // Told only where a table began, a model counted its columns from A and named the one beside.
        comments.push(
          ...noted.map(({ at, column, text }) => {
            const value = cut(said(row[column]).replace(/\s+/g, " "), MAX_BRIEF_CELL)
            return `- ${at} ${value ? `「${value}」` : "빈"} 칸 (시트 ${r + 1}행${brief && `: ${brief}`}): ${text}`
          }),
        )
      }
      if (!line) continue
      if (latest && r > latest) blank.push([latest + 1, r])
      first ||= r + 1
      latest = r + 1
      rows.push(line)
    }
    const text = rows.join("\n").trimEnd() || (damaged || far ? "(비었거나, 망가져서 읽지 못했어요.)" : "(비었어요)")
    const place = [
      ...(first > 1 || (first && start > 0) ? [`시트의 ${utils.encode_col(start)}열 ${first}행부터 적었어요.`] : []),
      ...(blank.length
        ? [
            `값이 없는 행은 뺐어요: ${listed(
              blank.map(([from, to]) => (from === to ? `${from}` : `${from}~${to}`)),
              `모두 ${blank.reduce((total, [from, to]) => total + to - from + 1, 0)}개 `,
            )}행.`,
          ]
        : []),
    ].join(" ")
    return [
      title,
      ...(place ? [`(${place})`] : []),
      text,
      ...(part?.last ? [endedEarly(part.last, part.whole)] : []),
      ...(part?.unsolved.length
        ? [
            `(셈 결과가 저장되지 않은 수식 칸이 있어요: ${listed(part.unsolved, `모두 ${part.unsolved.length}칸`)}. 파일을 열어 한 번 저장하면 값이 보여요.)`,
          ]
        : []),
      ...(comments.length ? ["### 칸에 달린 메모", COMMENTS_NOTE, ...comments] : []),
    ].join("\n")
  })
  // The rows before the damage are told by how they are written, and one of other values may be written as well.
  return [
    ...(archive && spoiled(archive) ? [SPOILED] : []),
    ...(archive?.cut ? [CUT] : []),
    ...sheets,
    ...(mended?.short ? [UNLISTED] : []),
    ...(mended?.loose.length ? [namesLeft(mended.loose)] : []),
    ...(archive?.cut ? [CUT] : damaged || far ? [DAMAGED] : []),
  ].join("\n\n")
}

// Numbers alone, without the names beside them, would be taken for something they are not.
const NAMELESS =
  "(이 시트는 읽지 못했어요. 칸의 글자를 모아 둔 곳이 망가져서, 남은 숫자만으로는 무엇의 값인지 알 수 없어요.)"

const UNNAMED =
  "(이 시트는 이름이 적힌 곳이 망가져서 번호만 붙였어요. 원래 이름이 무엇인지, 숨긴 시트였는지는 알 수 없어요.)"
const UNLISTED = "(시트 목록이 적힌 곳이 망가져서, 여기 없는 시트가 더 있었을 수도 있어요.)"
/** Says which names the list of sheets has that go with none of them for sure. */
const namesLeft = (names: readonly string[]) =>
  `(시트 목록에 차례대로 적혀 있던 이름: ${names.map((name) => `「${name}」`).join(", ")}. 차트만 든 시트처럼 표가 아닌 시트의 이름도 섞여 있을 수 있어서, 어느 이름이 어느 시트의 것인지는 알 수 없어요.)`
// 46204 is 2026-07-01, and would be read for an amount.
const UNSTYLED = "(칸의 모양이 적힌 곳이 망가져서, 날짜나 시각이 46204 같은 숫자로 보일 수 있어요.)"

/** Says where a sheet that lost its end was read to. Told only that, a model took the sheet to have ended there. */
function endedEarly(last: number, whole: number | undefined) {
  const [read, all, rest] = [last, whole ?? 0, (whole ?? 0) - last].map((row) => row.toLocaleString("en-US"))
  const lost = whole
    ? `원래 ${all}행까지 있던 시트인데 ${read}행까지만 읽었어요. 나머지 ${rest}행은 망가져서 파일을 직접 열어 봐도 나오지 않아요.`
    : `이 시트는 ${read}행까지만 읽었어요. 그 뒤는 망가져서 파일을 직접 열어 봐도 나오지 않아요. 원래 몇 행까지 있었는지는 알 수 없으니, 여기서 끝나는 시트라고 보면 안 돼요.`
  return `(${lost} 여기서 센 개수나 합계는 전체가 아니라 ${read}행까지의 값이에요.)`
}

const quoted = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text)

const cut = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most).replace(/[\ud800-\udbff]$/, "")}…` : text

const listed = (places: readonly string[], all: string) =>
  places.length > MAX_NAMED ? `${places.slice(0, MAX_NAMED).join(", ")} … ${all}` : places.join(", ")

/**
 * The cells of a sheet's part that have a formula and no result, as programs that write a workbook without working it
 * out leave them. SheetJS drops such a cell, and with its formulas on takes far longer.
 */
function unsolved(content: Uint8Array) {
  const cells: string[] = []
  const text = (from: number, to: number) => UTF8.decode(content.subarray(from, to))
  // Few letters but those of a formula's own tags are an f, and one byte is quick to look for.
  for (let at = content.indexOf(0x66); at >= 0; at = content.indexOf(0x66, at + 1)) {
    const next = content[at + 1]
    if ((content[at - 1] !== 0x3c && content[at - 1] !== 0x3a) || (next !== 0x3e && next !== 0x20 && next !== 0x2f))
      continue
    const open = content.indexOf(0x3e, at)
    const close = content[open - 1] === 0x2f ? open - 1 : content.indexOf(0x3c, open)
    if (open < 0 || close < 0) break
    if (content[close] === 0x3c && content[close + 1] !== 0x2f) continue
    const end = content.indexOf(0x3e, close) + 1
    // Nearly every one goes on with `<v>` and a result.
    if (content[end + 1] === 0x76 && content[end + 2] === 0x3e && content[end + 3] !== 0x3c) continue
    if (/^\s*<(?:\w+:)?v(?:\s[^<>]*)?(?<!\/)>[^<]/.test(text(end, end + 200))) continue
    // A formula of a rule or a chart stands in no cell. One that comes to an empty text says that it is a text.
    const start = content.lastIndexOf(0x3c, content.lastIndexOf(0x3c, at) - 1)
    const cell = /^<(?:\w+:)?c(\s[^<>]*)>\s*<(?:\w+:)?$/.exec(text(start, at))?.[1]
    const address = cell && !/\st=["']str["']/.test(cell) && /\sr=["']([A-Z]+\d+)["']/.exec(cell)?.[1]
    if (address) cells.push(address)
  }
  return cells
}

const XML_ATTRIBUTES = `((?:\\s+[\\w:.-]+=(?:"[^"<>]*"|'[^'<>]*'))*)\\s*`
const XML_VALUE = (name: string) => `(?:\\s*<\\1${name}${XML_ATTRIBUTES}(?:/>|>([^<]*)</\\1${name}>))?`
const SHEET_ROW = new RegExp(`\\s*<(\\w+:)?row${XML_ATTRIBUTES}(?:/>|>([^]*?)</\\1row>)`, "y")
const SHEET_CELL = new RegExp(
  `\\s*<(\\w+:)?c${XML_ATTRIBUTES}(?:/>|>${XML_VALUE("f")}${XML_VALUE("v")}(?:\\s*<\\1(is|extLst)[\\s>](?:(?!<\\1(?:c|row|is)[\\s/>])[^])*?</\\1\\7>)*\\s*</\\1c>)`,
  "y",
)

const SHEET_LIST = "xl/workbook.xml"
const SHEET_TEXTS = "xl/sharedStrings.xml"
const SHEET_STYLES = "xl/styles.xml"
const SHEET_KINDS = "[Content_Types].xml"
const SHEET_PART = /^xl\/worksheets\/[^/]+\.xml$/i
/** A sheet that is no table: a chart alone, or a dialog or macros of old. */
const SHEET_OTHER = /^xl\/(?:chart|dialog|macro|intlMacro)sheets\/[^/]+\.xml$/i
const sheetAt = (index: number) => `xl/worksheets/sheet${index + 1}.xml`

/**
 * Puts what a damaged workbook lost of the list of its sheets back among its parts, from the sheets there are, and gives
 * where each is, which got a number for a name, which names are left over, and whether the list lacks some. Programs
 * other than Excel write the list after the sheets and what kind of part each is last of all, so a download that broke
 * off has neither.
 */
function relisted(
  parts: Map<string, Uint8Array>,
  all: readonly string[],
  links: ReadonlyMap<string, Relation>,
  kinds: boolean,
) {
  const place = (name: string) => Number(/\d+(?=\.xml$)/i.exec(name)?.[0] ?? 0)
  const there = [...parts.keys()].filter((name) => SHEET_PART.test(name)).sort((a, b) => place(a) - place(b))
  if (!there.length) return
  const list = UTF8.decode(parts.get(SHEET_LIST))
  const named = [...list.matchAll(/<(?:\w+:)?sheet(\s[^<>]*)>/g)].map(([, attributes], index) => {
    const link = links.get(attribute(attributes, "\\w+:id") ?? "")
    return {
      name: attribute(attributes, "name") ?? "",
      state: attribute(attributes, "state") ?? "visible",
      ...(link ?? { type: `${XML_LINKS}/worksheet`, target: sheetAt(index) }),
      tied: !!link,
    }
  })
  // A sheet that is no table has a name in the list as well, and with one among them the names no longer go with the
  // tables in their order.
  const others = all.filter((name) => SHEET_OTHER.test(name)).length
  const loose = others ? named.filter((sheet) => !sheet.tied) : []
  const known = named.filter((sheet) => !loose.includes(sheet))
  const names = new Set(named.map((sheet) => sheet.name))
  const lost = there
    .filter((target) => !known.some((sheet) => sheet.target === target))
    .map((target, index) => {
      const number = `시트 ${known.length + index + 1}`
      const name = names.has(number) ? `${number} (이름 모름)` : number
      return { name, state: "visible", type: `${XML_LINKS}/worksheet`, target }
    })
  const put = (name: string, content: string) => void parts.set(name, new TextEncoder().encode(content))
  if (lost.length || !kinds) {
    const kind = (name: string, type: string) =>
      parts.has(name) || name === SHEET_LIST
        ? `<Override PartName="/${name}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`
        : ""
    put(
      SHEET_KINDS,
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${[
        kind(SHEET_LIST, "sheet.main"),
        kind(SHEET_TEXTS, "sharedStrings"),
        kind(SHEET_STYLES, "styles"),
        ...there.map((name) => kind(name, "worksheet")),
      ].join("")}</Types>`,
    )
  }
  if (!lost.length && !loose.length) return
  const sheets = [...known, ...lost].map((sheet, index) => ({ ...sheet, id: `rId${index + 1}` }))
  // Whether days count from 1904 stands before the sheets.
  const properties = /<(?:\w+:)?workbookPr(\s[^<>]*?)\/?>/.exec(list)?.[1] ?? ""
  put(
    SHEET_LIST,
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${XML_LINKS}"><workbookPr${properties}/><sheets>${sheets
      .map(
        (sheet, index) =>
          `<sheet name="${sheet.name}" sheetId="${index + 1}" state="${sheet.state}" r:id="${sheet.id}"/>`,
      )
      .join("")}</sheets></workbook>`,
  )
  put(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map((sheet) => `<Relationship Id="${sheet.id}" Type="${sheet.type}" Target="/${sheet.target}"/>`)
      .join("")}</Relationships>`,
  )
  return {
    links: new Map(sheets.map((sheet) => [sheet.id, sheet])),
    unnamed: new Set(lost.map((sheet) => sheet.name)),
    loose: loose.map(
      (sheet) => first(parseXml(`<sheet name="${sheet.name}"/>`), "sheet")?.attributes.name ?? sheet.name,
    ),
    short: loose.length ? named.length < there.length + others : lost.length > 0,
  }
}

const XML_LINKS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

/** The list of a workbook's texts that lost its end, ended after the last one that is whole. */
function soundTexts(list: string) {
  const root = /<((?:\w+:)?)sst[\s>]/.exec(list)
  const end = root ? list.lastIndexOf(`</${root[1]}si>`) : -1
  return root && end >= 0 ? `${list.slice(0, end)}</${root[1]}si></${root[1]}sst>` : list
}

/** Whether a cell of a sheet names a text past those there are. */
function namesLost(sheet: string, texts: number) {
  for (const [, index] of sheet.matchAll(/\st=["']s["'][^<>]{0,200}>\s*<(?:\w+:)?v>(\d+)</g))
    if (Number(index) >= texts) return true
  return false
}

/**
 * A sheet that lost the end of its rows, or the texts some name, ended after the last one before that. What comes after
 * damage may repeat rows from before it with other values, so they are taken only while each goes on right where the one
 * before it ended, with a higher number and nothing but cells of its own.
 */
function soundRows(sheet: string, texts: number, nameless: boolean) {
  const open = /<((?:\w+:)?)sheetData(?:\s[^<>]*)?(?<!\/)>/.exec(sheet)
  if (!open || (sheet.includes(`</${open[1]}sheetData>`) && !nameless)) return
  let end = open.index + open[0].length
  let last = 0
  for (;;) {
    SHEET_ROW.lastIndex = end
    const row = SHEET_ROW.exec(sheet)
    if (!row) break
    const number = Number(attribute(row[2], "r") ?? last + 1)
    if (!(number > last && number <= MAX_SHEET_ROWS) || !soundCells(row[3] ?? "", number, texts)) break
    last = number
    end = SHEET_ROW.lastIndex
  }
  if (!last) return
  const range = /<(?:\w+:)?dimension(\s[^<>]*)>/.exec(sheet.slice(0, open.index))?.[1]
  const whole = Number(/\d+$/.exec(attribute(range ?? "", "ref") ?? "")?.[0] ?? 0)
  return {
    last,
    whole: whole > last && whole <= MAX_SHEET_ROWS ? whole : undefined,
    text: `${sheet.slice(0, end)}</${open[1]}sheetData></${open[1]}worksheet>`,
  }
}

const SHEET_TYPES = new Set(["b", "d", "e", "inlineStr", "n", "s", "str"])

function soundCells(cells: string, row: number, texts: number) {
  if (/[\0-\x08\x0b\x0c\x0e-\x1f\ufffd]/.test(cells)) return false
  let end = 0
  let column = ""
  for (;;) {
    SHEET_CELL.lastIndex = end
    const cell = SHEET_CELL.exec(cells)
    if (!cell) return !cells.slice(end).trim()
    end = SHEET_CELL.lastIndex
    const address = attribute(cell[2], "r")
    if (address !== undefined) {
      const [, letters, number] = /^([A-Z]{1,3})(\d+)$/.exec(address) ?? []
      if (Number(number) !== row || letters.length < column.length) return false
      if (letters.length === column.length && letters <= column) return false
      column = letters
    }
    const type = attribute(cell[2], "t") ?? "n"
    // What a kind no sheet has holds is left out, and the row would come without it.
    if (!SHEET_TYPES.has(type)) return false
    const value = cell[6] ?? ""
    if (type === "n" && !Number.isFinite(Number(value))) return false
    if (type === "s" && !(/^\d+$/.test(value) && Number(value) < texts)) return false
  }
}

const attribute = (attributes: string, name: string) =>
  new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`)
    .exec(attributes)
    ?.slice(1)
    .find((value) => value !== undefined)

/** Whether an XML part ends with the end of what it begins with; one cut short has lost what came after. */
function closed(content: Uint8Array) {
  const root = /<([A-Za-z_][\w.:-]*)/.exec(UTF8.decode(content.subarray(0, 2_000)).replace(/<[?!][^>]*>/g, ""))?.[1]
  if (!root) return true
  let last = content.length
  while (last > 0 && content[last - 1] <= 0x20) last--
  const end = UTF8.decode(content.subarray(Math.max(0, last - 2_000), last))
  return end.includes(`</${root}`) || (last < 2_000 && end.endsWith("/>"))
}

const CODE_PAGES = new Map([
  [932, "shift_jis"],
  [936, "gbk"],
  [949, "euc-kr"],
  [950, "big5"],
] as const)

/**
 * What a workbook's texts say. Excel 5.0/95 kept them in the code page it names, which SheetJS gives a byte a letter;
 * later ones keep them in Unicode.
 */
function sheetText(book: Uint8Array) {
  const data = view(book)
  if (book.length < 8 || (book[1] === 0x08 && data.getUint16(4, true) >= 0x0600)) return (text: string) => text
  let page = 949
  for (let at = 0; at + 6 <= Math.min(book.length, 64 * 1024); at += 4 + data.getUint16(at + 2, true)) {
    if (data.getUint16(at, true) !== 0x42) continue
    page = data.getUint16(at + 4, true)
    break
  }
  const label = [...CODE_PAGES].find(([number]) => number === page)?.[1]
  if (!label) return (text: string) => text
  return (text: string) => {
    if (!/[\x80-\xff]/.test(text) || /[^\x00-\xff]/.test(text)) return text
    try {
      // The last letter of one cut short may be half there, and is left out.
      const decoder = new TextDecoder(label, { fatal: true })
      return decoder.decode(
        Uint8Array.from(text, (letter) => letter.charCodeAt(0)),
        { stream: true },
      )
    } catch {
      return text
    }
  }
}

// A sound record may be a few numbers short, never this many.
const MOST_PAST = 10_000

type SheetRecord = Uint8Array & { l: number }
type ReadShift = (this: SheetRecord, size: number, kind?: string) => unknown

/**
 * Runs SheetJS with nothing it reads going past the end of its record. In a damaged file a count or the length of a text
 * may be missing or billions, and SheetJS counts up or down to it whatever it is, for ever when it is no number. It puts
 * its reader on each record by assignment, so a setter all of them inherit can stand in between; nothing else runs until
 * the call is over and it is gone.
 */
function withBoundedReads<Value>(run: () => Value) {
  let bounded = false
  Object.defineProperty(Uint8Array.prototype, "read_shift", {
    configurable: true,
    set(this: SheetRecord, read: ReadShift) {
      let past = 0
      const value: ReadShift = function (size, kind) {
        const left = Math.max(0, this.length - this.l)
        // A list that says it has billions, all of them past the end.
        if (left === 0 && ++past > MOST_PAST) {
          bounded = true
          throw new Error("a record is far shorter than it says")
        }
        // Without a kind, or with one of a letter, it is a number of so many bytes. Some sound records are a number or
        // two short of what SheetJS looks for, so only a text tells of damage.
        if (kind === undefined || kind.length < 2) {
          if (Math.abs(size) <= left) return read.call(this, size, kind)
          this.l = this.length
          return 0
        }
        if (kind === "cstr" || kind === "_wstr" ? this.indexOf(0, this.l) >= 0 : size >= 0 && size <= left)
          return read.call(this, size, kind)
        bounded = true
        if (kind !== "cstr" && kind !== "_wstr") return read.call(this, size > left ? left : 0, kind)
        this.l = this.length
        return ""
      }
      Object.defineProperty(this, "read_shift", { configurable: true, writable: true, value })
    },
  })
  try {
    return { value: run(), bounded }
  } finally {
    delete (Uint8Array.prototype as { read_shift?: ReadShift }).read_shift
  }
}

// Office Open XML

async function docx(archive: Zip) {
  const document = await archive.xml("word/document.xml")
  const body = document && first(document, "w:document", "w:body")
  if (!body) throw new Unreadable("it has no document body; it may be damaged")
  // Headings come from a style's name or outline level, and list items also from numbering a style carries, as
  // "List Bullet 2" does at the second level.
  const styles = new Map(
    elements((await archive.xml("word/styles.xml")) ?? EMPTY, "w:styles", "w:style").map((style) => {
      const name = first(style, "w:name")?.attributes["w:val"] ?? ""
      const properties = first(style, "w:pPr")
      return [
        style.attributes["w:styleId"],
        {
          heading: name === "Title" ? 1 : Number(/^heading (\d)$/i.exec(name)?.[1] ?? outline(properties)),
          list: first(properties, "w:numPr") ? Number(/ (\d)$/.exec(name)?.[1] ?? 1) - 1 : undefined,
        },
      ] as const
    }),
  )
  const relations = [...(await relationships(archive, "word/document.xml")).values()]
  // Notes are numbered as the text refers to them, as Word numbers them.
  const numbered: Record<NoteKind, string[]> = { footnote: [], endnote: [] }
  const reader = { styles, inline: docxInline(numbered) }
  const content = docxBlocks(body, reader)
  const part = async (type: string) => {
    const target = relations.find((relation) => relation.type.endsWith(`/${type}`))?.target
    return (target !== undefined && (await archive.xml(target))) || EMPTY
  }
  const said = (node: Element) => docxBlocks(node, reader).filter(Boolean).join("\n").trim()
  const notes = async (kind: NoteKind) => {
    const all = new Map(
      elements(await part(`${kind}s`), `w:${kind}s`, `w:${kind}`).map((note) => [note.attributes["w:id"], said(note)]),
    )
    return numbered[kind].flatMap((id, index) =>
      all.get(id) ? [`${noteMark(kind, index + 1)}: ${all.get(id)!.replace(/\s*\n\s*/g, " ")}`] : [],
    )
  }
  // First, even and other pages may each have a header of their own, which shows only when the document says so.
  const links = await relationships(archive, "word/document.xml")
  const even = docxOn(first((await archive.xml("word/settings.xml")) ?? EMPTY, "w:settings", "w:evenAndOddHeaders"))
  const pages = descendants(body, "w:sectPr")
  const repeated = async (type: "header" | "footer") => {
    const shown = pages.flatMap((page) =>
      elements(page, `w:${type}Reference`).filter((reference) => {
        const kind = reference.attributes["w:type"]
        return kind === "even" ? even : kind === "first" ? docxOn(first(page, "w:titlePg")) : true
      }),
    )
    const targets = new Set(shown.flatMap((reference) => links.get(reference.attributes["r:id"])?.target ?? []))
    const texts = await Promise.all(
      [...targets].map(async (target) => withoutPages(said(markPages((await archive.xml(target)) ?? EMPTY)))),
    )
    return [...new Set(texts.filter(Boolean))]
  }

  return lines([
    ...content,
    ...section("각주", await notes("footnote")),
    ...section("미주", await notes("endnote")),
    ...section(
      "메모",
      elements(await part("comments"), "w:comments", "w:comment").flatMap((comment) => {
        const text = said(comment).replace(/\s*\n\s*/g, " ")
        return text ? [`- ${comment.attributes["w:author"] ? `${comment.attributes["w:author"]}: ` : ""}${text}`] : []
      }),
    ),
    ...section("머리말", await repeated("header")),
    ...section("꼬리말", await repeated("footer")),
    ...section("스마트아트", await diagrams(archive, relations)),
    ...(await charts(archive, relations)),
  ])
}

/** A header with a mark in each paragraph a page's number is worked out in. */
function markPages(node: Element): Element {
  if (node.name === "w:p") {
    const codes = [
      ...descendants(node, "w:fldSimple").map((field) => field.attributes["w:instr"] ?? ""),
      descendants(node, "w:instrText")
        .flatMap((code) => code.children.filter((child) => typeof child === "string"))
        .join(""),
    ]
    if (codes.some((code) => /\b(?:PAGE|NUMPAGES|SECTIONPAGES)\b/i.test(code)))
      return { ...node, children: [...node.children, { name: "w:t", attributes: {}, children: [PAGE_MARK] }] }
  }
  return { ...node, children: node.children.map((child) => (typeof child === "string" ? child : markPages(child))) }
}

type NoteKind = "footnote" | "endnote"

const noteMark = (kind: NoteKind, number: number) => `[^${kind === "endnote" ? "e" : ""}${number}]`

// A page's number in a header comes from a field; a number typed there, such as a year, is what the document says.
const PAGE_FIELD = /^\s*(?:PAGE|NUMPAGES|SECTIONPAGES)\b/i
const PAGE_MARK = "\ufdd4"
/** No more than a page's number, such as - 3 - or 3 / 12쪽, once its mark is gone. */
const PAGE_NUMBER =
  /^[-–—\s]*(?:제?\s*\d{1,4}\s*(?:쪽|페이지|면)?(?:\s*(?:[/-]|of)\s*\d{1,4})?)?\s*(?:쪽|페이지|면)?[-–—\s]*$/

/** The lines of a header but for those that are a page's number. */
const withoutPages = (text: string) =>
  text
    .split("\n")
    .filter((line) => !line.includes(PAGE_MARK) || !PAGE_NUMBER.test(line.replaceAll(PAGE_MARK, "").trim()))
    .join("\n")
    .replaceAll(PAGE_MARK, "")
    .trim()

// What a document says outside its body, under a heading of its own after it.
const section = (title: string, content: readonly string[]) => (content.length ? ["", `### ${title}`, ...content] : [])

type DocxStyles = Map<string, { readonly heading: number; readonly list?: number }>

type DocxReader = { readonly styles: DocxStyles; readonly inline: Inline }

function docxBlocks(node: Element, reader: DocxReader): string[] {
  return node.children.flatMap((child) => {
    if (typeof child === "string") return []
    if (child.name === "w:p") return [docxParagraph(child, reader)]
    if (child.name === "w:tbl")
      return [
        table(
          elements(child, "w:tr")
            .filter((row) => !first(row, "w:trPr", "w:del"))
            .map((row) =>
              elements(row, "w:tc").flatMap((cell) => {
                const span = within(first(cell, "w:tcPr", "w:gridSpan")?.attributes["w:val"], OFFICE_COLUMNS) ?? 1
                const down = first(cell, "w:tcPr", "w:vMerge")
                const content =
                  down && down.attributes["w:val"] !== "restart"
                    ? DITTO
                    : docxBlocks(cell, reader).filter(Boolean).join("\n")
                return [content, ...Array<string>(Math.max(0, span - 1)).fill("")]
              }),
            ),
          OFFICE_COLUMNS,
        ),
      ]
    // Content controls, custom XML and similar wrappers hold ordinary blocks.
    return docxBlocks(child, reader)
  })
}

function docxParagraph(paragraph: Element, { styles, inline: rules }: DocxReader) {
  const properties = first(paragraph, "w:pPr")
  const content = inline(paragraph, rules).trimEnd()
  if (content.trim() === "") return ""
  const style = styles.get(first(properties, "w:pStyle")?.attributes["w:val"] ?? "")
  const level = style?.heading || outline(properties)
  if (level > 0) return `${"#".repeat(Math.min(level, 6))} ${content.trim()}`
  const numbering = first(properties, "w:numPr")
  // Numbering ID 0 turns off the numbering the paragraph's style would apply.
  const list =
    first(numbering, "w:numId")?.attributes["w:val"] === "0"
      ? undefined
      : numbering
        ? Number(first(numbering, "w:ilvl")?.attributes["w:val"] ?? style?.list ?? 0)
        : style?.list
  if (list === undefined) return content
  return `${"  ".repeat(list)}- ${content.trim()}`
}

// Word's outline levels count from 0; 9 means body text.
function outline(properties: Element | undefined) {
  const level = Number(first(properties, "w:outlineLvl")?.attributes["w:val"] ?? 9)
  return level < 9 ? level + 1 : 0
}

function docxInline(numbered: Record<NoteKind, string[]>): Inline {
  const note = (kind: NoteKind) => (node: Element) => {
    // A note that numbers itself with a mark of its own has the mark as text.
    if (node.attributes["w:customMarkFollows"]) return ""
    return noteMark(kind, numbered[kind].push(node.attributes["w:id"] ?? ""))
  }
  /** A part of a formula by its element's name, in brackets where it is more than one number or name. */
  const part = (node: Element): MathPart =>
    Object.assign(
      (name: string, whole = false) => {
        const text = inline(first(node, name) ?? EMPTY, rules).trim()
        return whole || /^(?:[\p{L}\p{N}.,]*|\([^()]*\))$/u.test(text) ? text : `(${text})`
      },
      { all: (from: Element, name: string) => elements(from, name).map((item) => inline(item, rules).trim()) },
    )
  const rules: Inline = {
    text: new Set(["w:t", "m:t"]),
    breaks: {
      "w:tab": "\t",
      "w:br": "\n",
      "w:cr": "\n",
      "w:noBreakHyphen": "-",
      "w:footnoteReference": note("footnote"),
      "w:endnoteReference": note("endnote"),
      "w:sym": (node) =>
        markOf(node.attributes["w:font"], Number.parseInt(node.attributes["w:char"] ?? "", 16)) ?? "(기호)",
      // The box of a form made before content controls, whose state is a property rather than text.
      "w:checkBox": (node) => (docxOn(first(node, "w:checked") ?? first(node, "w:default")) ? "☑" : "☐"),
      "w:r": (node) => {
        const text = inline(node, rules)
        const fonts = first(node, "w:rPr", "w:rFonts")?.attributes
        const font = fonts?.["w:ascii"] ?? fonts?.["w:hAnsi"] ?? ""
        // A letter set in a symbol font is drawn as one of its marks, such as þ for a ticked box; Hangul, which the font
        // has none of, and marks not known stay as they are written.
        return font in SYMBOLS ? [...text].map((letter) => markOf(font, letter.charCodeAt(0)) ?? letter).join("") : text
      },
      ...MATH.reduce<Inline["breaks"]>((all, [name, say]) => ({ ...all, [name]: (node) => say(part(node), node) }), {}),
    },
    // Properties hold tab stops, not tabs; deleted revisions, the place text was moved from and field codes are not
    // visible text, and a fallback repeats its alternate content for older readers.
    skip: new Set(["w:pPr", "w:rPr", "w:del", "w:moveFrom", "w:instrText", "w:delInstrText", "mc:Fallback"]),
    paragraph: "w:p",
  }
  return rules
}

type MathPart = {
  (name: string, whole?: boolean): string
  /** Each of a shape's parts of one name, as they are. */
  readonly all: (node: Element, name: string) => readonly string[]
}

// How the shapes of a formula are written on one line.
const MATH: readonly (readonly [name: string, say: (part: MathPart, node: Element) => string])[] = [
  ["m:f", (part) => `${part("m:num")}/${part("m:den")}`],
  ["m:sSup", (part) => `${part("m:e")}^${part("m:sup")}`],
  ["m:sSub", (part) => `${part("m:e")}_${part("m:sub")}`],
  ["m:sSubSup", (part) => `${part("m:e")}_${part("m:sub")}^${part("m:sup")}`],
  ["m:rad", (part) => `${part("m:deg", true)}√(${part("m:e", true)})`],
  [
    "m:nary",
    (part, node) => {
      const sign = first(node, "m:naryPr", "m:chr")?.attributes["m:val"] ?? "∫"
      const range = [part("m:sub", true), part("m:sup", true)].filter(Boolean).join("~")
      return `${sign}${range && `[${range}]`}(${part("m:e", true)})`
    },
  ],
  [
    "m:d",
    (part, node) => {
      const [open, close, apart] = ["m:begChr", "m:endChr", "m:sepChr"].map(
        (name) => first(node, "m:dPr", name)?.attributes["m:val"],
      )
      return `${open ?? "("}${part.all(node, "m:e").join(` ${apart ?? "|"} `)}${close ?? ")"}`
    },
  ],
  ["m:eqArr", (part, node) => part.all(node, "m:e").join("; ")],
  [
    "m:m",
    (part, node) =>
      `[${elements(node, "m:mr")
        .map((row) => part.all(row, "m:e").join(", "))
        .join("; ")}]`,
  ],
  ["m:func", (part) => `${part("m:fName", true)}(${part("m:e", true)})`],
  ["m:limLow", (part) => `${part("m:e", true)}[${part("m:lim", true)}]`],
  ["m:limUpp", (part) => `${part("m:e", true)}[${part("m:lim", true)}]`],
]

/** An on-off property, which is on when it is there and says nothing else. */
const docxOn = (node: Element | undefined) =>
  node !== undefined && !["0", "false", "off"].includes(node.attributes["w:val"] ?? "")

// The marks of the symbol fonts Korean forms tick their boxes with.
const SYMBOLS: Readonly<Record<string, Readonly<Record<number, string>>>> = {
  Wingdings: {
    0x6c: "●",
    0x6e: "■",
    0x6f: "☐",
    0x75: "◆",
    0xa1: "○",
    0xa7: "▪",
    0xa8: "☐",
    0xd8: "➢",
    0xe0: "→",
    0xfb: "✗",
    0xfc: "✓",
    0xfd: "☒",
    0xfe: "☑",
  },
  "Wingdings 2": { 0x4f: "✗", 0x50: "✓", 0x51: "☒", 0x52: "☑", 0x53: "☒", 0xa3: "☐" },
  Symbol: { 0xa3: "≤", 0xb1: "±", 0xb3: "≥", 0xb4: "×", 0xb7: "•", 0xb8: "÷", 0xb9: "≠" },
}

/** A symbol font's mark by its code, or by that in the private area Word keeps it in; nothing for any other letter. */
const markOf = (font: string | undefined, code: number) =>
  code < 0x100 || (code >= 0xf000 && code < 0xf100) ? SYMBOLS[font ?? ""]?.[code & 0xff] : undefined

async function pptx(archive: Zip) {
  const presentation = await archive.xml("ppt/presentation.xml")
  if (!presentation) throw new Unreadable("it has no presentation part; it may be damaged")
  const slides = await relationships(archive, "ppt/presentation.xml")
  const parts = elements(presentation, "p:presentation", "p:sldIdLst", "p:sldId").flatMap((slide) => {
    const part = slides.get(slide.attributes["r:id"])?.target
    return part === undefined ? [] : [part]
  })
  const rendered = await Promise.all(
    parts.map(async (part, index) => {
      const slide = await archive.xml(part)
      if (!slide) return `## 슬라이드 ${index + 1}\n(이 슬라이드는 읽지 못했어요.)`
      const title = descendants(slide, "p:sp").find((shape) => ["title", "ctrTitle"].includes(placeholder(shape) ?? ""))
      const relations = [...(await relationships(archive, part)).values()]
      const notes = relations.find((item) => item.type.endsWith("/notesSlide"))
      const notesText = descendants((await archive.xml(notes?.target ?? "")) ?? EMPTY, "p:sp")
        .filter((shape) => placeholder(shape) === "body")
        .flatMap((shape) => drawing(shape))
      const comments = (
        await Promise.all(
          relations
            .filter((item) => item.type.endsWith("/comments"))
            .map(async (item) => {
              const root = (await archive.xml(item.target)) ?? EMPTY
              return [
                ...descendants(root, "p:text").map((node) => inline(node, DRAWING_INLINE, true).trim()),
                ...descendants(root, "p188:txBody").map((node) => drawing(node).join(" ")),
              ]
            }),
        )
      )
        .flat()
        .filter(Boolean)
        .map((text) => `- ${text}`)
      return [
        `## 슬라이드 ${index + 1}${title ? `: ${drawing(title).join(" ")}` : ""}`,
        ...drawing(slide, title),
        ...(archive.torn.get(part) === "cut" ? ["(이 슬라이드는 여기까지만 읽었어요.)"] : []),
        ...(await diagrams(archive, relations)),
        ...(await charts(archive, relations)),
        ...(notesText.length === 0 ? [] : ["### 발표자 노트", ...notesText]),
        ...section("메모", comments),
      ].join("\n")
    }),
  )
  return rendered.join("\n\n")
}

function placeholder(shape: Element) {
  return first(shape, "p:nvSpPr", "p:nvPr", "p:ph")?.attributes.type
}

// DrawingML text: paragraphs and tables, in document order, leaving out one shape such as the title.
function drawing(node: Element, omit?: Element): string[] {
  return node.children.flatMap((child) => {
    if (typeof child === "string" || child === omit || child.name === "mc:Fallback") return []
    if (child.name === "a:p") {
      const content = inline(child, DRAWING_INLINE).trimEnd()
      return content.trim() === "" ? [] : [content]
    }
    if (child.name === "a:tbl")
      return [
        table(
          elements(child, "a:tr").map((row) =>
            elements(row, "a:tc").map((cell) =>
              cell.attributes.hMerge ? "" : cell.attributes.vMerge ? DITTO : drawing(cell).join("\n"),
            ),
          ),
          OFFICE_COLUMNS,
        ),
      ]
    return drawing(child, omit)
  })
}

// A cell merged with the one above it, which an empty cell is not.
const DITTO = "〃"

type Relation = { readonly type: string; readonly target: string }

/** The words of a slide's SmartArt, which it keeps in parts of their own. */
async function diagrams(archive: Zip, relations: readonly Relation[]) {
  const parts = relations.filter((relation) => relation.type.endsWith("/diagramData"))
  return (await Promise.all(parts.map(async (part) => drawing((await archive.xml(part.target)) ?? EMPTY)))).flat()
}

/** The numbers each chart of a part draws, as it keeps them beside the drawing. */
async function charts(archive: Zip, relations: readonly Relation[]) {
  const parts = relations.filter((relation) => relation.type.endsWith("/chart"))
  const rendered = await Promise.all(
    parts.map(async (part) => {
      const root = (await archive.xml(part.target)) ?? EMPTY
      // A point left empty is not there, so each stands at the place its number gives.
      const points = (node: Element | undefined) =>
        (node ? descendants(node, "c:pt") : []).reduce<string[]>((all, point) => {
          const index = Number(point.attributes.idx ?? all.length)
          if (index >= 0 && index < MAX_POINTS)
            all[index] = inline(first(point, "c:v") ?? EMPTY, CHART_INLINE, true).trim()
          return all
        }, [])
      // Labels in tiers, such as quarters under years, keep each tier apart, the innermost first; an outer one stands
      // for all that follow until the next.
      const labels = (node: Element | undefined) => {
        const tiers = (node ? descendants(node, "c:lvl") : []).map(points)
        if (tiers.length < 2) return points(node)
        return Array.from(tiers[0], (label, index) =>
          [...tiers.slice(1).toReversed(), [label]]
            .map((tier) => tier.slice(0, index + 1).findLast(Boolean) ?? "")
            .filter(Boolean)
            .join(" "),
        )
      }
      const all = descendants(root, "c:ser")
      const title = descendants(root, "c:title").flatMap((node) => drawing(node))[0] ?? ""
      const heading = ["", `### 차트${title ? `: ${title}` : ""}`]
      const names = all.map((item) => points(first(item, "c:tx")).join(" "))
      // Each group of a scattering of points has places of its own.
      if (all.some((item) => first(item, "c:xVal"))) {
        const rows = all.flatMap((item, at) => {
          const [across, up] = [points(first(item, "c:xVal")), points(first(item, "c:yVal"))]
          return Array.from({ length: Math.max(across.length, up.length) }, (_, index) => [
            names[at],
            across[index] ?? "",
            up[index] ?? "",
          ])
        })
        return rows.length ? [...heading, table([["", "가로", "세로"], ...rows])] : []
      }
      const series = all.map((item) => ({
        labels: labels(first(item, "c:cat")),
        values: points(first(item, "c:val")),
        // Labels that are dates are kept as the number of days Excel counts.
        date: dateFormat(
          descendants(first(item, "c:cat") ?? EMPTY, "c:formatCode").map((node) => inline(node, CHART_INLINE, true))[0],
        ),
      }))
      if (series.every((item) => item.values.length === 0)) return []
      const length = Math.max(0, ...series.flatMap((item) => [item.labels.length, item.values.length]))
      const named = series.find((item) => item.labels.length)
      const label = (index: number) => {
        const text = named?.labels[index] ?? ""
        return named?.date && /^\d{1,7}(?:\.0*)?$/.test(text) ? named.date(Number(text)) : text
      }
      return [
        ...heading,
        table([
          ["", ...names],
          ...Array.from({ length }, (_, index) => [label(index), ...series.map((item) => item.values[index] ?? "")]),
        ]),
      ]
    }),
  )
  return rendered.flat()
}

/** How a number format writes a count of days, when it writes a date; colours and quoted words are not its letters. */
function dateFormat(code: string | undefined) {
  const letters = (code ?? "").split(";")[0].replace(/\[[^\]]*\]|"[^"]*"|\\.|[_*]./g, "")
  if (!/[ymd]/i.test(letters) || /general/i.test(letters)) return undefined
  const [year, month, day] = [/y/i, /m/i, /d/i].map((letter) => letter.test(letters))
  return (days: number) => {
    const date = new Date(Date.UTC(1899, 11, 30 + days)).toISOString()
    return day ? date.slice(0, 10) : year ? date.slice(0, month ? 7 : 4) : `${Number(date.slice(5, 7))}월`
  }
}

const MAX_POINTS = 10_000
const CHART_INLINE: Inline = { text: new Set(["c:v", "c:formatCode"]), breaks: {}, skip: new Set(), paragraph: "" }

const DRAWING_INLINE: Inline = {
  text: new Set(["a:t"]),
  breaks: { "a:br": "\n" },
  skip: new Set(["a:pPr", "a:rPr", "a:endParaRPr"]),
  paragraph: "a:p",
}

// A part's relationships, with targets resolved against the part's folder.
async function relationships(archive: Zip, part: string) {
  const directory = part.slice(0, part.lastIndexOf("/") + 1)
  const rels = (await archive.xml(`${directory}_rels/${part.slice(directory.length)}.rels`)) ?? EMPTY
  return new Map(
    elements(rels, "Relationships", "Relationship").flatMap((item) => {
      if (item.attributes.TargetMode === "External") return []
      const target = item.attributes.Target ?? ""
      return [
        [
          item.attributes.Id,
          {
            type: item.attributes.Type ?? "",
            target: target.startsWith("/") ? target.slice(1) : resolve(directory, target),
          },
        ] as const,
      ]
    }),
  )
}

function resolve(directory: string, target: string) {
  return `${directory}${target}`
    .split("/")
    .reduce<string[]>((parts, part) => {
      if (part === "..") return parts.slice(0, -1)
      if (part === "." || part === "") return parts
      return [...parts, part]
    }, [])
    .join("/")
}

// HWPX (OWPML)

async function hwpx(archive: Zip) {
  const sections = archive.names
    .flatMap((name) => {
      const index = /^Contents\/section(\d+)\.xml$/i.exec(name)?.[1]
      return index === undefined ? [] : [{ name, index: Number(index) }]
    })
    .sort((a, b) => a.index - b.index)
  if (sections.length === 0) throw new Unreadable("it has no sections; it may be damaged or encrypted")
  const texts = await Promise.all(
    sections.map(async (section) => lines(hwpxBlocks((await archive.xml(section.name)) ?? EMPTY))),
  )
  return texts.join("\n\n")
}

function hwpxBlocks(node: Element): string[] {
  return node.children.flatMap((child) => {
    if (typeof child === "string") return []
    if (child.name === "hp:p") return [inline(child, HWPX_INLINE).trimEnd(), ...hwpxNested(child)]
    if (child.name === "hp:tbl") return [hwpxTable(child)]
    return hwpxBlocks(child)
  })
}

// Tables and text boxes anchored in a paragraph follow its own text; headers, footers and notes are left out.
function hwpxNested(node: Element): string[] {
  return node.children.flatMap((child) => {
    if (typeof child === "string" || child.name === "hp:t") return []
    if (child.name === "hp:tbl") return [hwpxTable(child)]
    if (child.name === "hp:drawText") return hwpxBlocks(child)
    if (HWPX_INLINE.skip.has(child.name)) return []
    return hwpxNested(child)
  })
}

// Cells carry their own addresses, so merged cells leave the cells they cover empty.
function hwpxTable(node: Element) {
  const grid: string[][] = []
  for (const row of elements(node, "hp:tr"))
    for (const cell of elements(row, "hp:tc")) {
      const address = first(cell, "hp:cellAddr")?.attributes
      const rowIndex = within(address?.rowAddr, MAX_ROWS) ?? grid.length
      grid[rowIndex] ??= []
      const column = within(address?.colAddr, MAX_COLUMNS) ?? grid[rowIndex].length
      grid[rowIndex][column] = hwpxBlocks(cell).filter(Boolean).join("\n")
    }
  // Rows no cell stands in are holes, which a filter leaves out.
  return table(grid.filter(() => true).map((row) => Array.from(row, (cell) => cell ?? "")))
}

const HWPX_INLINE: Inline = {
  text: new Set(["hp:t"]),
  breaks: { "hp:tab": "\t", "hp:lineBreak": "\n", "hp:fwSpace": " ", "hp:nbSpace": " ", "hp:hyphen": "-" },
  // Tables, text boxes, headers, footers and notes are blocks of their own.
  skip: new Set(["hp:tbl", "hp:drawText", "hp:ctrl", "hp:secPr", "hp:linesegarray", "hp:subList"]),
  paragraph: "hp:p",
}

// HWP 5.0: a compound file whose BodyText sections are record streams.

const HWPTAG_DOCUMENT_PROPERTIES = 0x10
const HWPTAG_PARA_HEADER = 0x42
const HWPTAG_PARA_TEXT = 0x43
// A paragraph's text, the shapes of its letters and lines, and the ranges it marks.
const HWP_PARAGRAPH = new Set([HWPTAG_PARA_TEXT, 0x44, 0x45, 0x46])
const HWPTAG_LIST_HEADER = 0x48
const HWPTAG_TABLE = 0x4d
// Controls stored inline as 8 code units: the code, its 12-byte payload and the code again.
const HWP_EXTENDED = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23])
const HWP_CHARACTERS = new Map([
  [9, "\t"],
  [10, "\n"],
  [24, "-"],
  [30, " "],
  [31, " "],
])

/** What the header of a Hangul document says of it: whether its streams are packed, locked or sealed. */
function hwpFlags(streams: Map<string, Uint8Array>) {
  const header = streams.get("/FileHeader")
  if (!header || header.length < 40 || !startsWith(header, HWP_MAGIC))
    // The names of a Hangul document's streams may be all that is left to tell that it is one.
    throw header || [...streams.keys()].some((name) => /^\/(?:BodyText\/|DocInfo$|Prv(?:Text|Image)$)/.test(name))
      ? ruined()
      : new Unreadable("it is cut short or damaged (끊겼거나 망가진 파일), or not an HWP document")
  return view(header).getUint32(36, true)
}

/** The records of a Hangul document's sections, whether some of them are lost or changed, and whether anything is. */
function hwpBody(streams: Map<string, Uint8Array>) {
  const flags = hwpFlags(streams)
  if (flags & 0b10) throw locked()
  if (flags & 0b100)
    throw new Unreadable("it is a distribution document (배포용 문서), whose text HWP encrypts", "sealed")
  const found = [...streams.keys()]
    .flatMap((name) => {
      // One its folder no longer leads to stands beside it.
      const index = /^\/(?:BodyText\/)?Section(\d+)$/.exec(name)?.[1]
      return index === undefined ? [] : [{ name, index: Number(index) }]
    })
    .sort((a, b) => a.index - b.index)
  if (found.length === 0) throw ruined()
  const read = (name: string) => hwpStream(streams.get(name) ?? new Uint8Array(), (flags & 0b1) !== 0)
  const sections = found.map((section) => read(section.name))
  // The first record of what they share says how many there are, which tells of a lost one after the last.
  const shared = streams.has("/DocInfo") ? read("/DocInfo") : undefined
  const [first] = shared?.whole ? hwpRecords(shared.content) : []
  const count =
    first?.tag === HWPTAG_DOCUMENT_PROPERTIES && first.body.length >= 2 ? view(first.body).getUint16(0, true) : 0
  const spoiled =
    sections.some((section) => !section.whole) ||
    found.length < count ||
    found.some((section, index) => section.index !== index) ||
    [...streams.keys()].some((name) => name.startsWith("/BodyText/") && !/^\/BodyText\/Section\d+$/.test(name))
  return {
    sections: sections.map((section) => section.content),
    spoiled,
    damaged: spoiled || shared?.whole === false,
  }
}

/** What a stream of a Hangul document holds as far as it goes, and whether that is all, as it was put in. */
function hwpStream(data: Uint8Array, packed: boolean) {
  if (!packed) return { content: data, whole: hwpFits(data) }
  // Some programs put the two letters of zlib before it, which nothing packed without them begins with.
  const plain = data[0] === 0x78 && ((data[0] << 8) | data[1]) % 31 === 0 ? data.subarray(2) : data
  let whole = true
  const { output, end } = inflate(plain, undefined, () => void (whole = false))
  const after = plain.subarray(end)
  // 한글 puts the check and the length of what it packed after it. Of one without them, its records tell.
  const sound =
    after.length < 8
      ? hwpFits(output)
      : view(after).getUint32(0, true) === crc32(output) && view(after).getUint32(4, true) === output.length
  return { content: output, whole: whole && sound }
}

/** Whether the records of a stream hang together and end where it does. */
function hwpFits(data: Uint8Array) {
  let last = { tag: 0, level: -1, end: 0 }
  for (const record of hwpRecords(data)) {
    const inside = record.level - last.level
    // Each stands in the one before it, or beside one that has it. A paragraph's text comes right after what says that
    // it is a paragraph, and how that looks at the latest.
    if (inside > 1) return false
    if (last.tag === HWPTAG_PARA_HEADER && inside > 0 && !HWP_PARAGRAPH.has(record.tag)) return false
    if (record.tag === HWPTAG_PARA_TEXT && last.tag !== HWPTAG_PARA_HEADER && last.tag !== HWPTAG_PARA_TEXT)
      return false
    // Its paragraph ends where it does, or two have run together, and none of its letters is nothing or half of one.
    if (record.tag === HWPTAG_PARA_TEXT && /[\0\ufffd]|\r[^]/.test(hwpLetters(record.body))) return false
    last = record
  }
  return last.end === data.length
}

// Records nest by level: a table's TABLE record and its cells' LIST_HEADER and paragraph records share one
// level, so any record at a shallower level ends the table.
function hwpSection(data: Uint8Array) {
  const output: string[] = []
  const tables: { level: number; grid: string[][][]; cell?: string[] }[] = []
  const target = () => tables.at(-1)?.cell ?? output
  const close = () => {
    const rows = (tables.pop()?.grid ?? [])
      .filter(() => true)
      .map((row) => Array.from(row, (cell) => (cell ?? []).join("\n")))
    // A table inside a cell keeps its rows on separate lines of that cell.
    target().push(tables.length === 0 ? table(rows) : rows.map((row) => row.join(" | ")).join("\n"))
  }
  for (const record of hwpRecords(data)) {
    while (tables.length > 0 && record.level < tables[tables.length - 1].level) close()
    const current = tables.at(-1)
    if (record.tag === HWPTAG_TABLE) tables.push({ level: record.level, grid: [] })
    if (record.tag === HWPTAG_LIST_HEADER && current && record.level === current.level && record.body.length >= 12) {
      const body = view(record.body)
      const row = body.getUint16(10, true)
      const cell: string[] = []
      current.grid[row] ??= []
      current.grid[row][within(body.getUint16(8, true), MAX_COLUMNS) ?? current.grid[row].length] = cell
      current.cell = cell
    }
    if (record.tag === HWPTAG_PARA_TEXT) target().push(hwpText(record.body).trimEnd())
  }
  while (tables.length > 0) close()
  return lines(output)
}

function* hwpRecords(data: Uint8Array) {
  const reader = view(data)
  for (let position = 0; position + 4 <= data.length; ) {
    const header = reader.getUint32(position, true)
    const extended = header >>> 20 === 0xfff
    const start = position + (extended ? 8 : 4)
    const size = extended && start <= data.length ? reader.getUint32(position + 4, true) : header >>> 20
    const end = start + size
    yield { tag: header & 0x3ff, level: (header >>> 10) & 0x3ff, body: data.subarray(start, end), end }
    position = end
  }
}

/** The letters of a paragraph and the codes of its controls, without what those carry. */
function hwpLetters(body: Uint8Array) {
  // UTF-16 code units map one to one onto string characters, so controls can be skipped by position.
  const units = UTF16.decode(body.subarray(0, body.length - (body.length % 2)))
  const output: string[] = []
  for (let position = 0; position < units.length; position += HWP_EXTENDED.has(units.charCodeAt(position)) ? 8 : 1)
    output.push(units[position])
  return output.join("")
}

const hwpText = (body: Uint8Array) =>
  hwpLetters(body).replace(/[\0-\x1f]/g, (control) => HWP_CHARACTERS.get(control.charCodeAt(0)) ?? "")

// Word 97-2003: the piece table in the table stream maps the main text's characters into WordDocument.

const WORD_CHARACTERS = new Map([
  [0x0b, "\n"],
  [0x0c, "\n"],
  [0x0d, "\n"],
  [0x1e, "-"],
])

function doc(streams: Map<string, Uint8Array>) {
  const word = streams.get("/WordDocument")
  const data = word && view(word)
  if (!word || !data || word.length < 0x200 || data.getUint16(0, true) !== 0xa5ec)
    throw new Unreadable("it is not a valid Word 97-2003 document")
  if (data.getUint16(2, true) < 0xc1) throw new Unreadable("Word 6.0/95 and older documents are not supported", "old")
  const flags = data.getUint16(0x0a, true)
  if (flags & 0x100) throw locked()
  const tableStream = streams.get(flags & 0x200 ? "/1Table" : "/0Table")
  if (!tableStream) throw new Unreadable("it has no text table; it may be damaged")
  // The FIB's variable-length arrays each follow their own count: FibRgW, FibRgLw, then FibRgFcLcb.
  const longs = 34 + data.getUint16(32, true) * 2 + 2
  const pairs = longs + data.getUint16(longs - 2, true) * 4 + 2
  // The body comes first, then the footnotes, headers, macros, comments, endnotes and text boxes, each with a length.
  const lengths = [12, 16, 20, 24, 28, 32, 36, 40].map((offset) => data.getUint32(longs + offset, true))
  const characters = lengths.reduce((sum, length) => sum + length, 0)
  const clxStart = data.getUint32(pairs + 33 * 8, true)
  const clx = tableStream.subarray(clxStart, clxStart + data.getUint32(pairs + 33 * 8 + 4, true))
  const clxData = view(clx)
  let position = 0
  while (clx[position] === 0x01) position += 3 + clxData.getUint16(position + 1, true)
  if (clx[position] !== 0x02) throw new Unreadable("its text table is damaged")
  const plc = clx.subarray(position + 5, position + 5 + clxData.getUint32(position + 1, true))
  const plcData = view(plc)
  const count = Math.floor((plc.length - 4) / 12)
  const place = (index: number) =>
    [data.getUint32(pairs + index * 8, true), data.getUint32(pairs + index * 8 + 4, true)] as const
  const properties = (index: number, paragraphs: boolean) =>
    wordProperties(
      word,
      tableStream,
      ...place(index),
      paragraphs ? (streams.get("/Data") ?? new Uint8Array()) : undefined,
    )
  const runs = properties(12, false)
  const gone = runs.filter((run) => wordFlag(run.values, WORD_DELETED))
  const marks = wordMarks(runs, wordFonts(tableStream, ...place(15)))
  // A cell and a row end with the same character, so what tells them apart is what the paragraph says it is. By the
  // place each such paragraph ends at.
  const ends = new Map<number, string>(
    properties(13, true).flatMap((run) => {
      const mark = wordFlag(run.values, WORD_ROW_END)
        ? ROW_END
        : wordFlag(run.values, WORD_INNER_CELL) && !wordFlag(run.values, WORD_INNER_ROW_END)
          ? INNER_CELL
          : wordFlag(run.values, WORD_IN_TABLE) && IN_CELL
      return mark ? [[run.to, mark] as const] : []
    }),
  )
  const pieces: string[] = []
  for (let index = 0, remaining = characters; index < count && remaining > 0; index++) {
    const length = Math.min(plcData.getUint32((index + 1) * 4, true) - plcData.getUint32(index * 4, true), remaining)
    const location = plcData.getUint32((count + 1) * 4 + index * 8 + 2, true)
    // Compressed pieces store one Windows-1252 byte per character at half the recorded offset.
    const size = location & 0x40000000 ? 1 : 2
    const offset = size === 1 ? (location & 0x3fffffff) / 2 : location & 0x3fffffff
    const end = offset + length * size
    // Deleted text keeps its place, so that the lengths of what follows still count from the start.
    const content = (size === 1 ? WINDOWS_1252 : UTF16)
      .decode(word.subarray(offset, end))
      .replace(/[\x07\r]/g, (letter, at: number) => {
        const mark = ends.get(offset + (at + 1) * size)
        return mark === ROW_END && letter === "\x07"
          ? ROW_END
          : mark && mark !== ROW_END && letter === "\r"
            ? mark
            : letter
      })
    const marked = marks
      .filter(({ from, to }) => from < end && to > offset)
      .reduce((text, { from, to, mark }) => {
        const [start, stop] = [Math.max(0, (from - offset) / size), Math.min(length, (to - offset) / size)]
        return text.slice(0, start) + text.slice(start, stop).replace(/[^]/g, mark) + text.slice(stop)
      }, content)
    pieces.push(
      gone
        .filter(({ from, to }) => from < end && to > offset)
        .reduce((text, { from, to }) => {
          const [start, stop] = [Math.max(0, (from - offset) / size), Math.min(length, (to - offset) / size)]
          // A row deleted with its text still ends, or it would run into the next one.
          const deleted = text.slice(start, stop).replace(new RegExp(`[^${ROW_END}]`, "gs"), "\x00")
          return text.slice(0, start) + deleted + text.slice(stop)
        }, marked),
    )
    remaining -= length
  }
  const text = pieces.join("")
  const [body, footnotes, headers, , comments, endnotes, boxes, headerBoxes] = lengths.map((length, index) => {
    const start = lengths.slice(0, index).reduce((sum, before) => sum + before, 0)
    const said = wordText(text.slice(start, start + length))
    // Only a header is looked over for page numbers.
    return index === 2 || index === 7 ? said : said.replaceAll(PAGE_MARK, "")
  })
  // Each section keeps headers of its own, often the same ones, with the lines that set notes apart among them.
  const said = (content: string) => [
    ...new Set(
      content
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ]
  return lines([
    body,
    ...section("글상자", said(boxes)),
    ...section("각주", said(footnotes)),
    ...section("미주", said(endnotes)),
    ...section("메모", said(comments)),
    ...section("머리말과 꼬리말", said(withoutPages(`${headers}\n${headerBoxes}`))),
  ])
}

// What stands for the end of a table row, and for the end of a paragraph inside a cell, until the text is put together.
const ROW_END = "\ufdd1"
const IN_CELL = "\ufdd2"
// And for the end of a cell of a table inside a cell.
const INNER_CELL = "\ufdd3"
const WORD_PAGE = 512
// How long the value of a property is, by the top three bits of its code; the seventh kind says so itself.
const WORD_VALUES = [1, 1, 2, 4, 2, 2, 0, 3]
// sprmCFRMarkDel, sprmPFInTable, sprmPFTtp, sprmPFInnerTableCell, sprmPFInnerTtp, sprmPHugePapx and sprmTDefTable, the one whose length takes two bytes.
const WORD_DELETED = 0x0800
const WORD_IN_TABLE = 0x2416
const WORD_ROW_END = 0x2417
const WORD_INNER_CELL = 0x244b
const WORD_INNER_ROW_END = 0x244c
const WORD_ELSEWHERE = 0x6646
const WORD_TABLE_SHAPE = 0xd608
// sprmCSymbol, and sprmCRgFtc0 and sprmCRgFtc2 for the fonts of plain letters and of those past them.
const WORD_SYMBOL = 0x6a09
const WORD_FONTS = [0x4a4f, 0x4a51]
// Stands for a symbol that is not known, in the one place it has until the text is put together.
const UNKNOWN_SYMBOL = "\ufdd5"

/**
 * What each run of characters says of itself, with the file offsets it lies between, or each paragraph when given the
 * stream that holds what is too long to stand beside the rest, as a row of many cells is.
 */
function wordProperties(word: Uint8Array, table: Uint8Array, start: number, size: number, long?: Uint8Array) {
  const data = view(word)
  const pages = Math.floor((size - 4) / 8)
  if (pages < 1 || start + size > table.length) return []
  const index = view(table.subarray(start, start + size))

  return Array.from(
    { length: pages },
    (_, page) => (index.getUint32((pages + 1 + page) * 4, true) & 0x3fffff) * WORD_PAGE,
  )
    .filter((page) => page + WORD_PAGE <= word.length)
    .flatMap((page) => {
      const runs = word[page + WORD_PAGE - 1]
      const width = long ? 13 : 1
      if ((runs + 1) * 4 + runs * width >= WORD_PAGE) return []
      return Array.from({ length: runs }, (_, run) => {
        const at = page + word[page + (runs + 1) * 4 + run * width] * 2
        const [from, to] = [data.getUint32(page + run * 4, true), data.getUint32(page + (run + 1) * 4, true)]
        if (at === page) return { from, to, values: word.subarray(0, 0) }
        // A paragraph's length counts pairs of bytes, and its style comes before its own properties.
        const [head, length] = long
          ? word[at]
            ? [at + 3, word[at] * 2 - 3]
            : [at + 4, word[at + 1] * 2 - 2]
          : [at + 1, word[at]]
        const values = word.subarray(head, head + Math.max(0, length))
        const elsewhere = long && wordValues(values).get(WORD_ELSEWHERE)
        if (!long || elsewhere === undefined || elsewhere + 4 > values.length) return { from, to, values }
        const place = view(values).getUint32(elsewhere, true)
        if (place + 2 > long.length) return { from, to, values }
        return { from, to, values: long.subarray(place + 2, place + 2 + view(long).getUint16(place, true)) }
      })
    })
}

/** The names of a document's fonts, by the number its text knows each by. */
function wordFonts(table: Uint8Array, start: number, size: number) {
  const list = table.subarray(start, start + size)
  const names: string[] = []
  // How many there are and a number that is 0; then each with its length, and its name after 39 bytes of what it is like.
  for (let at = 4; at < list.length && names.length < view(list).getUint16(0, true); at += 1 + list[at])
    names.push(UTF16.decode(list.slice(at + 40, at + 1 + list[at])).split("\0", 1)[0])
  return names
}

/**
 * What the letters of the runs that are drawn as marks stand for, such as a ticked box. Word keeps one put in by its
 * list of symbols as a bracket whose properties say which it is, and one typed in a symbol font as the letter typed.
 */
function wordMarks(runs: ReturnType<typeof wordProperties>, fonts: readonly string[]) {
  return runs.flatMap(({ from, to, values }) => {
    const found = wordValues(values)
    const number = (at: number | undefined) =>
      at === undefined || at + 2 > values.length ? undefined : view(values).getUint16(at, true)
    const symbol = found.get(WORD_SYMBOL)
    if (symbol !== undefined) {
      const mark = markOf(fonts[number(symbol) ?? -1], number(symbol + 2) ?? 0) ?? UNKNOWN_SYMBOL
      return [{ from, to, mark: () => mark }]
    }
    const font = fonts[number(WORD_FONTS.map((code) => found.get(code)).find((at) => at !== undefined)) ?? -1]
    if (font === undefined || !(font in SYMBOLS)) return []
    return [{ from, to, mark: (letter: string) => markOf(font, letter.charCodeAt(0)) ?? letter }]
  })
}

/** Where the value of each property stands; the last one given decides. */
function wordValues(values: Uint8Array) {
  const data = view(values)
  const found = new Map<number, number>()
  for (let position = 0; position + 3 <= values.length; ) {
    const code = data.getUint16(position, true)
    found.set(code, position + 2)
    const size =
      code === WORD_TABLE_SHAPE && position + 4 <= values.length
        ? 1 + data.getUint16(position + 2, true)
        : code >>> 13 === 6
          ? 1 + values[position + 2]
          : WORD_VALUES[code >>> 13]
    position += 2 + size
  }
  return found
}

// On is 1, or 0x81 for the opposite of what the style says, which Word writes for text deleted with changes tracked.
const wordFlag = (values: Uint8Array, wanted: number) =>
  [1, 0x81].includes(values[wordValues(values).get(wanted) ?? -1] ?? 0)

// Fields keep their result and drop their instructions; a cell ends with 0x07 and a row with one more.
function wordText(content: string) {
  const fields: boolean[] = []
  let instruction = ""
  const output: string[] = []
  for (const character of content) {
    const code = character.charCodeAt(0)
    if (code === 0x13) fields.push(false)
    if (code === 0x14 && fields.length > 0) fields[fields.length - 1] = true
    if (code === 0x15) fields.pop()
    if (code === 0x13) instruction = ""
    else if (fields.at(-1) === false) instruction += character
    if (code === 0x14 && PAGE_FIELD.test(instruction)) output.push(PAGE_MARK)
    if (code === 0x13 || code === 0x14 || code === 0x15 || fields.includes(false)) continue
    output.push(code === 0x07 || code === 0x09 || code >= 0x20 ? character : (WORD_CHARACTERS.get(code) ?? ""))
  }
  const text = output.join("")
  // Without what its paragraphs say, two ends in a row are taken for the end of a row.
  const rows = text.includes(ROW_END)
    ? text.replaceAll(`\x07${ROW_END}`, "\n").replaceAll(ROW_END, "\n")
    : text.replaceAll("\x07\x07", "\n")
  return rows.split("\n").map(wordRow).join("\n").replaceAll(UNKNOWN_SYMBOL, "(기호)")
}

// A reader of one line at a time gives up on one longer than this.
const LONG_LINE = 1_500

/** A row's cells apart by tabs. The paragraphs of a cell stay on its line, but for a row too long to be one. */
function wordRow(row: string) {
  if (!/[\x07\ufdd2\ufdd3]/.test(row)) return row.trimEnd()
  const long = row.length > LONG_LINE
  return row
    .split("\x07")
    .map((cell) =>
      cell
        .split(IN_CELL)
        .map((paragraph) =>
          paragraph
            .split(INNER_CELL)
            .map((part) => part.trim())
            .filter(Boolean)
            .join(" | "),
        )
        .filter(Boolean)
        .join(long ? "\n" : " / "),
    )
    .join("\t")
}

// PowerPoint 97-2003: the current user's edit chain maps persist IDs to the slide records in slide order.

const PPT_TEXT_CHARS = 0x0fa0
const PPT_TEXT_BYTES = 0x0fa8

function ppt(streams: Map<string, Uint8Array>) {
  const stream = streams.get("/PowerPoint Document")
  if (!stream) throw new Unreadable("it is not a valid PowerPoint 97-2003 presentation")
  const user = streams.get("/Current User")
  const userData = user && user.length >= 20 ? view(user) : undefined
  if (userData && userData.getUint32(12, true) === 0xf3d1c4df) throw locked()
  const slides = userData ? pptSlides(stream, userData.getUint32(16, true)) : undefined
  // Without a usable edit chain, every text record in stream order still reads.
  return slides ?? lines(pptTexts(stream, 0, stream.length).map((text) => text.text))
}

function pptSlides(stream: Uint8Array, edit: number) {
  const data = view(stream)
  const type = (offset: number) => (offset + 8 <= stream.length ? data.getUint16(offset + 2, true) : undefined)
  const edits: number[] = []
  for (let offset = edit; offset > 0 && !edits.includes(offset); offset = data.getUint32(offset + 16, true)) {
    if (type(offset) !== 0x0ff5 || offset + 32 > stream.length) return
    edits.push(offset)
  }
  if (edits.length === 0) return
  // Later edits override earlier ones, so directories apply from the oldest edit.
  const persist = new Map<number, number>()
  for (const offset of edits.toReversed()) {
    const directory = data.getUint32(offset + 20, true)
    if (type(directory) !== 0x1772) return
    const end = Math.min(directory + 8 + data.getUint32(directory + 4, true), stream.length)
    for (let position = directory + 8; position + 4 <= end; ) {
      const entry = data.getUint32(position, true)
      for (let index = 0; index < entry >>> 20 && position + 8 + index * 4 <= end; index++)
        persist.set((entry & 0xfffff) + index, data.getUint32(position + 4 + index * 4, true))
      position += 4 + (entry >>> 20) * 4
    }
  }
  const documentOffset = persist.get(data.getUint32(edits[0] + 24, true))
  if (documentOffset === undefined || type(documentOffset) !== 0x03e8) return
  const lists = pptChildren(stream, documentOffset).filter((child) => child.type === 0x0ff0)
  const notes = new Map(
    pptChildren(stream, lists.find((list) => list.instance === 2)?.offset)
      .filter((child) => child.type === 0x03f3)
      .map((child) => [data.getUint32(child.start + 12, true), data.getUint32(child.start, true)] as const),
  )
  // The slide list holds one SlidePersistAtom per slide in order, each followed by that slide's outline text.
  const list = lists.find((item) => item.instance === 0)
  const listEnd = list === undefined ? 0 : list.end
  const atoms = pptChildren(stream, list?.offset).filter((child) => child.type === 0x03f3)
  return atoms
    .map((atom, index) => {
      const offset = persist.get(data.getUint32(atom.start, true))
      // The slide's SlideAtom names its notes by notes ID, which the notes list maps to a persist ID.
      const slideAtom = pptChildren(stream, offset).find((child) => child.type === 0x03ef)
      const notesID =
        slideAtom && slideAtom.end - slideAtom.start >= 20 ? data.getUint32(slideAtom.start + 16, true) : 0
      const notesOffset = persist.get(notes.get(notesID) ?? -1)
      // Placeholder text lives in the slide list or the slide's drawing, which may repeat it.
      const texts = [
        ...pptTexts(stream, atom.end, atoms[index + 1]?.offset ?? listEnd),
        ...(offset === undefined ? [] : pptTexts(stream, offset, pptEnd(stream, offset))),
      ]
      const title = texts.find(pptTitle)?.text
      const body = new Set(texts.map((text) => text.text))
      if (title !== undefined) body.delete(title)
      const notesTexts = notesOffset === undefined ? [] : pptTexts(stream, notesOffset, pptEnd(stream, notesOffset))
      return [
        `## 슬라이드 ${index + 1}${title ? `: ${title.replace(/\n/g, " ")}` : ""}`,
        ...body,
        ...(notesTexts.length === 0 ? [] : ["### 발표자 노트", ...notesTexts.map((text) => text.text)]),
      ].join("\n")
    })
    .join("\n\n")
}

function pptEnd(stream: Uint8Array, offset: number) {
  return Math.min(offset + 8 + view(stream).getUint32(offset + 4, true), stream.length)
}

// The direct children of the container record at `offset`.
function pptChildren(stream: Uint8Array, offset: number | undefined) {
  if (offset === undefined || offset + 8 > stream.length) return []
  const data = view(stream)
  const children: { type: number; instance: number; offset: number; start: number; end: number }[] = []
  for (let position = offset + 8, end = pptEnd(stream, offset); position + 8 <= end; ) {
    const next = Math.min(position + 8 + data.getUint32(position + 4, true), end)
    children.push({
      type: data.getUint16(position + 2, true),
      instance: data.getUint16(position, true) >>> 4,
      offset: position,
      start: position + 8,
      end: next,
    })
    position = next
  }
  return children
}

// Text records anywhere in [start, end), descending into containers, whose version nibble is 0xF. Each carries
// the placeholder type of the TextHeaderAtom before it, where 0 and 6 are titles.
function pptTexts(stream: Uint8Array, start: number, end: number): { text: string; kind?: number }[] {
  const data = view(stream)
  const texts: { text: string; kind?: number }[] = []
  let kind: number | undefined
  for (let position = start; position + 8 <= end; ) {
    const type = data.getUint16(position + 2, true)
    const next = Math.min(position + 8 + data.getUint32(position + 4, true), end)
    if ((data.getUint16(position, true) & 0xf) === 0xf) texts.push(...pptTexts(stream, position + 8, next))
    if (type === 0x0f9f && next - position >= 12) kind = data.getUint32(position + 8, true)
    if (type === PPT_TEXT_CHARS || type === PPT_TEXT_BYTES) {
      const text = (type === PPT_TEXT_CHARS ? UTF16 : WINDOWS_1252)
        .decode(stream.subarray(position + 8, next))
        .replace(/[\r\v]/g, "\n")
        .trim()
      // "*" is the stored text of slide-number fields.
      if (text && text !== "*") texts.push({ text, kind })
    }
    position = next
  }
  return texts
}

const pptTitle = (text: { kind?: number }) => text.kind === 0 || text.kind === 6

// ZIP

type Zip = {
  readonly names: string[]
  readonly xml: (name: string) => Promise<Element | undefined>
  /** The parts of such names, unzipped as far as they go. */
  readonly parts: (wanted: RegExp) => AsyncGenerator<readonly [name: string, content: Uint8Array]>
  /** Whether a part read so far, or the list of them, was damaged. */
  readonly damaged: () => boolean
  /** Whether the list of parts at the file's end is gone, as from a download that broke off, and maybe parts with it. */
  readonly cut: boolean
  /** Whether what stands before a part does not say what the list does, which hinders other readers and not this one. */
  readonly askew: boolean
  /** The damaged ones of the parts read so far: those the file ends in, and those that are not what was put in. */
  readonly torn: ReadonlyMap<string, "cut" | "spoiled">
}

type Entry = { method: number; flags: number; check: number; size: number; expanded: number; local: number }

const ZIP_END = 0x06054b50
const ZIP_PART = 0x04034b50
const ZIP_LISTED = 0x02014b50
const ZIP_AFTER = 0x08074b50
const ZIP_LONG = 0xffffffff

function zip(bytes: Uint8Array, limit = MAX_DOCUMENT_BYTES): Zip {
  const data = view(bytes)
  // The record that closes the list of parts stands at the end, before a comment or what some program put after it.
  let end = bytes.length - 22
  while (end >= 0 && (bytes[end] !== 0x50 || data.getUint32(end, true) !== ZIP_END)) end--
  let [count, position] = end < 0 ? [0, 0] : [data.getUint16(end + 10, true), data.getUint32(end + 16, true)]
  const long = (offset: number) => Number(data.getBigUint64(offset, true))
  // A file past 4 GiB, or from a program that always writes for one, says these in a longer record before that one.
  if (end >= 20 && data.getUint32(end - 20, true) === 0x07064b50) {
    const record = long(end - 12)
    if (record + 56 <= bytes.length && data.getUint32(record, true) === 0x06064b50)
      [count, position] = [long(record + 32), long(record + 48)]
  }
  const entries = new Map<string, Entry>()
  let found = 0
  for (; found < count; found++) {
    if (position + 46 > bytes.length || data.getUint32(position, true) !== ZIP_LISTED) break
    const nameLength = data.getUint16(position + 28, true)
    const extra = position + 46 + nameLength
    const next = extra + data.getUint16(position + 30, true) + data.getUint16(position + 32, true)
    const sizes = [24, 20, 42].map((offset) => data.getUint32(position + offset, true))
    if (sizes.includes(ZIP_LONG))
      for (let at = extra; at + 4 <= Math.min(next, bytes.length); at += 4 + data.getUint16(at + 2, true)) {
        if (data.getUint16(at, true) !== 1) continue
        let place = at + 4
        sizes.forEach((size, index) => {
          if (size !== ZIP_LONG || place + 8 > bytes.length) return
          sizes[index] = long(place)
          place += 8
        })
        break
      }
    entries.set(UTF8.decode(bytes.subarray(position + 46, extra)), {
      flags: data.getUint16(position + 8, true),
      method: data.getUint16(position + 10, true),
      check: data.getUint32(position + 16, true),
      ...{ expanded: sizes[0], size: sizes[1], local: sizes[2] },
    })
    position = next
  }
  // Of a file cut short, the record found may be that of another archive inside it, whose list is not where it says.
  const cut = entries.size === 0
  let broken = cut || found < count
  // Each part also has its name and how it is packed before itself.
  const nameAt = (at: number) => UTF8.decode(bytes.subarray(at + 30, at + 30 + data.getUint16(at + 26, true)))
  const there = (name: string, entry: Entry) =>
    entry.local + 30 <= bytes.length && (data.getUint32(entry.local, true) === ZIP_PART || nameAt(entry.local) === name)
  const known = new Map<number, Entry>()
  let askew = false
  for (const [name, entry] of [...entries]) {
    if (!there(name, entry)) {
      broken = true
      continue
    }
    known.set(entry.local, entry)
    if (data.getUint32(entry.local, true) !== ZIP_PART || nameAt(entry.local) !== name) askew = true
    // One written while it was made has no sizes here, and one from a program that always writes for a file past 4 GiB
    // says elsewhere what they are.
    const sizes = [data.getUint32(entry.local + 18, true), data.getUint32(entry.local + 22, true)]
    if (sizes.some((size, index) => size && size !== [entry.size, entry.expanded][index])) askew = true
    // A name damaged in the list alone is right here.
    if (!entries.has(nameAt(entry.local))) entries.set(nameAt(entry.local), entry)
  }
  // One written while it was made says its check and sizes only after itself, right before what comes next.
  let open: { readonly entry: Entry; readonly start: number } | undefined
  const close = (next: number) => {
    if (!open) return
    const { entry, start } = open
    open = undefined
    const after = next - 16
    if (
      after >= start &&
      data.getUint32(after, true) === ZIP_AFTER &&
      data.getUint32(after + 8, true) === after - start
    ) {
      entry.check = data.getUint32(after + 4, true)
      entry.expanded = data.getUint32(after + 12, true)
      entry.size = after - start
    } else entry.size = next < bytes.length ? next - start : Infinity
  }
  // Parts the list lost, or has in the wrong place, are found by what stands before each.
  for (let at = 0; broken && at + 30 <= bytes.length; ) {
    const mark = bytes[at] === 0x50 ? data.getUint32(at, true) : 0
    if (mark === ZIP_PART || mark === ZIP_LISTED) close(at)
    if (mark !== ZIP_PART) {
      at++
      continue
    }
    const name = nameAt(at)
    const start = at + 30 + data.getUint16(at + 26, true) + data.getUint16(at + 28, true)
    // One past 4 GiB, or from a program that always writes for one, does not say its size here either.
    const [size, expanded] = [18, 22]
      .map((offset) => data.getUint32(at + offset, true))
      .map((value) => (value === ZIP_LONG ? 0 : value))
    const entry = entries.get(name)
    if (!known.has(at) && (!entry || !there(name, entry))) {
      const lost: Entry = {
        flags: data.getUint16(at + 6, true),
        method: data.getUint16(at + 8, true),
        check: data.getUint32(at + 14, true),
        ...{ size, expanded, local: at },
      }
      entries.set(name, lost)
      if (!size) open = { entry: lost, start }
    }
    at = Math.max(at + 4, start + (known.get(at)?.size ?? size))
  }
  close(bytes.length)
  if (entries.size === 0) throw new Unreadable("it is not a valid ZIP-based document; it may be damaged")
  const torn = new Map<string, "cut" | "spoiled">()
  const read = async (name: string) => {
    const entry = entries.get(name)
    if (!entry) return
    if (entry.local + 30 > bytes.length) return
    // Damage to the list alone does not lock a part.
    if (entry.flags & 1 && data.getUint16(entry.local + 6, true) & 1) throw locked()
    const method = [entry.method, data.getUint16(entry.local + 8, true)].find((way) => way === 0 || way === 8)
    if (method !== entry.method) broken = true
    if (method === undefined) return
    const start = entry.local + 30 + data.getUint16(entry.local + 26, true) + data.getUint16(entry.local + 28, true)
    const content = bytes.subarray(start, start + entry.size)
    const short = content.length < entry.size
    let whole = method === 8 || !short
    const output =
      method === 0
        ? content
        : ((await unpack(content, limit)) ?? inflate(content, entry.expanded, () => void (whole = false), limit).output)
    // Some programs leave the check empty.
    if (!whole || (entry.check && crc32(output) !== entry.check)) {
      broken = true
      torn.set(name, cut && short ? "cut" : "spoiled")
    }
    // Damage may unpack to thousands of times the size it should have, all of which would be read.
    const size = Math.max(entry.expanded, data.getUint32(entry.local + 22, true))
    return broken && size ? output.subarray(0, size) : output
  }
  async function* parts(wanted: RegExp) {
    for (const name of entries.keys()) {
      const content = wanted.test(name) ? await read(name) : undefined
      if (content) yield [name, content] as const
    }
  }
  return {
    names: [...entries.keys()],
    xml: async (name) => {
      const content = await read(name)
      return content && parseXml(torn.has(name) ? brokenOff(UTF8.decode(content)) : UTF8.decode(content))
    },
    parts,
    damaged: () => broken,
    cut,
    askew,
    torn,
  }
}

/**
 * A part that may have lost its end, without half a tag or letter there and with a mark in their place: 3 of what was 37
 * would pass for a number of its own. Outside of a text the mark is not read.
 */
function brokenOff(content: string) {
  const tag = content.lastIndexOf("<")
  if (tag > content.lastIndexOf(">")) return `${content.slice(0, tag)}…`
  return `${content.slice(0, -12)}${content.slice(-12).replace(/&[^;]*$|\ufffd+$/, "")}…`
}

const NOTHING = new TextEncoder().encode("<none/>")

/** An archive of parts as they are, not packed. */
function store(parts: ReadonlyMap<string, Uint8Array>) {
  const files = [...parts].map(([name, content]) => ({ name: new TextEncoder().encode(name), content }))
  const listed = files.reduce((total, file) => total + 46 + file.name.length, 0)
  const output = new Uint8Array(
    files.reduce((total, file) => total + 30 + file.name.length + file.content.length, listed + 22),
  )
  const data = view(output)
  let at = 0
  let entry = output.length - listed - 22
  for (const { name, content } of files) {
    data.setUint32(entry, 0x02014b50, true)
    data.setUint32(entry + 42, at, true)
    output.set(name, entry + 46)
    data.setUint32(at, ZIP_PART, true)
    output.set(name, at + 30)
    output.set(content, at + 30 + name.length)
    // The sizes, packed and not, then how long the name is, stand in this order in both.
    for (const place of [entry + 20, at + 18]) {
      data.setUint32(place, content.length, true)
      data.setUint32(place + 4, content.length, true)
      data.setUint16(place + 8, name.length, true)
    }
    at += 30 + name.length + content.length
    entry += 46 + name.length
  }
  data.setUint32(entry, ZIP_END, true)
  data.setUint16(entry + 8, files.length, true)
  data.setUint16(entry + 10, files.length, true)
  data.setUint32(entry + 12, listed, true)
  data.setUint32(entry + 16, at, true)
  return output
}

/**
 * A workbook that gives every number format in use its code, for a reader that knows few of those Excel has ready, and
 * these codes. One that is no sound archive stays as it is.
 */
export async function withFormats(bytes: Uint8Array) {
  const { NumberFormat } = await import("./number-format.js")
  const archive = zip(bytes)
  for await (const [name, content] of archive.parts(/^xl\/styles\.xml$/)) {
    const text = UTF8.decode(content)
    const { styles, codes } = NumberFormat.numbered(text)
    const output = styles === text || archive.damaged() ? undefined : replaced(bytes, name, styles)
    return { bytes: output ?? bytes, codes }
  }
  return { bytes, codes: [] }
}

/** An archive with one part written anew and the others packed as they are; nothing for one past 4 GiB. */
function replaced(bytes: Uint8Array, name: string, text: string) {
  const data = view(bytes)
  let end = bytes.length - 22
  while (end >= 0 && data.getUint32(end, true) !== ZIP_END) end--
  if (end < 0) return
  const [size, start] = [data.getUint32(end + 12, true), data.getUint32(end + 16, true)]
  if (start + size > end || data.getUint32(start, true) !== ZIP_LISTED) return
  const [letters, content] = [new TextEncoder().encode(name), new TextEncoder().encode(text)]
  const list = start + 30 + letters.length + content.length
  const output = new Uint8Array(list + size + 22)
  // The part goes where the list of parts was, and the list after it. What was there before is in no list any more.
  output.set(bytes.subarray(0, start))
  output.set(letters, start + 30)
  output.set(content, start + 30 + letters.length)
  output.set(bytes.subarray(start, start + size), list)
  output.set(bytes.subarray(end, end + 20), list + size)
  const written = view(output)
  written.setUint32(list + size + 16, list, true)
  let entry = list
  while (UTF8.decode(output.subarray(entry + 46, entry + 46 + written.getUint16(entry + 28, true))) !== name) {
    entry += [28, 30, 32].reduce((total, place) => total + written.getUint16(entry + place, true), 46)
    if (entry + 46 > list + size) return
  }
  written.setUint32(entry + 42, start, true)
  written.setUint32(start, ZIP_PART, true)
  written.setUint16(start + 4, 20, true)
  written.setUint16(start + 26, letters.length, true)
  // The flags and how it is packed, both none, then the check and the sizes, stand in this order in both.
  for (const place of [entry + 8, start + 6]) {
    written.setUint32(place, 0, true)
    written.setUint32(place + 8, crc32(content), true)
    written.setUint32(place + 12, content.length, true)
    written.setUint32(place + 16, content.length, true)
  }
  return output
}

/** What a part holds by the runtime's own inflater, which is quick and never hangs; nothing when it will not have it. */
async function unpack(bytes: Uint8Array, limit: number) {
  const stream = new DecompressionStream("deflate-raw")
  const writer = stream.writable.getWriter()
  // What goes wrong with writing is what the reading below fails with.
  void writer.write(new Uint8Array(bytes)).catch(() => {})
  void writer.close().catch(() => {})
  const reader = stream.readable.getReader()
  const chunks: Uint8Array[] = []
  let length = 0

  for (;;) {
    const next = await reader.read().catch(() => undefined)
    if (!next) return
    if (next.done) break
    length += next.value.length
    if (length > limit) {
      void reader.cancel().catch(() => {})
      throw tooLarge(limit)
    }
    chunks.push(next.value)
  }
  if (chunks.length === 1) return chunks[0]
  const output = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return output
}

const tooLarge = (limit: number) =>
  new Unreadable(`a part of it expands past the ${limit / 1024 / 1024} MiB document limit`, "large")

// Four tables, so that four bytes go through at once.
const CRC = new Int32Array(4 * 256)
for (let index = 0; index < 256; index++) {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  CRC[index] = value
}
for (let index = 256; index < CRC.length; index++) CRC[index] = CRC[CRC[index - 256] & 0xff] ^ (CRC[index - 256] >>> 8)

function crc32(bytes: Uint8Array) {
  let value = -1
  let at = 0
  for (; at + 4 <= bytes.length; at += 4) {
    value ^= bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)
    value =
      CRC[768 + (value & 0xff)] ^
      CRC[512 + ((value >>> 8) & 0xff)] ^
      CRC[256 + ((value >>> 16) & 0xff)] ^
      CRC[value >>> 24]
  }
  for (; at < bytes.length; at++) value = CRC[(value ^ bytes[at]) & 0xff] ^ (value >>> 8)
  return ~value >>> 0
}

// Raw DEFLATE that stops at the end of the stream as zlib does: Hancom writes some HWP sections with bytes after it, and
// web decompression streams reject those bytes along with the output. SheetJS's own inflater never ends on some damaged
// data, which would hold the engine for good, so each step here takes input and none goes on past its end.
function inflate(bytes: Uint8Array, size?: number, damage?: () => void, most = MAX_DOCUMENT_BYTES) {
  const damaged = () => new Damaged("a part of it is damaged")
  let output = new Uint8Array(Math.max(1024, Math.min(size || bytes.length * 4, bytes.length * 32, most)))
  let length = 0
  let position = 0
  let held = 0
  let count = 0

  const bits = (wanted: number) => {
    while (count < wanted) {
      if (position >= bytes.length) throw damaged()
      held |= bytes[position++] << count
      count += 8
    }
    const value = held & ((1 << wanted) - 1)
    held >>>= wanted
    count -= wanted
    return value
  }
  const symbolOf = (codes: Codes) => {
    let code = 0
    let start = 0
    let index = 0
    for (let size = 1; size < 16; size++) {
      code |= bits(1)
      const sized = codes.counts[size]
      if (code - start < sized) return codes.symbols[index + code - start]
      index += sized
      start = (start + sized) << 1
      code <<= 1
    }
    throw damaged()
  }
  const room = (more: number) => {
    if (length + more <= output.length) return
    if (length + more > most) throw tooLarge(most)
    const larger = new Uint8Array(Math.min(most, Math.max(output.length * 2, length + more)))
    larger.set(output)
    output = larger
  }

  try {
    for (let last = 0; !last; ) {
      last = bits(1)
      const type = bits(2)
      if (type === 3) throw damaged()
      if (type === 0) {
        held = 0
        count = 0
        const stored = bytes[position] | (bytes[position + 1] << 8)
        const block = bytes.subarray(position + 4, position + 4 + stored)
        room(block.length)
        output.set(block, length)
        length += block.length
        position += 4 + stored
        if (position > bytes.length) throw damaged()
        continue
      }
      const [literals, distances] = type === 1 ? FIXED_CODES : dynamicCodes(bits, symbolOf, damaged)
      for (;;) {
        const symbol = symbolOf(literals)
        if (symbol === 256) break
        if (symbol < 256) {
          room(1)
          output[length++] = symbol
          continue
        }
        if (symbol > 285) throw damaged()
        const run = LENGTH_BASE[symbol - 257] + bits(LENGTH_BITS[symbol - 257])
        const far = symbolOf(distances)
        if (far > 29) throw damaged()
        const distance = DISTANCE_BASE[far] + bits(DISTANCE_BITS[far])
        if (distance > length) {
          if (!damage) throw damaged()
          damage()
        }
        room(run)
        for (let index = 0; index < run; index++, length++)
          output[length] = distance > length ? 0x20 : output[length - distance]
      }
    }
  } catch (error) {
    // As much as came out before the damage, for a caller who says that it is not all.
    if (!damage || !(error instanceof Damaged)) throw error
    damage()
  }
  return { output: output.subarray(0, length), end: position }
}

class Damaged extends Unreadable {}

export const DAMAGED = "(이 파일은 일부가 망가져 있어서 빠지거나 틀린 글이 있을 수 있어요.)"
const CUT =
  "(이 파일은 끝부분이 잘렸거나 망가져 있어서 남아 있는 데까지만 읽었어요. 빠지거나 틀린 글이 있을 수 있으니, 이것이 전부라고 보면 안 돼요.)"
// Past the damage a text goes on with other letters and digits in their places, which look right.
const SPOILED =
  "(주의: 이 파일은 글이 든 곳이 망가져 있어서 아래 글자와 숫자가 원래와 다르거나 일부가 빠졌을 수 있어요. 그럴듯해 보여도 숫자나 개수를 그대로 믿지 말고, 온전한 파일과 맞춰 보세요.)"
/** The parts of a document that hold how it looks or hangs together, and none of what it says. */
const UNSAID = /\.rels$|\/(?:styles|settings|presentation|workbook|theme\d*|calcChain|app|core)\.xml$/
const spoiled = (archive: Zip) => [...archive.torn].some(([name, how]) => how === "spoiled" && !UNSAID.test(name))

/** Whether what a Hangul document says is damaged or cut short, for a reader of it that does not tell. */
export async function torn(bytes: Uint8Array) {
  if (startsWith(bytes, COMPOUND_MAGIC)) {
    const { streams, damaged } = compound(bytes)
    // Of a locked or a sealed one nothing here can tell.
    if (hwpFlags(streams) & 0b110) return false
    return damaged || hwpBody(streams).damaged
  }
  if (!startsWith(bytes, ZIP_MAGIC)) return false
  const archive = zip(bytes)
  for await (const _ of archive.parts(/^Contents\/section\d+\.xml$/i));
  return archive.damaged()
}

/**
 * A HWPX document of its whole parts alone, when one that holds nothing it says is damaged, such as the list of them, or
 * what stands before one. Another reader gives up over that, and does without a part that is not there. `lost` is whether
 * it may miss something, as it goes by the list and the styles beside the sections.
 */
export async function mended(bytes: Uint8Array) {
  if (!startsWith(bytes, ZIP_MAGIC)) return
  const archive = zip(bytes)
  for await (const _ of archive.parts(/^(?!BinData\/|Contents\/section\d)/i));
  if (!archive.torn.size && !archive.askew) return
  const parts = new Map<string, Uint8Array>()
  for await (const [name, content] of archive.parts(/./)) if (!archive.torn.has(name)) parts.set(name, content)
  return { bytes: store(parts), lost: [...archive.torn.keys()].some((name) => name.startsWith("Contents/")) }
}

/** A canonical Huffman code: how many codes have each length, and the symbols in the order of their codes. */
type Codes = { readonly counts: Uint16Array; readonly symbols: Uint16Array }

function codesOf(lengths: readonly number[]): Codes {
  const counts = new Uint16Array(16)
  for (const length of lengths) counts[length]++
  counts[0] = 0
  const next = new Uint16Array(17)
  for (let length = 1; length < 16; length++) next[length + 1] = next[length] + counts[length]
  const symbols = new Uint16Array(lengths.length)
  lengths.forEach((length, symbol) => {
    if (length) symbols[next[length]++] = symbol
  })
  return { counts, symbols }
}

const LENGTH_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
]
const DISTANCE_BITS = Array.from({ length: 30 }, (_, index) => Math.max(0, (index >> 1) - 1))
const DISTANCE_BASE = DISTANCE_BITS.reduce<number[]>(
  (bases, _, index) => [...bases, index ? bases[index - 1] + (1 << DISTANCE_BITS[index - 1]) : 1],
  [],
)
const CODE_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
const FIXED_CODES = [
  codesOf(Array.from({ length: 288 }, (_, symbol) => (symbol < 144 ? 8 : symbol < 256 ? 9 : symbol < 280 ? 7 : 8))),
  codesOf(Array<number>(30).fill(5)),
] as const

function dynamicCodes(
  bits: (count: number) => number,
  symbolOf: (codes: Codes) => number,
  damaged: () => Unreadable,
): readonly [Codes, Codes] {
  const [literals, distances, sizes] = [bits(5) + 257, bits(5) + 1, bits(4) + 4]
  const order = Array<number>(19).fill(0)
  for (let index = 0; index < sizes; index++) order[CODE_ORDER[index]] = bits(3)
  const codes = codesOf(order)
  const lengths: number[] = []
  while (lengths.length < literals + distances) {
    const symbol = symbolOf(codes)
    if (symbol < 16) {
      lengths.push(symbol)
      continue
    }
    if (symbol === 16 && !lengths.length) throw damaged()
    const [value, times] =
      symbol === 16 ? [lengths[lengths.length - 1], 3 + bits(2)] : [0, symbol === 17 ? 3 + bits(3) : 11 + bits(7)]
    for (let index = 0; index < times; index++) lengths.push(value)
  }
  if (lengths.length > literals + distances) throw damaged()
  return [codesOf(lengths.slice(0, literals)), codesOf(lengths.slice(literals))]
}

// XML

type Element = { readonly name: string; readonly attributes: Record<string, string>; readonly children: Node[] }
type Node = Element | string
const EMPTY: Element = { name: "", attributes: {}, children: [] }

// No sound document has elements this deep in one another. In a damaged one that lost what ends them, each may be in the
// one before, thousands deep, which is too deep for what reads them by calling itself. Past this, one goes beside the
// first of its kind that it is in, as it would be had that ended.
const MAX_DEPTH = 400

function parseXml(content: string) {
  const root: Element = { name: "", attributes: {}, children: [] }
  const stack = [{ element: root, depth: 0 }]
  /** Where in the stack the first of each kind stands. */
  const firsts = new Map<string, number>()
  const parser = new Parser(
    {
      onopentag: (name, attributes) => {
        const element = { name, attributes, children: [] }
        const inner = stack[stack.length - 1]
        const kin = inner.depth < MAX_DEPTH ? undefined : firsts.get(name)
        const parent = kin === undefined ? inner : stack[kin - 1]
        parent.element.children.push(element)
        if (!firsts.has(name)) firsts.set(name, stack.length)
        stack.push({ element, depth: parent.depth + 1 })
      },
      ontext: (value) => void stack[stack.length - 1].element.children.push(value),
      onclosetag: () => {
        if (stack.length === 1) return
        const { name } = stack[stack.length - 1].element
        stack.pop()
        if (firsts.get(name) === stack.length) firsts.delete(name)
      },
    },
    { xmlMode: true, decodeEntities: true },
  )
  // For a tag that ends nothing it goes through all that is open, each time anew.
  const close = parser.onclosetag.bind(parser)
  parser.onclosetag = (start, end) => void (firsts.has(content.slice(start, end)) && close(start, end))
  parser.end(content)
  return root
}

// Child elements along a path of names: `elements(root, "a:tbl", "a:tr")` is every row of a root table.
function elements(node: Element, ...names: string[]): Element[] {
  return names.reduce<Element[]>(
    (current, name) =>
      current.flatMap((parent) =>
        parent.children.filter((child): child is Element => typeof child !== "string" && child.name === name),
      ),
    [node],
  )
}

function first(node: Element | undefined, ...names: string[]) {
  return node && elements(node, ...names)[0]
}

function descendants(node: Element, name: string): Element[] {
  return node.children.flatMap((child) =>
    typeof child === "string" ? [] : child.name === name ? [child] : descendants(child, name),
  )
}

type Inline = {
  readonly text: Set<string>
  /** What an element stands for in the text, as it is or read from it. */
  readonly breaks: Readonly<Record<string, string | ((node: Element) => string)>>
  readonly skip: Set<string>
  readonly paragraph: string
}

// A paragraph's visible text: character data inside text elements, break elements, and nested paragraphs
// (as in text boxes) on lines of their own.
function inline(node: Element, rules: Inline, inText = false): string {
  return node.children
    .map((child) => {
      if (typeof child === "string") return inText ? child : ""
      if (rules.skip.has(child.name)) return ""
      const stands = rules.breaks[child.name]
      if (stands !== undefined) return typeof stands === "string" ? stands : stands(child)
      if (child.name === rules.paragraph) return `\n${inline(child, rules)}`
      return inline(child, rules, inText || rules.text.has(child.name))
    })
    .join("")
}

// Output

// Layout tables without text, common in Hangul forms, are left out.
// Far past what 한글 lets a table have, and what Word (63) and PowerPoint (75) do; a damaged file may say billions.
const MAX_COLUMNS = 1_000
const OFFICE_COLUMNS = 100
const MAX_ROWS = 100_000

/** A place or a count a file gives in a table, unless it is none that a table can have. */
function within(value: string | number | undefined, most: number) {
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 && number < most ? number : undefined
}

function table(rows: string[][], limit = MAX_COLUMNS) {
  if (rows.every((row) => row.every((cell) => !cell?.trim()))) return ""
  // A row of more cells than a table can have is all the rows of a damaged one run together. It goes on in rows as wide
  // as the others, which would else each be filled up to its thousands of cells.
  const most = rows.reduce((widest, row) => (row.length > limit ? widest : Math.max(widest, row.length)), 0)
  const width = most || limit
  const [head, ...rest] = rows
    .flatMap((row) =>
      row.length > limit
        ? Array.from({ length: Math.ceil(row.length / width) }, (_, index) =>
            row.slice(index * width, (index + 1) * width),
          )
        : [row],
    )
    .map((row) => {
      const cells = Array.from(row, (cell) =>
        (cell ?? "")
          .trim()
          .replace(/\|/g, "\\|")
          .replace(/\s*\n\s*/g, "<br>"),
      )
      return `| ${cells.join(" | ")}${" | ".repeat(width - Math.max(1, cells.length))} |`
    })
  return [
    head,
    `| ${Array<string>(width).fill("---").join(" | ")} |`,
    ...rest,
    ...(rows.some((row) => row.length > limit)
      ? [`(위 표에는 한 줄에 칸이 ${limit}개를 넘는 곳이 있어서, 그 줄은 ${width}칸씩 나누어 적었어요.)`]
      : []),
  ].join("\n")
}

// Blocks joined one per line, with runs of blank lines collapsed to one.
function lines(blocks: string[]) {
  return blocks
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

// Bytes

const UTF8 = new TextDecoder()
const UTF16 = new TextDecoder("utf-16le")
const WINDOWS_1252 = new TextDecoder("windows-1252")

// Little-endian reads over the bytes, which may be a view into a larger buffer.
function view(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function startsWith(bytes: Uint8Array, prefix: number[]) {
  return prefix.every((value, index) => bytes[index] === value)
}
