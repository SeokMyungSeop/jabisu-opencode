import { expect, test } from "bun:test"
import type { FileViewer } from "./contract"
import { openingViewer } from "./opening"

const viewer = (fields: Partial<FileViewer>): FileViewer => ({ kinds: ["document"], View: () => null, ...fields })

const bytes = () => new Uint8Array([1])

const open = (viewers: readonly FileViewer[], failed: readonly FileViewer[] = []) =>
  openingViewer({ viewers, kind: "document", failed, bytes })

test("gives a file to the viewer that draws it first, and one that viewer cannot open to the one for what is left", () => {
  const pages = viewer({})
  const text = viewer({ fallback: true })
  const other = viewer({ kinds: ["hangul"] })

  // Extensions add their viewers in no set order.
  for (const viewers of [
    [other, pages, text],
    [text, pages, other],
  ]) {
    expect(open(viewers)).toEqual({ viewer: pages, bytes: bytes() })
    expect(open(viewers, [pages])).toEqual({ viewer: text, bytes: bytes() })
    expect(open(viewers, [pages, text])).toEqual({})
  }
})

test("passes over a viewer that will not have the bytes, and says what the last one says of them", () => {
  const pages = viewer({ problem: () => "not an Office document" })

  expect(open([pages, viewer({ fallback: true })]).viewer?.fallback).toBe(true)
  expect(open([pages, viewer({ fallback: true, problem: () => "damaged" })])).toEqual({ reason: "damaged" })
  expect(open([pages])).toEqual({ reason: "not an Office document" })
  // Each reads the bytes as they were, as one may have moved its own away.
  const seen: Uint8Array[] = []

  const look = (value: Uint8Array) => {
    seen.push(value)

    return "no"
  }

  open([viewer({ problem: look }), viewer({ problem: look })])
  expect(seen).toHaveLength(2)
  expect(seen[0]).not.toBe(seen[1])
})
