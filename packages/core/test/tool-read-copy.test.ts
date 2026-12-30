import { expect } from "bun:test"
import { FSUtil } from "@opencode/util/fs-util"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { ReadCopy } from "@opencode/core/tool/read-copy"
import { Effect } from "effect"
import fs from "fs/promises"
import path from "path"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const it = testEffect(LayerNode.compile(FSUtil.node))

it.live("keeps a document's text for programs under a plain name, once, and for a day", () =>
  Effect.gen(function* () {
    const folder = path.join((yield* tmpdirScoped()).path, "documents")
    const files = yield* FSUtil.Service
    const { keep } = yield* ReadCopy.open(files, folder)

    const file = (yield* keep("C:/작업실/상담 대장(최종) 'A'&$x.hwpx", "가나다\n1,234건"))!
    expect(path.basename(file)).toMatch(/^상담_대장_최종_A_x\.hwpx-[0-9a-f]{8}\.txt$/)
    expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe("\ufeff가나다\n1,234건")
    expect(yield* keep("C:/작업실/상담 대장(최종) 'A'&$x.hwpx", "가나다\n1,234건")).toBe(file)
    const long = (yield* keep(`${"긴".repeat(200)}.docx`, "라마바"))!
    expect(path.basename(long).length).toBeLessThan(80)

    // Another program's file in the folder is not touched, however old.
    const other = path.join(folder, "남의 것.txt")
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
    yield* Effect.promise(async () => {
      await fs.writeFile(other, "그대로")
      await fs.utimes(other, old, old)
      await fs.utimes(file, old, old)
    })
    yield* keep("새 문서.pdf", "사아자")
    const left = yield* Effect.promise(() => fs.readdir(folder))
    expect(left).toContain("남의 것.txt")
    expect(left).toContain(path.basename(long))
    expect(left).not.toContain(path.basename(file))

    // Those left by the last time 자비수 ran go when it starts.
    yield* Effect.promise(() => fs.utimes(long, old, old))
    yield* ReadCopy.open(files, folder)
    expect(yield* Effect.promise(() => fs.readdir(folder))).not.toContain(path.basename(long))
  }),
)

it.live("goes on without the text when it cannot be written", () =>
  Effect.gen(function* () {
    const folder = path.join((yield* tmpdirScoped()).path, "documents")
    yield* Effect.promise(() => fs.writeFile(folder, "a file where the folder would be"))
    const { keep } = yield* ReadCopy.open(yield* FSUtil.Service, folder)
    expect(yield* keep("보고서.hwpx", "가나다")).toBeUndefined()
  }),
)
