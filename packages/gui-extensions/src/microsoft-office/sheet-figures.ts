import type { DisplayList, TextCmd } from "@betteroffice/xlsx/headless"

// The engine cuts a number or a date wider than its cell at the cell's edge: 2026-07-01 shows as 026-07-01, and 1,234,567
// as 234,567, which reads as another amount. Here it is written smaller, and where that would be too small to read, as
// Excel writes one that does not fit.

/** The column that starts under the frozen ones: where those end, and how much of it they cover. */
export type Tucked = { readonly edge: number; readonly under: number }

/** What a number, an amount, a date or a time is written with. */
const figures = /^[\s(+△▲-]*\p{Sc}?[\s-]*\d[\d\s.,:/()%+\p{Sc}년월일시분초원-]*$/u

/** CSS pixels a point, as the painter draws. */
const pixels = 4 / 3

/** The smallest size a number is still read at, in CSS pixels. */
const smallest = 8

/** What stays free beside a number made smaller, in CSS pixels: as much as the engine leaves on its other side. */
const margin = 2

/** A frame's cells with every number whole. `measure` gives a text's width in a font. */
export function fitFigures(
  list: DisplayList,
  measure: (text: string, font: string) => number,
  tucked?: Tucked,
): DisplayList {
  return {
    ...list,
    commands: list.commands.map((command) =>
      command.op === "text" && !command.chart && figures.test(command.text) ? fit(command, measure, tucked) : command,
    ),
  }
}

function fit(command: TextCmd, measure: (text: string, font: string) => number, tucked: Tucked | undefined): TextCmd {
  const clip = command.clip

  if (!clip) return command

  // A cell part under the frozen columns is cut there, and no narrower for it.
  const start = tucked && Math.abs(clip.x - tucked.edge) < 0.5 ? clip.x - tucked.under : clip.x
  const before = command.x - start
  const after = clip.x + clip.w - command.x
  const room = { left: after, center: Math.min(before, after) * 2, right: before }[command.align ?? "left"]
  const width = measure(command.text, font(command))

  if (width <= room) return command

  const fontSize = (command.fontSize * (room - (command.align === "center" ? margin * 2 : margin))) / width

  if (fontSize * pixels >= smallest) return { ...command, fontSize }

  return { ...command, text: "#".repeat(Math.max(1, Math.floor(room / measure("#", font(command))))) }
}

/** The font the painter draws a cell's text in. */
function font(text: TextCmd) {
  const family = text.fontFamily ? `"${text.fontFamily.replaceAll('"', '\\"')}", sans-serif` : "sans-serif"

  return `${text.italic ? "italic " : ""}${text.bold ? "bold " : ""}${text.fontSize * pixels}px ${family}`
}
