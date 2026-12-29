export * as WorkDay from "./day-tool.js"

import { ToolFailure } from "@opencode/ai"
import type { Context as PluginContext } from "@opencode/plugin/effect/plugin"
import type { Global } from "@opencode/util/global"
import { Clock, DateTime, Effect, Schema } from "effect"
import { readdir, stat } from "node:fs/promises"
import path from "path"
import type { SessionSchema } from "../../../session/schema.js"
import { WorkIndex } from "./index.js"

// What happened on a day, for a 업무 일지, a weekly report or a morning briefing: the conversations the person had, the
// files made or changed and the documents received, from this PC alone. Names, times and a line or two of each
// conversation; what a document says is read with the read tool.

export const name = "work_day"

const DATE = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))

export const Input = Schema.Struct({
  from: Schema.optional(DATE).annotate({ description: "The first day, such as 2027-01-04 (default: today)" }),
  to: Schema.optional(DATE).annotate({ description: "The last day (default: today)" }),
})

const File = Schema.Struct({ path: Schema.String, at: Schema.String })

export const Output = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  conversations: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      room: Schema.String,
      at: Schema.String,
      // Done by a schedule on its own; what the person asked for in its conversation afterwards stands apart.
      scheduled: Schema.Boolean,
      // Gone on with by the person in a conversation a schedule began.
      followed: Schema.Boolean,
      /** The request a conversation from before those days began with, and its day. */
      began: Schema.optional(Schema.String),
      asked: Schema.optional(Schema.String),
      answered: Schema.optional(Schema.String),
    }),
  ),
  // How far the conversations could be looked through: `latest` when older ones of those days may be missing.
  listed: Schema.Literals(["all", "latest", "none"]),
  made: Schema.Array(File),
  // Written while a schedule was at work and not changed since.
  scheduled: Schema.Array(File),
  received: Schema.Array(File),
  // How many more there are than are listed.
  more: Schema.Struct({ conversations: Schema.Number, made: Schema.Number, received: Schema.Number }),
  // The folders for received files and saved work the index follows; without any, only 작업실 files are known.
  indexed: Schema.Boolean,
})

const LIMIT = { conversations: 25, made: 40, received: 40, sessions: 200, requests: 3, deep: 3, seen: 5_000, rooms: 20 }
/** A 작업실 no one has talked in for longer than this is not looked through for files. */
const LATELY = 14 * 86_400_000
// What programs keep for themselves, which is most of what changes in a person's own folder.
const SKIPPED = new Set(["node_modules", ".git", ".opencode", "AppData"])

