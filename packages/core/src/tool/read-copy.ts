export * as ReadCopy from "./read-copy.js"

import type { FSUtil } from "@opencode/util/fs-util"
import type { Global } from "@opencode/util/global"
import { Hash } from "@opencode/util/hash"
import { Clock, Effect, Option } from "effect"
import path from "path"

// A long document's text as a file of its own. A model that is asked to count or add up what a Hangul document says would
// otherwise take the document apart with a program it writes for that, or count by eye and be wrong.

/** How long a text stays. */
const KEPT = 24 * 60 * 60 * 1000

export const folder = (global: Pick<Global.Interface, "tmp">) => path.join(global.tmp, "documents")

/**
 * Lets go of the texts older than a day for as long as the engine runs, also of those an earlier one left. A 작업실 is
 * closed after an hour without a word, so none of them can see to it.
 */
export const sweep = Effect.fn("ReadCopy.sweep")(function* (fs: FSUtil.Interface, folder: string) {
  yield* Effect.gen(function* () {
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
  }).pipe(Effect.andThen(Effect.sleep("1 hour")), Effect.forever)
})

/** Where a document's text is from then on, one file however often it is read; nothing when it could not be written. */
export const keep = (fs: FSUtil.Interface, folder: string) =>
  Effect.fn("ReadCopy.keep")(
    function* (document: string, text: string) {
      // What a command line would take for something else is left out of the name.
      const name = path.basename(document).replace(/[^\p{L}\p{N}._-]+/gu, "_")
      const file = path.join(folder, `${name.slice(-60)}-${Hash.fast(text).slice(0, 8)}.txt`)
      // Windows PowerShell reads a file as UTF-8 only by this mark.
      yield* fs.writeWithDirs(file, `\ufeff${text}`)
      return file
    },
    Effect.orElseSucceed(() => undefined),
  )
