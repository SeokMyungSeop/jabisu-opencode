import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { WorkDay } from "@opencode/core/plugin/jabisu/work/day-tool"
import { WorkIndex } from "@opencode/core/plugin/jabisu/work/index"
import { openWorkDatabase } from "#jabisu-work-database"
import { DateTime, Effect } from "effect"

const folders: string[] = []

afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true, maxRetries: 5 })
})

/** What was said in a conversation of its own; the others all say the same. */
const SAID: Readonly<Record<string, readonly { at: string; until?: string; user?: string; ai?: string }[]>> = {
  // A briefing at which the person went on asking.
  브리핑: [
    { at: "2027-01-04T08:50", user: "오늘 아침 브리핑을 해 줘" },
    { at: "2027-01-04T08:51", until: "2027-01-04T08:52", ai: "기한이 세 개 있어요." },
    { at: "2027-01-04T09:20", user: "3번 간담회 안내 문자를 써 줘" },
    { at: "2027-01-04T09:21", until: "2027-01-04T09:22", ai: "문자를 썼어요." },
    ...["주차 안내도 넣어 줘", "더 짧게", "존댓말로", "끝에 전화번호"].map((user, index) => ({
      at: `2027-01-04T09:3${index}`,
      user,
    })),
  ],
  // One that waited two hours for an approval in the middle of its answer.
  예약: [
    { at: "2027-01-04T13:00", user: "주간 보고를 만들어 줘" },
    { at: "2027-01-04T13:01", until: "2027-01-04T15:01", ai: "보고서를 만들었어요." },
  ],
}

const at = (text: string) => new Date(text).getTime()

function setup(
  options: {
    readonly unread?: boolean
    readonly many?: number
    readonly briefed?: boolean
    /** When the schedule began that asks in a conversation of its own. */
    readonly own?: string
  } = {},
) {
  const root = mkdtempSync(path.join(os.tmpdir(), "jabisu-day-"))
  folders.push(root)
  const global = { data: path.join(root, "data"), config: path.join(root, "config") }
  const file = (name: string, when: string) => {
    const target = path.join(root, name)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, "x")
    utimesSync(target, new Date(when), new Date(when))
    return target
  }
  const session = (id: string, created: string, updated: string, more: Record<string, unknown> = {}) => ({
    id,
    title: `${id} 대화`,
    location: { directory: path.join(root, "작업실") },
    time: { created: DateTime.makeUnsafe(at(created)), updated: DateTime.makeUnsafe(at(updated)) },
    ...more,
  })
  const sessions = [
    session("오늘", "2027-01-04T09:00", "2027-01-04T10:30"),
    session("예약", "2027-01-04T13:00", "2027-01-04T15:01", { metadata: { schedule: "sch_1" } }),
    session("이어서", "2026-12-30T09:00", "2027-01-04T11:00"),
    session("묵은", "2026-12-28T09:00", "2027-01-04T10:40"),
    session("어제", "2027-01-03T09:00", "2027-01-03T09:10"),
    session("나", options.own ?? "2027-01-04T17:50", options.own ?? "2027-01-04T17:50", {
      ...(options.own ? { metadata: { schedule: "sch_3" } } : {}),
    }),
    ...(options.briefed
      ? [session("브리핑", "2027-01-04T08:50", "2027-01-04T09:33", { metadata: { schedule: "sch_2" } })]
      : []),
  ]
  const tool = WorkDay.tool({
    global,
    directory: path.join(root, "예약방"),
    // SAFETY: the tool lists conversations and reads what each says; it uses nothing else.
    session: {
      list: () =>
        options.unread
          ? Effect.fail(new Error("locked"))
          : Effect.succeed({
              data: [
                ...Array.from({ length: options.many ?? 0 }, (_, index) =>
                  session(`${index}`, "2027-01-04T12:00", "2027-01-04T12:00"),
                ),
                ...sessions,
              ],
              cursor: {},
            }),
      context: ({ sessionID }: { sessionID: string }) =>
        SAID[sessionID]
          ? Effect.succeed(
              SAID[sessionID]!.map((message) => ({
                ...(message.user
                  ? { type: "user", text: message.user }
                  : { type: "assistant", content: [{ type: "text", text: message.ai }] }),
                time: {
                  created: DateTime.makeUnsafe(at(message.at)),
                  ...(message.until ? { completed: DateTime.makeUnsafe(at(message.until)) } : {}),
                },
              })),
            )
          : sessionID === "이어서"
            ? Effect.fail(new Error("gone"))
            : Effect.succeed(
                [
                  ...(sessionID === "묵은"
                    ? [
                        { at: "2026-12-28T09:00", type: "user", text: "출장비 정산표를 만들어 줘" },
                        { at: "2026-12-28T09:05", type: "assistant", content: [{ type: "text", text: "만들었어요." }] },
                      ]
                    : []),
                  { at: "2027-01-04T09:00", type: "user", text: `결과보고 초안을\n써 줘 ${"가".repeat(300)}` },
                  { at: "2027-01-04T09:01", type: "assistant", content: [{ type: "text", text: "먼저 볼게요." }] },
                  {
                    at: "2027-01-04T10:30",
                    type: "assistant",
                    content: [
                      {
                        type: "tool",
                        name: "read",
                        state: { status: "completed", input: { path: "옆 사람 것.hwpx" } },
                      },
                      { type: "text", text: "초안을 만들었어요." },
                    ],
                  },
                ].map(({ at: when, ...message }) => ({ ...message, time: { created: DateTime.makeUnsafe(at(when)) } })),
              ),
    } as never,
  })
  const run = (input: typeof WorkDay.Input.Type) => Effect.runPromise(tool.execute(input, { sessionID: "나" as never }))
  return { root, global, file, run }
}

