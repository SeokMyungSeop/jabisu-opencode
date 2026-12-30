import { describe, expect, test } from "bun:test"
import { chmod, stat, writeFile } from "node:fs/promises"
import path from "path"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { Database } from "@opencode/core/database/database"
import { Global } from "@opencode/util/global"
import { tmpdir } from "./fixture/tmpdir"

// Read while the connection is open: SQLite may remove the sidecars on close.
const openModes = (filename: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Layer.build(Database.layer({ path: filename }))
      return yield* Effect.promise(() =>
        Promise.all(["", "-wal", "-shm"].map(async (suffix) => (await stat(filename + suffix)).mode & 0o777)),
      )
    }).pipe(Effect.scoped, Effect.provideService(Global.Service, Global.make({ data: path.dirname(filename) }))),
  )

// The other holds it as an engine that begins at the same moment does, until it has made its tables.
const HOLDS = `
  const { Database } = require("bun:sqlite")
  const db = new Database(process.argv.at(-2))
  db.run("create table held (at integer)")
  db.run("begin " + process.argv.at(-1))
  console.log("held")
  Bun.sleepSync(300)
  db.run("commit")
  db.close()
`

test.each([
  ["Bun", () => import("@opencode/core/database/sqlite.bun")],
  ["Node", () => import("@opencode/core/database/sqlite.node")],
] as const)("waits with %s's SQLite for a file another process holds for a moment", async (_, load) => {
  await using tmp = await tmpdir()
  const { sqliteLayer } = await load()
  for (const [how, disableWAL, query, answer] of [
    ["exclusive", true, "SELECT count(*) AS count FROM held", { count: 0 }],
    // What may still be read is opened, and then its journal cannot be changed, for which SQLite does not wait itself.
    ["immediate", false, "PRAGMA journal_mode", { journal_mode: "wal" }],
  ] as const) {
    const filename = path.join(tmp.path, `${how}.db`)
    const other = Bun.spawn([process.execPath, "-e", HOLDS, filename, how], { stdout: "pipe", stderr: "inherit" })
    await other.stdout.getReader().read()
    const asked = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      return yield* sql.unsafe(query)
    })

    expect(
      await Effect.runPromise(asked.pipe(Effect.provide(sqliteLayer({ filename, disableWAL })), Effect.scoped)),
    ).toEqual([answer])
    await other.exited
  }
})

describe.skipIf(process.platform === "win32")("Database file permissions", () => {
  test("creates the database and sidecars readable only by the owner", async () => {
    await using tmp = await tmpdir()

    expect(await openModes(path.join(tmp.path, "opencode.db"))).toEqual([0o600, 0o600, 0o600])
  })

  test("tightens an existing database and sidecars", async () => {
    await using tmp = await tmpdir()
    const filename = path.join(tmp.path, "opencode.db")
    await Promise.all(
      ["", "-wal", "-shm"].map(async (suffix) => {
        await writeFile(filename + suffix, "")
        await chmod(filename + suffix, 0o644)
      }),
    )

    expect(await openModes(filename)).toEqual([0o600, 0o600, 0o600])
  })
})
