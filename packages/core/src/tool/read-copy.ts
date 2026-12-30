export * as ReadCopy from "./read-copy.js"

import type { FSUtil } from "@opencode/util/fs-util"
import { Hash } from "@opencode/util/hash"
import { Clock, Effect, Option } from "effect"
import path from "path"

// A long document's text as a file of its own. A model that is asked to count or add up what a Hangul document says would
// otherwise take the document apart with a program it writes for that, or count by eye and be wrong.

/** How long a text stays. */
const KEPT = 24 * 60 * 60 * 1000

/** Keeps texts in a folder, one file however often the same is read, and lets go of those older than a day. */
export const open = Effect.fn("ReadCopy.open")(function* (fs: FSUtil.Interface, folder: string) {
  const sweep = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const names = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => []))
    yield* Effect.forEach(
      names.filter((name) => /-[0-9a-f]{8}\.txt$/.test(name)),
      (name) =>
        Effect.gen(function* () {
          const file = path.join(folder, name)
          const { mtime } = yield* fs.stat(file)
          if (Option.isSome(mtime) && now - mtime.value.getTime() > KEPT) yield* fs.remove(file)
        }).pipe(Effect.ignore),
      { concurrency: 8, discard: true },
    )
  })
  yield* sweep

  /** Where a document's text is from then on, or nothing when it could not be written. */
  const keep = Effect.fn("ReadCopy.keep")(
    function* (document: string, text: string) {
      yield* sweep
      // What a command line would take for something else is left out of the name.
      const name = path.basename(document).replace(/[^\p{L}\p{N}._-]+/gu, "_")
      const file = path.join(folder, `${name.slice(-60)}-${Hash.fast(text).slice(0, 8)}.txt`)
      // Windows PowerShell reads a file as UTF-8 only by this mark.
      yield* fs.writeWithDirs(file, `\ufeff${text}`)
      return file
    },
    Effect.orElseSucceed(() => undefined),
  )

  return { keep }
})
