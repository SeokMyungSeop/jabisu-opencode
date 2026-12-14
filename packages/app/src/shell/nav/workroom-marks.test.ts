import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import { roomWhere, showWorkrooms, whereBy } from "./workroom-marks"
import type { Workroom } from "./workrooms"

// SAFETY: the filter reads a conversation's id only.
const session = (id: string) => ({ id }) as SessionInfo

const room = (name: string, ids: string[]): Workroom<{ name: string }> => ({
  project: { name },
  sessions: ids.map(session),
  pinned: false,
})

const where = whereBy({ kept: ["kept_1", "kept_2"], held: ["held_1"] })

/** Nothing of the list is on screen. */
const nowhere = { room: () => false }

const ids = (rooms: readonly Workroom<{ name: string }>[]) =>
  rooms.map((each) => [each.project.name, each.sessions.map((item) => item.id)])

describe("the 작업실 list's marks", () => {
  test("a conversation the plugin does not name is on this PC only", () => {
    expect(["kept_1", "held_1", "plain"].map(where)).toEqual(["kept", "held", "here"])
  })

  test("shows every room and conversation under 전체, empty rooms included", () => {
    const rooms = [room("보도자료", ["kept_1", "plain"]), room("빈 방", [])]

    expect(showWorkrooms(rooms, "all", where, nowhere)).toBe(rooms)
  })

  test("shows one kind at a time, a waiting conversation with this PC's, and leaves out rooms without any", () => {
    const rooms = [room("보도자료", ["kept_1", "plain", "held_1"]), room("다른 PC", ["kept_2"]), room("빈 방", [])]

    expect(ids(showWorkrooms(rooms, "kept", where, nowhere))).toEqual([
      ["보도자료", ["kept_1"]],
      ["다른 PC", ["kept_2"]],
    ])
    expect(ids(showWorkrooms(rooms, "here", where, nowhere))).toEqual([["보도자료", ["plain", "held_1"]]])
  })

  test("keeps what is on screen in the list, whatever its kind", () => {
    const rooms = [room("보도자료", ["kept_1", "plain"]), room("새 방", ["fresh"]), room("빈 방", [])]

    // A conversation just started is not kept yet; it and its room stay under 「내 클라우드」.
    expect(ids(showWorkrooms(rooms, "kept", where, { session: "fresh", room: (each) => each === rooms[1] }))).toEqual([
      ["보도자료", ["kept_1"]],
      ["새 방", ["fresh"]],
    ])
    // A new conversation not sent yet has no id: its room still shows, with nothing of the other kind in it.
    expect(ids(showWorkrooms(rooms, "kept", where, { room: (each) => each === rooms[2] }))).toEqual([
      ["보도자료", ["kept_1"]],
      ["빈 방", []],
    ])
    // A kept conversation on screen stays under 「이 PC만」.
    expect(ids(showWorkrooms(rooms, "here", where, { session: "kept_1", room: () => false }))[0]).toEqual([
      "보도자료",
      ["kept_1", "plain"],
    ])
  })

  test("marks a room's folder by how many of its conversations 「내 클라우드」 has", () => {
    const of = (ids: string[], moved?: boolean) => roomWhere(ids.map(session), where, moved)

    expect(of(["kept_1", "kept_2"])).toEqual({ where: "kept", kept: 2, here: 0 })
    expect(of(["kept_1", "held_1", "plain"])).toEqual({ where: "some", kept: 1, here: 2 })
    expect(of(["held_1", "plain"])).toEqual({ where: "here", kept: 0, here: 2 })
    expect(of([])).toBeUndefined()
    // An office PC's room moved to 「내 클라우드」: kept while empty, partly kept while a conversation stays here.
    expect(of([], true)).toEqual({ where: "kept", kept: 0, here: 0 })
    expect(of(["plain"], true)).toEqual({ where: "some", kept: 0, here: 1 })
  })
})
