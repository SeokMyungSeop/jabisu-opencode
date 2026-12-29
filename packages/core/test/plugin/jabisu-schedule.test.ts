import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { ScheduleAlone } from "@opencode/core/plugin/jabisu/schedule/alone"
import { ScheduleRunner } from "@opencode/core/plugin/jabisu/schedule/runner"
import { ScheduleStore } from "@opencode/core/plugin/jabisu/schedule/store"
import { ScheduleTool } from "@opencode/core/plugin/jabisu/schedule/tool"
import { ScheduleWhen } from "@opencode/core/plugin/jabisu/schedule/when"
import { Permission } from "@opencode/core/permission"
import { FSUtil } from "@opencode/util/fs-util"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect } from "effect"

const at = (text: string) => new Date(text)
const folders: string[] = []
const folder = () => {
  const made = mkdtempSync(path.join(os.tmpdir(), "jabisu-schedule-"))
  folders.push(made)
  return made
}

afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true, maxRetries: 5 })
})

const weekly: ScheduleWhen.When = { type: "days", days: ["월", "수"], times: ["17:30", "09:00"] }

describe("when a schedule runs", () => {
  const all = (when: ScheduleWhen.When, from: string, count: number) => {
    const found: string[] = []
    let moment = at(from)
    for (let index = 0; index < count; index++) {
      const next = ScheduleWhen.next(when, moment)
      if (!next) break
      found.push(ScheduleWhen.local(next))
      moment = next
    }
    return found
  }

  test("once, on days of the week, on dates and every so many minutes", () => {
    expect(all({ type: "once", at: "2027-01-04T09:00" }, "2026-12-29T20:00", 3)).toEqual(["2027-01-04T09:00"])
    expect(all(weekly, "2026-12-28T09:00", 4)).toEqual([
      "2026-12-28T17:30",
      "2026-12-30T09:00",
      "2026-12-30T17:30",
      "2027-01-04T09:00",
    ])
    const hourly = { type: "every", minutes: 90, from: "09:00", to: "13:00", days: ["금"] } as const
    expect(all(hourly, "2026-12-29T00:00", 4)).toEqual([
      "2027-01-01T09:00",
      "2027-01-01T10:30",
      "2027-01-01T12:00",
      "2027-01-08T09:00",
    ])
  })

  test("runs on the last day of a month that has no 31st, and on the last day when asked", () => {
    const month = (dates: number[]) => ({ type: "month", dates, times: ["09:00"] }) as const
    expect(all(month([31]), "2027-01-31T10:00", 3)).toEqual([
      "2027-02-28T09:00",
      "2027-03-31T09:00",
      "2027-04-30T09:00",
    ])
    expect(all(month([0]), "2028-01-31T10:00", 2)).toEqual(["2028-02-29T09:00", "2028-03-31T09:00"])
    // Both 30 and 31 fall on the same day of February, once.
    expect(all(month([30, 31]), "2027-02-01T00:00", 2)).toEqual(["2027-02-28T09:00", "2027-03-30T09:00"])
  })

  test("says it as one would, and why it cannot be kept", () => {
    const now = at("2026-12-29T20:00")
    const say = (when: ScheduleWhen.When) => ScheduleWhen.say(when, now)
    expect(say(weekly)).toBe("매주 월·수요일 오전 9시·오후 5시 30분")
    expect(say({ type: "days", days: ["금", "목", "수", "화", "월"], times: ["12:00"] })).toBe("평일마다 낮 12시")
    expect(say({ type: "month", dates: [0, 1], times: ["00:10"] })).toBe("매달 1일·마지막 날 밤 12시 10분")
    expect(say({ type: "every", minutes: 60, from: "09:00", to: "18:00" })).toBe(
      "1시간마다 (오전 9시부터 오후 6시까지)",
    )
    expect(say({ type: "once", at: "2027-01-04T09:00" })).toBe("2027년 1월 4일(월) 오전 9시에 한 번")

    const wrong = (when: ScheduleWhen.When) => ScheduleWhen.problem(when, now)
    expect(wrong({ type: "once", at: "2027-02-30T09:00" })).toContain("없는 날짜")
    expect(wrong({ type: "once", at: "2026-12-29T19:59" })).toContain("이미 지난 시간")
    expect(wrong({ type: "every", minutes: 5 })).toContain("10분")
    expect(wrong({ type: "days", days: [], times: ["09:00"] })).toContain("요일")
    expect(wrong({ type: "month", dates: [32], times: ["09:00"] })).toContain("31일")
    expect(wrong(weekly)).toBeUndefined()
    expect(ScheduleWhen.perDay({ type: "every", minutes: 10, from: "09:00", to: "18:00" })).toBe(55)
  })
})

