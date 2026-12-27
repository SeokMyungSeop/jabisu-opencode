import { Schema } from "effect"

// 자비수 (명상's decision, 2026-12-10): automatic compaction stays on, and near 70% of the window a conversation asks
// once whether to tidy it now, saying what that gains and what it costs. The engine still compacts by itself near
// 85%, so not answering loses nothing. The share is of what the model takes in (its input limit where it has one),
// the size the engine compacts against.

/** Whether long conversations ask at all; the person turns it off with 「다시 묻지 않기」 or in settings. */
export const TidyPrefs = Schema.Struct({ off: Schema.optional(Schema.Boolean) })

/** A conversation the person has answered does not ask again. */
export const TidyAnswer = Schema.Struct({ answered: Schema.optional(Schema.Boolean) })

/** The share of the window, in percent, from which the conversation asks. */
export const ASK_FROM = 70

// The engine keeps this many tokens free for the reply and the summary (`RESERVE_MIN` in the engine's compaction), so a
// small window is tidied well before 85%.
const RESERVE = 16_000
/** How long before the engine tidies by itself a small window asks, in percent of it. */
const AHEAD = 10

/** The share from which a conversation asks on a model that takes in `room` tokens: always before the engine acts. */
export function askFrom(room: number | undefined) {
  if (!room || room < 2 * RESERVE) return ASK_FROM

  return Math.min(ASK_FROM, Math.floor((1 - RESERVE / room) * 100) - AHEAD)
}

/** Whether the conversation asks now. `answered` is undefined while the conversation's own record still loads. */
export function asks(input: {
  /** The share in use of what the model takes in, in percent; null or undefined while it is not known. */
  usage: number | null | undefined
  /** How many tokens the model takes in, where it is known. */
  room?: number
  off: boolean
  answered: boolean | undefined
  /** A worker's conversation, which the person does not write in. */
  child: boolean
  /** A compaction is waiting or running. */
  tidying: boolean
}) {
  if (input.off || input.child || input.tidying) return false

  if (input.answered !== false) return false

  return (input.usage ?? 0) >= askFrom(input.room)
}
