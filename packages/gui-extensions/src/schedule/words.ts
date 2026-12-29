import type { JabisuSchedule, JabisuScheduleRun, JabisuScheduleWhen } from "@opencode/client/promise"

// What the 「예약」 window works out for itself: how a time is chosen, and how a moment and a cost read.

export const DAYS = ["월", "화", "수", "목", "금", "토", "일"] as const

export type Day = (typeof DAYS)[number]

const WEEKDAYS: readonly Day[] = DAYS.slice(0, 5)

/** The ways to choose a time in the window. */
export const MODES = ["once", "daily", "weekdays", "weekly", "monthly", "every"] as const

export type Mode = (typeof MODES)[number]

/** What the form holds, for every way at once, so that changing the way and back loses nothing. */
export interface Choice {
  readonly mode: Mode
  readonly at: string
  readonly times: readonly string[]
  readonly days: readonly Day[]
  readonly dates: readonly number[]
  readonly minutes: number
  readonly from: string
  readonly to: string
  /** The days it runs on every so many minutes. */
  readonly on: readonly Day[]
}

const two = (value: number) => String(value).padStart(2, "0")

/** A moment as an input of the kind `datetime-local` holds it. */
export const local = (at: Date) =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`

/** The choices a new schedule starts from: tomorrow, or every weekday, at nine. */
export function fresh(now: Date): Choice {
  return {
    mode: "weekdays",
    at: `${local(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)).slice(0, 10)}T09:00`,
    times: ["09:00"],
    days: ["월"],
    dates: [1],
    minutes: 60,
    from: "09:00",
    to: "18:00",
    on: WEEKDAYS,
  }
}

/** The ready-made schedules, each with the time it starts from; a reminder of a deadline is for the day before it. */
export const TEMPLATES = {
  journal: { mode: "weekdays", times: ["17:50"] },
  briefing: { mode: "weekdays", times: ["08:50"] },
  weekly: { mode: "weekly", days: ["금"], times: ["16:00"] },
  deadline: { mode: "once" },
} as const satisfies Record<string, Partial<Choice>>

export type Template = keyof typeof TEMPLATES

const sameDays = (one: readonly Day[], other: readonly Day[]) =>
  one.length === other.length && other.every((day) => one.includes(day))

/** The form for a schedule's time. */
export function choiceOf(when: JabisuScheduleWhen, now: Date): Choice {
  const base = fresh(now)

  switch (when.type) {
    case "once":
      return { ...base, mode: "once", at: when.at }
    case "days":
      return {
        ...base,
        mode: sameDays(when.days, DAYS) ? "daily" : sameDays(when.days, WEEKDAYS) ? "weekdays" : "weekly",
        times: when.times,
        days: when.days,
      }
    case "month":
      return { ...base, mode: "monthly", times: when.times, dates: when.dates }
    case "every":
      return {
        ...base,
        mode: "every",
        minutes: when.minutes,
        from: when.from ?? "00:00",
        to: when.to ?? "23:59",
        on: when.days?.length ? when.days : DAYS,
      }
  }
}

/** The time a form says, or nothing while something it needs is empty. */
export function whenOf(choice: Choice): JabisuScheduleWhen | undefined {
  const times = [...new Set(choice.times.filter(Boolean))].toSorted()

  const days = (list: readonly Day[]) =>
    times.length && list.length
      ? { type: "days" as const, days: DAYS.filter((day) => list.includes(day)), times }
      : undefined

  switch (choice.mode) {
    case "once":
      return choice.at ? { type: "once", at: choice.at.slice(0, 16) } : undefined
    case "daily":
      return days(DAYS)
    case "weekdays":
      return days(WEEKDAYS)
    case "weekly":
      return days(choice.days)
    case "monthly":
      return times.length && choice.dates.length
        ? { type: "month", dates: [...new Set(choice.dates)].toSorted((a, b) => (a || 32) - (b || 32)), times }
        : undefined
    case "every":
      return choice.from && choice.to && choice.on.length
        ? {
            type: "every",
            minutes: choice.minutes,
            from: choice.from,
            to: choice.to,
            ...(choice.on.length < DAYS.length ? { days: DAYS.filter((day) => choice.on.includes(day)) } : {}),
          }
        : undefined
  }
}

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))

/** How many times a day a form's schedule runs. */
export function perDay(choice: Choice) {
  if (choice.mode === "once") return 1

  if (choice.mode !== "every") return new Set(choice.times.filter(Boolean)).size

  return Math.max(0, Math.floor((minutesOf(choice.to) - minutesOf(choice.from)) / choice.minutes) + 1)
}

/** 1월 4일(월) 오전 9:00, with the year when it is another one, as the language writes it. */
export function moment(at: number, now: Date, locale: string) {
  const date = new Date(at)

  return date.toLocaleString(locale, {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    month: "long",
    day: "numeric",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  })
}

/** 12. 30.(수) 오전 3:12, for the narrow list, where the longer one is cut off. */
export function brief(at: number, now: Date, locale: string) {
  const date = new Date(at)

  return date
    .toLocaleString(locale, {
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
      month: "numeric",
      day: "numeric",
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    })
    .replace(". (", ".(")
}

/** 1월 1일(금), the day after the one a form's reminder is for. */
export function dayAfter(at: string, locale: string) {
  const date = new Date(at)

  if (Number.isNaN(date.getTime())) return undefined

  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).toLocaleDateString(locale, {
    month: "long",
    day: "numeric",
    weekday: "short",
  })
}

// The window says about how much a run cost; what was billed is in the conversation, at the day's rate.
const WON_PER_DOLLAR = 1400

export const won = (dollars: number) => {
  const value = dollars * WON_PER_DOLLAR

  return value > 0 && value < 1 ? "1" : Math.round(value).toLocaleString("ko-KR")
}

/** The run a schedule has at work, or waiting for its turn or an answer, if any. */
export const active = (schedule: Pick<JabisuSchedule, "runs">) =>
  schedule.runs.find((run) => ["queued", "running", "waiting"].includes(run.outcome))

/** Whether a run left something its conversation can go on with. */
export const unfinished = (run: JabisuScheduleRun) =>
  run.session !== undefined && (run.outcome === "partly" || run.outcome === "stopped" || run.outcome === "failed")

/** A folder's own name. */
export const nameOf = (directory: string) => directory.split(/[\\/]/).filter(Boolean).at(-1) ?? directory
