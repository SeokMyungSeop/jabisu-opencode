import type { SheetInfo, WorkbookHandle } from "@betteroffice/xlsx"
import { attempt } from "./sheet-cells"
import type { SheetTab } from "./sheet-protocol"

/** A workbook's sheets but its hidden and very hidden ones, which Excel lists only to unhide, and how many those are. */
export function sheetTabs(workbook: WorkbookHandle, info: SheetInfo) {
  const names = info.sheetNames

  const result = attempt(() =>
    workbook.exportStructured({
      includeHiddenSheets: true,
      includeDefinedNames: false,
      scope: names.map((_, sheet) => ({ sheet, range: "A1" })),
    }),
  )

  const hidden = new Set(
    (result?.ok ? result.content.sheets : [])
      .filter((sheet) => sheet.visibility === "hidden" || sheet.visibility === "veryHidden")
      .flatMap((sheet) => (sheet.anchor.kind === "sheet" ? [sheet.anchor.sheet.index] : [])),
  )

  const tabs: readonly SheetTab[] = names.flatMap((name, index) => (hidden.has(index) ? [] : [{ index, name }]))

  return { tabs, hidden: hidden.size }
}
