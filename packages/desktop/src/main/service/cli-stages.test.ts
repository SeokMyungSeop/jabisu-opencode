import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, Layer } from "effect"

import { cleanStages, stageCli } from "./cli-stages"

describe("cleanStages", () => {
  test.each([
    { name: "upgrade", staged: ["2.0.18", "2.0.19", "2.0.20"], current: "2.0.20" },
    { name: "downgrade", staged: ["2.0.18", "2.0.19", "2.0.20"], current: "2.0.18" },
    { name: "prerelease", staged: ["2.0.20", "2.1.0-beta.1", "local"], current: "2.1.0-beta.1" },
    { name: "only current", staged: ["2.0.20"], current: "2.0.20" },
  ])("keeps only the current staged CLI after $name", async (input) => {
    const root = mkdtempSync(path.join(tmpdir(), "opencode-cli-stages-"))

    try {
      input.staged.forEach((version) => {
        mkdirSync(path.join(root, version))
        writeFileSync(path.join(root, version, "opencode-cli"), version)
      })
      writeFileSync(path.join(root, "unrelated"), "")

      await Effect.runPromise(
        cleanStages(path.join(root, input.current, "opencode-cli")).pipe(
          Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
        ),
      )

      expect(readdirSync(root).sort()).toEqual([input.current, "unrelated"])
      expect(readdirSync(path.join(root, input.current))).toEqual(["opencode-cli"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("stageCli", () => {
  const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)

  const setup = () => {
    const directory = mkdtempSync(path.join(tmpdir(), "opencode-cli-stage-"))
    const source = path.join(directory, "opencode-cli.exe")
    const root = path.join(directory, "cli")

    return {
      root,
      // Both contents have the same length, as two builds of one version can.
      install: (content: string, day: number) => {
        writeFileSync(source, content)
        utimesSync(source, new Date(2026, 11, day), new Date(2026, 11, day))
      },
      stage: (version = "1.6.2") =>
        Effect.runPromise(stageCli({ source, root, version, arch: "x64" }).pipe(Effect.provide(platform))),
      [Symbol.dispose]: () => rmSync(directory, { recursive: true, force: true }),
    }
  }

  test("reuses its copy until the installed file changes", async () => {
    using app = setup()
    app.install("first", 26)
    const first = await app.stage()
    expect(first).toMatchObject({ copied: true, replaces: false })
    expect(await app.stage()).toEqual({ ...first, copied: false })
  })

  test("copies a new file of the same version and says the old one may still run", async () => {
    using app = setup()
    app.install("first", 26)
    const first = await app.stage()
    app.install("again", 27)
    const second = await app.stage()
    expect(second).toMatchObject({ copied: true, replaces: true })
    expect(second.path).not.toBe(first.path)
    expect(readFileSync(second.path, "utf8")).toBe("again")
    // Only the start that made the copy stops the old service, so a later start leaves the new one working.
    expect(await app.stage()).toEqual({ path: second.path, copied: false, replaces: false })
    await Effect.runPromise(cleanStages(second.path).pipe(Effect.provide(platform)))
    expect(readdirSync(app.root)).toEqual([path.basename(path.dirname(second.path))])
  })

  test("knows the copy an earlier 자비수 named only after its version, and leaves other versions to theirs", async () => {
    using app = setup()
    app.install("first", 26)
    mkdirSync(path.join(app.root, "1.6.1-x64"), { recursive: true })
    mkdirSync(path.join(app.root, "1.6.2-1-x64"))
    expect(await app.stage()).toMatchObject({ copied: true, replaces: false })
    app.install("again", 27)
    mkdirSync(path.join(app.root, "1.6.3-x64"))
    expect(await app.stage("1.6.3")).toMatchObject({ copied: true, replaces: true })
  })
})
