import { describe, expect, test } from "bun:test"
import { coverPersonal, hasPersonal, personalDetails } from "./personal-details.js"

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
        "신청인 ******-*******, 연락처 ***-****-****",
        "입금 계좌 우리은행 ****-***-******",
        "카드 ****-****-****-****",
        "면허 **-**-******-**, 여권 *********",
        "행복아파트 ***동 ****호",
        "비밀번호: ********",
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
  })
})