test("gathers a day's conversations, files and received documents, and says what it does not know", async () => {
  const it = setup()
  it.file("작업실/결과보고.hwpx", "2027-01-04T10:00")
  it.file("작업실/안쪽/표.xlsx", "2027-01-04T23:59")
  it.file("작업실/~$결과보고.docx", "2027-01-04T10:00")
  it.file("작업실/옛것.hwpx", "2027-01-03T23:59")
  it.file("작업실/node_modules/x.js", "2027-01-04T10:00")
  const { output, content } = await it.run({ from: "2027-01-04", to: "2027-01-04" })

  expect(output.conversations.map((item) => [item.title, item.scheduled])).toEqual([
    ["오늘 대화", false],
    ["예약 대화", true],
    ["이어서 대화", false],
    ["묵은 대화", false],
  ])
  expect(output.conversations[0]).toMatchObject({ room: "작업실", at: "1월 4일 10:30", answered: "초안을 만들었어요." })
  expect(output.conversations[0]!.asked).toMatch(/^결과보고 초안을 써 줘 가+…$/)
  expect(output.conversations[0]!.began).toBeUndefined()
  expect(output.conversations[2]!.asked).toBeUndefined()
  // One gone back to after a week: what was asked today, and what was asked and done then, are told apart.
  expect(output.conversations[3]).toMatchObject({
    asked: expect.stringMatching(/^결과보고 초안을/),
    began: expect.stringContaining("출장비 정산표"),
    answered: "초안을 만들었어요.",
  })
  expect(content).toContain("그때 이미 답했다")
  expect(output.made.map((item) => path.basename(item.path))).toEqual(["표.xlsx", "결과보고.hwpx"])
  expect(output.indexed).toBe(false)
  expect(content).toContain("업무 비서")
})

test("tells what the person did from what a schedule did on its own", async () => {
  const it = setup()
  it.file("작업실/초안.md", "2027-01-04T10:00")
  // Written as the run began, while it waited for an approval, as it ended, and changed again afterwards.
  it.file("작업실/처음.md", "2027-01-04T13:03")
  it.file("작업실/기다리는 동안.hwpx", "2027-01-04T14:00")
  it.file("작업실/주간 보고.hwpx", "2027-01-04T15:01")
  it.file("작업실/고친 보고.hwpx", "2027-01-04T15:20")
  // Elsewhere at the same moment.
  it.file("작업실2/옆.md", "2027-01-04T13:03")
  const { output, content } = await it.run({ from: "2027-01-04", to: "2027-01-04" })
  const said = (title: string) => content.split("\n").find((line) => line.includes(`「${title}」`))
  const names = (files: readonly { path: string }[]) => files.map((item) => path.basename(item.path))

  expect(said("오늘 대화")).toContain("(사용자가 직접 나눈 대화, ")
  expect(said("예약 대화")).toContain("1월 4일 13:00 ")
  expect(said("예약 대화")).toContain("(예약이 한 일, ")
  expect(names(output.scheduled)).toEqual(["주간 보고.hwpx", "처음.md"])
  expect(names(output.made)).toEqual(["고친 보고.hwpx", "기다리는 동안.hwpx", "초안.md"])
  expect(content).toContain("## 예약이 일하면서 만든 파일 2")
  expect(content).toContain("사용자가 한 일로 적지 않는다")
  // A report to one's superior had 「만든 사람 확인 안 됨」 behind nearly every file.
  expect(content).toContain("누가 만들었는지는 보고서에 적지 않는다")
  expect(content).toContain("예약이 처음 만들었더라도 그 뒤에 사용자가 고친 것이니 빼지 않는다")
  expect(content).not.toContain("모름")
})

test("counts what the person went on asking in a schedule's conversation as the person's", async () => {
  const { output, content } = await setup({ briefed: true }).run({ from: "2027-01-04", to: "2027-01-04" })
  const [person, run] = output.conversations.filter((item) => item.title === "브리핑 대화")

  expect(person).toMatchObject({ scheduled: false, followed: true, answered: "문자를 썼어요." })
  expect(person!.asked).toBe("3번 간담회 안내 문자를 써 줘 / 주차 안내도 넣어 줘 / 더 짧게 / 그 밖에 2번 더 부탁함")
  expect(run).toMatchObject({ scheduled: true, asked: "오늘 아침 브리핑을 해 줘", answered: "기한이 세 개 있어요." })
  expect(content).toContain("예약이 시작한 대화에서 이어서 시킴")
  // The next day none of it is told.
  const next = await setup({ briefed: true }).run({ from: "2027-01-05", to: "2027-01-05" })
  expect(next.output.conversations).toEqual([])
})

