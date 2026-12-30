import { expect, test } from "bun:test"
import { rewrittenTexts } from "./sheet-formats"
import { drawFrame } from "./sheet-frame"
import { openFixture } from "./workbook.fixture"

const amounts = '_-* #,##0_-;\\-* #,##0_-;_-* "-"_-;_-@_-'

/** 2026-07-01 at 14:24 unless told otherwise. */
const cells: readonly (readonly [
  format: { readonly number: number } | { readonly code: string },
  text: string,
  value?: number,
])[] = [
  [{ code: "yyyy-mm-dd(aaa)" }, "2026-07-01(수)"],
  [{ code: "aaaa" }, "수요일"],
  [{ code: "yyyy. m. d.(aaa)" }, "2026. 7. 1.(수)"],
  [{ code: "[$-412]AM/PM h:mm" }, "오후 2:24"],
  [{ code: "[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy" }, "2026년 7월 1일 수요일"],
  [{ code: "000-0000-0000" }, "010-1234-5678", 1012345678],
  [{ code: "[<=9999999]###-####;(0##) ###-####" }, "(021) 234-5678", 212345678],
  [{ code: "#,##0.0,," }, "1.2", 1234567],
  [{ code: "#,##0cm" }, "180", 180],
  // Those Excel has ready.
  [{ number: 14 }, "2026-07-01"],
  [{ number: 22 }, "2026-07-01 14:24"],
  [{ number: 31 }, "2026년 07월 01일"],
  [{ number: 41 }, " 1,234 ", 1234],
  // The engine writes these right by itself.
  [{ code: "#,##0원" }, "46,204원", 46204],
  [{ code: "yyyy년 m월 d일" }, "2026년 7월 1일"],
  [{ code: "ddd" }, "Wed"],
  [{ code: "0.0%" }, "35.2%", 0.352],
]

const row = (number: number, date1904 = false) =>
  `<row r="${number}">${cells.map(([, , value], index) => `<c r="${String.fromCharCode(65 + index)}${number}" s="${index + 6}"><v>${value ?? 46204.6 - (date1904 ? 1462 : 0)}</v></c>`).join("")}</row>`

const formats = cells.map(([format], index) => ({ number: 166 + index, ...format }))

/** The texts of a frame's cells, from the left. */
function drawn(book: Awaited<ReturnType<typeof openFixture>>, x = 0, y = 0) {
  const info = book.workbook.sheetInfo()
  const frozen = { rows: info.frozenRows, cols: info.frozenCols }
  const frame = drawFrame({ ...book, sheet: 0 }, { x, y, width: 1200, height: 30 }, frozen)

  return frame?.tiles.flatMap((tile) =>
    tile.list.commands.flatMap((command) => (command.op === "text" ? [command.text] : [])),
  )
}

test("shows numbers in the formats of a Korean workbook as Excel does", async () => {
  const texts = cells.map(([, text]) => text)

  expect(drawn(await openFixture([{ name: "처리", rows: row(1) }], formats))).toEqual(texts)
  expect(drawn(await openFixture([{ name: "처리", rows: row(1, true) }], formats, true))).toEqual(texts)
})

test("takes the format a file has under a number of Excel's own", async () => {
  const sheet = { name: "예산", rows: `<row r="1"><c r="A1" s="6"><v>1234567</v></c></row>` }

  expect(drawn(await openFixture([sheet], [{ number: 41, code: amounts }]))).toEqual([" 1,234,567 "])
})

test("shows them beside frozen panes, on any sheet, and wherever the sheet is scrolled", async () => {
  const head = `<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>`
  const rows = Array.from({ length: 40 }, (_, index) => row(index + 1)).join("")
  const book = await openFixture([{ name: "처리", head, rows }], formats)
  const texts = drawn(book, 70, 400) ?? []

  expect(texts.length).toBeGreaterThan(20)
  expect(texts).toContain("2026-07-01(수)")
  expect(texts).toContain("010-1234-5678")
  expect(texts.filter((text) => !cells.some(([, shown]) => shown === text))).toEqual([])

  const second = await openFixture([{ name: "앞" }, { name: "뒤", rows: row(3) }], formats)

  second.workbook.setActiveSheet(1)

  const read = rewrittenTexts(second, 1, { top: 0, bottom: 1048575, left: 0, right: 3 })

  expect([...read]).toEqual(cells.slice(0, 4).map(([, text], index) => [`${"ABCD"[index]}3`, text]))
})

test("asks the engine for no formats where it reads all of them right", async () => {
  const plain = await openFixture([{ name: "처리" }], [{ number: 41, code: amounts }, { number: 14 }])

  expect(plain.misread).toBe(false)
  expect((await openFixture([{ name: "처리" }], formats)).misread).toBe(true)
})
