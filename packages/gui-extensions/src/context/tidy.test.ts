import { describe, expect, test } from "bun:test"
import { ASK_FROM, asks } from "./tidy"

const open = { usage: ASK_FROM, off: false, answered: false, child: false, tidying: false }

describe("asking to tidy a long conversation", () => {
  test("asks from 70% of the window", () => {
    expect(asks(open)).toBe(true)
    expect(asks({ ...open, usage: 93 })).toBe(true)
    expect(asks({ ...open, usage: ASK_FROM - 1 })).toBe(false)
  })

  test("stays quiet while the share or the conversation's record is not known", () => {
    expect(asks({ ...open, usage: null })).toBe(false)
    expect(asks({ ...open, usage: undefined })).toBe(false)
    expect(asks({ ...open, answered: undefined })).toBe(false)
  })

  test("asks a conversation once, and never when the person turned asking off", () => {
    expect(asks({ ...open, answered: true })).toBe(false)
    expect(asks({ ...open, off: true })).toBe(false)
  })

  test("leaves a worker's conversation and one being tidied alone", () => {
    expect(asks({ ...open, child: true })).toBe(false)
    expect(asks({ ...open, tidying: true })).toBe(false)
  })
})
