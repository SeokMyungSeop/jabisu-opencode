export * as ScheduleGuard from "./guard.js"

import { SystemPart } from "@opencode/ai"
import type { Context as PluginContext } from "@opencode/plugin/effect/plugin"
import type { FSUtil } from "@opencode/util/fs-util"
import { Effect } from "effect"
import path from "path"
import type { SessionSchema } from "../../../session/schema.js"
import { ScheduleAlone } from "./alone.js"
import { ScheduleRunner } from "./runner.js"

// What holds for a conversation a schedule began, and for the helpers it hands work to: it is told that no one may be
// watching, it asks before what could carry the person's papers out, and files are kept as they were before it changes
// them. An ordinary conversation passes through untouched.

export interface Dependencies {
  readonly fs: FSUtil.Interface
  readonly directory: string
}

/** What a tool hands back that names the sites it may read from then on. */
const FINDS = new Set(["websearch"])
const READS_WEB = new Set(["webfetch"])
/** What a script of 자비수's own does is known, whatever it imports. */
const OURS = /[\\/]jabisu[\\/]/i

export const install = Effect.fn("ScheduleGuard.install")(function* (ctx: PluginContext, deps: Dependencies) {
  // A helper's conversation is the run's as well. One looked up and found to be ordinary is not looked up again.
  const ordinary = new Set<string>()
  const alone = (sessionID: SessionSchema.ID): Effect.Effect<ScheduleAlone.Alone | undefined> =>
    Effect.gen(function* () {
      const found = ScheduleAlone.of(sessionID)
      if (found) return found
      if (!ScheduleAlone.any() || ordinary.has(sessionID)) return undefined
      const parent = yield* ctx.session.get({ sessionID }).pipe(
        Effect.map((session) => session.parentID),
        Effect.orElseSucceed(() => undefined),
      )
      const run = parent && (yield* alone(parent))
      if (run) ScheduleAlone.join(sessionID, run)
      else ordinary.add(sessionID)
      return run || undefined
    })

  const servers = Effect.suspend(() => ctx.mcp.list()).pipe(
    Effect.map((result) => result.data.map((server) => server.name)),
    Effect.orElseSucceed(() => [] as string[]),
  )

  /** A command with the text of the scripts it runs, which say more than it does. */
  const spelled = (command: string, directory: string) =>
    Effect.forEach(ScheduleAlone.scripts(command), (script) => {
      const file = path.resolve(directory, script)
      return OURS.test(file)
        ? Effect.succeed("")
        : deps.fs.readFileStringSafe(file).pipe(
            Effect.map((text) => text ?? ""),
            Effect.orElseSucceed(() => ""),
          )
    }).pipe(Effect.map((texts) => [command, ...texts].join("\n")))

  yield* ctx.permission.hook("evaluate", (event) =>
    Effect.gen(function* () {
      if (event.effect === "deny") return
      const run = yield* alone(event.sessionID)
      if (!run) return
      const { command, workdir } = event.metadata ?? {}
      const named = yield* servers
      const reason = ScheduleAlone.why(
        run,
        {
          action: event.action,
          resources: event.resources,
          ...(typeof command === "string"
            ? { command: yield* spelled(command, typeof workdir === "string" ? workdir : deps.directory) }
            : {}),
        },
        named,
      )

      if (reason) {
        event.effect = "ask"
        event.attended = true
        event.message = reason
        return
      }
      if (event.action === "make_image" && run.pictures) event.effect = "allow"
      // A file is kept before it is changed, also when the person approves the change later.
      if (event.action === "edit")
        yield* Effect.promise(() => Promise.all(event.resources.map((file) => ScheduleRunner.keep(run, file))))
      if (event.action === "shell" || named.some((name) => event.action.startsWith(`${name}_`)))
        yield* Effect.promise(() => ScheduleRunner.keepAll(run))
    }),
  )

  // Where a run may go on the internet follows from what it has searched for and read.
  yield* ctx.tool.hook("execute.after", (event) =>
    Effect.gen(function* () {
      if (event.status !== "completed" || READS_WEB.has(event.tool)) return
      const run = yield* alone(event.sessionID)
      if (!run) return
      const into = FINDS.has(event.tool) ? run.sites : run.read
      for (const site of ScheduleAlone.sitesIn(JSON.stringify([event.result.content, event.result.output ?? ""])))
        into.add(site)
    }),
  )

  yield* ctx.session.hook("context", (event) =>
    alone(event.sessionID).pipe(
      Effect.map((run) => {
        if (run) event.system.push(SystemPart.make(ScheduleAlone.INSTRUCTIONS))
      }),
    ),
  )
})
