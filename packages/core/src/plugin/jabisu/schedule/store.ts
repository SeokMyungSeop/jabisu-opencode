export * as ScheduleStore from "./store.js"

import { openWorkDatabase } from "#jabisu-work-database"
import type { Global } from "@opencode/util/global"
import { Hash } from "@opencode/util/hash"
import { existsSync, mkdirSync } from "node:fs"
import path from "path"
import type { Value, WorkDatabase } from "../work/database-types.js"
import { ScheduleWhen } from "./when.js"

// What is to be done at a set time, and what came of it, in a file of its own: the conversations' database is left as
// it is. The engine's runner, the tools and the app's window all go through this one file, each opening it as it needs.

/** `work`: the AI does it in a new conversation. `remind`: only the words are shown, which costs nothing. */
export type Kind = "work" | "remind"

export interface Schedule {
  readonly id: string
  readonly kind: Kind
  readonly name: string
  readonly when: ScheduleWhen.When
  /** What the AI is asked, or what the reminder says. */
  readonly text: string
  /** The 작업실 it works in. */
  readonly directory: string
  /** The model it was made with, which it keeps. */
  readonly model?: { readonly providerID: string; readonly id: string; readonly variant?: string }
  /** The MCP servers it may use without asking, which the person saw when it was made. */
  readonly services: readonly string[]
  readonly status: "active" | "paused" | "done"
  /** Why it was paused, when it was not the person who did. */
  readonly reason?: string
  readonly due?: number
  /** Runs in a row that failed. */
  readonly failures: number
  readonly created: number
}

/**
 * `queued` until others have made room, `running`, `waiting` for the person's approval, `done`, `partly` done without
 * what was not approved, `failed`, `stopped` by 자비수 closing or by the person, `continued` by the person in its
 * conversation, `reminded`.
 */
export type Outcome =
  | "queued"
  | "running"
  | "waiting"
  | "done"
  | "partly"
  | "failed"
  | "stopped"
  | "continued"
  | "reminded"

/** Whether a run is still at it, or about to be. */
export const active = (outcome: Outcome) => outcome === "queued" || outcome === "running" || outcome === "waiting"

/** What the person wants done at once: `now`, once besides its times, or `stop`, the run at work. */
export type Wish = "now" | "stop"

export interface Run {
  readonly id: number
  readonly schedule: string
  /** When it was due, and when it began. */
  readonly due: number
  readonly started: number
  readonly ended?: number
  readonly outcome: Outcome
  /** The conversation it works in. */
  readonly session?: string
  /** What the person should know of it, such as why it failed or what waits for approval. */
  readonly note?: string
  /** US dollars. */
  readonly cost: number
  /** The 작업실 it worked in, which its schedule may have left since. */
  readonly directory: string
  /** The folder that holds the files it changed as they were. */
  readonly kept?: string
  readonly seen: boolean
}

type Row = Record<string, Value>

const HOUR = 3_600_000
/** A run this long past its time is said to be late. */
export const LATE = 5 * 60_000
// How long what came of a run is kept.
const KEEP = 90 * 24 * HOUR

/** One file per settings folder, so that a development copy never runs the installed app's schedules. */
export const file = (global: Pick<Global.Interface, "data" | "config">) =>
  path.join(global.data, "jabisu", "schedule", `schedule-${Hash.fast(path.resolve(global.config).toLowerCase())}.db`)

