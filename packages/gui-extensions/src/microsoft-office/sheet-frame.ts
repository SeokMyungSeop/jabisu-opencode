import { paintDisplayList, type DisplayList, type GridMeta, type TextCmd } from "@betteroffice/xlsx"
import { attempt } from "./sheet-cells"
import { fitFigures, type Tucked } from "./sheet-figures"
import { address, rewrittenTexts, type Book } from "./sheet-formats"
import { frozenSize, trackIndex } from "./sheet-paint"
import type { SheetViewport } from "./sheet-protocol"

// The workbook worker's frames: the display lists of one viewport, split into tiles where the engine refuses it whole,
// and their painting.

/** The most tiles a side of a frame splits into before the frame gives up. */
const maxSplit = 8

/**
 * How far a tile reaches past each of its seams, in CSS pixels. The engine draws pane dividers and cut tracks at a
 * frame's edges, which the next tile has to cover, and the seam falls inside a device pixel.
 */
const seamOverlap = 8

/** Part of a frame: its display list, where its origin sits in the frame, and where it starts to show. */
type Tile = {
  readonly list: DisplayList
  readonly x: number
  readonly y: number
  readonly clipX: number
  readonly clipY: number
  readonly tucked: Tucked | undefined
}

/** The sheet a frame shows. */
type Source = Book & { readonly sheet: number }

/**
 * A frame of cells: the sheet it shows, the tiles that draw it, one display list for its grid and links, without draw
 * commands, and the viewport it shows.
 */
export type Frame = {
  readonly source: Source
  readonly list: DisplayList
  readonly tiles: readonly Tile[]
  readonly viewport: SheetViewport
}

/**
 * The cells of one viewport, as the engine draws them; `undefined` when even its smallest tiles fail. A `wider`
 * viewport around it is drawn instead when the engine takes it whole.
 */
export function drawFrame(
  source: Source,
  viewport: SheetViewport,
  frozen: { readonly rows: number; readonly cols: number },
  wider?: SheetViewport,
): Frame | undefined {
  const workbook = source.workbook

  const whole = (shown: SheetViewport) => {
    const list = drawList(source, shown, frozen)

    return (
      list && {
        source,
        list,
        tiles: [{ list, x: 0, y: 0, clipX: 0, clipY: 0, tucked: tucked(source, shown, list, frozen.cols) }],
        viewport: shown,
      }
    )
  }

  const drawn = (wider && whole(wider)) ?? whole(viewport)

  if (drawn) return drawn

  // The engine refuses a viewport with too many cells, as a wide pane of narrow columns has. One row and one column of
  // the frame give its tracks, and so where its frozen panes end.
  const columns = attempt(() => workbook.displayList({ ...viewport, height: 1 }).grid)
  const rows = attempt(() => workbook.displayList({ ...viewport, width: 1 }).grid)

  if (!columns || !rows) return undefined

  const grid = {
    startRow: rows.startRow,
    rowIndices: rows.rowIndices,
    rowOffsets: rows.rowOffsets,
    startCol: columns.startCol,
    colIndices: columns.colIndices,
    colOffsets: columns.colOffsets,
  }

  return tiled(source, viewport, { ...frozenSize(grid, frozen), ...frozen }, grid, 2)
}

/** What the engine draws of a viewport, with the numbers whose formats it misreads written as Excel writes them. */
function drawList(
  source: Source,
  shown: SheetViewport,
  frozen: { readonly rows: number; readonly cols: number },
): DisplayList | undefined {
  const list = attempt(() => source.workbook.displayList(shown))
  const grid = list?.grid

  if (!grid || !source.misread) return list

  const rows = trackRuns(grid.startRow, grid.rowIndices, grid.rowOffsets, frozen.rows)
  const columns = trackRuns(grid.startCol, grid.colIndices, grid.colOffsets, frozen.cols)

  const texts = new Map(
    rows.flatMap((row) =>
      columns.flatMap((column) => [
        ...rewrittenTexts(source, source.sheet, {
          top: row.first,
          bottom: row.last,
          left: column.first,
          right: column.last,
        }),
      ]),
    ),
  )

  return {
    ...list,
    commands: list.commands.map((command) => {
      if (command.op !== "text" || command.chart || !command.clip) return command

      const cell = cellOf(grid, command)
      const text = texts.get(address(cell.row, cell.col))

      return text === undefined ? command : { ...command, text }
    }),
  }
}

/** The first and the last track of a frame's frozen panes, and of what is past them. */
function trackRuns(start: number, indices: readonly number[] | undefined, offsets: readonly number[], frozen: number) {
  const tracks = offsets.slice(0, -1).map((_, position) => trackIndex(start, indices, position))

  return [tracks.filter((track) => track < frozen), tracks.filter((track) => track >= frozen)].flatMap((run) =>
    run.length > 0 ? [{ first: run[0], last: run[run.length - 1] }] : [],
  )
}

/** The column that starts under the frozen ones in a frame scrolled sideways. */
function tucked(source: Source, shown: { readonly x: number }, list: DisplayList, frozen: number): Tucked | undefined {
  const grid = list.grid

  if (!grid || frozen === 0 || shown.x <= 0) return undefined

  const track = (position: number) => trackIndex(grid.startCol, grid.colIndices, position)
  const first = grid.colOffsets.slice(0, -1).findIndex((_, position) => track(position) >= frozen)
  const start = first < 0 ? undefined : attempt(() => source.workbook.cellPosition(source.sheet, 0, track(first)))

  if (!start) return undefined

  // The engine counts a column's place from the end of the frozen ones.
  return { edge: grid.colOffsets[first], under: shown.x - start.x }
}

