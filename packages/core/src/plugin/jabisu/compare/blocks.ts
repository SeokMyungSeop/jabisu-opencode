export * as DocumentBlocks from "./blocks.js"

// A document's text as the paragraphs and table rows two versions of it are compared by, and what counts as the same
// text: spacing says nothing, unless it may be what sets two numbers or two columns apart.

export interface Source {
  readonly text: string
  /** Read out of a document, so its headings and tables are written in Markdown or HTML. */
  readonly converted: boolean
  /** Its lines break where the page does, as in a PDF, so lines say nothing about paragraphs. */
  readonly loose: boolean
  /** Its lines are rows of a sheet, with commas between the cells. */
  readonly sheet: boolean
}

/** A paragraph, or a table row. */
export interface Block {
  /** As shown: a row's cells are set apart by " | ". */
  readonly text: string
  /** With its spacing as written. */
  readonly written: string
  /** What is compared: the text without its spacing, a row's cells still set apart. */
  readonly key: string
  readonly cells?: readonly string[]
  /** The first row of the table it is in, which mostly names the columns. */
  readonly head?: string
  /** The number it starts with, whether that is the next of a list that counts up from one, and its key without it. */
  readonly item?: { readonly kind: string; readonly number: number; readonly follows: boolean; readonly rest: string }
  /** What its spacing is compared in: a row's cells, or the whole text; without the number it starts with. */
  readonly pieces: readonly string[]
  /** The headings it stands under. */
  readonly place: string
  /** The PDF page or the slide it is on. */
  readonly page?: number
}

/** A document with more paragraphs or rows than can be compared in the time the engine can spare. */
export class TooLong extends Error {
  constructor(readonly lines: number) {
    super(`${lines} lines`)
  }
}

/** The most paragraphs and rows compared on one side. */
export const MAX_BLOCKS = 60_000

const unify = (text: string) =>
  text
    .normalize("NFC")
    .replace(/[\u200b-\u200d\u00ad\ufeff]+/g, "")
    .replace(/[·‧•・]/g, "ㆍ")
    .replace(/[“”„]/g, '"')
    .replace(/[‘’]/g, "'")

export const keyOf = (text: string) => unify(text).replace(/\s+/g, "")

/** A text's letters, and how wide the gap in front of each is. */
function apart(text: string) {
  const letters: string[] = []
  const gaps: number[] = []
  let gap = 0

  for (const letter of unify(text).trim()) {
    if (!letter.trim()) {
      gap++
      continue
    }
    letters.push(letter)
    gaps.push(gap)
    gap = 0
  }

  return { letters, gaps }
}

const NUMBER = /\d/
const LATIN = /[A-Za-z]/
const HANGUL = /[가-힣]/
// How much wider a gap may get before what follows it may stand in another column. A heading is often spaced out letter
// by letter, as in 공   고.
const COLUMN = { hangul: 8, other: 4 } as const

/** Whether two texts differ at most in spacing that says nothing. */
export function alike(one: string, other: string) {
  if (one === other) return true
  const [left, right] = [apart(one), apart(other)]

  if (left.letters.length !== right.letters.length) return false

  return left.letters.every((letter, index) => {
    if (letter !== right.letters[index]) return false
    const [gap, other] = [left.gaps[index]!, right.gaps[index]!]
    const before = left.letters[index - 1]

    if (gap === other || before === undefined) return true
    const both = (kind: RegExp) => kind.test(before) && kind.test(letter)
    // Two numbers, or two English words, against one.
    if ((gap === 0 || other === 0) && (both(NUMBER) || both(LATIN))) return false

    return Math.abs(gap - other) < (both(HANGUL) ? COLUMN.hangul : COLUMN.other)
  })
}

const unescape = (text: string) => text.replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, "$1")

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " }

