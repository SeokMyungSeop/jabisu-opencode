export * as DocumentText from "./document-text.js"

import { Parser } from "htmlparser2"

// Converts office and Hangul documents to Markdown-like text. It uses only web platform APIs, so the read tool and
// the app's file preview share one converter.

export type Format = "docx" | "pptx" | "hwpx" | "sheet" | "hwp" | "doc" | "ppt"

/** An expected reason a document has no readable text, reported as its own message. */
export class Unreadable extends Error {}

// Converters hold the whole file, and each decompressed part, in memory.
export const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024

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
    return
  }
  if (!startsWith(bytes, COMPOUND_MAGIC)) return
  const streams = await compound(bytes)
  if (streams.has("/FileHeader")) return "hwp"
  if (streams.has("/WordDocument")) return "doc"
  if (streams.has("/PowerPoint Document")) return "ppt"
  if (streams.has("/Workbook") || streams.has("/Book")) return "sheet"
  if (streams.has("/EncryptedPackage")) throw new Unreadable("it is password-protected (encrypted)")
}

export async function text(format: Format, bytes: Uint8Array) {
  if (format === "sheet") return sheet(bytes)
  if (!startsWith(bytes, COMPOUND_MAGIC)) {
    if (format === "hwp") throw new Unreadable("HWP 3.0 and older documents are not supported; save it as HWPX first")
    const archive = zip(bytes)
    const read = await (format === "docx" ? docx(archive) : format === "pptx" ? pptx(archive) : hwpx(archive))
    return archive.damaged() ? `${read}\n\n${DAMAGED}` : read
  }
  if (format === "docx" || format === "pptx" || format === "hwpx")
    throw new Unreadable("it is password-protected (encrypted)")
  const streams = await compound(bytes)
  if (format === "hwp") return hwp(streams)
  if (format === "doc") return doc(streams)
  return ppt(streams)
}

// Stream paths without the root entry's name, such as "/BodyText/Section0".
async function compound(bytes: Uint8Array) {
  const { CFB } = await import("xlsx")
  // SheetJS types its CFB reader as `any`; these are the parts of its container this module reads. Its contents are
  // Node buffers or plain arrays, depending on the runtime.
  const container: { readonly FullPaths: string[]; readonly FileIndex: { readonly content?: ArrayLike<number> }[] } =
    CFB.read(bytes, { type: "array" })
  return new Map(
    container.FullPaths.flatMap((name, index) => {
      const content = container.FileIndex[index].content
      if (!content || content.length === 0) return []
      return [[name.slice(name.indexOf("/")), content instanceof Uint8Array ? content : Uint8Array.from(content)]]
    }),
  )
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

async function sheet(bytes: Uint8Array) {
  const { CFB, read, utils } = await import("xlsx")
  const archive = startsWith(bytes, ZIP_MAGIC) ? zip(bytes) : undefined
  // SheetJS unzips by itself and never ends on some damaged files, so it is given those unzipped, as far as they go.
  const repaired = () => {
    const container = CFB.utils.cfb_new({ fileType: "zip" })
    for (const [name, content] of archive?.parts() ?? []) CFB.utils.cfb_add(container, `/${name}`, content)
    return new Uint8Array(CFB.write(container, { type: "buffer", fileType: "zip" }))
  }
  // Number format 14 is the reader's locale short date, which SheetJS would print as US m/d/yy.
  const workbook = read(archive && !archive.whole() ? repaired() : bytes, {
    type: "array",
    dense: true,
    dateNF: "yyyy-mm-dd",
    cellFormula: false,
    cellHTML: false,
    bookVBA: false,
  })
  const sheets = workbook.SheetNames.map((name, index) => {
    const hidden = workbook.Workbook?.Sheets?.[index]?.Hidden ? " (hidden)" : ""
    const csv = utils.sheet_to_csv(workbook.Sheets[name], { blankrows: false, strip: true }).trimEnd()
    const rows: readonly (readonly ({ readonly c?: readonly { readonly t?: string }[] } | undefined)[] | undefined)[] =
      workbook.Sheets[name]["!data"] ?? []
    const comments = rows.flatMap((row, r) =>
      (row ?? []).flatMap((cell, c) =>
        (cell?.c ?? []).flatMap((comment) => {
          const text =
            comment.t &&
            utf8(comment.t)
              .trim()
              .replace(/\s*\n\s*/g, " ")
          return text ? [`- ${utils.encode_cell({ r, c })}: ${text}`] : []
        }),
      ),
    )
    return [`## Sheet: ${name}${hidden}`, csv || "(empty)", ...(comments.length ? ["### 메모", ...comments] : [])].join(
      "\n",
    )
  })
  return [...sheets, ...(archive?.damaged() ? [DAMAGED] : [])].join("\n\n")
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
  // First, even and other pages each have a header of their own, often the same one, and often a page number alone.
  const repeated = async (type: "header" | "footer") => {
    const targets = relations.flatMap((relation) => (relation.type.endsWith(`/${type}`) ? [relation.target] : []))
    const texts = await Promise.all(targets.map(async (target) => said((await archive.xml(target)) ?? EMPTY)))
    return [...new Set(texts.filter((text) => !PAGE_NUMBER.test(text)))]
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

type NoteKind = "footnote" | "endnote"

const noteMark = (kind: NoteKind, number: number) => `[^${kind === "endnote" ? "e" : ""}${number}]`

/** Nothing, or no more than a page's number, such as - 3 - or 3 / 12쪽. */
const PAGE_NUMBER = /^[-–—\s]*(?:\d{1,4}(?:\s*[/of-]+\s*\d{1,4})?)?[-–—\s]*(?:쪽|페이지)?$/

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
                const span = Number(first(cell, "w:tcPr", "w:gridSpan")?.attributes["w:val"] ?? 1)
                const down = first(cell, "w:tcPr", "w:vMerge")
                const content =
                  down && down.attributes["w:val"] !== "restart"
                    ? DITTO
                    : docxBlocks(cell, reader).filter(Boolean).join("\n")
                return [content, ...Array<string>(Math.max(0, span - 1)).fill("")]
              }),
            ),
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
  const part =
    (node: Element) =>
    (name: string, whole = false) => {
      const text = inline(first(node, name) ?? EMPTY, rules).trim()
      return whole || /^(?:[\p{L}\p{N}.,]*|\([^()]*\))$/u.test(text) ? text : `(${text})`
    }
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

