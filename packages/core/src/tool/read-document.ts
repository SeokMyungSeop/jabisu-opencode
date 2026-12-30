export * as ReadDocument from "./read-document.js"

import { DocumentText } from "@opencode/util/document-text"
import type { PDFDocumentProxy, PDFPageProxy } from "unpdf/pdfjs"

// Office documents convert through `DocumentText`, which the app's file preview shares. Hangul documents read through
// kordoc, and PDF text stays here: only the read tool and 집현전 search need them.

export type Format = DocumentText.Format | "pdf"

export const LABELS = { ...DocumentText.LABELS, pdf: "PDF" } satisfies Record<Format, string>

/** A document's text, and the PDF pages (from 1) with none, which are probably scanned images and cannot be searched. */
export interface Converted {
  readonly text: string
  readonly blank: readonly number[]
  /** How many pages a PDF has. */
  readonly pages?: number
  /** What damage took of a PDF: some of its pages, or all from one on, of which nothing tells how many those were. */
  readonly broken?: "pages" | "rest"
}

/** A sound document that says nothing here. A model that takes in its pages may see what it shows. */
export class Wordless extends DocumentText.Unreadable {
  constructor(
    message: string,
    readonly pages?: number,
  ) {
    super(message)
  }
}

// Text a reader can search has a letter, or numbers such as a table's; a page number alone is not enough.
const readable = (text: string) => /\p{L}/u.test(text) || (text.match(/\p{N}/gu)?.length ?? 0) >= 4

export async function convert(format: Format, bytes: Uint8Array): Promise<Converted> {
  if (format === "pdf")
    return pdf(bytes).catch((error: unknown) => {
      if (error instanceof DocumentText.Unreadable || !(error instanceof Error)) throw error
      if (error.name === "PasswordException")
        throw new DocumentText.Unreadable("it is password-protected (encrypted)", "locked")
      // It says which way of locking it does not know. All else it stops at is a file it cannot take apart.
      throw /encryption/.test(error.message)
        ? new DocumentText.Unreadable("it is encrypted in a way that cannot be read here", "locked")
        : DocumentText.ruined()
    })
  const text =
    format === "hwp" || format === "hwpx" ? await hangul(format, bytes) : await DocumentText.text(format, bytes)

  // A document made only of pictures, such as scans pasted into a Hangul file, has nothing to read.
  if (!readable(text))
    throw new Wordless(
      "it has no text: it is empty or only pictures such as scans; a model that accepts image input can read those",
    )

  return { text, blank: [] }
}

export const text = (format: Format, bytes: Uint8Array) => convert(format, bytes).then((converted) => converted.text)

/**
 * A Hangul document through kordoc (MIT), which reads merged table cells, automatic numbering and headings as Hancom
 * lays them out; a table with merged cells comes out as HTML with its spans. A document kordoc cannot read falls back
 * to `DocumentText`, which also reports encrypted documents.
 */
async function hangul(format: "hwp" | "hwpx", bytes: Uint8Array) {
  // It leaves out what a damaged file lost, and does not say so.
  if (await DocumentText.torn(bytes)) return DocumentText.text(format, bytes)
  const mended = await DocumentText.mended(bytes)
  // Its OCR and formula models are not shipped and would be downloaded, so both stay off.
  const result = await import("kordoc")
    .then(({ parse }) => parse(Buffer.from(mended?.bytes ?? bytes), { ocr: false, formulaOcr: false, plain: true }))
    .catch(() => undefined)
  const text =
    result?.success && result.markdown.trim() ? result.markdown.trim() : await DocumentText.text(format, bytes)
  return mended?.lost ? `${text}\n\n${DocumentText.DAMAGED}` : text
}

/**
 * What the letters of a Korean font are when the file only names it, as many forms of public offices do and count on the
 * PC having it. PDF.js asks for these tables of Adobe's by name, and unpdf brings none: without them the letters are
 * left out as if they were not there. `missing` is told of the few Korean ones not here.
 */
const letters = (missing: Set<string>) =>
  class {
    async fetch({ kind, filename }: { readonly kind: string; readonly filename: string }) {
      // It asks here for the files of Symbol and ZapfDingbats too, and knows their letters without them.
      if (kind !== "cMapUrl") throw new Error(`no ${filename}`)
      const { tables } = await import("./pdf-korean.js")
      const name = filename.replace(/\.bcmap$/, "")
      const table = tables[name]
      if (table) return new Uint8Array(Buffer.from(table, "base64"))
      if (!/^(?:KSC|UniKS)/.test(name)) return new Uint8Array(unknown(name))
      missing.add(name)
      throw new Error(`no table of the letters of ${name}`)
    }
  }

