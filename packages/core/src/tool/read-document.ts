export * as ReadDocument from "./read-document.js"

import { DocumentText } from "@opencode/util/document-text"
import type { PDFDocumentProxy } from "unpdf/pdfjs"

// Office documents convert through `DocumentText`, which the app's file preview shares. Hangul documents read through
// kordoc, and PDF text stays here: only the read tool and 집현전 search need them.

export type Format = DocumentText.Format | "pdf"

export const LABELS = { ...DocumentText.LABELS, pdf: "PDF" } satisfies Record<Format, string>

/** A document's text, and the PDF pages (from 1) with none, which are probably scanned images and cannot be searched. */
export interface Converted {
  readonly text: string
  readonly blank: readonly number[]
}

// Text a reader can search has a letter, or numbers such as a table's; a page number alone is not enough.
const readable = (text: string) => /\p{L}/u.test(text) || (text.match(/\p{N}/gu)?.length ?? 0) >= 4

export async function convert(format: Format, bytes: Uint8Array): Promise<Converted> {
  if (format === "pdf") return pdf(bytes)
  const text =
    format === "hwp" || format === "hwpx" ? await hangul(format, bytes) : await DocumentText.text(format, bytes)

  // A document made only of pictures, such as scans pasted into a Hangul file, has nothing to read.
  if (!readable(text))
    throw new DocumentText.Unreadable(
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
  // Its OCR and formula models are not shipped and would be downloaded, so both stay off.
  const result = await import("kordoc")
    .then(({ parse }) => parse(Buffer.from(bytes), { ocr: false, formulaOcr: false, plain: true }))
    .catch(() => undefined)
  if (result?.success && result.markdown.trim()) return result.markdown.trim()
  return DocumentText.text(format, bytes)
}

/**
 * What the letters of a Korean font are when the file only names it, as many forms of public offices do and count on the
 * PC having it. PDF.js asks for these tables of Adobe's by name, and unpdf brings none: without them the letters are
 * left out as if they were not there. `missing` is told of those not here, which are mostly of Chinese and Japanese
 * fonts.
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
      missing.add(name)
      throw new Error(`no table of the letters of ${name}`)
    }
  }

/** Each page's text, and the pages without any. */
async function pdf(bytes: Uint8Array): Promise<Converted> {
  const { extractText, getDocumentProxy } = await import("unpdf")
  const missing = new Set<string>()
  // PDF.js detaches the buffer it is given, so it gets a copy. Verbosity 0 keeps its warnings about damaged
  // files off the console, which a terminal interface shares.
  const document = await getDocumentProxy(new Uint8Array(bytes), {
    verbosity: 0,
    BinaryDataFactory: letters(missing),
  }).catch((error: unknown) => {
    if (error instanceof Error && error.name === "PasswordException")
      throw new DocumentText.Unreadable("it is password-protected (encrypted)", "locked")
    throw error
  })
  const [result, answers] = await Promise.all([
    extractText(document, { mergePages: false }),
    // A form's answers are drawn over the page and are not part of its text.
    document
      .getFieldObjects()
      .then(async (fields) => formAnswers(fields, await severalChosen(document, fields)))
      .catch(() => []),
  ]).finally(() => document.loadingTask.destroy())
  const pages = result.text.map((page) => page.trim())
  if (!pages.some(readable) && !answers.length)
    throw new DocumentText.Unreadable(
      missing.size
        ? "its letters are in a font that cannot be read here, often a Chinese or Japanese one; a model that accepts PDF input can read it"
        : "it has no text layer, so it is probably scanned images; a model that accepts PDF or image input can read it",
    )
  const none = `(no text on this page; it may be a scanned image${missing.size ? " or in a font that cannot be read here" : ""})`
  return {
    text: [
      ...pages.map((page, index) => `## 쪽 ${index + 1}\n${readable(page) ? page : none}`),
      ...(answers.length ? [["## 양식에 채운 값", ...answers].join("\n")] : []),
      ...(missing.size
        ? [
            "(이 PDF에는 여기서 읽지 못하는 글꼴로 쓴 글자가 있어서, 그 글자는 위의 글에서 빠졌어요. 중국어나 일본어 글자일 때가 많아요.)",
          ]
        : []),
    ].join("\n\n"),
    blank: pages.flatMap((page, index) => (readable(page) ? [] : [index + 1])),
  }
}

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