type MathPart = (name: string, whole?: boolean) => string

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
  ["m:d", (part) => `(${part("m:e", true)})`],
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
      const slide = (await archive.xml(part)) ?? EMPTY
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
        `## Slide ${index + 1}${title ? `: ${drawing(title).join(" ")}` : ""}`,
        ...drawing(slide, title),
        ...(await diagrams(archive, relations)),
        ...(await charts(archive, relations)),
        ...(notesText.length === 0 ? [] : ["### Notes", ...notesText]),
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
      const series = descendants(root, "c:ser").map((item) => ({
        name: points(first(item, "c:tx")).join(" "),
        labels: points(first(item, "c:cat") ?? first(item, "c:xVal")),
        values: points(first(item, "c:val") ?? first(item, "c:yVal")),
        // Labels that are dates are kept as the number of days Excel counts.
        dates: descendants(first(item, "c:cat") ?? EMPTY, "c:formatCode").some((node) =>
          /[ymd]/i.test(inline(node, CHART_INLINE, true)),
        ),
      }))
      const length = Math.max(0, ...series.flatMap((item) => [item.labels.length, item.values.length]))
      if (series.every((item) => item.values.length === 0)) return []
      const title = descendants(root, "c:title").flatMap((node) => drawing(node))[0] ?? ""
      const named = series.find((item) => item.labels.length)
      const label = (index: number) => {
        const text = named?.labels[index] ?? ""
        return named?.dates && /^\d+(?:\.0*)?$/.test(text)
          ? new Date(Date.UTC(1899, 11, 30 + Number(text))).toISOString().slice(0, 10)
          : text
      }
      return [
        "",
        `### 차트${title ? `: ${title}` : ""}`,
        table([
          ["", ...series.map((item) => item.name)],
          ...Array.from({ length }, (_, index) => [label(index), ...series.map((item) => item.values[index] ?? "")]),
        ]),
      ]
    }),
  )
  return rendered.flat()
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
      const rowIndex = Number(address?.rowAddr ?? grid.length)
      grid[rowIndex] ??= []
      grid[rowIndex][Number(address?.colAddr ?? grid[rowIndex].length)] = hwpxBlocks(cell).filter(Boolean).join("\n")
    }
  return table(Array.from(grid, (row) => Array.from(row ?? [], (cell) => cell ?? "")))
}

