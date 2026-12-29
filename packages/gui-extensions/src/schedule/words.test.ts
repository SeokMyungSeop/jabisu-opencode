import { expect, test } from "bun:test"
import type { JabisuScheduleWhen } from "@opencode/client/promise"
import en from "./i18n/en"
import ko from "./i18n/ko"
import {
  brief,
  choiceOf,
  dayAfter,
  fresh,
  MODES,
  moment,
  nameOf,
  perDay,
  TEMPLATES,
  whenOf,
  won,
  type Day,
} from "./words"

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
  // The list on the left is narrow.
  expect(brief(new Date("2026-12-30T03:12").getTime(), now, "ko")).toMatch(/^12\. 30\.\(수\) 오전 3:12$/)
  expect(brief(new Date("2027-01-04T15:00").getTime(), now, "ko")).toMatch(/^2027\. 1\. 4\.\(월\) 오후 3:00$/)
  expect([0, 0.0002, 0.0035, 1.5].map(won)).toEqual(["0", "1", "5", "2,100"])
  expect(["C:\\Users\\me\\Documents\\받은 문서", "/home/me/일/"].map(nameOf)).toEqual(["받은 문서", "일"])
})

test("starts each template at its time, with what the AI must keep to", () => {
  const weekdays: Day[] = ["월", "화", "수", "목", "금"]
  const times = Object.fromEntries(
    Object.entries(TEMPLATES).map(([kind, choice]) => [kind, whenOf({ ...fresh(now), ...choice })]),
  )
  expect(times).toEqual({
    journal: { type: "days", days: weekdays, times: ["17:50"] },
    briefing: { type: "days", days: weekdays, times: ["08:50"] },
    weekly: { type: "days", days: ["금"], times: ["16:00"] },
    deadline: { type: "once", at: "2026-12-30T09:00" },
  })

  const { "template.journal.text": journal, "template.briefing.text": briefing, "template.weekly.text": weekly } = ko
  for (const text of [journal, briefing, weekly]) expect(text).toContain("찾은 것만 적고 지어내지 마.")
  // Without this it went on to make a PDF no one had asked for, and waited all evening to install what makes one.
  expect(journal).toContain("파일은 이것 하나만 만들고 다른 형식으로 바꾸지 마.")
  expect(weekly).toContain("이 파일 하나만 만들고 다른 형식으로 또 만들지 마.")
  expect(weekly).toContain("(확인 필요)")
  expect(briefing).toContain("파일은 만들지 말고 대화로만 답해 줘.")
  // On a Monday it is Friday's papers that are new.
  expect(briefing).toContain("지난 근무일(월요일이면 금요일)부터")
  expect(en["template.briefing.text"]).toMatch(/last working day \(Friday, on a Monday\)/i)
  for (const text of [en["template.journal.text"], en["template.briefing.text"], en["template.weekly.text"]])
    expect(text).toMatch(/write only what you find and make nothing up/i)
})

test("says which day a reminder of a deadline is for, so that no one counts days", () => {
  const { at } = { ...fresh(now), ...TEMPLATES.deadline }
  expect(dayAfter(at, "ko")).toMatch(/^12월 31일 ?\(목\)$/)
  expect(dayAfter("2026-12-31T09:00", "ko")).toMatch(/^1월 1일 ?\(금\)$/)
  expect(dayAfter("", "ko")).toBeUndefined()
  expect(ko["template.deadline.text"]).toStartWith("내일까지")
  expect(ko["template.deadline.name"]).not.toBe("")
})

test("has every word in Korean and English", () => {
  expect(Object.keys(ko).toSorted()).toEqual(Object.keys(en).toSorted())
})
