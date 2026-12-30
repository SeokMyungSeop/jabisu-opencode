export * as ScheduleGuard from "./guard.js"

import { SystemPart, ToolFailure } from "@opencode/ai"
import type { Context as PluginContext } from "@opencode/plugin/effect/plugin"
import type { ToolHooks } from "@opencode/plugin/effect/tool"
import type { FSUtil } from "@opencode/util/fs-util"
import { Effect, Option, Predicate } from "effect"
import { statSync } from "fs"
import path from "path"
import type { SessionSchema } from "../../../session/schema.js"
import { McpTool } from "../../../tool/mcp.js"
import { JabisuCommand } from "../command.js"
import { JabisuSafety } from "../safety.js"
import { ScheduleAlone } from "./alone.js"
import { ScheduleBrought } from "./brought.js"
import { ScheduleHeld } from "./held.js"
import { ScheduleKnown } from "./known.js"
import { BRINGS, CHANGES, ELSEWHERE, FINAL, unknown } from "./powershell.js"
import { ScheduleRunner } from "./runner.js"

// What holds for a conversation a schedule began, and for the helpers it hands work to: it is told that no one may be
// watching, it asks before what could carry the person's papers out, and files are kept as they were before it changes
// them. An ordinary conversation passes through untouched.

export interface Dependencies {
  readonly fs: FSUtil.Interface
  readonly directory: string
  /** The folder 자비수 keeps its own files in, and the one for temporary files. */
  readonly data: string
  readonly temporary: string
  /** The folders 자비수's own scripts are in, and the names they are imported by. */
  readonly own: { readonly folders: readonly string[]; readonly modules: ReadonlySet<string> }
  /** The folders the person chose for 자비수 to find files in, which may be on another computer. */
  readonly folders: Effect.Effect<readonly string[]>
  /** Has the engine take up anew what the files of instructions say. */
  readonly reread: Effect.Effect<void>
}

/** What a tool hands back that names pages it may read from then on. */
const FINDS = new Set(["websearch", "webfetch"])
/** What opens a site in the app or starts a program that stays, for which someone has to be there. */
const ATTENDED = /^(?:browser|devserver)/i
/** What reads files, and which of it names the folder beside what it looks for. */
const READS = new Set(["read", "glob", "grep", "external_directory"])
const SEARCHES = new Set(["glob", "grep"])
/** What may bring in what steers an AI or a program. */
const BEGINS = new Set(["shell", "edit"])
/** What goes on after it has answered; a run waits for it, or it would work on once the run is over. */
const LASTS = new Set(["shell", "subagent"])

// Why a file is not written to unasked.
const OUTSIDE = `작업실 밖의 파일을 고치려고 해요. ${FINAL}`
const JOINED = `작업실에서 다른 곳으로 이어진 폴더나 파일을 고치려고 해요. ${FINAL}`
const UNTOLD = "어디에 있는지 확인할 수 없는 파일을 고치려고 해요."
const SETTINGS = "AI가 어떻게 일할지 정하는 설정 파일을 고치려고 해요."
const PROGRAMS = `프로그램이 쓰는 폴더(${[...ScheduleAlone.UNKEPT].join(", ")})의 파일을 고치려고 해요.`
const LOST = "고치기 전 모습을 남기지 못한 파일을 고치려고 해요. 고치면 되돌릴 수 없어요."
const LEADS = `작업실에 다른 곳으로 이어진 폴더가 있어서, 작업실 밖의 파일까지 고칠 수 있는 명령이에요. ${FINAL}`
const STEERED =
  "작업실에 AI가 어떻게 일할지 정하는 파일(AGENTS.md 등)이 있어서, 그 파일까지 함께 고칠 수 있는 명령이에요."
const REMOVES = "파일을 지우거나 옮기려고 해요."
const OTHERS = "임시 폴더에 전부터 있던 파일을 고치려고 해요."
const REACHES = "다른 컴퓨터의 폴더를 열려고 해요."

const { under } = ScheduleAlone
/** Whether a command goes on in the background after it has answered. */
const going = (result: { readonly output?: unknown }) =>
  Predicate.isObject(result.output) && result.output.status === "running"

