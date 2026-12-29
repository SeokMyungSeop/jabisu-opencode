export * as DocumentCompare from "./documents.js"

import { diffArrays } from "diff"
import { LawAmendment } from "../law/amendment.js"

// What changed between two versions of a document, worked out here instead of read out by a model, which skips changes
// in long documents. Every paragraph and table row of both ends up in exactly one place: the same in both, changed,
// added, removed or moved. Spacing, line breaks and the shapes of quotes and middle dots are not changes, but the
// places where they are all that differ are counted, so nothing is left out without a word.

export interface Source {
  readonly text: string
  /** Read out of a document, so its headings and tables are written in Markdown or HTML. */
  readonly converted: boolean
  /** Its lines break where the page does, as in a PDF, so lines say nothing about paragraphs. */
  readonly loose: boolean
}

/** A paragraph, or a table row with its cells set apart by " | ". */
export interface Block {
  readonly text: string
  /** The text with its spacing as written. */
  readonly written: string
  /** What is compared: the text without its spacing. */
  readonly key: string
  /** The headings it stands under. */
  readonly place: string
  /** The PDF page it is on. */
  readonly page?: number
}

export interface Change {
  readonly kind: "changed" | "added" | "removed" | "moved"
  readonly place: string
  readonly page?: number
  /** The text on each side, its changed words underlined; empty on the side that has none. */
  readonly before: LawAmendment.Line
  readonly after: LawAmendment.Line
  /** A number, date or amount is among the changed words. */
  readonly numbers: boolean
}

export interface Result {
  readonly changes: readonly Change[]
  /** What was compared one by one: paragraphs and table rows, or the words of a PDF. */
  readonly unit: "paragraph" | "word"
  readonly before: number
  readonly after: number
  readonly same: number
  /** Places where only spacing, line breaks or the shape of a quote or middle dot differ. */
  readonly spacing: number
  /** Items that are the same but for their number, moved up or down by one put in or taken out before them. */
  readonly renumbered: readonly Change[]
  /** Numbers alone at the top or bottom of a PDF page, taken for page numbers and left out. */
  readonly folios: number
}

const keyOf = (text: string) =>
  text
    .normalize("NFC")
    .replace(/[\s\u200b-\u200d\u00ad\ufeff]+/g, "")
    .replace(/[·‧•・]/g, "ㆍ")
    .replace(/[“”„]/g, '"')
    .replace(/[‘’]/g, "'")

const unescape = (text: string) => text.replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, "$1")

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " }

const cellText = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name: string) => ENTITIES[name]!)
    .replace(/\s+/g, " ")
    .trim()
    .replaceAll("|", "\\|")

