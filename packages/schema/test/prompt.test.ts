import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Base64 } from "../src/prompt.js"

const accepts = Schema.is(Base64)

describe("Prompt.Base64", () => {
  test("accepts a file as large as an attachment may be", () => {
    expect(accepts(Buffer.alloc(20 * 1024 * 1024, "%PDF-1.7 \u0000\u00ff").toString("base64"))).toBe(true)
  })

  test("accepts whole groups of four and no others", () => {
    for (const data of ["", "QQ==", "QUI=", "QUJD", "+/+/", "QUJDQQ=="]) expect(accepts(data)).toBe(true)
    for (const data of ["Q", "QQ", "QQ=", "Q===", "QQ==QQ==", "QU D", "QUJD\n", "QUJ-", "===="])
      expect(accepts(data)).toBe(false)
  })
})
