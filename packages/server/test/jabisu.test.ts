import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Effect } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { Jiphyeonjeon } from "@opencode/core/plugin/jabisu/jiphyeonjeon"
import { WorkIndex } from "@opencode/core/plugin/jabisu/work/index"
import { WorkProfile } from "@opencode/core/plugin/jabisu/work/profile"
import { ReadCopy } from "@opencode/core/tool/read-copy"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { startServer } from "./fixture/server"

const DEFAULT_MODEL = "openai/gpt-audio-mini"

// The settings route falls back to this variable when OpenRouter has no stored connection.
const withoutOpenRouterKey = Effect.acquireRelease(
  Effect.sync(() => {
    const previous = process.env.OPENROUTER_API_KEY
    delete process.env.OPENROUTER_API_KEY
    return previous
  }),
  (previous) =>
    Effect.sync(() => {
      if (previous === undefined) delete process.env.OPENROUTER_API_KEY
      else process.env.OPENROUTER_API_KEY = previous
    }),
)

const setup = Effect.gen(function* () {
  yield* withoutOpenRouterKey
  const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-jabisu-settings-")))
  const global = path.join(tmp.path, "global")
  const project = path.join(tmp.path, "project")
  yield* Effect.promise(() =>
    Promise.all([fs.mkdir(global, { recursive: true }), fs.mkdir(project, { recursive: true })]),
  )
  const server = yield* startServer(global)
  const url = new URL("/api/jabisu/transcription", server.base)
  url.searchParams.set("location[directory]", project)
  const call = (body?: object) =>
    Effect.promise(async () => {
      const response = await fetch(url, {
        method: body ? "PUT" : "GET",
        headers: { ...server.headers, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      })
      return { status: response.status, body: await response.json() }
    })
  return { file: path.join(global, "jabisu.json"), call }
})

it.live("reports transcription off with the default model until OpenRouter is connected", () =>
  Effect.gen(function* () {
    const { file, call } = yield* setup

    expect(yield* call()).toEqual({
      status: 200,
      body: { enabled: false, model: DEFAULT_MODEL, defaultModel: DEFAULT_MODEL, openrouter: false },
    })
    const refused = yield* call({ enabled: true })
    expect(refused.status).toBe(400)
    expect(refused.body).toMatchObject({ kind: "jabisu_transcription" })
    expect(
      yield* Effect.promise(() =>
        fs.stat(file).then(
          () => true,
          () => false,
        ),
      ),
    ).toBe(false)
  }),
)

it.live("saves the choice beside the other settings and leaves the default model unsaved", () =>
  Effect.gen(function* () {
    const { file, call } = yield* setup
    yield* Effect.promise(() => fs.writeFile(file, JSON.stringify({ other: { kept: true } })))
    process.env.OPENROUTER_API_KEY = "test-key"

    expect(yield* call({ enabled: true, model: " other/model " })).toEqual({
      status: 200,
      body: { enabled: true, model: "other/model", defaultModel: DEFAULT_MODEL, openrouter: true },
    })
    expect(JSON.parse(yield* Effect.promise(() => fs.readFile(file, "utf8")))).toEqual({
      other: { kept: true },
      transcription: { enabled: true, model: "other/model" },
    })

    yield* call({ enabled: false, model: DEFAULT_MODEL })
    expect(JSON.parse(yield* Effect.promise(() => fs.readFile(file, "utf8")))).toEqual({
      other: { kept: true },
      transcription: { enabled: false },
    })
  }),
)

// The 집현전 root follows the home directory, which tests point at a temporary one.
const withHome = (home: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const previous = process.env.OPENCODE_TEST_HOME
      process.env.OPENCODE_TEST_HOME = home
      return previous
    }),
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env.OPENCODE_TEST_HOME
        else process.env.OPENCODE_TEST_HOME = previous
      }),
  )

it.live("lists the 집현전 made before 1.7 in the home's documents", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-jabisu-jiphyeonjeon-")))
    yield* withHome(tmp.path)
    const root = path.join(tmp.path, "Documents", "자비수 집현전")
    const directory = path.join(root, "회의")
    yield* Effect.promise(() => fs.mkdir(path.join(directory, "자료"), { recursive: true }))
    yield* Effect.promise(() =>
      Promise.all([
        fs.writeFile(path.join(directory, "AGENTS.md"), Jiphyeonjeon.agents("회의", "짧게")),
        fs.writeFile(path.join(directory, "자료", "안건.txt"), "예산\n"),
      ]),
    )
    const server = yield* startServer(path.join(tmp.path, "config"))

    const listed = yield* Effect.promise(async () => {
      const response = await fetch(new URL("/api/jabisu/jiphyeonjeon", server.base), { headers: server.headers })
      return { status: response.status, body: await response.json() }
    })

    expect(listed).toEqual({
      status: 200,
      body: { root, items: [{ name: "회의", directory, instructions: "짧게", sources: ["안건.txt"] }] },
    })
  }),
)

