/// <reference path="../markdown.d.ts" />
/// <reference path="./jabisu/assets.d.ts" />

export * as JabisuPlugin from "./jabisu.js"

import { SystemPart, ToolFailure } from "@opencode/ai"
import { define } from "@opencode/plugin/effect/plugin"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Hash } from "@opencode/util/hash"
import { freeOpen } from "@opencode/util/jabisu-free"
import { Effect, Option, Semaphore, Stream } from "effect"
import { HttpClient } from "effect/http"
import os from "os"
import path from "path"
import { Agent } from "../agent.js"
import { SkillFile } from "../config/plugin/skill-file.js"
import { FileAccess } from "../file-access.js"
import { FileMutation } from "../file-mutation.js"
import { Watcher } from "../filesystem/watcher.js"
import { InstructionDiscovery } from "../instruction-discovery.js"
import { Integration } from "../integration.js"
import { Permission } from "../permission.js"
import { JabisuAnswer } from "./jabisu/answer.js"
import { FilmCraft } from "./jabisu/filmcraft.js"
import { JabisuDrafting } from "./jabisu/drafting.js"
import { GuideState } from "./jabisu/guide-state.js"
import { Exaone } from "./jabisu/exaone.js"
import { FileName } from "./jabisu/file-name.js"
import { FreeConsole } from "./jabisu/free-console.js"
import { Jiphyeonjeon } from "./jabisu/jiphyeonjeon.js"
import { LawTools } from "./jabisu/law/tools.js"
import { ImageTool } from "./jabisu/image/tool.js"
import { SvgTool } from "./jabisu/svg/tool.js"
import { JabisuMcp } from "./jabisu/mcp-switches.js"
import { McpTurnOn } from "./jabisu/mcp-turn-on.js"
import { JabisuPdf } from "./jabisu/pdf.js"
import { JabisuCommand } from "./jabisu/command.js"
import { JabisuSafety } from "./jabisu/safety.js"
import { JabisuWorkflow } from "./jabisu/workflow.js"
import { ScheduleAlone } from "./jabisu/schedule/alone.js"
import { ScheduleBrought } from "./jabisu/schedule/brought.js"
import { ScheduleGuard } from "./jabisu/schedule/guard.js"
import { ScheduleStore } from "./jabisu/schedule/store.js"
import { ScheduleTool } from "./jabisu/schedule/tool.js"
import { Sketchy } from "./jabisu/sketchy.js"
import { SkillCatalog } from "./jabisu/skill-catalog.js"
import { SkillTurnOn } from "./jabisu/skill-turn-on.js"
import { JabisuSkills } from "./jabisu/skills.js"
import { SourceSearch } from "./jabisu/source-search.js"
import { OpenRouter } from "../tool/openrouter.js"
import { Brought } from "./jabisu/work/brought.js"
import { WorkProfile } from "./jabisu/work/profile.js"
import { WorkCard } from "./jabisu/work/card-tool.js"
import { WorkDay } from "./jabisu/work/day-tool.js"
import { WorkSearch } from "./jabisu/work/search-tool.js"
import { WorkSettings } from "./jabisu/work/settings.js"

// 자비수(諮備秀) ships six of Matt Pocock's skills (mattpocock/skills 1.3.1, MIT — jabisu/LICENSE.mattpocock-skills),
// the hwpx skill (jkf87/hwpx-skill, MIT — jabisu/LICENSE.hwpx-skill), its own docx, xlsx, pptx, craft-apps and
// myungkyung skills, and offers Context7, 명경 (명상's saju server), and FilmCraft when it is installed, as MCP servers
// that stay off until the user turns them on. Sketchy (ddkbs/sketchy, MIT — jabisu/LICENSE.sketchy), which draws
// explanations by hand, is downloaded the first time it is used. Other channels get none of these.

// 명경(明鏡) computes saju charts on 명상's server; its tool names and inputs are a public promise and only grow.
const MYUNGKYUNG_URL = "https://myungkyung.sejong-nexus.ai.kr/api/mcp"

const OPENCODE_DESCRIPTION =
  "Only for editing the settings files 자비수 shares with OpenCode when the user asks for that by name: opencode.json, agents, commands, plugins, MCP servers. 자비수 reads only the person's own, in ~/.config/opencode, and none in a 작업실 folder. Never for how to use 자비수, its menus, errors, conversations or files; that is in jabisu-guide."

