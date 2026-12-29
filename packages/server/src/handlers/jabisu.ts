import { Generate } from "@opencode/core/generate"
import { Instance } from "@opencode/core/instance/service"
import { Integration } from "@opencode/core/integration"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { Carry } from "@opencode/core/plugin/jabisu/carry"
import { Jiphyeonjeon } from "@opencode/core/plugin/jabisu/jiphyeonjeon"
import { LawApi } from "@opencode/core/plugin/jabisu/law/api"
import { LawSettings } from "@opencode/core/plugin/jabisu/law/settings"
import { JabisuMcp } from "@opencode/core/plugin/jabisu/mcp-switches"
import { ScheduleRunner } from "@opencode/core/plugin/jabisu/schedule/runner"
import { ScheduleView } from "@opencode/core/plugin/jabisu/schedule/view"
import { JabisuSkills } from "@opencode/core/plugin/jabisu/skills"
import { Brought } from "@opencode/core/plugin/jabisu/work/brought"
import { WorkIndex } from "@opencode/core/plugin/jabisu/work/index"
import { WorkIndexer } from "@opencode/core/plugin/jabisu/work/indexer"
import { WorkProfile } from "@opencode/core/plugin/jabisu/work/profile"
import { WorkSettings } from "@opencode/core/plugin/jabisu/work/settings"
import { Workroom } from "@opencode/core/plugin/jabisu/workroom"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionTransfer } from "@opencode/core/session/transfer"
import { OpenRouter } from "@opencode/core/tool/openrouter"
import { Transcribe } from "@opencode/core/tool/transcribe"
import { InvalidRequestError } from "@opencode/protocol/errors"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Effect, Layer, Option, RcMap } from "effect"
import { HttpClient } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

/** Keeps the work index of the folders the user chose, for as long as the server runs. */
export const JabisuWorkIndexer = Layer.effectDiscard(
  Effect.gen(function* () {
    const deps = { fs: yield* FSUtil.Service, global: yield* Global.Service }

    yield* Effect.forkScoped(
      Effect.scoped(WorkIndexer.run(deps)).pipe(
        Effect.catchCause((cause) => Effect.logWarning("work indexer stopped", { cause })),
      ),
    )
  }),
)

/** Does what the person's schedules say when its time comes, for as long as the server runs. */
export const JabisuScheduleRunner = Layer.effectDiscard(
  Effect.gen(function* () {
    const deps = {
      fs: yield* FSUtil.Service,
      global: yield* Global.Service,
      sessions: yield* Session.Service,
      instances: yield* Instance.Service,
    }

    yield* Effect.forkScoped(
      Effect.scoped(ScheduleRunner.run(deps)).pipe(
        Effect.catchCause((cause) => Effect.logWarning("schedules stopped", { cause })),
      ),
    )
  }),
)

