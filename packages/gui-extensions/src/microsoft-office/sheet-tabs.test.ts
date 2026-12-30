import { expect, test } from "bun:test"
import { sheetTabs } from "./sheet-tabs"
import { openFixture } from "./workbook.fixture"

test("lists the sheets shown and counts the hidden ones", async () => {
  const open = async (sheets: Parameters<typeof openFixture>[0]) => {
    const { workbook } = await openFixture(sheets)

    return sheetTabs(workbook, workbook.sheetInfo())
  }

  expect(
    await open([
      { name: "처리" },
      { name: "위탁단가", state: "hidden" },
      { name: "안내" },
      { name: "내부검토", state: "veryHidden" },
    ]),
  ).toEqual({
    tabs: [
      { index: 0, name: "처리" },
      { index: 2, name: "안내" },
    ],
    hidden: 2,
  })
  expect(await open([{ name: "처리" }])).toEqual({ tabs: [{ index: 0, name: "처리" }], hidden: 0 })
})