/** The rows of a sheet written with commas; a quoted cell may hold commas and line breaks. */
function records(text: string) {
  const out: string[][] = [[]]
  let cell = ""
  let quoted = false
  const end = () => {
    out.at(-1)!.push(cell)
    cell = ""
  }

  for (let at = 0; at < text.length; at++) {
    const letter = text[at]!

    if (quoted) {
      if (letter !== '"') cell += letter
      else if (text[at + 1] === '"') cell += text[++at]
      else quoted = false
    } else if (letter === '"' && !cell) quoted = true
    else if (letter === ",") end()
    else if (letter === "\n") {
      end()
      if (out.length > MAX_BLOCKS) throw new TooLong(out.length)
      out.push([])
    } else cell += letter
  }
  end()

  return out
}

/** A line as a reader sees it. */
interface Line {
  readonly text: string
  readonly written: string
  /** How deep a heading it is, when the reader of the document says so. */
  readonly depth?: number
  readonly cells?: readonly string[]
  readonly pieces: readonly string[]
}

const paragraph = (text: string, written = text): Line => ({ text, written, pieces: [text] })

/** A row by what its cells are compared by, and what they are shown as when that is something else. */
function row(pieces: readonly string[], shown = pieces): Line {
  const cells = shown.map((cell) => cell.replace(/\s+/g, " ").trim())

  return { text: cells.map((cell) => cell || " ").join(" | "), written: pieces.join(" | "), cells, pieces }
}

// Between two rows a line that starts with tabs has empty cells; elsewhere the tabs only indent it.
const tabbed = (line: string | undefined) => line !== undefined && /[^\t]\t/.test(line.trimEnd())

const cellText = (html: string, inner: readonly Line[]) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name: string) => ENTITIES[name]!)
    // A table in a cell is one line of it.
    .replace(ROW, (_, index: string) => inner[Number(index)]!.text)
    .replace(/\s*\n\s*/g, " ")
    .trim()

/**
 * The rows of an HTML table, which is how one with merged cells comes. A cell that reaches over several columns says
 * from which to which, by their names in the first row, since in a schedule that is how long something lasts; and one
 * that reaches down stands in each row it covers as 〃, since what is beside it belongs to it.
 */
function merged(html: string, inner: readonly Line[]): Line[] {
  // What reaches down into each column, and for how many more rows.
  const above: { left: number; readonly text: string; readonly first: boolean }[] = []
  const names: string[] = []

  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(([, content], index) => {
    const [cells, pieces]: [string[], string[]] = [[], []]
    let column = 0
    const covered = () => {
      for (; above[column]?.left; column++) {
        const over = above[column]!
        over.left--
        if (!over.first) continue
        pieces.push(DITTO)
        cells.push(`${DITTO} ${over.text}`.trim())
      }
    }

    for (const [, attributes, cell] of content!.matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)) {
      covered()
      const reach = (name: string) =>
        Math.min(MAX_REACH, Number(new RegExp(`${name}\\s*=\\s*["']?(\\d+)`, "i").exec(attributes!)?.[1] ?? 1))
      const [wide, tall] = [reach("colspan"), reach("rowspan")]
      const text = cellText(cell!, inner)
      const [from, to] = [names[column], names[column + wide - 1]]

      pieces.push(wide > 1 ? `${text} ⟨${column + 1}-${column + wide}⟩` : text)
      cells.push(
        wide > 1 ? `${text} ⟨${index && from && to && from !== to ? `${from}~${to}` : `가로${wide}칸`}⟩`.trim() : text,
      )
      for (let place = 0; place < wide; place++) {
        above[column + place] = { left: tall - 1, text, first: place === 0 }
        if (index === 0) names[column + place] = text
      }
      column += wide
    }
    covered()

    return row(pieces, cells)
  })
}

const DITTO = "〃"
// No table is as wide or as long as a broken document may say.
const MAX_REACH = 1_000
// What stands in the text for a row of an HTML table, between two of a character that no text has.
const ROW = /\ufdd0(\d+)\ufdd0/g
const ROW_LINE = /^\ufdd0(\d+)\ufdd0$/

