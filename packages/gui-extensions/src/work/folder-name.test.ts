import { expect, test } from "bun:test"
import { called } from "./folder-name"

test("tells apart a messenger's folder in Documents, in the person's OneDrive and in the office's", () => {
  const home = "C:\\Users\\hong"

  const names = ["Documents", "OneDrive\\문서", "OneDrive - 세종특별자치시\\문서"].map((documents) =>
    called(`${home}\\${documents}\\카카오톡 받은 파일`),
  )

  expect(names).toEqual([
    "카카오톡 받은 파일",
    "카카오톡 받은 파일 · OneDrive",
    "카카오톡 받은 파일 · OneDrive - 세종특별자치시",
  ])
})
