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

const at = (text: string) => new Date(text).getTime()

function setup() {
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
    session("예약", "2027-01-04T08:50", "2027-01-04T08:51", { metadata: { schedule: "sch_1" } }),
    session("이어서", "2026-12-30T09:00", "2027-01-04T11:00"),
    session("묵은", "2026-12-28T09:00", "2027-01-04T10:40"),
    session("어제", "2027-01-03T09:00", "2027-01-03T09:10"),
    session("나", "2027-01-04T17:50", "2027-01-04T17:50"),
  ]
  const tool = WorkDay.tool({
    global,
    // SAFETY: the tool lists conversations and reads what each says; it uses nothing else.
    session: {
      list: () => Effect.succeed({ data: sessions, cursor: {} }),
      context: ({ sessionID }: { sessionID: string }) =>
        sessionID === "이어서"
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
                  content: [{ type: "tool" }, { type: "text", text: "초안을 만들었어요." }],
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
  expect(content).toContain("예약이 한 일")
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

test("refuses a period that ends before it begins", async () => {
  const it = setup()
  expect(it.run({ from: "2027-01-04", to: "2027-01-03" })).rejects.toThrow()
})