it.live("copies a bundled skill for the user, and moves the copy aside to use the bundled skill again", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-jabisu-skills-")))
    const global = path.join(tmp.path, "global")
    const project = path.join(tmp.path, "project")
    yield* Effect.promise(() =>
      Promise.all([fs.mkdir(global, { recursive: true }), fs.mkdir(project, { recursive: true })]),
    )
    const server = yield* startServer(global)
    const request = (route: string, body?: object) =>
      Effect.promise(async () => {
        const url = new URL(route, server.base)
        url.searchParams.set("location[directory]", project)
        const response = await fetch(url, {
          method: body ? "POST" : "GET",
          headers: { ...server.headers, "content-type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        })
        return { status: response.status, body: await response.json() }
      })
    const status = (list: { skills: { name: string; status: string }[] }, name: string) =>
      list.skills.find((skill) => skill.name === name)?.status

    const listed = yield* request("/api/jabisu/skills")
    expect(listed.status).toBe(200)
    expect(listed.body.folder).toBe(path.join(global, "skills"))
    expect(status(listed.body, "docx")).toBe("default")

    const copied = yield* request("/api/jabisu/skills/copy", { name: "docx" })
    expect(status(copied.body, "docx")).toBe("custom")
    expect(yield* Effect.promise(() => fs.readFile(path.join(global, "skills", "docx", "SKILL.md"), "utf8"))).toContain(
      "name: docx",
    )
    expect((yield* request("/api/jabisu/skills/copy", { name: "docx" })).body).toMatchObject({ kind: "jabisu_skills" })

    const reset = yield* request("/api/jabisu/skills/reset", { name: "docx" })
    expect(reset.body.backup.startsWith(path.join(global, "skills-backup", "docx-"))).toBe(true)
    expect(status(reset.body.list, "docx")).toBe("default")
  }),
)

it.live("indexes 자비수's work folder and the folders the user chooses, and reports their coverage", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-jabisu-work-")))
    const global = path.join(tmp.path, "global")
    const project = path.join(tmp.path, "project")
    const home = path.join(tmp.path, "home")
    const jabisu = WorkProfile.folder({ home })
    const folder = path.join(tmp.path, "업무")
    yield* withHome(home)
    yield* Effect.promise(() =>
      Promise.all([
        fs.mkdir(global, { recursive: true }),
        fs.mkdir(project, { recursive: true }),
        fs.mkdir(jabisu, { recursive: true }),
        fs.mkdir(folder, { recursive: true }),
      ]),
    )
    yield* Effect.promise(() => fs.writeFile(path.join(jabisu, "사무분장.txt"), "바이오산업팀 사무분장"))
    yield* Effect.promise(() =>
      fs.writeFile(path.join(folder, "실증사업 계획.txt"), "디지털헬스케어 실증사업 추진 계획"),
    )
    // The test server keeps the real data folder, so the index this config makes there is removed after the server.
    const index = WorkIndex.file(Global.make({ config: global }))
    yield* Effect.addFinalizer(() =>
      Effect.promise(() =>
        Promise.all(["", "-wal", "-shm"].map((suffix) => fs.rm(`${index}${suffix}`, { force: true }))),
      ),
    )
    const server = yield* startServer(global)
    const request = (body?: object) =>
      Effect.promise(async () => {
        const url = new URL("/api/jabisu/work", server.base)
        url.searchParams.set("location[directory]", project)
        const response = await fetch(url, {
          method: body ? "PUT" : "GET",
          headers: { ...server.headers, "content-type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        })
        return { status: response.status, body: await response.json() }
      })

    const before = yield* request()
    expect(before.body.jabisu.path).toBe(jabisu)
    expect(before.body).toMatchObject({ received: [], saved: [], profile: { exists: false } })
    expect(path.dirname(before.body.profile.path)).toBe(jabisu)

    const refused = yield* request({ received: [path.join(tmp.path, "없는 폴더")], saved: [] })
    expect(refused.status).toBe(400)

    const chosen = yield* request({ received: [], saved: [folder] })
    expect(chosen.body.saved.map((item: { path: string }) => item.path)).toEqual([folder])

    // The indexer looks at the settings every two seconds and then reads the documents' text.
    let indexed = { jabisu: { ready: 0 }, saved: [{ ready: 0 }] }
    for (let attempt = 0; attempt < 40 && (indexed.jabisu.ready === 0 || indexed.saved[0]?.ready === 0); attempt++) {
      yield* Effect.sleep("250 millis")
      indexed = (yield* request()).body
    }
    expect(indexed.jabisu).toMatchObject({ path: jabisu, files: 1, documents: 1, ready: 1, pending: 0 })
    expect(indexed.saved[0]).toMatchObject({ path: folder, files: 1, documents: 1, ready: 1, pending: 0 })
  }),
)

it.live("lets go of what an earlier engine kept of a long document for programs", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-jabisu-copies-")))
    const folder = ReadCopy.folder(Global.make())
    const files = yield* FSUtil.Service.pipe(Effect.provide(LayerNode.compile(FSUtil.node)))
    const keep = ReadCopy.keep(files, folder)
    const [old, fresh] = [(yield* keep(`${tmp.path} old`, "가나다"))!, (yield* keep(`${tmp.path} fresh`, "가나다"))!]
    yield* Effect.addFinalizer(() =>
      Effect.promise(() =>
        Promise.all([old, fresh].map((file) => fs.rm(path.dirname(file), { recursive: true, force: true }))),
      ),
    )
    const before = new Date(Date.now() - 25 * 60 * 60 * 1000)
    yield* Effect.promise(() => fs.utimes(old, before, before))
    yield* startServer(tmp.path)
    const there = (file: string) =>
      Effect.promise(() =>
        fs.stat(file).then(
          () => true,
          () => false,
        ),
      )
    for (let tries = 0; tries < 200 && (yield* there(old)); tries++) yield* Effect.sleep("25 millis")
    expect([yield* there(old), yield* there(fresh)]).toEqual([false, true])
  }),
)

