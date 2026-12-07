import { describe, expect, test } from "bun:test"
import path from "path"
import { DateTime, Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { JabisuReceive } from "@opencode/core/plugin/jabisu/receive"
import { JabisuSync } from "@opencode/core/plugin/jabisu/sync"
import type { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionTransfer } from "@opencode/core/session/transfer"

const decode = Schema.decodeUnknownSync(SessionMessage.Info)
const encode = Schema.encodeSync(SessionMessage.Info)
const model = { providerID: "jabisu-account", id: "jabisu-free" }
const HOME = "C:\\Users\\test"
const ROOT = path.join(HOME, "Documents", "자비수 작업실")
const SERVER = "http://gateway.test"
const ACCOUNT = { server: SERVER, accountID: "acct_1", access: "jba_1" }
const AGREED = 1_000

let next = 0
const id = () => `msg_${String(++next).padStart(6, "0")}`
const user = (text: string) => decode({ id: id(), type: "user", text, time: { created: 2_000 + next } })
const answer = (content: unknown[]) =>
  decode({
    id: id(),
    type: "assistant",
    agent: "build",
    model,
    content,
    finish: "stop",
    time: { created: 2_000 + next, completed: 2_001 + next },
  })
const said = (text: string) => answer([{ type: "text", text }])
const read = () =>
  answer([
    {
      type: "tool",
      id: `call_${next}`,
      name: "read",
      state: { status: "completed", input: { path: "메모.txt" }, content: [{ type: "text", text: "파일 원문" }] },
      time: { created: 2_000 },
    },
  ])
const idle = () => decode({ id: id(), type: "idle", outcome: "succeeded", time: { created: 2_000 + next } })

/** What this PC would upload of its messages: the server's copy of them. */
const kept = (messages: SessionMessage.Info[]) => JabisuSync.textOnly(messages).pieces

type Held = { info: Record<string, any>; messages: SessionMessage.Info[] }

/** The engine's conversations on this PC, with the operations the plugin uses. */
function engine() {
  const store = new Map<string, Held>()
  const removed: string[] = []
  const renamed: string[] = []
  const active = new Set<string>()
  const add = (sessionID: string, messages: SessionMessage.Info[], extra: Record<string, unknown> = {}) =>
    store.set(sessionID, {
      info: {
        id: sessionID,
        title: "회의 준비",
        agent: "build",
        model,
        location: { directory: path.join(ROOT, "회의") },
        time: { created: DateTime.makeUnsafe(2_000), updated: DateTime.makeUnsafe(5_000) },
        ...extra,
      },
      messages: [...messages],
    })
  const sessions = {
    get: (sessionID: string) => {
      const found = store.get(sessionID)
      return found ? Effect.succeed(found.info as Session.Info) : Effect.fail(new Error("missing"))
    },
    messages: (input: { sessionID: string }) => Effect.succeed(store.get(input.sessionID)?.messages ?? []),
    remove: (sessionID: string) => Effect.sync(() => void (store.delete(sessionID), removed.push(sessionID))),
    rename: (input: { sessionID: string; title: string }) =>
      Effect.sync(() => {
        const found = store.get(input.sessionID)
        if (found) found.info.title = input.title
        renamed.push(input.title)
      }),
    active: Effect.sync(() => active as ReadonlySet<string> as ReadonlySet<Session.ID>),
  } as unknown as Session.Interface
  const transfer = {
    export: (input: { sessionID: string }) =>
      Effect.sync(() => {
        const found = store.get(input.sessionID)!
        return { info: found.info, messages: found.messages.filter(JabisuSync.settled) }
      }),
    import: (input: {
      data: { info: Record<string, any>; messages: SessionMessage.Info[] }
      location: { directory: string }
    }) =>
      store.has(input.data.info.id)
        ? Effect.fail(new SessionTransfer.ImportConflictError({ sessionID: input.data.info.id }))
        : Effect.sync(() => {
            store.set(input.data.info.id, {
              info: { ...input.data.info, location: input.location },
              messages: input.data.messages,
            })
            return input.data.info
          }),
  } as unknown as SessionTransfer.Interface
  return { store, removed, renamed, active, add, sessions, transfer }
}

/** A stand-in for the gateway's 대화 연동 promises, with a change number across the account for the list. */
function vault() {
  const state = {
    enabled: true,
    change: 0,
    /** Counts 「보관한 대화 모두 지우기」. */
    epoch: 1,
    requests: [] as string[],
    puts: [] as { path: string; body: any }[],
    conversations: new Map<
      string,
      {
        rev: number
        seq: number
        change: number
        deleted: boolean
        title: string
        info: unknown
        origin: string
        messages: { id: string; seq: number; pos: number; data: unknown; deleted?: boolean }[]
      }
    >(),
  }
  /** Saves as a PC would, in order, returning the new revision. */
  const save = (
    conversationID: string,
    input: {
      title?: string
      info?: unknown
      origin?: string
      messages?: readonly { id: string; data: unknown }[]
      removed?: readonly string[]
    },
  ) => {
    const current = state.conversations.get(conversationID) ?? {
      rev: 0,
      seq: 0,
      change: 0,
      deleted: false,
      title: "",
      info: null,
      origin: "",
      messages: [],
    }
    for (const gone of input.removed ?? []) {
      const at = current.messages.find((each) => each.id === gone)
      if (at) Object.assign(at, { data: null, deleted: true, seq: ++current.seq })
    }
    for (const piece of input.messages ?? []) {
      const at = current.messages.findIndex((each) => each.id === piece.id)
      const pos = at >= 0 ? current.messages[at]!.pos : current.messages.length + 1
      const kept = { id: piece.id, seq: ++current.seq, pos, data: piece.data }
      if (at >= 0) current.messages[at] = kept
      else current.messages.push(kept)
    }
    current.rev++
    current.change = ++state.change
    if (input.title !== undefined) current.title = input.title
    if (input.info !== undefined) current.info = input.info
    if (input.origin !== undefined) current.origin = input.origin
    state.conversations.set(conversationID, current)
    return current
  }
  const fetch = async (request: Request) => {
    const url = new URL(request.url)
    state.requests.push(`${request.method} ${url.pathname}${url.search}`)
    const refuse = (status: number, type: string) => Response.json({ error: { type, message: type } }, { status })
    if (!state.enabled) return refuse(409, "jabisu_sync_off")
    if (request.method === "GET" && url.pathname === "/v1/sync/conversations") {
      const after = Number(url.searchParams.get("after")) || 0
      const changed = [...state.conversations.entries()]
        .filter(([, each]) => each.change > after)
        .sort((a, b) => a[1].change - b[1].change)
      return Response.json({
        conversations: changed.map(([conversationID, each]) => ({
          id: conversationID,
          title: each.title,
          rev: each.rev,
          seq: each.seq,
          deleted: each.deleted,
          origin: each.origin,
        })),
        cursor: changed.at(-1)?.[1].change ?? after,
        more: false,
        epoch: state.epoch,
      })
    }
    const conversationID = decodeURIComponent(url.pathname.replace("/v1/sync/conversations/", ""))
    const found = state.conversations.get(conversationID)
    if (request.method === "GET") {
      if (!found) return refuse(404, "jabisu_sync_missing")
      const after = Number(url.searchParams.get("after_seq")) || 0
      return Response.json({
        id: conversationID,
        title: found.title,
        rev: found.rev,
        seq: found.seq,
        deleted: found.deleted,
        info: found.deleted ? null : found.info,
        messages: found.deleted ? [] : found.messages.filter((each) => each.seq > after),
        more: false,
      })
    }
    if (request.method === "PUT") {
      const body: any = await request.json()
      state.puts.push({ path: url.pathname, body })
      const current = found ?? { rev: 0, seq: 0 }
      if (body.base_rev !== current.rev) return refuse(409, "jabisu_sync_conflict")
      const saved = save(conversationID, body)
      return Response.json({ rev: saved.rev, seq: saved.seq })
    }
    return new Response("Not found", { status: 404 })
  }
  const http = HttpClient.make((request) =>
    HttpClientRequest.toWeb(request).pipe(
      Effect.orDie,
      Effect.flatMap((web) => Effect.promise(async () => fetch(web))),
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
    ),
  )
  /** 「보관한 대화 모두 지우기」 on the web: the conversations go without a marker, the numbering goes on. */
  const wipe = () => {
    state.conversations.clear()
    state.enabled = false
    state.epoch++
  }
  return { state, http, save, wipe }
}

function memory(initial: Record<string, unknown>) {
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

const HOME_PC = { [JabisuSync.keys.pc]: { kind: "home", origin: "pc_home", at: 0 } }
const AGREEMENT = { [JabisuSync.keys.consent("acct_1")]: { notice: JabisuSync.NOTICE, at: AGREED } }
const INFO = { format: "jabisu-text-1", created: 1_500, agent: "build", model }

function setup(options: { readonly storage?: Record<string, unknown>; readonly folders?: string[] } = {}) {
  const server = vault()
  const local = engine()
  const storage = memory(options.storage ?? { ...HOME_PC, ...AGREEMENT })
  const made: string[] = []
  const fs = {
    existsSafe: (folder: string) => Effect.succeed((options.folders ?? []).includes(folder)),
    ensureDir: (folder: string) => Effect.sync(() => void made.push(folder)),
  }
  const deps = {
    http: server.http,
    storage,
    sessions: local.sessions,
    transfer: local.transfer,
    fs,
    home: HOME,
    account: Effect.succeed(ACCOUNT),
  }
  const receive = () => Effect.runPromise(JabisuReceive.receive(deps))
  const record = (sessionID: string) => storage.values.get(JabisuSync.keys.kept("acct_1", sessionID)) as any
  /** This PC's conversation, uploaded as JabisuSync.keep would have. */
  const uploaded = (sessionID: string, messages: SessionMessage.Info[]) => {
    local.add(sessionID, messages)
    const pieces = kept(messages)
    const saved = server.save(sessionID, { title: "회의 준비", info: INFO, origin: "pc_home", messages: pieces })
    storage.values.set(JabisuSync.keys.kept("acct_1", sessionID), {
      status: "kept",
      reasons: [],
      rev: saved.rev,
      seq: saved.seq,
      ids: pieces.map((piece) => piece.id),
      title: "회의 준비",
      updated: 5_000,
    })
  }
  /** Another PC adds to a conversation. */
  const elsewhere = (sessionID: string, messages: SessionMessage.Info[], title?: string) =>
    server.save(sessionID, {
      ...(title === undefined ? {} : { title }),
      origin: "pc_other",
      messages: messages.map((message) => ({ id: message.id, data: encode(message) })),
    })
  return { server, local, storage, made, receive, record, uploaded, elsewhere }
}

describe("JabisuReceive", () => {
  test("brings in a conversation another PC kept, into the folder for conversations from other PCs", async () => {
    const { server, local, made, receive, record, storage } = setup()
    const messages = [user("세종시 소개해 줘"), said("행정중심복합도시예요."), idle()]
    server.save("ses_other", {
      title: "세종 소개",
      info: INFO,
      origin: "pc_other",
      messages: messages.map((message) => ({ id: message.id, data: encode(message) })),
    })
    await receive()
    const held = local.store.get("ses_other")
    expect(held?.info).toMatchObject({ title: "세종 소개", agent: "build", model })
    expect(held?.info.location).toEqual({ directory: path.join(ROOT, JabisuReceive.OTHER_PC) })
    expect(DateTime.toEpochMillis(held?.info.time.created)).toBe(1_500)
    expect(held?.messages.map((message) => message.id)).toEqual(messages.map((message) => message.id))
    expect(made).toEqual([path.join(ROOT, JabisuReceive.OTHER_PC)])
    expect(record("ses_other")).toMatchObject({ status: "kept", rev: 1, seq: 3, ids: messages.map((m) => m.id) })
    expect(storage.values.get(JabisuSync.keys.cursor("acct_1"))).toBe(1)

    // Nothing changed since: the next look lists nothing and fetches nothing.
    const before = server.state.requests.length
    await receive()
    expect(server.state.requests.slice(before)).toEqual(["GET /v1/sync/conversations?after=1"])
  })

  test("puts a conversation in this PC's 작업실 of the same name, when there is one", async () => {
    const same = path.join(ROOT, "보고서")
    const { server, local, made, receive } = setup({ folders: [same] })
    const messages = [user("요약해 줘"), said("요약했어요.")]
    server.save("ses_other", {
      title: "요약",
      info: { ...INFO, room: "보고서" },
      origin: "pc_other",
      messages: messages.map((message) => ({ id: message.id, data: encode(message) })),
    })
    await receive()
    expect(local.store.get("ses_other")?.info.location).toEqual({ directory: same })
    expect(made).toEqual([])
  })

  test("adds what another PC wrote after this PC's own messages, keeping this PC's tool results", async () => {
    const { local, receive, record, uploaded, elsewhere, server } = setup()
    const mine = [user("메모 읽어 줘"), read(), said("워크숍은 화요일이에요."), idle()]
    uploaded("ses_one", mine)
    const theirs = [user("장소는?"), said("아직 정하지 않았어요."), idle()]
    elsewhere("ses_one", theirs)

    await receive()
    expect(local.removed).toEqual(["ses_one"])
    const rebuilt = local.store.get("ses_one")!
    expect(rebuilt.messages.map((message) => message.id)).toEqual([...mine, ...theirs].map((message) => message.id))
    // The tool step that never left this PC is still here.
    expect(rebuilt.messages[1]).toEqual(mine[1]!)
    expect(record("ses_one")).toMatchObject({
      status: "kept",
      rev: 2,
      ids: [...kept(mine), ...kept(theirs)].map((piece) => piece.id),
    })
    // Nothing new of this PC's: nothing is sent back.
    expect(server.state.puts).toEqual([])
  })

  test("renames when only the title changed elsewhere, without rebuilding", async () => {
    const { local, receive, uploaded, elsewhere, server, record } = setup()
    uploaded("ses_one", [user("안녕"), said("안녕하세요.")])
    elsewhere("ses_one", [], "인사 나누기")
    await receive()
    expect(local.removed).toEqual([])
    expect(local.renamed).toEqual(["인사 나누기"])
    expect(record("ses_one")).toMatchObject({ rev: 2, title: "인사 나누기" })
    expect(server.state.puts).toEqual([])
  })

  test("when both PCs wrote, keeps this PC's part as a 갈래 and lets the original follow the server", async () => {
    const { local, receive, record, uploaded, elsewhere, server } = setup()
    const shared = [user("회의 안건은?"), said("세 가지예요."), idle()]
    uploaded("ses_one", shared)
    const ours = [user("첫째 안건 자세히"), read(), said("예산이에요."), idle()]
    local.store.get("ses_one")!.messages.push(...ours)
    const theirs = [user("둘째 안건은?"), said("일정이에요."), idle()]
    elsewhere("ses_one", theirs)

    await receive()
    const original = local.store.get("ses_one")!
    expect(original.messages.map((message) => message.id)).toEqual([...shared, ...theirs].map((m) => m.id))
    expect(record("ses_one")).toMatchObject({ status: "kept", rev: 2 })

    const branches = [...local.store.keys()].filter((each) => each !== "ses_one")
    expect(branches).toHaveLength(1)
    const branch = local.store.get(branches[0]!)!
    expect(branch.info.title).toBe(`회의 준비 (${JabisuReceive.BRANCH})`)
    // Every message of this PC's version, the tool step included, under new IDs.
    expect(branch.messages.map((message) => message.type)).toEqual([...shared, ...ours].map((m) => m.type))
    expect(branch.messages.some((message) => [...shared, ...ours].some((m) => m.id === message.id))).toBe(false)
    expect(DateTime.toEpochMillis(branch.info.time.created)).toBeGreaterThan(AGREED)
    // The 갈래 goes up as a conversation of its own.
    expect(server.state.puts.map((each) => each.path)).toEqual([`/v1/sync/conversations/${branches[0]}`])
    expect(server.state.puts[0]?.body).toMatchObject({ base_rev: 0, title: `회의 준비 (${JabisuReceive.BRANCH})` })
  })

  test("leaves a conversation answering now for the next look", async () => {
    const { local, receive, record, uploaded, elsewhere, storage } = setup()
    uploaded("ses_one", [user("질문"), said("답")])
    elsewhere("ses_one", [user("더"), said("네")])
    local.active.add("ses_one")
    await receive()
    expect(local.removed).toEqual([])
    expect(storage.values.get(JabisuSync.keys.pending("acct_1"))).toEqual(["ses_one"])
    expect(record("ses_one")).toMatchObject({ rev: 1 })

    local.active.clear()
    await receive()
    expect(local.removed).toEqual(["ses_one"])
    expect(record("ses_one")).toMatchObject({ rev: 2 })
    expect(storage.values.get(JabisuSync.keys.pending("acct_1"))).toEqual([])
  })

  test("deletes a conversation deleted on another PC, unless this PC wrote to it since", async () => {
    const { local, receive, record, uploaded, server } = setup()
    const vanish = (sessionID: string) => {
      const held = server.state.conversations.get(sessionID)!
      Object.assign(held, { deleted: true, messages: [], rev: held.rev + 1, change: ++server.state.change })
    }
    uploaded("ses_one", [user("질문"), said("답")])
    uploaded("ses_two", [user("다른 질문"), said("다른 답")])
    // This PC went on with the second one and has not uploaded that yet.
    local.store.get("ses_two")!.messages.push(user("이어서"), said("네"))
    vanish("ses_one")
    vanish("ses_two")
    await receive()
    expect(local.removed).toEqual(["ses_one"])
    expect(record("ses_one")).toBeUndefined()
    expect(local.store.has("ses_two")).toBe(true)
    expect(record("ses_two")).toMatchObject({ status: "gone" })
  })

  test("leaves a conversation this PC took back as sensitive marked so, when its removal comes back", async () => {
    const { receive, record, uploaded, server, storage } = setup()
    uploaded("ses_one", [user("질문"), said("답")])
    const key = JabisuSync.keys.kept("acct_1", "ses_one")
    storage.values.set(key, { ...record("ses_one"), status: "local", reasons: ["phone"], rev: 0, seq: 0, ids: [] })
    const held = server.state.conversations.get("ses_one")!
    Object.assign(held, { deleted: true, rev: held.rev + 1, change: ++server.state.change })
    await receive()
    expect(record("ses_one")).toMatchObject({ status: "local", reasons: ["phone"] })
  })

  test("shows other PCs' conversations on an office PC, and nothing on 내 PC without agreement", async () => {
    const messages = [user("세종시 소개해 줘"), said("행정중심복합도시예요.")]
    const seed = (each: ReturnType<typeof setup>) =>
      each.server.save("ses_other", {
        title: "세종 소개",
        info: INFO,
        origin: "pc_other",
        messages: messages.map((message) => ({ id: message.id, data: encode(message) })),
      })
    const office = setup({ storage: { [JabisuSync.keys.pc]: { kind: "office", origin: "pc_office", at: 0 } } })
    seed(office)
    await office.receive()
    expect(office.local.store.get("ses_other")?.info.title).toBe("세종 소개")
    // Continuing it there uploads nothing; the office PC's words stay on it.
    office.local.store.get("ses_other")!.messages.push(user("더 알려 줘"), said("네"))
    office.elsewhere("ses_other", [user("다른 PC에서"), said("이어 썼어요")])
    await office.receive()
    expect(office.server.state.puts).toEqual([])
    expect([...office.local.store.values()].map((each) => each.info.title)).toContain(
      `세종 소개 (${JabisuReceive.BRANCH})`,
    )

    const unagreed = setup({ storage: { ...HOME_PC } })
    seed(unagreed)
    await unagreed.receive()
    expect(unagreed.server.state.requests).toEqual([])
  })

  test("keeps the conversations on this PC only once everything kept is removed on the web", async () => {
    const { local, receive, server, storage, uploaded, record } = setup()
    uploaded("ses_one", [user("질문"), said("답")])
    storage.values.set(JabisuSync.keys.kept("acct_1", "ses_secret"), {
      status: "local",
      reasons: ["phone"],
      rev: 0,
      seq: 0,
      ids: [],
      title: "",
      updated: 1,
    })
    await receive()
    expect(storage.values.get(JabisuSync.keys.epoch("acct_1"))).toBe(1)
    server.wipe()
    await receive()
    expect(storage.values.has(JabisuSync.keys.off("acct_1"))).toBe(true)
    expect(storage.values.has(JabisuSync.keys.cursor("acct_1"))).toBe(false)
    expect(record("ses_one")).toMatchObject({ status: "local", reasons: [JabisuSync.WIPED], rev: 0, ids: [] })
    expect(record("ses_secret")).toMatchObject({ status: "local", reasons: ["phone"] })
    expect(local.store.has("ses_one")).toBe(true)
    expect(local.removed).toEqual([])
  })

  test("learns of a removal it missed from the server's count, on an office PC and on 내 PC", async () => {
    const messages = [user("세종시 소개해 줘"), said("행정중심복합도시예요.")]
    const pieces = messages.map((message) => ({ id: message.id, data: encode(message) }))
    for (const kind of ["office", "home"] as const) {
      const pc = { [JabisuSync.keys.pc]: { kind, origin: `pc_${kind}`, at: 0 } }
      const { local, receive, server, storage, record } = setup({ storage: { ...pc, ...AGREEMENT } })
      server.save("ses_old", { title: "예전 대화", info: INFO, origin: "pc_other", messages: pieces })
      await receive()
      expect(record("ses_old")).toMatchObject({ status: "kept" })
      // Removed on the web and turned on again on another PC while this PC was away; a new conversation follows.
      server.wipe()
      server.state.enabled = true
      server.save("ses_new", { title: "새 대화", info: INFO, origin: "pc_other", messages: pieces })
      await receive()
      expect(record("ses_old")).toMatchObject({ status: "local", reasons: [JabisuSync.WIPED] })
      expect(local.store.has("ses_old")).toBe(true)
      expect(storage.values.get(JabisuSync.keys.epoch("acct_1"))).toBe(2)
      expect(storage.values.has(JabisuSync.keys.off("acct_1"))).toBe(true)
      // An office PC shows what is kept from now on; 내 PC waits until the person agrees on it again.
      expect(local.store.has("ses_new")).toBe(kind === "office")
    }
  })

  test("leaves receiving to another app process that is at it", async () => {
    const { receive, server } = setup({
      storage: {
        ...HOME_PC,
        ...AGREEMENT,
        [JabisuSync.keys.receiving("acct_1")]: { owner: "another process", until: Date.now() + 60_000 },
      },
    })
    await receive()
    expect(server.state.requests).toEqual([])
  })
})
