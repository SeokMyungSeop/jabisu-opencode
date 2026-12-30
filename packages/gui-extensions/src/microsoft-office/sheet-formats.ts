import { openWorkbook, type WorkbookHandle } from "@betteroffice/xlsx"
import type { CellRange } from "@betteroffice/xlsx/headless"
import { DocumentText } from "@opencode/util/document-text"
import { NumberFormat } from "@opencode/util/number-format"
import { attempt, columnName } from "./sheet-cells"

// The engine has no Korean names of days, months and halves of a day, and cannot place digits around a sign: 수요일
// shows as "aaaa" and 010-1234-5678 as 01012345678--. Such numbers are written as the read tool writes them for a model.

/** An open workbook. */
export type Book = {
  readonly workbook: WorkbookHandle
  /** Whether it has formats the engine writes otherwise than Excel. */
  readonly misread: boolean
}

/** Opens a workbook with the formats Excel has ready written out, of which the engine knows few. */
export async function openBook(bytes: Uint8Array): Promise<Book> {
  // What is no archive fails in the engine, which says so to the viewer.
  const { bytes: complete, codes } = await DocumentText.withFormats(bytes).catch(() => ({ bytes, codes: [] }))

  return { workbook: openWorkbook(complete), misread: codes.some(misreads) }
}

/** The most cells one export reads: their JSON stays well under the 16 MiB the engine gives. */
const exported = 20_000

/** The texts of a range's cells that the engine writes otherwise than Excel, by address. */
export function rewrittenTexts(book: Book, sheet: number, range: CellRange): ReadonlyMap<string, string> {
  if (!book.misread) return new Map()

  const width = range.right - range.left + 1
  const height = Math.max(1, Math.floor(exported / width))

  return new Map(
    Array.from({ length: Math.ceil((range.bottom - range.top + 1) / height) }, (_, index) => {
      const top = range.top + index * height
      const bottom = Math.min(range.bottom, top + height - 1)

      return rewrittenPart(book.workbook, sheet, `${address(top, range.left)}:${address(bottom, range.right)}`)
    }).flat(),
  )
}

function rewrittenPart(workbook: WorkbookHandle, sheet: number, range: string) {
  const result = attempt(() =>
    workbook.exportStructured({
      scope: [{ sheet, range }],
      includeHiddenSheets: true,
      includeHiddenRows: true,
      includeHiddenColumns: true,
      includeDefinedNames: false,
      maxBytes: 16 * 1024 * 1024,
    }),
  )

  if (!result?.ok) return []

  const date1904 = result.content.dateSystem === "1904"

  return result.content.sheets.flatMap((exported) =>
    exported.cells.flatMap((cell) => {
      if (cell.value.kind !== "number" || cell.anchor.kind !== "cell" || !misreads(cell.numberFormat)) return []

      const text = NumberFormat.write(cell.numberFormat, cell.value.value, date1904)

      return text === undefined ? [] : [[cell.anchor.a1, text] as const]
    }),
  )
}

/** A cell's address, such as "B2", from its zero-based row and column. */
export function address(row: number, col: number) {
  return `${columnName(col)}${row + 1}`
}

/**
 * Digits with a sign between their places, as in 000-0000 or in a fraction, and a number counted in thousands that has
 * decimals, as #,##0.0,, has.
 */
const broken = /[0#?](?:"[^"]*"|\\.|[^0#?.,;%E"\\])+[0#?]|\.[0#?]+,/

function misreads(code: string) {
  return NumberFormat.misread(code) || broken.test(code.replace(/\[[^\]]*\]/g, ""))
}
