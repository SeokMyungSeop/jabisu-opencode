export * as ScheduleWhen from "./when.js"

import { Schema } from "effect"

// When a schedule runs: once, on chosen days at set times, on dates of the month, or every so many minutes. All of it is
// this PC's own clock, as the person reads it.

/** The days of the week from Monday, as people here count them. */
export const DAYS = ["월", "화", "수", "목", "금", "토", "일"] as const
export const Day = Schema.Literals(DAYS)
export type Day = typeof Day.Type

const Time = Schema.String.check(Schema.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/)).annotate({
  description: "A time of day such as 09:00 or 17:30",
})

export const Once = Schema.Struct({
  type: Schema.Literal("once"),
  at: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/)).annotate({
    description: "The date and time on this PC, such as 2027-01-04T09:00",
  }),
})

export const Days = Schema.Struct({
  type: Schema.Literal("days"),
  days: Schema.Array(Day).annotate({
    description: "월 to 일; [월, 화, 수, 목, 금] for weekdays, all seven for every day",
  }),
  times: Schema.Array(Time),
})

export const Month = Schema.Struct({
  type: Schema.Literal("month"),
  dates: Schema.Array(Schema.Number).annotate({ description: "Dates of the month; 0 is its last day" }),
  times: Schema.Array(Time),
})

/** The least number of minutes between two runs. */
export const LEAST = 10

export const Every = Schema.Struct({
  type: Schema.Literal("every"),
  minutes: Schema.Number.annotate({ description: `How many minutes apart, at least ${LEAST}` }),
  from: Schema.optional(Time).annotate({ description: "The first run of a day (default 00:00)" }),
  to: Schema.optional(Time).annotate({ description: "The last run of a day at the latest (default: until midnight)" }),
  days: Schema.optional(Schema.Array(Day)).annotate({ description: "Only on these days (default: every day)" }),
})

export const When = Schema.Union([Once, Days, Month, Every])
export type When = typeof When.Type

// A date such as 31 comes again within this many days, and any day of the week within seven.
const AHEAD = 63

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))

/** The moment `minutes` into the day that is `days` after the one `from` is in, by this PC's clock. */
const moment = (from: Date, days: number, minutes: number) =>
  new Date(from.getFullYear(), from.getMonth(), from.getDate() + days, 0, minutes)

const dayOf = (date: Date): Day => DAYS[(date.getDay() + 6) % 7]!

const lastDate = (date: Date) => new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()

/** The minutes of a day it runs at, in order; none on a day it does not run. */
function minutesOn(when: Exclude<When, { type: "once" }>, date: Date): readonly number[] {
  switch (when.type) {
    case "days":
      return when.days.includes(dayOf(date)) ? sorted(when.times.map(minutesOf)) : []
    case "month": {
      const last = lastDate(date)
      // A month without a 31st runs on its last day instead of not at all.
      return when.dates.some((day) => (day === 0 ? last : Math.min(day, last)) === date.getDate())
        ? sorted(when.times.map(minutesOf))
        : []
    }
    case "every": {
      if (when.days?.length && !when.days.includes(dayOf(date))) return []
      const [from, to] = [minutesOf(when.from ?? "00:00"), minutesOf(when.to ?? "23:59")]
      return Array.from(
        { length: Math.max(0, Math.floor((to - from) / when.minutes) + 1) },
        (_, index) => from + index * when.minutes,
      )
    }
  }
}

const sorted = (minutes: readonly number[]) => [...new Set(minutes)].toSorted((a, b) => a - b)

/** When it runs next after a moment, or nothing when it never does again. */
export function next(when: When, after: Date): Date | undefined {
  if (when.type === "once") {
    const at = new Date(when.at)
    return at > after ? at : undefined
  }
  for (let days = 0; days <= AHEAD; days++) {
    const midnight = moment(after, days, 0)
    const found = minutesOn(when, midnight)
      .map((minutes) => moment(after, days, minutes))
      .find((at) => at > after)

    if (found) return found
  }
  return undefined
}

/** How many times it runs on its busiest day. */
export function perDay(when: When) {
  if (when.type === "once") return 1
  if (when.type !== "every") return new Set(when.times).size
  const date = Array.from({ length: 7 }, (_, index) => new Date(2027, 0, 4 + index)).find(
    (day) => minutesOn(when, day).length,
  )

  return date ? minutesOn(when, date).length : 0
}

