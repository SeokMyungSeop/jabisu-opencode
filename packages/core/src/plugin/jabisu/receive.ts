export * as JabisuReceive from "./receive.js"

import path from "path"
import { Clock, DateTime, Effect, Option, Schema } from "effect"
import { Agent } from "@opencode/schema/agent"
import { Model } from "@opencode/schema/model"
import { AbsolutePath } from "@opencode/schema/schema"
import type { FSUtil } from "@opencode/util/fs-util"
import { Session } from "../../session.js"
import { SessionMessage } from "../../session/message.js"
import type { SessionTransfer } from "../../session/transfer.js"
import { JabisuSync } from "./sync.js"
import { Workroom } from "./workroom.js"

// 대화 연동, stage 2 (명상's decisions, 2026-12-08): what another PC kept shows here, and one conversation goes on as
// one conversation wherever it is continued. The engine has no way to add messages to a conversation it holds, so a
// conversation that grew elsewhere is rebuilt here under the same ID from this PC's own messages, which keep their
// tool results, followed by the ones that arrived. Only when this PC also wrote to it in the meantime does its part
// become a conversation of its own (a 갈래), and the original follows the server.
//
// Receiving runs on 내 PC after the person agreed, like keeping, and on an office PC, which shows what other PCs kept
// but never uploads its own (명상, 2026-12-08). A conversation deleted on another PC is deleted here too, unless this
// PC wrote to it since: that part has nowhere else, so the conversation stays here, no longer kept. When everything
// kept is removed on the web, what is on this PC stays, on this PC only (명상, 2026-12-08; JabisuSync.stopped).

/** Where a received conversation goes when this PC has no 작업실 of the same name. */
export const OTHER_PC = "다른 PC에서 온 대화"
export const BRANCH = "이 PC에서 이어 쓴 갈래"
// Another app process (the desktop app and a CLI, say) receives for the account while its claim is this fresh.
const LEASE = 90_000

/** This process, as its claim on receiving names it. */
const OWNER = crypto.randomUUID()

export type Dependencies = Pick<JabisuSync.Dependencies, "http" | "storage" | "sessions" | "account" | "home"> & {
  readonly transfer: SessionTransfer.Interface
  readonly fs: Pick<FSUtil.Interface, "existsSafe" | "ensureDir">
}

const Lease = Schema.Struct({ owner: Schema.String, until: Schema.Number })
const decodeLease = Schema.decodeUnknownOption(Lease)
const decodeCursor = Schema.decodeUnknownOption(Schema.Number)
const decodePending = Schema.decodeUnknownOption(Schema.Array(Schema.String))

const Listed = Schema.Struct({
  conversations: Schema.Array(
    Schema.Struct({ id: Schema.String, rev: Schema.Number, deleted: Schema.optional(Schema.Boolean) }),
  ),
  cursor: Schema.Number,
  more: Schema.optional(Schema.Boolean),
  /** Counts 「보관한 대화 모두 지우기」; servers from before it leave it out. */
  epoch: Schema.optional(Schema.Number),
})
const decodeListed = Schema.decodeUnknownOption(Listed)

const Piece = Schema.Struct({
  id: Schema.String,
  seq: Schema.Number,
  pos: Schema.Number,
  data: Schema.optional(Schema.Unknown),
  deleted: Schema.optional(Schema.Boolean),
})
type Piece = typeof Piece.Type
const Kept = Schema.Struct({
  title: Schema.optional(Schema.String),
  rev: Schema.Number,
  seq: Schema.Number,
  deleted: Schema.optional(Schema.Boolean),
  updated_at: Schema.optional(Schema.Number),
  info: Schema.optional(Schema.Unknown),
  messages: Schema.Array(Piece),
  more: Schema.optional(Schema.Boolean),
})
type Kept = typeof Kept.Type
const decodeKept = Schema.decodeUnknownOption(Kept)

/** What the uploading PC wrote about the conversation (JabisuSync.keep's `info`). */
const Info = Schema.Struct({
  created: Schema.optional(Schema.Number),
  agent: Schema.optional(Agent.ID),
  model: Schema.optional(Model.Ref),
  room: Schema.optional(Schema.String),
})
const decodeInfo = Schema.decodeUnknownOption(Info)
const decodeMessage = Schema.decodeUnknownOption(SessionMessage.Info)

/**
 * Brings in what other PCs kept since the last look: new conversations, continuations and renames. A conversation
 * this PC cannot touch now (one answering at the moment) is left for the next look.
 */