/** What a paragraph or a row says, without what was added to show how a cell is merged. */
export const wordsOf = (block: Block) =>
  block.cells
    ? block.cells
        .filter((cell) => !cell.startsWith(DITTO))
        .map((cell) => cell.replace(/\s?⟨[^⟩]*⟩$/, ""))
        .join(" ")
    : block.text

/** The text with its HTML tables, inner ones first, taken out as rows. */
function tables(text: string) {
  const found: Line[] = []
  let out = text.replaceAll("\ufdd0", "")

  for (;;) {
    const next = out.replace(/<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/gi, (_, inside: string) => {
      const from = found.length
      found.push(...merged(inside, found))
      return ["", ...found.slice(from).map((_, index) => `\ufdd0${from + index}\ufdd0`), ""].join("\n")
    })

    if (next === out) return { text: out, rows: found }
    out = next
  }
}

/** A line of the text as a paragraph or a row; nothing for the rule under a table's heading. */
function shown(raw: string, converted: boolean, among: boolean): Line | undefined {
  const line = raw.trim()

  if (converted && /^\|.*\|$/.test(line)) {
    const cells = line
      .slice(1, -1)
      .split(/(?<!\\)\|/)
      .map((cell) => unescape(cell.replace(/<br\s*\/?>/gi, " ")).trim())

    return cells.every((cell) => /^:?-{3,}:?$/.test(cell)) ? undefined : row(cells)
  }
  if (raw.includes("\t") && (among || tabbed(raw))) return row(raw.split("\t"))
  if (!converted) return paragraph(line, raw.trimEnd())
  const depth = /^(#{1,6})\s/.exec(line)?.[1]?.length
  const text = unescape(line.replace(/^#{1,6}\s+/, ""))

  return { ...paragraph(text), ...(depth ? { depth } : {}) }
}

// Headings from the widest down: 제1장 and Ⅰ., then 제1조(목적), 1. and □, then 가. and ○. An article a sentence starts
// by referring to, as in 제3조에 따른 or 제3조 제1항의, is not one, and neither is an item that is a whole sentence.
const HEADINGS = [
  /^(?:제\s*\d+\s*[편장부](?=\s|\(|$)|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ]+\s*[.\s])/,
  /^(?:제\s*\d+\s*[절조](?:의\s*\d+)?(?=\s|\(|$)(?!\s+(?:제\s*\d|및|또는|내지|부터))|\d{1,2}\.\s+(?![\d\s])|[□■])/,
  /^(?:[가-하]\.\s|[○●◦])/,
]

const levelOf = (line: Line) => {
  if (line.depth) return Math.min(line.depth, HEADINGS.length) - 1
  if (line.cells) return undefined
  const level = HEADINGS.findIndex((heading) => heading.test(line.text))

  return level < 0 || (/[.?!]$/.test(line.text) && !line.text.startsWith("제")) ? undefined : level
}

const short = (text: string, length: number) => {
  const letters = [...text]
  return letters.length <= length ? text : `${letters.slice(0, length).join("").trimEnd()}…`
}

const PAGE = /^## Page (\d+)$/
const SLIDE = /^## Slide (\d+)(?:: (.*))?$/
const SHEET = /^## Sheet: (.*)$/
const CHART = /^### Chart(?:: (.*))?$/
const BLANK = "(no text on this page; it may be a scanned image)"
// What the readers put over the parts of a document outside its body.
const PARTS: Readonly<Record<string, string>> = {
  "### Footnotes": "각주",
  "### Endnotes": "미주",
  "### Comments": "메모",
  "### Header": "머리말",
  "### Footer": "꼬리말",
  "### Header and footer": "머리말과 꼬리말",
  "### Text boxes": "글상자",
  "### Notes": "발표자 노트",
  "### Chart": "차트",
  "## Form fields": "양식 칸",
}
// The mark of a note in the text, whose number moves with every note put in before it.
const NOTE = /\[\^e?\d+\](?!:)/g

const LETTERS = "가나다라마바사아자차카타파하"
const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳"
// How items are numbered. A date such as 10.(금) or 1. 5. only looks like the third.
const NUMBERINGS: readonly (readonly [kind: string, pattern: RegExp, count: (found: string) => number])[] = [
  ["제조", /^제\s*(\d+)\s*조(?=[\s(]|$)/, Number],
  ["제장", /^제\s*(\d+)\s*[편장부절]/, Number],
  ["1.", /^(\d{1,3})\.(?!\s*(?:\d|\([월화수목금토일]\)))/, Number],
  ["1)", /^\(?(\d{1,3})\)/, Number],
  ["가.", /^([가나다라마바사아자차카타파하])\./, (found) => LETTERS.indexOf(found) + 1],
  ["가)", /^\(?([가나다라마바사아자차카타파하])\)/, (found) => LETTERS.indexOf(found) + 1],
  ["①", /^([①-⑳])/, (found) => CIRCLED.indexOf(found) + 1],
  ["각주", /^\[\^e?(\d+)\]:/, Number],
]

/** The number a paragraph or a row starts with, and what is left without it. */
function numbered(line: Line) {
  if (line.cells) {
    const [head, ...others] = line.pieces
    return /^\s*\d{1,5}\s*$/.test(head ?? "") && others.some((cell) => cell.trim())
      ? { kind: "연번", number: Number(head), pieces: others }
      : undefined
  }
  if (!/^[\d제가-하①-⑳([]/.test(line.text)) return undefined
  for (const [kind, pattern, count] of NUMBERINGS) {
    const found = pattern.exec(line.text)
    if (!found) continue
    const rest = line.text.slice(found[0].length)

    return rest.trim() ? { kind, number: count(found[1]!), pieces: [rest] } : undefined
  }
  return undefined
}

const joined = (pieces: readonly string[]) => pieces.map(keyOf).join("|")

export interface Blocks {
  readonly blocks: readonly Block[]
  /** Table rows with nothing in them, which are no blocks. */
  readonly blank: number
  /** Numbers that count up at the top or bottom of a PDF's pages, taken for page numbers and left out. */
  readonly folios: number
}

/** The document's paragraphs and table rows in order, with where each stands. */
export function read(source: Source): Blocks {
  const { text, folios } = source.loose ? withoutFolios(source.text) : { text: source.text, folios: 0 }
  const { text: plain, rows } = source.converted ? tables(text) : { text, rows: [] }
  const lines = plain.split(/\r\n|\r|\n/)
  // Between two paragraphs there is an empty line or two.
  if (lines.length > 4 * MAX_BLOCKS) throw new TooLong(lines.length)
  const headings = HEADINGS.map(() => "")
  const blocks: Block[] = []
  // The number the last list of each kind has come to, counting up from one without a gap.
  const counted = new Map<string, number>()
  let part = ""
  let page: number | undefined
  // The first row of the table the lines are in.
  let head: string | undefined
  let blank = 0

  const add = (line: Line) => {
    if (blocks.length >= MAX_BLOCKS) throw new TooLong(lines.length)
    if (line.cells?.every((cell) => !cell)) {
      if (line.cells.length > 1) blank++
      return
    }
    const top = line.cells ? head : undefined

    head = line.cells ? (head ?? line.text) : undefined
    const unnoted = (text: string) => (text.includes("[^") ? text.replace(NOTE, "[^]") : text)
    const key = joined(line.pieces.map(unnoted))

    if (!key) return
    const found = numbered(line)
    const pieces = (found?.pieces ?? line.pieces).map(unnoted)
    const follows = !!found && (found.number === 1 || found.number === (counted.get(found.kind) ?? 0) + 1)
    const level = levelOf(line)

    blocks.push({
      text: line.text,
      written: unnoted(line.written),
      key,
      pieces,
      ...(line.cells ? { cells: line.cells } : {}),
      ...(top ? { head: top } : {}),
      ...(found
        ? { item: { kind: found.kind, number: found.number, follows, rest: joined(pieces) } }
        : {}),
      place: [part, ...headings.slice(0, level)].filter(Boolean).join(" > "),
      ...(page ? { page } : {}),
    })
    if (found && follows) counted.set(found.kind, found.number)
    if (level === undefined) return
    headings.fill("", level)
    headings[level] = short(line.text, 30)
  }
  /** Whether a line is a heading the reader put in: which page, slide, sheet or part follows. */
  const marked = (raw: string) => {
    const line = raw.trim()
    if (!source.converted || (!line.startsWith("##") && line !== BLANK)) return false

    if (source.loose && (PAGE.test(line) || line === BLANK)) {
      page = Number(PAGE.exec(line)?.[1] ?? page)
      return true
    }
    const [slide, sheet, chart] = [SLIDE.exec(line), SHEET.exec(line), CHART.exec(line)]
    const name = PARTS[chart ? "### Chart" : line]

    if (!slide && !sheet && !name) return false
    headings.fill("")
    part = name ?? (sheet ? `시트 「${sheet[1]}」` : "")
    if (slide) page = Number(slide[1])
    else if (line.startsWith("## ")) page = undefined
    const title = slide?.[2] ?? (sheet ? `시트 이름: ${sheet[1]}` : chart?.[1])

    if (title) add(paragraph(title))
    return true
  }

  if (source.sheet) {
    // A cell may hold a line break, so a sheet's lines are read together.
    let sheet: string[] = []
    const close = () => {
      if (sheet.length) for (const cells of records(sheet.join("\n"))) add(row(cells))
      sheet = []
    }

    for (const line of lines) {
      if (source.converted && (SHEET.test(line) || line === "### Comments")) {
        close()
        marked(line)
      } else if (part === PARTS["### Comments"]) add(paragraph(line.trim()))
      else if (line !== "(empty)") sheet.push(line)
    }
    close()

    return { blocks, blank, folios }
  }
  lines.forEach((raw, index) => {
    if (marked(raw)) return
    const taken = ROW_LINE.exec(raw)?.[1]
    const line = taken
      ? rows[Number(taken)]
      : shown(raw, source.converted, tabbed(lines[index - 1]) || tabbed(lines[index + 1]))

    if (line) add(line)
  })

  return { blocks, blank, folios }
}

const FOLIO = /^[-–—\s]*(\d{1,4})(?:\s*\/\s*\d{1,4})?[-–—\s]*쪽?$/

/**
 * A PDF's text without its page numbers, which move with every page put in. Only a number that counts up with the pages
 * is one: a year on the cover or a total at the foot of a page stays.
 */
function withoutFolios(text: string) {
  const pages = text.split(/^(?=## Page \d+$)/m).map((page) => page.split("\n"))
  let folios = 0

  for (const side of ["top", "bottom"] as const) {
    const found = pages.flatMap((lines, page) => {
      const filled = lines.flatMap((line, index) => (line.trim() && !PAGE.test(line.trim()) ? [index] : []))
      const index = side === "top" ? filled[0] : filled.at(-1)
      const number = index === undefined ? undefined : FOLIO.exec(lines[index]!.trim())?.[1]

      // A page with nothing but a number is about that number.
      return number !== undefined && filled.length > 1 ? [{ page, index: index!, offset: Number(number) - page }] : []
    })

    for (const items of Map.groupBy(found, (item) => item.offset).values()) {
      if (items.length < 2) continue
      for (const item of items) pages[item.page]![item.index] = ""
      folios += items.length
    }
  }

  return { text: pages.map((lines) => lines.join("\n")).join(""), folios }
}
