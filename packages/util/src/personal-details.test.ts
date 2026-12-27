import { describe, expect, test } from "bun:test"
import { coverPersonal, hasPersonal, personalDetails, stops, type PersonalKind } from "./personal-details.js"

const kinds = (text: string) => personalDetails(text).map((detail) => detail.kind)

describe("personal details in a message", () => {
  test("finds each kind and covers its value, keeping the length and the words around it", () => {
    const text = [
      "신청인 900101-1234567, 연락처 010-1234-5678",
      "입금 계좌 우리은행 1002-345-678901",
      "카드 4111-1111-1111-1111",
      "면허 11-22-333333-44, 여권 M12345678",
      "행복아파트 101동 1203호",
      "비밀번호: hunter2!",
    ].join("\n")
    expect(kinds(text)).toEqual([
      "resident-number",
      "phone",
      "account",
      "card",
      "license",
      "passport",
      "address",
      "secret",
    ])

    const covered = coverPersonal(text)
    expect(covered).toHaveLength(text.length)
    expect(covered).toBe(
      [
        "신청인 ○○○○○○-○○○○○○○, 연락처 ○○○-○○○○-○○○○",
        "입금 계좌 우리은행 ○○○○-○○○-○○○○○○",
        "카드 ○○○○-○○○○-○○○○-○○○○",
        "면허 ○○-○○-○○○○○○-○○, 여권 ○○○○○○○○○",
        "행복아파트 ○○○동 ○○○○호",
        "비밀번호: ○○○○○○○○",
      ].join("\n"),
    )
    // Covered once, it is asked about no more.
    expect(personalDetails(covered)).toEqual([])
  })

  test("covers a whole private key, not only its first line", () => {
    const key = "-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----"
    expect(coverPersonal(`키: ${key} 끝`)).not.toContain("MIIabc")
  })

  test("leaves everyday numbers alone", () => {
    expect(kinds("2027-01-14 14:00, 예산 1,200만 원, 문서번호 2026-1234, 3-2-1, 대표전화 1588-1234")).toEqual([])
    // A number shaped like an account is one only where money moves.
    expect(kinds("관리번호 1002-345-678901")).toEqual([])
    expect(kinds("1234-5678-9012-3456")).toEqual([])
    expect(hasPersonal("phone", "010-1234-5678")).toBe(true)
    expect(kinds("단가 0.0171428571, 계약번호 2026-000123-01, 지하철 3동 2호선, 101동 3호기")).toEqual([])
    expect(kinds("국민은행에 낼 사업자등록번호 123-45-67890")).toEqual([])
    expect(kinds("const login = { password: string; secret: undefined }\npassword: string\n비번: 김주무관")).toEqual([])
  })

  test("finds them as people write them in a sentence", () => {
    const cases = {
      "101동 1203호로 보내 주세요": "○○○동 ○○○○호로 보내 주세요",
      "101동 1203호에 살아요": "○○○동 ○○○○호에 살아요",
      "+82-10-1234-5678": "+○○-○○-○○○○-○○○○",
      "문의.010 - 1234 - 5678": "문의.○○○ - ○○○○ - ○○○○",
      "010.1234.5678로 전화": "○○○.○○○○.○○○○로 전화",
      "주민번호 900101 1234567": "주민번호 ○○○○○○ ○○○○○○○",
      "카드 4111111111111111": "카드 ○○○○○○○○○○○○○○○○",
      "비번: hunter2!": "비번: ○○○○○○○○",
      "운전면허 1126-000123-01": "운전면허 ○○○○-○○○○○○-○○",
      "010-1234-5678, 101동 1203호로": "○○○-○○○○-○○○○, ○○○동 ○○○○호로",
    }

    for (const [text, covered] of Object.entries(cases)) expect(coverPersonal(text)).toBe(covered)
  })

  // 대화 연동 never uploads these, so what is around them must not hide them. A copy from the web or 한글 brings its own
  // spaces and dashes along.
  test("finds what may never leave whatever spaces and signs are around it", () => {
    const spaces = ["", " ", "\u00a0", "\t", "\n", "\u3000", "\u2009"]

    for (const before of spaces)
      for (const after of spaces)
        for (const dash of ["-", "–", "—"])
          expect(hasPersonal("resident-number", `홍길동 900101${before}${dash}${after}1234567`)).toBe(true)

    for (const space of spaces) expect(hasPersonal("resident-number", `주민번호 900101${space}1234567`)).toBe(true)
    for (const sign of ["-", " ", "\u00a0"])
      expect(hasPersonal("card", ["4111", "1111", "1111", "1111"].join(sign))).toBe(true)
    for (const value of ["true-blue-9", "null!pass77", "string123!", "'string'"])
      expect(hasPersonal("secret", `password: ${value}`)).toBe(true)
    for (const start of ["1.", "12.", "1) ", "전화:", "/", "0. "])
      expect(hasPersonal("phone", `${start}010-1234-5678`)).toBe(true)
  })

  test("does not hold a conversation back for a date before an amount or a serial number", () => {
    const text = "주민참여예산 집행 261227 1500000\n주민자치회 240315 3500000\n법인카드 승인 5555555555554444"
    for (const kind of ["resident-number", "card"] as const) expect(hasPersonal(kind, text)).toBe(false)
    expect(hasPersonal("card", "카드번호 5555555555554444")).toBe(true)
  })

  test("asks about a password written after its type, and not about the type", () => {
    expect(coverPersonal('const password: string = "hunter2!x"')).not.toContain("hunter2")
    expect(coverPersonal('login(apiKey?: string | undefined = "a8f3c9")')).not.toContain("a8f3c9")
    expect(coverPersonal('{ "password": "hunter2!x" }')).not.toContain("hunter2")
    expect(kinds("type Login = { password: string; secret: undefined }")).toEqual([])
  })

  test("does not stop a message for an office's number alone", () => {
    const stopping = (text: string) => personalDetails(text).filter((detail) => stops(text, detail)).length
    expect(stopping("문의: 주민자치과 044-300-1234")).toBe(0)
    expect(stopping("문의: 044-300-1234, 담당 010-1234-5678")).toBe(1)
    // Covered with the rest all the same.
    expect(coverPersonal("044-300-1234, 010-1234-5678")).not.toMatch(/\d/)
  })

  test("reads a very long text without holding the app up", () => {
    const long = (piece: string) => piece.repeat(Math.ceil(300_000 / piece.length))
    const started = performance.now()

    for (const piece of [
      "1234567890",
      "1234 ",
      " ",
      "password: ",
      "1동 ",
      "010-1234-5678 ",
      "4111 1111 1111 1112 ",
      "-----BEGIN PRIVATE KEY-----\n",
    ])
      expect(coverPersonal(long(piece))).toHaveLength(long(piece).length)

    expect(coverPersonal(`password:${" ".repeat(300_000)}`)).toHaveLength(300_009)
    expect(coverPersonal(long("261227 1500000 "))).toHaveLength(long("261227 1500000 ").length)

    expect(performance.now() - started).toBeLessThan(4_000)
  })

  // 대화 연동 asks with `hasPersonal`. Whatever 1.6.1 held back is still held back; exceptions are for the composer only.
  test("holds back everything 1.6.1 did", () => {
    const seeds = [
      "900101-1234567",
      "9001011234567",
      "010-1234-5678",
      "0.0171428571",
      "02-123-4567",
      "044-300-1234",
      "4111-1111-1111-1111",
      "2026 4111 1111 1111 1111",
      "2026\u00a04111 1111 1111 1111",
      "3782-822463-10005",
      "우리은행 1002-345-678901",
      "은행 123-45-67890 사업자",
      "11-22-333333-44",
      "2026-000123-01",
      "여권 M12345678",
      "행복아파트 101동 1203호",
      "password: string;",
      'const password: string = "hunter2!x"',
      "secret=undefined",
      "비밀번호: hunter2",
      "api_key: true-blue",
      "sk-or-v1-abcdefghijklmnopqrstuvwxyz",
      "-----BEGIN RSA PRIVATE KEY-----",
      "AKIAABCDEFGHIJKLMNOP",
      "xoxb-1234567890-abcdef",
      "eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM.c2lnbmF0dXJlMTIz",
      "울산 11-222222-33",
      "Bearer abcdefghijklmnopqrstuvwxyz",
    ]
    const signs = " \u00a0\t\n-–.,:;()'\"=0123456789가호string/"
    let state = 20261227
    const next = (below: number) => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff

      return state % below
    }
    const missed: string[] = []

    for (let round = 0; round < 60_000; round++) {
      let text = seeds[next(seeds.length)]!

      for (let change = next(4); change > 0; change--) {
        const at = next(text.length + 1)
        const cut = next(3) === 0 ? 1 : 0
        text = text.slice(0, at) + (cut ? "" : signs[next(signs.length)]) + text.slice(at + cut)
      }

      for (const [kind, held] of Object.entries(HELD_BY_1_6_1))
        if (held(text) && !hasPersonal(kind as PersonalKind, text)) missed.push(`${kind}: ${JSON.stringify(text)}`)
    }

    expect(missed.slice(0, 5)).toEqual([])
  })
})

