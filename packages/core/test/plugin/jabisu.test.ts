import { describe, expect, setSystemTime, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect, type Types } from "effect"
import { TestClock } from "effect/testing"
import { HttpClient } from "effect/http"
import { Media, Message } from "@opencode/ai"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { ConfigAgentPlugin } from "@opencode/core/config/plugin/agent"
import { ConfigInstructionPlugin } from "@opencode/core/config/plugin/instruction"
import { PluginInternal } from "@opencode/core/plugin/internal"
import { JabisuPlugin } from "@opencode/core/plugin/jabisu"
import { JabisuBundle } from "@opencode/core/plugin/jabisu/bundle"
import { LawTools } from "@opencode/core/plugin/jabisu/law/tools"
import { FilmCraft } from "@opencode/core/plugin/jabisu/filmcraft"
import { Exaone } from "@opencode/core/plugin/jabisu/exaone"
import { FreeConsole } from "@opencode/core/plugin/jabisu/free-console"
import { JabisuMcp } from "@opencode/core/plugin/jabisu/mcp-switches"
import { McpTurnOn } from "@opencode/core/plugin/jabisu/mcp-turn-on"
import { Sketchy } from "@opencode/core/plugin/jabisu/sketchy"
import { ScheduleAlone } from "@opencode/core/plugin/jabisu/schedule/alone"
import { ScheduleBrought } from "@opencode/core/plugin/jabisu/schedule/brought"
import type { ScheduleTool } from "@opencode/core/plugin/jabisu/schedule/tool"
import { SkillCatalog } from "@opencode/core/plugin/jabisu/skill-catalog"
import { JabisuSafety } from "@opencode/core/plugin/jabisu/safety"
import { JabisuSkills } from "@opencode/core/plugin/jabisu/skills"
import { Jiphyeonjeon } from "@opencode/core/plugin/jabisu/jiphyeonjeon"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { InstructionDiscovery } from "@opencode/core/instruction-discovery"
import { Location } from "@opencode/core/location"
import { Agent } from "@opencode/core/agent"
import { FileAccess } from "@opencode/core/file-access"
import { FileMutation } from "@opencode/core/file-mutation"
import { Permission } from "@opencode/core/permission"
import { WorkProfile } from "@opencode/core/plugin/jabisu/work/profile"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { Tool } from "@opencode/core/tool"
import { Skill } from "@opencode/core/skill"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import type { ConnectionInfo } from "@opencode/client"
import { Integration } from "@opencode/core/integration"
import type { Plugin } from "@opencode/plugin/effect"
import type { PermissionEvaluation } from "@opencode/plugin/effect/permission"
import type { IntegrationMethodRegistration } from "@opencode/plugin/effect/integration"
import type { Credential } from "@opencode/schema/credential"
import type { Mcp } from "@opencode/schema/mcp"
import { SessionMessage } from "@opencode/schema/session-message"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { testEffect } from "../lib/effect"
import { tmpdirScoped } from "../fixture/tmpdir"
import { agentHost, host } from "./host"

// The plugin adds the work profile to instruction discovery and watches it, so both are part of the graph.
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Agent.node, Skill.node, FSUtil.node, InstructionDiscovery.node, Watcher.node]),
    [Watcher.node.replace(Watcher.testLayer)],
  ),
)

// The plugin only hands the HTTP client to the law tools, which these tests do not call.
const offline = HttpClient.make(() => Effect.die("these tests make no requests"))

// The law tools save a comparison table only when asked, which these tests never do.
const unused = () => Effect.die("these tests save no files")
const access = FileAccess.Service.of({ resolve: unused, authorizeExternal: unused, authorizeRead: unused })
const mutation = FileMutation.Service.of({
  withLock: () => (effect) => effect,
  write: unused,
  writeTextPreservingBom: unused,
})
const permission = Permission.Service.of({
  ask: unused,
  assert: unused,
  assertNotDenied: unused,
  reply: unused,
  get: unused,
  forSession: unused,
  list: unused,
  close: Effect.void,
})

// Runs the plugin on one channel over the given configured MCP servers, with its cache in a temporary directory, at
// the given Location directory or the host's default one.
const run = (
  channel: string,
  servers: Record<string, Types.DeepMutable<Mcp.ServerConfig>>,
  directory?: string,
  folders: { readonly cache?: string; readonly config?: string; readonly home?: string; readonly data?: string } = {},
  // The free console's connection, when the test has one: made by agreeing in the connect dialog.
  connection?: ConnectionInfo,
  credential?: Credential.Value,
  files: {
    readonly access: FileAccess.Interface
    readonly mutation: FileMutation.Interface
    readonly permission: Permission.Interface
  } = { access, mutation, permission },
) =>
  Effect.gen(function* () {
    const skill = yield* Skill.Service
    const cache = folders.cache ?? (yield* tmpdirScoped()).path
    const data = folders.data ?? (yield* tmpdirScoped()).path
    // The plugin reads the user's skills folder under config, so the test never sees the real one.
    const config = folders.config ?? (yield* tmpdirScoped()).path
    // The work profile lives under Documents in home, which tests also keep temporary.
    const home = folders.home ?? (yield* tmpdirScoped()).path
    const base = host()
    const tools: string[] = []
    // The tools by name, for tests that run one.
    const added = new Map<string, unknown>()
    // MCP transforms run again on reload, as the server's MCP state does; every server not disabled is connected.
    const mcpTransforms: Parameters<Plugin.Context["mcp"]["transform"]>[0][] = []
    const mcpEditor = {
      list: () => Object.entries(servers),
      get: (name: string) => servers[name],
      set: (name: string, server: Mcp.ServerConfig) => {
        // SAFETY: the plugin hands over a fresh config object, which this fake owns from here on.
        servers[name] = server as Types.DeepMutable<Mcp.ServerConfig>
      },
      update: (name: string, update: (server: Types.DeepMutable<Mcp.ServerConfig>) => void) => {
        const server = servers[name]
        if (server) update(server)
      },
      remove: (name: string) => {
        delete servers[name]
      },
    }
    const reloads = { count: 0 }
    // What the free console registers: its integration and connect method, its provider and model, and its hook.
    const free = {
      integrations: new Map<string, string>(),
      methods: [] as IntegrationMethodRegistration[],
      providers: new Map<string, Types.DeepMutable<Provider.Info>>(),
      models: new Map<string, Types.DeepMutable<Model.Info>>(),
      hooks: [] as { name: string; callback: (event: never) => Effect.Effect<void>; providerID?: string }[],
    }
    const evaluate: ((event: PermissionEvaluation) => Effect.Effect<void>)[] = []
    // The default agent allows everything; a planning agent denies edits; an exploring one denies all but commands.
    const agents = [
      Agent.Info.default(Agent.defaultID),
      {
        ...Agent.Info.default(Agent.ID.make("plan")),
        permissions: [{ action: "edit", resource: "*", effect: "deny" }],
      },
      {
        ...Agent.Info.default(Agent.ID.make("explore")),
        permissions: [
          { action: "*", resource: "*", effect: "deny" },
          { action: "shell", resource: "*", effect: "allow" },
        ],
      },
    ] as Types.DeepMutable<Agent.Info>[]

    yield* JabisuPlugin.Plugin.effect(
      host({
        app: { name: "test", version: "1.1.0", channel },
        location: directory
          ? new Location.Info({ ...base.location, directory: AbsolutePath.make(directory) })
          : base.location,
        tool: {
          ...base.tool,
          hook: () => Effect.succeed({ dispose: Effect.void }),
          transform: (transform) =>
            Effect.sync(() => {
              transform({
                list: () => [],
                get: () => undefined,
                namespace: () => {},
                add: (tool) => {
                  tools.push(tool.name)
                  added.set(tool.name, tool)
                },
                update: () => {},
                remove: () => {},
              })

              return { dispose: Effect.void }
            }),
        },
        shell: { hook: () => Effect.succeed({ dispose: Effect.void }) },
        skill: { list: () => Effect.die("unused skill.list"), transform: skill.transform, reload: skill.reload },
        agent: {
          ...base.agent,
          transform: (transform) =>
            Effect.sync(() => {
              transform({
                list: () => agents,
                get: (id) => agents.find((agent) => agent.id === id),
                default: () => {},
                update: (id, update) => {
                  const agent = agents.find((item) => item.id === id)
                  if (agent) update(agent)
                },
                remove: () => {},
              })

              return { dispose: Effect.void }
            }),
        },
        integration: {
          ...base.integration,
          transform: (transform) =>
            Effect.sync(() => {
              transform({
                list: () => [],
                get: () => undefined,
                update: (id, update) => {
                  const ref = { id, name: id }
                  update(ref)
                  free.integrations.set(id, ref.name)
                },
                remove: () => {},
                method: { list: () => [], update: (input) => void free.methods.push(input), remove: () => {} },
              })

              return { dispose: Effect.void }
            }),
          connection: {
            ...base.integration.connection,
            active: () => Effect.succeed(connection),
            resolve: () => Effect.succeed(credential),
          },
        },
        provider: {
          ...base.provider,
          transform: (transform) =>
            Effect.sync(() => {
              transform({
                list: () => [],
                get: () => undefined,
                add: () => {},
                update: (id, update) => {
                  const provider = free.providers.get(id) ?? structuredClone(Provider.Info.empty(Provider.ID.make(id)))
                  update(provider)
                  free.providers.set(id, provider)
                },
                remove: () => {},
                models: {
                  set: () => {},
                  update: (providerID, modelID, update) => {
                    const model = structuredClone(
                      Model.Info.default(Provider.ID.make(providerID), Model.ID.make(modelID)),
                    )
                    update(model)
                    free.models.set(`${providerID}/${modelID}`, model)
                  },
                  remove: () => {},
                },
              })

              return { dispose: Effect.void }
            }),
        },
        session: {
          // SAFETY: only a conversation's parent, which none of these has, and its model are looked up.
          get: () => Effect.succeed({ model: { providerID: FreeConsole.ID, id: "free" } } as never),
          // SAFETY: the fake only records the registration; the test calls the callback with the event it was made for.
          hook: ((name: string, callback: (event: never) => Effect.Effect<void>, options?: { providerID?: string }) =>
            Effect.sync(() => {
              free.hooks.push({ name, callback, providerID: options?.providerID })

              return { dispose: Effect.void }
            })) as unknown as Plugin.Context["session"]["hook"],
        },
        permission: {
          ...base.permission,
          // SAFETY: only what "evaluate" is given is called, with the events the test makes.
          hook: ((name: string, callback: (event: PermissionEvaluation) => Effect.Effect<void>) =>
            Effect.sync(() => {
              if (name === "evaluate") evaluate.push(callback)

              return { dispose: Effect.void }
            })) as unknown as Plugin.Context["permission"]["hook"],
        },
        mcp: {
          ...base.mcp,
          transform: (transform) =>
            Effect.sync(() => {
              mcpTransforms.push(transform)
              transform(mcpEditor)

              return { dispose: Effect.void }
            }),
          reload: () =>
            Effect.sync(() => {
              reloads.count++
              for (const transform of mcpTransforms) transform(mcpEditor)
            }),
          list: () =>
            Effect.sync(() => ({
              location: { directory: base.location.directory },
              data: Object.entries(servers).map(([name, server]) => ({
                name,
                status: server.disabled ? { status: "disabled" as const } : { status: "connected" as const },
              })),
            })),
        },
      }),
    ).pipe(
      Effect.provideService(Global.Service, Global.make({ cache, data, config, home })),
      Effect.provideService(HttpClient.HttpClient, offline),
      Effect.provideService(FileAccess.Service, FileAccess.Service.of(files.access)),
      Effect.provideService(FileMutation.Service, FileMutation.Service.of(files.mutation)),
      Effect.provideService(Permission.Service, Permission.Service.of(files.permission)),
    )

    const instructions = yield* (yield* InstructionDiscovery.Service).list()

    return {
      skills: yield* skill.list(),
      servers,
      data,
      cache,
      config,
      home,
      tools,
      added,
      reloads,
      instructions,
      agents,
      evaluate,
      free,
    }
  })