export interface Store {
  readonly list: () => readonly Schedule[]
  readonly get: (id: string) => Schedule | undefined
  readonly add: (
    schedule: Omit<Schedule, "id" | "status" | "failures" | "created" | "due" | "reason">,
    now: number,
  ) => Schedule
  /** Changes what the person may change; a new time or being resumed sets when it is next due. */
  readonly change: (
    id: string,
    changes: Partial<Pick<Schedule, "name" | "when" | "text" | "directory" | "model" | "services" | "status">>,
    now: number,
  ) => Schedule | undefined
  /** Forgets a schedule and its runs, but for what they cost. */
  readonly remove: (id: string) => void
  /** The active ones whose time has come. */
  readonly due: (now: number) => readonly Schedule[]
  /**
   * Takes a due run for this process and sets the next one, skipping any that were missed; false when another process
   * has taken it, or it was changed since it was read.
   */
  readonly claim: (schedule: Schedule, now: number) => boolean
  readonly begin: (schedule: Schedule, due: number, now: number, outcome: Outcome) => number
  readonly record: (run: number, changes: Partial<Omit<Run, "id" | "schedule">>) => void
  /** Counts a run that failed, or that did not, and pauses a schedule with a reason after `limit` failures in a row. */
  readonly result: (id: string, failed: boolean, limit: number, reason: string) => void
  readonly pause: (id: string, reason: string) => void
  /** The runs of a schedule, or of all, newest first. */
  readonly runs: (options: { readonly schedule?: string; readonly limit: number }) => readonly Run[]
  readonly run: (id: number) => Run | undefined
  /** Leaves word for the engine that does it, which may be another one than this. */
  readonly wish: (id: string, wish: Wish) => void
  /** The schedules someone wants done now. */
  readonly wanted: () => readonly string[]
  /** Takes a wish up; false when there is none, or another engine has taken it. */
  readonly grant: (id: string, wish: Wish) => boolean
  /** Ends the runs of processes that are gone, and returns them; `alive` tells whether one still runs. */
  readonly abandoned: (now: number, alive: (pid: number) => boolean) => readonly Run[]
  /** US dollars spent since a moment; without a schedule, also by those that were removed since. */
  readonly spent: (since: number, schedule?: string) => number
  /** The runs the person should hear of and has not, each handed out once. */
  readonly news: () => readonly Run[]
  readonly close: () => void
}

const text = (value: Value | undefined) => (typeof value === "string" ? value : undefined)
const number = (value: Value | undefined) => (typeof value === "number" ? value : undefined)

const toSchedule = (row: Row): Schedule => ({
  id: String(row.id),
  kind: row.kind === "remind" ? "remind" : "work",
  name: String(row.name),
  when: JSON.parse(String(row.moment)) as ScheduleWhen.When,
  text: String(row.body),
  directory: String(row.directory),
  ...(row.model ? { model: JSON.parse(String(row.model)) as Schedule["model"] } : {}),
  services: JSON.parse(String(row.services)) as string[],
  status: row.status as Schedule["status"],
  ...(row.reason ? { reason: String(row.reason) } : {}),
  ...(number(row.due) === undefined ? {} : { due: Number(row.due) }),
  failures: Number(row.failures),
  created: Number(row.created),
})

const toRun = (row: Row): Run => ({
  id: Number(row.id),
  schedule: String(row.schedule),
  due: Number(row.due),
  started: Number(row.started),
  ...(number(row.ended) === undefined ? {} : { ended: Number(row.ended) }),
  outcome: row.outcome as Outcome,
  ...(text(row.session) ? { session: String(row.session) } : {}),
  ...(text(row.note) ? { note: String(row.note) } : {}),
  cost: Number(row.cost),
  directory: String(row.directory),
  ...(text(row.kept) ? { kept: String(row.kept) } : {}),
  seen: row.seen === 1,
})

function prepare(db: WorkDatabase) {
  db.run(`create table if not exists schedules (
    id text primary key, kind text not null, name text not null, moment text not null, body text not null,
    directory text not null, model text, services text not null, status text not null, reason text, due integer,
    failures integer not null default 0, created integer not null
  )`)
  db.run(`create table if not exists runs (
    id integer primary key autoincrement, schedule text not null, due integer not null, started integer not null,
    ended integer, outcome text not null, session text, note text, cost real not null default 0, kept text,
    seen integer not null default 0, pid integer not null, directory text not null
  )`)
  db.run("create table if not exists wishes (schedule text not null, wish text not null, primary key (schedule, wish))")
  db.run("create index if not exists schedules_due on schedules(status, due)")
  db.run("create index if not exists runs_schedule on runs(schedule, id)")
}