it.live("keeps schedules, shows a reminder once when it is due, and says why one cannot be kept", () =>
  Effect.gen(function* () {
    yield* withoutOpenRouterKey
    // 자비수 leaves OpenCode's free models out, so that one who connected nothing has no model to start with.
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const previous = process.env.OPENCODE_DISABLE_FREE_MODELS
        process.env.OPENCODE_DISABLE_FREE_MODELS = "1"
        return previous
      }),
      (previous) =>
        Effect.sync(() => {
          if (previous === undefined) delete process.env.OPENCODE_DISABLE_FREE_MODELS
          else process.env.OPENCODE_DISABLE_FREE_MODELS = previous
        }),
    )
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-jabisu-schedule-")))
    const global = path.join(tmp.path, "global")
    const project = path.join(tmp.path, "project")
    yield* Effect.promise(() =>
      Promise.all([fs.mkdir(global, { recursive: true }), fs.mkdir(project, { recursive: true })]),
    )
    const server = yield* startServer(global)
    const call = (method: "GET" | "POST", route = "", body?: object) =>
      Effect.promise(async () => {
        const url = new URL(`/api/jabisu/schedule${route}`, server.base)
        url.searchParams.set("location[directory]", project)
        const response = await fetch(url, {
          method,
          headers: { ...server.headers, "content-type": "application/json" },
          body: body && JSON.stringify(body),
        })
        return { status: response.status, body: await response.json() }
      })
    const when = { type: "days", days: ["월", "수"], times: ["09:00"] }
    const reminder = { kind: "remind", name: "내기", text: "결과보고 내기", when, directory: project }

    expect((yield* call("GET")).body).toEqual({ schedules: [], spent: 0 })
    const kept = yield* call("POST", "", reminder)
    expect(kept.status).toBe(200)
    expect(kept.body.schedules).toHaveLength(1)
    const [item] = kept.body.schedules
    expect(item).toMatchObject({ name: "내기", says: "매주 월·수요일 오전 9시", perDay: 1, status: "active", runs: [] })
    expect(item.due).toBeGreaterThan(Date.now())

    const wrong = yield* call("POST", "", { ...reminder, when: { type: "every", minutes: 1 } })
    expect([wrong.status, wrong.body.message]).toEqual([400, "10분보다 자주는 할 수 없어요."])
    // No conversation was held yet, so there is no model for it to work with.
    const work = yield* call("POST", "", { ...reminder, kind: "work" })
    expect([work.status, work.body.message]).toEqual([400, expect.stringContaining("어떤 AI로")])

    yield* call("POST", "/act", { id: item.id, action: "now" })
    const news = yield* Effect.gen(function* () {
      for (let look = 0; look < 40; look++) {
        const found = (yield* call("POST", "/news")).body
        if (found.length) return found
        yield* Effect.sleep("200 millis")
      }
      return []
    })
    expect(news).toEqual([
      { schedule: item.id, name: "내기", kind: "remind", text: "결과보고 내기", outcome: "reminded" },
    ])
    expect((yield* call("POST", "/news")).body).toEqual([])

    const changed = yield* call("POST", "", { ...reminder, id: item.id, name: "새 이름" })
    expect(changed.body.schedules[0]).toMatchObject({ id: item.id, name: "새 이름", due: item.due })
    const paused = yield* call("POST", "/act", { id: item.id, action: "pause" })
    expect(paused.body.schedules[0].status).toBe("paused")
    expect(paused.body.schedules[0].due).toBeUndefined()
    expect((yield* call("POST", "/act", { id: item.id, action: "resume" })).body.schedules[0].status).toBe("active")
    expect((yield* call("POST", "/restore", { run: 1 })).status).toBe(400)
    expect((yield* call("POST", "/continue", { run: 1 })).status).toBe(400)
    expect((yield* call("POST", "/act", { id: item.id, action: "remove" })).body.schedules).toEqual([])
    expect((yield* call("POST", "/act", { id: item.id, action: "now" })).status).toBe(400)
  }),
)

