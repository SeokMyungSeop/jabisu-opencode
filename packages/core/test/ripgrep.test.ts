import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect, Exit } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Location } from "@opencode/core/location"
import { Ripgrep } from "@opencode/core/ripgrep"
import { RelativePath } from "@opencode/core/schema"
import { tmpdir, tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { tempLocationLayer } from "./fixture/location"

const it = testEffect(AppNodeBuilder.build(Ripgrep.node, [Location.node.replace(tempLocationLayer)]))

describe("Ripgrep", () => {
  for (const hidden of [undefined, false, true]) {
    for (const limit of hidden ? [10] : [1, 10]) {
      it.live(`glob honors hidden=${hidden} before limit=${limit}`, () =>
        Effect.gen(function* () {
          const tmp = yield* tmpdirScoped()
          yield* Effect.promise(() =>
            Promise.all(
              ["src/visible.ts", ".hidden.ts", "src/.hidden.ts", ".hidden/nested.ts", ".git/config.ts"].map((file) =>
                Bun.write(path.join(tmp.path, file), "needle\n"),
              ),
            ),
          )
          const ripgrep = yield* Ripgrep.Service
          const files = yield* ripgrep.glob({
            cwd: tmp.path,
            pattern: "**/*.ts",
            limit,
            ...(hidden === undefined ? {} : { hidden }),
          })

          expect(files.map((item) => item.path).sort()).toEqual(
            (hidden ? [".hidden.ts", ".hidden/nested.ts", "src/.hidden.ts", "src/visible.ts"] : ["src/visible.ts"]).map(
              (file) => RelativePath.make(file),
            ),
          )
        }),
      )
    }
  }

  it.live("globs files as an array", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, "src")))
          yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, "src", "match.ts"), "needle\n"))

          const ripgrep = yield* Ripgrep.Service
          const result = yield* ripgrep.glob({ cwd: tmp.path, pattern: "**/*.ts", limit: 10 })
          expect(result.map((item) => item.path)).toEqual([RelativePath.make("src/match.ts")])
        }),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("greps files with include filtering", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, "src")))
          yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, "src", "match.ts"), "needle\n"))
          yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, "src", "skip.txt"), "needle\n"))

          const ripgrep = yield* Ripgrep.Service
          const result = yield* ripgrep.grep({
            cwd: tmp.path,
            pattern: "needle",
            include: "*.ts",
            limit: 10,
          })
          expect(result).toHaveLength(1)
          expect(result[0]?.entry.path).toBe(RelativePath.make("src/match.ts"))
          expect(result[0]?.submatches[0]?.text).toBe("needle")
        }),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("searches on past a file of code page 949, and gives its lines as they read", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      // 「총무과,1200」 as an older Excel saves it.
      const line = Buffer.from([0xc3, 0xd1, 0xb9, 0xab, 0xb0, 0xfa, 0x2c, 0x31, 0x32, 0x30, 0x30, 0x0a])
      yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, "a.csv"), line))
      yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, "b.csv"), "총무과,1200\n"))

      const ripgrep = yield* Ripgrep.Service
      const result = yield* ripgrep.grep({ cwd: tmp.path, pattern: "1200", limit: 10 })
      expect(result.map((item) => item.text.trim())).toEqual(["총무과,1200", "총무과,1200"])
    }),
  )

  it.live("finds Korean in files of code page 949 too, each line once, and takes no other file for one", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      // 「담당,전화」, 「총무과,1200」 and 「끝 A-1」 as an older Excel saves them.
      const old = Buffer.from("b4e3b4e72cc0fcc8ad0d0ac3d1b9abb0fa2c313230300d0ab3a120412d310d0a", "hex")
      const text = "담당,전화\r\n총무과,1200\r\n끝 A-1\r\n"
      const numbers = Buffer.from("7,7\r\n".repeat(60_000))
      const write = (name: string, content: Uint8Array | string) =>
        Effect.promise(() => Bun.write(path.join(tmp.path, name), content))
      yield* write("old.csv", old)
      yield* write("folder/old.txt", old)
      yield* write("late.csv", Buffer.concat([numbers, old]))
      yield* write("new.csv", text)
      yield* write("wide.txt", Buffer.from(`\ufeff${text}`, "utf16le"))
      yield* write("english.txt", "It’s — “quoted” … café\n総務課 予算\n")
      yield* write("data.bin", Buffer.concat([old, Buffer.from([0, 1])]))

      const ripgrep = yield* Ripgrep.Service
      const grep = (input: Omit<Ripgrep.GrepInput, "cwd" | "limit"> & { limit?: number }) =>
        ripgrep
          .grep({ cwd: tmp.path, limit: 100, ...input })
          .pipe(
            Effect.map((found) =>
              found
                .map((item) => `${item.entry.path}:${item.line} ${item.submatches.map((match) => match.text)}`)
                .sort(),
            ),
          )
      const everywhere = (line: number, said: string) => [
        `folder/old.txt:${line} ${said}`,
        `late.csv:${60_000 + line} ${said}`,
        ...["new.csv", "old.csv", "wide.txt"].map((name) => `${name}:${line} ${said}`),
      ]

      expect(yield* grep({ pattern: "총무과" })).toEqual(everywhere(2, "총무과"))
      expect(yield* grep({ pattern: "^총.과,\\d+" })).toEqual(everywhere(2, "총무과,1200"))
      expect(yield* grep({ pattern: "담당,전화", literal: true })).toEqual(everywhere(1, "담당,전화"))
      expect(yield* grep({ pattern: "끝 a-1", caseSensitive: false })).toEqual(everywhere(3, "끝 A-1"))
      // Read as code page 949, the marks and the Hanja of the English file have Hangul among them.
      expect(yield* grep({ pattern: "[가-힣]{2,}", include: "*.txt" })).toEqual([
        "folder/old.txt:1 담당,전화",
        "folder/old.txt:2 총무과",
        "wide.txt:1 담당,전화",
        "wide.txt:2 총무과",
      ])
      // The digits alone are found in either way.
      expect(yield* grep({ pattern: "담당|1200" })).toEqual([...everywhere(1, "담당"), ...everywhere(2, "1200")].sort())
      expect(yield* grep({ pattern: "총무과", file: "old.csv" })).toEqual(["old.csv:2 총무과"])
      expect(yield* grep({ pattern: "담당|1200", limit: 9 })).toHaveLength(9)
      expect(Exit.isFailure(yield* Effect.exit(grep({ pattern: "총무과", signal: AbortSignal.abort() })))).toBe(true)
    }),
  )

  it.live("keeps ignored files out of catch-all find results", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, "node_modules", "pkg"), { recursive: true }))
          yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, "src")))
          yield* Effect.promise(() => Bun.$`git init -q ${tmp.path}`)
          yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, ".gitignore"), "node_modules/\n"))
          yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, "node_modules", "pkg", "index.js"), "ignored\n"))
          yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, "src", "index.js"), "included\n"))

          const ripgrep = yield* Ripgrep.Service
          const files = yield* ripgrep.find({ cwd: tmp.path, pattern: "*", limit: 10 })
          expect(files.map((item) => item.path)).toContain(RelativePath.make("src/index.js"))
          expect(files.map((item) => item.path)).not.toContain(RelativePath.make("node_modules/pkg/index.js"))
        }),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("never includes git metadata", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, ".opencode")))
          yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, ".opencode", "config"), "needle\n"))
          yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, ".git")))
          yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, ".git", "config"), "needle\n"))
          const ripgrep = yield* Ripgrep.Service

          const files = yield* ripgrep.find({ cwd: tmp.path, pattern: "**/*", limit: 10 })
          expect(files.map((item) => item.path)).toContain(RelativePath.make(".opencode/config"))
          expect(files.map((item) => item.path)).not.toContain(RelativePath.make(".git/config"))

          const observed: string[] = []
          const limited = yield* ripgrep.find({
            cwd: tmp.path,
            pattern: "**/*",
            limit: 1,
            onEntry: (entry) => Effect.sync(() => observed.push(entry.path)),
          })
          expect(observed).toEqual(limited.map((item) => item.path))

          const matches = yield* ripgrep.grep({ cwd: tmp.path, pattern: "needle", include: "config", limit: 10 })
          expect(matches.map((item) => item.entry.path)).toContain(RelativePath.make(".opencode/config"))
          expect(matches.map((item) => item.entry.path)).not.toContain(RelativePath.make(".git/config"))
        }),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("excludes protected directory trees from catch-all find results", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, "Pictures")))
          yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, "Pictures", "private.jpg"), "private\n"))
          yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, "visible.txt"), "visible\n"))

          const ripgrep = yield* Ripgrep.Service
          const files = yield* ripgrep.find({
            cwd: tmp.path,
            pattern: "*",
            limit: 10,
            exclude: ["Pictures/**"],
          })

          expect(files.map((item) => item.path)).toContain(RelativePath.make("visible.txt"))
          expect(files.map((item) => item.path)).not.toContain(RelativePath.make("Pictures/private.jpg"))
        }),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("returns a bounded preview for matches on oversized lines", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            fs.writeFile(path.join(tmp.path, "generated.ts"), `Cloudflare${"x".repeat(70 * 1024)}\n`),
          )

          const ripgrep = yield* Ripgrep.Service
          const matches = yield* ripgrep.grep({
            cwd: tmp.path,
            pattern: "Cloudflare",
            limit: 10,
          })

          expect(matches).toHaveLength(1)
          expect(matches[0]?.entry.path).toBe(RelativePath.make("generated.ts"))
          expect(matches[0]?.text).toHaveLength(2_003)
          expect(matches[0]?.text.endsWith("...")).toBe(true)
          expect(matches[0]?.submatches).toEqual([{ text: "Cloudflare", start: 0, end: 10 }])
        }),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )
})