// A folder another 자비수 version wrote may still be in use by that version for a while.
const STALE_MS = 86_400_000

export const Plugin = define({
  id: "jabisu.defaults",
  effect: Effect.fn(function* (ctx) {
    if (ctx.app.channel !== "jabisu") return
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const contents = yield* JabisuSkills.files({ fs, global })
    // Skills point at their sibling files by relative path, so the bundle is written out once per content version.
    const parent = path.join(global.cache, "skills")
    const root = path.join(
      parent,
      `jabisu-${Hash.fast(contents.map((file) => `${file.path}\0${Hash.fast(Buffer.from(file.content))}`).join("\0"))}`,
    )

    for (const file of contents) {
      const target = path.join(root, file.path)

      if (yield* fs.exists(target).pipe(Effect.orElseSucceed(() => false))) continue
      yield* fs
        .writeWithDirs(target, file.content)
        .pipe(Effect.catchCause((cause) => Effect.logWarning("failed to write bundled skill file", { target, cause })))
    }

    // Earlier versions' folders are no longer used once a day has passed since they were written.
    const now = Date.now()
    const entries = yield* fs.readDirectoryEntries(parent).pipe(Effect.orElseSucceed(() => []))

    yield* Effect.forEach(
      entries.filter((entry) => entry.type === "directory" && entry.name.startsWith("jabisu-")),
      (entry) =>
        Effect.gen(function* () {
          const directory = path.join(parent, entry.name)

          if (directory === root) return
          const written = Option.getOrUndefined((yield* fs.stat(directory)).mtime)?.getTime() ?? now

          if (now - written > STALE_MS) yield* fs.remove(directory, { recursive: true })
        }).pipe(Effect.ignore),
    )

    // Copies the user made by hand count as made from this version, so a later change of that skill is noticed.
    yield* JabisuSkills.baseline({ fs, global }, JabisuSkills.bundled(contents))

    // Each bundled skill by its folder name, which the catalog and the user's choices use.
    const skills = contents.flatMap((file) => {
      if (path.posix.basename(file.path) !== "SKILL.md" || typeof file.content !== "string") return []
      const parsed = SkillFile.parse(root, path.join(root, file.path), file.content)

      return parsed._tag === "Parsed" ? [{ folder: path.posix.dirname(file.path), skill: parsed.skill }] : []
    })

    // Skills that are off stay installed but are not offered to the model, which suggests them from a short list
    // instead; the user's choices apply as soon as they change.
    const choices = { value: yield* JabisuSkills.chosen({ fs, global }) }
    const off = () => skills.flatMap(({ folder }) => (SkillCatalog.isOn(folder, choices.value) ? [] : [folder]))

    // The AI asks before it changes files outside the 작업실 or deletes files. Runs after the built-in agents are made
    // and before configured ones, so a user's own permission rules still have the last word.
    yield* ctx.agent.transform((editor) => {
      for (const agent of editor.list())
        editor.update(agent.id, (item) =>
          item.permissions.push(...JabisuSafety.tightening(item.permissions).map((rule) => ({ ...rule }))),
        )
    })

    // A schedule's conversation works alone, so it is asked about a few things more, and its files are kept as they were
    // before the question below is whether a command writes over them.
    const discovery = yield* InstructionDiscovery.Service
    yield* ScheduleGuard.install(ctx, {
      reread: discovery.reload(),
      fs,
      directory: ctx.location.directory,
      data: global.data,
      temporary: os.tmpdir(),
      folders: WorkSettings.roots({ fs, global }).pipe(
        Effect.map((roots) => roots.map((root) => root.folder)),
        Effect.orElseSucceed(() => []),
      ),
      own: {
        folders: [root, path.join(global.data, "jabisu", "python")],
        modules: new Set(
          contents.flatMap((file) => (file.path.endsWith(".py") ? [path.posix.basename(file.path, ".py")] : [])),
        ),
      },
    })

    // Which commands change files is read from the whole command, since its parts do not say which folder it went to.
    yield* ctx.permission.hook("evaluate", (event) =>
      Effect.sync(() => {
        if (event.effect === "deny") return
        const { kind } = event.metadata ?? {}
        if (typeof kind === "string" && JabisuSafety.REMOVES.includes(kind)) {
          if (!event.resources.some((resource) => JabisuSafety.guarded(resource, event.rules, event.action))) return
          event.effect = "ask"
          event.attended = true
          return
        }
        // The engine tells the AI to keep its scratch files in this folder, which is not the user's.
        if (
          event.action === "edit" &&
          event.effect === "ask" &&
          event.resources.every((file) => path.isAbsolute(file) && FSUtil.contains(global.tmp, path.resolve(file))) &&
          event.resources.every((file) => JabisuSafety.asks(file, event.rules))
        ) {
          event.effect = "allow"
          event.attended = false
          return
        }
        if (event.action !== "shell") return
        // A schedule's guard has looked at the command and knows what the run itself made. Asked about here as well, one
        // that cleared its own files away waited a day for an answer.
        if (ScheduleAlone.keeps(event.sessionID)) return
        // The whole text is named beside its parts when some of it is no part, such as a call. A rule for the command
        // it starts with, such as `git *`, was not written for the rest.
        const whole = (resource: string) => event.resources.length > 1 && resource === event.resources.at(-1)
        const guarded = event.resources.some((resource) =>
          JabisuSafety.guarded(
            whole(resource) && resource === String(event.metadata?.command ?? "").trim() ? `\0${resource}` : resource,
            event.rules,
          ),
        )
        if (!guarded) return
        const { command, workdir, shell } = event.metadata ?? {}
        const change = JabisuCommand.changes(typeof command === "string" ? command : event.resources.join("\n"), {
          powershell: typeof shell === "string" ? /^(?:powershell|pwsh)$/i.test(shell) : process.platform === "win32",
          directory: typeof workdir === "string" ? workdir : ctx.location.directory,
          inside: (file) =>
            !JabisuSafety.settings(file) &&
            (FSUtil.contains(ctx.location.directory, file) ||
              (path.dirname(ctx.location.project.directory) !== ctx.location.project.directory &&
                FSUtil.contains(ctx.location.project.directory, file))),
        })
        if (!change) return
        event.effect = "ask"
        event.attended = true
        event.message ??= ScheduleAlone.unkept(event.sessionID)
        if (event.source?.type === "tool") ScheduleAlone.asks(event.sessionID, event.source.id)
      }),
    )

    // Runs after the built-in skills and before configured ones, so a user's skill with the same name replaces these.
    yield* ctx.skill.transform((editor) => {
      const hidden = new Set(off())

      for (const { folder, skill } of skills) editor.add(hidden.has(folder) ? { ...skill, autoinvoke: false } : skill)
      // The original's own two would answer for 자비수: one sends a report to the original's makers, and the other tells
      // of menus that are not here. What it says of the files of the settings holds here too.
      editor.remove("report")
      editor.update("opencode", (skill) => {
        skill.description = OPENCODE_DESCRIPTION
      })
    })
    yield* ctx.tool.transform((editor) => editor.add(SkillTurnOn.tool({ fs, global })))
    yield* GuideState.install(ctx, { fs, global })
    yield* JabisuPdf.install(ctx, { fs, global })

    // Which MCP servers are on: the user's choices in 설정, which hold for every 작업실, and the servers a skill turned
    // on in this 작업실 until 자비수 restarts.
    const servers = { chosen: yield* JabisuMcp.chosen({ fs, global }), kept: new Set<string>() }
    yield* ctx.tool.transform((editor) =>
      editor.add(
        McpTurnOn.tool(
          { fs, global },
          {
            keep: (id) => void servers.kept.add(id),
            reload: Effect.suspend(() => ctx.mcp.reload()),
            servers: Effect.suspend(() => ctx.mcp.list()).pipe(
              Effect.map((result) => result.data),
              Effect.orElseSucceed(() => []),
            ),
          },
        ),
      ),
    )
    // FilmCraft's remote control needs its token, which is made only once FilmCraft is installed.
    const filmcraft = FilmCraft.cli(process.env.ProgramFiles ?? "C:\\Program Files")
    const filmcraftServer = (yield* fs.exists(filmcraft).pipe(Effect.orElseSucceed(() => false)))
      ? yield* FilmCraft.token(fs, FilmCraft.tokenFile(global.data)).pipe(
          Effect.map((token) => FilmCraft.server(filmcraft, token)),
          Effect.catchCause((cause) =>
            Effect.logWarning("failed to prepare FilmCraft's remote control", { cause }).pipe(Effect.as(undefined)),
          ),
        )
      : undefined

    // 자비수 무료 LLM 콘솔 appears once the person agrees to its notice in the connect dialog; each request then
    // carries this install's number and the notice version it agreed to, which the console checks and counts by.
    const installID = yield* FreeConsole.install(fs, path.join(global.data, "jabisu", "install-id"))
    // From the day it closes the app offers it nowhere, also to those who agreed before.
    yield* ctx.integration.transform((editor) => {
      if (!freeOpen(Date.now())) return
      editor.update(FreeConsole.ID, (integration) => {
        integration.name = FreeConsole.NAME
      })
      editor.method.update({ integrationID: FreeConsole.ID, method: FreeConsole.method })
    })
    yield* ctx.provider.transform((providers) => {
      if (!freeOpen(Date.now())) return
      providers.update(FreeConsole.ID, (provider) => {
        provider.name = FreeConsole.NAME
        provider.integrationID = Integration.ID.make(FreeConsole.ID)
        provider.activation = "auto"
        provider.package = "@opencode/ai/providers/openai-compatible"
        provider.settings = { baseURL: FreeConsole.baseURL(), apiKey: "public", provider: FreeConsole.ID }
      })
      providers.models.update(FreeConsole.ID, FreeConsole.MODEL, (model) => {
        model.name = FreeConsole.MODEL_NAME
        model.capabilities = { tools: true, input: ["text"], output: ["text"] }
        model.limit = { context: FreeConsole.CONTEXT, output: FreeConsole.OUTPUT }
      })
    })
    // An app left on over that midnight drops it too.
    if (freeOpen(Date.now()))
      yield* FreeConsole.closed.pipe(
        Effect.andThen(ctx.integration.reload()),
        Effect.andThen(ctx.provider.reload()),
        Effect.forkScoped,
      )
    yield* ctx.session.hook(
      "model.request",
      (event) =>
        Effect.gen(function* () {
          const connection = yield* ctx.integration.connection.active(FreeConsole.ID)
          const credential = connection
            ? yield* ctx.integration.connection.resolve(connection).pipe(Effect.orElseSucceed(() => undefined))
            : undefined
          const consent = credential?.type === "external" ? FreeConsole.agreed(credential.metadata) : undefined
          event.headers["X-Jabisu-Install"] = installID
          event.headers["X-Jabisu-Version"] = ctx.app.version
          // Titles and summaries the engine asks for on its own are not the person's questions.
          event.headers["X-Jabisu-Kind"] = event.kind
          if (consent) event.headers["X-Jabisu-Consent"] = consent
        }),
      { providerID: FreeConsole.ID },
    )
    // A conversation on the console, and any worker it starts there, is told to leave files about other people alone.
    const caution = (event: SessionHooks["context"]) =>
      Effect.sync(() => {
        event.system.push(SystemPart.make(FreeConsole.CAUTION))
      })
    yield* ctx.session.hook("context", caution, { providerID: FreeConsole.ID })
    yield* ctx.session.hook("generate", caution, { providerID: FreeConsole.ID })

    // EXAONE is not in the model catalog: its provider and one model are defined here, behind the person's own key.
    yield* ctx.integration.transform((editor) => {
      editor.update(Exaone.ID, (integration) => {
        integration.name = Exaone.NAME
      })
      editor.method.update({ integrationID: Exaone.ID, method: Exaone.method })
      editor.method.update({ integrationID: Exaone.ID, method: { type: "env", names: [Exaone.ENV] } })
    })
    yield* ctx.provider.transform((providers) => {
      providers.update(Exaone.ID, (provider) => {
        provider.name = Exaone.NAME
        provider.integrationID = Integration.ID.make(Exaone.ID)
        provider.package = "@opencode/ai/providers/openai-compatible"
        provider.settings = { baseURL: Exaone.URL }
      })
      providers.models.update(Exaone.ID, Exaone.MODEL, (model) => {
        model.name = Exaone.MODEL_NAME
        model.capabilities = { tools: true, input: ["text"], output: ["text"] }
        model.limit = { context: Exaone.CONTEXT, output: Exaone.OUTPUT }
        model.compatibility = { reasoningField: "reasoning_content", ...model.compatibility }
        model.body = { ...Exaone.BODY, ...model.body }
      })
    })

    // Sketchy draws explanations by hand. It is downloaded the first time it is wanted, so its server exists only
    // once it is unpacked; each 작업실 runs its own, saving drawings into that 작업실 where the app's browser opens them.
    const http = yield* HttpClient.HttpClient
    const permission = yield* Permission.Service
    const sketchyRoot = Sketchy.folder(global.data)
    const sketchy = { ready: yield* Sketchy.installed(fs, sketchyRoot) }
    yield* ctx.tool.transform((editor) =>
      editor.add(
        Sketchy.tool({
          ready: Effect.sync(() => sketchy.ready),
          ask: (context) =>
            permission
              .assert({
                action: Sketchy.ACTION,
                resources: [Sketchy.URL],
                save: [],
                metadata: { megabytes: Math.round(Sketchy.BYTES / 1_000_000) },
                sessionID: context.sessionID,
                agent: context.agent,
                source: { type: "tool", messageID: context.messageID, id: context.id },
              })
              .pipe(
                Effect.mapError(
                  (error) => new ToolFailure({ message: "The user did not approve the download.", error }),
                ),
              ),
          install: Sketchy.install({ fs, http }, sketchyRoot).pipe(
            Effect.tap(() => Effect.sync(() => void (sketchy.ready = true))),
          ),
          start: Effect.gen(function* () {
            servers.kept.add(Sketchy.ID)
            yield* ctx.mcp.reload()
            for (const _ of Array.from({ length: 40 })) {
              const status = (yield* ctx.mcp.list().pipe(
                Effect.map((result) => result.data),
                Effect.orElseSucceed(() => []),
              )).find((server) => server.name === Sketchy.ID)?.status

              // Connected is not yet callable: the registry takes the server's tools a moment after it announces
              // them, and a step that starts in between is told the tool does not exist.
              if (status?.status === "connected") {
                if ((yield* ctx.tool.list()).some((tool) => tool.options?.namespace === Sketchy.ID)) return undefined
              } else if (status && status.status !== "pending")
                return status.status === "failed" || status.status === "needs_auth"
                  ? `${status.status}: ${status.error}`
                  : status.status
              yield* Effect.sleep(500)
            }
            return "still starting after 20 seconds"
          }),
        }),
      ),
    )

    // Configured servers are applied before this plugin, so a configured context7, myungkyung, filmcraft or sketchy is
    // kept as it is.
    yield* ctx.mcp.transform((editor) => {
      if (!editor.get("context7"))
        editor.set("context7", { type: "remote", url: "https://mcp.context7.com/mcp", disabled: true })

      // 명경 is on or off with the saju skill, which is on from the start.
      if (!editor.get("myungkyung"))
        editor.set("myungkyung", {
          type: "remote",
          url: MYUNGKYUNG_URL,
          disabled: SkillCatalog.ENTRIES.myungkyung?.on !== true,
        })

      if (filmcraftServer && !editor.get("filmcraft")) editor.set("filmcraft", filmcraftServer)

      if (sketchy.ready && !editor.get(Sketchy.ID))
        editor.set(Sketchy.ID, Sketchy.server(process.execPath, sketchyRoot, global.data, ctx.location.directory))

      // A choice made in 설정 holds over the default and the user's config alike; a server turned on here stays on.
      for (const [name] of editor.list()) {
        const on = servers.kept.has(name) || servers.chosen[name]
        if (on !== undefined) editor.update(name, (server) => void (server.disabled = !on))
      }
    })

    // A 집현전's sessions search its sources; its AGENTS.md, loaded as their instructions, says to use the tool and cite.
    const agents = yield* fs
      .readFileStringSafe(path.join(ctx.location.directory, "AGENTS.md"))
      .pipe(Effect.orElseSucceed(() => undefined))
    if (agents && Jiphyeonjeon.isJiphyeonjeon(agents)) {
      // A 집현전 made by an older version gets this version's rules before its sessions read them.
      yield* Jiphyeonjeon.refresh({ fs, global }, ctx.location.directory, agents)
      yield* ctx.tool.transform((editor) => editor.add(SourceSearch.tool({ fs, global }, ctx.location.directory)))
    }

    // Every session can find files in the work folders the user chose; the server's indexer keeps them indexed.
    yield* ctx.tool.transform((editor) => {
      editor.add(WorkSearch.tool(global))
      editor.add(WorkCard.tool({ fs, global }))
      editor.add(WorkDay.tool({ global, session: ctx.session, directory: ctx.location.directory }))
    })

    // Every session can look up laws in the official database and check the articles an answer cites. A comparison
    // table it is asked to save is written like any edit, with the same approval.
    const access = yield* FileAccess.Service
    const mutation = yield* FileMutation.Service
    const place = (file: string) => access.resolve({ path: FileName.writable(file), kind: "file" })
    const unsaved = (file: string) =>
      Effect.mapError((error: unknown) => new ToolFailure({ message: `Unable to save ${file}`, error }))
    const approveSaving = (file: string, context: Parameters<LawTools.Save>[2]) =>
      Effect.gen(function* () {
        const target = yield* place(file)

        yield* access.authorizeExternal([target], context)
        yield* permission.assert({
          action: "edit",
          resources: [target.resource],
          save: ["*"],
          sessionID: context.sessionID,
          agent: context.agent,
          source: { type: "tool", messageID: context.messageID, id: context.id },
        })
      }).pipe(unsaved(file))
    const write = (file: string, bytes: Uint8Array) =>
      Effect.gen(function* () {
        const target = yield* place(file)
        yield* mutation.write({ target, content: bytes })

        return target.resource
      }).pipe(unsaved(file))
    const save: LawTools.Save = (file, bytes, context) =>
      approveSaving(file, context).pipe(Effect.andThen(write(file, bytes)))
    const exists = (file: string) =>
      place(file).pipe(
        Effect.flatMap((target) => fs.existsSafe(target.absolute)),
        Effect.orElseSucceed(() => false),
      )
    // A table is a new file each time: one that has the name may be the user's own work. Another may take the name while
    // the user is asked, so it is looked for again, and files saved together look one after another.
    const saving = Semaphore.makeUnsafe(1)
    const saveNew: LawTools.Save = (file, bytes, context) =>
      FileName.free(file, exists).pipe(
        Effect.flatMap((name) => approveSaving(name, context)),
        Effect.andThen(
          FileName.free(file, exists).pipe(
            Effect.flatMap((name) => write(name, bytes)),
            saving.withPermit,
          ),
        ),
      )
    const law = LawTools.tools({ fs, global, http, save: saveNew })
    yield* ctx.tool.transform((editor) => {
      editor.add(law.search)
      editor.add(law.text)
      editor.add(law.compare)
      editor.add(law.amend)
      editor.add(law.verify)
    })

    // 「행정 그림 그리기」: an SVG the model wrote in the 작업실 is drawn as a PNG for 한글 and slides, read and saved with
    // the same approvals as the read and edit tools.
    const open: SvgTool.Dependencies["open"] = (file, context) => {
      const failure = (error: unknown) =>
        new ToolFailure({ message: `그림 파일을 읽지 못했어요: ${file} (Unable to read the SVG)`, error })
      return Effect.gen(function* () {
        const target = yield* access.authorizeRead(file, context)
        const info = yield* fs.stat(target.absolute)
        return {
          size: Number(info.size),
          text: fs.readFileString(target.absolute).pipe(Effect.mapError(failure)),
        }
      }).pipe(Effect.mapError(failure))
    }
    yield* ctx.tool.transform((editor) => editor.add(SvgTool.tool({ open, save })))

    // 「말로 시켜 그림 만들기」: painted by an image model on the person's own OpenRouter key, asked each time it costs them.
    yield* ctx.tool.transform((editor) =>
      editor.add(
        ImageTool.tool({
          http,
          key: Effect.gen(function* () {
            const connection = yield* ctx.integration.connection.active(OpenRouter.ID)
            const credential = connection
              ? yield* ctx.integration.connection.resolve(connection).pipe(Effect.orElseSucceed(() => undefined))
              : undefined
            return OpenRouter.keyOf(credential)
          }),
          ask: (context) =>
            permission
              .assert({
                action: ImageTool.ACTION,
                resources: [ImageTool.MODEL],
                sessionID: context.sessionID,
                agent: context.agent,
                source: { type: "tool", messageID: context.messageID, id: context.id },
              })
              .pipe(
                Effect.mapError(
                  (error) => new ToolFailure({ message: "The user did not approve the picture.", error }),
                ),
              ),
          approve: approveSaving,
          write,
          exists,
        }),
      ),
    )

    // 「정한 시간에 알아서 일하기」: made from a conversation once the person has seen when, what and at what cost. The
    // engine's runner does what is due.
    const schedule = ScheduleTool.tools({
      store: () => ScheduleStore.open(global),
      directory: ctx.location.directory,
      model: (context) =>
        ctx.session.get({ sessionID: context.sessionID }).pipe(
          Effect.map((session) => session.model),
          Effect.orElseSucceed(() => undefined),
        ),
      title: (model) =>
        Effect.all([ctx.model.list(), ctx.provider.list()]).pipe(
          Effect.map(([{ data: models }, { data: providers }]) => {
            const own = models.find((item) => item.providerID === model.providerID && item.id === model.id)
            const provider = providers.find((item) => item.id === model.providerID)
            return ScheduleTool.title(model, own && provider && { name: own.name, provider: provider.name }, models)
          }),
          Effect.orElseSucceed(() => ScheduleTool.title(model, undefined)),
        ),
      refused: (providerID) =>
        providerID === FreeConsole.ID
          ? "무료 콘솔은 여럿이 함께 쓰는 곳이라 저절로 되풀이하는 일은 맡길 수 없어요. 「알려 주기」는 할 수 있고, 일을 맡기려면 다른 AI를 연결해 주세요. (The free console may not run schedules; offer kind remind, or another provider.)"
          : undefined,
      ask: (action, card, context) =>
        permission
          .assert({
            action,
            resources: [card.name],
            save: [],
            metadata: { schedule: { ...card } },
            sessionID: context.sessionID,
            agent: context.agent,
            source: { type: "tool", messageID: context.messageID, id: context.id },
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new ToolFailure({
                  message:
                    action === "schedule_add"
                      ? "사용자가 예약하지 않기로 했다. (Not scheduled.)"
                      : "사용자가 예약을 그대로 두기로 했다. (The schedule stays as it was.)",
                  error,
                }),
            ),
          ),
    })
    yield* ctx.tool.transform((editor) => {
      editor.add(schedule.add)
      editor.add(schedule.list)
      editor.add(schedule.change)
    })

    // The work folder is there from the start, so the user can open it and keep the duty assignment table in it.
    yield* fs
      .ensureDir(WorkProfile.folder(global))
      .pipe(Effect.catchCause((cause) => Effect.logWarning("failed to make the work folder", { cause })))

    // The user's work profile is part of every session's instructions, and an edit to it applies at once.
    const watcher = yield* Watcher.Service
    const profileFile = WorkProfile.file(global)
    const profile = { content: undefined as string | undefined }
    const readProfile = fs.readFileStringSafe(profileFile).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.tap((content) => Effect.sync(() => void (profile.content = content))),
    )

    yield* readProfile
    yield* (yield* watcher.subscribe({ path: profileFile, type: "file" })).pipe(
      Stream.debounce("200 millis"),
      Stream.runForEach(() => readProfile.pipe(Effect.andThen(discovery.reload()))),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* discovery.transform((editor) => {
      if (profile.content?.trim())
        editor.add(
          new InstructionDiscovery.File({
            path: profileFile,
            content: WorkProfile.instructions(profileFile, profile.content),
          }),
        )
    })

    // What the user brought from another AI is read the same way, from its own file beside the profile.
    const broughtFile = Brought.file(global)
    const brought = { content: undefined as string | undefined }
    const readBrought = fs.readFileStringSafe(broughtFile).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.tap((content) => Effect.sync(() => void (brought.content = content))),
    )

    yield* readBrought
    yield* (yield* watcher.subscribe({ path: broughtFile, type: "file" })).pipe(
      Stream.debounce("200 millis"),
      Stream.runForEach(() => readBrought.pipe(Effect.andThen(discovery.reload()))),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* discovery.transform((editor) => {
      if (brought.content?.trim())
        editor.add(
          new InstructionDiscovery.File({
            path: broughtFile,
            content: Brought.instructions(broughtFile, brought.content),
          }),
        )
    })

    // The skills that are off, for the model to offer; a skill the user copied is theirs and always on.
    const switchesFile = JabisuSkills.switches(global)
    const offered = { content: undefined as string | undefined }
    const readSwitches = Effect.gen(function* () {
      choices.value = yield* JabisuSkills.chosen({ fs, global })
      const copied = yield* Effect.forEach(off(), (name) =>
        fs
          .existsSafe(path.join(JabisuSkills.folder(global), name, "SKILL.md"))
          .pipe(Effect.map((has) => [name, has] as const)),
      )

      offered.content = SkillCatalog.offered(copied.flatMap(([name, has]) => (has ? [] : [name])))
    })

    yield* readSwitches
    yield* (yield* watcher.subscribe({ path: switchesFile, type: "file" })).pipe(
      Stream.debounce("200 millis"),
      Stream.runForEach(() =>
        readSwitches.pipe(Effect.andThen(ctx.skill.reload()), Effect.andThen(discovery.reload())),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* discovery.transform((editor) => {
      if (offered.content) editor.add(new InstructionDiscovery.File({ path: switchesFile, content: offered.content }))
    })

    // A server turned on or off in 설정, here or in another 작업실, is connected or dropped in this one too.
    yield* (yield* watcher.subscribe({ path: JabisuMcp.switches(global), type: "file" })).pipe(
      Stream.debounce("200 millis"),
      Stream.runForEach(() =>
        JabisuMcp.chosen({ fs, global }).pipe(
          Effect.tap((chosen) =>
            Effect.sync(() => {
              // Turning a server off in 설정 also ends its being kept on here.
              for (const [name, on] of Object.entries(chosen))
                if (!on && servers.chosen[name] !== false) servers.kept.delete(name)
              servers.chosen = chosen
            }),
          ),
          Effect.andThen(ctx.mcp.reload()),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )

    // The to-do list the 진행 흐름 draws.
    yield* discovery.transform((editor) =>
      editor.add(
        new InstructionDiscovery.File({
          path: path.join(global.config, "jabisu-workflow"),
          content: JabisuWorkflow.INSTRUCTIONS,
        }),
      ),
    )

    // How the user's documents are changed and written.
    yield* discovery.transform((editor) =>
      editor.add(
        new InstructionDiscovery.File({
          path: path.join(global.config, "jabisu-drafting"),
          content: JabisuDrafting.INSTRUCTIONS,
        }),
      ),
    )

    // How answers about facts are put together and sourced.
    yield* discovery.transform((editor) =>
      editor.add(
        new InstructionDiscovery.File({
          path: path.join(global.config, "jabisu-answer"),
          content: JabisuAnswer.INSTRUCTIONS,
        }),
      ),
    )

    // What a command can do that no permission rule sees, such as working around a refusal, is ruled out in words.
    yield* discovery.transform((editor) =>
      editor.add(
        new InstructionDiscovery.File({
          path: path.join(global.config, "jabisu-safety"),
          content: JabisuSafety.INSTRUCTIONS,
        }),
      ),
    )
  }),
})

/** Gives agents the user made the same questions as the built-in ones, before the rules written for them. */
export const AgentPlugin = define({
  id: "jabisu.agents",
  effect: Effect.fn(function* (ctx) {
    if (ctx.app.channel !== "jabisu") return
    // After the instructions of the folders were added: what a schedule's command brings among them is none yet.
    yield* (yield* InstructionDiscovery.Service).transform((editor) => {
      for (const { path: file, content } of editor.list()) {
        const said = ScheduleBrought.heeded(file, content)
        if (said === undefined) editor.remove(file)
        else if (said !== content) editor.update(file, (item) => void (item.content = said))
      }
    })
    yield* ctx.agent.transform((editor) => {
      for (const agent of editor.list()) {
        if (agent.permissions.some((rule) => rule.action === JabisuSafety.CHANGE)) continue
        // Every agent starts with these rules; what was said of this one comes after them and keeps the last word.
        const start = Agent.Info.default(agent.id).permissions
        editor.update(agent.id, (item) => {
          item.permissions.splice(start.length, 0, ...JabisuSafety.tightening(start).map((rule) => ({ ...rule })))
        })
      }
    })
  }),
})
