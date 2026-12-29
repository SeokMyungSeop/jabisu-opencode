export * as DocumentCompare from "./documents.js"

import { diffArrays } from "diff"
import { LawAmendment } from "../law/amendment.js"
import { alike, keyOf, read, wordsOf, type Block, type Source } from "./blocks.js"

// What changed between the text of two versions of a document. Every paragraph and table row of both ends up in exactly
// one place: the same in both, changed, added, removed or moved; or it is counted, when all that differs is spacing
// that says nothing, its number in a list, or a page number. What may matter is listed even when the letters are the
// same: 1 15 against 11 5, or a ○ that moved to the next column.

export interface Change {
  readonly kind: "changed" | "added" | "removed" | "moved"
  readonly place: string
  readonly page?: number
  /** Where it was, when that is somewhere else. */
  readonly from?: { readonly place: string; readonly page?: number }
  /** The first row of the table a row is in, which mostly names the columns. */
  readonly head?: string
  /** The text on each side, its changed words underlined; empty on the side that has none. */
  readonly before: LawAmendment.Line
  readonly after: LawAmendment.Line
  /** A number, date or amount is among the changed words. */
  readonly numbers: boolean
  /** The letters are the same: they stand in other cells, or their gaps differ in a way that may be a column. */
  readonly gap: boolean
}

export interface Result {
  readonly changes: readonly Change[]
  /** What was compared one by one: paragraphs and table rows, or the words of a PDF. */
  readonly unit: "paragraph" | "word"
  readonly before: number
  readonly after: number
  readonly same: number
  /** Places where only spacing that says nothing, line breaks or the shape of a quote or middle dot differ. */
  readonly spacing: number
  /** Items that are the same but for their number, moved up or down by one put in or taken out before them. */
  readonly renumbered: readonly Change[]
  /** Numbers that count up at the top or bottom of a PDF's pages, taken for page numbers and left out. */
  readonly folios: number
  /** Table rows with nothing in them. */
  readonly blank: { readonly before: number; readonly after: number }
  /** Changes shown whole because no time was left to find the words in them. */
  readonly unmarked: number
}

// The engine answers every chat from one thread, so a comparison may not hold it for long. By these times, in
// milliseconds from the start, it stops looking for the shortest set of changes, for which paragraph became which, and
// for the words that changed; what is left then is listed whole.
const TIME = { match: 1_000, pair: 1_400, words: 1_800 } as const

const now = () => performance.now()

/** A run that is the same on both sides, or what one side has where the other has something else. */
interface Part {
  readonly same: boolean
  readonly before: readonly [from: number, to: number]
  readonly after: readonly [from: number, to: number]
}

/** Both sides from start to end as runs, by the fewest changes unless that takes longer than the time given. */
function parts(before: readonly string[], after: readonly string[], time: number): Part[] {
  // Numbers compare faster than texts.
  const known = new Map<string, number>()
  const numberOf = (key: string) => {
    const number = known.get(key) ?? known.size
    known.set(key, number)
    return number
  }
  const [left, right] = [before.map(numberOf), after.map(numberOf)]
  const found = time > 0 ? diffArrays(left, right, { timeout: time, maxEditLength: 20_000 }) : undefined
  const out: Part[] = []
  let i = 0
  let j = 0
  const push = (same: boolean, removed: number, added: number) => {
    const last = out.at(-1)

    if (last && last.same === same)
      out[out.length - 1] = { same, before: [last.before[0], i + removed], after: [last.after[0], j + added] }
    else out.push({ same, before: [i, i + removed], after: [j, j + added] })
    i += removed
    j += added
  }

  if (found) {
    for (const part of found)
      push(!part.added && !part.removed, part.added ? 0 : part.value.length, part.removed ? 0 : part.value.length)

    return out
  }
  // Too different for that: each piece pairs with the next equal one, which still leaves none out.
  const places = new Map<number, { readonly at: number[]; next: number }>()

  right.forEach((key, index) => {
    const place = places.get(key)

    if (place) place.at.push(index)
    else places.set(key, { at: [index], next: 0 })
  })
  left.forEach((key, index) => {
    const place = places.get(key)

    if (!place) return
    while (place.next < place.at.length && place.at[place.next]! < j) place.next++
    const next = place.at[place.next]

    // One far ahead is more likely a common line than this one.
    if (next === undefined || next - j > 200) return
    if (index > i || next > j) push(false, index - i, next - j)
    push(true, 1, 1)
  })
  if (i < left.length || j < right.length) push(false, left.length - i, right.length - j)

  return out
}

