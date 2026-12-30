import { expect, test } from "bun:test"
import { drawFrame, paintFrame } from "./sheet-frame"
import { openFixture } from "./workbook.fixture"

/** What a letter takes of the size it is drawn in: about as much as a digit of Calibri does. */
const letter = 0.5

/** The texts of a sheet's frame as they are painted, with the size of their letters in CSS pixels. */
async function painted(input: { readonly head?: string; readonly rows: string; readonly x?: number }) {
  const workbook = await openFixture([{ name: "처리", ...input }])
  const info = workbook.sheetInfo()
  const viewport = { x: input.x ?? 0, y: 0, width: 400, height: 60 }
  const frame = drawFrame({ workbook, sheet: 0 }, viewport, { rows: info.frozenRows, cols: info.frozenCols })
  const texts: { readonly text: string; readonly size: number }[] = []

  const state = { font: "" }
  const size = () => Number(/([\d.]+)px/.exec(state.font)?.[1])

  // Every other member of the context draws nothing here.
  const context = new Proxy(state, {
    get: (target, name) => {
      if (name === "font") return target.font

      if (name === "measureText") return (text: string) => ({ width: text.length * letter * size() })

      if (name === "fillText") return (text: string) => texts.push({ text, size: size() })

      return () => undefined
    },
    set: (target, name, value) => {
      if (name === "font") target.font = value

      return true
    },
  })

  if (!frame) throw new Error("The sheet drew no frame")

  // SAFETY: the painter only calls members the proxy answers.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  paintFrame(context as unknown as OffscreenCanvasRenderingContext2D, frame, { ratio: 1, origin: { x: 0, y: 0 } })

  return texts
}

const width = (column: number, letters: number) =>
  `<cols><col min="${column}" max="${column}" width="${letters}" customWidth="1"/></cols>`

test("writes a date or an amount wider than its cell smaller, so that none of it is cut", async () => {
  // Eleven points, and as many as leave room for ten letters in a cell 64 pixels wide.
  const full = (11 * 4) / 3

  const [date, middle, word, short] = await painted({
    rows: `<row r="1"><c r="A1" s="1"><v>46204</v></c><c r="B1" s="2"><v>46204</v></c><c r="C1" t="inlineStr"><is><t>아주 긴 낱말을 적은 칸</t></is></c><c r="D1"><v>12</v></c></row>`,
  })

  for (const cell of [date, middle]) {
    expect(cell.text).toBe("2026-07-01")
    expect(cell.size).toBeLessThan(full)
    expect(cell.size * letter * 10).toBeLessThanOrEqual(64)
    expect(cell.size * letter * 10).toBeGreaterThan(58)
  }

  // A text is cut at its end, as in Excel, and what fits stays as it is.
  expect(word).toEqual({ text: "아주 긴 낱말을 적은 칸", size: full })
  expect(short).toEqual({ text: "12", size: full })
})

test("fills a cell too narrow for its number as Excel does, rather than show the end of it", async () => {
  const [amount] = await painted({ head: width(1, 3), rows: `<row r="1"><c r="A1"><v>1234567890</v></c></row>` })

  expect(amount.text).toMatch(/^#+$/)
})

test("keeps the size of a date scrolled in part under the frozen columns", async () => {
  const sheet = {
    head: `<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" topLeftCell="B1" activePane="topRight" state="frozen"/></sheetView></sheetViews>`,
    rows: `<row r="1"><c r="A1"><v>1</v></c><c r="B1" s="1"><v>46204</v></c><c r="C1"><v>2</v></c></row>`,
  }

  const dates = await Promise.all([0, 20, 40].map((x) => painted({ ...sheet, x })))

  const sizes = dates.map((texts) => texts.find((cell) => cell.text === "2026-07-01")?.size ?? 0)

  expect(sizes[0]).toBeGreaterThan(10)
  expect(sizes[1]).toBeCloseTo(sizes[0])
  expect(sizes[2]).toBeCloseTo(sizes[0])
})