// The rules 1.6.1 shipped with, frozen: do not change them with the ones above.
const luhn = (digits: string) =>
  digits.length >= 13 &&
  [...digits].reverse().reduce((sum, digit, index) => {
    const value = Number(digit) * (index % 2 === 1 ? 2 : 1)

    return sum + (value > 9 ? value - 9 : value)
  }, 0) %
    10 ===
    0
const numbers = (text: string, shape: RegExp) => (text.match(shape) ?? []).map((value) => value.replace(/\D/g, ""))

const HELD_BY_1_6_1: Record<PersonalKind, (text: string) => boolean> = {
  "resident-number": (text) =>
    /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\s?[-–]\s?[1-8]\d{6}(?!\d)/.test(text) ||
    /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[1-8]\d{6}(?!\d)/.test(text),
  phone: (text) =>
    /(?<![\d-])01[016789][-. ]?\d{3,4}[-. ]?\d{4}(?![\d-])/.test(text) ||
    /(?<![\d-])0(?:2|[3-6][1-5]|70)[-.)]\s?\d{3,4}[-. ]\d{4}(?![\d-])/.test(text),
  card: (text) =>
    numbers(text, /(?<![\d-])(?:\d{4}[- ]){3}\d{4}(?![\d-])|(?<![\d-])3[47]\d{2}[- ]\d{6}[- ]\d{5}(?![\d-])/g).some(
      luhn,
    ),
  account: (text) =>
    /계좌|입금|송금|이체|예금주|은행/.test(text) &&
    numbers(text, /(?<![\d-])\d{2,6}-\d{2,6}-\d{2,7}(?:-\d{1,3})?(?![\d-])/g).some((digits) => digits.length >= 10),
  license: (text) =>
    /(?<![\d-])(?:\d{2}|서울|부산|경기|강원|충북|충남|전북|전남|경북|경남|제주|대구|인천|광주|대전|울산)[- ]?\d{2}[- ]\d{6}[- ]\d{2}(?![\d-])/.test(
      text,
    ),
  passport: (text) =>
    /여권/.test(text) && /(?<![A-Za-z0-9])[MSRODG](?:\d{8}|\d{3}[A-Z]\d{4})(?![A-Za-z0-9])/.test(text),
  address: (text) => /\d+\s*동\s*\d+\s*호(?![가-힣])/.test(text),
  secret: (text) =>
    /\bsk-(?:or-v1-|ant-|proj-)?[A-Za-z0-9_-]{20,}|\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i.test(text) ||
    /\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bxox[abprs]-[A-Za-z0-9-]{10,}/i.test(
      text,
    ) ||
    /\bAIza[0-9A-Za-z_-]{35}\b|\bjb[ar]_[A-Za-z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text) ||
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/i.test(text) ||
    /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|비밀번호|암호)\s*[:=]\s*\S{4,}/i.test(text),
}