/** Those of a display list's texts whose cells hold a number, a date or a time, however it is written. */
function numbers(source: Source, grid: GridMeta | undefined, texts: readonly TextCmd[]): ReadonlySet<TextCmd> {
  if (!grid) return new Set()

  const sheetId = source.workbook.sheetInfo().sheetIds[source.sheet]

  const ranges = texts.map((text) => {
    const cell = cellOf(grid, text)

    return { sheetId, range: { kind: "rowCol" as const, start: cell, end: cell } }
  })

  const result = attempt(() => source.workbook.readCells({ ranges }))
  const cells = result?.ok ? result.ranges.map((range) => range.cells[0]?.[0]) : []

  return new Set(texts.filter((_, index) => cells[index]?.value.kind === "number"))
}

/**
 * The cell a text stands in when it is a number, which the engine clips to its cell. Another text may reach into the
 * empty cells beside.
 */
function cellOf(grid: GridMeta, text: TextCmd) {
  return {
    row: trackIndex(grid.startRow, grid.rowIndices, trackAt(grid.rowOffsets, text.clip?.y ?? 0)),
    col: trackIndex(grid.startCol, grid.colIndices, trackAt(grid.colOffsets, text.clip?.x ?? 0)),
  }
}

/** Which of a frame's tracks starts at a place. Hidden ones may start there as well, before the one that shows. */
function trackAt(offsets: readonly number[], place: number) {
  return offsets.slice(0, -1).findLastIndex((offset) => offset < place + 0.5)
}

/**
 * Draws a frame's tiles with the cells' top-left corner at `origin`, in device pixels, each tile from its seam on, so a
 * tile covers the panes it repeats.
 */
export function paintFrame(
  context: OffscreenCanvasRenderingContext2D,
  frame: Frame,
  input: { readonly ratio: number; readonly origin: { readonly x: number; readonly y: number } },
) {
  const ratio = input.ratio
  const origin = input.origin
  // SAFETY: the painter draws through the members a worker's 2D context shares with the window's. Only the window's
  // context type is declared, and it has focus and attribute members the worker's lacks, hence the double cast.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  const painter = context as unknown as CanvasRenderingContext2D

  const measure = (text: string, font: string) => {
    context.font = font

    return context.measureText(text).width
  }

  frame.tiles.forEach((tile) => {
    const at = { x: origin.x + tile.x * ratio, y: origin.y + tile.y * ratio }

    const list = fitFigures(tile.list, {
      measure,
      numbers: (texts) => numbers(frame.source, tile.list.grid, texts),
      tucked: tile.tucked,
    })

    if (tile.clipX === 0 && tile.clipY === 0) return paintDisplayList(painter, list, ratio, at)

    context.save()
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.beginPath()
    context.rect(
      Math.round(origin.x + tile.clipX * ratio),
      Math.round(origin.y + tile.clipY * ratio),
      context.canvas.width,
      context.canvas.height,
    )
    context.clip()
    paintDisplayList(painter, list, ratio, at)
    context.restore()
  })
}

/**
 * A frame split into `split` tiles a side, each under the engine's cap. A tile past the first along an axis asks for
 * the frozen panes too, as every viewport has them, so the cells past them start just before its seam.
 */
function tiled(
  source: Source,
  viewport: SheetViewport,
  panes: { readonly width: number; readonly height: number; readonly rows: number; readonly cols: number },
  grid: GridMeta,
  split: number,
): Frame | undefined {
  const columns = segments(viewport.width, panes.width, split)
  const rows = segments(viewport.height, panes.height, split)
  const tiles: Tile[] = []

  const complete = rows.every((row) =>
    columns.every((column) => {
      const x = column.start === 0 ? 0 : column.start - seamOverlap - panes.width
      const y = row.start === 0 ? 0 : row.start - seamOverlap - panes.height
      // A tile but the last along an axis reaches past its end, which the next tile paints over.
      const right = column.end === viewport.width ? column.end : column.end + seamOverlap
      const bottom = row.end === viewport.height ? row.end : row.end + seamOverlap

      const shown = { x: viewport.x + x, y: viewport.y + y, width: right - x, height: bottom - y }
      const list = drawList(source, shown, panes)

      if (list)
        tiles.push({
          list,
          x,
          y,
          clipX: column.start,
          clipY: row.start,
          tucked: tucked(source, shown, list, panes.cols),
        })

      return !!list
    }),
  )

  if (complete) {
    const hyperlinks = tiles.flatMap((tile) => tile.list.hyperlinks ?? [])

    return {
      source,
      list: { width: viewport.width, height: viewport.height, commands: [], grid, hyperlinks },
      tiles,
      viewport,
    }
  }

  if (split >= maxSplit) return undefined

  return tiled(source, viewport, panes, grid, split + 1)
}

/** Even spans of a side, the first holding the frozen panes whole; a seam inside them is dropped. */
function segments(size: number, panes: number, split: number) {
  const starts = Array.from({ length: split }, (_, part) => Math.round((part * size) / split)).filter(
    (start, part) => part === 0 || (start >= panes + seamOverlap && start < size),
  )

  return starts.map((start, part) => ({ start, end: starts[part + 1] ?? size }))
}