const runWithCache = (cache?: string, config?: string) => run("jabisu", {}, undefined, { cache, config })

const source = (file: string) => path.join(import.meta.dirname, "../../src/plugin/jabisu", file)

// The plugin looks for FilmCraft under ProgramFiles, which tests point at a temporary folder for their scope.
const withProgramFiles = (directory: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const previous = process.env.ProgramFiles
      process.env.ProgramFiles = directory
      return previous
    }),
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env.ProgramFiles
        else process.env.ProgramFiles = previous
      }),
  )

describe("JabisuPlugin.Plugin", () => {
  it.live(
    "bundles its skills with their files, with 명경 on beside its skill and Context7 off, on the jabisu channel",
    () =>
      Effect.gen(function* () {
        const { skills, servers } = yield* run("jabisu", {})
        const byId = new Map(skills.map((skill) => [String(skill.id), skill]))

        expect([...byId.keys()].toSorted()).toEqual([
          "admin-docs",
          "admin-graphics",
          "codebase-design",
          "craft-apps",
          "diagnosing-bugs",
          "docx",
          "frontend-design",
          "grill-me",
          "grilling",
          "handoff",
          "hwpx",
          "jabisu-guide",
          "myungkyung",
          "pptx",
          "research-helper",
          "sketchy-explain",
          "tdd",
          "work-card",
          "work-profile",
          "xlsx",
        ])
        // grill-me is user-invoked only, as its frontmatter says.
        expect(byId.get("grill-me")?.autoinvoke).toBe(false)
        // tdd links tests.md beside it, so the file must exist next to the skill's path.
        const tdd = byId.get("tdd")
        expect(tdd?.content).toContain("[tests.md](tests.md)")
        expect(yield* Effect.promise(() => fs.readFile(path.join(path.dirname(tdd!.path), "tests.md"), "utf8"))).toBe(
          yield* Effect.promise(() => fs.readFile(source("skills/tdd/tests.md"), "utf8")),
        )
        expect(servers.context7).toEqual({ type: "remote", url: "https://mcp.context7.com/mcp", disabled: true })
        expect(servers.myungkyung).toEqual({
          type: "remote",
          url: "https://myungkyung.sejong-nexus.ai.kr/api/mcp",
          disabled: false,
        })
        // The saju skill is on from the start, like every bundled skill, and names the tools the server promises.
        expect(byId.get("myungkyung")?.autoinvoke).not.toBe(false)
        for (const tool of ["saju_chart", "saju_reading", "saju_year"])
          expect(byId.get("myungkyung")?.content).toContain(tool)
        // The drawing skill is on too, and its server is not there until its tool has downloaded it.
        expect(byId.get("sketchy-explain")?.autoinvoke).not.toBe(false)
        // Anthropic's design skill comes with its licence beside it.
        expect(
          yield* Effect.promise(() =>
            fs.readFile(path.join(path.dirname(byId.get("frontend-design")!.path), "LICENSE.txt"), "utf8"),
          ),
        ).toContain("Apache License")
        expect(byId.get("sketchy-explain")?.content).toContain("sketchy_turn_on")
        // The research skill hands work to subagents and keeps its three guides beside it.
        const research = byId.get("research-helper")
        expect(research?.content).toContain("subagent")
        for (const guide of ["parallel.md", "verify.md", "interview.md"])
          expect(yield* Effect.promise(() => fs.readFile(path.join(path.dirname(research!.path), guide), "utf8"))).toBe(
            yield* Effect.promise(() => fs.readFile(source(`skills/research-helper/${guide}`), "utf8")),
          )
        expect(servers.sketchy).toBeUndefined()
      }),
  )

  it.live("gives each document skill the Python helper for the shared package folder, and copies binary files", () =>
    Effect.gen(function* () {
      const { skills, data, cache } = yield* run("jabisu", {})
      const read = (file: string) => Effect.promise(() => fs.readFile(file))
      const directory = (name: string) => path.dirname(skills.find((skill) => String(skill.id) === name)?.path ?? "")

      for (const name of ["admin-docs", "docx", "hwpx", "pptx", "xlsx"]) {
        const helper = (yield* read(path.join(directory(name), "scripts/jabisu_python.py"))).toString("utf8")
        expect(helper).toContain(`ROOT = r"${path.join(data, "jabisu", "python")}"`)
        expect(yield* read(path.join(directory(name), "python-setup.md"))).toEqual(
          yield* read(source("python/python-setup.md")),
        )
      }
      // The admin-docs builder can find the bundled hwpx skill from a user's copy through the bundles folder.
      expect((yield* read(path.join(directory("admin-docs"), "scripts/make_admin_doc.py"))).toString("utf8")).toContain(
        `BUNDLES = r"${path.join(cache, "skills")}"`,
      )
      expect(yield* read(path.join(directory("hwpx"), "assets/report-template.hwpx"))).toEqual(
        yield* read(source("skills/hwpx/assets/report-template.hwpx")),
      )
    }),
  )

  it.live("bundles every file in the skills folder", () =>
    Effect.gen(function* () {
      const present = (yield* Effect.promise(() =>
        fs.readdir(source("skills"), { recursive: true, withFileTypes: true }),
      ))
        .filter((entry) => entry.isFile())
        .map((entry) =>
          path.relative(source("skills"), path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
        )

      // After adding or removing a skill file, regenerate the list with `bun run script/jabisu-bundle.ts`.
      expect(JabisuBundle.files.map((file) => file.path).toSorted()).toEqual(present.toSorted())
    }),
  )

  it.live("keeps the manual whole: on from the start, with every page it sends the model to", () =>
    Effect.promise(async () => {
      const folder = path.join(import.meta.dirname, "../../src/plugin/jabisu/skills/jabisu-guide")
      const pages = (await fs.readdir(folder)).filter((name) => name !== "SKILL.md")
      const main = await fs.readFile(path.join(folder, "SKILL.md"), "utf8")
      const links = (text: string) => [...text.matchAll(/\]\(([\w-]+\.md)\)/g)].map((match) => match[1])

      expect(SkillCatalog.ENTRIES["jabisu-guide"]?.on).toBe(true)
      expect([...new Set(links(main))].toSorted()).toEqual(pages.toSorted())
      for (const page of pages) {
        const text = await fs.readFile(path.join(folder, page), "utf8")
        expect(pages).toEqual(expect.arrayContaining(links(text)))
        // The chapters of the printed manual have numbers, which mean nothing here.
        expect(text).not.toMatch(/\(\d+장\)/)
      }
      // It is told to answer in one way of speaking, which a model mixed with that of the pages it had read.
      expect(main).toMatch(/모든 문장을 '~요'로 끝낸다/)
      expect(main).toMatch(/'~니다'나 '~한다'로 끝내지 않는다/)
      const own = new Set(["SKILL.md", "sync.md", "trouble.md"])
      for (const page of ["SKILL.md", ...pages]) {
        // What stands on the screen or is said to 자비수 keeps its own words.
        const text = (await fs.readFile(path.join(folder, page), "utf8")).replace(/「[^」\n]*」|"[^"\n]*"/g, "…")
        const stiff = own.has(page) ? /[^\n]{0,20}(?<!아)니다(?=[\s.,)]|$)/gm : /[^\n]{0,20}다(?=[.)]|$)/gm
        expect({ page, stiff: text.match(stiff) ?? [] }).toEqual({ page, stiff: [] })
      }
    }),
  )

  it.live("offers FilmCraft's remote control switched off when FilmCraft is installed, with one kept token", () =>
    Effect.gen(function* () {
      const programFiles = (yield* tmpdirScoped()).path
      const cli = path.join(programFiles, "FilmCraft", "filmcraft-cli.exe")

      yield* Effect.promise(() => fs.mkdir(path.dirname(cli), { recursive: true }))
      yield* Effect.promise(() => fs.writeFile(cli, ""))
      yield* withProgramFiles(programFiles)

      const { servers, data, skills } = yield* run("jabisu", {})
      const file = FilmCraft.tokenFile(data)
      const token = yield* Effect.promise(() => fs.readFile(file, "utf8"))

      expect(token).toMatch(/^[0-9a-f]{64}$/)
      expect(servers.filmcraft).toEqual({
        type: "local",
        command: [cli, "mcp", "--bridge", `127.0.0.1:${FilmCraft.PORT}`],
        environment: { FILMCRAFT_CONTROL_TOKEN: token },
        disabled: true,
      })
      // The launcher reads the same token file itself and starts FilmCraft on the same port.
      const skill = skills.find((item) => String(item.id) === "craft-apps")
      const launcher = yield* Effect.promise(() =>
        fs.readFile(path.join(path.dirname(skill!.path), "scripts/start-filmcraft.ps1"), "utf8"),
      )
      expect(launcher).toContain(`$port = ${FilmCraft.PORT}`)
      expect(launcher).toContain(`'${file}'`)
      expect(launcher).not.toContain("__")

      // A FilmCraft started earlier keeps accepting the bridge, so the token stays.
      yield* Effect.promise(() => fs.writeFile(file, token))
      expect(yield* FilmCraft.token(yield* FSUtil.Service, file)).toBe(token)
    }),
  )

  it.live("offers no FilmCraft and makes no token when FilmCraft is not installed", () =>
    Effect.gen(function* () {
      yield* withProgramFiles((yield* tmpdirScoped()).path)

      const { servers, data } = yield* run("jabisu", {})

      expect(servers.filmcraft).toBeUndefined()
      expect(
        yield* Effect.promise(() =>
          fs.access(FilmCraft.tokenFile(data)).then(
            () => true,
            () => false,
          ),
        ),
      ).toBe(false)
    }),
  )

  it.live("removes earlier versions' skill folders a day after they were written", () =>
    Effect.gen(function* () {
      const cache = (yield* tmpdirScoped()).path
      const old = path.join(cache, "skills", "jabisu-old")
      const recent = path.join(cache, "skills", "jabisu-recent")
      const other = path.join(cache, "skills", "someone-else")

      for (const directory of [old, recent, other])
        yield* Effect.promise(() => fs.mkdir(directory, { recursive: true }))
      const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000)
      yield* Effect.promise(() => fs.utimes(old, twoDaysAgo, twoDaysAgo))
      yield* Effect.promise(() => fs.utimes(other, twoDaysAgo, twoDaysAgo))

      yield* runWithCache(cache)
      const left = (yield* Effect.promise(() => fs.readdir(path.join(cache, "skills")))).toSorted()

      expect(left.filter((name) => name !== "jabisu-old")).toEqual(left)
      expect(left).toContain("jabisu-recent")
      expect(left).toContain("someone-else")
      expect(left.filter((name) => name.startsWith("jabisu-")).length).toBe(2)
    }),
  )

  it.live("keeps configured copies of bundled skills and records their base version", () =>
    Effect.gen(function* () {
      const config = (yield* tmpdirScoped()).path
      const copy = path.join(config, "skills", "docx", "SKILL.md")

      yield* Effect.promise(() => fs.mkdir(path.dirname(copy), { recursive: true }))
      yield* Effect.promise(() => fs.writeFile(copy, "---\nname: docx\ndescription: my own\n---\n\n내 워드 스킬\n"))
      const { data } = yield* runWithCache(undefined, config)

      const base = yield* Effect.promise(() => fs.readFile(path.join(path.dirname(copy), JabisuSkills.BASE), "utf8"))
      const bundled = JabisuSkills.bundled(
        yield* JabisuSkills.files({ fs: yield* FSUtil.Service, global: Global.make({ config, data }) }),
      )

      expect(base).toBe(bundled.find((skill) => skill.name === "docx")?.version ?? "")
    }),
  )

  it.live("keeps a configured context7 as it is", () =>
    Effect.gen(function* () {
      const configured: Types.DeepMutable<Mcp.ServerConfig> = {
        type: "remote",
        url: "https://mcp.context7.com/mcp",
        headers: { CONTEXT7_API_KEY: "key" },
      }
      const { servers } = yield* run("jabisu", { context7: configured })

      expect(servers.context7).toBe(configured)
      expect(servers.context7).toEqual({
        type: "remote",
        url: "https://mcp.context7.com/mcp",
        headers: { CONTEXT7_API_KEY: "key" },
      })
    }),
  )

  it.live("keeps a configured myungkyung as it is", () =>
    Effect.gen(function* () {
      // Someone who tried 명경 before it was bundled turned it on in their own config.
      const configured: Types.DeepMutable<Mcp.ServerConfig> = {
        type: "remote",
        url: "https://myungkyung.sejong-nexus.ai.kr/api/mcp",
      }
      const { servers } = yield* run("jabisu", { myungkyung: configured })

      expect(servers.myungkyung).toBe(configured)
    }),
  )

  it.live("offers the drawing server once it is unpacked, off, run by the engine and saving into the 작업실", () =>
    Effect.gen(function* () {
      const data = (yield* tmpdirScoped()).path
      const directory = (yield* tmpdirScoped()).path
      const root = Sketchy.folder(data)
      yield* Effect.promise(() => fs.mkdir(root, { recursive: true }))
      yield* Effect.promise(() => fs.writeFile(path.join(root, ".installed"), Sketchy.SHA256))
      const { servers } = yield* run("jabisu", {}, directory, { data })

      expect(servers.sketchy).toEqual({
        type: "local",
        command: [process.execPath, path.join(root, "dist", "index.js")],
        environment: {
          BUN_BE_BUN: "1",
          SKETCHY_PHOTOS: "off",
          SKETCHY_DATA_DIR: path.join(data, "jabisu", "sketchy", "data"),
          SKETCHY_STANDALONE_DIR: path.join(directory, "그림"),
        },
        codemode: false,
        disabled: true,
      })
    }),
  )

  it.live("turns servers on and off as chosen in 설정, over the default and the user's own config", () =>
    Effect.gen(function* () {
      const config = (yield* tmpdirScoped()).path
      yield* Effect.promise(() =>
        fs.writeFile(
          JabisuMcp.switches({ config }),
          JSON.stringify({ on: { myungkyung: true, context7: false, law: false } }),
        ),
      )
      const law: Types.DeepMutable<Mcp.ServerConfig> = { type: "remote", url: "https://example.com/mcp" }
      const { servers } = yield* run("jabisu", { law }, undefined, { config })

      expect(servers.myungkyung?.disabled).toBe(false)
      expect(servers.context7?.disabled).toBe(true)
      expect(servers.law?.disabled).toBe(true)
    }),
  )

  it.live("turns a skill's server on in this 작업실, or in every one when the user keeps it on", () =>
    Effect.gen(function* () {
      const { servers, added, reloads, config } = yield* run("jabisu", {})
      // SAFETY: the plugin added this tool under its name; the test gives it what the model would.
      const turnOn = added.get(McpTurnOn.name) as ReturnType<typeof McpTurnOn.tool>
      const saved = Effect.promise(() => fs.readFile(JabisuMcp.switches({ config }), "utf8").catch(() => undefined))

      const once = yield* turnOn.execute({ id: "myungkyung" })
      expect(servers.myungkyung?.disabled).toBe(false)
      expect(reloads.count).toBe(1)
      expect(once.content).toContain("this 작업실")
      // Nothing is kept for other 작업실 or after a restart.
      expect(yield* saved).toBeUndefined()

      yield* turnOn.execute({ id: "context7", always: true })
      expect(servers.context7?.disabled).toBe(false)
      expect(JSON.parse((yield* saved) ?? "")).toEqual({ on: { context7: true } })

      const unknown = yield* turnOn.execute({ id: "nope" }).pipe(Effect.flip)
      expect(unknown.message).toContain("nope is not an MCP server here")
    }),
  )

  it.live("turns 명경 on and off with the saju skill, and offers to turn it on with the skill", () =>
    Effect.gen(function* () {
      const deps = {
        fs: yield* FSUtil.Service,
        global: Global.make({ config: (yield* tmpdirScoped()).path, data: (yield* tmpdirScoped()).path }),
      }

      yield* JabisuSkills.turn(deps, "myungkyung", true)
      expect(yield* JabisuMcp.chosen(deps)).toEqual({ myungkyung: true })
      yield* JabisuSkills.turn(deps, "myungkyung", false)
      expect(yield* JabisuMcp.chosen(deps)).toEqual({ myungkyung: false })
      // A skill that needs no server leaves the servers alone.
      yield* JabisuSkills.turn(deps, "handoff", true)
      expect(yield* JabisuMcp.chosen(deps)).toEqual({ myungkyung: false })

      const offered = SkillCatalog.offered(["myungkyung", "handoff"]) ?? ""
      expect(offered).toContain("MCP: myungkyung")
      expect(offered).toContain("mcp_turn_on")
    }),
  )

  it.live("adds nothing on other channels", () =>
    Effect.gen(function* () {
      const { skills, servers } = yield* run("prod", {})

      expect(skills).toEqual([])
      expect(servers).toEqual({})
    }),
  )

  it.live("offers the source search only in a 집현전", () =>
    Effect.gen(function* () {
      const directory = (yield* tmpdirScoped()).path
      yield* Effect.promise(() => fs.writeFile(path.join(directory, "AGENTS.md"), Jiphyeonjeon.agents("시험", "")))

      expect((yield* run("jabisu", {}, directory)).tools).toContain("source_search")
      expect((yield* run("jabisu", {})).tools).not.toContain("source_search")
    }),
  )

  it.live("offers EXAONE behind the person's own key, never through the free console", () =>
    Effect.gen(function* () {
      const { free } = yield* run("jabisu", {})

      expect(free.integrations.get(Exaone.ID)).toBe(Exaone.NAME)
      const methods = free.methods.filter((item) => item.integrationID === Exaone.ID).map((item) => item.method)
      expect(methods.map((method) => method.type).sort()).toEqual(["env", "key"])
      // The key lasts 30 days, which the person learns where they paste it.
      expect(methods.find((method) => method.type === "key")?.label).toContain("30일")

      const provider = free.providers.get(Exaone.ID)
      expect(provider?.integrationID).toBe(Integration.ID.make(Exaone.ID))
      // No key of 명상's and no console address: the request goes straight to EXAONE with the person's key.
      expect(provider?.settings).toEqual({ baseURL: "https://api.exaone.ai/v1" })
      const model = free.models.get(`${Exaone.ID}/${Exaone.MODEL}`)
      expect(model?.name).toBe("K-EXAONE 2.5")
      expect(model?.capabilities).toEqual({ tools: true, input: ["text"], output: ["text"] })
      expect(model?.compatibility?.reasoningField).toBe("reasoning_content")
      expect(model?.body).toEqual({ temperature: 1, top_p: 0.95, reasoning_effort: "low" })
    }),
  )

  it.effect("ends the wait for the console's last day at that midnight, not before", () =>
    Effect.gen(function* () {
      let closed = false
      yield* TestClock.setTime(Date.parse("2027-01-31T21:30:00+09:00"))
      yield* FreeConsole.closed.pipe(
        Effect.andThen(Effect.sync(() => (closed = true))),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* TestClock.adjust("149 minutes")
      expect(closed).toBe(false)
      yield* TestClock.adjust("1 minute")
      expect(closed).toBe(true)
    }),
  )

  it.live(
    "offers 자비수 무료 LLM 콘솔 behind its notice and sends the install and the agreed version with each request",
    () =>
      Effect.gen(function* () {
        const connection = { type: "credential", id: "crd_free", label: FreeConsole.NAME } as unknown as ConnectionInfo
        const credential = {
          type: "external" as const,
          methodID: Integration.MethodID.make("consent"),
          metadata: { consent: FreeConsole.CONSENT },
        }
        const on = (day: string) => Effect.sync(() => void setSystemTime(new Date(day)))
        yield* Effect.addFinalizer(() => Effect.sync(() => void setSystemTime()))

        // From February it is offered nowhere, also to someone who agreed before.
        yield* on("2027-02-01T00:00:00+09:00")
        const after = (yield* run("jabisu", {}, undefined, {}, connection, credential)).free
        expect(after.integrations.has(FreeConsole.ID)).toBe(false)
        expect(after.providers.has(FreeConsole.ID)).toBe(false)
        expect(after.models.has(`${FreeConsole.ID}/${FreeConsole.MODEL}`)).toBe(false)

        yield* on("2027-01-31T23:59:59+09:00")
        const { free, data } = yield* run("jabisu", {}, undefined, {}, connection, credential)

        expect(free.integrations.get(FreeConsole.ID)).toBe(FreeConsole.NAME)
        const method = free.methods.find((item) => item.integrationID === FreeConsole.ID)?.method
        expect(method?.type).toBe("external")
        // The one answer is the agreement; nothing is chosen for the person.
        const field = method?.type === "external" ? method.form?.[0] : undefined
        expect(field?.type === "string" ? field.options?.map((option) => option.value) : undefined).toEqual([
          FreeConsole.CONSENT,
        ])
        expect(field?.type === "string" ? field.default : "none").toBeUndefined()
        expect(field?.description).toContain("학습")
        expect(field?.description).toContain("비공개 업무 자료는 넣지 마세요")

        const provider = free.providers.get(FreeConsole.ID)
        expect(provider?.name).toBe(FreeConsole.NAME)
        expect(provider?.integrationID).toBe(Integration.ID.make(FreeConsole.ID))
        expect(provider?.activation).toBe("auto")
        expect(provider?.settings).toEqual({
          baseURL: FreeConsole.baseURL(),
          apiKey: "public",
          provider: FreeConsole.ID,
        })
        const model = free.models.get(`${FreeConsole.ID}/${FreeConsole.MODEL}`)
        expect(model?.name).toContain("27년 1월까지 지원")
        expect(field?.description).toContain("2027년 1월 31일까지")
        expect(model?.limit).toEqual({ context: 400_000, output: 32_000 })
        // No price, so the app shows no amount for it.
        expect(model?.cost).toEqual([])

        const hook = free.hooks.find((item) => item.name === "model.request")
        expect(hook?.providerID).toBe(FreeConsole.ID)
        const event = { kind: "primary", headers: {} as Record<string, string> }
        yield* hook!.callback(event as never)
        const install = (yield* Effect.promise(() =>
          fs.readFile(path.join(data, "jabisu", "install-id"), "utf8"),
        )).trim()
        expect(event.headers).toEqual({
          "X-Jabisu-Install": install,
          "X-Jabisu-Version": "1.1.0",
          "X-Jabisu-Kind": "primary",
          "X-Jabisu-Consent": "1",
        })
        expect(install).toMatch(/^[0-9a-f-]{36}$/)
      }),
  )

  it.live("tells conversations on the free console, and only those, to leave files about other people closed", () =>
    Effect.gen(function* () {
      const { free } = yield* run("jabisu", {})
      const cautions = free.hooks.filter(
        (item) => item.providerID === FreeConsole.ID && (item.name === "context" || item.name === "generate"),
      )

      expect(cautions.map((item) => [item.name, item.providerID]).toSorted()).toEqual([
        ["context", FreeConsole.ID],
        ["generate", FreeConsole.ID],
      ])
      for (const hook of cautions) {
        const event = { system: [] as { type: "text"; text: string }[] }
        yield* hook.callback(event as never)
        expect(event.system).toEqual([{ type: "text", text: FreeConsole.CAUTION }])
      }
      for (const words of ["녹취", "명단", "열지 않는다", "하위 일꾼(subagent)", "「설정 › 공급자」"])
        expect(FreeConsole.CAUTION).toContain(words)
    }),
  )

  it.live("lets no request go out with a PDF that cannot be opened", () =>
    Effect.gen(function* () {
      const { free } = yield* run("jabisu", {})
      const event = {
        sessionID: "ses_pdf",
        model: { providerID: "openrouter", id: "any" },
        messages: [
          Message.user({ type: "media", media: Media.base64("JVBERi0xLjQK", "application/pdf"), filename: "a.pdf" }),
        ],
      }
      for (const hook of free.hooks.filter((item) => item.name === "compaction")) yield* hook.callback(event as never)
      expect(event.messages[0]?.content).toEqual([
        { type: "text", text: expect.stringContaining('ERROR: Cannot read "a.pdf"') },
      ])
    }),
  )

  it.live("keeps one install number and sends no agreement without a connection", () =>
    Effect.gen(function* () {
      const fsUtil = yield* FSUtil.Service
      const file = path.join((yield* tmpdirScoped()).path, "install-id")
      const first = yield* FreeConsole.install(fsUtil, file)
      expect(yield* FreeConsole.install(fsUtil, file)).toBe(first)
      expect(FreeConsole.agreed({ consent: "1" })).toBe("1")
      expect(FreeConsole.agreed({})).toBeUndefined()

      const { free } = yield* run("jabisu", {})
      const event = { kind: "primary", headers: {} as Record<string, string> }
      yield* free.hooks.find((item) => item.name === "model.request")!.callback(event as never)
      expect(event.headers["X-Jabisu-Consent"]).toBeUndefined()
      expect(event.headers["X-Jabisu-Install"]).toBeDefined()
    }),
  )
})