// A long paragraph is weighed by a sample of its letter pairs, the same ones in every paragraph.
const SAMPLED = { over: 400, one: 8 } as const

interface Pairs {
  readonly count: ReadonlyMap<string, number>
  readonly size: number
}

function pairsOf(key: string, sampled: boolean): Pairs {
  const count = new Map<string, number>()
  let size = 0

  for (let index = 0; index < key.length - 1; index++) {
    if (sampled && (key.charCodeAt(index) * 31 + key.charCodeAt(index + 1)) % SAMPLED.one) continue
    const pair = key.slice(index, index + 2)
    count.set(pair, (count.get(pair) ?? 0) + 1)
    size++
  }

  return { count, size }
}

// Two paragraphs this much alike are one paragraph that was changed; less, one was removed and another added. One that
// keeps its number, such as 2. or 제7조, or its first word or cell, such as 담당, is more likely the same one rewritten.
const ALIKE = 0.4
const KEPT = 0.2

const labelOf = (block: Block) => {
  const label = block.cells
    ? block.pieces.find((cell) => /\p{L}/u.test(cell))
    : /^\S{2,}(?=\s)/.exec(block.pieces[0]!.trim())?.[0]
  return label && /\p{L}/u.test(label) ? keyOf(label) : undefined
}

/** How much of two texts is alike, from 0 to 1, by the letter pairs they share. */
function likeness(one: Pairs, other: Pairs) {
  // Texts of very different lengths cannot be alike enough, whatever they say.
  if (2 * Math.min(one.size, other.size) < (ALIKE - KEPT) * (one.size + other.size)) return 0
  let shared = 0

  for (const [pair, count] of one.count) shared += Math.min(count, other.count.get(pair) ?? 0)

  return shared && (2 * shared) / (one.size + other.size)
}

// How many pairs of paragraphs are weighed for one stretch of changes.
const MAX_PAIRS = 160_000

/**
 * Which paragraph became which, in order, so that the pairs are as alike as they can be. A long stretch, such as a
 * table with a column changed in every row, is paired piece by piece, each with the piece at the same height.
 */
function paired(before: readonly Block[], after: readonly Block[], until: number): (readonly [number, number])[] {
  if (!before.length || !after.length || now() > until) return []
  if (before.length * after.length > MAX_PAIRS) {
    const pieces = Math.ceil((before.length * after.length) / MAX_PAIRS)

    return Array.from({ length: pieces }, (_, piece) => {
      const cut = (length: number) =>
        [piece, piece + 1].map((at) => Math.floor((at * length) / pieces)) as [number, number]
      const [left, right] = [cut(before.length), cut(after.length)]

      return paired(before.slice(...left), after.slice(...right), until).map(
        ([one, other]) => [one + left[0], other + right[0]] as const,
      )
    }).flat()
  }
  const sampled = [...before, ...after].some((block) => block.key.length > SAMPLED.over)
  const weigh = (block: Block) => ({
    item: block.item,
    label: labelOf(block),
    long: block.key.length > SAMPLED.over,
    pairs: pairsOf(block.key, false),
    sample: sampled ? pairsOf(block.key, true) : undefined,
  })
  const [left, right] = [before.map(weigh), after.map(weigh)]
  const scores: Float64Array[] = []

  for (const one of left) {
    if (now() > until) return []
    scores.push(
      Float64Array.from(right, (other) => {
        const score = one.long || other.long ? likeness(one.sample!, other.sample!) : likeness(one.pairs, other.pairs)
        const kept =
          (one.item && one.item.kind === other.item?.kind && one.item.number === other.item.number) ||
          (one.label !== undefined && one.label === other.label)

        return score + (kept ? KEPT : 0)
      }),
    )
  }
  const best = Array.from({ length: before.length + 1 }, () => new Float64Array(after.length + 1))

  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--) {
      const score = scores[i]![j]!
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, score >= ALIKE ? best[i + 1]![j + 1]! + score : 0)
    }
  const out: (readonly [number, number])[] = []
  let i = 0
  let j = 0

  while (i < before.length && j < after.length) {
    const score = scores[i]![j]!

    if (score >= ALIKE && best[i]![j]! === best[i + 1]![j + 1]! + score) out.push([i++, j++])
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++
    else j++
  }

  return out
}

type Text = LawAmendment.Line

const under = (text: string): Text => (text ? [{ text, underline: true }] : [])

const plain = (text: string): Text => (text ? [{ text, underline: false }] : [])

const EMPTY = "(빈칸)"