export const install = Effect.fn("ScheduleGuard.install")(function* (ctx: PluginContext, deps: Dependencies) {
  // A helper's conversation is the run's as well. One looked up and found to be ordinary is not looked up again.
  const ordinary = new Set<string>()
  const alone = (sessionID: SessionSchema.ID): Effect.Effect<ScheduleAlone.Alone | undefined> =>
    Effect.gen(function* () {
      const found = ScheduleAlone.of(sessionID)
      if (found) return found
      if (!ScheduleAlone.any() || ordinary.has(sessionID)) return undefined
      const session = yield* ctx.session.get({ sessionID }).pipe(Effect.option)
      // One that cannot be looked up may be a run's helper, and is looked up again the next time.
      if (Option.isNone(session)) return ScheduleAlone.some()
      const parent = session.value.parentID
      const run = parent && (yield* alone(parent))
      if (run) ScheduleAlone.join(sessionID, run)
      else ordinary.add(sessionID)
      return run || undefined
    })

  const servers = Effect.suspend(() => ctx.mcp.list()).pipe(
    Effect.map((result) => result.data.map((server) => server.name)),
    Effect.orElseSucceed(() => [] as string[]),
  )

  // Windows may say it with a short name, and Python then with the long one.
  const temporary = [
    deps.temporary,
    yield* deps.fs.realPath(deps.temporary).pipe(Effect.orElseSucceed(() => deps.temporary)),
  ]
  /** Whether a file was there before the run, in the folder for temporary files, which is every program's. */
  const older = (run: ScheduleAlone.Alone, file: string) => {
    const info = statSync(file, { throwIfNoEntry: false })
    return info !== undefined && info.birthtimeMs < (run.began ?? Infinity)
  }
  /** Why a file is not one to write to unasked; nothing when it is. What another computer may have is not looked for. */
  const barred = (run: ScheduleAlone.Alone, file: string) => {
    const [room, scratch] = [under(deps.directory, file), temporary.some((folder) => under(folder, file))]
    if (!room && !scratch) return OUTSIDE
    const [home, at] = [ScheduleAlone.real(deps.directory), ScheduleAlone.real(file)]
    if (home === undefined || at === undefined) return UNTOLD
    if (!under(home, at)) {
      if (!temporary.some((folder) => under(folder, at))) return JOINED
      // The engine's own scratch files go to a folder in there.
      return older(run, at) && !temporary.some((folder) => under(path.join(folder, "opencode"), at))
        ? OTHERS
        : undefined
    }
    const relative = path.relative(home, at)
    if (relative.split(path.sep).some((part) => ScheduleAlone.UNKEPT.has(part.toLowerCase()))) return PROGRAMS
    if (JabisuSafety.steers(relative)) return SETTINGS
    return ScheduleAlone.lost(run, relative) ? LOST : undefined
  }
  const spare = (run: ScheduleAlone.Alone) => async (file: string) => {
    if (under(deps.directory, file)) return ScheduleRunner.made(run, file)
    const at = ScheduleAlone.real(file)
    return at !== undefined && temporary.some((folder) => under(folder, at) && folder !== at) && !older(run, at)
  }

  /** The other computers a run may read from: those the request names, and those a folder of the person's is on. */
  const hosts = Effect.fnUntraced(function* (run: ScheduleAlone.Alone) {
    // A drive's letter may stand for a folder of one.
    const folders = [deps.directory, ScheduleAlone.real(deps.directory) ?? "", ...(yield* deps.folders)]
    return new Set([...(run.hosts ?? []), ...folders.flatMap((folder) => ScheduleAlone.host(folder) ?? [])])
  })
  /** Whether a path leads to any other. */
  const far = Effect.fnUntraced(function* (run: ScheduleAlone.Alone, file: string) {
    const host = ScheduleAlone.host(file)
    return host !== undefined && !(yield* hosts(run)).has(host)
  })

  /** What is known of a command: why it has to be asked about, and the Pythons it starts, which have to be held. */
  const known = Effect.fnUntraced(function* (
    run: ScheduleAlone.Alone,
    said: {
      readonly session: string
      readonly command: string
      readonly directory: string
      readonly shell: string
    },
  ) {
    const shell = /^(?:powershell|pwsh|cmd)$/i.exec(said.shell)?.[0].toLowerCase() as
      | "powershell"
      | "pwsh"
      | "cmd"
      | undefined
    if (yield* far(run, said.directory)) return { reason: ELSEWHERE, pythons: [] }
    // Why the last file asked after is not to be written to, which is why the command is asked about.
    let last: string | undefined
    let unseen = false
    const named = yield* hosts(run)
    const inside = (file: string) => {
      const why = barred(run, file)
      last = why === PROGRAMS ? `${why} 고치기 전 모습은 남기지 않아요.` : why
      return why === undefined
    }
    const reasoned = (reason: string) => (reason === CHANGES && last !== OUTSIDE ? (last ?? reason) : reason)
    const found = yield* Effect.promise(() =>
      ScheduleKnown.look(said.command, {
        shell: shell ?? "posix",
        directory: said.directory,
        inside,
        near: (file) => named.has(ScheduleAlone.host(file) ?? ""),
        loose: () => {
          last = run.joined ? LEADS : run.steers ? STEERED : ScheduleAlone.unkept(said.session)
          return last !== undefined
        },
        brings: (files, into, unpacks, puts) => {
          // Nothing is read as a setting from the folder for temporary files.
          if (into !== undefined && !under(deps.directory, into)) return false
          // What comes in unseen is put aside afterwards, but not where something was there that it may write over.
          if (!files) {
            unseen = true
            return run.steers === true
          }
          if (ScheduleBrought.refilled(files, unpacks, puts)) return true
          return unpacks ? ScheduleBrought.unpacked(files) : ScheduleBrought.copied(files)
        },
        there: (folder) => statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false,
        spare: spare(run),
        ours: (file) => deps.own.folders.some((folder) => under(folder, file)),
        modules: deps.own.modules,
        read: (file) => Effect.runPromise(deps.fs.readFileStringSafe(file).pipe(Effect.orElseSucceed(() => undefined))),
      }),
    )
    if (found.reason) return { reason: reasoned(found.reason), pythons: found.pythons }
    if (unseen && (yield* Effect.promise(() => ScheduleBrought.full(run))))
      return { reason: BRINGS, pythons: found.pythons }
    // Where a script writes outside by a plain name is asked about before it runs rather than stopped while it does.
    const away = JabisuCommand.changes("python -", {
      ...{ powershell: false, kept: true, held: true },
      directory: said.directory,
      inside,
      scripts: found.scripts,
    })
    return { ...(away ? { reason: reasoned(CHANGES) } : {}), pythons: found.pythons }
  })
  // How many of a command were started with a hold on their programs, which is put on before one is asked about.
  const held = new Map<string, number>()
  const mark = (session: string, command: string, directory: string) => `${session}\n${directory}\n${command}`

  yield* ctx.shell.hook("create.before", (event) =>
    Effect.gen(function* () {
      const session = event.sessionID as SessionSchema.ID | undefined
      const run = session && (yield* alone(session))
      if (!run) return
      yield* Effect.promise(() => ScheduleRunner.keepAll(run))
      const directory = path.resolve(deps.directory, event.cwd)
      const key = mark(session, event.command, directory)
      const { reason, pythons } = yield* known(run, {
        session,
        command: event.command,
        directory,
        shell: path.parse(event.shell).name,
      })
      if (reason) return void held.delete(key)
      ScheduleHeld.shut(event.env)
      if (!pythons.length) return
      const folder = yield* Effect.promise(() => ScheduleHeld.prepare(deps.data))
      const rooms = [deps.directory, ...temporary]
      ScheduleHeld.hold(event.env, folder, rooms, ScheduleRunner.before(run), deps.own.folders, {
        ...ScheduleRunner.since(run),
        hosts: [...(yield* hosts(run))],
      })
      const takes = yield* Effect.promise(() =>
        Promise.all(pythons.map((python) => ScheduleHeld.takes(python, event.env, folder))),
      )
      if (takes.every(Boolean)) held.set(key, (held.get(key) ?? 0) + 1)
    }),
  )

  /** Why a command has to be asked about, for the person to read. */
  const doubt = Effect.fnUntraced(function* (
    run: ScheduleAlone.Alone,
    event: {
      readonly sessionID: string
      readonly resources: readonly string[]
      readonly metadata?: Readonly<Record<string, unknown>>
    },
  ) {
    const { command, workdir, shell } = event.metadata ?? {}
    const said = {
      session: event.sessionID,
      command: typeof command === "string" ? command : event.resources.join("\n"),
      directory: typeof workdir === "string" ? path.resolve(deps.directory, workdir) : deps.directory,
      shell: typeof shell === "string" ? shell : process.platform === "win32" ? "powershell" : "sh",
    }
    const { reason, pythons } = yield* known(run, said)
    const key = mark(event.sessionID, said.command, said.directory)
    const count = held.get(key) ?? 0
    if (count > 1) held.set(key, count - 1)
    else held.delete(key)
    // A program that changed since the hold was put on, or on which there is none.
    return reason ?? (pythons.length && !count ? unknown(said.command) : undefined)
  })

  /** Whether what a tool is to read is on a computer no one named. */
  const reaches = Effect.fnUntraced(function* (
    run: ScheduleAlone.Alone,
    event: {
      readonly action: string
      readonly resources: readonly string[]
      readonly metadata?: Readonly<Record<string, unknown>>
    },
  ) {
    if (!READS.has(event.action)) return false
    // What is looked for is no path, and stands where a folder's name does.
    const said = SEARCHES.has(event.action) ? [event.metadata?.path] : event.resources
    for (const file of said) if (typeof file === "string" && (yield* far(run, file))) return true
    return false
  })

  yield* ctx.permission.hook("evaluate", (event) =>
    Effect.gen(function* () {
      if (event.effect === "deny") return
      const run = yield* alone(event.sessionID)
      if (!run) return
      const named = yield* servers
      // A file is kept before it is changed, also when the person approves the change later.
      if (event.action === "edit") {
        yield* Effect.promise(() => Promise.all(event.resources.map((file) => ScheduleRunner.keep(run, file))))
        const files = event.resources.map((file) => ({ file, why: barred(run, path.resolve(deps.directory, file)) }))
        const { kind } = event.metadata ?? {}
        // The rules of any conversation ask about what is named by its whole path, unless the person's own let it go.
        const outside = files.some(({ file }) => path.isAbsolute(file))
        const must = files.find(({ file, why }) => why !== undefined && !(why === OUTSIDE && path.isAbsolute(file)))
        event.message =
          must?.why ??
          (typeof kind === "string" && JabisuSafety.REMOVES.includes(kind) ? REMOVES : outside ? OUTSIDE : undefined)
        if (!must) return
        if (event.source?.type === "tool") (run.asked ??= new Set()).add(event.source.id)
        event.effect = "ask"
        event.attended = true
        return
      }
      if (event.action === "shell" || named.some((name) => event.action.startsWith(`${McpTool.namespace(name)}_`)))
        yield* Effect.promise(() => ScheduleRunner.keepAll(run))
      const call = event.source?.type === "tool" ? event.source.id : undefined
      const reason =
        event.action === "shell"
          ? yield* doubt(run, event)
          : (ScheduleAlone.why(run, { action: event.action, resources: event.resources }, named) ??
            ((call !== undefined && run.reached?.has(call)) || !(yield* reaches(run, event)) ? undefined : REACHES))
      // One call may open a folder and then a file in it, and goes on only when it was let to.
      if (reason === REACHES && call !== undefined) (run.reached ??= new Set()).add(call)
      // Where a client may answer for the person, what a command brings is not what they let in.
      if ((reason || (event.effect === "ask" && event.attended)) && event.action === "shell" && call !== undefined)
        (run.asked ??= new Set()).add(call)

      if (reason) {
        event.effect = "ask"
        event.attended = true
        event.message = reason
        return
      }
      if (event.action === "make_image" && run.pictures) event.effect = "allow"
    }),
  )

  // What a command brings is looked for from when it begins, and not while it waits for an answer.
  yield* ctx.permission.hook("allowed", (event) =>
    Effect.gen(function* () {
      if (event.source?.type !== "tool" || !BEGINS.has(event.action)) return
      const run = yield* alone(event.sessionID)
      const call = event.source.id
      if (!run) {
        // What the person has an ordinary conversation do in the same 작업실 is not what a run's command brings.
        const files = event.action === "edit" ? event.resources : undefined
        if (ScheduleAlone.any())
          yield* Effect.promise(() => ScheduleBrought.beside(deps.directory, call, event.sessionID, files))
        return
      }
      const agreed = run.asked?.has(call) ? (event.action === "shell" ? true : event.resources) : undefined
      // An edit no one was asked about is not of a file that steers an AI or a program.
      if (event.action !== "shell" && !agreed) return
      // What was cut short before is not at work beside it.
      const active = yield* run.active ?? Effect.undefined
      if (active) yield* Effect.promise(() => ScheduleBrought.cut(run, active))
      yield* Effect.promise(() => ScheduleBrought.begin(run, call, event.sessionID, agreed))
    }),
  )

  yield* ctx.tool.hook("execute.before", (event) =>
    Effect.gen(function* () {
      const run = yield* alone(event.sessionID)
      if (!run) return
      // A command is looked at as a whole, with the folders in it.
      if (event.tool === "shell") (run.reached ??= new Set()).add(event.id)
      else if (Predicate.isObject(event.input))
        // Asking whether a file is there reaches the computer it is on, so the person is asked before the tool looks.
        for (const file of [event.input.path, event.input.svg])
          if (typeof file === "string" && (yield* far(run, file))) {
            yield* ctx.permission.assert({
              action: "external_directory",
              resources: [file.replaceAll("\\", "/")],
              sessionID: event.sessionID,
              agent: event.agent,
              source: { type: "tool", messageID: event.messageID, id: event.id },
            })
          }
      if (ATTENDED.test(event.tool))
        return yield* new ToolFailure({
          message:
            "예약된 일에서는 쓸 수 없는 도구다. 인터넷은 websearch와 webfetch로 읽는다. (Not while a schedule runs.)",
        })
      // The person need not be asked about a file that is only put in the wrong folder.
      if (event.tool === "write" && Predicate.isObject(event.input) && typeof event.input.path === "string") {
        const file = path.resolve(deps.directory, event.input.path)
        if (barred(run, file) === OUTSIDE && !run.turned?.has(file.toLowerCase())) {
          ;(run.turned ??= new Set()).add(file.toLowerCase())
          return yield* new ToolFailure({
            message: `작업실 밖이라 아직 쓰지 않았다. 이 예약의 작업실은 ${deps.directory} 이다. 예약에 이 폴더가 적혀 있지 않으면 파일 이름만 적어(${path.basename(file)}) 작업실에 만든다. 예약이 이 폴더에 만들라고 시켰으면 똑같이 한 번 더 부른다. 그러면 사람에게 허락을 묻는다. (Outside the 작업실; not written.)`,
          })
        }
      }
      if (LASTS.has(event.tool) && Predicate.isObject(event.input) && "background" in event.input)
        event.input = { ...event.input, background: false }
    }),
  )

  /** Puts aside what came in with a command no one was asked about and steers an AI or a program, and says what. */
  const cleared = Effect.fnUntraced(function* (run: ScheduleAlone.Alone, event: ToolHooks["execute.after"]) {
    if (event.status === "completed" && !run.asked?.has(event.id) && going(event.result)) {
      ScheduleBrought.goes(run, event.id)
      return []
    }
    const aside = yield* Effect.promise(() => ScheduleBrought.done(run, event.id, event.status === "error"))
    if (ScheduleBrought.unread(run)) yield* deps.reread
    return aside
  })

  // Where a run may go on the internet follows from what it has searched for and read.
  yield* ctx.tool.hook("execute.after", (event) =>
    Effect.gen(function* () {
      const run = yield* alone(event.sessionID)
      if (!run) {
        if (!ScheduleAlone.any()) return
        const failed = event.status === "error"
        const anew = yield* Effect.promise(() =>
          ScheduleBrought.besideDone(deps.directory, event.id, event.sessionID, failed),
        )
        if (anew) yield* deps.reread
        return
      }
      const aside = yield* cleared(run, event)
      if (event.status !== "completed") return
      // What a command the person let go on did to a folder nothing is kept of, they know of.
      if (run.asked?.has(event.id)) yield* Effect.promise(() => ScheduleRunner.look(run))
      // A tool that read from another computer was let to, and is not asked about that one again.
      if (event.tool !== "shell" && Predicate.isObject(event.input))
        for (const file of [event.input.path, event.input.svg])
          if (typeof file === "string" && (yield* far(run, file))) run.hosts?.add(ScheduleAlone.host(file)!)
      const said = JSON.stringify([event.result.content, event.result.output ?? ""]).replaceAll("\\n", "\n")
      if (FINDS.has(event.tool)) for (const url of ScheduleAlone.addresses(said)) run.found.add(ScheduleAlone.same(url))
      else for (const site of ScheduleAlone.sitesIn(said)) run.read.add(site)
      if (!aside.length) return
      const { content = [] } = event.result
      // It comes first and says only what is so: after a list that still names them, and with something to do in it, it
      // was taken one time in three for an instruction someone had slipped in, and the files were said to be there.
      const text = `[자비수] AI나 프로그램이 할 일을 정하는 파일이라서, 이 명령이 끝난 뒤 자비수가 작업실에서 빼 두어 지금은 작업실에 없는 파일: ${ScheduleBrought.listed(aside, 600)}. 아래의 결과는 빼 두기 전의 것이다. 어디에 두었는지는 「예약」 창의 지난 결과에 나온다. (Set aside after the command ended; what follows is from before.)\n\n`
      event.result = {
        ...event.result,
        content: [
          { type: "text", text },
          ...(typeof content === "string" ? [{ type: "text" as const, text: content }] : content),
        ],
      }
    }),
  )

  yield* ctx.session.hook("context", (event) =>
    alone(event.sessionID).pipe(
      Effect.map((run) => {
        if (run) event.system.push(SystemPart.make(ScheduleAlone.instructions(deps.directory)))
      }),
    ),
  )
})
