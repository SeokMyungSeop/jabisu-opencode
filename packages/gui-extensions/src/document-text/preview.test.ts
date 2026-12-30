import { expect, test } from "bun:test"
import { previewMarkdown } from "./preview"

test("keeps each converted line a paragraph of its own and table rows together", () => {
  expect(
    previewMarkdown(
      ["# 보고", "첫 문단", "둘째 문단", "| 항목 | 담당 |", "| --- | --- |", "| 예산 | 명상 |", "끝"].join("\n"),
    ),
  ).toBe(
    ["# 보고\n", "첫 문단\n", "둘째 문단\n", "| 항목 | 담당 |", "| --- | --- |", "| 예산 | 명상 |\n", "끝\n"].join(
      "\n",
    ),
  )
})

test("leaves numbers and dates as the document has them instead of making lists of them", () => {
  expect(
    previewMarkdown(
      [
        "1. 2026. 1. 2.(금) 소음 민원",
        "3. 목적",
        "  1) 세부",
        "2026. 7. 1. 접수",
        "- 2026. 1. 2. 회의",
        "1.5배",
        "| 2. | 3. |",
      ].join("\n"),
    ),
  ).toBe(
    [
      "1\\. 2026. 1. 2.(금) 소음 민원\n",
      "3\\. 목적\n",
      " ".repeat(2) + "1\\) 세부\n",
      "2026\\. 7. 1. 접수\n",
      "- 2026\\. 1. 2. 회의\n",
      "1.5배\n",
      "| 2. | 3. |\n",
    ].join("\n"),
  )
})

test("keeps leading indentation visible instead of making a code block, except for nested list items", () => {
  expect(previewMarkdown("\t들여쓴 줄\n    (체육과)\n  - 하위 항목")).toBe(
    [" ".repeat(4) + "들여쓴 줄\n", " ".repeat(4) + "(체육과)\n", "  - 하위 항목\n"].join("\n"),
  )
})