/** What stands for a letter of a font whose table is not here: half of a pair, which no text has alone. */
const LOST = /[\ud800-\ud8ff]/gu

/**
 * Stands in for a table that is not here, which is mostly one of a Chinese or Japanese font, in the form PDF.js packs
 * them in. It tells a letter from a blank and no more: a table from codes to numbers leaves each as it is, and one from
 * those numbers to letters has a blank for what is one in some encoding, and `LOST` for all else.
 */
function unknown(name: string) {
  const pair = (value: number) => [value >> 8, value & 0xff]
  const length = (value: number) => [(value >> 14) | 0x80, ((value >> 7) & 0x7f) | 0x80, value & 0x7f]
  if (/^Adobe-.*-UCS2$/.test(name))
    return [
      0,
      ...Array.from({ length: 0x100 }, (_, high) => [0xa1, 1, high, 0, ...length(0xff), 0xd8, 0]).flat(),
      ...[0x01, 0x20, 0x3000, 0x8140, 0xa140, 0xa1a1].flatMap((blank) => [0x81, 1, ...pair(blank), 0, 0x20]),
    ]
  const codes = (from: number, to: number) => [
    ...[0x01, 1, ...pair(from), ...length(to - from)],
    ...[0x61, 1, ...pair(from), ...length(to - from), ...length(from)],
  ]
  return /UCS2|UTF16/.test(name)
    ? [0, ...codes(0, 0xffff)]
    : // Up to 0x80 a code is one byte.
      [0, 0x00, 1, 0, ...length(0x80), 0x60, 1, 0, ...length(0x80), 0, ...codes(0x8100, 0xffff)]
}

/** Each page's text, and the pages without any. */
async function pdf(bytes: Uint8Array): Promise<Converted> {
  const missing = new Set<string>()
  const listed = await contents(bytes, missing)
  const damaged = listed.texts.includes(undefined)
  // Of a download that broke off, the letters left may be wrong ones without their fonts, and nothing would tell.
  if (damaged && !ended(bytes)) throw DocumentText.ruined()
  const { texts, unsure, answers } = damaged ? await contents(unlisted(bytes), missing).catch(() => listed) : listed
  const pages = texts.map((page) => page?.replace(LOST, "").trim())
  const blank = pages.flatMap((page, index) => (page !== undefined && readable(page) ? [] : [index + 1]))
  const unread = blank.filter((page) => pages[page - 1] === undefined)
  const lost = missing.size > 0 || texts.some((page) => page !== undefined && page.search(LOST) >= 0)
  // PDF.js goes no further than a page that its list has wrong, as if that were the last.
  const rest = unread.includes(pages.length)
  if (blank.length === pages.length && !answers.length) {
    if (rest) throw DocumentText.ruined()
    throw new Wordless(
      lost
        ? "its letters are in a font that cannot be read here, often a Chinese or Japanese one; a model that accepts PDF input can read it"
        : "it has no text layer, so it is probably scanned images; a model that accepts PDF or image input can read it",
      pages.length,
    )
  }
  const none = `(no text on this page; it may be a scanned image${lost ? " or in a font that cannot be read here" : ""})`
  return {
    text: [
      // Before all else, since a long one is read a part at a time.
      ...(unread.length
        ? [
            `(주의: 이 PDF는 일부가 망가져 있어서 쪽 ${unread.join(", ")}의 글을 읽지 못했어요.${rest ? " 그 뒤에 쪽이 더 있었을 수도 있어요." : ""} 아래 글이 전부라고 보면 안 돼요. 빠진 쪽은 파일을 다시 받아야 볼 수 있다고 말하고, 파일을 뜯어 찾는 일은 부탁받을 때만 해 주세요.)`,
          ]
        : []),
      ...pages.map((page, index) => {
        if (page === undefined) return `## 쪽 ${index + 1}\n(이 쪽은 망가져 있어서 읽지 못했어요.)`
        return `## 쪽 ${index + 1}\n${readable(page) ? page : none}`
      }),
      ...(answers.length ? [["## 양식에 채운 값", ...answers].join("\n")] : []),
      ...(unsure
        ? [
            `(이 PDF는 그림이 많아 글꼴을 끝까지 확인하지 못했어요. 쪽 ${unsure}부터는 따로 적힌 4, 8, n, l 같은 글자가 체크 표시(✔)나 네모(■) 같은 기호일 수도 있어요.)`,
          ]
        : []),
      ...(lost
        ? [
            "(이 PDF에는 여기서 읽지 못하는 글꼴로 쓴 글자가 있어서, 그 글자는 위의 글에서 빠졌어요. 중국어나 일본어 글자일 때가 많아요.)",
          ]
        : []),
      ...(damaged && !unread.length ? [DocumentText.DAMAGED] : []),
    ]
      .join("\n\n")
      // PDF.js gives this for a letter that its font has no picture of. A file with one is taken for no text at all.
      .replaceAll("\0", "□"),
    blank,
    pages: pages.length,
    ...(unread.length ? { broken: rest ? ("rest" as const) : ("pages" as const) } : {}),
  }
}