/** Opens the file, making it when there is none; nothing on a runtime without SQLite. */
/** Whether anything was ever kept here, so that there is something to look at. */
export const there = (global: Pick<Global.Interface, "data" | "config">) => existsSync(file(global))

export function open(global: Pick<Global.Interface, "data" | "config">): Store | undefined {
  const target = file(global)
  mkdirSync(path.dirname(target), { recursive: true })
  const db = openWorkDatabase(target)
  if (!db) return undefined
  prepare(db)

  return over(db)
}

/** The store over an open database, which tests hand it. */
export function over(db: WorkDatabase): Store {
  const get = (id: string) => {
    const row = db.get<Row>("select * from schedules where id = ?", id)
    return row && toSchedule(row)
  }
  const changed = () => db.get<{ n: number }>("select changes() as n")?.n === 1
  const following = (when: ScheduleWhen.When, now: number) => ScheduleWhen.next(when, new Date(now))?.getTime() ?? null

  return {
    get,
    list: () => db.all<Row>("select * from schedules order by status = 'done', created desc").map(toSchedule),
    add: (schedule, now) => {
      const id = `sch_${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`
      db.run(
        `insert into schedules (id, kind, name, moment, body, directory, model, services, status, due, created)
         values (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        id,
        schedule.kind,
        schedule.name,
        JSON.stringify(schedule.when),
        schedule.text,
        schedule.directory,
        schedule.model ? JSON.stringify(schedule.model) : null,
        JSON.stringify(schedule.services),
        following(schedule.when, now),
        now,
      )
      return get(id)!
    },
    change: (id, changes, now) => {
      const old = get(id)
      if (!old) return undefined
      const next = { ...old, ...changes }
      const status = changes.status ?? (changes.when && old.status === "done" ? "active" : old.status)
      // A time kept as it was keeps when it is due, so that renaming a schedule does not skip the run at hand.
      const reset = changes.when !== undefined || (status === "active" && old.status !== "active")
      const due = status === "active" ? (reset ? following(next.when, now) : (old.due ?? null)) : null

      db.run(
        `update schedules set name = ?, moment = ?, body = ?, directory = ?, model = ?, services = ?, status = ?,
           due = ?, reason = case when ? then null else reason end, failures = case when ? then 0 else failures end
         where id = ?`,
        next.name,
        JSON.stringify(next.when),
        next.text,
        next.directory,
        next.model ? JSON.stringify(next.model) : null,
        JSON.stringify(next.services),
        status === "active" && due === null ? "done" : status,
        due,
        status === "active" ? 1 : 0,
        status === "active" && old.status !== "active" ? 1 : 0,
        id,
      )
      return get(id)
    },
    remove: (id) =>
      db.transaction(() => {
        // One at work is told what it cost only once it has stopped.
        db.run("delete from runs where schedule = ? and cost = 0 and outcome not in ('running', 'waiting')", id)
        db.run(
          `update runs set schedule = '', outcome = 'stopped', session = null, note = null, kept = null, directory = '',
             seen = 1 where schedule = ?`,
          id,
        )
        db.run("delete from schedules where id = ?", id)
      }),
    due: (now) =>
      db.all<Row>("select * from schedules where status = 'active' and due <= ? order by due", now).map(toSchedule),
    claim: (schedule, now) => {
      if (schedule.due === undefined) return false
      const next = following(schedule.when, now)
      let taken = false

      db.transaction(() => {
        db.run(
          "update schedules set due = ?, status = ? where id = ? and status = 'active' and due = ?",
          next,
          next === null ? "done" : "active",
          schedule.id,
          schedule.due!,
        )
        taken = changed()
      })
      return taken
    },
    begin: (schedule, due, now, outcome) => {
      let id = 0
      db.transaction(() => {
        db.run(
          "insert into runs (schedule, due, started, outcome, pid, directory) values (?, ?, ?, ?, ?, ?)",
          schedule.id,
          due,
          now,
          outcome,
          process.pid,
          schedule.directory,
        )
        id = db.get<{ id: number }>("select last_insert_rowid() as id")!.id
        db.run("delete from runs where started < ?", now - KEEP)
      })
      return id
    },
    record: (run, changes) => {
      const entries = Object.entries(changes).map(
        ([key, value]) => [key, typeof value === "boolean" ? Number(value) : (value ?? null)] as const,
      )
      // Of a schedule that was removed, only what it cost is kept.
      if (db.get("select 1 from runs where id = ? and schedule = ''", run)) {
        if (changes.cost !== undefined) db.run("update runs set cost = ? where id = ?", changes.cost, run)
        return
      }
      if (!entries.length) return
      // What came of it is news again whenever it changes, unless it is said not to be.
      const news = changes.outcome === undefined || changes.seen !== undefined ? "" : ", seen = 0"
      db.run(
        `update runs set ${entries.map(([key]) => `${key} = ?`).join(", ")}${news} where id = ?`,
        ...entries.map(([, value]) => value),
        run,
      )
    },
    result: (id, failed, limit, reason) => {
      db.run(
        "update schedules set failures = case when ? then failures + 1 else 0 end where id = ?",
        failed ? 1 : 0,
        id,
      )
      if (failed)
        db.run(
          "update schedules set status = 'paused', due = null, reason = ? where id = ? and status = 'active' and failures >= ?",
          reason,
          id,
          limit,
        )
    },
    pause: (id, reason) =>
      db.run(
        "update schedules set status = 'paused', due = null, reason = ? where id = ? and status <> 'done'",
        reason,
        id,
      ),
    runs: ({ schedule, limit }) =>
      (schedule === undefined
        ? db.all<Row>("select * from runs where schedule <> '' order by id desc limit ?", limit)
        : db.all<Row>("select * from runs where schedule = ? order by id desc limit ?", schedule, limit)
      ).map(toRun),
    run: (id) => {
      const row = db.get<Row>("select * from runs where id = ?", id)
      return row && toRun(row)
    },
    wish: (id, wish) => db.run("insert or ignore into wishes (schedule, wish) values (?, ?)", id, wish),
    wanted: () =>
      db
        .all<{ schedule: string }>("select schedule from wishes where wish = 'now' order by rowid")
        .map((row) => row.schedule),
    grant: (id, wish) => {
      let taken = false
      db.transaction(() => {
        db.run("delete from wishes where schedule = ? and wish = ?", id, wish)
        taken = changed()
      })
      return taken
    },
    abandoned: (now, alive) =>
      db
        .all<Row & { pid: number }>("select * from runs where outcome in ('queued', 'running', 'waiting')")
        .filter((row) => {
          if (alive(row.pid)) return false
          db.run(
            "update runs set outcome = 'stopped', seen = 0, ended = ?, note = ? where id = ? and outcome = ?",
            now,
            row.outcome === "queued"
              ? "순서를 기다리다가 자비수가 꺼져서 하지 못했어요."
              : "자비수가 꺼져서 하던 데서 멈췄어요.",
            Number(row.id),
            String(row.outcome),
          )
          // Another engine that looks at the same moment may have ended it.
          return changed()
        })
        .map(toRun),
    spent: (since, schedule) =>
      (schedule === undefined
        ? db.get<{ sum: number | null }>("select sum(cost) as sum from runs where started >= ?", since)
        : db.get<{ sum: number | null }>(
            "select sum(cost) as sum from runs where started >= ? and schedule = ?",
            since,
            schedule,
          )
      )?.sum ?? 0,
    news: () => {
      let runs: readonly Run[] = []
      db.transaction(() => {
        const news = "seen = 0 and outcome not in ('queued', 'running', 'continued')"
        runs = db.all<Row>(`select * from runs where ${news} order by id`).map(toRun)
        db.run(`update runs set seen = 1 where ${news}`)
      })
      return runs
    },
    close: () => db.close(),
  }
}
