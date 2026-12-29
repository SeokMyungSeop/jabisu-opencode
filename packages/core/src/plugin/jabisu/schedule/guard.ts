export * as ScheduleGuard from "./guard.js"

import { SystemPart, ToolFailure } from "@opencode/ai"
import type { Context as PluginContext } from "@opencode/plugin/effect/plugin"
import type { FSUtil } from "@opencode/util/fs-util"
import { Effect, Predicate } from "effect"
import path from "path"
import type { SessionSchema } from "../../../session/schema.js"
import { JabisuCommand } from "../command.js"
import { ScheduleAlone } from "./alone.js"
import { ScheduleKnown } from "./known.js"
import { ScheduleRunner } from "./runner.js"

// What holds for a conversation a schedule began, and for the helpers it hands work to: it is told that no one may be
// watching, it asks before what could carry the person's papers out, and files are kept as they were before it changes
// them. An ordinary conversation passes through untouched.

export interface Dependencies {
  readonly fs: FSUtil.Interface
  readonly directory: string
  /** The folders 자비수's own scripts are in, and the names they are imported by. */
  readonly own: { readonly folders: readonly string[]; readonly modules: ReadonlySet<string> }
}

/** What a tool hands back that names pages it may read from then on. */
const FINDS = new Set(["websearch", "webfetch"])
/** What opens a site in the app or starts a program that stays, for which someone has to be there. */
const ATTENDED = /^(?:browser|devserver)/i
/** What goes on after it has answered; a run waits for it, or it would work on once the run is over. */
const LASTS = new Set(["shell", "subagent"])

/** Whether two paths are in one folder. */
const under = (folder: string, file: string) => {
  const relative = path.relative(folder, file)
  return !relative.startsWith("..") && !path.isAbsolute(relative)
}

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

  /** Why a command has to be asked about: it is not known to keep to this PC, or a script of it deletes files. */
  const doubt = Effect.fnUntraced(function* (
    run: ScheduleAlone.Alone,
    event: { readonly metadata?: Readonly<Record<string, unknown>> },
    text: string,
  ) {
    const { command, workdir, shell } = event.metadata ?? {}
    const powershell = typeof shell === "string" ? /^(?:powershell|pwsh)$/i.test(shell) : process.platform === "win32"
    const cmd = typeof shell === "string" && /^cmd$/i.test(shell)
    const directory = typeof workdir === "string" ? path.resolve(deps.directory, workdir) : deps.directory
    const said = typeof command === "string" ? command : text
    const found = yield* Effect.promise(() =>
      ScheduleKnown.look(said, {
        shell: cmd ? "cmd" : powershell ? "powershell" : "posix",
        directory,
        ours: (file) => deps.own.folders.some((folder) => under(folder, file)),
        modules: deps.own.modules,
        read: (file) => Effect.runPromise(deps.fs.readFileStringSafe(file).pipe(Effect.orElseSucceed(() => undefined))),
      }),
    )
    if (found.reason) return found.reason
    return JabisuCommand.changes(said, {
      powershell: powershell || cmd,
      cmd,
      directory,
      inside: (file) => under(deps.directory, file),
      kept: run.large === undefined,
      scripts: found.scripts,
    })
      ? "파일을 지우거나 옮기거나, 작업실 밖의 파일을 고치는 명령이에요."
      : undefined
  })

  yield* ctx.permission.hook("evaluate", (event) =>
    Effect.gen(function* () {
      if (event.effect === "deny") return
      const run = yield* alone(event.sessionID)
      if (!run) return
      const named = yield* servers
      // A file is kept before it is changed, also when the person approves the change later.
      if (event.action === "edit")
        yield* Effect.promise(() => Promise.all(event.resources.map((file) => ScheduleRunner.keep(run, file))))
      if (event.action === "shell" || named.some((name) => event.action.startsWith(`${name}_`)))
        yield* Effect.promise(() => ScheduleRunner.keepAll(run))
      const reason =
        event.action === "shell"
          ? yield* doubt(run, event, event.resources.join("\n"))
          : ScheduleAlone.why(run, { action: event.action, resources: event.resources }, named)

      if (reason) {
        event.effect = "ask"
        event.attended = true
        event.message = reason
        return
      }
      if (event.action === "make_image" && run.pictures) event.effect = "allow"
    }),
  )

  yield* ctx.tool.hook("execute.before", (event) =>
    Effect.gen(function* () {
      if (!ATTENDED.test(event.tool) && !LASTS.has(event.tool)) return
      if (!(yield* alone(event.sessionID))) return
      if (ATTENDED.test(event.tool))
        return yield* new ToolFailure({
          message:
            "예약된 일에서는 쓸 수 없는 도구다. 인터넷은 websearch와 webfetch로 읽는다. (Not while a schedule runs.)",
        })
      if (Predicate.isObject(event.input) && "background" in event.input)
        event.input = { ...event.input, background: false }
    }),
  )

  // Where a run may go on the internet follows from what it has searched for and read.
  yield* ctx.tool.hook("execute.after", (event) =>
    Effect.gen(function* () {
      if (event.status !== "completed") return
      const run = yield* alone(event.sessionID)
      if (!run) return
      const said = JSON.stringify([event.result.content, event.result.output ?? ""]).replaceAll("\\n", "\n")
      if (FINDS.has(event.tool)) for (const url of ScheduleAlone.addresses(said)) run.found.add(ScheduleAlone.same(url))
      else for (const site of ScheduleAlone.sitesIn(said)) run.read.add(site)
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