const two = (value: number) => String(value).padStart(2, "0")
const day = (at: Date) => `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
const moment = (at: number) => {
  const date = new Date(at)
  return `${date.getMonth() + 1}월 ${date.getDate()}일 ${two(date.getHours())}:${two(date.getMinutes())}`
}

/** One line of a text, cut to a length. */
const line = (text: string, length: number) => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > length ? `${flat.slice(0, length)}…` : flat
}

/** The files of a 작업실 changed between two moments, a few folders deep. */
async function changed(root: string, from: number, to: number) {
  const found: { path: string; at: number }[] = []
  const left = { files: LIMIT.seen }
  const walk = async (directory: string, deep: number): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (left.files-- <= 0) return
      const target = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        if (deep < LIMIT.deep && !SKIPPED.has(entry.name) && !entry.name.startsWith(".")) await walk(target, deep + 1)
        continue
      }
      // What Office and Hangul keep beside an open document is not the person's.
      if (!entry.isFile() || /^(?:~\$|\.)|\.tmp$|\.asv$/i.test(entry.name)) continue
      const at = (await stat(target).catch(() => undefined))?.mtimeMs
      if (at !== undefined && at >= from && at < to) found.push({ path: target, at })
    }
  }

  await walk(root, 1)
  return found
}

/** How long after an answer begins, and how close to its end, a file changed in its 작업실 counts as written by it. */
const WRITING = { from: 10 * 60_000, before: 60_000, after: 10_000 }

type Span = { readonly start: number; readonly end: number }

/** A run may wait a day for an approval in the middle of an answer, and what is changed meanwhile is not its own. */
const within = (at: number, span: Span) =>
  at >= span.start &&
  at <= span.end + WRITING.after &&
  (at <= span.start + WRITING.from || at >= span.end - WRITING.before)

const KINDS = {
  person: "사용자가 직접 나눈 대화",
  schedule: "예약이 한 일",
  followed: "사용자가 직접 나눈 대화. 예약이 시작한 대화에서 이어서 시킴",
}

export function toModelContent(result: typeof Output.Type) {
  const period = result.from === result.to ? result.from : `${result.from} ~ ${result.to}`
  const list = (title: string, items: readonly string[], more: number, missing?: string) => [
    `## ${title} ${items.length + more}`,
    ...(items.length ? items.map((item) => `- ${item}`) : ["- (없음)"]),
    ...(more ? [`- … 그 밖에 ${more}`] : []),
    ...(missing ? [`- ${missing}`] : []),
    "",
  ]

  return [
    `# ${period}`,
    "",
    ...(result.listed === "none"
      ? [
          "## 대화 (읽지 못함)",
          "- 대화 목록을 읽지 못했다. 대화가 없었다는 뜻이 아니다. 작업실의 파일도 빠졌을 수 있다. 사용자에게 읽지 못했다고 알린다.",
          "",
        ]
      : list(
          "대화",
          result.conversations.map((item) =>
            [
              `${item.at} 「${item.title}」 (${KINDS[item.scheduled ? "schedule" : item.followed ? "followed" : "person"]}, 작업실: ${item.room})`,
              ...(item.began ? [`  그 전부터 이어 온 대화. 처음 부탁은 ${item.began} (그때 이미 답했다)`] : []),
              ...(item.asked ? [`  부탁: ${item.asked}`] : []),
              ...(item.answered ? [`  AI의 마지막 답(확인된 사실 아님): ${item.answered}`] : []),
            ].join("\n"),
          ),
          result.more.conversations,
          result.listed === "latest"
            ? `최근 대화 ${LIMIT.sessions}개까지만 보았다. 이 기간의 더 앞선 대화가 빠졌을 수 있으니 사용자에게 그렇다고 알린다.`
            : undefined,
        )),
    ...list(
      "만들거나 고친 파일",
      result.made.map((item) => `${item.at} ${item.path}`),
      result.more.made,
    ),
    // Apart from the others rather than marked among them: a mark was taken for the next file's, and went into reports.
    ...(result.scheduled.length
      ? list(
          "예약이 일하면서 만든 파일",
          result.scheduled.map((item) => `${item.at} ${item.path}`),
          0,
        )
      : []),
    ...list(
      "받은 문서",
      result.received.map((item) => `${item.at} ${item.path}`),
      result.more.received,
    ),
    ...(result.indexed
      ? []
      : [
          "받은 파일 폴더와 업무 저장 폴더가 아직 정해지지 않았다(설정 → 환경 설정 → 업무 비서). 지금 작업실과 최근에 대화한 작업실의 파일만 찾았다. 다른 폴더에서 한 일은 여기에 없다.",
        ]),
    // With nothing here, a model went through the person's folders and asked to open the file conversations are kept in.
    ...(result.listed !== "none" &&
    !result.conversations.length &&
    !result.made.length &&
    !result.received.length &&
    !result.scheduled.length
      ? [
          "이 기간에는 기록이 없다. 사용자 폴더나 대화 저장 파일을 뒤지지 않는다. 파일을 만들라는 부탁이면 항목마다 「없음」이라고 적은 파일을 만들고 끝낸다. 사용자가 일을 안 했다는 뜻은 아니니, 자비수가 찾을 수 있는 곳에는 기록이 없었다고 적는다.",
        ]
      : []),
    "대화는 제목과 앞뒤 한 줄뿐이다. 문서에 적힌 내용이나 기한은 read로 읽어 확인하고, 여기에 없는 일은 지어내지 않는다.",
    "「예약이 한 일」과 「예약이 일하면서 만든 파일」은 자비수가 저절로 한 것이라 사용자가 한 일로 적지 않는다. 「사용자가 직접 나눈 대화」는 새벽이거나 예약과 같은 때라도 사용자가 한 일이다. 「만들거나 고친 파일」에 있는 것은 예약이 처음 만들었더라도 그 뒤에 사용자가 고친 것이니 빼지 않는다. 누가 만들었는지는 보고서에 적지 않는다.",
    "「AI의 마지막 답」은 AI가 한 말이라 예시로 지어낸 평가가 섞여 있을 수 있고, 확인된 사실이 아니다. 숫자·평가·기한은 원래 문서나 사용자의 말에 있는 것만 쓴다.",
  ].join("\n")
}