/** A row's cells on both sides with the ones that changed underlined, an empty one said to be so. */
function markedCells(before: readonly string[], after: readonly string[]): readonly [Text, Text] {
  const [left, right]: [Text[], Text[]] = [[], []]
  const both = (one: string, other: string) => {
    const lines = alike(one, other)
      ? { before: plain(one || " "), after: plain(other || " ") }
      : one && other
        ? LawAmendment.diff(one, other, false)
        : { before: under(one || EMPTY), after: under(other || EMPTY) }

    left.push(lines.before)
    right.push(lines.after)
  }

  if (before.length === after.length) before.forEach((cell, index) => both(cell, after[index]!))
  else
    for (const part of parts(before.map(keyOf), after.map(keyOf), 50)) {
      const [removed, added] = [before.slice(...part.before), after.slice(...part.after)]

      if (part.same) removed.forEach((cell, index) => both(cell, added[index]!))
      else {
        left.push(...removed.map((cell) => under(cell || EMPTY)))
        right.push(...added.map((cell) => under(cell || EMPTY)))
      }
    }
  const line = (cells: readonly Text[]) => cells.flatMap((cell, index) => (index ? [...plain(" | "), ...cell] : cell))

  return [line(left), line(right)]
}

const underlined = (line: Text) => line.filter((segment) => segment.underline).map((segment) => segment.text)

/** A text with the gaps that may be columns made visible. */
const wide = (text: string) => text.replace(/\s{3,}/g, (gap) => ` ${"·".repeat(Math.min(12, gap.length))} `)

/** Two versions of one paragraph or row with what changed underlined. */
function marked(before: Block, after: Block): readonly [Text, Text] {
  if (before.cells && after.cells) return markedCells(before.cells, after.cells)
  const lines = LawAmendment.diff(before.text, after.text, false)

  if (underlined(lines.before).length || underlined(lines.after).length) return [lines.before, lines.after]
  // Only how wide the gaps are.
  return [under(wide(before.written)), under(wide(after.written))]
}

// Amounts are also written in words, as in 오백만원.
const FIGURES =
  /[-−+±△▲▽▼]?\s?\d[\d,.]*|[①-⑳]|(?:[일이삼사오육륙칠팔구]?[십백천만억조])+[일이삼사오육륙칠팔구]?(?=\s*(?:원|명|개|건|월|년|회|부|점|대|퍼센트|%))/g

const figures = (line: Text) => (underlined(line).join(" ").match(FIGURES) ?? []).join(" ").replace(/\s+/g, " ")

const at = (block: Block) => ({
  place: block.place,
  ...(block.page ? { page: block.page } : {}),
  ...(block.head ? { head: block.head } : {}),
})

/** Where something is now, and where it was when that is another place. */
const places = (before: Block, after: Block) => ({
  ...at(after),
  ...(before.place === after.place && before.page === after.page ? {} : { from: at(before) }),
})

const letters = (block: Block) => block.key.replaceAll("|", "")

// Fewer items than this with a new number are listed like any change; more would bury the change that moved them.
const RENUMBERED = 3
// What moves has at least this many letters; a word or two such as 해당 없음 may well be another one.
const MOVED = 8

/** What is found, before moved and renumbered items are told apart. */
interface Found {
  readonly change: Change
  /** The block, with its place among its side's, when only one side has it. */
  readonly alone?: { readonly block: Block; readonly index: number }
  /** The same item with another number, on each side. */
  readonly renumbered?: readonly [Block, Block]
}

type Compared = Omit<Result, "folios" | "blank" | "unit">