export const JabisuHandler = HttpApiBuilder.group(Api, "server.jabisu", (handlers) =>
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const http = yield* HttpClient.HttpClient
    // The OpenRouter connection belongs to the requested Location, after its plugins activate.
    const settings = Effect.gen(function* () {
      yield* Plugin.awaitActivation
      return { fs, global, integrations: yield* Integration.Service }
    })
    const invalid = (kind: string) => (error: { readonly reason: string }) =>
      new InvalidRequestError({ message: error.reason, kind })
    // Renaming or throwing away a 작업실 moves its conversations and stops what runs in its folder. The folder stays
    // closed for long enough to rename it or move it to the recycle bin: the app refetches a location's data when its
    // MCP servers stop, which would boot it again and start the local MCP servers that hold the folder open.
    const workroom: Workroom.RenameDependencies = {
      fs,
      global,
      sessions: yield* Session.Service,
      release: (directory) =>
        Effect.gen(function* () {
          const locations = yield* Effect.serviceOption(LocationServiceMap.Service)
          if (Option.isNone(locations)) return
          if (locations.value.retire) return yield* locations.value.retire(AbsolutePath.make(directory), "10 seconds")
          const refs = Array.from(yield* RcMap.keys(locations.value.rcMap))
          yield* Effect.forEach(
            refs.filter((ref) => FSUtil.contains(directory, ref.directory)),
            (ref) => locations.value.invalidate(ref),
            { discard: true },
          )
        }),
    }
    const workroomError = (error: Workroom.WorkroomError) =>
      new InvalidRequestError({ message: error.reason, kind: `jabisu_workroom${error.kind ? `_${error.kind}` : ""}` })

    // 자비수's work folder and the chosen folders with the index's coverage of each, the folders still to suggest, and
    // the work profile.
    const work = Effect.gen(function* () {
      const settings = yield* WorkSettings.read({ fs, global })
      const db = WorkIndex.reader(global)
      const counts = new Map(
        (db
          ? (() => {
              try {
                return WorkIndex.stats(db)
              } finally {
                db.close()
              }
            })()
          : []
        ).map((row) => [row.folder, row]),
      )
      const chosen = new Set([...settings.received, ...settings.saved].map(WorkSettings.key))
      const candidates = (yield* WorkSettings.candidates({ fs, global })).filter(
        (candidate) => !chosen.has(WorkSettings.key(candidate.path)),
      )
      const coverage = (folder: string) => {
        const row = counts.get(folder)

        return {
          path: folder,
          files: row?.files ?? 0,
          documents: row?.documents ?? 0,
          ready: row?.ready ?? 0,
          pending: row?.pending ?? 0,
        }
      }
      const profile = WorkProfile.file(global)

      return {
        jabisu: coverage(WorkProfile.folder(global)),
        received: settings.received.map(coverage),
        saved: settings.saved.map(coverage),
        candidates,
        profile: { path: profile, exists: yield* fs.existsSafe(profile) },
      }
    })

    // Whether the law tools have a key; the key itself never leaves the server.
    const law = Effect.gen(function* () {
      const key = yield* LawSettings.key({ fs, global })

      return {
        configured: key !== undefined,
        ...(key === undefined ? {} : { masked: `${key.slice(0, 2)}${"*".repeat(Math.max(3, key.length - 2))}` }),
        apply: LawSettings.APPLY,
      }
    })

    // 「대화 담기」 writes a 작업실's conversations into its folder, and a folder that brings some has them read in.
    const carry: Carry.Dependencies = { fs, sessions: yield* Session.Service, transfer: yield* SessionTransfer.Service }
    const carryError = (error: Carry.CarryError) =>
      new InvalidRequestError({ message: error.reason, kind: "jabisu_carry" })

    const schedules: ScheduleView.Dependencies = { fs, global, sessions: yield* Session.Service }
    // Before any conversation, a schedule works with the model the requested Location starts one with, which is known
    // after its plugins activate.
    const chosen = Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      const models = yield* Model.Service
      const initial = plugins.awaitActivation.pipe(
        Effect.andThen(models.default()),
        Effect.map((model) => model && { providerID: model.providerID, id: model.id }),
      )
      const offered = plugins.awaitActivation.pipe(Effect.andThen(models.available()))
      return { ...schedules, initial, offered }
    })

    // The file of memory brought from another AI, as the settings screen shows it.
    const brought = Effect.gen(function* () {
      const file = Brought.file(global)
      const text = yield* fs.readFileStringSafe(file).pipe(Effect.orElseSucceed(() => undefined))

      return { path: file, exists: text !== undefined, chars: text?.length ?? 0 }
    })

    return handlers
      .handle(
        "jabisu.transcription.get",
        Effect.fn("server.jabisu.transcription.get")(function* () {
          return yield* Transcribe.status(yield* settings)
        }),
      )
      .handle(
        "jabisu.transcription.update",
        Effect.fn("server.jabisu.transcription.update")(function* (ctx) {
          return yield* Transcribe.update(yield* settings, ctx.payload).pipe(
            Effect.mapError(invalid("jabisu_transcription")),
          )
        }),
      )
      .handle(
        "jabisu.jiphyeonjeon.list",
        Effect.fn("server.jabisu.jiphyeonjeon.list")(function* () {
          const { integrations } = yield* settings
          const openrouter = (yield* OpenRouter.key(integrations)) !== undefined
          return { ...(yield* Jiphyeonjeon.list({ fs, global })), openrouter, suggestModel: Jiphyeonjeon.SUGGEST_MODEL }
        }),
      )
      .handle("jabisu.jiphyeonjeon.create", (ctx) =>
        Jiphyeonjeon.create({ fs, global }, ctx.payload).pipe(Effect.mapError(invalid("jabisu_jiphyeonjeon"))),
      )
      .handle("jabisu.jiphyeonjeon.instruct", (ctx) =>
        Jiphyeonjeon.instruct({ fs, global }, ctx.payload).pipe(Effect.mapError(invalid("jabisu_jiphyeonjeon"))),
      )
      .handle("jabisu.jiphyeonjeon.sources", (ctx) =>
        Jiphyeonjeon.sources({ fs, global }, { name: ctx.query.name }).pipe(
          Effect.mapError(invalid("jabisu_jiphyeonjeon")),
        ),
      )
      .handle(
        "jabisu.jiphyeonjeon.suggest",
        Effect.fn("server.jabisu.jiphyeonjeon.suggest")(function* (ctx) {
          // OpenRouter only when the user agreed in the app; otherwise the requested Location's default model.
          const { integrations } = yield* settings
          const generate = yield* Generate.Service
          const key = ctx.payload.openrouter ? yield* OpenRouter.key(integrations) : undefined
          if (ctx.payload.openrouter && key === undefined)
            return yield* new InvalidRequestError({
              message: "OpenRouter is not connected; connect it in Settings → Providers",
              kind: "jabisu_jiphyeonjeon",
            })
          const write = (prompt: string) =>
            key === undefined
              ? generate.text({ prompt })
              : OpenRouter.complete(http, {
                  key,
                  model: Jiphyeonjeon.SUGGEST_MODEL,
                  content: prompt,
                  timeout: "2 minutes",
                }).pipe(Effect.map((reply) => reply.text))
          const instructions = yield* Jiphyeonjeon.suggest({ fs, global }, { name: ctx.payload.name }, write).pipe(
            Effect.mapError(invalid("jabisu_jiphyeonjeon")),
          )
          return { instructions }
        }),
      )
      .handle("jabisu.work.get", () => work)
      .handle(
        "jabisu.work.update",
        Effect.fn("server.jabisu.work.update")(function* (ctx) {
          for (const folder of [...ctx.payload.received, ...ctx.payload.saved])
            if (!(yield* fs.isDir(folder)))
              return yield* new InvalidRequestError({ message: `${folder} is not a folder`, kind: "jabisu_work" })
          yield* WorkSettings.write({ fs, global }, ctx.payload).pipe(
            Effect.mapError(
              () => new InvalidRequestError({ message: "the work folders could not be saved", kind: "jabisu_work" }),
            ),
          )
          return yield* work
        }),
      )
      .handle("jabisu.law.get", () => law)
      .handle(
        "jabisu.law.update",
        Effect.fn("server.jabisu.law.update")(function* (ctx) {
          const key = ctx.payload.key.trim()
          // A wrong key is caught here, where the user typed it, rather than in the middle of a chat.
          if (key)
            yield* LawApi.search(LawApi.transport(http, key), { kind: "law", query: "민법", limit: 1 }).pipe(
              Effect.mapError(
                (error) =>
                  new InvalidRequestError({
                    message: `법제처에 이 인증키로 연결하지 못했습니다: ${error.reason}`,
                    kind: "jabisu_law",
                  }),
              ),
            )
          yield* LawSettings.write({ fs, global }, key).pipe(
            Effect.mapError(
              () => new InvalidRequestError({ message: "인증키를 저장하지 못했습니다", kind: "jabisu_law" }),
            ),
          )
          return yield* law
        }),
      )
      .handle("jabisu.brought.get", () => brought)
      .handle(
        "jabisu.brought.add",
        Effect.fn("server.jabisu.brought.add")(function* (ctx) {
          if (ctx.payload.text.length > Brought.MAX_PASTE)
            return yield* new InvalidRequestError({
              message: "붙여 넣은 내용이 너무 깁니다. 나눠서 가져와 주세요.",
              kind: "jabisu_brought",
            })
          const file = Brought.file(global)
          const existing = yield* fs.readFileStringSafe(file).pipe(Effect.orElseSucceed(() => undefined))
          const next = Brought.add(existing, ctx.payload.text, new Date())

          if (next === undefined || next === existing)
            return yield* new InvalidRequestError({ message: "가져올 내용이 없습니다", kind: "jabisu_brought" })
          yield* fs
            .writeWithDirs(file, next)
            .pipe(
              Effect.mapError(
                () => new InvalidRequestError({ message: "가져온 내용을 저장하지 못했습니다", kind: "jabisu_brought" }),
              ),
            )
          return yield* brought
        }),
      )
      .handle("jabisu.workroom.root", () =>
        Workroom.ensureRoot({ fs, global }).pipe(
          Effect.map((root) => ({ root })),
          Effect.mapError(invalid("jabisu_workroom")),
        ),
      )
      .handle("jabisu.workroom.create", (ctx) =>
        Workroom.create({ fs, global }, ctx.payload).pipe(Effect.mapError(invalid("jabisu_workroom"))),
      )
      .handle("jabisu.workroom.pack", (ctx) =>
        Carry.pack(carry, ctx.payload.directory).pipe(Effect.mapError(carryError)),
      )
      .handle("jabisu.workroom.unpack", (ctx) => Carry.unpack(carry, ctx.payload.directory))
      .handle("jabisu.workroom.rename", (ctx) =>
        Workroom.rename(workroom, ctx.payload).pipe(Effect.mapError(workroomError)),
      )
      .handle("jabisu.workroom.release", (ctx) =>
        Workroom.release(workroom, ctx.payload.directory).pipe(Effect.asVoid, Effect.mapError(workroomError)),
      )
      .handle("jabisu.workroom.keep", (ctx) =>
        Workroom.keep({ fs, global }, ctx.payload).pipe(Effect.map((kept) => ({ kept }))),
      )
      .handle("jabisu.skills.list", () => JabisuSkills.list({ fs, global }))
      .handle("jabisu.skills.copy", (ctx) =>
        JabisuSkills.copy({ fs, global }, ctx.payload.name).pipe(
          Effect.andThen(JabisuSkills.list({ fs, global })),
          Effect.mapError(invalid("jabisu_skills")),
        ),
      )
      .handle("jabisu.skills.keep", (ctx) =>
        JabisuSkills.keep({ fs, global }, ctx.payload.name).pipe(
          Effect.andThen(JabisuSkills.list({ fs, global })),
          Effect.mapError(invalid("jabisu_skills")),
        ),
      )
      .handle(
        "jabisu.skills.reset",
        Effect.fn("server.jabisu.skills.reset")(function* (ctx) {
          const backup = yield* JabisuSkills.reset({ fs, global }, ctx.payload.name, new Date()).pipe(
            Effect.mapError(invalid("jabisu_skills")),
          )
          return { backup, list: yield* JabisuSkills.list({ fs, global }) }
        }),
      )
      .handle("jabisu.skills.turn", (ctx) =>
        JabisuSkills.turn({ fs, global }, ctx.payload.name, ctx.payload.on).pipe(
          Effect.andThen(JabisuSkills.list({ fs, global })),
          Effect.mapError(invalid("jabisu_skills")),
        ),
      )
      .handle("jabisu.mcp.list", () => JabisuMcp.chosen({ fs, global }).pipe(Effect.map((on) => ({ on }))))
      .handle("jabisu.mcp.turn", (ctx) =>
        JabisuMcp.turn({ fs, global }, ctx.payload.name, ctx.payload.on).pipe(
          Effect.map((on) => ({ on })),
          Effect.mapError(invalid("jabisu_mcp")),
        ),
      )
      .handle("jabisu.schedule.list", () => chosen.pipe(Effect.flatMap(ScheduleView.list), Effect.orDie))
      .handle("jabisu.schedule.save", (ctx) =>
        chosen.pipe(
          Effect.flatMap((deps) => ScheduleView.save(deps, ctx.payload)),
          Effect.mapError(invalid("jabisu_schedule")),
        ),
      )
      .handle("jabisu.schedule.act", (ctx) =>
        chosen.pipe(
          Effect.flatMap((deps) => ScheduleView.act(deps, ctx.payload.id, ctx.payload.action)),
          Effect.mapError(invalid("jabisu_schedule")),
        ),
      )
      .handle("jabisu.schedule.restore", (ctx) =>
        ScheduleView.restore(schedules, ctx.payload.run).pipe(Effect.mapError(invalid("jabisu_schedule"))),
      )
      .handle("jabisu.schedule.continue", (ctx) =>
        ScheduleView.resume(schedules, ctx.payload.run).pipe(Effect.mapError(invalid("jabisu_schedule"))),
      )
      .handle("jabisu.schedule.news", () => ScheduleView.news(schedules).pipe(Effect.orDie))
  }),
)