export function tool(deps: {
  readonly global: Pick<Global.Interface, "data" | "config">
  readonly session: PluginContext["session"]
  /** The 작업실 it is asked in, whose files count whether or not anyone talked there on those days. */
  readonly directory: string
}) {
  /**
   * What was asked and said last in a conversation between two moments. One gone back to after days has an older request
   * too, which was answered then: it is told apart, or it would pass for what the day was about. In one a schedule
   * began, the first request is the schedule's, and what comes after the next one is the person's.
   */
  const gist = (sessionID: SessionSchema.ID, start: number, end: number, scheduled: boolean) =>
    deps.session.context({ sessionID }).pipe(
      Effect.map((messages) => {
        const at = (message: (typeof messages)[number]) => DateTime.toEpochMillis(message.time.created)
        const requests = messages.flatMap((message) =>
          message.type === "user" && message.text.trim() ? [message] : [],
        )
        const [first, second] = requests
        const taken = scheduled ? (second ? at(second) : Infinity) : -Infinity
        const tell = (from: number, to: number) => {
          const asked = requests.filter((message) => at(message) >= from && at(message) < to)
          const said = messages
            .flatMap((message) =>
              message.type === "assistant" && at(message) >= from && at(message) < to ? message.content : [],
            )
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .findLast((text) => text.trim())
          const more = asked.length - LIMIT.requests
          return {
            ...(asked.length
              ? {
                  asked: `${asked
                    .slice(0, LIMIT.requests)
                    .map((message) => line(message.text, 160))
                    .join(" / ")}${more > 0 ? ` / 그 밖에 ${more}번 더 부탁함` : ""}`,
                }
              : {}),
            ...(said ? { answered: line(said, 240) } : {}),
          }
        }
        const own = tell(Math.max(start, taken), end)
        return {
          // The schedule's own part, when it was at work in those days.
          run:
            scheduled && first && at(first) >= start && at(first) < end
              ? { ...tell(start, Math.min(end, taken)), at: moment(at(first)) }
              : undefined,
          person: scheduled && !own.asked ? undefined : own,
          began:
            !scheduled && first && at(first) < start && own.asked
              ? `${day(new Date(at(first)))} ${line(first.text, 100)}`
              : undefined,
          spans: scheduled
            ? messages.flatMap((message): Span[] =>
                message.type === "assistant" && at(message) < taken
                  ? [
                      {
                        start: at(message),
                        end: DateTime.toEpochMillis(message.time.completed ?? message.time.created),
                      },
                    ]
                  : [],
              )
            : [],
        }
      }),
      Effect.orElseSucceed(() => ({
        run: scheduled ? {} : undefined,
        person: scheduled ? undefined : {},
        began: undefined,
        spans: [] as Span[],
      })),
    )

  return {
    name,
    options: { codemode: false },
    description:
      "What the user did on a day or over days, from this PC: their conversations with a line of each, files made or changed, and documents received. Use it first for a 업무 일지, a 주간 업무 보고, a morning briefing or 「오늘 뭐 했지?」, then read the documents that matter.",
    input: Input,
    output: Output,
    execute: (input: typeof Input.Type, context?: { readonly sessionID: SessionSchema.ID }) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const today = day(new Date(now))
        const [from, to] = [input.from ?? input.to ?? today, input.to ?? today]
        const start = new Date(`${from}T00:00`)
        const last = new Date(`${to}T00:00`)
        const end = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1).getTime()
        if (Number.isNaN(start.getTime()) || Number.isNaN(end) || start.getTime() >= end)
          return yield* new ToolFailure({ message: "from must be a day before to, such as 2027-01-04" })

        const page = yield* deps.session.list({ parentID: null, limit: LIMIT.sessions, order: "desc" }).pipe(
          Effect.map((result) => result.data),
          Effect.orElseSucceed(() => undefined),
        )
        // The one changed last comes first, so a full page that ends within those days leaves some out.
        const oldest = page && page.length >= LIMIT.sessions ? page.at(-1) : undefined
        const listed = !page
          ? ("none" as const)
          : oldest && DateTime.toEpochMillis(oldest.time.updated) >= start.getTime()
            ? ("latest" as const)
            : ("all" as const)
        const held = (page ?? []).flatMap((session) => {
          const [created, updated] = [session.time.created, session.time.updated].map(DateTime.toEpochMillis)
          if (session.id === context?.sessionID || updated! < start.getTime() || created! >= end) return []
          // One gone back to later counts for the day it is from only when it was made then.
          if (updated! >= end && created! < start.getTime()) return []
          return [{ session, at: Math.min(updated!, end - 1) }]
        })
        const looked = yield* Effect.forEach(
          held.slice(0, LIMIT.conversations),
          ({ session, at }) => {
            const scheduled = session.metadata?.schedule !== undefined
            const about = {
              title: session.title || "제목 없는 대화",
              room: path.basename(session.location.directory),
              at: moment(at),
            }
            return gist(session.id, start.getTime(), end, scheduled).pipe(
              Effect.map(({ run, person, began, spans }) => ({
                conversations: [
                  ...(person
                    ? [{ ...about, scheduled: false, followed: scheduled, ...(began ? { began } : {}), ...person }]
                    : []),
                  ...(run ? [{ ...about, scheduled: true, followed: false, ...run }] : []),
                ],
                room: session.location.directory.toLowerCase() + path.sep,
                spans,
              })),
            )
          },
          { concurrency: 5 },
        )
        const conversations = looked.flatMap((item) => item.conversations)
        // What the schedule that asks has written so far is its own as well.
        const self = (page ?? []).find(
          (session) => session.id === context?.sessionID && session.metadata?.schedule !== undefined,
        )
        const runs = [
          ...looked,
          ...(self
            ? [
                {
                  room: self.location.directory.toLowerCase() + path.sep,
                  spans: [{ start: DateTime.toEpochMillis(self.time.created), end: now }],
                },
              ]
            : []),
        ]
        const byRun = (file: { readonly path: string; readonly at: number }) =>
          runs.some(
            (item) => file.path.toLowerCase().startsWith(item.room) && item.spans.some((span) => within(file.at, span)),
          )

        const files = new Map<string, { path: string; at: number }>()
        const received = new Map<string, { path: string; at: number }>()
        const db = WorkIndex.reader(deps.global)
        let indexed = false
        if (db)
          try {
            indexed =
              (db.get<{ n: number }>("select count(*) as n from roots where role in ('received', 'saved')")?.n ?? 0) > 0
            for (const role of ["jabisu", "saved", "received"] as const)
              for (const hit of WorkIndex.search(db, {
                words: [],
                where: "name",
                role,
                since: start.getTime(),
                until: end - 1,
                limit: 500,
              }))
                (role === "received" ? received : files).set(hit.path.toLowerCase(), {
                  path: hit.path,
                  at: hit.modified,
                })
          } catch {
            // An index that is being made anew has nothing to say yet.
          } finally {
            db.close()
          }
        // A paper begun with 자비수 is often finished in 한글 on a day no one talks there.
        const lately = (page ?? []).filter(
          (session) => DateTime.toEpochMillis(session.time.updated) >= start.getTime() - LATELY,
        )
        const rooms = new Map(
          [
            deps.directory,
            ...[...held.map(({ session }) => session), ...lately].map((session) => session.location.directory),
          ].map((room) => [room.toLowerCase(), room]),
        )
        for (const room of [...rooms.values()].slice(0, LIMIT.rooms))
          for (const file of yield* Effect.promise(() => changed(room, start.getTime(), end)))
            if (!received.has(file.path.toLowerCase())) files.set(file.path.toLowerCase(), file)
        const own = [...files.values()].filter((file) => !byRun(file))
        const newest = (all: readonly { path: string; at: number }[], limit: number) =>
          all
            .toSorted((a, b) => b.at - a.at)
            .slice(0, limit)
            .map((item) => ({ path: item.path, at: moment(item.at) }))

        const result = {
          ...{ from, to, conversations, listed, indexed },
          made: newest(own, LIMIT.made),
          scheduled: newest([...files.values()].filter(byRun), LIMIT.made),
          received: newest([...received.values()], LIMIT.received),
          more: {
            conversations: Math.max(0, held.length - LIMIT.conversations),
            made: Math.max(0, own.length - LIMIT.made),
            received: Math.max(0, received.size - LIMIT.received),
          },
        } satisfies typeof Output.Type
        return { output: result, content: toModelContent(result) }
      }),
  }
}
