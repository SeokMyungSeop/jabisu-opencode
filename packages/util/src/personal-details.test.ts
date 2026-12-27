import { describe, expect, test } from "bun:test"
import { coverPersonal, hasPersonal, personalDetails, stops } from "./personal-details.js"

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
    expect(kinds("261227 1500000\n240315 3500000\n주문번호 5555555555554444")).toEqual([])
  })

  test("does not stop a message for an office's number alone", () => {
    const stopping = (text: string) => personalDetails(text).filter((detail) => stops(text, detail)).length
    expect(stopping("문의: 주민자치과 044-300-1234")).toBe(0)
    expect(stopping("문의: 044-300-1234, 담당 010-1234-5678")).toBe(1)
    // Covered with the rest all the same.
    expect(coverPersonal("044-300-1234, 010-1234-5678")).not.toMatch(/\d/)
  })
})
