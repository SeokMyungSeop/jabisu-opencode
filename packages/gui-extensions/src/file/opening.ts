import type { ArtifactKind } from "@opencode/util/artifact"
import type { FileViewer } from "./contract"

/** The viewer that opens a file, with its bytes, or why none does when one of them said. */
export type Opening = { readonly viewer?: FileViewer; readonly bytes?: Uint8Array; readonly reason?: string }

/**
 * The viewer that opens a file of a kind, with bytes of its own as it may move them away, or why none does. The ones in
 * `failed` could not open this file before.
 */
export function openingViewer(input: {
  readonly viewers: readonly FileViewer[]
  readonly kind: ArtifactKind
  readonly failed: readonly FileViewer[]
  bytes(): Uint8Array
}): Opening {
  const [viewer, ...rest] = input.viewers
    .filter((item) => item.kinds.includes(input.kind) && !input.failed.includes(item))
    // Extensions add theirs in no set order.
    .toSorted((a, b) => Number(a.fallback ?? false) - Number(b.fallback ?? false))

  if (!viewer) return {}

  const bytes = input.bytes()
  const reason = viewer.problem?.(bytes)

  if (reason === undefined) return { viewer, bytes }

  // What the last one says is what the person reads.
  return { reason, ...openingViewer({ ...input, viewers: rest }) }
}