export const receive = Effect.fn("JabisuReceive.receive")(function* (deps: Dependencies) {
  const ready = yield* listening(deps)
  if (!ready) return
  const accountID = ready.account.accountID
  const now = yield* Clock.currentTimeMillis
  const claim = Option.getOrUndefined(decodeLease(yield* deps.storage.get(JabisuSync.keys.receiving(accountID))))
  if (claim && claim.owner !== OWNER && claim.until > now) return
  yield* deps.storage.set(JabisuSync.keys.receiving(accountID), { owner: OWNER, until: now + LEASE })

  const later = new Set<string>()
  const look = (id: string, listed?: { readonly rev: number; readonly deleted?: boolean }) =>
    one(deps, ready, id, listed).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to bring in a conversation kept from another PC", { cause }).pipe(Effect.as(false)),
      ),
      Effect.tap((done) => Effect.sync(() => (done ? later.delete(id) : later.add(id)))),
    )

  const pending = Option.getOrElse(decodePending(yield* deps.storage.get(JabisuSync.keys.pending(accountID))), () => [])
  for (const id of pending) yield* look(id)

  let cursor = Option.getOrElse(decodeCursor(yield* deps.storage.get(JabisuSync.keys.cursor(accountID))), () => 0)
  while (true) {
    const url = `${ready.account.server}/v1/sync/conversations?after=${cursor}`
    const response = yield* JabisuSync.request(deps.http, "GET", url, ready.account.access)
    if (response.status === 409 && JabisuSync.errorType(response.body) === "jabisu_sync_off")
      return yield* JabisuSync.stopped(deps.storage, accountID)
    const listed = response.status === 200 ? decodeListed(response.body) : Option.none()
    if (Option.isNone(listed))
      return yield* Effect.fail(new Error(`the server did not list the kept conversations (${response.status})`))
    const epoch = listed.value.epoch
    if (epoch !== undefined) {
      const seen = Option.getOrUndefined(decodeCursor(yield* deps.storage.get(JabisuSync.keys.epoch(accountID))))
      // Everything kept was removed on the web while this PC was away, and keeping was turned on again since. The
      // removed conversations leave no marker: this PC handles it as if it had heard then, and looks again from the
      // start, which an office PC does now and 내 PC once the person agrees on it again.
      if (seen !== undefined && seen !== epoch) {
        yield* JabisuSync.stopped(deps.storage, accountID)
        yield* deps.storage.set(JabisuSync.keys.epoch(accountID), epoch)
        later.clear()
        if (!(yield* listening(deps))) break
        cursor = 0
        continue
      }
      if (seen === undefined) yield* deps.storage.set(JabisuSync.keys.epoch(accountID), epoch)
    }
    for (const item of listed.value.conversations) yield* look(item.id, item)
    cursor = listed.value.cursor
    yield* deps.storage.set(JabisuSync.keys.cursor(accountID), cursor)
    if (!listed.value.more) break
  }
  yield* deps.storage.set(JabisuSync.keys.pending(accountID), [...later])
  yield* deps.storage.set(JabisuSync.keys.receiving(accountID), { owner: OWNER, until: 0 })
})

type Listening = { readonly account: JabisuSync.Connected }

/** 내 PC receives once the person agreed to keeping; an office PC receives without uploading anything. */
export const listening = Effect.fn("JabisuReceive.listening")(function* (
  deps: Pick<Dependencies, "storage" | "account">,
) {
  const kind = yield* JabisuSync.pc(deps.storage)
  if (kind?.kind === "home") return yield* JabisuSync.readiness(deps)
  if (kind?.kind !== "office") return undefined
  const account = yield* deps.account
  return account ? ({ account } satisfies Listening) : undefined
})

