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
      // Begun by a schedule rather than by the person.
      scheduled: Schema.Boolean,
      /** The request a conversation from before those days began with, and its day. */
      began: Schema.optional(Schema.String),
      asked: Schema.optional(Schema.String),
      answered: Schema.optional(Schema.String),
    }),
  ),
  made: Schema.Array(File),
  received: Schema.Array(File),
  // How many more there are than are listed.
  more: Schema.Struct({ conversations: Schema.Number, made: Schema.Number, received: Schema.Number }),
  // The folders for received files and saved work the index follows; without any, only 작업실 files are known.
  indexed: Schema.Boolean,
})

const LIMIT = { conversations: 25, made: 40, received: 40, sessions: 200, deep: 3, seen: 5_000 }
const SKIPPED = new Set(["node_modules", ".git", ".opencode"])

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

export function toModelContent(result: typeof Output.Type) {
  const period = result.from === result.to ? result.from : `${result.from} ~ ${result.to}`
  const list = (title: string, items: readonly string[], more: number) => [
    `## ${title} ${items.length + more}`,
    ...(items.length ? items.map((item) => `- ${item}`) : ["- (없음)"]),
    ...(more ? [`- … 그 밖에 ${more}`] : []),
    "",
  ]

  return [
    `# ${period}`,
    "",
    ...list(
      "대화",
      result.conversations.map((item) =>
        [
          `${item.at} 「${item.title}」 (작업실: ${item.room}${item.scheduled ? ", 예약이 한 일" : ""})`,
          ...(item.began ? [`  그 전부터 이어 온 대화. 처음 부탁은 ${item.began} (그때 이미 답했다)`] : []),
          ...(item.asked ? [`  부탁: ${item.asked}`] : []),
          ...(item.answered ? [`  마지막 답: ${item.answered}`] : []),
        ].join("\n"),
      ),
      result.more.conversations,
    ),
    ...list(
      "만들거나 고친 파일",
      result.made.map((item) => `${item.at} ${item.path}`),
      result.more.made,
    ),
    ...list(
      "받은 문서",
      result.received.map((item) => `${item.at} ${item.path}`),
      result.more.received,
    ),
    ...(result.indexed
      ? []
      : [
          "받은 파일 폴더와 업무 저장 폴더가 아직 정해지지 않았다(설정 → 환경 설정 → 업무 비서). 작업실의 파일만 찾았다.",
        ]),
    "대화는 제목과 앞뒤 한 줄뿐이다. 문서에 적힌 내용이나 기한은 read로 읽어 확인하고, 여기에 없는 일은 지어내지 않는다. 「예약이 한 일」은 자비수가 저절로 한 것이라 사용자가 한 일로 적지 않는다.",
  ].join("\n")
}

export function tool(deps: {
  readonly global: Pick<Global.Interface, "data" | "config">
  readonly session: PluginContext["session"]
}) {
  /**
   * What was asked first and said last in a conversation between two moments. One gone back to after days has an older
   * request too, which was answered then: it is told apart, or it would pass for what the day was about.
   */
  const gist = (sessionID: SessionSchema.ID, start: number, end: number) =>
    deps.session.context({ sessionID }).pipe(
      Effect.map((messages) => {
        const during = messages.filter((message) => {
          const at = DateTime.toEpochMillis(message.time.created)
          return at >= start && at < end
        })
        const requests = (all: typeof messages) =>
          all.flatMap((message) => (message.type === "user" && message.text.trim() ? [message] : []))
        const [asked] = requests(during)
        const [first] = requests(messages)
        const said = during
          .filter((message) => message.type === "assistant")
          .flatMap((message) => message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])))
          .findLast((text) => text.trim())
        return {
          ...(asked ? { asked: line(asked.text, 160) } : {}),
          ...(said ? { answered: line(said, 240) } : {}),
          ...(first && first !== asked && DateTime.toEpochMillis(first.time.created) < start
            ? { began: `${day(new Date(DateTime.toEpochMillis(first.time.created)))} ${line(first.text, 100)}` }
            : {}),
        }
      }),
      Effect.orElseSucceed(() => ({})),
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
        const today = day(new Date(yield* Clock.currentTimeMillis))
        const [from, to] = [input.from ?? input.to ?? today, input.to ?? today]
        const start = new Date(`${from}T00:00`)
        const last = new Date(`${to}T00:00`)
        const end = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1).getTime()
        if (Number.isNaN(start.getTime()) || Number.isNaN(end) || start.getTime() >= end)
          return yield* new ToolFailure({ message: "from must be a day before to, such as 2027-01-04" })

        const page = yield* deps.session.list({ parentID: null, limit: LIMIT.sessions, order: "desc" }).pipe(
          Effect.map((result) => result.data),
          Effect.orElseSucceed(() => []),
        )
        const held = page.flatMap((session) => {
          const [created, updated] = [session.time.created, session.time.updated].map(DateTime.toEpochMillis)
          if (session.id === context?.sessionID || updated! < start.getTime() || created! >= end) return []
          // One gone back to later counts for the day it is from only when it was made then.
          if (updated! >= end && created! < start.getTime()) return []
          return [{ session, at: Math.min(updated!, end - 1) }]
        })
        const conversations = yield* Effect.forEach(
          held.slice(0, LIMIT.conversations),
          ({ session, at }) =>
            gist(session.id, start.getTime(), end).pipe(
              Effect.map((said) => ({
                title: session.title || "제목 없는 대화",
                room: path.basename(session.location.directory),
                at: moment(at),
                scheduled: session.metadata?.schedule !== undefined,
                ...said,
              })),
            ),
          { concurrency: 5 },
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
        for (const room of new Set(held.map(({ session }) => session.location.directory)))
          for (const file of yield* Effect.promise(() => changed(room, start.getTime(), end)))
            if (!received.has(file.path.toLowerCase())) files.set(file.path.toLowerCase(), file)
        const newest = (all: Map<string, { path: string; at: number }>, limit: number) =>
          [...all.values()]
            .toSorted((a, b) => b.at - a.at)
            .slice(0, limit)
            .map((item) => ({ path: item.path, at: moment(item.at) }))

        const result = {
          ...{ from, to, conversations, indexed },
          made: newest(files, LIMIT.made),
          received: newest(received, LIMIT.received),
          more: {
            conversations: Math.max(0, held.length - LIMIT.conversations),
            made: Math.max(0, files.size - LIMIT.made),
            received: Math.max(0, received.size - LIMIT.received),
          },
        } satisfies typeof Output.Type
        return { output: result, content: toModelContent(result) }
      }),
  }
}
