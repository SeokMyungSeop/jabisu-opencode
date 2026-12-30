import { expect } from "bun:test"
import { FSUtil } from "@opencode/util/fs-util"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { ReadCopy } from "@opencode/core/tool/read-copy"
import { type Duration, Effect } from "effect"
import { TestClock } from "effect/testing"
import fs from "fs/promises"
import path from "path"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const it = testEffect(LayerNode.compile(FSUtil.node))

it.live("keeps a document's text for programs in a folder of its conversation under a plain name, once", () =>
  Effect.gen(function* () {
    const folder = path.join((yield* tmpdirScoped()).path, "documents")
    const keep = ReadCopy.keep(yield* FSUtil.Service, folder)

    const file = (yield* keep("ses_one", "가나다\n1,234건"))!
    expect(path.relative(folder, file)).toMatch(/^chat-[0-9a-f]{8}[\\/][0-9a-f]{8}\.txt$/)
    expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe("\ufeff가나다\n1,234건")
    expect(yield* keep("ses_one", "가나다\n1,234건")).toBe(file)
    // What another conversation reads is not there to be taken for it.
    const other = (yield* keep("ses_two", "라마바"))!
    expect(yield* Effect.promise(() => fs.readdir(path.dirname(file)))).toEqual([path.basename(file)])
    expect(yield* Effect.promise(() => fs.readdir(path.dirname(other)))).toEqual([path.basename(other)])
  }),
)

it.live("counts the day of a text from when it was last told of, and leaves it as it is", () =>
  Effect.gen(function* () {
    const folder = path.join((yield* tmpdirScoped()).path, "documents")
    const keep = ReadCopy.keep(yield* FSUtil.Service, folder)
    const file = (yield* keep("a document", "가나다"))!
    const [before, yesterday] = [Date.now(), new Date(Date.now() - 25 * 60 * 60 * 1000)]
    yield* Effect.promise(() => fs.utimes(file, yesterday, yesterday))
    yield* keep("a document", "가나다")
    expect((yield* Effect.promise(() => fs.stat(file))).mtimeMs).toBeGreaterThan(before - 60_000)

    // One that broke off as it was written, or was changed since, is made whole.
    for (const changed of ["가", "\ufeff가나라"]) {
      yield* Effect.promise(() => fs.writeFile(file, changed))
      yield* keep("a document", "가나다")
      expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe("\ufeff가나다")
    }
  }),
)

it.effect("lets go of a text after a day though no other document is read, and of nothing else", () =>
  Effect.gen(function* () {
    const folder = path.join((yield* tmpdirScoped()).path, "documents")
    const files = yield* FSUtil.Service
    const keep = ReadCopy.keep(files, folder)
    const [old, fresh] = [(yield* keep("ses_one", "가나다"))!, (yield* keep("ses_two", "라마바"))!]
    // As they were named before each conversation had its folder.
    const [before, today] = ["어제", "오늘"].map((name) => path.join(folder, `${name}.hwpx-${path.basename(old)}`))
    const others = ["남의 것.txt", "보고서-20261230.txt", path.join("chat-20261230", "내 메모.txt")].map((name) =>
      path.join(folder, name),
    )
    const now = Date.now()
    yield* TestClock.setTime(now)
    yield* Effect.promise(async () => {
      for (const file of [before, today]) await fs.copyFile(old, file)
      await fs.mkdir(path.dirname(others[2]))
      for (const file of others) await fs.writeFile(file, "그대로")
      const yesterday = new Date(now - 25 * 60 * 60 * 1000)
      for (const file of [old, before, ...others]) await fs.utimes(file, yesterday, yesterday)
    })
    const names = Effect.promise(() => fs.readdir(folder, { recursive: true }).then((found) => found.toSorted()))
    /** Lets the clock go on, by steps the look at the folder keeps up with, until only these are left. */
    const left = (step: Duration.Input, ...expected: string[]) =>
      Effect.gen(function* () {
        const wanted = [...new Set(expected.flatMap((file) => [file, path.dirname(file)]))]
          .filter((file) => file !== folder)
          .map((file) => path.relative(folder, file))
          .toSorted()
        for (let tries = 0; tries < 500 && (yield* names).length > wanted.length; tries++) {
          yield* TestClock.adjust(step)
          yield* Effect.promise(() => Bun.sleep(5))
        }
        expect(yield* names).toEqual(wanted)
      })

    // One an earlier engine left goes when this one starts, and the rest as their day is over.
    yield* Effect.forkScoped(ReadCopy.sweep(files, folder), { startImmediately: true })
    yield* left(0, fresh, today, ...others)
    yield* TestClock.adjust("23 hours")
    yield* left(0, fresh, today, ...others)
    yield* left("1 hour", ...others)
  }),
)

it.live("goes on without the text when it cannot be written", () =>
  Effect.gen(function* () {
    const folder = path.join((yield* tmpdirScoped()).path, "documents")
    yield* Effect.promise(() => fs.writeFile(folder, "a file where the folder would be"))
    const keep = ReadCopy.keep(yield* FSUtil.Service, folder)
    expect(yield* keep("ses_one", "가나다")).toBeUndefined()
  }),
)
