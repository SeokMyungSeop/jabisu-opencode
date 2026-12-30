import type { DisplayList, DrawCmd, TextCmd } from "@betteroffice/xlsx/headless"

// The engine cuts a number or a date wider than its cell at the cell's edge: 2026-07-01 shows as 026-07-01, and
// 1,234,567명 as 4,567명, which reads as another number. Here it is written smaller, and where that would be too small
// to read, as Excel writes one that does not fit. A text that loses its front is written smaller as well where that can
// be read, and is otherwise cut, as in Excel.

/** The column that starts under the frozen ones: where those end, and how much of it they cover. */
export type Tucked = { readonly edge: number; readonly under: number }

export type Fitting = {
  /** A text's width in a font. */
  readonly measure: (text: string, font: string) => number
  /** Those of some texts whose cells hold a number, a date or a time. */
  readonly numbers: (texts: readonly TextCmd[]) => ReadonlySet<TextCmd>
  readonly tucked: Tucked | undefined
}

/** A text wider than the room it has. */
type Cut = {
  readonly text: TextCmd
  readonly room: number
  /** The text written so small that it fits, where it can still be read. */
  readonly smaller: TextCmd | undefined
  /** Whether what shows of it would be taken for another number, even if it is no number to the workbook. */
  readonly misread: boolean
}

/** A text of nothing but figures, such as a phone number, which loses its end and is written smaller all the same. */
const figures = /^[\s(+△▲-]*\p{Sc}?[\s-]*\d[\d\s.,:/()%+\p{Sc}년월일시분초원-]*$/u

/** CSS pixels a point, as the painter draws. */
const pixels = 4 / 3

/** The smallest size a number is still read at, in CSS pixels. */
const smallest = 8

/** What stays free beside a number made smaller, in CSS pixels: as much as the engine leaves on its other side. */
const margin = 2

/** A frame's cells with every number whole. */
export function fitFigures(list: DisplayList, input: Fitting): DisplayList {
  const cut = list.commands.flatMap((command) => cutText(command, input))
  const unsettled = cut.filter((item) => !item.misread || !item.smaller)
  const numbers = unsettled.length > 0 ? input.numbers(unsettled.map((item) => item.text)) : new Set()

  const fitted = new Map<DrawCmd, TextCmd>(
    cut.flatMap((item) => {
      if (numbers.has(item.text)) return [[item.text, item.smaller ?? filled(item, input)]]

      return item.misread && item.smaller ? [[item.text, item.smaller]] : []
    }),
  )

  return { ...list, commands: list.commands.map((command) => fitted.get(command) ?? command) }
}

/** A cell's text with a digit in it, when it is cut. One in a hidden column has no width to be cut to. */
function cutText(command: DrawCmd, input: Fitting): Cut[] {
  if (command.op !== "text" || command.chart || !command.clip?.w || !/\d/.test(command.text)) return []

  const { clip, x, align = "left" } = command
  const tucked = input.tucked
  // A cell part under the frozen columns is cut there, and no narrower for it.
  const start = tucked && Math.abs(clip.x - tucked.edge) < 0.5 ? clip.x - tucked.under : clip.x
  const before = x - start
  const after = clip.x + clip.w - x
  const room = { left: after, center: Math.min(before, after) * 2, right: before }[align]
  const width = input.measure(command.text, font(command))

  if (width <= room) return []

  const fontSize = (command.fontSize * (room - (align === "center" ? margin * 2 : margin))) / width
  const front = align !== "left" && before < (align === "center" ? width / 2 : width)

  return [
    {
      text: command,
      room,
      smaller: fontSize * pixels >= smallest ? { ...command, fontSize } : undefined,
      misread: front || figures.test(command.text),
    },
  ]
}

/** What Excel shows of a number its cell is too narrow for. */
function filled({ text, room }: Cut, input: Fitting): TextCmd {
  return { ...text, text: "#".repeat(Math.max(1, Math.floor(room / input.measure("#", font(text))))) }
}

/** The font the painter draws a cell's text in. */
function font(text: TextCmd) {
  const family = text.fontFamily ? `"${text.fontFamily.replaceAll('"', '\\"')}", sans-serif` : "sans-serif"

  return `${text.italic ? "italic " : ""}${text.bold ? "bold " : ""}${text.fontSize * pixels}px ${family}`
}
