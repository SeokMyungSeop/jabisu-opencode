import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import { showWorkrooms, whereBy } from "./workroom-marks"
import type { Workroom } from "./workrooms"

// SAFETY: the filter reads a conversation's id only.
const session = (id: string) => ({ id }) as SessionInfo

const room = (name: string, ids: string[]): Workroom<{ name: string }> => ({
  project: { name },
  sessions: ids.map(session),
  pinned: false,
})

const where = whereBy({ kept: ["kept_1", "kept_2"], held: ["held_1"] })

const ids = (rooms: readonly Workroom<{ name: string }>[]) =>
  rooms.map((each) => [each.project.name, each.sessions.map((item) => item.id)])

describe("the 작업실 list's marks", () => {
  test("a conversation the plugin does not name is on this PC only", () => {
    expect(["kept_1", "held_1", "plain"].map(where)).toEqual(["kept", "held", "here"])
  })

  test("shows every room and conversation under 전체, empty rooms included", () => {
    const rooms = [room("보도자료", ["kept_1", "plain"]), room("빈 방", [])]

    expect(showWorkrooms(rooms, "all", where)).toBe(rooms)
  })

  test("shows one kind at a time, a waiting conversation with this PC's, and leaves out rooms without any", () => {
    const rooms = [room("보도자료", ["kept_1", "plain", "held_1"]), room("다른 PC", ["kept_2"]), room("빈 방", [])]

    expect(ids(showWorkrooms(rooms, "kept", where))).toEqual([
      ["보도자료", ["kept_1"]],
      ["다른 PC", ["kept_2"]],
    ])
    expect(ids(showWorkrooms(rooms, "here", where))).toEqual([["보도자료", ["plain", "held_1"]]])
  })
})