/** Two documents compared by paragraphs and table rows. */
function byBlocks(before: readonly Block[], after: readonly Block[], started: number): Compared {
  const found: Found[] = []
  const left = (limit: number) => started + limit - now()
  let same = 0
  let spacing = 0
  let unmarked = 0

  const words = (one: Block, other: Block): Change => {
    const late = left(TIME.words) < 0
    const [from, to] = late ? [under(one.text), under(other.text)] : marked(one, other)

    if (late) unmarked++
    return {
      kind: "changed",
      ...places(one, other),
      before: from,
      after: to,
      numbers: figures(from) !== figures(to),
      gap: letters(one) === letters(other),
    }
  }
  const change = (one: Block, other: Block) => found.push({ change: words(one, other) })
  // Which words changed is found only if it is listed, since a row put into a long table renumbers thousands.
  const renumber = (one: Block, other: Block) =>
    found.push({
      renumbered: [one, other],
      change: {
        kind: "changed",
        ...places(one, other),
        before: plain(one.text),
        after: plain(other.text),
        numbers: true,
        gap: false,
      },
    })
  const single = (kind: "added" | "removed", block: Block, index: number) =>
    found.push({
      alone: { block, index },
      change: {
        kind,
        ...at(block),
        before: kind === "removed" ? under(block.text) : [],
        after: kind === "added" ? under(block.text) : [],
        numbers: figures(under(block.pieces.join(" "))) !== "",
        gap: false,
      },
    })
  /** Two blocks with the same words, but for the number they may start with. */
  const pair = (one: Block, other: Block) => {
    const near =
      one.pieces.length === other.pieces.length && one.pieces.every((text, i) => alike(text, other.pieces[i]!))

    if (one.key !== other.key && near && one.item?.follows && other.item?.follows) return renumber(one, other)
    if (one.key !== other.key || !near) return change(one, other)
    same++
    if (one.written !== other.written) spacing++
  }
  // An item is also looked for by what it says, so that one put in before it does not make it another.
  const restOf = (block: Block) => (block.item ? `${block.item.kind} ${block.item.rest}` : block.key)

  for (const run of parts(
    before.map((block) => block.key),
    after.map((block) => block.key),
    left(TIME.match),
  )) {
    const [gone, come] = [before.slice(...run.before), after.slice(...run.after)]

    if (run.same) {
      gone.forEach((block, index) => pair(block, come[index]!))
      continue
    }
    for (const part of parts(gone.map(restOf), come.map(restOf), left(TIME.match))) {
      const [removed, added] = [gone.slice(...part.before), come.slice(...part.after)]
      const [i, j] = [run.before[0] + part.before[0], run.after[0] + part.after[0]]

      if (part.same) {
        removed.forEach((block, index) => pair(block, added[index]!))
        continue
      }
      // The same words broken into paragraphs elsewhere.
      if ([...removed, ...added].every((block) => !block.cells)) {
        const said = (blocks: readonly Block[]) => blocks.map((block) => block.written).join(" ")

        if (removed.length && added.length && alike(said(removed), said(added))) {
          spacing++
          continue
        }
      }
      let from = 0
      let to = 0

      for (const [one, other] of [
        ...paired(removed, added, started + TIME.pair),
        [removed.length, added.length],
      ] as const) {
        for (; from < one; from++) single("removed", removed[from]!, i + from)
        for (; to < other; to++) single("added", added[to]!, j + to)
        if (one < removed.length) change(removed[from++]!, added[to++]!)
      }
    }
  }
  // What was taken out in one place and put in at another, word for word, was moved.
  const only = (kind: "added" | "removed") => {
    const by = new Map<string, number | undefined>()

    found.forEach((item, index) => {
      if (item.change.kind !== kind) return
      const key = restOf(item.alone!.block)
      by.set(key, by.has(key) ? undefined : index)
    })
    return by
  }
  const added = only("added")
  const moved = new Map<number, number>()
  let run: { readonly from: number; readonly to: number; readonly length: number }[] = []
  const close = () => {
    if (run.reduce((sum, item) => sum + item.length, 0) >= MOVED) for (const item of run) moved.set(item.to, item.from)
    run = []
  }

  for (const [key, from] of only("removed")) {
    const to = added.get(key)

    if (from === undefined || to === undefined) continue
    const last = run.at(-1)
    const next = (one: number, other: number) => found[one]!.alone!.index + 1 === found[other]!.alone!.index

    if (last && !(next(last.from, from) && next(last.to, to))) close()
    run.push({ from, to, length: key.length })
  }
  close()
  const gone = new Set(moved.values())
  const renumbered = found.filter((item) => item.renumbered).map((item) => item.change)
  const many = renumbered.length >= RENUMBERED

  return {
    changes: found.flatMap((item, index) => {
      if (gone.has(index)) return []
      if (item.renumbered) return many ? [] : [words(...item.renumbered)]
      const from = moved.get(index)
      if (from === undefined) return [item.change]
      const [one, other] = [found[from]!, item]

      return [
        {
          ...other.change,
          ...places(one.alone!.block, other.alone!.block),
          kind: "moved",
          before: one.change.before,
          numbers: false,
        } satisfies Change,
      ]
    }),
    renumbered: many ? renumbered : [],
    before: before.length,
    after: after.length,
    same,
    spacing,
    unmarked,
  }
}

// Unchanged words shown on either side of a change.
const AROUND = 6

/** How many words each side starts with that say the same, though a line may cut them in other places. */
function sameAhead(one: readonly string[], other: readonly string[]): readonly [number, number] {
  let found: readonly [number, number] = [0, 0]
  let [i, j] = [0, 0]
  let [left, right] = ["", ""]

  for (;;) {
    if (left.length <= right.length) {
      if (i === one.length) break
      left += keyOf(one[i++]!)
    } else {
      if (j === other.length) break
      right += keyOf(other[j++]!)
    }
    if (left === right) {
      // Numbers cut in other places are other numbers.
      if (!alike(one.slice(0, i).join(" "), other.slice(0, j).join(" "))) break
      found = [i, j]
    } else if (!left.startsWith(right) && !right.startsWith(left)) break
  }

  return found
}

