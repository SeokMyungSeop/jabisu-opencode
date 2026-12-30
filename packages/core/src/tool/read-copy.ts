export * as ReadCopy from "./read-copy.js"

import type { FSUtil } from "@opencode/util/fs-util"
import type { Global } from "@opencode/util/global"
import { Hash } from "@opencode/util/hash"
import { Clock, Effect, Option } from "effect"
import { rmdir } from "node:fs/promises"
import path from "path"

// A long document's text as a file of its own. A model that is asked to count or add up what a Hangul document says would
// otherwise take the document apart with a program it writes for that, or count by eye and be wrong.

/** How long a text stays. */
const KEPT = 24 * 60 * 60 * 1000

export const folder = (global: Pick<Global.Interface, "tmp">) => path.join(global.tmp, "documents")

const mark = (text: string) => Hash.fast(text).slice(0, 8)

/**
 * Lets go of the texts older than a day for as long as the engine runs, also of those an earlier one left. A 작업실 is
 * closed after an hour without a word, so none of them can see to it.
 */
export const sweep = Effect.fn("ReadCopy.sweep")(function* (fs: FSUtil.Interface, folder: string) {
  const names = (folder: string) => fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => []))
  yield* Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const old = (file: string) =>
      fs.stat(file).pipe(Effect.map(({ mtime }) => Option.isSome(mtime) && now - mtime.value.getTime() > KEPT))
    yield* Effect.forEach(
      yield* names(folder),
      (name) =>
        Effect.gen(function* () {
          const place = path.join(folder, name)
          if (/^chat-[0-9a-f]{8}$/.test(name)) {
            for (const text of (yield* names(place)).filter((name) => /^[0-9a-f]{8}\.txt$/.test(name))) {
              const file = path.join(place, text)
              if (yield* old(file)) yield* fs.remove(file)
            }
            // This does nothing while anything is left there.
            yield* Effect.tryPromise(() => rmdir(place))
            return
          }
          // They once stood here together, each named for its document and what it says. The end of a name may as well be
          // a date, so only one that says what it is named for is ours.
          const said = /-([0-9a-f]{8})\.txt$/.exec(name)?.[1]
          if (!said || !(yield* old(place))) return
          if (mark(yield* fs.readFileString(place)) === said) yield* fs.remove(place)
        }).pipe(Effect.ignore),
      { concurrency: 8, discard: true },
    )
  }).pipe(Effect.andThen(Effect.sleep("1 hour")), Effect.forever)
})

/**
 * Where a document's text is from then on, one file however often it is read; nothing when it could not be written. Each
 * owner, which is a conversation or a document, has a folder of its own, for a model that lost the name takes what it
 * finds there, and the name is of plain letters, for those of a Korean one break in a script that Windows PowerShell
 * reads.
 */
export const keep = (fs: FSUtil.Interface, folder: string) =>
  Effect.fn("ReadCopy.keep")(
    function* (owner: string, text: string) {
      const file = path.join(folder, `chat-${mark(owner)}`, `${mark(text)}.txt`)
      // Windows PowerShell reads a file as UTF-8 only by this mark.
      const bytes = Buffer.from(`\ufeff${text}`)
      const there = yield* fs.readFile(file).pipe(Effect.orElseSucceed(() => undefined))
      // A program of another conversation may be going through it just now, so it is not written anew.
      if (there && bytes.equals(there)) {
        const now = new Date(yield* Clock.currentTimeMillis)
        yield* fs.utimes(file, now, now)
        return file
      }
      yield* fs.writeWithDirs(file, bytes)
      return file
    },
    Effect.orElseSucceed(() => undefined),
  )

/** What the read tool begins with when a model is to look at a PDF itself. */
export const READ = "PDF read successfully"

/** Where a text is, with what a program needs to know to read it. */
export const told = (file: string) => `${file} (UTF-8 with a byte order mark: encoding="utf-8-sig" in Python)`

/** Tells a model that sees a PDF itself of its text beside it, which is what there is to count in. */
export const beside = (file: string) =>
  `Its text is also in ${told(file)}. When asked to count, add up or compare what it says, go through that file with a program at once, before counting any of it by eye. For all else look at the PDF itself: scans, ticks, charts and the lines of tables are not in that file.`