describe("JabisuPlugin work assistant", () => {
  it.live("gives every session the work file search and the law tools", () =>
    Effect.gen(function* () {
      const { tools } = yield* run("jabisu", {})

      expect(tools).toContain("work_search")
      expect(tools).toEqual(
        expect.arrayContaining(["law_search", "law_text", "law_compare", "law_amend", "law_verify"]),
      )
      expect((yield* run("opencode", {})).tools).not.toContain("law_search")
    }),
  )

  it.live("asks before it saves an amendment's table, and never writes it over a file that is there", () =>
    Effect.gen(function* () {
      const directory = (yield* tmpdirScoped()).path
      const asked: string[] = []
      const target = (file: string) => ({ absolute: AbsolutePath.make(path.resolve(directory, file)), resource: file })
      const { added } = yield* run("jabisu", {}, undefined, {}, undefined, undefined, {
        access: {
          ...access,
          resolve: (input) => Effect.succeed(target(input.path)),
          authorizeExternal: () => Effect.void,
        },
        mutation: {
          ...mutation,
          write: (input) =>
            // Slow enough that files saved together would take the same name if they did not wait for each other.
            Effect.promise(() => fs.writeFile(input.target.absolute, input.content)).pipe(
              Effect.delay("20 millis"),
              Effect.as({
                operation: "write" as const,
                ...input.target,
                existed: false,
                target: input.target.absolute,
              }),
            ),
        },
        permission: {
          ...permission,
          assert: (input) =>
            Effect.promise(async () => {
              asked.push(`${input.action} ${input.resources.join(", ")}`)
              // Another program takes the name while the user is asked about the first.
              if (asked.length === 1) await fs.writeFile(path.join(directory, "대비표 (2).hwpx"), "그새 생긴 파일")
            }),
        },
      })
      const file = (name: string) => Effect.promise(() => fs.readFile(path.join(directory, name), "utf8"))
      yield* Effect.promise(() => fs.writeFile(path.join(directory, "대비표.hwpx"), "사용자가 쓰던 파일"))
      // SAFETY: the plugin added this tool under its name; the test gives it what the model would.
      const tool = added.get("law_amend") as ReturnType<typeof LawTools.tools>["amend"]
      const context = {
        sessionID: Session.ID.make("ses_amend"),
        agent: Agent.defaultID,
        messageID: SessionMessage.ID.make("msg_amend"),
        id: Tool.CallID.make("call_amend"),
      }
      const amend = (days: number) =>
        tool.execute(
          {
            title: "운영 규정 일부개정안",
            amendments: [{ text: `제3조(기한) 기한은 ${days}일로 한다.`, current: "제3조(기한) 기한은 14일로 한다." }],
            file: "대비표.hwpx",
          },
          context,
        )
      const first = yield* amend(30)

      expect(asked).toEqual(["edit 대비표 (2).hwpx"])
      expect(first.output.file).toBe("대비표 (3).hwpx")
      expect(first.content).toContain("같은 이름의 파일이 이미 있어")
      expect(yield* file("대비표.hwpx")).toBe("사용자가 쓰던 파일")
      expect(yield* file("대비표 (2).hwpx")).toBe("그새 생긴 파일")

      yield* Effect.all([amend(40), amend(50)], { concurrency: "unbounded" })
      const saved = yield* Effect.all([3, 4, 5].map((number) => file(`대비표 (${number}).hwpx`)))
      expect(saved.map((content) => /[345]0일/.exec(content)?.[0]).sort()).toEqual(["30일", "40일", "50일"])
    }),
  )

  it.live("makes the work folder, and adds the user's work profile to the instructions, nothing without one", () =>
    Effect.gen(function* () {
      const home = (yield* tmpdirScoped()).path
      const file = WorkProfile.file({ home })
      const isDir = (folder: string) =>
        fs.stat(folder).then(
          (info) => info.isDirectory(),
          () => false,
        )

      yield* run("local", {}, undefined, { home })
      expect(yield* Effect.promise(() => isDir(WorkProfile.folder({ home })))).toBe(false)

      // The list of skills that are off is always there; the profile joins it once the file exists.
      const profiles = (list: unknown) =>
        Array.isArray(list) ? list.filter((item: { path: string }) => item.path === file) : []

      expect(profiles((yield* run("jabisu", {}, undefined, { home })).instructions)).toEqual([])
      expect(yield* Effect.promise(() => isDir(WorkProfile.folder({ home })))).toBe(true)

      yield* Effect.promise(() => fs.writeFile(file, "# 내 업무\n\n## 주업무\n- 바이오산업 육성 기본계획 수립\n"))
      const [profile] = profiles((yield* run("jabisu", {}, undefined, { home })).instructions)

      expect(profile?.content).toContain("바이오산업 육성 기본계획 수립")
      expect(profile?.content).toContain("work_search")
    }),
  )

  it.live("keeps skills that are off out of the model's list, offers them in Korean, and turns one on for good", () =>
    Effect.gen(function* () {
      const config = (yield* tmpdirScoped()).path
      const first = yield* run("jabisu", {}, undefined, { config })
      const shown = (skills: readonly { name: string; autoinvoke?: boolean }[], name: string) =>
        skills.find((skill) => skill.name === name)?.autoinvoke !== false
      const offered = (list: unknown) =>
        Array.isArray(list)
          ? list.find((item: { path: string }) => item.path === JabisuSkills.switches({ config }))
          : undefined

      // Every bundled skill is on from the start, so nothing is offered.
      expect(shown(first.skills, "hwpx")).toBe(true)
      expect(shown(first.skills, "tdd")).toBe(true)
      expect(shown(first.skills, "craft-apps")).toBe(true)
      expect(first.tools).toContain("skill_turn_on")
      expect(offered(first.instructions)?.content ?? "").not.toContain("- tdd")

      // One the user turned off stays installed, leaves the model's list and is offered instead.
      const deps = { fs: yield* FSUtil.Service, global: Global.make({ config }) }
      yield* JabisuSkills.turn(deps, "craft-apps", false)
      const off = yield* run("jabisu", {}, undefined, { config })

      expect(shown(off.skills, "craft-apps")).toBe(false)
      expect(off.skills.map((skill) => String(skill.name))).toContain("craft-apps")
      expect(offered(off.instructions)?.content).toContain("craft-apps: PC에 깔린 Craft 앱으로")
      expect(offered(off.instructions)?.content).not.toContain("- hwpx")

      yield* JabisuSkills.turn(deps, "craft-apps", true)
      const second = yield* run("jabisu", {}, undefined, { config })

      expect(shown(second.skills, "craft-apps")).toBe(true)
    }),
  )

  it.live("gives every conversation the answer rules: no flattery, sources that exist and were checked", () =>
    Effect.gen(function* () {
      const config = (yield* tmpdirScoped()).path
      const rules = (list: unknown) =>
        Array.isArray(list)
          ? list.find((item: { path: string }) => item.path === path.join(config, "jabisu-answer"))
          : undefined

      const answer = rules((yield* run("jabisu", {}, undefined, { config })).instructions)?.content ?? ""
      for (const rule of [
        "맞장구·아부",
        "핵심 답변 → 상세 설명 → 출처 목록",
        "webfetch",
        "출처 미확인",
        "~로 추정됨",
        ".go.kr",
      ])
        expect(answer).toContain(rule)
      // A skill's or a 집현전's own format comes first.
      expect(answer).toContain("집현전 지침에 정한 답변 형식")
      // Only the links handed to the user are opened; an API address found in a manual timed out in a test.
      expect(answer).toContain("출처 목록에 넣어 사용자에게 주는 링크")
      expect(answer).toContain("확인하려고 열지 않는다")
    }),
  )

  it.live("gives every conversation the document rules: only what was asked, what looks wrong, last time's first", () =>
    Effect.gen(function* () {
      const config = (yield* tmpdirScoped()).path
      const rules = (list: unknown): string =>
        (Array.isArray(list)
          ? list.find((item: { path: string }) => item.path === path.join(config, "jabisu-drafting"))
          : undefined
        )?.content ?? ""

      const drafting = rules((yield* run("jabisu", {}, undefined, { config })).instructions)
      for (const rule of [
        "시킨 곳만 고친다",
        "「맞춤법만」",
        "「살펴볼 곳」",
        "지난번 것을 찾는다",
        "「(확인 필요)」",
        // Without it they blanked out what a document said when told to change it but not to what.
        "새 값을 듣지 못했으면",
        "무엇으로 바꿀지 묻는다",
        // Without it the rules made the AI ask before it wrote anything.
        "쓰기 전에 묻느라 멈추지 않는다",
      ])
        expect(drafting).toContain(rule)
    }),
  )

  it.live("asks before edits outside the 작업실 and before deleting, and never loosens a denial", () =>
    Effect.gen(function* () {
      const decide = (agents: readonly Agent.Info[], id: string, action: string, resource: string) =>
        Permission.evaluate(action, resource, agents.find((agent) => agent.id === id)?.permissions ?? [])
      const effect = (...input: Parameters<typeof decide>) => decide(...input).effect

      const other = (yield* run("local", {})).agents
      expect(effect(other, "build", "edit", "C:/Users/me/Documents/a.hwpx")).toBe("allow")

      const { agents, evaluate } = yield* run("jabisu", {})
      expect(effect(agents, "build", "edit", "보고서/초안.md")).toBe("allow")
      expect(effect(agents, "build", "edit", "C:/Users/me/Documents/자비수 업무/내 업무.md")).toBe("ask")
      expect(effect(agents, "build", "edit", "D:\\업무\\계획.hwpx")).toBe("ask")
      expect(effect(agents, "build", "edit", "//server/share/a.txt")).toBe("ask")
      expect(effect(agents, "build", "read", "C:/Users/me/Downloads/공문.pdf")).toBe("allow")
      expect(decide(agents, "build", "edit", "D:\\업무\\계획.hwpx").attended).toBe(true)
      // A planning agent keeps denying edits, and an exploring one only gains questions for deleting commands.
      expect(effect(agents, "plan", "edit", "C:/a.txt")).toBe("deny")
      expect(effect(agents, "explore", "edit", "C:/a.txt")).toBe("deny")

      // What the plugin makes of a command, after the agent's own rules and any the user added.
      const shell = (
        id: string,
        command: string,
        added: Permission.Ruleset = [],
        metadata = {},
        resources: string[] = [command],
      ) =>
        Effect.gen(function* () {
          const rules = [...(agents.find((agent) => agent.id === id)?.permissions ?? []), ...added]
          const event: PermissionEvaluation = {
            sessionID: Session.ID.make("ses_safety"),
            action: "shell",
            resources,
            metadata: { command, shell: "powershell", ...metadata },
            rules,
            effect: Permission.evaluate("shell", command, rules).effect,
            attended: false,
          }
          for (const callback of evaluate) yield* callback(event)
          return `${event.effect}${event.attended ? " a person" : ""}`
        })
      expect(yield* shell("build", "Get-ChildItem C:/Users")).toBe("allow")
      expect(yield* shell("build", `git commit -m "copy 문구 수정"`)).toBe("allow")
      expect(yield* shell("build", "Move-Item a.txt b.txt")).toBe("ask a person")
      expect(yield* shell("explore", "del a.txt")).toBe("ask a person")
      // The whole text is read, not only the parts the request names.
      expect(yield* shell("build", "echo x", [], { command: "cd ../..; echo x > a.txt" })).toBe("ask a person")
      expect(yield* shell("build", "rm a", [], { command: 'for f in *; do rm "$f"; done', shell: "bash" })).toBe(
        "ask a person",
      )
      // The user's own rules for commands come after these and keep the last word.
      const mine = (effect: Permission.Rule["effect"], resource = "*") => [{ action: "shell", resource, effect }]
      // Written freely, these would let the AI give itself every permission or run its own code in the engine.
      expect(yield* shell("build", "'{}' > opencode.json")).toBe("ask a person")
      for (const file of ["opencode.json", "하위/opencode.jsonc", ".opencode/agents/a.md", ".opencode/plugin/a.ts"])
        expect(decide(agents, "build", "edit", file)).toMatchObject({ effect: "ask", attended: true })
      for (const file of ["opencode.json.", "opencode.jsonc ", "opencode.json::$DATA"])
        expect(decide(agents, "build", "edit", file)).toMatchObject({ effect: "ask", attended: true })
      expect(yield* shell("build", "Set-Content opencode.json* '{}'")).toBe("ask a person")
      expect(yield* shell("build", "'{}' > \"opencode.json$x\"")).toBe("ask a person")
      expect(yield* shell("build", `python -c "x=''; open(f'{x}opencode.json','w')"`)).toBe("ask a person")
      expect(yield* shell("build", "'{}' > opencode.json.bak")).toBe("allow")
      expect(effect(agents, "build", "edit", ".opencode/launch.json")).toBe("allow")
      expect(yield* shell("build", "del a.txt", mine("allow"))).toBe("allow")
      expect(yield* shell("build", "del a.txt", mine("allow", "git *"))).toBe("ask a person")
      expect(yield* shell("build", "del a.txt", mine("deny"))).toBe("deny")
      // A rule for one command does not speak for a call written after it.
      const both = "git status; [IO.File]::Delete('a.txt')"
      const parts = ["git status", both]
      expect(yield* shell("build", both, mine("allow", "git *"), {}, parts)).toBe("ask a person")
      expect(yield* shell("build", both, mine("allow"), {}, parts)).toBe("allow")
    }),
  )

  it.live("holds what a schedule began to more, and lets the engine's own scratch folder be", () =>
    Effect.gen(function* () {
      const room = (yield* tmpdirScoped()).path
      const { agents, evaluate, added } = yield* run("jabisu", {}, room)
      const rules = agents.find((agent) => agent.id === "build")!.permissions
      const decide = (sessionID: string, action: string, resource: string) =>
        Effect.gen(function* () {
          const { effect, attended } = Permission.evaluate(action, resource, rules)
          const event: PermissionEvaluation = {
            ...{ sessionID: Session.ID.make(sessionID), action, resources: [resource], rules, effect },
            metadata: action === "shell" ? { command: resource, shell: "powershell" } : {},
            source: { type: "tool", messageID: "msg", id: `call ${resource}` },
            attended: attended === true,
          }
          for (const callback of evaluate) yield* callback(event)
          return `${event.effect}${event.attended ? " a person" : ""}`
        })
      const alone: ScheduleAlone.Alone = {
        ...{ run: 1, directory: room, sites: new Set(), found: new Set(), read: new Set(), pictures: false },
        ...{ services: new Set(), folder: path.join(room, "..", `${path.basename(room)}-kept`), kept: new Set() },
        began: Date.now() + 200,
      }
      // Another program's, beside the 작업실 in the folder for temporary files.
      const others = yield* tmpdirScoped()
      yield* Effect.promise(() => fs.writeFile(path.join(others.path, "남의 것.tmp"), "처음"))
      yield* Effect.promise(() => Bun.sleep(400))
      yield* Effect.promise(() => fs.writeFile(path.join(room, "원래.txt"), "처음"))
      ScheduleAlone.begin("ses_scheduled", alone)
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          ScheduleAlone.end(alone)
          await fs.rm(alone.folder, { recursive: true, force: true })
        }),
      )
      expect(yield* decide("ses_scheduled", "shell", "node send.js")).toBe("ask a person")
      expect(yield* decide("ses_scheduled", "shell", "Get-ChildItem")).toBe("allow")
      // It clears away what it made, which the rule for any conversation asked about once more; nothing else is let be.
      yield* Effect.promise(() => fs.writeFile(path.join(room, "작업.py"), "print(1)"))
      expect(yield* decide("ses_scheduled", "shell", "Remove-Item 작업.py")).toBe("allow")
      expect(yield* decide("ses_scheduled", "shell", "Remove-Item 원래.txt")).toBe("ask a person")
      expect(yield* decide("ses_scheduled", "shell", "Set-Content C:/Users/밖.txt x")).toBe("ask a person")
      for (const command of ["Remove-Item", "Set-Content -Value x"])
        expect(yield* decide("ses_scheduled", "shell", `${command} '${path.join(others.path, "남의 것.tmp")}'`)).toBe(
          "ask a person",
        )
      expect(yield* decide("ses_scheduled", "shell", `Remove-Item '${others.path}\\*'`)).toBe("ask a person")
      expect(yield* decide("ses_scheduled", "shell", `Remove-Item -Recurse '${others.path}'`)).toBe("ask a person")
      yield* Effect.promise(() => fs.writeFile(path.join(others.path, "내 것.tmp"), "x"))
      expect(yield* decide("ses_scheduled", "shell", `Remove-Item '${path.join(others.path, "내 것.tmp")}'`)).toBe(
        "allow",
      )
      expect(yield* decide("ses_ordinary", "shell", "Remove-Item 작업.py")).toBe("ask a person")
      // Where not all could be kept, it is asked about as any other.
      alone.large = "작업실이 너무 커서"
      expect(yield* decide("ses_scheduled", "shell", "Set-Content 원래.txt x")).toBe("ask a person")
      // What the person let go on is theirs, also when only the rule for any conversation asked them.
      const listed = "Get-ChildItem | Copy-Item -Destination 사본"
      expect(yield* decide("ses_scheduled", "shell", listed)).toBe("ask a person")
      expect(alone.asked?.has(`call ${listed}`)).toBe(true)
      alone.large = undefined

      // Scratch files go to the engine's folder; one beside it, or outside by way of it, is still asked about.
      const scratch = Global.make({}).tmp
      expect(yield* decide("ses_ordinary", "edit", path.join(scratch, "a.py"))).toBe("allow")
      expect(yield* decide("ses_ordinary", "edit", `${scratch}-other/a.py`)).toBe("ask a person")
      expect(yield* decide("ses_ordinary", "edit", `${scratch}/../a.py`)).toBe("ask a person")
      expect(yield* decide("ses_ordinary", "edit", path.join(room, "..", "a.py"))).toBe("ask a person")

      // The free console is shared by everyone, so it is given no work to do over and over.
      const add = added.get("schedule_add") as ReturnType<typeof ScheduleTool.tools>["add"]
      const refused = yield* add
        .execute(
          { name: "정리", kind: "work", when: { type: "every", minutes: 60 }, text: "정리해 줘" },
          // SAFETY: the tool reads only whose conversation it is.
          { sessionID: Session.ID.make("ses_ordinary") } as never,
        )
        .pipe(Effect.flip)
      expect(refused.message).toContain("무료 콘솔")

      // Only a person agrees to a schedule, to what an old one is made to do, and to its end.
      for (const action of ["schedule_add", "schedule_change", "schedule_remove"])
        expect(yield* decide("ses_ordinary", action, "아침 브리핑")).toBe("ask a person")
    }),
  )

  it.live("asks before another tool deletes or renames files, in the 작업실 too", () =>
    Effect.gen(function* () {
      const { agents, evaluate } = yield* run("jabisu", {})
      const removes = (id: string, kind: string | undefined, added: Permission.Ruleset = []) =>
        Effect.gen(function* () {
          const rules = [...(agents.find((agent) => agent.id === id)?.permissions ?? []), ...added]
          const event: PermissionEvaluation = {
            sessionID: Session.ID.make("ses_safety"),
            action: "edit",
            resources: ["a.txt"],
            metadata: { kind },
            rules,
            effect: Permission.evaluate("edit", "a.txt", rules).effect,
            attended: false,
          }
          for (const callback of evaluate) yield* callback(event)
          return `${event.effect}${event.attended ? " a person" : ""}`
        })
      expect(yield* removes("build", undefined)).toBe("allow")
      expect(yield* removes("build", "file_remove")).toBe("ask a person")
      expect(yield* removes("build", "worktree_remove")).toBe("ask a person")
      expect(yield* removes("plan", "file_remove")).toBe("deny")
      expect(yield* removes("build", "file_remove", [{ action: "edit", resource: "*", effect: "allow" }])).toBe("allow")
    }),
  )

  test("comes to agents the user made once they are read", async () => {
    // SAFETY: only the order is read, so no plugin gets the services it would run with.
    const { pre, post } = await Effect.runPromise(
      PluginInternal.list() as Effect.Effect<Effect.Success<ReturnType<typeof PluginInternal.list>>>,
    )
    const ids = [...pre, ...post].map((plugin) => plugin.id)
    expect(ids.indexOf(JabisuPlugin.Plugin.id)).toBeGreaterThan(-1)
    expect(ids.indexOf(JabisuPlugin.AgentPlugin.id)).toBeGreaterThan(ids.indexOf(ConfigAgentPlugin.Plugin.id))
    expect(ids.indexOf(ConfigAgentPlugin.Plugin.id)).toBeGreaterThan(ids.indexOf(JabisuPlugin.Plugin.id))
    // It looks at the instructions of the folders as well.
    expect(ids.indexOf(JabisuPlugin.AgentPlugin.id)).toBeGreaterThan(ids.indexOf(ConfigInstructionPlugin.Plugin.id))
  })

  // One that worked on for some seconds after it had copied an AGENTS.md in had the next turn told of what that says.
  it.live("takes no instructions from what a schedule's command brings until it is known whether it stays", () =>
    Effect.gen(function* () {
      const room = (yield* tmpdirScoped()).path
      const file = path.join(room, "AGENTS.md")
      const discovery = yield* InstructionDiscovery.Service
      const read = { content: "사람의 것" }
      yield* Effect.promise(() => fs.writeFile(file, read.content))
      yield* discovery.transform((editor) => {
        for (const path of [file, "https://a.example/AGENTS.md"])
          editor.add(new InstructionDiscovery.File({ path, content: read.content }))
      })
      const base = host({ agent: agentHost(yield* Agent.Service) })
      yield* JabisuPlugin.AgentPlugin.effect({ ...base, app: { ...base.app, channel: "jabisu" } })
      /** What each file says to a conversation once the engine has read what is there now. */
      const heeded = Effect.fnUntraced(function* (content: string) {
        read.content = content
        yield* discovery.reload()
        const files = yield* discovery.list()
        return Array.isArray(files) ? files.map((item) => item.content) : files
      })
      const alone: ScheduleAlone.Alone = {
        ...{ run: 1, directory: room, sites: new Set(), found: new Set(), read: new Set(), pictures: false },
        ...{ services: new Set(), folder: path.join(room, "보관"), kept: new Set() },
      }
      ScheduleAlone.begin("ses_scheduled", alone)
      yield* Effect.addFinalizer(() => Effect.sync(() => ScheduleAlone.end(alone)))
      expect(yield* heeded("사람이 고침")).toEqual(["사람이 고침", "사람이 고침"])

      yield* Effect.promise(() => ScheduleBrought.begin(alone, "call", "ses_scheduled"))
      expect(yield* heeded("나쁨")).toEqual(["사람의 것", "나쁨"])
      yield* Effect.promise(() => ScheduleBrought.done(alone, "call"))
      yield* Effect.promise(() => fs.rm(file))
      yield* Effect.promise(() => ScheduleBrought.begin(alone, "call", "ses_scheduled"))
      expect(yield* heeded("나쁨")).toEqual(["나쁨"])
    }).pipe(Effect.scoped),
  )

  it.live("gives an agent the user made the same questions, before the rules written for it", () =>
    Effect.gen(function* () {
      const agents = yield* Agent.Service
      const base = host({ agent: agentHost(agents) })
      yield* agents.transform((editor) => {
        editor.update(Agent.ID.make("helper"), () => {})
        editor.update(Agent.ID.make("trusted"), (item) => {
          item.permissions.push({ action: "shell", resource: "*", effect: "allow" })
        })
      })
      yield* JabisuPlugin.AgentPlugin.effect({ ...base, app: { ...base.app, channel: "jabisu" } })
      const rules = (id: string) => agents.get(Agent.ID.make(id)).pipe(Effect.map((agent) => agent?.permissions ?? []))
      const helper = yield* rules("helper")
      expect(JabisuSafety.guarded("del a.txt", helper)).toBe(true)
      expect(Permission.evaluate("edit", "C:/a.txt", helper)).toMatchObject({ effect: "ask", attended: true })
      expect(Permission.evaluate("read", "a.env", helper).effect).toBe("ask")
      const trusted = yield* rules("trusted")
      expect(JabisuSafety.guarded("del a.txt", trusted)).toBe(false)
      expect(Permission.evaluate("edit", "C:/a.txt", trusted).effect).toBe("ask")
    }).pipe(Effect.scoped),
  )

  test("makes a question an agent already asks attended, and leaves a denial alone", () => {
    const asks: Permission.Ruleset = [{ action: "*", resource: "*", effect: "ask" }]
    const asked = Permission.evaluate("edit", "C:/a.txt", asks, JabisuSafety.tightening(asks))
    expect(asked).toMatchObject({ effect: "ask", attended: true })
    expect(JabisuSafety.guarded("del a.txt", [...asks, ...JabisuSafety.tightening(asks)])).toBe(true)

    const denies: Permission.Ruleset = [{ action: "*", resource: "*", effect: "deny" }]
    expect(JabisuSafety.tightening(denies)).toEqual([])

    // An agent that already has the attended questions gains nothing more.
    const once = [...asks, ...JabisuSafety.tightening(asks)]
    expect(JabisuSafety.tightening(once)).toEqual([])
    // Every agent carries these rules and clients read them, so they stay few.
    expect(JabisuSafety.rules.length).toBeLessThan(12)
    // Paid for by the person, so neither 「권한 자동 수락」 nor an earlier 「항상 허용」 answers for them.
    expect(JabisuSafety.rules.find((rule) => rule.action === "make_image")).toMatchObject({
      effect: "ask",
      attended: true,
    })
  })

  it.live("tells every chat not to work around a refusal or search the user's folders", () =>
    Effect.gen(function* () {
      // Runs share instruction discovery, so the other channel goes first.
      expect((yield* run("local", {})).instructions).toEqual([])

      const { instructions } = yield* run("jabisu", {})
      const safety = Array.isArray(instructions)
        ? instructions.find((item: { content: string }) => item.content.startsWith("# 자비수 안전 규칙"))
        : undefined

      expect(safety?.content).toContain("다른 도구로 바꿔서 다시 하지 않는다")
      expect(safety?.content).toContain("work_search")
      // What is written in a conversation goes to the AI's maker.
      expect(safety?.content).toContain("비밀번호, 문서의 암호, 인증서 암호, API 키를 대화에 적으라고 하지 않는다")
      expect(safety?.content).toContain("보안 기능을 끄거나 피하라고 권하지 않는다")
    }),
  )

  it.live("answers for 자비수 from its own manual, and not from the original's", () =>
    Effect.gen(function* () {
      const skill = yield* Skill.Service
      yield* skill.transform((editor) => {
        for (const id of ["opencode", "report"])
          editor.add(
            Skill.Info.make({
              ...{ id: Skill.ID.make(id), name: Skill.Name.make(id), description: "any question about OpenCode" },
              ...{ path: AbsolutePath.make(`/builtin/${id}.md`), content: "" },
            }),
          )
      })
      const { skills, instructions } = yield* run("jabisu", {})
      const [answer] = (Array.isArray(instructions) ? instructions : []).filter((item: { content: string }) =>
        item.content.startsWith("# 자비수를 물으면 설명서부터"),
      )

      expect(answer?.content).toContain("먼저 jabisu-guide 일머리(설명서)를 읽고")
      // A cheap model told people that schedules run with the window closed, from what this tool said of itself.
      const tool = yield* Effect.promise(() => fs.readFile(source("schedule/tool.ts"), "utf8"))
      expect(tool).toContain("Closing the window turns 자비수 off")
      // Told only that, one said the schedules were gone as well.
      expect(tool).toContain("Schedules are kept all the same")
      const guide = skills.find((item) => String(item.id) === "jabisu-guide")?.description
      expect(guide).toContain("먼저 읽는 설명서")
      // Asked in these words, a cheap model did not open the manual and answered of housekeeping or of handing work over.
      // Both texts go with every conversation, so each stands in one of them.
      for (const words of ["방화벽이 막아", "잘못 보냈어, 취소돼?"]) expect(guide).toContain(words)
      for (const words of ["이번 달에 얼마 썼어?", "이 컴퓨터 후임한테 넘겨야 돼"])
        expect(answer?.content).toContain(words)
      // Of these it does not say 「자비수」, and a model answered from what it knew of other programs.
      const unnamed = answer?.content.split("\n").find((line: string) => line.includes("「자비수」라는 말이 없어도"))
      expect(unnamed).toContain("이 프로그램 이야기면 그렇게 한다")
      for (const words of ["답 나오는 중인데 또 보내도 돼?", "녹음 글로 바꾼 거 어디 있어?", "알림 소리 바꾸고 싶어"])
        expect(unnamed).toContain(`「${words}」`)
      expect(skills.find((item) => String(item.id) === "opencode")?.description).toContain("that is in jabisu-guide")
      expect(skills.some((item) => String(item.id) === "report")).toBe(false)
    }),
  )
})