/** Why a schedule cannot be kept as asked, for the person to read; nothing when it can. */
export function problem(when: When, now: Date): string | undefined {
  if (when.type === "once") {
    const at = new Date(when.at)
    // 2월 30일 would otherwise roll over into March.
    if (Number.isNaN(at.getTime()) || local(at) !== when.at) return `없는 날짜예요: ${when.at.replace("T", " ")}`
    return at > now ? undefined : `이미 지난 시간이에요: ${sayDate(at, now)}`
  }
  if (when.type === "every") {
    if (!Number.isInteger(when.minutes) || when.minutes < LEAST) return `${LEAST}분보다 자주는 할 수 없어요.`
    if (when.minutes > 24 * 60) return "하루보다 드물게 하려면 요일이나 날짜로 정해 주세요."
    if (minutesOf(when.to ?? "23:59") < minutesOf(when.from ?? "00:00"))
      return "끝나는 시간이 시작하는 시간보다 빨라요."
  } else if (!when.times.length) return "몇 시에 할지 정해 주세요."
  if (when.type === "days" && !when.days.length) return "무슨 요일에 할지 정해 주세요."
  if (
    when.type === "month" &&
    (!when.dates.length || when.dates.some((day) => !Number.isInteger(day) || day < 0 || day > 31))
  )
    return "며칠에 할지 1일부터 31일까지로 정해 주세요."

  return undefined
}

const two = (value: number) => String(value).padStart(2, "0")

/** A moment as `2027-01-04T09:00` on this PC's clock. */
export const local = (at: Date) =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`

/** 오전 9시, 오후 5시 30분, 낮 12시, and 새벽 0시, since 「토요일 밤 12시」 would be taken for the end of that day. */
export function sayTime(time: string) {
  const [hour, minute] = [Number(time.slice(0, 2)), Number(time.slice(3))]
  const rest = minute ? ` ${minute}분` : ""

  if (hour === 0) return `새벽 0시${rest}`
  if (hour === 12) return `낮 12시${rest}`
  return `${hour < 12 ? "오전" : "오후"} ${hour % 12}시${rest}`
}

/** 1월 4일(월) 오전 9시, with the year when it is another one. */
export function sayDate(at: Date, now: Date) {
  const year = at.getFullYear() === now.getFullYear() ? "" : `${at.getFullYear()}년 `
  return `${year}${at.getMonth() + 1}월 ${at.getDate()}일(${dayOf(at)}) ${sayTime(local(at).slice(11))}`
}

const and = (words: readonly string[]) =>
  words.length < 3 ? words.join(words.length === 2 ? "·" : "") : `${words.slice(0, -1).join(", ")}, ${words.at(-1)}`

const WEEKDAYS = DAYS.slice(0, 5)

/** 평일마다, 주말마다, 날마다, 매주 월·수요일. */
function sayDays(days: readonly Day[]) {
  const chosen = DAYS.filter((day) => days.includes(day))

  if (chosen.length === 7) return "날마다"
  if (chosen.length === 5 && WEEKDAYS.every((day) => chosen.includes(day))) return "평일마다"
  if (chosen.length === 2 && chosen.includes("토") && chosen.includes("일")) return "주말마다"
  return `매주 ${chosen.join("·")}요일`
}

/** When it runs, as one would say it. */
export function say(when: When, now: Date) {
  const times = (all: readonly string[]) => and(all.toSorted().map(sayTime))

  switch (when.type) {
    case "once":
      return `${sayDate(new Date(when.at), now)}에 한 번`
    case "days":
      return `${sayDays(when.days)} ${times(when.times)}`
    case "month":
      return `매달 ${and(when.dates.toSorted((a, b) => (a || 32) - (b || 32)).map((day) => (day ? `${day}일` : "마지막 날")))} ${times(when.times)}`
    case "every": {
      const apart = when.minutes % 60 ? `${when.minutes}분마다` : `${when.minutes / 60}시간마다`
      const between =
        when.from || when.to ? ` (${sayTime(when.from ?? "00:00")}부터 ${sayTime(when.to ?? "23:59")}까지)` : ""
      const on = when.days?.length && when.days.length < 7 ? `${sayDays(when.days).replace(/마다$/, "")}에 ` : ""
      return `${on}${apart}${between}`
    }
  }
}