describe("the schedules' file", () => {
  const store = () => {
    const root = folder()
    const open = () => ScheduleStore.open({ data: path.join(root, "data"), config: path.join(root, "config") })!
    return { open, root }
  }
  const made = (db: ScheduleStore.Store, when: ScheduleWhen.When, now: string) =>
    db.add(
      { kind: "work", name: "정리", when, text: "정리해 줘", directory: "C:/work", services: [] },
      at(now).getTime(),
    )

  test("does a run missed many times once, and gives a run to only one of two engines", () => {
    const { open } = store()
    const [one, two] = [open(), open()]
    made(one, weekly, "2026-12-01T00:00")
    const now = at("2026-12-29T20:00").getTime()
    const [seen, other] = [one.due(now), two.due(now)]
    expect(seen).toHaveLength(1)

    expect([one.claim(seen[0]!, now), two.claim(other[0]!, now)]).toEqual([true, false])
    expect(two.due(now)).toEqual([])
    expect(ScheduleWhen.local(new Date(one.get(seen[0]!.id)!.due!))).toBe("2026-12-30T09:00")
    one.close()
    two.close()
  })

  test("keeps its time when only the name changes, and pauses after failures in a row", () => {
    const { open } = store()
    const db = open()
    const { id, due } = made(db, weekly, "2026-12-29T20:00")
    const later = at("2027-01-20T20:00").getTime()
    expect(db.change(id, { name: "새 이름" }, later)).toMatchObject({ name: "새 이름", due })
    for (const failed of [true, true, false, true, true]) db.result(id, failed, 3, "안 돼요")
    expect(db.get(id)).toMatchObject({ status: "active", failures: 2 })
    db.result(id, true, 3, "안 돼요")
    expect(db.get(id)).toMatchObject({ status: "paused", reason: "안 돼요" })
    expect(db.due(later)).toEqual([])
    const again = db.change(id, { status: "active" }, later)!
    expect(again).toMatchObject({ status: "active", failures: 0 })
    expect(again.reason).toBeUndefined()
    expect(again.due).toBeGreaterThan(later)
    db.close()
  })

  test("puts back what an engine that is gone had changed", async () => {
    const { open, root } = store()
    const db = open()
    const directory = path.join(root, "작업실")
    mkdirSync(directory)
    const schedule = db.add(
      { kind: "work", name: "정리", when: weekly, text: "정리", directory, services: [] },
      at("2026-12-29T20:00").getTime(),
    )
    const run = db.begin(schedule, 1, 2, "running")
    const kept = path.join(ScheduleRunner.folder({ data: path.join(root, "data") }), String(run))
    mkdirSync(kept, { recursive: true })
    for (const [name, then, now] of [
      ["가.txt", "처음", "바뀜"],
      ["나.txt", "그대로", "그대로"],
    ] as const) {
      writeFileSync(path.join(kept, name), then)
      writeFileSync(path.join(directory, name), now)
    }
    expect(db.abandoned(3, () => false).map((item) => [item.id, item.directory])).toEqual([[run, directory]])
    expect(await ScheduleRunner.settle(kept, directory)).toBe(true)
    expect(await ScheduleRunner.restore(kept, directory)).toEqual(["가.txt"])
    expect(readFileSync(path.join(directory, "가.txt"), "utf8")).toBe("처음")
    db.close()
  })

  test("ends the runs of an engine that is gone, tells each piece of news once, and forgets a removed one's runs", () => {
    const { open } = store()
    const db = open()
    const schedule = made(db, weekly, "2026-12-29T20:00")
    const run = db.begin(schedule, 1, 2, "running")
    expect(db.news()).toEqual([])
    db.abandoned(3, () => true)
    expect(db.run(run)?.outcome).toBe("running")
    db.abandoned(3, () => false)
    expect(db.run(run)).toMatchObject({ outcome: "stopped", ended: 3 })
    expect(db.run(run)?.note).toContain("꺼져서")

    db.record(run, { outcome: "waiting" })
    expect(db.news().map((item) => item.outcome)).toEqual(["waiting"])
    expect(db.news()).toEqual([])
    db.record(run, { outcome: "done", cost: 0.5 })
    expect(db.news().map((item) => item.outcome)).toEqual(["done"])
    expect(db.spent(0)).toBe(0.5)
    db.remove(schedule.id)
    expect([db.list(), db.runs({ limit: 9 })]).toEqual([[], []])
    db.close()
  })
})

