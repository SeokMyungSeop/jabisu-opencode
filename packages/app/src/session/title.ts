import type { SessionInfo } from "@opencode/client/promise"
import { displayLabel, isFallbackTitle } from "@opencode/util/session-title-fallback"

const pattern = /^(New session|Child session) - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

/** A conversation's name in a list. `untitled` names one the AI has not named yet, in the app's language. */
export function sessionLabel(session: Pick<SessionInfo, "title" | "parentID">, untitled?: string) {
  if (untitled && !session.parentID && (!session.title || isFallbackTitle(session.title))) return untitled

  return displayLabel(session)
}

export function sessionTitle(title?: string) {
  if (!title) return title
  const match = title.match(pattern)

  return match?.[1] ?? title
}