/** The text with its HTML tables, which a table with merged cells comes as, written as Markdown rows, inner ones first. */
function rows(text: string) {
  let out = text

  for (;;) {
    const next = out.replace(/<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/gi, (_, inside: string) =>
      [
        "",
        ...[...inside.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(
          ([, row]) =>
            `| ${[...row!.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(([, cell]) => cellText(cell!)).join(" | ")} |`,
        ),
        "",
      ].join("\n"),
    )

    if (next === out) return out
    out = next
  }
}

/** A converted document's line as a reader sees it; none for the rule under a table's heading. */
function shown(line: string) {
  const text = line.trim()

  if (!/^\|.*\|$/.test(text)) return unescape(text.replace(/^#{1,6}\s+/, ""))
  const cells = text
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => unescape(cell.trim()))

  if (cells.every((cell) => /^:?-{3,}:?$/.test(cell)) || cells.every((cell) => !cell)) return undefined

  return cells.join(" | ")
}

// Headings from the widest down: 제1장 and Ⅰ., then 제1조, 1. and □, then 가. and ○.
const HEADINGS = [
  /^(?:제\s*\d+\s*[편장부]|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ]+\s*[.\s])/,
  /^(?:제\s*\d+\s*[절조]|\d{1,2}\.\s|[□■])/,
  /^(?:[가-하]\.\s|[○●◦])/,
]

const levelOf = (line: string, text: string, converted: boolean) => {
  const marks = converted ? /^\s*(#{1,6})\s/.exec(line)?.[1]?.length : undefined
  if (marks) return Math.min(marks, HEADINGS.length) - 1
  const level = HEADINGS.findIndex((heading) => heading.test(text))

  return level < 0 ? undefined : level
}

const short = (text: string, length: number) => {
  const letters = [...text]
  return letters.length <= length ? text : `${letters.slice(0, length).join("").trimEnd()}…`
}

const PAGE = /^## Page (\d+)$/
const BLANK = "(no text on this page; it may be a scanned image)"
const FOLIO = /^[-–—\s]*\d{1,4}(?:\s*\/\s*\d{1,4})?[-–—\s]*쪽?$/

/** A PDF's text without the page numbers at the top and bottom of its pages, which move with every page put in. */
function withoutFolios(text: string) {
  let folios = 0
  const pages = text.split(/^(?=## Page \d+$)/m).map((page) => {
    const lines = page.split("\n")
    const filled = lines.flatMap((line, index) => (line.trim() && !PAGE.test(line.trim()) ? [index] : []))

    // A page with nothing but a number is about that number.
    for (const index of new Set([filled[0], filled.at(-1)]))
      if (index !== undefined && filled.length > 1 && FOLIO.test(lines[index]!.trim())) {
        lines[index] = ""
        folios++
      }

    return lines.join("\n")
  })

  return { text: pages.join(""), folios }
}

/** The document's paragraphs and table rows in order, with where each stands. */
export function blocks(source: Source): Block[] {
  const headings = HEADINGS.map(() => "")
  const out: Block[] = []
  let page: number | undefined

  for (const line of (source.converted ? rows(source.text) : source.text).split(/\r\n|\r|\n/)) {
    const mark = source.loose ? PAGE.exec(line.trim())?.[1] : undefined

    if (mark) page = Number(mark)
    if (mark || (source.loose && line.trim() === BLANK)) continue
    const written = (source.converted ? shown(line) : line)?.trim()

    if (!written) continue
    const text = written.replace(/\s+/g, " ")
    const key = keyOf(text)

    if (!key) continue
    const level = levelOf(line, text, source.converted)

    out.push({
      text,
      written,
      key,
      place: headings.slice(0, level).filter(Boolean).join(" > "),
      ...(page ? { page } : {}),
    })
    if (level === undefined) continue
    headings.fill("", level)
    headings[level] = short(text, 30)
  }

  return out
}

/** A run that is the same on both sides, or what one side has where the other has something else. */
interface Part {
  readonly same: boolean
  readonly before: readonly [from: number, to: number]
  readonly after: readonly [from: number, to: number]
}

// The engine answers every chat from one thread, so a comparison may not hold it for long.
const TIMEOUT = 1_000

/** Both sides from start to end as runs, the shortest set of changes unless the two have too little in common. */
function parts(before: readonly string[], after: readonly string[]): Part[] {
  const found = diffArrays([...before], [...after], { timeout: TIMEOUT, maxEditLength: 20_000 })
  const out: Part[] = []
  let i = 0
  let j = 0
  const push = (same: boolean, removed: number, added: number) => {
    const last = out.at(-1)

    if (last && !same && !last.same)
      out[out.length - 1] = { same, before: [last.before[0], i + removed], after: [last.after[0], j + added] }
    else out.push({ same, before: [i, i + removed], after: [j, j + added] })
    i += removed
    j += added
  }

  if (found) {
    for (const part of found)
      if (part.added) push(false, 0, part.value.length)
      else if (part.removed) push(false, part.value.length, 0)
      else push(true, part.value.length, part.value.length)

    return out
  }
  // Too different for that in the time allowed: each piece pairs with the next equal one, which still leaves out none.
  const places = new Map<string, { readonly at: number[]; next: number }>()

  after.forEach((key, index) => {
    const place = places.get(key)

    if (place) place.at.push(index)
    else places.set(key, { at: [index], next: 0 })
  })
  before.forEach((key, index) => {
    const place = places.get(key)

    if (!place) return
    while (place.next < place.at.length && place.at[place.next]! < j) place.next++
    const next = place.at[place.next]

    // A piece far ahead is more likely a common word than this one.
    if (next === undefined || next - j > 200) return
    if (index > i || next > j) push(false, index - i, next - j)
    push(true, 1, 1)
  })
  if (i < before.length || j < after.length) push(false, before.length - i, after.length - j)

  return out
}

const pairsOf = (key: string) => {
  const letters = [...key]
  const count = new Map<string, number>()

  for (let index = 0; index < letters.length - 1; index++) {
    const pair = letters[index]! + letters[index + 1]!
    count.set(pair, (count.get(pair) ?? 0) + 1)
  }

  return { count, size: Math.max(0, letters.length - 1) }
}

/** How much of two texts is alike, from 0 to 1, by the letter pairs they share. */
function likeness(one: ReturnType<typeof pairsOf>, other: ReturnType<typeof pairsOf>) {
  // Texts of very different lengths cannot be alike enough, whatever they say.
  if (2 * Math.min(one.size, other.size) < (ALIKE - NUMBERED) * (one.size + other.size)) return 0
  let shared = 0

  for (const [pair, count] of one.count) shared += Math.min(count, other.count.get(pair) ?? 0)

  return shared && (2 * shared) / (one.size + other.size)
}

// Two paragraphs this much alike are one paragraph that was changed; less, one was removed and another added. An item
// that keeps its number, such as 2. or 제7조, is more likely the same item rewritten.
const ALIKE = 0.4
const NUMBERED = 0.2

const LABEL = /^(?:제\s*\d+\s*[조장절항](?:의\s*\d+)?|\(?\d{1,3}[.)]|\(?[가-하][.)]|[①-⑳])/

const labelOf = (block: Block) => LABEL.exec(block.text)?.[0]

/** What an item says after its number; none when what follows is a number too, as in the date 1. 5.(월). */
const itemOf = (block: Block) => {
  const label = labelOf(block)
  const rest = label === undefined ? "" : block.text.slice(label.length)

  return rest && !/^\s*\d/.test(rest) ? keyOf(rest) : undefined
}

// Fewer items than this with a new number are listed like any change; more would bury the change that moved them.
const RENUMBERED = 3
// How many pairs of paragraphs are weighed for one stretch of changes.
const MAX_PAIRS = 160_000

/**
 * Which paragraph became which, in order, so that the pairs are as alike as they can be. A long stretch, such as a
 * table with a column changed in every row, is paired piece by piece, each with the piece at the same height.
 */
function paired(before: readonly Block[], after: readonly Block[]): (readonly [number, number])[] {
  const longer = Math.max(before.length, after.length)
  const pieces = Math.ceil(longer / Math.max(1, Math.floor(MAX_PAIRS / Math.max(1, longer))))

  if (pieces > 1 && before.length * after.length > MAX_PAIRS)
    return Array.from({ length: pieces }, (_, index) => {
      const [i, j] = [before.length, after.length].map((length) => Math.floor((index * length) / pieces)) as [
        number,
        number,
      ]
      const [to, end] = [before.length, after.length].map((length) => Math.floor(((index + 1) * length) / pieces)) as [
        number,
        number,
      ]

      return paired(before.slice(i, to), after.slice(j, end)).map(([from, at]) => [from + i, at + j] as const)
    }).flat()
  const left = before.map((block) => pairsOf(block.key))
  const right = after.map((block) => pairsOf(block.key))
  const [from, to] = [before.map(labelOf), after.map(labelOf)]
  const alike = left.map((one, i) =>
    right.map((other, j) => likeness(one, other) + (from[i] !== undefined && from[i] === to[j] ? NUMBERED : 0)),
  )
  const best = Array.from({ length: before.length + 1 }, () => new Float64Array(after.length + 1))

  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--) {
      const score = alike[i]![j]!
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, score >= ALIKE ? best[i + 1]![j + 1]! + score : 0)
    }
  const out: (readonly [number, number])[] = []
  let i = 0
  let j = 0

  while (i < before.length && j < after.length) {
    const score = alike[i]![j]!

    if (score >= ALIKE && best[i]![j]! === best[i + 1]![j + 1]! + score) out.push([i++, j++])
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++
    else j++
  }

  return out
}