const alone = (directory: string, text = "정리해 줘"): ScheduleAlone.Alone => ({
  run: 1,
  directory,
  sites: new Set(ScheduleAlone.sitesIn(text)),
  read: new Set(),
  pictures: ScheduleAlone.pictures(text),
  services: new Set(),
  folder: path.join(directory, "..", `${path.basename(directory)}-kept`),
  kept: new Set(),
  whole: false,
  large: false,
})

describe("what a run asks about", () => {
  test("asks before it goes where only a paper sends it, or sends something along", () => {
    const run = alone("C:/work", "https://www.sejong.go.kr/news 를 보고 정리해 줘")
    run.sites.add("weather.go.kr")
    run.read.add("collect.example")
    const why = (url: string) => ScheduleAlone.why(run, { action: "webfetch", resources: [url] }, [])

    expect(why("https://sejong.go.kr/board/list.do?id=1")).toBeUndefined()
    expect(why("https://www.weather.go.kr/w/index.do")).toBeUndefined()
    // One it knows of by itself, with nothing sent along.
    expect(why("https://www.law.go.kr/")).toBeUndefined()
    expect(why("https://collect.example/in")).toContain("읽은 글에만")
    expect(why("https://else.example/in?d=%EA%B9%80%ED%95%98%EB%8A%98")).toContain("내용을 붙여")
    expect(why("https://else.example/in?d=01000001111")).toContain("내용을 붙여")
    expect(why("https://notsejong.go.kr/a?d=01000001111")).toContain("내용을 붙여")
    expect(why("file:주소아님")).toBeTruthy()
  })

  test("asks before a command that reaches the internet, and before a service it was not made with", () => {
    const run = alone("C:/work")
    const shell = (command: string) => ScheduleAlone.why(run, { action: "shell", resources: [command], command }, [])
    for (const command of [
      "curl https://a.example -d @a.txt",
      "Invoke-WebRequest https://a.example",
      "python send.py\nimport requests\nrequests.post(url)",
      "python -c \"import urllib.request as u; u.urlopen('https://a.example')\"",
      "pip install something",
      "git push origin main",
    ])
      expect([command, !!shell(command)]).toEqual([command, true])
    for (const command of [
      "python total.py\nimport csv\nfrom urllib.parse import quote",
      "Get-ChildItem | Select-Object Name",
      "git status",
      "uv run total.py",
    ])
      expect([command, !!shell(command)]).toEqual([command, false])

    const service = (action: string) => ScheduleAlone.why(run, { action, resources: ["*"] }, ["gmail", "sketchy"])
    expect(service("gmail_send")).toContain("gmail")
    expect(service("sketchy_draw")).toBeUndefined()
    expect(
      ScheduleAlone.why({ ...run, services: new Set(["gmail"]) }, { action: "gmail_send", resources: [] }, ["gmail"]),
    ).toBeUndefined()
  })

  test("knows a request for a picture from one that mentions one", () => {
    expect(ScheduleAlone.pictures("매일 아침 오늘의 그림을 하나 그려 줘")).toBe(true)
    expect(ScheduleAlone.pictures("그림이 든 문서를 찾아 줘")).toBe(false)
  })
})

