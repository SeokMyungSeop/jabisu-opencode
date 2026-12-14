import type { JabisuSyncRpc } from "@opencode/schema/jabisu-sync"

// What the 「내 클라우드로 이동」 dialog lets the person pick and what 「승인」 sends (명상, 2026-12-14).

export type MoveChoice = { readonly upload: readonly string[]; readonly here: readonly string[] }

/** Whether the person may pick a conversation: not one empty, already moved, or one that never leaves this PC. */
export function choosable(item: JabisuSyncRpc.Looked) {
  return item.verdict !== "empty" && item.verdict !== "kept" && item.upload !== "no"
}

/** What 「승인」 sends: the picked conversations go up, the other pickable ones stay on this PC only. */
export function choiceOf(items: readonly JabisuSyncRpc.Looked[], picked: ReadonlySet<string>): MoveChoice {
  const upload: string[] = []
  const here: string[] = []

  for (const item of items) if (choosable(item)) (picked.has(item.id) ? upload : here).push(item.id)

  return { upload, here }
}

/** Picked at first: only what showed nothing to check. */
export function firstPicks(items: readonly JabisuSyncRpc.Looked[]) {
  return new Set(items.flatMap((item) => (item.verdict === "ok" ? [item.id] : [])))
}