const HWPX_INLINE: Inline = {
  text: new Set(["hp:t"]),
  breaks: { "hp:tab": "\t", "hp:lineBreak": "\n", "hp:fwSpace": " ", "hp:nbSpace": " ", "hp:hyphen": "-" },
  // Tables, text boxes, headers, footers and notes are blocks of their own.
  skip: new Set(["hp:tbl", "hp:drawText", "hp:ctrl", "hp:secPr", "hp:linesegarray", "hp:subList"]),
  paragraph: "hp:p",
}

// HWP 5.0: a compound file whose BodyText sections are record streams.

const HWPTAG_PARA_TEXT = 0x43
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

async function hwp(streams: Map<string, Uint8Array>) {
  const header = streams.get("/FileHeader")
  if (!header || header.length < 40 || !startsWith(header, HWP_MAGIC))
    throw new Unreadable("it is not a valid HWP document")
  const flags = view(header).getUint32(36, true)
  if (flags & 0b10) throw new Unreadable("it is password-protected (encrypted)")
  if (flags & 0b100) throw new Unreadable("it is a distribution document (배포용 문서), whose text HWP encrypts")
  const sections = [...streams.keys()]
    .flatMap((name) => {
      const index = /^\/BodyText\/Section(\d+)$/.exec(name)?.[1]
      return index === undefined ? [] : [{ name, index: Number(index) }]
    })
    .sort((a, b) => a.index - b.index)
  if (sections.length === 0) throw new Unreadable("it has no body text; it may be damaged")
  let broken = false
  const texts = sections.map((section) => {
    const data = streams.get(section.name) ?? new Uint8Array()
    return hwpSection(flags & 0b1 ? inflate(data, undefined, () => void (broken = true)) : data)
  })
  return [...texts, ...(broken ? [DAMAGED] : [])].join("\n\n")
}

// Records nest by level: a table's TABLE record and its cells' LIST_HEADER and paragraph records share one
// level, so any record at a shallower level ends the table.
function hwpSection(data: Uint8Array) {
  const output: string[] = []
  const tables: { level: number; grid: string[][][]; cell?: string[] }[] = []
  const target = () => tables.at(-1)?.cell ?? output
  const close = () => {
    const rows = Array.from(tables.pop()?.grid ?? [], (row) => Array.from(row ?? [], (cell) => (cell ?? []).join("\n")))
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
      current.grid[row][body.getUint16(8, true)] = cell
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
    yield { tag: header & 0x3ff, level: (header >>> 10) & 0x3ff, body: data.subarray(start, start + size) }
    position = start + size
  }
}