/** Brings one conversation in line with the server; false when it has to wait for the next look. */
const one = Effect.fn("JabisuReceive.one")(function* (
  deps: Dependencies,
  ready: Listening,
  id: string,
  listed?: { readonly rev: number; readonly deleted?: boolean },
) {
  const accountID = ready.account.accountID
  const record = yield* JabisuSync.record(deps.storage, accountID, id)
  // This PC's own upload coming back, or a change already brought in.
  if (record && listed && record.rev >= listed.rev) return true
  const save = (next: Partial<JabisuSync.KeptRecord>) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((updated) =>
        deps.storage.set(JabisuSync.keys.kept(accountID, id), {
          ...(record ?? { status: "kept", reasons: [], rev: 0, seq: 0, ids: [], title: "" }),
          updated,
          ...next,
        }),
      ),
    )
  // Deleted on another PC or on the web. A conversation this PC itself took back (`local`, too large) is this PC's
  // own: it stays, saying why, for the person's 「그래도 올리기」 later.
  const vanished = Effect.fn("JabisuReceive.vanished")(function* () {
    const was = record?.status
    if (!record || !(was === "kept" || was === "held" || was === "conflict")) return true
    const local = yield* deps.sessions.get(id as Session.ID).pipe(Effect.option)
    if (Option.isNone(local))
      return yield* deps.storage.remove(JabisuSync.keys.kept(accountID, id)).pipe(Effect.as(true))
    if ((yield* deps.sessions.active).has(id as Session.ID)) return false
    const known = new Set(record.ids)
    const exported = yield* deps.transfer.export({ sessionID: id as Session.ID })
    const ahead = JabisuSync.textOnly(exported.messages).pieces.some((piece) => !known.has(piece.id))
    // What this PC wrote since has nowhere else: the conversation stays here, no longer kept.
    if (ahead) return yield* save({ status: "gone" }).pipe(Effect.as(true))
    // The record goes first, so the deletion's own event does not delete on the server again.
    yield* deps.storage.remove(JabisuSync.keys.kept(accountID, id))
    yield* deps.sessions.remove(id as Session.ID)
    return true
  })
  if (listed?.deleted) return yield* vanished()
  // Kept on this PC only, too large, or removed on the server: there is nothing to bring in.
  if (record && (record.status === "local" || record.status === "too_big" || record.status === "gone")) return true

  const local = yield* deps.sessions.get(id as Session.ID).pipe(Effect.option)
  if (Option.isNone(local)) {
    // Deleted on this PC, which deletes it on the server too: it is not brought back.
    if (record) return true
    const kept = yield* fetch(deps, ready, id, 0)
    if (!kept || kept.deleted) return true
    const messages = arrived(kept.messages)
    if (messages.length === 0) return true
    const about = Option.getOrUndefined(decodeInfo(kept.info)) ?? {}
    const directory = yield* folder(deps, about.room)
    const at = yield* Clock.currentTimeMillis
    const created = DateTime.makeUnsafe(about.created ?? kept.updated_at ?? at)
    const now = DateTime.makeUnsafe(at)
    yield* deps.transfer
      .import({
        data: {
          info: {
            id: id as Session.ID,
            projectID: "" as Session.Info["projectID"],
            ...(about.agent === undefined ? {} : { agent: about.agent }),
            ...(about.model === undefined ? {} : { model: about.model }),
            cost: 0 as Session.Info["cost"],
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            outcome: "succeeded",
            time: { created, updated: now, idle: now },
            ...(kept.title ? { title: kept.title } : {}),
            location: { directory: AbsolutePath.make(directory) },
          },
          messages,
        },
        location: { directory: AbsolutePath.make(directory) },
      })
      .pipe(Effect.catchTag("SessionTransfer.ImportConflictError", () => Effect.void))
    yield* save({
      status: "kept",
      reasons: [],
      rev: kept.rev,
      seq: kept.seq,
      ids: present(kept.messages),
      title: kept.title ?? "",
    })
    return true
  }

  // A conversation of this PC that was never kept has nothing on the server to merge.
  if (!record) return true
  // A conversation answering now is rebuilt once it is done.
  if ((yield* deps.sessions.active).has(id as Session.ID)) return false
  const kept = yield* fetch(deps, ready, id, record.seq)
  if (!kept) return true
  if (kept.deleted) return yield* vanished()
  if (kept.rev <= record.rev) return true

  const removed = new Set(kept.messages.filter((each) => each.deleted || each.data == null).map((each) => each.id))
  const known = new Set(record.ids)
  const incoming = arrived(kept.messages).filter((message) => !known.has(message.id))
  const ids = [...record.ids.filter((each) => !removed.has(each)), ...incoming.map((message) => message.id)]
  const title = kept.title ?? record.title
  const next = { status: "kept" as const, reasons: [], rev: kept.rev, seq: kept.seq, ids, title }

  // What this PC wrote meanwhile goes up against the server's new version (an upload refused while the server
  // moved on waits for this).
  const send = (sessionID: Session.ID, what: string) =>
    JabisuSync.keep(deps, sessionID).pipe(
      Effect.catchCause((cause) => Effect.logWarning(`failed to keep ${what}`, { cause })),
    )

  // Only the title changed: a rename, after the record, so the rename is not sent back.
  if (incoming.length === 0 && removed.size === 0) {
    yield* save(next)
    if (title && title !== local.value.title)
      yield* deps.sessions.rename({ sessionID: id as Session.ID, title }).pipe(Effect.ignore)
    yield* send(id as Session.ID, "a conversation continued on this PC")
    return true
  }

  const exported = yield* deps.transfer.export({ sessionID: id as Session.ID })
  const mine = exported.messages
  // What this PC wrote that the server has not seen: the reduced messages it would upload but never did.
  const ahead = JabisuSync.textOnly(mine)
    .pieces.map((piece) => piece.id)
    .filter((each) => !known.has(each))
  let base = mine
  let branch: Session.ID | undefined
  if (ahead.length > 0) {
    branch = yield* split(deps, exported, title)
    const cut = mine.findIndex((message) => message.id === ahead[0])
    base = cut < 0 ? mine : mine.slice(0, cut)
  }
  const have = new Set(base.map((message) => message.id))
  const messages = [
    ...base.filter((message) => !removed.has(message.id)),
    ...incoming.filter((message) => !have.has(message.id)),
  ]
  yield* deps.sessions.remove(id as Session.ID)
  yield* deps.transfer.import({
    data: { info: { ...exported.info, ...(title ? { title } : {}) }, messages },
    location: exported.info.location,
  })
  yield* save(next)
  // The 갈래 is a new conversation of this PC: it is kept like one.
  if (branch) yield* send(branch, "the 갈래 of a conversation")
  return true
})

