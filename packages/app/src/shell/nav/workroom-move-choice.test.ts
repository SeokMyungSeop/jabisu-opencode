import { describe, expect, test } from "bun:test"
import type { JabisuSyncRpc } from "@opencode/schema/jabisu-sync"
import { choiceOf, choosable, firstPicks } from "./workroom-move-choice"

const item = (id: string, verdict: JabisuSyncRpc.Looked["verdict"], upload: JabisuSyncRpc.Upload = "yes") =>
  ({ id, title: id, verdict, reasons: [], upload }) satisfies JabisuSyncRpc.Looked

const items = [
  item("plain", "ok"),
  item("mail", "ask"),
  { ...item("phone", "local", "confirm"), reasons: ["phone"] },
  item("rrn", "local", "no"),
  item("empty", "empty"),
  item("kept", "kept"),
]

describe("the 「내 클라우드로 이동」 dialog's choice", () => {
  test("picks only what showed nothing to check at first", () => {
    expect([...firstPicks(items)]).toEqual(["plain"])
  })

  test("offers no box for an empty, already moved or never-leaving conversation", () => {
    expect(items.flatMap((each) => (choosable(each) ? [each.id] : []))).toEqual(["plain", "mail", "phone"])
  })

  test("sends the picked ones and keeps the other pickable ones on this PC only", () => {
    expect(choiceOf(items, new Set(["plain", "phone", "rrn", "empty"]))).toEqual({
      upload: [
        { id: "plain", reasons: [] },
        { id: "phone", reasons: ["phone"] },
      ],
      here: ["mail"],
    })
  })
})