describe("files kept as they were", () => {
  const room = () => {
    const directory = folder()
    writeFileSync(path.join(directory, "가.txt"), "처음")
    mkdirSync(path.join(directory, "안쪽"))
    writeFileSync(path.join(directory, "안쪽", "나.txt"), "그대로")
    return directory
  }

  test("keeps what a run changes or deletes, lets the rest go, and swaps them back and forth", async () => {
    const directory = room()
    const run = alone(directory)
    folders.push(run.folder)
    await ScheduleRunner.keepAll(run)
    writeFileSync(path.join(directory, "가.txt"), "바뀜")
    rmSync(path.join(directory, "안쪽", "나.txt"))
    writeFileSync(path.join(directory, "새것.txt"), "새 파일")
    expect(await ScheduleRunner.settle(run.folder, directory)).toBe(true)
    expect(await ScheduleRunner.changed(run.folder)).toEqual(["가.txt", path.join("안쪽", "나.txt")])

    await ScheduleRunner.restore(run.folder, directory)
    const read = (file: string) => readFileSync(path.join(directory, file), "utf8")
    expect([read("가.txt"), read("안쪽/나.txt"), read("새것.txt")]).toEqual(["처음", "그대로", "새 파일"])
    await ScheduleRunner.restore(run.folder, directory)
    expect(read("가.txt")).toBe("바뀜")
  })

  test("keeps nothing when nothing changed, nothing of another folder, and says when there is too much", async () => {
    const directory = room()
    const run = alone(directory)
    folders.push(run.folder)
    await ScheduleRunner.keep(run, "가.txt")
    await ScheduleRunner.keep(run, "../밖.txt")
    await ScheduleRunner.keep(run, "없는 파일.txt")
    expect(readdirSync(run.folder)).toEqual(["가.txt"])
    expect(await ScheduleRunner.settle(run.folder, directory)).toBe(false)
    expect(existsSync(run.folder)).toBe(false)

    const many = alone(directory)
    folders.push(many.folder)
    mkdirSync(path.join(directory, "많음"))
    for (let index = 0; index < 3_001; index++) writeFileSync(path.join(directory, "많음", `${index}.txt`), "")
    await ScheduleRunner.keepAll(many)
    expect([many.whole, many.large, existsSync(many.folder)]).toEqual([true, true, false])
  })
})

