import type { JabisuSyncRpc } from "@opencode/schema/jabisu-sync"

// What the 「내 클라우드로 이동」 dialog lets the person pick and what 「승인」 sends (명상, 2026-12-14).

/** The picked conversations with the reasons the dialog showed for each (only those are let through), and the rest. */
export type MoveChoice = {
  readonly upload: readonly JabisuSyncRpc.Move["upload"][number][]
  readonly here: readonly string[]
}

/** Whether the person may pick a conversation: not one empty, already moved, or one that never leaves this PC. */
export function choosable(item: JabisuSyncRpc.Looked) {
  return item.verdict !== "empty" && item.verdict !== "kept" && item.upload !== "no"
}

/** What 「승인」 sends: the picked conversations go up, the other pickable ones stay on this PC only. */
export function choiceOf(items: readonly JabisuSyncRpc.Looked[], picked: ReadonlySet<string>): MoveChoice {
  const upload: JabisuSyncRpc.Move["upload"][number][] = []
  const here: string[] = []

  for (const item of items) {
    if (!choosable(item)) continue

    if (picked.has(item.id)) upload.push({ id: item.id, reasons: item.reasons })
    else here.push(item.id)
  }

  return { upload, here }
}

/** Picked at first: only what showed nothing to check. */
export function firstPicks(items: readonly JabisuSyncRpc.Looked[]) {
  return new Set(items.flatMap((item) => (item.verdict === "ok" ? [item.id] : [])))
}
