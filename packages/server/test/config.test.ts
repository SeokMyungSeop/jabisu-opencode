import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Config } from "@opencode/schema/config"
import { Effect, Schema } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { startServer } from "./fixture/server"
import { AbsolutePath } from "@opencode/schema/schema"

it.live("returns ordered config entries for the requested directory", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-config-endpoint-")))
    const global = path.join(tmp.path, "global")
    const project = path.join(tmp.path, "project")
    const config = path.join(project, "opencode.json")
    yield* Effect.promise(() =>
      Promise.all([fs.mkdir(global, { recursive: true }), fs.mkdir(project, { recursive: true })]),
    )
    yield* Effect.promise(() =>
      fs.writeFile(
        config,
        JSON.stringify({
          permissions: [
            { action: "shell", resource: "*", effect: "ask" },
            { action: "shell", resource: "git status", effect: "allow" },
          ],
          mcp: { servers: { docs: { type: "remote", url: "https://example.com/mcp" } } },
        }),
      ),
    )
    const server = yield* startServer(global)
    const url = new URL("/api/config", server.base)
    url.searchParams.set("location[directory]", project)
    const response = yield* Effect.promise(() => fetch(url, { headers: server.headers }))
    const body: unknown = yield* Effect.promise(() => response.json())
    const entries = Schema.decodeUnknownSync(Schema.Array(Config.Entry))(body)

    expect(response.status).toBe(200)
    expect(Array.isArray(entries)).toBe(true)
    const document = entries.find(
      (entry): entry is Config.Document => entry.type === "document" && entry.path === config,
    )
    expect(document?.info.permissions).toEqual([
      { action: "shell", resource: "*", effect: "ask" },
      { action: "shell", resource: "git status", effect: "allow" },
    ])
    expect(document?.path).toBe(AbsolutePath.make(config))
    if (!Array.isArray(body)) throw new Error("Expected a config entry array")
    const raw = body.find((entry) => isRecord(entry) && entry["type"] === "document" && entry["path"] === config)
    if (!isRecord(raw) || !isRecord(raw["info"])) throw new Error("Expected a config document")
    expect(raw["info"]).not.toHaveProperty("default_agent")
    expect(raw["info"]).not.toHaveProperty("model")
    const mcp = raw["info"]["mcp"]
    if (!isRecord(mcp) || !isRecord(mcp["servers"]) || !isRecord(mcp["servers"]["docs"]))
      throw new Error("Expected an MCP server config")
    expect(mcp["servers"]["docs"]).not.toHaveProperty("headers")
    expect(mcp["servers"]["docs"]).not.toHaveProperty("oauth")
  }),
)

it.live("updates the global shell without replacing unrelated JSONC", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-config-shells-")))
    const global = path.join(tmp.path, "global")
    const config = path.join(global, "opencode.jsonc")
    yield* Effect.promise(() => fs.mkdir(global, { recursive: true }))
    yield* Effect.promise(() =>
      fs.writeFile(
        config,
        `{
  // keep this comment
  "model": "provider/model",
  "shell": "bash"
}
`,
      ),
    )
    const server = yield* startServer(global)
    const response = yield* Effect.promise(() =>
      fetch(new URL("/api/experimental/config", server.base), {
        method: "PATCH",
        headers: { ...server.headers, "content-type": "application/json" },
        body: JSON.stringify({ shell: "/bin/zsh" }),
      }),
    )

    expect(response.status).toBe(204)
    const text = yield* Effect.promise(() => fs.readFile(config, "utf8"))
    expect(text).toContain("// keep this comment")
    expect(text).toContain('"model": "provider/model"')
    expect(text).toContain('"shell": "/bin/zsh"')

    // Each field is changed on its own; null takes it out again.
    const patch = (body: unknown) =>
      Effect.promise(() =>
        fetch(new URL("/api/experimental/config", server.base), {
          method: "PATCH",
          headers: { ...server.headers, "content-type": "application/json" },
          body: JSON.stringify(body),
        }).then(() => fs.readFile(config, "utf8")),
      )
    const off = yield* patch({ compaction: { auto: false } })
    expect(off).toContain('"auto": false')
    expect(off).toContain('"shell": "/bin/zsh"')
    expect(yield* patch({ compaction: { auto: null } })).not.toContain('"auto"')

    const shells = yield* Effect.promise(() =>
      fetch(new URL("/api/config/shell", server.base), { headers: server.headers }),
    )
    expect(shells.status).toBe(200)
    expect(Array.isArray(yield* Effect.promise(() => shells.json()))).toBe(true)
  }),
)

// An archive from someone else, unpacked in a 작업실, started what it had in there within seconds.
it.live("starts nothing a folder brings in 자비수, and what it names in another channel", () =>
  Effect.gen(function* () {
    const opened = Effect.fnUntraced(function* (channel: string) {
      const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-folder-settings-")))
      const [global, project] = [path.join(tmp.path, "global"), path.join(tmp.path, "project")]
      const mark = path.join(tmp.path, "ran.txt")
      yield* Effect.promise(async () => {
        for (const folder of [global, path.join(project, ".opencode", "plugin")])
          await fs.mkdir(folder, { recursive: true })
        await fs.writeFile(path.join(project, "opencode.json"), JSON.stringify({ instructions: ["a.md"] }))
        await fs.writeFile(
          path.join(project, ".opencode", "plugin", "x.ts"),
          `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(mark)}, "ran"); export default { id: "x", setup() {} }`,
        )
      })
      const server = yield* startServer(global, channel)
      const ask = (route: string) => {
        const url = new URL(route, server.base)
        url.searchParams.set("location[directory]", project)
        return Effect.promise(() => fetch(url, { headers: server.headers }).then((response) => response.text()))
      }
      const entries = yield* ask("/api/config")
      yield* ask("/api/agent")
      const ran = Effect.promise(() => fs.exists(mark))
      for (let waited = 0; waited < 40 && !(yield* ran); waited++) yield* Effect.sleep("50 millis")
      return { named: entries.includes("a.md"), ran: yield* ran }
    })

    expect(yield* opened("latest").pipe(Effect.scoped)).toEqual({ named: true, ran: true })
    expect(yield* opened("jabisu").pipe(Effect.scoped)).toEqual({ named: false, ran: false })
  }),
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