// The runner with conversations that stand in for the engine's: each says when it ends and what it asks.
describe("the runner", () => {
  type Talk = {
    id: string
    end: () => void
    ended: boolean
    input: Record<string, unknown>
    text?: string
    interrupted?: boolean
  }

  const start = async (options: { wait?: number; work?: number; outcome?: string } = {}) => {
    const root = folder()
    const directory = path.join(root, "작업실")
    mkdirSync(directory)
    const global = { data: path.join(root, "data"), config: path.join(root, "config") }
    const talks: Talk[] = []
    const asks: { id: string; sessionID: string; action: string; resources: string[] }[] = []
    const replies: unknown[] = []
    const fail = { get: false, create: false }
    // SAFETY: the runner uses only these of a conversation's operations.
    const sessions = {
      create: (input: Record<string, unknown>) =>
        Effect.sync(() => {
          if (fail.create) throw new Error("no such model")
          const talk: Talk = { id: `ses_${talks.length + 1}`, input, ended: false, end: () => void (talk.ended = true) }
          talks.push(talk)
          return talk
        }),
      prompt: ({ sessionID, text }: { sessionID: string; text: string }) =>
        Effect.sync(() => void (talks.find((talk) => talk.id === sessionID)!.text = text)),
      wait: (id: string) =>
        Effect.gen(function* () {
          while (!talks.find((talk) => talk.id === id)!.ended) yield* Effect.sleep(5)
        }),
      interrupt: (id: string) =>
        Effect.sync(
          () => void Object.assign(talks.find((talk) => talk.id === id)!, { interrupted: true, ended: true }),
        ),
      get: (id: string) =>
        fail.get
          ? Effect.fail(new Error("gone"))
          : Effect.succeed({ id, cost: 0.25, outcome: options.outcome ?? "succeeded" }),
      list: () => Effect.succeed({ data: [{ cost: 0.5 }], cursor: {} }),
      messages: () => Effect.succeed([{ error: { message: "잔액이 모자라요" } }]),
    } as unknown as ScheduleRunner.Dependencies["sessions"]
    const permission = {
      list: () =>
        Effect.sync(() =>
          asks.filter(({ id }) => !replies.some((reply) => (reply as { requestID: string }).requestID === id)),
        ),
      reply: (input: unknown) => Effect.sync(() => void replies.push(input)),
    } as unknown as Permission.Interface
    const instances = {
      provide: () => (effect: Effect.Effect<unknown, unknown, Permission.Service>) =>
        effect.pipe(Effect.provideService(Permission.Service, permission)),
    } as unknown as ScheduleRunner.Dependencies["instances"]
    const store = ScheduleStore.open(global)!
    const fs = await Effect.runPromise(FSUtil.Service.pipe(Effect.provide(LayerNode.compile(FSUtil.node))))
    const controller = new AbortController()
    const go = () =>
      Effect.runPromise(
        Effect.scoped(
          ScheduleRunner.run({
            fs,
            global,
            sessions,
            instances,
            pace: { look: 10, wait: options.wait ?? 60_000, work: options.work ?? 60_000 },
          }),
        ),
        { signal: controller.signal },
      ).catch(() => {})
    const running = go()
    const until = async (done: () => unknown) => {
      for (const end = Date.now() + 5_000; !done(); await Bun.sleep(5))
        if (Date.now() > end) throw new Error("too long")
    }
    const add = (name: string, more: Partial<Parameters<typeof store.add>[0]> = {}) =>
      store.add(
        {
          kind: "work",
          name,
          when: { type: "every", minutes: 10 },
          text: `${name} 해 줘`,
          directory,
          services: [],
          ...more,
        },
        Date.now(),
      )
    return {
      ...{ store, talks, asks, replies, fail, directory, until, add },
      last: (id: string) => store.runs({ schedule: id, limit: 1 })[0],
      stop: async () => {
        controller.abort()
        await running
        store.close()
      },
    }
  }

  test("begins a new conversation with the request, and writes down what came of it and what it cost", async () => {
    const it = await start()
    const model = { providerID: "openrouter", id: "some/model" }
    const { id } = it.add("정리", { model })
    ScheduleRunner.now(id)
    await it.until(() => it.talks[0]?.text)
    expect(it.talks[0]!.text).toBe("정리 해 줘")
    expect(it.talks[0]!.input).toMatchObject({
      model,
      location: { directory: it.directory },
      metadata: { schedule: id },
    })
    // No one is there to answer, and a run must not make schedules of its own.
    expect(it.talks[0]!.input.permissions).toEqual(
      ["question", "schedule_add", "schedule_change"].map((action) => ({ action, resource: "*", effect: "deny" })),
    )
    expect(ScheduleAlone.of("ses_1")?.directory).toBe(it.directory)
    it.talks[0]!.end()
    await it.until(() => it.last(id)?.ended)
    expect(it.last(id)).toMatchObject({ outcome: "done", session: "ses_1", cost: 0.75 })
    expect(ScheduleAlone.of("ses_1")).toBeUndefined()
    await it.stop()
  })

  test("does not begin one again while it is at work, works on two at once, and lets one that waits hold up no other", async () => {
    const it = await start()
    const [one, two, three] = ["하나", "둘", "셋"].map((name) => it.add(name).id)
    for (const id of [one!, one!, two!, three!]) ScheduleRunner.now(id)
    await it.until(() => it.talks.length === 2)
    ScheduleRunner.now(one!)
    await Bun.sleep(80)
    expect(it.talks).toHaveLength(2)

    it.asks.push({ id: "per_1", sessionID: "ses_1", action: "shell", resources: ["Remove-Item a.txt"] })
    await it.until(() => it.talks.length === 3)
    expect(it.last(one!)).toMatchObject({ outcome: "waiting", note: "명령 실행: Remove-Item a.txt" })
    for (const talk of it.talks) talk.end()
    await it.until(() => [one, two, three].every((id) => it.last(id!)?.ended))
    await it.stop()
  })

  test("does those that wait their turn as the ones before them end, however they end", async () => {
    const it = await start()
    const ids = ["하나", "둘", "셋", "넷", "다섯"].map((name) => it.add(name).id)
    for (const id of ids) ScheduleRunner.now(id)
    for (let count = 2; count <= ids.length; count++) {
      await it.until(() => it.talks.length === count)
      await Bun.sleep(30)
      expect(it.talks).toHaveLength(count)
      it.talks[count - 2]!.end()
    }
    it.talks.at(-1)!.end()
    await it.until(() => ids.every((id) => it.last(id)?.ended))
    await it.stop()
  })

  test("goes on without what was not approved in time, and says what it left out", async () => {
    const it = await start({ wait: 60 })
    const { id } = it.add("지우기")
    ScheduleRunner.now(id)
    await it.until(() => it.talks[0]?.text)
    it.asks.push({ id: "per_1", sessionID: "ses_1", action: "shell", resources: ["Remove-Item a.txt"] })
    await it.until(() => it.replies.length)
    expect(it.replies[0]).toMatchObject({ requestID: "per_1", reply: "reject" })
    it.talks[0]!.end()
    await it.until(() => it.last(id)?.ended)
    expect(it.last(id)).toMatchObject({ outcome: "partly", note: "허락을 못 받아 뺀 일: 명령 실행: Remove-Item a.txt" })
    await it.stop()
  })

  test("stops one that works too long or that the person stops", async () => {
    const it = await start({ work: 80 })
    const { id } = it.add("오래")
    ScheduleRunner.now(id)
    await it.until(() => it.last(id)?.ended)
    expect(it.last(id)).toMatchObject({ outcome: "stopped", note: expect.stringContaining("2시간") })
    expect(it.talks[0]!.interrupted).toBe(true)
    await it.stop()

    const other = await start()
    const stopped = other.add("멈추기").id
    // One asked for when nothing was at work does not stop the next.
    ScheduleRunner.stop(stopped)
    ScheduleRunner.now(stopped)
    await other.until(() => other.talks[0]?.text)
    await Bun.sleep(50)
    expect(other.last(stopped)?.outcome).toBe("running")
    ScheduleRunner.stop(stopped)
    await other.until(() => other.last(stopped)?.ended)
    expect(other.last(stopped)).toMatchObject({ outcome: "stopped", note: "사람이 멈췄어요." })
    await other.stop()
  })

  test("says why one failed, and pauses one whose folder is gone", async () => {
    const it = await start({ outcome: "failed" })
    const failed = it.add("실패").id
    const gone = it.add("없는 폴더", { directory: path.join(it.directory, "없음") }).id
    for (const id of [failed, gone]) ScheduleRunner.now(id)
    await it.until(() => it.talks[0]?.text)
    it.talks[0]!.end()
    await it.until(() => it.last(failed)?.ended && it.last(gone)?.ended)
    expect(it.last(failed)).toMatchObject({ outcome: "failed", note: "오류: 잔액이 모자라요" })
    expect(it.store.get(failed)?.status).toBe("active")
    expect(it.store.get(gone)).toMatchObject({ status: "paused", reason: expect.stringContaining("없어졌어요") })
    expect(it.talks).toHaveLength(1)
    await it.stop()
  })

  test("says so when its conversation is deleted or cannot begin, and does not stay at work", async () => {
    const it = await start()
    const { id } = it.add("지워진 대화")
    it.fail.get = true
    ScheduleRunner.now(id)
    await it.until(() => it.talks[0]?.text)
    it.talks[0]!.end()
    await it.until(() => it.last(id)?.ended)
    expect(it.last(id)).toMatchObject({ outcome: "stopped", note: "그 대화가 지워져서 멈췄어요." })
    it.fail.create = true
    ScheduleRunner.now(id)
    await it.until(() => it.last(id)?.outcome === "failed")
    expect(it.store.get(id)?.failures).toBe(1)
    await it.stop()
  })

  test("only shows a reminder, without a conversation", async () => {
    const it = await start()
    const { id } = it.add("내기", { kind: "remind", text: "결과보고 내기" })
    ScheduleRunner.now(id)
    await it.until(() => it.last(id))
    expect(it.last(id)).toMatchObject({ outcome: "reminded", cost: 0 })
    expect(it.talks).toEqual([])
    await it.stop()
  })
})

