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

it.live("keeps a document's text for programs under a plain name, once", () =>
  Effect.gen(function* () {
    const folder = path.join((yield* tmpdirScoped()).path, "documents")
    const keep = ReadCopy.keep(yield* FSUtil.Service, folder)

    const file = (yield* keep("C:/작업실/상담 대장(최종) 'A'&$x.hwpx", "가나다\n1,234건"))!
    expect(path.basename(file)).toMatch(/^상담_대장_최종_A_x\.hwpx-[0-9a-f]{8}\.txt$/)
    expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe("\ufeff가나다\n1,234건")
    expect(yield* keep("C:/작업실/상담 대장(최종) 'A'&$x.hwpx", "가나다\n1,234건")).toBe(file)
    const long = (yield* keep(`${"긴".repeat(200)}.docx`, "라마바"))!
    expect(path.basename(long).length).toBeLessThan(80)
  }),
)

it.effect("lets go of a text after a day though no other document is read, and of nothing else", () =>
  Effect.gen(function* () {
    const folder = path.join((yield* tmpdirScoped()).path, "documents")
    const files = yield* FSUtil.Service
    const keep = ReadCopy.keep(files, folder)
    const [old, fresh] = [(yield* keep("어제.hwpx", "가나다"))!, (yield* keep("오늘.hwpx", "라마바"))!]
    const other = path.join(folder, "남의 것.txt")
    const now = Date.now()
    yield* TestClock.setTime(now)
    yield* Effect.promise(async () => {
      await fs.writeFile(other, "그대로")
      const before = new Date(now - 25 * 60 * 60 * 1000)
      for (const file of [old, other]) await fs.utimes(file, before, before)
    })
    const names = Effect.promise(() => fs.readdir(folder).then((found) => found.toSorted()))
    /** Lets the clock go on, by steps the look at the folder keeps up with, until only these are left. */
    const left = (step: Duration.Input, ...expected: string[]) =>
      Effect.gen(function* () {
        for (let tries = 0; tries < 500 && (yield* names).length > expected.length; tries++) {
          yield* TestClock.adjust(step)
          yield* Effect.promise(() => Bun.sleep(5))
        }
        expect(yield* names).toEqual(expected.map((file) => path.basename(file)).toSorted())
      })

    // One an earlier engine left goes when this one starts, and the rest as their day is over.
    yield* Effect.forkScoped(ReadCopy.sweep(files, folder), { startImmediately: true })
    yield* left(0, fresh, other)
    yield* TestClock.adjust("23 hours")
    yield* left(0, fresh, other)
    yield* left("1 hour", other)
  }),
)

it.live("goes on without the text when it cannot be written", () =>
  Effect.gen(function* () {
    const folder = path.join((yield* tmpdirScoped()).path, "documents")
    yield* Effect.promise(() => fs.writeFile(folder, "a file where the folder would be"))
    const keep = ReadCopy.keep(yield* FSUtil.Service, folder)
    expect(yield* keep("보고서.hwpx", "가나다")).toBeUndefined()
  }),
)
