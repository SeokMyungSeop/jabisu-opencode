import { describe, expect, test } from "bun:test"
import { Cause, DateTime, Effect, Exit, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { JabisuSync } from "@opencode/core/plugin/jabisu/sync"
import { JabisuSyncSettings } from "@opencode/core/plugin/jabisu/sync-settings"
import type { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"

const decode = Schema.decodeUnknownSync(SessionMessage.Info)
const model = { providerID: "jabisu-account", id: "jabisu-free" }
const DIRECTORY = "C:\\Users\\test\\Documents\\자비수 작업실\\보고서"
const SERVER = "http://gateway.test"
const ACCOUNT = { server: SERVER, accountID: "acct_1", access: "jba_1", email: "me@example.test" }
const AGREED = 1_000

let next = 0
const id = () => `msg_${String(++next).padStart(6, "0")}`

const user = (text: string, extra: Record<string, unknown> = {}) =>
  decode({ id: id(), type: "user", text, time: { created: 2_000 + next }, ...extra })
const answer = (content: unknown[], extra: Record<string, unknown> = {}) =>
  decode({
    id: id(),
    type: "assistant",
    agent: "build",
    model,
    content,
    finish: "stop",
    time: { created: 2_000 + next, completed: 2_001 + next },
    ...extra,
  })
const said = (text: string) => ({ type: "text", text })
const idle = () => decode({ id: id(), type: "idle", outcome: "succeeded", time: { created: 2_000 + next } })

/** A conversation the way the engine hands it to the plugin. */
function conversation(input: {
  readonly id?: string
  readonly title?: string
  readonly created?: number
  readonly updated?: number
  readonly archived?: number
  readonly parentID?: string
  readonly directory?: string
  readonly messages: SessionMessage.Info[]
}) {
  let updated = input.updated ?? 5_000
  const value = {
    id: input.id ?? "ses_one",
    title: input.title,
    parentID: input.parentID,
    agent: "build",
    model,
    location: { directory: input.directory ?? DIRECTORY },
    time: {
      created: DateTime.makeUnsafe(input.created ?? 2_000),
      updated: DateTime.makeUnsafe(updated),
      ...(input.archived === undefined ? {} : { archived: DateTime.makeUnsafe(input.archived) }),
    },
    messages: input.messages,
  }
  return {
    value,
    add(...messages: SessionMessage.Info[]) {
      value.messages.push(...messages)
      value.time = { ...value.time, updated: DateTime.makeUnsafe(++updated) }
    },
    rename(title: string) {
      value.title = title
      value.time = { ...value.time, updated: DateTime.makeUnsafe(++updated) }
    },
  }
}

type Conversation = ReturnType<typeof conversation>

/** A stand-in for the gateway's 대화 연동 promises (gateway README, 「대화 연동」). */
function vault() {
  const state = {
    enabled: true,
    requests: [] as { method: string; path: string; body?: Record<string, any> }[],
    conversations: new Map<
      string,
      {
        rev: number
        seq: number
        deleted: boolean
        title: string
        messages: { id: string; seq: number; data: unknown }[]
      }
    >(),
    // The next upload is saved but its answer never arrives.
    lose: false,
    // The notice the server shows now.
    notice: JabisuSync.NOTICE,
    // Uploads are refused for now, as by a server that is away.
    down: false,
  }
  const fetch = async (request: Request) => {
    const url = new URL(request.url)
    const body: any = request.method === "PUT" || request.method === "POST" ? await request.json() : undefined
    state.requests.push({ method: request.method, path: url.pathname, ...(body ? { body } : {}) })
    const refuse = (status: number, type: string, jabisu?: unknown) =>
      Response.json({ error: { type, message: type, ...(jabisu ? { jabisu } : {}) } }, { status })
    if (url.pathname === "/v1/sync/on") {
      if (body.notice !== state.notice) return refuse(409, "jabisu_sync_notice")
      state.enabled = true
      return Response.json({ enabled: true })
    }
    if (url.pathname === "/v1/sync")
      return Response.json({
        enabled: state.enabled,
        conversations: [...state.conversations.values()].filter((each) => !each.deleted).length,
        used_bytes: 10,
        limit_bytes: 100,
      })
    if (!state.enabled) return refuse(409, "jabisu_sync_off")
    const conversationID = decodeURIComponent(url.pathname.replace("/v1/sync/conversations/", ""))
    const found = state.conversations.get(conversationID)
    if (request.method === "DELETE") {
      if (!found || found.deleted) return refuse(404, "jabisu_sync_missing")
      found.deleted = true
      found.messages = []
      return Response.json({ deleted: true })
    }
    if (request.method !== "PUT") return new Response("Not found", { status: 404 })
    if (state.down) return new Response("away", { status: 503 })
    const removed = found?.deleted === true
    if (removed && !body.revive) return refuse(410, "jabisu_sync_gone")
    // A conversation brought back starts again from nothing, whatever revision the PC last knew.
    const current = removed
      ? { ...found, deleted: false, messages: [] }
      : (found ?? { rev: 0, seq: 0, deleted: false, title: "", messages: [] })
    if (!removed && body.base_rev !== current.rev)
      return refuse(409, "jabisu_sync_conflict", {
        rev: current.rev,
        seq: current.seq,
        news: { messages: current.messages.filter((each) => each.seq > body.after_seq), more: false },
      })
    for (const removed of body.removed) current.messages = current.messages.filter((each) => each.id !== removed)
    for (const piece of body.messages) {
      current.seq++
      const at = current.messages.findIndex((each) => each.id === piece.id)
      if (at >= 0) current.messages[at] = { ...piece, seq: current.seq }
      else current.messages.push({ ...piece, seq: current.seq })
    }
    current.rev++
    current.title = body.title
    state.conversations.set(conversationID, current)
    if (state.lose) {
      state.lose = false
      throw new Error("the answer was lost")
    }
    return Response.json({ rev: current.rev, seq: current.seq, used_bytes: 1, limit_bytes: 2 })
  }
  const http = HttpClient.make((request) =>
    HttpClientRequest.toWeb(request).pipe(
      Effect.orDie,
      // A lost answer surfaces as a failed request, the way a dropped connection does.
      Effect.flatMap((web) => Effect.promise(async () => fetch(web))),
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
    ),
  )
  return { state, http }
}

function memory(initial: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(Object.entries(initial))
  return {
    values,
    get: (key: string) => Effect.succeed(values.get(key) as never),
    set: (key: string, value: unknown) => Effect.sync(() => void values.set(key, value)),
    remove: (key: string) => Effect.sync(() => void values.delete(key)),
    scan: (options: { readonly prefix: string; readonly after?: string }) =>
      Effect.sync(() => ({
        entries: [...values.keys()]
          .filter((key) => key.startsWith(options.prefix) && (options.after === undefined || key > options.after))
          .sort()
          .map((key) => ({ key, value: values.get(key) as never })),
      })),
  }
}

const HOME = { [JabisuSync.keys.pc]: { kind: "home", origin: "pc_home", at: 0 } }
const AGREEMENT = { [JabisuSync.keys.consent("acct_1")]: { notice: JabisuSync.NOTICE, at: AGREED } }

function setup(options: { readonly storage?: Record<string, unknown>; readonly conversations: Conversation[] }) {
  const server = vault()
  const storage = memory(options.storage ?? { ...HOME, ...AGREEMENT })
  const byID = new Map(options.conversations.map((each) => [each.value.id, each]))
  type Filter = { readonly parentID?: null; readonly archived?: boolean; readonly directory?: string }
  const sessions = {
    get: (sessionID: string) => {
      const found = byID.get(sessionID)
      return found ? Effect.succeed(found.value as unknown as Session.Info) : Effect.fail(new Error("missing"))
    },
    messages: (input: { sessionID: string }) => Effect.succeed(byID.get(input.sessionID)?.value.messages ?? []),
    // Newest change first, a page at a time; a cursor carries the filters of the listing that gave it, as the engine's.
    list: (input: Filter & { readonly limit?: number; readonly cursor?: string }) => {
      const from = input.cursor === undefined ? { at: 0, filter: input } : JSON.parse(input.cursor)
      const filter: Filter = from.filter
      const limit = input.limit ?? 50
      const matching = [...byID.values()]
        .map((each) => each.value)
        .filter((each) => filter.parentID !== null || each.parentID === undefined)
        .filter((each) => filter.archived !== false || each.time.archived === undefined)
        .filter((each) => filter.directory === undefined || each.location.directory === filter.directory)
        .sort((a, b) => DateTime.toEpochMillis(b.time.updated) - DateTime.toEpochMillis(a.time.updated))
      const data = matching.slice(from.at, from.at + limit)
      const next = data.length > 0 ? JSON.stringify({ at: from.at + data.length, filter }) : undefined
      return Effect.succeed({ data, cursor: { next } })
    },
  } as unknown as Session.Interface
  const deps = {
    http: server.http,
    storage,
    sessions,
    location: { directory: DIRECTORY } as Session.Info["location"],
    home: "C:\\Users\\test",
    account: Effect.succeed(ACCOUNT),
  }
  const keep = (sessionID = "ses_one") => Effect.runPromise(JabisuSync.keep(deps, sessionID).pipe(Effect.exit))
  /** The look at every conversation already on this PC, as the first start after agreeing runs it. */
  const scan = () => Effect.runPromise(JabisuSync.scan(deps))
  const forget = (sessionID = "ses_one") => Effect.runPromise(JabisuSync.forget(deps, sessionID))
  /** The conversation deleted on this PC. */
  const drop = (sessionID = "ses_one") => byID.delete(sessionID)
  const record = (sessionID = "ses_one") => storage.values.get(JabisuSync.keys.kept("acct_1", sessionID)) as any
  const puts = () => server.state.requests.filter((each) => each.method === "PUT")
  /** 「설정 › 계정」, as the page calls it. */
  let caught = 0
  const settings = { ...deps, catchUp: Effect.sync(() => void caught++) }
  const page = {
    status: () => Effect.runPromise(JabisuSyncSettings.status(settings)),
    /** The 작업실 list's account row. */
    who: () => Effect.runPromise(JabisuSyncSettings.who(settings)),
    /** The 작업실 list's marks. */
    marks: () => Effect.runPromise(JabisuSyncSettings.marks(settings)),
    /** One conversation's 「그래도 올리기」 after the page asked, or 「이 PC에만」. */
    choose: (sessionID: string, choice: "upload" | "here") =>
      Effect.runPromise(
        JabisuSyncSettings.choose(settings, {
          upload: choice === "upload" ? [sessionID] : [],
          here: choice === "here" ? [sessionID] : [],
          confirmed: true,
        }).pipe(Effect.exit),
      ),
    /** 「이대로 정하기」 for the waiting conversations. */
    decide: (upload: string[], here: string[]) =>
      Effect.runPromise(JabisuSyncSettings.choose(settings, { upload, here, confirmed: false }).pipe(Effect.exit)),
    turn: (on: boolean) => Effect.runPromise(JabisuSyncSettings.turn(settings, on).pipe(Effect.exit)),
    kind: (kind: "home" | "office") => Effect.runPromise(JabisuSyncSettings.kind(settings, kind)),
    /** The 「내 클라우드로 이동」 dialog's look at a 작업실's conversations. */
    look: (sessions: string[]) => Effect.runPromise(JabisuSyncSettings.look(settings, sessions)),
    /** 「승인」 in the 「내 클라우드로 이동」 dialog. */
    move: (input: {
      /** A conversation alone was shown with nothing to check; one with reasons was shown with those. */
      upload: (string | { id: string; reasons: string[] })[]
      here: string[]
      confirmed?: boolean
      directory?: string
    }) =>
      Effect.runPromise(
        JabisuSyncSettings.move(settings, {
          directory: input.directory ?? DIRECTORY,
          upload: input.upload.map((each) => (typeof each === "string" ? { id: each, reasons: [] } : each)),
          here: input.here,
          confirmed: input.confirmed ?? true,
        }).pipe(Effect.exit),
      ),
    caught: () => caught,
  }
  return { server, storage, keep, scan, forget, drop, record, puts, page }
}

/** What a refused choice tells the person. */
function refusal(exit: Exit.Exit<unknown, unknown>) {
  if (Exit.isSuccess(exit)) return undefined
  const error = Cause.squash(exit.cause)
  return error instanceof JabisuSyncSettings.SettingsError ? error.reason : String(error)
}

describe("JabisuSync.textOnly", () => {
  test("keeps the questions and the answer text, and leaves tools, reasoning and the engine's own notes here", () => {
    const mention = "@C:\\Users\\홍길동\\Documents\\비밀\\보고서.hwpx"
    const asked = `보고서를 요약해 줘 ${mention}`
    const question = user(asked, {
      files: [
        {
          data: "aGVsbG8=",
          mime: "application/octet-stream",
          source: { type: "uri", uri: "file:///C:/Users/홍길동/Documents/비밀/보고서.hwpx" },
          name: "보고서.hwpx",
          mention: { start: asked.indexOf("@"), end: asked.length, text: mention },
        },
      ],
    })
    const reply = answer(
      [
        { type: "reasoning", text: "파일 내용을 보니 내부 사정이..." },
        {
          type: "tool",
          id: "call_1",
          name: "read",
          state: {
            status: "completed",
            input: { path: "C:\\Users\\홍길동\\Documents\\비밀\\보고서.hwpx" },
            content: [{ type: "text", text: "파일 원문 전체" }],
          },
          time: { created: 2_000 },
        },
        said("요약했어요. 결과는 C:\\Users\\홍길동\\Documents\\자비수 작업실\\요약.md에 저장했어요."),
      ],
      { native: { encrypted: "provider data" }, snapshot: { files: ["보고서.hwpx"] } },
    )
    const toolsOnly = answer([
      {
        type: "tool",
        id: "call_2",
        name: "grep",
        state: { status: "completed", input: { pattern: "x" }, content: [{ type: "text", text: "결과" }] },
        time: { created: 2_000 },
      },
    ])
    const notes = [
      decode({ id: id(), type: "system", text: "시스템 안내", time: { created: 2_000 } }),
      decode({ id: id(), type: "synthetic", text: "합성 메시지", time: { created: 2_000 } }),
      decode({
        id: id(),
        type: "compaction",
        status: "completed",
        reason: "auto",
        summary: "지금까지의 요약",
        time: { created: 2_000 },
      }),
      decode({
        id: id(),
        type: "shell",
        shellID: "sh_1",
        command: "dir",
        status: "exited",
        time: { created: 2_000 },
      }),
    ]
    const unfinished = answer([said("아직 쓰는 중")], { time: { created: 2_000 } })
    const end = idle()

    // The step that only searched comes first; its tool is named on the answer that follows.
    const text = JabisuSync.textOnly([question, toolsOnly, reply, ...notes, unfinished, end])
    expect(text.pieces.map((piece) => piece.id)).toEqual([question.id, reply.id, end.id])
    expect(text.pieces[0]?.data).toEqual({
      id: question.id,
      type: "user",
      text: "보고서를 요약해 줘 @보고서.hwpx",
      time: { created: DateTime.toEpochMillis(question.time.created) },
    })
    expect(text.pieces[1]?.data).toMatchObject({
      type: "assistant",
      content: [{ type: "text", text: "요약했어요. 결과는 요약.md에 저장했어요." }],
      metadata: { jabisu: { tools: ["grep", "read"] } },
    })
    const serialized = JSON.stringify(text.pieces)
    for (const left of [
      "홍길동",
      "비밀",
      "자비수 작업실",
      "파일 원문",
      "내부 사정",
      "provider data",
      "snapshot",
      "call_1",
      "시스템 안내",
      "합성 메시지",
      "지금까지의 요약",
      "아직 쓰는 중",
    ])
      expect(serialized).not.toContain(left)
    expect(text.attachments).toEqual([{ mime: "application/octet-stream", bytes: 5 }])
    // What goes up decodes as the engine's own messages, so another PC can rebuild the conversation from it.
    for (const piece of text.pieces) expect(() => decode(piece.data)).not.toThrow()
  })

  test("takes the folders out of local paths and leaves the file names and the words around them", () => {
    expect(JabisuSync.withoutPaths("C:\\Users\\홍길동\\Desktop\\a.txt 와 D:\\자료\\b.txt")).toBe("a.txt 와 b.txt")
    expect(JabisuSync.withoutPaths("경로: `C:/Users/me/My Documents/c.hwpx` 열기")).toBe("경로: `c.hwpx` 열기")
    expect(JabisuSync.withoutPaths("\\\\fileserver\\공유\\팀\\d.xlsx 확인")).toBe("d.xlsx 확인")
    expect(JabisuSync.withoutPaths("file:///C:/Users/me/e.pdf")).toBe("e.pdf")
    expect(JabisuSync.withoutPaths("/Users/me/Downloads/f.png 와 /home/me/g.png")).toBe("f.png 와 g.png")
    expect(JabisuSync.withoutPaths("https://example.com/a/b/c 와 src/app/main.ts")).toBe(
      "https://example.com/a/b/c 와 src/app/main.ts",
    )
  })
})

describe("JabisuSync.classify", () => {
  const judge = (questions: string[], extra: Partial<JabisuSync.Text> = {}, title?: string) =>
    JabisuSync.classify({ title, text: { pieces: [], questions, answers: [], attachments: [], ...extra } })

  test("keeps clearly sensitive conversations on this PC", () => {
    const cases: [string, string][] = [
      ["resident-number", "주민번호는 900101-1234567이에요"],
      ["resident-number", "9001011234567"],
      ["phone", "연락처 010-1234-5678"],
      ["phone", "사무실 044-300-1234로 전화"],
      ["card", "카드 4111 1111 1111 1111"],
      ["account", "이 계좌로 이체해 주세요: 110-123-456789"],
      ["license", "면허번호 11-12-345678-90"],
      ["passport", "여권 번호 M12345678"],
      ["address", "한누리대로 2130, 101동 1203호"],
      ["secret", "OPENROUTER_API_KEY=sk-or-v1-0123456789abcdef0123456789abcdef"],
      ["secret", "비밀번호: hunter2!!"],
      ["secret", "토큰 jba_abcdefghijklmnopqrstu"],
      ["marker", "이 문서는 대외비예요"],
      ["document-number", "교육정책과-1234(2026. 2. 1.) 관련"],
    ]
    for (const [reason, words] of cases) expect(judge([words])).toEqual({ verdict: "local", reasons: [reason] })
    expect(judge([], {}, "010-9876-5432 연락")).toEqual({ verdict: "local", reasons: ["phone"] })
    expect(judge(["사진"], { attachments: [{ mime: "image/png", bytes: 11 * 1024 * 1024 }] })).toEqual({
      verdict: "local",
      reasons: ["large-attachment"],
    })
  })

  test("reads a very long line without holding the engine up", () => {
    const started = performance.now()

    for (const piece of ["1234567890", "abcdefghij0123456789", "가나다라마바사", "a.b-c_"])
      judge([piece.repeat(Math.ceil(300_000 / piece.length))])

    expect(performance.now() - started).toBeLessThan(4_000)
  })

  test("asks about conversations that might be sensitive", () => {
    expect(judge(["메일은 someone@example.com"]).reasons).toEqual(["email"])
    expect(judge(["김민수 주무관, 이영희 사무관, 박철수 과장이 참석"]).reasons).toEqual(["people"])
    expect(judge(["1,000원 2,000원 3,000원 4만 원 5억 원"]).reasons).toEqual(["amounts"])
    expect(judge(["수신: 각 부서장\n붙임 1. 계획서 1부.  끝."]).reasons).toEqual(["draft"])
    expect(judge(["이 그림 봐 줘"], { attachments: [{ mime: "image/png", bytes: 100 }] }).reasons).toEqual([
      "attachment",
    ])
    expect(judge(["가".repeat(3001)]).reasons).toEqual(["pasted-document"])
    expect(judge([], { answers: ["가".repeat(5000)] }).verdict).toBe("ok")
    // A marking in an answer may be advice rather than a label: the person is asked, and nothing goes up meanwhile.
    expect(judge(["무료 모델에 넣어도 돼?"], { answers: ["비공개 자료는 넣지 마세요."] })).toEqual({
      verdict: "ask",
      reasons: ["marker-in-answer"],
    })
    expect(judge(["무료 모델에 넣어도 돼?"], { answers: ["연락처는 010-1234-5678이에요."] }).verdict).toBe("local")
    for (const words of [["메일은 a@b.co"], ["김민수 주무관, 이영희 사무관, 박철수 과장"]])
      expect(judge(words).verdict).toBe("ask")
  })

  test("lets ordinary conversations through, including dates, prices and numbers that only look alike", () => {
    for (const words of [
      "2026-12-08에 이체 예정이에요",
      "주문 번호 1234-5678-9012-3456은 카드 번호가 아니에요",
      "세종시청 대표 번호는 044-120이에요",
      "sk-or-v1-로 시작하는 키를 넣으세요",
      "비밀번호를 바꾸는 방법을 알려 줘",
      "가격은 15,000원이에요",
      "김민수 주무관에게 물어봐",
      "ISBN 9788912345678",
    ])
      expect(judge([words])).toEqual({ verdict: "ok", reasons: [] })
  })
})

describe("JabisuSync.form", () => {
  test("asks the kind of PC once, and on 내 PC whether to keep conversations, with the notice", () => {
    const first = JabisuSync.form(undefined)
    expect(first?.map((field) => field.key)).toEqual([JabisuSync.PC_FIELD, JabisuSync.SYNC_FIELD])
    const sync = first?.[1]
    expect(sync?.type === "string" ? sync.when : undefined).toEqual([{ key: "pc", op: "eq", value: "home" }])
    expect(sync?.description).toContain(JabisuSync.NOTICE_TEXT)
    // Each question first says why it is asked.
    for (const field of first ?? []) expect(field.description?.startsWith("왜 묻나요?")).toBe(true)
    expect(JabisuSync.form("home")?.map((field) => field.key)).toEqual([JabisuSync.SYNC_FIELD])
    expect(JabisuSync.form("office")).toBeUndefined()
  })
})

describe("JabisuSync.keep", () => {
  test("keeps a new conversation's words, then only what each turn adds", async () => {
    const one = conversation({
      title: "회의 준비",
      messages: [user("회의 안건을 정리해 줘"), answer([said("세 가지예요.")]), idle()],
    })
    const { keep, record, puts, server } = setup({ conversations: [one] })
    await keep()
    expect(puts()).toHaveLength(1)
    const first = puts()[0]!
    expect(first.path).toBe("/v1/sync/conversations/ses_one")
    expect(first.body).toMatchObject({ base_rev: 0, after_seq: 0, title: "회의 준비", origin: "pc_home", removed: [] })
    // The 작업실's name goes with it, so another PC can put the conversation in its 작업실 of the same name.
    expect(first.body?.info).toEqual({ format: "jabisu-text-1", created: 2_000, agent: "build", model, room: "보고서" })
    expect(first.body?.messages.map((piece: { id: string }) => piece.id)).toEqual(one.value.messages.map((m) => m.id))
    expect(JSON.stringify(first.body)).not.toContain("자비수 작업실")
    expect(record()).toMatchObject({ status: "kept", rev: 1, seq: 3 })

    // Nothing new: nothing is sent.
    await keep()
    expect(puts()).toHaveLength(1)

    one.add(user("두 번째 안건은?"), answer([said("예산이에요.")]), idle())
    await keep()
    expect(puts()[1]?.body).toMatchObject({ base_rev: 1, after_seq: 3 })
    expect(puts()[1]?.body?.messages).toHaveLength(3)
    expect(server.state.conversations.get("ses_one")?.messages).toHaveLength(6)

    one.rename("회의 안건 정리")
    await keep()
    expect(puts()[2]?.body).toMatchObject({ base_rev: 2, title: "회의 안건 정리", messages: [] })
  })

  test("takes a kept conversation back to this PC once something clearly sensitive shows, for good", async () => {
    const one = conversation({ messages: [user("일정 정리해 줘"), answer([said("정리했어요.")])] })
    const { keep, record, server, puts } = setup({ conversations: [one] })
    await keep()
    expect(record()?.status).toBe("kept")

    one.add(user("제 번호는 010-1234-5678이에요"), answer([said("알겠어요.")]))
    await keep()
    expect(server.state.requests.at(-1)).toEqual({ method: "DELETE", path: "/v1/sync/conversations/ses_one" })
    expect(record()).toMatchObject({ status: "local", reasons: ["phone"], ids: [] })

    one.add(user("다른 얘기"), answer([said("네.")]))
    await keep()
    expect(puts()).toHaveLength(1)
  })

  test("holds an uncertain conversation until the person answers, sending nothing", async () => {
    const one = conversation({
      messages: [user("메일 someone@example.com 로 보낼 글 다듬어 줘"), answer([said("다듬었어요.")])],
    })
    const { keep, record, server } = setup({ conversations: [one] })
    await keep()
    expect(server.state.requests).toEqual([])
    expect(record()).toMatchObject({ status: "held", reasons: ["email"] })
  })

  test("sends nothing from an office PC, without agreement, for archived, sub-agent or wiped-era conversations, or before an answer", async () => {
    const plain = () => [user("안녕"), answer([said("안녕하세요.")])]
    const cases = [
      setup({
        storage: { [JabisuSync.keys.pc]: { kind: "office", origin: "pc", at: 0 }, ...AGREEMENT },
        conversations: [conversation({ messages: plain() })],
      }),
      setup({ storage: HOME, conversations: [conversation({ messages: plain() })] }),
      setup({ conversations: [conversation({ archived: 4_000, messages: plain() })] }),
      // Started before keeping started again after everything kept was removed on the web.
      setup({
        storage: { ...HOME, ...AGREEMENT, [JabisuSync.keys.since("acct_1")]: { at: 2_001 } },
        conversations: [conversation({ created: 2_000, messages: plain() })],
      }),
      setup({ conversations: [conversation({ parentID: "ses_parent", messages: plain() })] }),
      // A title given before the first question, then a question still waiting for its answer: nothing to keep yet.
      setup({ conversations: [conversation({ title: "회의 준비", messages: [] })] }),
      setup({ conversations: [conversation({ title: "회의 준비", messages: [user("안녕")] })] }),
      setup({
        storage: { ...HOME, ...AGREEMENT, [JabisuSync.keys.off("acct_1")]: { at: 1 } },
        conversations: [conversation({ messages: plain() })],
      }),
    ]
    for (const each of cases) {
      await each.keep()
      expect(each.server.state.requests).toEqual([])
    }
  })

  test("resumes after an upload whose answer was lost, without sending the same messages twice", async () => {
    const one = conversation({ messages: [user("첫 질문"), answer([said("첫 답")])] })
    const { keep, record, server, puts } = setup({ conversations: [one] })
    server.state.lose = true
    const lost = await keep()
    expect(Exit.isFailure(lost)).toBe(true)
    expect(record()).toBeUndefined()

    one.add(user("두 번째 질문"), answer([said("두 번째 답")]))
    await keep()
    expect(puts().map((each) => each.body?.base_rev)).toEqual([0, 0, 1])
    expect(puts()[2]?.body?.messages).toHaveLength(2)
    expect(server.state.conversations.get("ses_one")?.messages.map((each) => each.id)).toEqual(
      one.value.messages.map((m) => m.id),
    )
    expect(record()).toMatchObject({ status: "kept", rev: 2, seq: 4 })
  })

  test("stops when keeping was turned off on the web, and leaves a conversation the person removed there", async () => {
    const one = conversation({ messages: [user("질문"), answer([said("답")])] })
    const off = setup({ conversations: [one] })
    off.server.state.enabled = false
    await off.keep()
    expect(off.storage.values.has(JabisuSync.keys.off("acct_1"))).toBe(true)
    one.add(user("더"), answer([said("네")]))
    await off.keep()
    expect(off.puts()).toHaveLength(1)

    const two = conversation({ messages: [user("질문"), answer([said("답")])] })
    const gone = setup({ conversations: [two] })
    await gone.keep()
    gone.server.state.conversations.get("ses_one")!.deleted = true
    two.add(user("더"), answer([said("네")]))
    await gone.keep()
    expect(gone.record()?.status).toBe("gone")
    two.add(user("또"), answer([said("네")]))
    await gone.keep()
    expect(gone.puts()).toHaveLength(2)
  })

  test("keeps a conversation on this PC when the server lost it to a removal on the web it has not heard of", async () => {
    const one = conversation({ messages: [user("질문"), answer([said("답")])] })
    const { keep, record, server, puts, storage } = setup({ conversations: [one] })
    await keep()
    // Everything kept was removed on the web and keeping turned on again elsewhere: the server has no trace of it.
    server.state.conversations.clear()
    one.add(user("이어서"), answer([said("네")]))
    await keep()
    expect(puts().map((each) => each.body?.base_rev)).toEqual([0, 1])
    expect(server.state.conversations.has("ses_one")).toBe(false)
    expect(record()).toMatchObject({ status: "local", reasons: [JabisuSync.WIPED], rev: 0, ids: [] })
    expect(storage.values.has(JabisuSync.keys.off("acct_1"))).toBe(true)
  })

  test("deletes a kept conversation from the account when it is deleted on this PC", async () => {
    const one = conversation({ messages: [user("질문"), answer([said("답")])] })
    const { keep, forget, drop, record, server } = setup({ conversations: [one] })
    await keep()
    // A receive that rebuilds it deletes and brings it back at once: while it is here, nothing is deleted.
    await forget()
    expect(server.state.requests.map((each) => each.method)).toEqual(["PUT"])
    drop()
    await forget()
    expect(server.state.requests.at(-1)).toEqual({ method: "DELETE", path: "/v1/sync/conversations/ses_one" })
    expect(record()).toBeUndefined()
  })
})

describe("JabisuSync.scan", () => {
  const plain = (id: string, extra: Partial<Parameters<typeof conversation>[0]> = {}) =>
    conversation({ id, messages: [user("안녕"), answer([said("안녕하세요.")])], ...extra })
  const SCANNED = JabisuSync.keys.scanned("acct_1")

  test("looks once at every conversation already on this PC, in every folder, page by page", async () => {
    // More than one listing's worth, started long before the person agreed.
    const many = Array.from({ length: 120 }, (_, at) => plain(`ses_${at}`, { created: 500, updated: 3_000 + at }))
    const { scan, record, puts, storage, page } = setup({
      conversations: [
        ...many,
        plain("ses_other", { directory: "C:\\Users\\test\\Documents\\자비수 작업실\\회계" }),
        conversation({ id: "ses_mail", messages: [user("메일 a@b.kr 로 보낼 글"), answer([said("네.")])] }),
        plain("ses_archived", { archived: 4_000 }),
        plain("ses_child", { parentID: "ses_0" }),
        conversation({ id: "ses_empty", messages: [user("안녕")] }),
      ],
    })
    expect((await page.status()).scanned).toBe(false)

    await scan()
    expect(puts()).toHaveLength(121)
    expect(record("ses_119")).toMatchObject({ status: "kept" })
    expect(record("ses_other")).toMatchObject({ status: "kept" })
    expect(record("ses_mail")).toMatchObject({ status: "held", reasons: ["email"] })
    for (const left of ["ses_archived", "ses_child", "ses_empty"]) expect(record(left)).toBeUndefined()
    expect(storage.values.get(SCANNED)).toEqual({ at: AGREED })
    expect(await page.status()).toMatchObject({ scanned: true, held: [{ id: "ses_mail" }] })

    // Once done for this agreement, it is not done again.
    await scan()
    expect(puts()).toHaveLength(121)
  })

  test("leaves the look unfinished when uploads keep failing, and finishes it on a later start", async () => {
    const { scan, puts, server, storage } = setup({
      conversations: [plain("ses_a", { updated: 5_003 }), plain("ses_b", { updated: 5_002 }), plain("ses_c")],
    })
    server.state.down = true
    await scan()
    expect(server.state.requests.filter((each) => each.method === "PUT")).toHaveLength(3)
    expect(storage.values.has(SCANNED)).toBe(false)

    server.state.down = false
    await scan()
    expect(puts().filter((each) => each.body?.messages.length > 0)).toHaveLength(6)
    expect(server.state.conversations.size).toBe(3)
    expect(storage.values.get(SCANNED)).toEqual({ at: AGREED })
  })

  test("looks again after keeping was turned off and on, but not at what was here before a removal on the web", async () => {
    const before = plain("ses_before")
    const { scan, puts, server, storage, record } = setup({ conversations: [plain("ses_kept"), before] })
    await scan()
    expect(puts()).toHaveLength(2)

    // Everything kept was removed on the web while one conversation here had never been looked at, and the person
    // agreed again on this PC.
    await Effect.runPromise(JabisuSync.stopped(storage, "acct_1"))
    storage.values.delete(JabisuSync.keys.kept("acct_1", "ses_before"))
    server.state.conversations.clear()
    expect(await Effect.runPromise(JabisuSync.agree({ http: server.http, storage }, ACCOUNT))).toBeUndefined()
    await scan()
    expect(puts()).toHaveLength(2)
    expect(record("ses_kept")).toMatchObject({ status: "local", reasons: [JabisuSync.WIPED] })
    expect(record("ses_before")).toBeUndefined()

    // Turned off and on again: what is here now is looked at, still not what was here before the removal.
    storage.values.delete(JabisuSync.keys.consent("acct_1"))
    expect(await Effect.runPromise(JabisuSync.agree({ http: server.http, storage }, ACCOUNT))).toBeUndefined()
    before.add(user("이어서"), answer([said("네.")]))
    await scan()
    expect(puts()).toHaveLength(2)
    const agreed = storage.values.get(JabisuSync.keys.consent("acct_1")) as { at: number }
    expect(storage.values.get(SCANNED)).toEqual({ at: agreed.at })
  })
})

describe("JabisuSync.remember", () => {
  const signIn = (
    answer: Record<string, string>,
    options: { readonly refuse?: boolean; readonly storage?: Record<string, unknown> } = {},
  ) => {
    const requests: { path: string; body: unknown }[] = []
    const http = HttpClient.make((request) =>
      HttpClientRequest.toWeb(request).pipe(
        Effect.orDie,
        Effect.flatMap((web) =>
          Effect.promise(async () => {
            requests.push({ path: new URL(web.url).pathname, body: await web.json() })
            return options.refuse
              ? Response.json({ error: { type: "jabisu_sync_notice", message: "안내가 바뀌었어요" } }, { status: 409 })
              : Response.json({ enabled: true })
          }),
        ),
        Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
      ),
    )
    const storage = memory(options.storage)
    return Effect.runPromise(JabisuSync.remember({ http, storage }, answer, ACCOUNT)).then(() => ({
      requests,
      storage,
    }))
  }

  test("turns keeping on against this app's notice when 내 PC agrees", async () => {
    const { requests, storage } = await signIn({ pc: "home", sync: "on" })
    expect(requests).toEqual([{ path: "/v1/sync/on", body: { notice: JabisuSync.NOTICE } }])
    expect(storage.values.get(JabisuSync.keys.pc)).toMatchObject({ kind: "home" })
    expect(storage.values.get(JabisuSync.keys.consent("acct_1"))).toMatchObject({ notice: JabisuSync.NOTICE })

    // Signing in again and agreeing again keeps the first agreement's time, so the conversations kept since go on.
    const again = await signIn({ sync: "on" }, { storage: { ...HOME, ...AGREEMENT } })
    expect(again.storage.values.get(JabisuSync.keys.consent("acct_1"))).toEqual({
      notice: JabisuSync.NOTICE,
      at: AGREED,
    })

    // After everything kept was removed on the web, agreeing again starts from now: what was here then stays here.
    const wiped = await signIn(
      { sync: "on" },
      { storage: { ...HOME, ...AGREEMENT, [JabisuSync.keys.off("acct_1")]: { at: AGREED + 1 } } },
    )
    const restarted = (wiped.storage.values.get(JabisuSync.keys.consent("acct_1")) as { at: number }).at
    expect(restarted).toBeGreaterThan(AGREED)
    expect(wiped.storage.values.get(JabisuSync.keys.since("acct_1"))).toEqual({ at: restarted })
    expect(wiped.storage.values.has(JabisuSync.keys.off("acct_1"))).toBe(false)
  })

  test("keeps nothing when the server shows a newer notice, on an office PC, or when the person chose 나중에", async () => {
    const refused = await signIn({ pc: "home", sync: "on" }, { refuse: true })
    expect(refused.storage.values.has(JabisuSync.keys.consent("acct_1"))).toBe(false)

    const agreed = { ...HOME, ...AGREEMENT }
    const office = await signIn({ pc: "office" }, { storage: agreed })
    expect(office.requests).toEqual([])
    expect(office.storage.values.get(JabisuSync.keys.pc)).toMatchObject({ kind: "office", origin: "pc_home" })
    expect(office.storage.values.has(JabisuSync.keys.consent("acct_1"))).toBe(false)

    const later = await signIn({ sync: "off" }, { storage: agreed })
    expect(later.requests).toEqual([])
    expect(later.storage.values.has(JabisuSync.keys.consent("acct_1"))).toBe(false)
  })
})

describe("JabisuSyncSettings", () => {
  const local = (reasons: string[], status = "local") => ({
    status,
    reasons,
    rev: 0,
    seq: 0,
    ids: [],
    title: "",
    updated: 1,
  })

  test("lists what waits for the person and what stays on this PC, saying whether it may still go up", async () => {
    const titled = (id: string, title: string) =>
      conversation({ id, title, messages: [user("질문"), answer([said("답")])] })
    const { storage, page } = setup({
      conversations: [
        titled("ses_mail", "회의 준비"),
        titled("ses_phone", "출장 신청"),
        titled("ses_key", "서버 설정"),
        titled("ses_wiped", "연동 시험"),
        titled("ses_big", "큰 자료"),
        titled("ses_kept", "다 올라간 대화"),
        titled("ses_gone", "지운 뒤 더 쓴 대화"),
      ],
    })
    const set = (id: string, value: unknown) => storage.values.set(JabisuSync.keys.kept("acct_1", id), value)
    set("ses_mail", local(["email"], "held"))
    set("ses_phone", local(["phone"]))
    set("ses_key", local(["secret", "phone"]))
    set("ses_wiped", local([JabisuSync.WIPED]))
    set("ses_big", local(["size"], "too_big"))
    set("ses_kept", local([], "kept"))
    set("ses_gone", local(["phone"], "gone"))
    // A conversation deleted on this PC has nothing left to choose about.
    set("ses_deleted", local(["email"], "held"))

    const status = await page.status()
    expect(status).toMatchObject({ connected: true, kind: "home", on: true, stopped: false, web: SERVER })
    expect(status.vault).toEqual({ conversations: 0, used: 10, limit: 100 })
    expect(status.held.map((item) => [item.title, item.reasons, item.upload])).toEqual([
      ["회의 준비", ["email"], "yes"],
    ])
    expect(Object.fromEntries(status.local.map((item) => [item.title, item.upload]))).toEqual({
      "출장 신청": "confirm",
      "서버 설정": "no",
      "연동 시험": "yes",
      "큰 자료": "no",
      "지운 뒤 더 쓴 대화": "confirm",
    })
    expect(status.local.find((item) => item.id === "ses_gone")?.reasons).toEqual(["gone", "phone"])

    // An office PC keeps nothing, so it has nothing to ask about.
    await page.kind("office")
    expect(await page.status()).toMatchObject({ kind: "office", on: false, held: [], local: [] })
  })

  test("sends a conversation once the person lets its reasons through, and asks again only about new ones", async () => {
    const one = conversation({ messages: [user("메일 a@b.kr 로 보낼 글 다듬어 줘"), answer([said("다듬었어요.")])] })
    const { keep, record, puts, page } = setup({ conversations: [one] })
    await keep()
    expect(record()).toMatchObject({ status: "held", reasons: ["email"] })

    expect(refusal(await page.choose("ses_one", "upload"))).toBeUndefined()
    expect(puts()).toHaveLength(1)
    expect(record()).toMatchObject({ status: "kept", allowed: ["email"] })

    one.add(user("c@d.kr 에도 보내 줘"), answer([said("네.")]))
    await keep()
    expect(puts()).toHaveLength(2)

    one.add(user("김민수 주무관, 이영희 팀장, 박철수 과장님께도"), answer([said("네.")]))
    await keep()
    expect(puts()).toHaveLength(2)
    expect(record()).toMatchObject({ status: "held", reasons: ["people"] })
  })

  test("sends again what the server removed, starting it over there, after the person confirms personal details", async () => {
    const one = conversation({ messages: [user("일정 정리해 줘"), answer([said("정리했어요.")])] })
    const { keep, record, puts, server, page } = setup({ conversations: [one] })
    await keep()
    one.add(user("제 번호는 010-1234-5678이에요"), answer([said("알겠어요.")]))
    await keep()
    expect(server.state.conversations.get("ses_one")?.deleted).toBe(true)
    expect((await page.status()).local[0]?.upload).toBe("confirm")

    expect(refusal(await page.choose("ses_one", "upload"))).toBeUndefined()
    expect(puts().at(-1)?.body).toMatchObject({ base_rev: 0, after_seq: 0, revive: true })
    expect(puts().at(-1)?.body?.messages).toHaveLength(4)
    expect(server.state.conversations.get("ses_one")).toMatchObject({ deleted: false })
    expect(record()).toMatchObject({ status: "kept", allowed: ["phone"], revive: false })

    // Later turns go on as usual, without starting over.
    one.add(user("다음 일정은?"), answer([said("목요일이에요.")]))
    await keep()
    expect(puts().at(-1)?.body).toMatchObject({ base_rev: record().rev - 1 })
    expect(puts().at(-1)?.body?.revive).toBeUndefined()
  })

  test("tells the person when sending stopped again on something they have not seen yet", async () => {
    const one = conversation({ messages: [user("회의 안건 정리해 줘"), answer([said("세 가지예요.")])] })
    const { keep, record, storage, puts, page } = setup({ conversations: [one] })
    await keep()
    await Effect.runPromise(JabisuSync.stopped(storage, "acct_1"))
    storage.values.delete(JabisuSync.keys.off("acct_1"))
    one.add(user("메일 a@b.kr 로도 보내 줘"), answer([said("네.")]))

    expect(refusal(await page.choose("ses_one", "upload"))).toContain("새로 여쭤볼")
    expect(puts()).toHaveLength(1)
    expect(record()).toMatchObject({ status: "held", reasons: ["email"], revive: true })
  })

  test("answers the waiting conversations at once, and does not send one that has since shown personal details", async () => {
    const asked = (id: string) =>
      conversation({ id, messages: [user("메일 a@b.kr 로 보낼 글 다듬어 줘"), answer([said("다듬었어요.")])] })
    const later = asked("ses_c")
    const { keep, record, puts, page } = setup({ conversations: [asked("ses_a"), asked("ses_b"), later] })
    for (const each of ["ses_a", "ses_b", "ses_c"]) await keep(each)
    expect((await page.status()).held).toHaveLength(3)
    // After the page showed the list, a phone number turns up in one of them.
    later.add(user("제 번호는 010-1234-5678이에요"), answer([said("알겠어요.")]))
    await keep("ses_c")

    const refused = refusal(await page.decide(["ses_a", "ses_c"], ["ses_b"]))
    expect(refused).toContain("개인정보가 새로 보여서")
    expect(puts().map((each) => each.path)).toEqual(["/v1/sync/conversations/ses_a"])
    expect(record("ses_a")).toMatchObject({ status: "kept" })
    expect(record("ses_b")).toMatchObject({ status: "local", reasons: [JabisuSync.CHOSEN, "email"] })
    expect(record("ses_c")).toMatchObject({ status: "local" })
    expect((await page.status()).held).toEqual([])
  })

  test("keeps a conversation here when the person chooses so, taking it off the server", async () => {
    const one = conversation({ messages: [user("회의 안건 정리해 줘"), answer([said("세 가지예요.")])] })
    const { keep, record, server, page } = setup({ conversations: [one] })
    await keep()
    one.add(user("메일 a@b.kr 로 보내 줘"), answer([said("네.")]))
    await keep()
    expect(record()?.status).toBe("held")

    expect(refusal(await page.choose("ses_one", "here"))).toBeUndefined()
    expect(server.state.requests.filter((each) => each.method === "DELETE")).toEqual([
      { method: "DELETE", path: "/v1/sync/conversations/ses_one" },
    ])
    expect(server.state.conversations.get("ses_one")?.deleted).toBe(true)
    expect(record()).toMatchObject({ status: "local", reasons: [JabisuSync.CHOSEN, "email"], ids: [] })
    expect((await page.status()).local[0]?.upload).toBe("yes")
  })

  test("never sends a secret key, a resident or card number, and nothing while keeping is off", async () => {
    const one = conversation({ messages: [user("키는 sk-abcdefghijklmnopqrstuvwxyz123456"), answer([said("네.")])] })
    const { keep, record, puts, page } = setup({ conversations: [one] })
    await keep()
    expect(record()?.reasons).toContain("secret")
    expect(refusal(await page.choose("ses_one", "upload"))).toBe("이 대화는 올릴 수 없어요.")
    expect(puts()).toEqual([])

    await page.turn(false)
    expect(refusal(await page.choose("ses_one", "here"))).toContain("꺼져 있어요")
  })

  test("moves a 작업실 of an office PC to 「내 클라우드」 only after the dialog, then keeps what is written there", async () => {
    const OFFICE = { [JabisuSync.keys.pc]: { kind: "office", origin: "pc_office", at: 0 } }
    const OTHER = "C:\\Users\\test\\Documents\\자비수 작업실\\예산"
    const plain = conversation({
      id: "ses_plain",
      messages: [user("보고서 목차를 짜 줘"), answer([said("네, 1. 개요")])],
    })
    const phone = conversation({
      id: "ses_phone",
      messages: [user("010-1234-5678로 연락"), answer([said("알겠어요")])],
    })
    const rrn = conversation({ id: "ses_rrn", messages: [user("900101-1234567 확인"), answer([said("네")])] })
    const empty = conversation({ id: "ses_empty", messages: [] })
    const left = conversation({ id: "ses_left", messages: [user("회의 메모 정리"), answer([said("정리했어요")])] })
    const elsewhere = conversation({
      id: "ses_elsewhere",
      directory: OTHER,
      messages: [user("예산 표 만들어 줘"), answer([said("만들었어요")])],
    })
    const { keep, record, puts, page, storage, server } = setup({
      storage: OFFICE,
      conversations: [plain, phone, rrn, empty, left, elsewhere],
    })

    // Before the move an office PC sends nothing, and the list offers the move.
    await keep("ses_plain")
    expect(puts()).toEqual([])
    expect(await page.marks()).toMatchObject({ on: true, office: true, rooms: [] })

    // The dialog judges on this PC only and asks the server nothing.
    const before = server.state.requests.length
    const looked = await page.look(["ses_plain", "ses_phone", "ses_rrn", "ses_empty", "ses_missing"])
    expect(server.state.requests).toHaveLength(before)
    expect(looked.items.map((item) => [item.id, item.verdict, item.upload])).toEqual([
      ["ses_plain", "ok", "yes"],
      ["ses_phone", "local", "confirm"],
      ["ses_rrn", "local", "no"],
      ["ses_empty", "empty", "yes"],
    ])
    expect(looked.items[1]?.reasons).toEqual(["phone"])

    // Without the confirmation nothing moves.
    expect(refusal(await page.move({ upload: ["ses_plain"], here: [], confirmed: false }))).toContain("체크")
    expect(storage.values.has(JabisuSync.keys.consent("acct_1"))).toBe(false)

    // 「승인」: keeping turns on, the 작업실 is moved, the chosen conversations go up, the left-out one stays here, and a
    // resident number never leaves, chosen or not.
    const moved = await page.move({
      upload: ["ses_plain", { id: "ses_phone", reasons: ["phone"] }, "ses_rrn"],
      here: ["ses_left"],
    })
    expect(refusal(moved)).toContain("주민등록번호")
    expect(storage.values.get(JabisuSync.keys.consent("acct_1"))).toMatchObject({ notice: JabisuSync.NOTICE })
    expect(puts().map((each) => each.path)).toEqual([
      "/v1/sync/conversations/ses_plain",
      "/v1/sync/conversations/ses_phone",
    ])
    expect(record("ses_left")).toMatchObject({ status: "local", reasons: [JabisuSync.CHOSEN] })
    expect(record("ses_rrn")).toBeUndefined()
    expect(await page.marks()).toMatchObject({
      office: true,
      rooms: [DIRECTORY],
      kept: ["ses_phone", "ses_plain"],
    })

    // What is written in the moved 작업실 afterwards follows by itself, judged as 내 PC judges; another folder's does not.
    plain.add(user("2장도 써 줘"), answer([said("2. 현황")]))
    await keep("ses_plain")
    expect(puts()).toHaveLength(3)
    await keep("ses_elsewhere")
    expect(puts()).toHaveLength(3)
    expect(record("ses_elsewhere")).toBeUndefined()
    // The left-out conversation stays here even as it grows.
    left.add(user("하나 더"), answer([said("네")]))
    await keep("ses_left")
    expect(puts()).toHaveLength(3)

    // Answering 「사무실 PC」 again keeps the move; a folder named in another letter case is the same 작업실.
    await page.kind("office")
    expect(storage.values.has(JabisuSync.keys.consent("acct_1"))).toBe(true)
    plain.add(user("3장"), answer([said("3. 계획")]))
    await keep("ses_plain")
    expect(puts()).toHaveLength(4)
    expect(JabisuSync.within({ rooms: new Set([JabisuSync.roomKey(DIRECTORY)]) }, DIRECTORY.toUpperCase())).toBe(
      process.platform === "win32",
    )
  })

  test("moves only what the dialog showed, and asks again when the PC kind changes", async () => {
    const OFFICE = { [JabisuSync.keys.pc]: { kind: "office", origin: "pc_office", at: 0 } }
    const plain = conversation({ id: "ses_plain", messages: [user("보고서 목차"), answer([said("1. 개요")])] })
    const grows = conversation({ id: "ses_grows", messages: [user("회의 메모 정리"), answer([said("정리했어요")])] })
    const left = conversation({ id: "ses_left", messages: [user("일정 정리"), answer([said("정리했어요")])] })
    // A 작업실 of its own inside the moved one: the dialog never showed its conversations.
    const nested = conversation({
      id: "ses_nested",
      directory: `${DIRECTORY}\\하위 작업실`,
      messages: [user("하위 작업실의 글"), answer([said("네")])],
    })
    const { keep, record, puts, page, storage } = setup({
      storage: OFFICE,
      conversations: [plain, grows, left, nested],
    })

    // The dialog showed 「회의 메모」 with nothing to check; a phone number turns up before 「승인」.
    expect((await page.look(["ses_grows"])).items[0]).toMatchObject({ verdict: "ok", reasons: [] })
    grows.add(user("010-1234-5678로 연락"), answer([said("알겠어요")]))
    const moved = await page.move({ upload: ["ses_plain", "ses_grows"], here: ["ses_left"] })
    expect(refusal(moved)).toContain("개인정보가 새로 보여서")
    expect(puts().map((each) => each.path)).toEqual(["/v1/sync/conversations/ses_plain"])
    expect(record("ses_grows")?.status).toBe("local")

    // The nested 작업실 is not moved with its parent.
    await keep("ses_nested")
    expect(puts()).toHaveLength(1)
    expect(JabisuSync.within({ rooms: new Set([JabisuSync.roomKey(DIRECTORY)]) }, `${DIRECTORY}\\하위 작업실`)).toBe(
      false,
    )

    // The dialog shows what the person left out as it stands, never picked at first.
    expect((await page.look(["ses_left"])).items[0]).toMatchObject({
      verdict: "local",
      reasons: [JabisuSync.CHOSEN],
      upload: "confirm",
    })

    // Turning the office PC into 내 PC does not keep the whole PC on the strength of the move: it asks again.
    await page.kind("home")
    expect(storage.values.has(JabisuSync.keys.consent("acct_1"))).toBe(false)
    expect(storage.values.has(JabisuSync.keys.rooms("acct_1"))).toBe(false)
    plain.add(user("2장"), answer([said("2. 현황")]))
    await keep("ses_plain")
    await keep("ses_nested")
    expect(puts()).toHaveLength(1)
  })

  test("starts the moved 작업실 of an office PC again after everything was removed on the web", async () => {
    const OFFICE = { [JabisuSync.keys.pc]: { kind: "office", origin: "pc_office", at: 0 } }
    const old = conversation({ id: "ses_old", messages: [user("보고서 목차"), answer([said("1. 개요")])] })
    const { keep, puts, page, storage, record } = setup({ storage: OFFICE, conversations: [old] })
    expect(refusal(await page.turn(true))).toContain("「내 클라우드로 이동」")

    await page.move({ upload: ["ses_old"], here: [] })
    expect(puts()).toHaveLength(1)
    await Effect.runPromise(JabisuSync.stopped(storage, "acct_1"))
    expect(await page.status()).toMatchObject({ kind: "office", on: false, stopped: true })
    old.add(user("2장"), answer([said("2. 현황")]))
    await keep("ses_old")
    expect(puts()).toHaveLength(1)

    expect(refusal(await page.turn(true))).toBeUndefined()
    expect(await page.status()).toMatchObject({ kind: "office", on: true, stopped: false })
    // What was there before stays on this PC, and the page now lists it.
    await keep("ses_old")
    expect(record("ses_old")).toMatchObject({ status: "local", reasons: [JabisuSync.WIPED] })
    expect((await page.status()).local.map((item) => item.id)).toEqual(["ses_old"])
    expect(puts()).toHaveLength(1)
  })

  test("moves 작업실 only on an office PC", async () => {
    const { page, puts } = setup({ conversations: [conversation({ messages: [user("안녕"), answer([said("네")])] })] })
    expect(refusal(await page.move({ upload: ["ses_one"], here: [] }))).toContain("사무실 PC에서만")
    expect(puts()).toEqual([])
  })

  test("says who is signed in, for the account page and the 작업실 list's account row", async () => {
    const { page } = setup({ conversations: [] })

    expect(await page.who()).toEqual({ connected: true, email: "me@example.test", web: SERVER })
    expect((await page.status()).email).toBe("me@example.test")
  })

  test("tells the 작업실 list which conversations the account keeps and which wait, only while this PC keeps or receives", async () => {
    const { storage, page } = setup({ conversations: [] })
    const set = (id: string, value: unknown) => storage.values.set(JabisuSync.keys.kept("acct_1", id), value)
    set("ses_kept", local([], "kept"))
    set("ses_both", local([], "conflict"))
    set("ses_mail", local(["email"], "held"))
    set("ses_phone", local(["phone"]))
    set("ses_big", local(["size"], "too_big"))
    set("ses_gone", local([], "gone"))
    set("ses_broken", { status: "nonsense" })

    // Everything in neither list is on this PC only, a conversation without a record included.
    expect(await page.marks()).toEqual({
      on: true,
      kept: ["ses_both", "ses_kept"],
      held: ["ses_mail"],
      office: false,
      rooms: [],
    })

    // An office PC receives what other PCs kept, so it still tells those apart; it sends nothing until a 작업실 is
    // moved to 「내 클라우드」, so nothing waits.
    await page.kind("office")
    expect(await page.marks()).toEqual({ on: true, kept: ["ses_both", "ses_kept"], held: [], office: true, rooms: [] })

    // 내 PC with keeping off neither keeps nor receives.
    await page.kind("home")
    await page.turn(false)
    expect(await page.marks()).toEqual({ on: false, kept: [], held: [] })
  })

  test("turns keeping on and off on this PC, and answers the kind of PC again", async () => {
    const { storage, server, page } = setup({ storage: { ...HOME }, conversations: [] })
    expect((await page.status()).on).toBe(false)

    expect(refusal(await page.turn(true))).toBeUndefined()
    expect(storage.values.get(JabisuSync.keys.consent("acct_1"))).toMatchObject({ notice: JabisuSync.NOTICE })
    expect(page.caught()).toBe(1)
    expect((await page.status()).on).toBe(true)

    await page.turn(false)
    expect(storage.values.has(JabisuSync.keys.consent("acct_1"))).toBe(false)

    server.state.notice = "2027-01-01.1"
    expect(refusal(await page.turn(true))).toContain("업데이트")

    await page.kind("office")
    expect(page.caught()).toBe(2)
    expect(refusal(await page.turn(true))).toContain("「내 클라우드로 이동」")
    await page.kind("home")
    expect(storage.values.get(JabisuSync.keys.pc)).toMatchObject({ kind: "home", origin: "pc_home" })
  })
})
