import type { JabisuSyncRpc } from "@opencode/schema/jabisu-sync"
import type { Workroom } from "./workrooms"

// 자비수 (명상's decision, 2026-12-10): with a 자비수 account keeping conversations, the 작업실 list tells apart what the
// account keeps, which other PCs show too, from what is on this PC only. Keeping is decided per conversation, so one
// 작업실 holds both; the list marks each conversation and can show one kind at a time.

/** Where a conversation is: kept in the account, waiting for the person's answer, or on this PC only. */
export type Where = "kept" | "held" | "here"

/** What the list shows: every conversation, the ones the account keeps, or the ones on this PC only. */
export type Showing = "all" | "kept" | "here"

/** Reads the 자비수 account plugin's marks; a conversation it does not name is on this PC only. */
export function whereBy(marks: Pick<JabisuSyncRpc.Marks, "kept" | "held">) {
  const kept = new Set(marks.kept)
  const held = new Set(marks.held)

  return (sessionID: string): Where => (kept.has(sessionID) ? "kept" : held.has(sessionID) ? "held" : "here")
}

/**
 * The rooms as one kind of conversation shows them. A conversation waiting for the person's answer is still on this
 * PC only. Under 「내 클라우드」 or 「이 PC만」 a room with no such conversation is left out, so nothing reads as empty.
 * What is on screen always shows, whatever its kind: a conversation just started is not kept yet, and it must not
 * drop out of the list the person is looking at.
 */
export function showWorkrooms<P>(
  rooms: readonly Workroom<P>[],
  showing: Showing,
  where: (sessionID: string) => Where,
  screen: {
    /** The conversation on screen. */
    readonly session?: string
    /** Whether the tab on screen is in this room, a new conversation not sent yet included. */
    readonly room: (room: Workroom<P>) => boolean
  },
): readonly Workroom<P>[] {
  if (showing === "all") return rooms

  return rooms.flatMap((room) => {
    const sessions = room.sessions.filter(
      (session) => session.id === screen.session || (where(session.id) === "kept") === (showing === "kept"),
    )

    return sessions.length > 0 || screen.room(room) ? [{ ...room, sessions }] : []
  })
}