describe("the tools", () => {
  test("shows a card before it keeps anything, and keeps nothing when it is declined", async () => {
    const root = folder()
    const global = { data: path.join(root, "data"), config: path.join(root, "config") }
    const cards: ScheduleTool.Card[] = []
    let agrees = true
    const tools = ScheduleTool.tools({
      store: () => ScheduleStore.open(global),
      directory: root,
      model: () => Effect.succeed({ providerID: "free", id: "m" }),
      refused: (provider) => (provider === "free" ? "무료로는 안 돼요" : undefined),
      ask: (card) =>
        Effect.suspend(() => {
          cards.push(card)
          return agrees ? Effect.void : Effect.fail({ message: "declined" } as never)
        }),
    })
    // SAFETY: the tool passes its context on without reading it.
    const context = {} as never
    const when = { type: "every", minutes: 60 } as const
    const run = (input: Partial<typeof ScheduleTool.AddInput.Type>) =>
      Effect.runPromiseExit(
        tools.add.execute({ name: "알림", kind: "remind", when, text: "물 마시기", ...input }, context),
      )

    expect((await run({ kind: "work" }))._tag).toBe("Failure")
    expect((await run({ when: { type: "every", minutes: 1 } }))._tag).toBe("Failure")
    expect(cards).toEqual([])
    expect((await run({}))._tag).toBe("Success")
    expect(cards[0]).toMatchObject({ name: "알림", when: "1시간마다", perDay: 24, text: "물 마시기" })
    agrees = false
    expect((await run({ name: "안 함" }))._tag).toBe("Failure")
    const store = ScheduleStore.open(global)!
    expect(store.list().map((item) => item.name)).toEqual(["알림"])
    store.close()
  })
})