/** Whether a PDF has its end. One made to show its first page early, or changed later, has another before that. */
function ended(bytes: Uint8Array) {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return file.lastIndexOf("%%EOF") > file.lastIndexOf("endobj")
}

/**
 * The same PDF without what says where its table of parts is. The table may be wrong about a few of them, and PDF.js
 * then looks through the file for each instead. One made to show its first page early has a second table at its start,
 * which PDF.js takes for good only while the file is as long as that says, so not of this copy either.
 */
const unlisted = (bytes: Uint8Array) =>
  Buffer.from(
    Buffer.from(bytes)
      .toString("latin1")
      .replace(/\bstartxref\s+\d+/g, "startxref 0"),
    "latin1",
  )

/** What is written on each page of a PDF, none for one that cannot be read, and what its form was filled in with. */
async function contents(bytes: Uint8Array, missing: Set<string>) {
  const { getDocumentProxy } = await import("unpdf")
  // PDF.js detaches the buffer it is given, so it gets a copy. Verbosity 0 keeps its warnings about damaged
  // files off the console, which a terminal interface shares.
  const document = await getDocumentProxy(new Uint8Array(bytes), {
    verbosity: 0,
    BinaryDataFactory: letters(missing),
    // Only text is read here. Otherwise PDF.js unpacks every scan on a page that is asked for its fonts.
    maxImageSize: 0,
  })
  const [{ texts, unsure }, answers] = await Promise.all([
    pageTexts(document),
    // A form's answers are drawn over the page and are not part of its text.
    document
      .getFieldObjects()
      .then(async (fields) => formAnswers(fields, await severalChosen(document, fields)))
      .catch(() => []),
  ]).finally(() => document.loadingTask.destroy())
  return { texts, unsure, answers }
}

/** What is written on each page, and the first page, from 1, from which on signs may stand there as letters. */
async function pageTexts(document: PDFDocumentProxy) {
  const pages = await Promise.all(
    Array.from({ length: document.numPages }, (_, index) =>
      document
        .getPage(index + 1)
        .then(async (page) => {
          const { items, styles } = await page.getTextContent()
          return { page, styles, items: items.filter((item) => "str" in item) }
        })
        .catch(() => undefined),
    ),
  )
  const { drawn, unsure } = await dingbats(pages.filter((page) => page !== undefined))
  const texts = pages.map((page) =>
    page?.items
      .map((item) => (drawn.has(item.fontName) ? signs(item.str) : item.str) + (item.hasEOL ? "\n" : ""))
      .join(""),
  )
  return { texts, unsure }
}

interface PageText {
  readonly page: PDFPageProxy
  readonly styles: Readonly<Record<string, { readonly ascent: number }>>
  readonly items: readonly { readonly str: string; readonly fontName: string }[]
}

/**
 * How many steps of drawing are gone through for the names of fonts, which takes a second or two. A page of a form has
 * up to two thousand, and one of a building's plans tens of thousands.
 */
const MAX_STEPS = 500_000

/**
 * Those of the fonts, by PDF.js's own names for them, whose letters are drawn as signs: a tick in a form is a 4 of
 * ZapfDingbats. PDF.js gives the letters and tells a font's name only with what a page draws, so just the pages with one
 * that may be such are asked: it stands in marks of few letters, or is one PDF.js knows no height of.
 */
async function dingbats(pages: readonly PageText[]) {
  const fonts = new Map<string, { readonly page: PDFPageProxy; readonly maybe: boolean }>()
  for (const { page, styles, items } of pages)
    for (const { str, fontName } of items) {
      const marks = str.replace(/\s/g, "")
      const known = fonts.get(fontName)
      if (!marks || known?.maybe === false) continue
      const few = /^[!-~¡-þμ]+$/.test(marks) && new Set(marks).size <= 3
      fonts.set(fontName, {
        page: known?.page ?? page,
        maybe: few || !Number.isFinite(styles[fontName]?.ascent),
      })
    }
  const asked = new Map([...fonts].flatMap(([name, { page, maybe }]) => (maybe ? [[name, page] as const] : [])))
  let steps = 0
  let unsure: number | undefined
  // In the order of the pages, as the fonts are.
  for (const page of new Set(asked.values())) {
    if (steps > MAX_STEPS) {
      unsure = page.pageNumber
      break
    }
    steps += await page.getOperatorList().then(
      (list) => list.fnArray.length,
      () => 0,
    )
    // It would keep every step, with what it draws.
    page.cleanup()
  }
  const drawn = new Set(
    [...asked].flatMap(([name, page]) => {
      const font: unknown = page.commonObjs.has(name) ? page.commonObjs.get(name) : undefined
      const title = font && typeof font === "object" && "name" in font ? String(font.name) : ""
      // The second is the one that free programs put in its place.
      return /dingbats|^(?:[A-Z]{6}\+)?D050000L/i.test(title) ? [name] : []
    }),
  )
  return { drawn, unsure }
}