const whole = (text: string): LawAmendment.Line => (text ? [{ text, underline: true }] : [])

const marked = (line: LawAmendment.Line) =>
  line
    .filter((segment) => segment.underline)
    .map((segment) => segment.text)
    .join(" ")

const figures = (line: LawAmendment.Line) => (marked(line).match(/\d[\d,.]*/g) ?? []).join(" ")

const where = (block: Block | undefined) => ({
  place: block?.place ?? "",
  ...(block?.page ? { page: block.page } : {}),
})

const joined = (items: readonly { readonly key: string }[]) => items.map((item) => item.key).join("")

/** Two documents compared by paragraphs and table rows. */
function byBlocks(before: readonly Block[], after: readonly Block[]): Result {
  const changes: {
    readonly at: number
    readonly change: Change
    readonly key?: string
    readonly renumbered?: boolean
  }[] = []
  let same = 0
  let spacing = 0

  for (const part of parts(
    before.map((block) => block.key),
    after.map((block) => block.key),
  )) {
    const removed = before.slice(...part.before)
    const added = after.slice(...part.after)

    if (part.same) {
      same += removed.length
      spacing += removed.filter((block, index) => block.written !== added[index]!.written).length
      continue
    }
    // The same words broken into paragraphs elsewhere.
    if (joined(removed) === joined(added)) {
      spacing++
      continue
    }
    const pairs = paired(removed, added)
    let i = 0
    let j = 0
    // A removed paragraph is listed where the ones around it are now.
    const single = (block: Block, kind: "added" | "removed", at: number) =>
      changes.push({
        at,
        key: block.key,
        change: {
          kind,
          ...where(block),
          before: kind === "removed" ? whole(block.text) : [],
          after: kind === "added" ? whole(block.text) : [],
          numbers: /\d/.test(block.text.replace(LABEL, "")),
        },
      })

    for (const [from, to] of [...pairs, [removed.length, added.length] as const]) {
      while (i < from) single(removed[i++]!, "removed", part.after[0] + j)
      while (j < to) single(added[j]!, "added", part.after[0] + j++)
      if (from === removed.length) continue
      const lines = LawAmendment.diff(removed[i]!.text, added[j]!.text)
      const item = itemOf(removed[i]!)

      changes.push({
        at: part.after[0] + j,
        renumbered: item !== undefined && item === itemOf(added[j]!),
        change: {
          kind: "changed",
          ...where(added[j]),
          before: lines.before,
          after: lines.after,
          numbers: figures(lines.before) !== figures(lines.after),
        },
      })
      i++
      j++
    }
  }
  // One paragraph taken out in one place and put in at another, word for word, was moved.
  const moved = new Set<number>()
  const alone = new Map<string, { readonly removed: number[]; readonly added: number[] }>()

  changes.forEach((item, index) => {
    if (!item.key || item.key.length < 8 || (item.change.kind !== "removed" && item.change.kind !== "added")) return
    const sides = alone.get(item.key) ?? { removed: [], added: [] }

    sides[item.change.kind].push(index)
    alone.set(item.key, sides)
  })
  for (const { removed, added } of alone.values()) {
    if (removed.length !== 1 || added.length !== 1) continue
    const [from, to] = [changes[removed[0]!]!, changes[added[0]!]!]

    moved.add(removed[0]!)
    changes[added[0]!] = { ...to, change: { ...to.change, kind: "moved", before: from.change.before, numbers: false } }
  }

  const renumbered = changes.filter((item) => item.renumbered).map((item) => item.change)
  const many = renumbered.length >= RENUMBERED

  return {
    changes: changes.flatMap((item, index) => (moved.has(index) || (many && item.renumbered) ? [] : [item.change])),
    renumbered: many ? renumbered : [],
    folios: 0,
    unit: "paragraph",
    before: before.length,
    after: after.length,
    same,
    spacing,
  }
}