it.live("lets the person choose the AI of a schedule among those they talked with", () =>
  Effect.gen(function* () {
    yield* withoutOpenRouterKey
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-jabisu-schedule-model-")))
    const project = path.join(tmp.path, "project")
    const provider = (name: string, models: object) => ({
      name,
      package: "aisdk:@ai-sdk/openai-compatible",
      settings: { apiKey: "secret" },
      models,
    })
    yield* Effect.promise(async () => {
      await fs.mkdir(project, { recursive: true })
      await fs.writeFile(
        path.join(tmp.path, "opencode.json"),
        JSON.stringify({
          model: "one/start",
          providers: {
            one: provider("하나", {
              start: { name: "처음 AI" },
              chat: { name: "대화 AI" },
              talked: { name: "말한 AI" },
            }),
            two: provider("둘", { chat: { name: "대화 AI" } }),
          },
        }),
      )
    })
    const server = yield* startServer(tmp.path)
    const call = (route: string, body?: object, query: Record<string, string> = {}) =>
      Effect.promise(async () => {
        const url = new URL(`/api${route}`, server.base)
        for (const [name, value] of Object.entries({ "location[directory]": project, ...query }))
          url.searchParams.set(name, value)
        const response = await fetch(url, {
          method: body ? "POST" : "GET",
          headers: { ...server.headers, "content-type": "application/json" },
          body: body && JSON.stringify(body),
        })
        return { status: response.status, body: await response.json() }
      })
    for (const id of ["chat", "talked"])
      yield* call("/session", { location: { directory: project }, model: { providerID: "one", id } })

    const start = { providerID: "one", id: "start", name: "처음 AI", usable: true }
    const chat = { providerID: "one", id: "chat", name: "대화 AI (하나)", usable: true }
    const talked = { providerID: "one", id: "talked", name: "말한 AI", usable: true }
    expect(yield* call("/jabisu/schedule/models")).toEqual({ status: 200, body: [talked, chat, start] })

    const when = { type: "days", days: ["월"], times: ["09:00"] }
    const work = { kind: "work", name: "정리", text: "정리해 줘", when, directory: project }
    const gone = yield* call("/jabisu/schedule", { ...work, model: { providerID: "three", id: "chat" } })
    expect([gone.status, gone.body.message]).toEqual([400, expect.stringContaining("고른 AI를 지금 쓸 수 없어요")])
    // One who chooses nothing gets the one last talked with.
    const left = yield* call("/jabisu/schedule", work)
    expect(left.body.schedules[0].model).toBe("말한 AI")
    const { id } = left.body.schedules[0]
    const changed = yield* call("/jabisu/schedule", { ...work, id, model: { providerID: "one", id: "chat" } })
    expect(changed.body.schedules).toMatchObject([{ id, model: "대화 AI (하나)" }])
    expect((yield* call("/jabisu/schedule/models", undefined, { id })).body).toEqual([chat, talked, start])
    expect((yield* call("/jabisu/schedule/models", undefined, { id: "sch_none" })).status).toBe(400)
  }),
)