// UTF-16 code units map one to one onto string characters, so controls can be skipped by position.
function hwpText(body: Uint8Array) {
  const units = UTF16.decode(body.subarray(0, body.length - (body.length % 2)))
  const output: string[] = []
  for (let position = 0; position < units.length; ) {
    const code = units.charCodeAt(position)
    output.push(code >= 32 ? units[position] : (HWP_CHARACTERS.get(code) ?? ""))
    position += HWP_EXTENDED.has(code) ? 8 : 1
  }
  return output.join("")
}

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
  if (data.getUint16(2, true) < 0xc1) throw new Unreadable("Word 6.0/95 and older documents are not supported")
  const flags = data.getUint16(0x0a, true)
  if (flags & 0x100) throw new Unreadable("it is password-protected (encrypted)")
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
  const properties = (index: number, paragraphs: boolean) =>
    wordProperties(
      word,
      tableStream,
      data.getUint32(pairs + index * 8, true),
      data.getUint32(pairs + index * 8 + 4, true),
      paragraphs ? (streams.get("/Data") ?? new Uint8Array()) : undefined,
    )
  const gone = properties(12, false).filter((run) => wordFlag(run.values, WORD_DELETED))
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
    pieces.push(
      gone
        .filter(({ from, to }) => from < end && to > offset)
        .reduce((text, { from, to }) => {
          const [start, stop] = [Math.max(0, (from - offset) / size), Math.min(length, (to - offset) / size)]
          return text.slice(0, start) + "\x00".repeat(stop - start) + text.slice(stop)
        }, content),
    )
    remaining -= length
  }
  const text = pieces.join("")
  const [body, footnotes, headers, , comments, endnotes, boxes, headerBoxes] = lengths.map((length, index) => {
    const start = lengths.slice(0, index).reduce((sum, before) => sum + before, 0)
    return wordText(text.slice(start, start + length))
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
    ...section(
      "머리말과 꼬리말",
      said(`${headers}\n${headerBoxes}`).filter((line) => !PAGE_NUMBER.test(line)),
    ),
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

const wordFlag = (values: Uint8Array, wanted: number) => values[wordValues(values).get(wanted) ?? -1] === 1

// Fields keep their result and drop their instructions; a cell ends with 0x07 and a row with one more.
function wordText(content: string) {
  const fields: boolean[] = []
  const output: string[] = []
  for (const character of content) {
    const code = character.charCodeAt(0)
    if (code === 0x13) fields.push(false)
    if (code === 0x14 && fields.length > 0) fields[fields.length - 1] = true
    if (code === 0x15) fields.pop()
    if (code === 0x13 || code === 0x14 || code === 0x15 || fields.includes(false)) continue
    output.push(code === 0x07 || code === 0x09 || code >= 0x20 ? character : (WORD_CHARACTERS.get(code) ?? ""))
  }
  const text = output.join("")
  // Without what its paragraphs say, two ends in a row are taken for the end of a row.
  return (
    text.includes(ROW_END)
      ? text.replaceAll(`\x07${ROW_END}`, "\n").replaceAll(ROW_END, "\n")
      : text.replaceAll("\x07\x07", "\n")
  )
    .replaceAll("\x07", "\t")
    .replaceAll(INNER_CELL, " ")
    .replace(new RegExp(`(?: *${IN_CELL} *)+`, "g"), " / ")
    .replace(/(^|[\t\n]) \/ | \/ (?=[\t\n])/g, "$1")
    .replace(/ +(?=[\t\n])/g, "")
}

// PowerPoint 97-2003: the current user's edit chain maps persist IDs to the slide records in slide order.

const PPT_TEXT_CHARS = 0x0fa0
const PPT_TEXT_BYTES = 0x0fa8

function ppt(streams: Map<string, Uint8Array>) {
  const stream = streams.get("/PowerPoint Document")
  if (!stream) throw new Unreadable("it is not a valid PowerPoint 97-2003 presentation")
  const user = streams.get("/Current User")
  const userData = user && user.length >= 20 ? view(user) : undefined
  if (userData && userData.getUint32(12, true) === 0xf3d1c4df)
    throw new Unreadable("it is password-protected (encrypted)")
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
        `## Slide ${index + 1}${title ? `: ${title.replace(/\n/g, " ")}` : ""}`,
        ...body,
        ...(notesTexts.length === 0 ? [] : ["### Notes", ...notesTexts.map((text) => text.text)]),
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
  /** Every part, unzipped as far as it goes. */
  readonly parts: () => Generator<readonly [name: string, content: Uint8Array]>
  /** Whether a part read so far was damaged. */
  readonly damaged: () => boolean
  /** Whether every part can be unzipped to its end. */
  readonly whole: () => boolean
}

function zip(bytes: Uint8Array): Zip {
  const data = view(bytes)
  // The end-of-central-directory record sits within the last 64 KiB plus its own 22 bytes.
  let end = -1
  for (let position = bytes.length - 22; position >= Math.max(0, bytes.length - 22 - 0xffff); position--)
    if (data.getUint32(position, true) === 0x06054b50) {
      end = position
      break
    }
  if (end < 0) throw new Unreadable("it is not a valid ZIP-based document; it may be damaged")
  const entries = new Map<
    string,
    { method: number; flags: number; check: number; size: number; expanded: number; local: number }
  >()
  let broken = false
  let cut = false
  for (let index = 0, position = data.getUint32(end + 16, true); index < data.getUint16(end + 10, true); index++) {
    if (position + 46 > bytes.length || data.getUint32(position, true) !== 0x02014b50) break
    const nameLength = data.getUint16(position + 28, true)
    entries.set(UTF8.decode(bytes.subarray(position + 46, position + 46 + nameLength)), {
      flags: data.getUint16(position + 8, true),
      method: data.getUint16(position + 10, true),
      check: data.getUint32(position + 16, true),
      size: data.getUint32(position + 20, true),
      expanded: data.getUint32(position + 24, true),
      local: data.getUint32(position + 42, true),
    })
    position += 46 + nameLength + data.getUint16(position + 30, true) + data.getUint16(position + 32, true)
  }
  const read = (name: string) => {
    const entry = entries.get(name)
    if (!entry) return
    if (entry.flags & 1) throw new Unreadable("it is password-protected (encrypted)")
    if (entry.local + 30 > bytes.length) throw new Unreadable("it is not a valid ZIP-based document; it may be damaged")
    const start = entry.local + 30 + data.getUint16(entry.local + 26, true) + data.getUint16(entry.local + 28, true)
    const content = bytes.subarray(start, start + entry.size)
    if (entry.method !== 0 && entry.method !== 8)
      throw new Unreadable(`it uses an unsupported compression method (${entry.method})`)
    const output = entry.method === 0 ? content : inflate(content, entry.expanded, () => void (cut = true))
    // Some programs leave the check empty.
    if (cut || (entry.check && crc32(output) !== entry.check)) broken = true
    return output
  }
  function* parts() {
    for (const name of entries.keys()) {
      const content = name.endsWith("/") ? undefined : read(name)
      if (content) yield [name, content] as const
    }
  }
  return {
    names: [...entries.keys()],
    xml: async (name) => {
      const content = read(name)
      return content && parseXml(UTF8.decode(content))
    },
    parts,
    damaged: () => broken,
    whole: () => {
      for (const _ of parts()) if (cut) break
      return !cut
    },
  }
}

const CRC = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

function crc32(bytes: Uint8Array) {
  let value = 0xffffffff
  for (let index = 0; index < bytes.length; index++) value = CRC[(value ^ bytes[index]) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

// Raw DEFLATE that stops at the end of the stream as zlib does: Hancom writes some HWP sections with bytes after it, and
// web decompression streams reject those bytes along with the output. SheetJS's own inflater never ends on some damaged
// data, which would hold the engine for good, so each step here takes input and none goes on past its end.
function inflate(bytes: Uint8Array, size?: number, damage?: () => void) {
  const limit = () =>
    new Unreadable(`a part of it expands past the ${MAX_DOCUMENT_BYTES / 1024 / 1024} MiB document limit`)
  if (size !== undefined && size > MAX_DOCUMENT_BYTES) throw limit()
  const damaged = () => new Damaged("a part of it is damaged")
  let output = new Uint8Array(Math.max(1024, Math.min(size || bytes.length * 4, MAX_DOCUMENT_BYTES)))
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
    if (length + more > MAX_DOCUMENT_BYTES) throw limit()
    const larger = new Uint8Array(Math.min(MAX_DOCUMENT_BYTES, Math.max(output.length * 2, length + more)))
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
        if (position + 4 + stored > bytes.length) throw damaged()
        room(stored)
        output.set(bytes.subarray(position + 4, position + 4 + stored), length)
        length += stored
        position += 4 + stored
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
        if (distance > length) throw damaged()
        room(run)
        for (let index = 0; index < run; index++, length++) output[length] = output[length - distance]
      }
    }
  } catch (error) {
    // As much as came out before the damage, for a caller who says that it is not all.
    if (!damage || !(error instanceof Damaged)) throw error
    damage()
  }
  return output.subarray(0, length)
}

class Damaged extends Unreadable {}

const DAMAGED = "(이 파일은 일부가 망가져 있어서 빠지거나 틀린 글이 있을 수 있어요.)"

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

function parseXml(content: string) {
  const root: Element = { name: "", attributes: {}, children: [] }
  const stack = [root]
  const parser = new Parser(
    {
      onopentag: (name, attributes) => {
        const element = { name, attributes, children: [] }
        stack[stack.length - 1].children.push(element)
        stack.push(element)
      },
      ontext: (value) => void stack[stack.length - 1].children.push(value),
      onclosetag: () => void (stack.length > 1 && stack.pop()),
    },
    { xmlMode: true, decodeEntities: true },
  )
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
function table(rows: string[][]) {
  const width = Math.max(0, ...rows.map((row) => row.length))
  if (rows.every((row) => row.every((cell) => !cell?.trim()))) return ""
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, index) =>
      (cells[index] ?? "")
        .trim()
        .replace(/\|/g, "\\|")
        .replace(/\s*\n\s*/g, "<br>"),
    ).join(" | ")} |`
  return [line(rows[0]), line(Array<string>(width).fill("---")), ...rows.slice(1).map(line)].join("\n")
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