/** The signs of ZapfDingbats that stand elsewhere in Unicode than the others, which are in the order of its letters. */
const SIGNS: Readonly<Record<string, string>> = {
  ...Object.fromEntries([..."%*+Hlnstuw"].map((letter, index) => [letter, "☎☛☞★●■▲▼◆◗"[index]])),
  ...Object.fromEntries([..."¨©ª«ÕÖ×"].map((letter, index) => [letter, "♣♦♥♠→↔↕"[index]])),
  // PDF.js gives the last of these as the Greek letter, and leaves the second out.
  ...Object.fromEntries([..."¬\xad®¯°±²³´μ"].map((letter, index) => [letter, "①②③④⑤⑥⑦⑧⑨⑩"[index]])),
}

const signs = (text: string) =>
  text.replace(/[!-~¡-þμ]/g, (letter) => {
    const code = letter.charCodeAt(0)
    return SIGNS[letter] ?? String.fromCharCode(0x2700 + code - (code < 0x80 ? 0x20 : 0x40))
  })

interface Widget {
  readonly id?: string
  readonly type?: string
  readonly value?: unknown
  readonly password?: boolean
  readonly hidden?: boolean
  /** What a box is called when it is ticked. */
  readonly exportValues?: unknown
  /** What a list offers: the value kept, and what the person sees. */
  readonly items?: readonly { readonly exportValue?: unknown; readonly displayValue?: unknown }[]
  /** How many of them are chosen, and the page the list is on, from 0. */
  readonly numItems?: number
  readonly page?: number
}

/** All that is chosen in each list where that is more than one, of which PDF.js gives only the first with the fields. */
async function severalChosen(document: PDFDocumentProxy, fields: Record<string, object[]> | null) {
  const lists = Object.values(fields ?? {}).flatMap((found: readonly Widget[]) =>
    found.filter((item) => (item.numItems ?? 0) > 1 && item.page !== undefined),
  )
  const pages = await Promise.all(
    [...new Set(lists.map((item) => item.page!))].map((page) =>
      document.getPage(page + 1).then((found) => found.getAnnotations()),
    ),
  )
  return new Map<unknown, unknown>(pages.flat().map((item) => [item.id, item.fieldValue]))
}

/** What a filled-in form says, a line for each field with an answer. */
function formAnswers(fields: unknown, several: ReadonlyMap<unknown, unknown>) {
  if (!fields || typeof fields !== "object") return []

  return Object.entries(fields).flatMap(([name, found]) => {
    if (!Array.isArray(found)) return []
    const widgets = found.filter((item): item is Widget => !!item && typeof item === "object" && "value" in item)
    // A field drawn in several places has the same answer in each; a parent of other fields has none.
    const widget = widgets.at(-1)
    if (!widget || widget.type === "button") return []
    // A password, and what the form does not show the person, is not for a model to read.
    if (widgets.some((item) => item.password || item.hidden)) return []
    if (widget.type === "checkbox" || widget.type === "radiobutton") {
      const on = widgets.flatMap((item, index) => (item.value && item.value !== "Off" ? [{ item, index }] : []))
      if (widgets.length === 1) return [`- ${name}: ${on.length ? "☑" : "☐"}`]
      // Several boxes of one name are choices, each known by what it is called or else by its place.
      const chosen = on.filter(({ item }) => item.exportValues === undefined || item.exportValues === item.value)
      const words = (chosen.length ? chosen : on).map(({ item, index }) =>
        /\p{L}{2}/u.test(String(item.value)) ? String(item.value) : `${widgets.length}개 가운데 ${index + 1}번째`,
      )
      return [`- ${name}: ${words.length ? `☑ ${[...new Set(words)].join(", ")}` : "☐ (고르지 않음)"}`]
    }
    const seen = (value: unknown) =>
      String(widget.items?.find((item) => item.exportValue === value)?.displayValue ?? value ?? "")
        .trim()
        .replace(/\s*[\r\n]+\s*/g, " ")
    const value = several.get(widget.id) ?? widget.value
    const answer = (Array.isArray(value) ? value : [value]).map(seen).filter(Boolean).join(", ")

    return answer ? [`- ${name}: ${answer}`] : []
  })
}