// Unchanged words shown on either side of a change, and how few of them between two changes make them one.
const AROUND = 6
const NEAR = 2

/** Two documents compared by words, for a PDF whose lines and paragraphs cannot be told apart. */
function byWords(before: readonly Block[], after: readonly Block[], folios: number): Result {
  const words = (items: readonly Block[]) =>
    items.flatMap((block) =>
      block.text
        .split(" ")
        .filter((text) => text !== "|")
        .flatMap((text) => {
          const key = keyOf(text)
          return key ? [{ text, key, block }] : []
        }),
    )
  const left = words(before)
  const right = words(after)
  const runs = parts(
    left.map((word) => word.key),
    right.map((word) => word.key),
  )
  const same = runs.filter((run) => run.same).reduce((sum, run) => sum + run.before[1] - run.before[0], 0)
  const different = runs.filter((run) => !run.same)
  // A word cut in two at the end of a line on one side only.
  const real = different.filter((run) => joined(left.slice(...run.before)) !== joined(right.slice(...run.after)))
  const merged: Part[] = []

  for (const run of real) {
    const last = merged.at(-1)

    if (last && run.before[0] - last.before[1] <= NEAR && run.after[0] - last.after[1] <= NEAR)
      merged[merged.length - 1] = {
        same: false,
        before: [last.before[0], run.before[1]],
        after: [last.after[0], run.after[1]],
      }
    else merged.push(run)
  }
  const line = (items: typeof left, [from, to]: readonly [number, number]): LawAmendment.Line => {
    const text = (start: number, end: number) =>
      items
        .slice(Math.max(0, start), end)
        .map((word) => word.text)
        .join(" ")
    const [ahead, changed, behind] = [text(from - AROUND, from), text(from, to), text(to, to + AROUND)]

    return [
      { text: ahead && `${ahead} `, underline: false },
      { text: changed, underline: true },
      { text: behind && (changed ? ` ${behind}` : behind), underline: false },
    ].filter((segment) => segment.text)
  }

  return {
    changes: merged.map((run) => {
      const [removed, added] = [run.before[1] > run.before[0], run.after[1] > run.after[0]]
      const lines = { before: line(left, run.before), after: line(right, run.after) }

      return {
        kind: removed && added ? "changed" : removed ? "removed" : "added",
        ...where((added ? right[run.after[0]] : left[run.before[0]])?.block),
        ...lines,
        numbers: figures(lines.before) !== figures(lines.after),
      } satisfies Change
    }),
    unit: "word",
    before: left.length,
    after: right.length,
    same,
    spacing: different.length - real.length,
    renumbered: [],
    folios,
  }
}

/** Everything that changed from one document to the other, in the later one's order. */
export function compare(before: Source, after: Source): Result {
  if (!before.loose && !after.loose) return byBlocks(blocks(before), blocks(after))
  const [left, right] = [before, after].map((source) => {
    const { text, folios } = source.loose ? withoutFolios(source.text) : { text: source.text, folios: 0 }
    return { blocks: blocks({ ...source, text }), folios }
  }) as [{ blocks: Block[]; folios: number }, { blocks: Block[]; folios: number }]

  return byWords(left.blocks, right.blocks, left.folios + right.folios)
}
