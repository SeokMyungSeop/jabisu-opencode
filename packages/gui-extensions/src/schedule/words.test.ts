import { expect, test } from "bun:test"
import type { JabisuScheduleWhen } from "@opencode/client/promise"
import en from "./i18n/en"
import ko from "./i18n/ko"
import { choiceOf, fresh, MODES, moment, nameOf, perDay, whenOf, won } from "./words"

const now = new Date("2026-12-29T18:00")

test("reads a schedule's time into the form and back as it was", () => {
  const all: JabisuScheduleWhen[] = [
    { type: "once", at: "2027-01-04T09:00" },
    { type: "days", days: ["월", "화", "수", "목", "금", "토", "일"], times: ["09:00"] },
    { type: "days", days: ["월", "화", "수", "목", "금"], times: ["09:00", "17:30"] },
    { type: "days", days: ["수", "일"], times: ["00:10"] },
    { type: "month", dates: [1, 15, 0], times: ["09:00"] },
    { type: "every", minutes: 25, from: "09:00", to: "18:00" },
    { type: "every", minutes: 30, from: "09:00", to: "18:00", days: ["월", "화", "수", "목", "금"] },
  ]

  expect(all.map((when) => whenOf(choiceOf(when, now)))).toEqual(all)
  expect(all.map((when) => choiceOf(when, now).mode)).toEqual([
    "once",
    "daily",
    "weekdays",
    "weekly",
    "monthly",
    "every",
    "every",
  ])
})

test("waits for what a time still needs, and drops what is given twice", () => {
  const base = fresh(now)
  expect(whenOf({ ...base, times: [""] })).toBeUndefined()
  expect(whenOf({ ...base, mode: "weekly", days: [] })).toBeUndefined()
  expect(whenOf({ ...base, mode: "monthly", dates: [] })).toBeUndefined()
  expect(whenOf({ ...base, mode: "once", at: "" })).toBeUndefined()
  expect(whenOf({ ...base, mode: "every", on: [] })).toBeUndefined()
  expect(whenOf({ ...base, mode: "daily", times: ["17:00", "09:00", "17:00"] })).toMatchObject({
    times: ["09:00", "17:00"],
  })
  // A browser hands over seconds too when they are not zero.
  expect(whenOf({ ...base, mode: "once", at: "2027-01-04T09:00:30" })).toEqual({ type: "once", at: "2027-01-04T09:00" })

  for (const mode of MODES) expect(whenOf({ ...base, mode })).toBeDefined()
})

test("counts the runs of a day, and says moments and costs as one reads them", () => {
  const base = fresh(now)
  expect(perDay({ ...base, mode: "every", minutes: 10, from: "09:00", to: "18:00" })).toBe(55)
  expect(perDay({ ...base, times: ["09:00", "17:00"] })).toBe(2)
  expect(moment(new Date("2026-12-30T09:05").getTime(), now, "ko")).toMatch(/^12월 30일 ?\(수\) 오전 9:05$/)
  expect(moment(new Date("2027-01-04T09:00").getTime(), now, "ko")).toStartWith("2027년 1월 4일")
  expect([0, 0.0002, 0.0035, 1.5].map(won)).toEqual(["0", "1", "5", "2,100"])
  expect(["C:\\Users\\me\\Documents\\받은 문서", "/home/me/일/"].map(nameOf)).toEqual(["받은 문서", "일"])
})

test("has every word in Korean and English", () => {
  expect(Object.keys(ko).toSorted()).toEqual(Object.keys(en).toSorted())
})