/** The conversation as the server keeps it, from after `after`, every page of it; undefined when it is not there. */
const fetch = Effect.fn("JabisuReceive.fetch")(function* (
  deps: Pick<Dependencies, "http">,
  ready: Listening,
  id: string,
  after: number,
) {
  let head: Kept | undefined
  const messages: Piece[] = []
  let from = after
  while (true) {
    const url = `${ready.account.server}/v1/sync/conversations/${encodeURIComponent(id)}?after_seq=${from}`
    const response = yield* JabisuSync.request(deps.http, "GET", url, ready.account.access)
    if (response.status === 404) return undefined
    const page = response.status === 200 ? decodeKept(response.body) : Option.none()
    if (Option.isNone(page))
      return yield* Effect.fail(new Error(`the server did not give the kept conversation (${response.status})`))
    head = page.value
    messages.push(...page.value.messages)
    const last = Math.max(from, ...page.value.messages.map((each) => each.seq))
    if (!page.value.more || last === from) break
    from = last
  }
  return head ? { ...head, messages } : undefined
})

/** The messages that are there, in the conversation's order, as the engine holds them. */
function arrived(pieces: readonly Piece[]) {
  return [...pieces]
    .filter((each) => !each.deleted && each.data != null)
    .sort((a, b) => a.pos - b.pos)
    .flatMap((each) => Option.toArray(decodeMessage(each.data)))
}

function present(pieces: readonly Piece[]) {
  return [...pieces]
    .filter((each) => !each.deleted && each.data != null)
    .sort((a, b) => a.pos - b.pos)
    .map((each) => each.id)
}

/** This PC's version of a conversation, every message of it, as a conversation of its own under new IDs. */
const split = Effect.fn("JabisuReceive.split")(function* (
  deps: Pick<Dependencies, "transfer">,
  exported: SessionTransfer.Data,
  title: string,
) {
  const id = Session.ID.create()
  const now = DateTime.makeUnsafe(yield* Clock.currentTimeMillis)
  const messages = exported.messages.map((message) => ({ ...message, id: SessionMessage.ID.create() }))
  const { revert: _revert, fork: _fork, parentID: _parent, ...info } = exported.info
  yield* deps.transfer.import({
    data: {
      info: {
        ...info,
        id,
        title: `${title || exported.info.title || "대화"} (${BRANCH})`,
        time: { ...info.time, created: now, updated: now },
      },
      messages,
    },
    location: exported.info.location,
  })
  return id
})

/** The 작업실 of the same name when this PC has one, else the folder for conversations from other PCs. */
const folder = Effect.fn("JabisuReceive.folder")(function* (
  deps: Pick<Dependencies, "home" | "fs">,
  room: string | undefined,
) {
  const root = Workroom.root({ home: deps.home })
  if (room && room === path.basename(room) && room !== "." && room !== ".." && !/[\\/:]/.test(room)) {
    const same = path.join(root, room)
    if (yield* deps.fs.existsSafe(same)) return same
  }
  const other = path.join(root, OTHER_PC)
  yield* deps.fs.ensureDir(other)
  return other
})
