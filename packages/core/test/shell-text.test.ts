import { describe, expect, test } from "bun:test"
import { ShellText } from "@opencode/core/shell/text"

const read = (chunks: Uint8Array[], enabled = true) => {
  const reader = ShellText.reader(enabled)
  return Buffer.concat([...chunks.map(reader.push), reader.end()]).toString()
}
const bytes = (...values: number[]) => Uint8Array.from(values)
const utf8 = (text: string) => new TextEncoder().encode(text)
// "보고서 1.txt" and "똠방" as a Korean Windows PC prints them.
const REPORT = bytes(0xba, 0xb8, 0xb0, 0xed, 0xbc, 0xad, 0x20, 0x31, 0x2e, 0x74, 0x78, 0x74, 0x0d, 0x0a)
const RARE = bytes(0x8c, 0x63, 0xb9, 0xe6)

describe("what a command prints on a Korean Windows PC", () => {
  test("is read in the PC's own code page", () => {
    expect(read([REPORT])).toBe("보고서 1.txt\r\n")
    // Its second byte is a plain letter.
    expect(read([RARE])).toBe("똠방")
  })

  test("is read the same wherever it is cut", () => {
    const all = Buffer.concat([REPORT, utf8("한글 – •\n"), RARE])
    for (let cut = 0; cut <= all.length; cut++)
      expect(read([all.subarray(0, cut), all.subarray(cut)])).toBe("보고서 1.txt\r\n한글 – •\n똠방")
    expect(read([...all].map((value) => bytes(value)))).toBe("보고서 1.txt\r\n한글 – •\n똠방")
  })

  test("leaves UTF-8 as it is, even with a few bytes lost", () => {
    expect(read([utf8("노드 – 한글\n")])).toBe("노드 – 한글\n")
    // "본문 유티" from a UTF-8 file, as Windows PowerShell passes it on.
    expect(read([Buffer.concat([utf8("본문 ?"), bytes(0x9c), utf8("티\r\n")])])).toBe("본문 ?\uFFFD티\r\n")
  })

  test("hands plain text on at once, without waiting for a newline", () => {
    const reader = ShellText.reader(true)
    expect(Buffer.from(reader.push(utf8("Downloading"))).toString()).toBe("Downloading")
    expect(Buffer.from(reader.push(utf8("한글 50%"))).toString()).toBe("한글 50%")
  })

  test("leaves bytes that are neither alone, and everything alone on another PC", () => {
    const other = bytes(0xff, 0xfe, 0xff, 0x0a)
    expect(Buffer.concat([ShellText.reader(true).push(other)])).toEqual(Buffer.from(other))
    expect(Buffer.concat([ShellText.reader(false).push(REPORT)])).toEqual(Buffer.from(REPORT))
  })
})
