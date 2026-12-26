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

  // Read as UTF-8 these are whole characters of other alphabets, as "Ȩ.txt" is for "홈.txt".
  test("reads names whose bytes happen to be UTF-8 too", () => {
    const home = bytes(0xc8, 0xa8, 0x2e, 0x74, 0x78, 0x74, 0x0d, 0x0a)
    const number = bytes(0xc1, 0xd6, 0xb9, 0xce, 0xb5, 0xee, 0xb7, 0xcf, 0xb9, 0xf8, 0xc8, 0xa3, 0x0d, 0x0a)
    expect(read([home])).toBe("홈.txt\r\n")
    expect(read([number])).toBe("주민등록번호\r\n")
    expect(read([home, REPORT])).toBe("홈.txt\r\n보고서 1.txt\r\n")
  })

  test("reads a line that could be either as the lines around it", () => {
    // "째" in the code page is "°" in UTF-8.
    const either = Buffer.concat([utf8("3"), bytes(0xc2, 0xb0), utf8("\n")])
    expect(read([either])).toBe("3°\n")
    expect(read([REPORT, either])).toBe("보고서 1.txt\r\n3째\n")
    expect(read([Buffer.concat([either, REPORT])])).toBe("3째\n보고서 1.txt\r\n")
    expect(read([utf8("온도\n"), either])).toBe("온도\n3°\n")
  })

  // An examiner found these turned into Hangul, as "100 m짼" and "M체ller", once names like "홈" were read right.
  test("leaves the letters and signs of other languages as they are, with nothing around to tell", () => {
    const names = [
      "Müller",
      "café",
      "São Paulo",
      "Straße",
      "GRÖSSE",
      "Élan",
      "Côte d'Ivoire",
      "Jérôme",
      "señor",
      "Łódź",
    ]
    const others = ["α = 0.05", "Привет", "где", "Ω", "שלום", "مرحبا"]
    const signs = [
      "100 m²",
      "£10",
      "½ 컵",
      "5 ÷ 2",
      "3 × 4",
      "25 °C",
      "±3",
      "§3",
      "3 · 4",
      "µm",
      "©2026",
      "¿Qué?",
      "«hi»",
    ]
    for (const text of [...names, ...others, ...signs]) expect(read([utf8(`${text}\r\n`)])).toBe(`${text}\r\n`)
    // Letters among letters are no Hangul even after a line in the code page.
    expect(read([REPORT, utf8("Müller\n")])).toBe("보고서 1.txt\r\nMüller\n")
  })

  test("reads a file's name and its text by themselves when they differ in one line", () => {
    const name = REPORT.subarray(0, 6)
    expect(read([Buffer.concat([name, utf8(".txt:가\n")])])).toBe("보고서.txt:가\n")
    expect(read([Buffer.concat([name, utf8(".txt:회의록 초안을 정리합니다\n")])])).toBe(
      "보고서.txt:회의록 초안을 정리합니다\n",
    )
  })

  test("does not part a character of a long text without a space, or slow down on one", () => {
    const long = Buffer.concat(Array.from({ length: 20_000 }, () => REPORT.subarray(0, 6)))
    expect(read([long])).toBe("보고서".repeat(20_000))
    const started = performance.now()
    expect(read(Array.from({ length: 7_000 }, (_, index) => long.subarray(index, index + 1)))).not.toContain("\uFFFD")
    expect(performance.now() - started).toBeLessThan(5_000)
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
