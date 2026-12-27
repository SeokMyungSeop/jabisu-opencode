import { expect, test } from "bun:test"
import { FileName } from "@opencode/core/plugin/jabisu/file-name"

test("names a file as Windows can keep it, and leaves a good name as it is", () => {
  const cases = {
    "그림/포스터.png": "그림/포스터.png",
    "C:/업무/포스터 (2).png": "C:/업무/포스터 (2).png",
    "C:\\업무\\..\\포스터.png": "C:\\업무\\..\\포스터.png",
    "./그림/포스터.png": "./그림/포스터.png",
    "그림/주민자치: 설명회 포스터.png": "그림/주민자치 - 설명회 포스터.png",
    "준비됐나요?.png": "준비됐나요.png",
    '"봄|여름" <축제>*.png': "봄 - 여름 축제.png",
    "그림/???.png": "그림/이름 없음.png",
    "그림./포스터 .png": "그림/포스터 .png",
    ".jabisu/대화/.gitignore": ".jabisu/대화/.gitignore",
    "\\\\서버\\공유\\가: 나.png": "\\\\서버\\공유\\가 - 나.png",
    "\\\\?\\C:\\업무\\가: 나.png": "\\\\?\\C:\\업무\\가 - 나.png",
    ":": "이름 없음",
  }

  for (const [asked, kept] of Object.entries(cases)) expect(FileName.writable(asked)).toBe(kept)
})