test("says that what an AI answered is not a fact", async () => {
  const { content } = await setup().run({ from: "2027-01-04", to: "2027-01-04" })

  expect(content).toContain("AI의 마지막 답(확인된 사실 아님): 초안을 만들었어요.")
  expect(content).toContain("숫자·평가·기한은 원래 문서나 사용자의 말에 있는 것만 쓴다")
})

test("says that the conversations could not be read, or that older ones may be missing", async () => {
  const days = { from: "2027-01-04", to: "2027-01-04" }
  const unread = await setup({ unread: true }).run(days)
  expect(unread.output.listed).toBe("none")
  expect(unread.content).toContain("대화 목록을 읽지 못했다")
  expect(unread.content).not.toContain("## 대화 0")

  // The page is full, and its last one is still of those days.
  const cut = await setup({ many: 200 }).run({ ...days, from: "2027-01-01" })
  expect(cut.output.listed).toBe("latest")
  expect(cut.content).toContain("최근 대화 200개까지만 보았다")

  const { output, content } = await setup().run(days)
  expect(output.listed).toBe("all")
  expect(content).not.toMatch(/읽지 못했다|까지만 보았다/)
})

test("tells received documents from the person's own, over days", async () => {
  const it = setup()
  mkdirSync(path.join(it.global.data, "jabisu"), { recursive: true })
  mkdirSync(path.dirname(WorkIndex.file(it.global)), { recursive: true })
  const db = openWorkDatabase(WorkIndex.file(it.global))!
  WorkIndex.migrate(db)
  const inbox = path.join(it.root, "받은")
  WorkIndex.track(db, [{ folder: inbox, role: "received" }])
  it.file("받은/공문.hwp", "2027-01-02T09:00")
  it.file("받은/지난달.hwp", "2026-12-01T09:00")
  await Effect.runPromise(WorkIndex.scan(db, inbox))
  db.close()
  const { output } = await it.run({ from: "2027-01-01", to: "2027-01-04" })

  expect(output.received.map((item) => path.basename(item.path))).toEqual(["공문.hwp"])
  expect(output.indexed).toBe(true)
  expect(output.conversations.map((item) => item.title)).toContain("어제 대화")
})

test("counts the files of the 작업실 it is asked in and of one talked in lately, on a day no one talked", async () => {
  const it = setup()
  it.file("예약방/추진 실적(초안).hwpx", "2027-01-06T16:30")
  it.file("작업실/간담회 계획.xlsx", "2027-01-06T17:00")
  it.file("예약방/AppData/남.log", "2027-01-06T17:00")
  it.file("모르는 폴더/남.txt", "2027-01-06T17:00")
  const { output, content } = await it.run({ from: "2027-01-06", to: "2027-01-06" })
  expect(output.conversations).toEqual([])
  expect(output.made.map((file) => path.basename(file.path))).toEqual(["간담회 계획.xlsx", "추진 실적(초안).hwpx"])
  expect(content).not.toContain("기록이 없다")
  // What it may not have found it does not say is not there.
  expect(content).toContain("다른 폴더에서 한 일은 여기에 없다")
  // Long after anyone talked there, only the 작업실 it is asked in counts.
  it.file("작업실/묵은.txt", "2027-02-01T10:00")
  it.file("예약방/새것.txt", "2027-02-01T10:00")
  const later = await it.run({ from: "2027-02-01", to: "2027-02-01" })
  expect(later.output.made.map((file) => path.basename(file.path))).toEqual(["새것.txt"])
})

test("does not count what the schedule that asks has just written as the person's", async () => {
  const [began, wrote] = [180_000, 60_000].map((ago) => new Date(Date.now() - ago).toISOString())
  const it = setup({ own: began })
  it.file("작업실/업무 일지.md", wrote!)
  const from = new Date(Date.now() - 86_400_000).toLocaleDateString("sv")
  const { output } = await it.run({ from })
  expect(output.scheduled.map((file) => path.basename(file.path))).toEqual(["업무 일지.md"])
  expect(output.made.map((file) => path.basename(file.path))).not.toContain("업무 일지.md")
})

test("says that there is no record of a day without anything, and what to do then", async () => {
  const empty = await setup().run({ from: "2027-01-05", to: "2027-01-05" })
  expect(empty.content).toContain("이 기간에는 기록이 없다")
  expect(empty.content).toContain("사용자가 일을 안 했다는 뜻은 아니니")
  expect(empty.content).not.toContain("다른 곳에도 없으니")
  expect(empty.content).toContain("대화 저장 파일을 뒤지지 않는다")
  expect((await setup().run({ from: "2027-01-04", to: "2027-01-04" })).content).not.toContain("기록이 없다")
  expect((await setup({ unread: true }).run({ from: "2027-01-05", to: "2027-01-05" })).content).not.toContain(
    "기록이 없다",
  )
})

test("refuses a period that ends before it begins", async () => {
  const it = setup()
  expect(it.run({ from: "2027-01-04", to: "2027-01-03" })).rejects.toThrow()
})
