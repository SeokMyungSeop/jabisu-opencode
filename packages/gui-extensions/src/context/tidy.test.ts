import { describe, expect, test } from "bun:test"
import { ASK_FROM, askFrom, asks } from "./tidy"

const open = { usage: ASK_FROM, off: false, answered: false, child: false, tidying: false }

describe("asking to tidy a long conversation", () => {
  test("asks from 70% of the window", () => {
    expect(asks(open)).toBe(true)
    expect(asks({ ...open, usage: 93 })).toBe(true)
    expect(asks({ ...open, usage: ASK_FROM - 1 })).toBe(false)
  })

  test("asks on a small window before the engine tidies it by itself", () => {
    // A 40,000-token window is tidied at 60%, once 16,000 tokens are left.
    expect(askFrom(40_000)).toBe(50)
    expect(asks({ ...open, usage: 52, room: 40_000 })).toBe(true)
    expect(asks({ ...open, usage: 49, room: 40_000 })).toBe(false)
    for (const room of [undefined, 16_000, 128_000, 1_000_000]) expect(askFrom(room)).toBe(ASK_FROM)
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