const backwards = (words: readonly string[]) => words.toReversed().map((word) => [...word].reverse().join(""))

/** Two documents compared by words, for a PDF whose lines and paragraphs cannot be told apart. */
function byWords(before: readonly Block[], after: readonly Block[], started: number): Compared {
  const words = (blocks: readonly Block[]) =>
    blocks.flatMap((block) =>
      wordsOf(block)
        .split(/\s+/)
        .filter(Boolean)
        .map((text) => ({ text, key: keyOf(text), block })),
    )
  const [left, right] = [words(before), words(after)]
  const runs = parts(
    left.map((word) => word.key),
    right.map((word) => word.key),
    started + TIME.pair - now(),
  )
  const said = (side: typeof left, from: number, to: number) =>
    side
      .slice(Math.max(0, from), to)
      .map((word) => word.text)
      .join(" ")
  // Without the words at either end of a run that a line only cuts in other places.
  const cut = runs
    .filter((run) => !run.same)
    .map((run) => {
      const [one, other] = [left.slice(...run.before), right.slice(...run.after)].map((side) =>
        side.map((word) => word.text),
      )
      const start = sameAhead(one!, other!)
      const end = sameAhead(...([one!.slice(start[0]), other!.slice(start[1])].map(backwards) as [string[], string[]]))

      return {
        spacing: start[0] + end[0] > 0,
        same: false,
        before: [run.before[0] + start[0], run.before[1] - end[0]],
        after: [run.after[0] + start[1], run.after[1] - end[1]],
      } satisfies Part & { readonly spacing: boolean }
    })
  const real = cut.filter((run) => run.before[0] < run.before[1] || run.after[0] < run.after[1])
  // Numbers in a row, as in a line of a table, are a change each.
  const each = real.flatMap((run) => {
    const [from, to] = [left.slice(...run.before), right.slice(...run.after)]
    if (from.length < 2 || from.length !== to.length) return [run]
    if (![...from, ...to].every((word) => /^[-−+△▲]?\d[\d,.]*\D{0,3}$/.test(word.text))) return [run]
    if (from.map((word) => word.key).join("") === to.map((word) => word.key).join("")) return [run]

    return from.flatMap((word, index): Part[] => {
      const [i, j] = [run.before[0] + index, run.after[0] + index]
      return word.key === to[index]!.key ? [] : [{ same: false, before: [i, i + 1], after: [j, j + 1] }]
    })
  })
  const line = (side: typeof left, [from, to]: readonly [number, number]): Text => {
    const [ahead, changed, behind] = [
      said(side, from - AROUND, from),
      said(side, from, to),
      said(side, to, to + AROUND),
    ]

    return [
      ...plain(ahead && `${ahead} `),
      // Where the other side has more words, the place for them.
      { text: changed || "∨", underline: true },
      ...plain(behind && ` ${behind}`),
    ]
  }

  return {
    changes: each.map((run): Change => {
      const [removed, added] = [run.before[1] > run.before[0], run.after[1] > run.after[0]]
      const [one, other] = [left[run.before[0]]?.block, right[run.after[0]]?.block]
      const [from, to] = [line(left, run.before), line(right, run.after)]
      const [cut, put] = [said(left, ...run.before), said(right, ...run.after)]

      return {
        kind: removed && added ? "changed" : removed ? "removed" : "added",
        ...(one && other ? places(one, other) : at((other ?? one)!)),
        before: from,
        after: to,
        numbers: figures(under(cut)) !== figures(under(put)),
        gap: keyOf(cut) === keyOf(put),
      }
    }),
    before: left.length,
    after: right.length,
    same: runs.reduce((sum, run) => sum + (run.same ? run.before[1] - run.before[0] : 0), 0),
    spacing: cut.filter((run) => run.spacing).length,
    renumbered: [],
    unmarked: 0,
  }
}

/** Everything that changed in the text from one document to the other, in the later one's order. */
export function compare(before: Source, after: Source): Result {
  const started = now()
  const [left, right] = [read(before), read(after)]
  const loose = before.loose || after.loose

  return {
    ...(loose ? byWords : byBlocks)(left.blocks, right.blocks, started),
    unit: loose ? "word" : "paragraph",
    folios: left.folios + right.folios,
    blank: { before: left.blank, after: right.blank },
  }
}
