export * as JabisuSyncSettings from "./sync-settings.js"

import { DateTime, Effect, Option, Schema } from "effect"
import type { JabisuSyncRpc } from "@opencode/schema/jabisu-sync"
import type { Session } from "../../session.js"
import { JabisuReceive } from "./receive.js"
import { JabisuSync } from "./sync.js"

// 대화 연동, stage 3 (명상's decisions, 2026-12-08): the 「설정 › 계정」 page shows what this PC keeps to itself and
// what waits for the person, and passes their choices here. Every record stays JabisuSync's: this module reads them
// through it and changes them only the way an upload would.

/** Why a choice did not happen, in words the page shows. */
export class SettingsError extends Schema.TaggedError<SettingsError>()("JabisuSyncSettings.SettingsError", {
  reason: Schema.String,
}) {}

export type Dependencies = Pick<JabisuSync.Dependencies, "http" | "storage" | "sessions" | "account" | "home"> & {
  /** Starts looking at this PC's conversations again, as when the app starts; it does not wait for the look. */
  readonly catchUp: Effect.Effect<void>
}

/** The most conversations each list shows, newest first. */
const SHOWN = 200

const Vault = Schema.Struct({
  conversations: Schema.Number,
  used_bytes: Schema.Number,
  limit_bytes: Schema.Number,
})
const decodeVault = Schema.decodeUnknownOption(Vault)

/** Whether the person may still send a conversation that is not kept, and whether the page asks first. */
export function upload(record: JabisuSync.KeptRecord): JabisuSyncRpc.Upload {
  if (record.status === "too_big") return "no"
  if (record.reasons.some((reason) => JabisuSync.NEVER.has(reason))) return "no"
  if (record.status === "held") return "yes"
  return record.reasons.some((reason) => JabisuSync.PERSONAL.has(reason)) ? "confirm" : "yes"
}

export const status = Effect.fn("JabisuSyncSettings.status")(function* (deps: Dependencies) {
  const kind = (yield* JabisuSync.pc(deps.storage))?.kind ?? null
  const account = yield* deps.account
  const about = { kind, notice: JabisuSync.NOTICE_TEXT, folder: JabisuReceive.OTHER_PC }
  if (!account)
    return {
      ...about,
      connected: false,
      email: null,
      on: false,
      stopped: false,
      scanned: true,
      vault: null,
      web: null,
      held: [],
      local: [],
    }
  const home = kind === "home"
  const ready = yield* JabisuSync.readiness(deps)
  const off = (yield* deps.storage.get(JabisuSync.keys.off(account.accountID))) !== undefined
  // An office PC lists what concerns the 작업실 moved to 「내 클라우드」 there, and nothing while none is.
  const moved = home ? undefined : yield* JabisuSync.rooms(deps.storage, account.accountID)
  const keeping = home || (moved?.length ?? 0) > 0
  const lists = keeping ? yield* listed(deps, account.accountID, moved) : { held: [], local: [] }
  return {
    ...about,
    connected: true,
    email: account.email ?? null,
    on: ready !== undefined,
    stopped: keeping && off,
    scanned: ready ? yield* JabisuSync.scanned(deps.storage, ready) : true,
    vault: yield* vault(deps, account),
    web: account.server,
    ...lists,
  } satisfies JabisuSyncRpc.Status
})

/** Who is signed in on this PC, from the stored credential alone. */
export const who = Effect.fn("JabisuSyncSettings.who")(function* (deps: Pick<Dependencies, "account">) {
  const account = yield* deps.account
  return {
    connected: account !== undefined,
    email: account?.email ?? null,
    web: account?.server ?? null,
  } satisfies JabisuSyncRpc.Who
})

/**
 * Where this PC's conversations stand, for the 작업실 list. The account keeps a conversation whose record says so,
 * one that also changed here included (`conflict`); every other conversation, with a record or without, is on this
 * PC only. A PC that neither keeps nor receives tells nothing apart. Conversations wait for an answer on 내 PC, and on
 * an office PC in the 작업실 moved to 「내 클라우드」 there, as in {@link status}: an office PC sends nothing else,
 * whatever records it holds from when it was 내 PC.
 */
export const marks = Effect.fn("JabisuSyncSettings.marks")(function* (
  deps: Pick<Dependencies, "storage" | "account" | "sessions">,
) {
  const listening = yield* JabisuReceive.listening(deps)
  if (!listening) return { on: false, kept: [], held: [] } satisfies JabisuSyncRpc.Marks
  const accountID = listening.account.accountID
  const office = (yield* JabisuSync.pc(deps.storage))?.kind === "office"
  const moved = office ? yield* JabisuSync.rooms(deps.storage, accountID) : undefined
  const rooms = moved ? new Set(moved.map(JabisuSync.roomKey)) : undefined
  const records = yield* JabisuSync.records(deps.storage, accountID)
  const having = (...statuses: JabisuSync.KeptRecord["status"][]) =>
    records.flatMap((each) => (each.record && statuses.includes(each.record.status) ? [each.sessionID] : []))
  const held: string[] = []
  for (const sessionID of having("held")) {
    if (!rooms) {
      held.push(sessionID)
      continue
    }
    if (rooms.size === 0) break
    const session = yield* deps.sessions.get(sessionID as Session.ID).pipe(Effect.option)
    if (Option.isSome(session) && JabisuSync.within({ rooms }, session.value.location.directory)) held.push(sessionID)
  }
  return {
    on: true,
    kept: having("kept", "conflict"),
    held,
    office,
    rooms: moved ?? [],
  } satisfies JabisuSyncRpc.Marks
})

/** What the account keeps now; null when the server does not answer, which the page only leaves out. */
const vault = Effect.fn("JabisuSyncSettings.vault")(function* (
  deps: Pick<Dependencies, "http">,
  account: JabisuSync.Connected,
) {
  const response = yield* JabisuSync.request(deps.http, "GET", `${account.server}/v1/sync`, account.access).pipe(
    Effect.option,
  )
  const body = Option.flatMap(response, (reply) => (reply.status === 200 ? decodeVault(reply.body) : Option.none()))
  return Option.match(body, {
    onNone: () => null,
    onSome: (value) => ({ conversations: value.conversations, used: value.used_bytes, limit: value.limit_bytes }),
  })
})

/**
 * The conversations waiting for the person and the ones kept on this PC only, with their titles on this PC; on an
 * office PC (`moved` given), only those in the 작업실 moved to 「내 클라우드」 there.
 */
const listed = Effect.fn("JabisuSyncSettings.listed")(function* (
  deps: Pick<Dependencies, "storage" | "sessions">,
  accountID: string,
  moved?: readonly string[],
) {
  const rooms = moved ? new Set(moved.map(JabisuSync.roomKey)) : undefined
  const held: JabisuSyncRpc.Item[] = []
  const local: JabisuSyncRpc.Item[] = []
  for (const { sessionID, record } of yield* JabisuSync.records(deps.storage, accountID)) {
    if (!record) continue
    const into =
      record.status === "held" ? held : record.status === "kept" || record.status === "conflict" ? undefined : local
    if (!into) continue
    // A conversation deleted on this PC has nothing left to choose about.
    const session = yield* deps.sessions.get(sessionID as Session.ID).pipe(Effect.option)
    if (Option.isNone(session)) continue
    if (rooms && !JabisuSync.within({ rooms }, session.value.location.directory)) continue
    into.push({
      id: sessionID,
      title: session.value.title ?? "",
      updated: DateTime.toEpochMillis(session.value.time.updated),
      reasons:
        record.status === "too_big"
          ? ["size"]
          : record.status === "gone"
            ? ["gone", ...record.reasons]
            : record.reasons,
      upload: upload(record),
    })
  }
  const newest = (items: JabisuSyncRpc.Item[]) => items.sort((a, b) => b.updated - a.updated).slice(0, SHOWN)
  return { held: newest(held), local: newest(local) }
})

const OFF = "이 PC의 대화 연동이 꺼져 있어요. 먼저 켜 주세요."

/**
 * The person's answer for some conversations: the ones to keep on this PC go first, then the ones to send. Each is
 * done on its own; what could not be done is told after the rest was.
 */
export const choose = Effect.fn("JabisuSyncSettings.choose")(function* (
  deps: Dependencies,
  input: JabisuSyncRpc.Choice,
) {
  if (!(yield* JabisuSync.readiness(deps))) return yield* new SettingsError({ reason: OFF })
  const failed: string[] = []
  const each = [
    ...input.here.map((sessionID) => ({ sessionID, choice: "here" as const })),
    ...input.upload.map((sessionID) => ({ sessionID, choice: "upload" as const })),
  ]
  for (const one of each) {
    const done = yield* answer(deps, { ...one, confirmed: input.confirmed }).pipe(Effect.flip, Effect.option)
    if (Option.isNone(done)) continue
    // Keeping went off meanwhile: nothing after it can be done either.
    if (done.value.reason === OFF) return yield* done.value
    failed.push(done.value.reason)
  }
  if (failed.length === 1) return yield* new SettingsError({ reason: failed[0] ?? "" })
  if (failed.length > 1)
    return yield* new SettingsError({ reason: `대화 ${failed.length}개는 고른 대로 하지 못했어요. ${failed[0]}` })
  return yield* status(deps)
})

/**
 * 「올리기」 or 「그래도 올리기」: the reasons it showed no longer stop the conversation, and it goes up now, started
 * over on the server when the server removed it. 「이 PC에만」: it stays here, taken off the server if it was there.
 */
const answer = Effect.fn("JabisuSyncSettings.answer")(function* (
  deps: Dependencies,
  input: { readonly sessionID: string; readonly choice: "upload" | "here"; readonly confirmed: boolean },
) {
  yield* JabisuSync.lock.withPermit(
    Effect.gen(function* () {
      const ready = yield* JabisuSync.readiness(deps)
      if (!ready) return yield* new SettingsError({ reason: OFF })
      const accountID = ready.account.accountID
      const record = yield* JabisuSync.record(deps.storage, accountID, input.sessionID)
      if (!record || record.status === "kept" || record.status === "conflict")
        return yield* new SettingsError({ reason: "이미 처리된 대화예요. 화면을 새로 고쳐 주세요." })
      const key = JabisuSync.keys.kept(accountID, input.sessionID)
      const reasons = record.reasons.filter((reason) => reason !== JabisuSync.WIPED && reason !== JabisuSync.CHOSEN)

      if (input.choice === "here") {
        if (record.ids.length > 0 || record.rev > 0) {
          const url = `${ready.account.server}/v1/sync/conversations/${encodeURIComponent(input.sessionID)}`
          const removed = yield* JabisuSync.request(deps.http, "DELETE", url, ready.account.access).pipe(
            Effect.mapError(() => new SettingsError({ reason: "서버에 닿지 않아요. 잠시 뒤 다시 해 주세요." })),
          )
          if (removed.status !== 200 && removed.status !== 404 && removed.status !== 410)
            return yield* new SettingsError({ reason: "서버에 있는 대화를 지우지 못했어요. 잠시 뒤 다시 해 주세요." })
        }
        yield* deps.storage.set(key, {
          ...record,
          status: "local",
          reasons: [JabisuSync.CHOSEN, ...reasons],
          rev: 0,
          seq: 0,
          ids: [],
        } satisfies JabisuSync.KeptRecord)
        return
      }

      const may = upload(record)
      if (may === "no") return yield* new SettingsError({ reason: "이 대화는 올릴 수 없어요." })
      // It was waiting when the page showed it and has since been kept here for personal details: the page asks first.
      if (may === "confirm" && record.status !== "held" && !input.confirmed)
        return yield* new SettingsError({
          reason: "개인정보가 새로 보여서 이 PC에 두었어요. 「이 PC에만 있는 대화」에서 확인하고 골라 주세요.",
        })
      const fresh = record.status !== "held"
      yield* deps.storage.set(key, {
        ...record,
        status: "held",
        allowed: [...new Set([...(record.allowed ?? []), ...reasons])],
        ...(fresh ? { revive: true, rev: 0, seq: 0, ids: [] } : {}),
      } satisfies JabisuSync.KeptRecord)
      // The choice stays recorded when the upload fails: 「올리기」 again, or the next turn, sends it.
      yield* JabisuSync.keep(deps, input.sessionID).pipe(
        Effect.mapError(() => new SettingsError({ reason: "서버에 올리지 못했어요. 잠시 뒤 다시 해 주세요." })),
      )
      // The conversation is judged again as it is now: something the person has not seen yet stops it again.
      const after = (yield* JabisuSync.record(deps.storage, accountID, input.sessionID))?.status
      if (after === "held")
        return yield* new SettingsError({
          reason: "새로 여쭤볼 내용이 보여서 아직 올리지 않았어요. 「올릴지 물어볼 대화」에서 다시 골라 주세요.",
        })
      if (after === "local")
        return yield* new SettingsError({ reason: "올릴 수 없는 내용이 새로 보여서 이 PC에 두었어요." })
      if (after === "too_big") return yield* new SettingsError({ reason: "대화가 너무 커서 올릴 수 없어요." })
    }),
  )
})

/**
 * Turns keeping on for this PC, agreeing to the notice, or off; turning it off keeps what the server has. An office PC
 * keeps only the 작업실 moved there, so with none it is told to move one; with some, this starts them again after
 * everything was removed on the web.
 */
export const turn = Effect.fn("JabisuSyncSettings.turn")(function* (deps: Dependencies, on: boolean) {
  const account = yield* deps.account
  if (!account) return yield* new SettingsError({ reason: "자비수 계정에 먼저 연결해 주세요." })
  if (!on) {
    yield* JabisuSync.lock.withPermit(deps.storage.remove(JabisuSync.keys.consent(account.accountID)))
    return yield* status(deps)
  }
  const office = (yield* JabisuSync.pc(deps.storage))?.kind !== "home"
  if (office && (yield* JabisuSync.rooms(deps.storage, account.accountID)).length === 0)
    return yield* new SettingsError({
      reason: "사무실 PC는 고른 작업실만 올려요. 작업실 ⋯ 메뉴에서 「내 클라우드로 이동」을 눌러 주세요.",
    })
  const refused = yield* JabisuSync.lock
    .withPermit(JabisuSync.agree(deps, account))
    .pipe(Effect.mapError(() => new SettingsError({ reason: "서버에 닿지 않아요. 잠시 뒤 다시 해 주세요." })))
  if (refused?.type === "jabisu_sync_notice")
    return yield* new SettingsError({
      reason: "대화 연동 안내가 바뀌었어요. 자비수를 새 버전으로 업데이트한 뒤 다시 켜 주세요.",
    })
  if (refused) return yield* new SettingsError({ reason: `서버가 켜기를 받아 주지 않았어요 (${refused.status}).` })
  yield* deps.catchUp
  return yield* status(deps)
})

/**
 * How each given conversation of a 작업실 would go up, judged on this PC only and on exactly what would go up, for the
 * 「내 클라우드로 이동」 dialog. Nothing leaves this PC.
 */
export const look = Effect.fn("JabisuSyncSettings.look")(function* (deps: Dependencies, sessions: readonly string[]) {
  const account = yield* deps.account
  const items: JabisuSyncRpc.Looked[] = []
  for (const sessionID of sessions) {
    const session = yield* deps.sessions.get(sessionID as Session.ID).pipe(Effect.option)
    if (Option.isNone(session) || session.value.parentID) continue
    const info = session.value
    const title = info.title ?? ""
    const stored = account ? yield* JabisuSync.record(deps.storage, account.accountID, sessionID) : undefined
    if (stored?.status === "kept" || stored?.status === "conflict") {
      items.push({ id: sessionID, title, verdict: "kept", reasons: [], upload: "yes" })
      continue
    }
    // Already kept on this PC (the person chose 「이 PC에만」, it was removed on the web or on the server, or it is too
    // big): shown as it stands and never picked at first, so a move does not quietly send it again.
    if (stored && (stored.status === "local" || stored.status === "gone" || stored.status === "too_big")) {
      const never = stored.status === "too_big" || stored.reasons.some((reason) => JabisuSync.NEVER.has(reason))
      items.push({
        id: sessionID,
        title,
        verdict: "local",
        reasons: [...stored.reasons],
        upload: never ? "no" : "confirm",
      })
      continue
    }
    const examined = yield* JabisuSync.examine(deps, info)
    if (!examined) {
      items.push({ id: sessionID, title, verdict: "empty", reasons: [], upload: "yes" })
      continue
    }
    const { verdict, reasons } = examined.judged
    items.push({ id: sessionID, title, verdict, reasons: [...reasons], upload: uploadOf(examined.judged) })
  }
  return { items, notice: JabisuSync.NOTICE_TEXT }
})

/** Whether a conversation judged so may go up: at once, after the person confirms, or never. */
export function uploadOf(judged: JabisuSync.Verdict): JabisuSyncRpc.Upload {
  if (judged.reasons.some((reason) => JabisuSync.NEVER.has(reason))) return "no"
  return judged.verdict === "local" ? "confirm" : "yes"
}

const MOVE_OFFICE = "사무실 PC에서만 쓰는 기능이에요. 내 PC는 대화가 저절로 내 클라우드에 올라가요."

/**
 * 「내 클라우드로 이동」 on an office PC: after the person confirmed the dialog, keeping is turned on for the account
 * (agreeing to the notice), the 작업실 is recorded as moved, the conversations the person left out stay on this PC
 * only, and the chosen ones go up now. What is written in the 작업실 afterwards follows by itself (명상, 2026-12-14).
 * Each conversation is done on its own; what could not be done is told after the rest was.
 */
export const move = Effect.fn("JabisuSyncSettings.move")(function* (deps: Dependencies, input: JabisuSyncRpc.Move) {
  const account = yield* deps.account
  if (!account) return yield* new SettingsError({ reason: "자비수 계정에 먼저 연결해 주세요." })
  if ((yield* JabisuSync.pc(deps.storage))?.kind !== "office") return yield* new SettingsError({ reason: MOVE_OFFICE })
  if (!input.confirmed) return yield* new SettingsError({ reason: "안내를 확인했다고 체크해 주세요." })
  const refused = yield* JabisuSync.lock
    .withPermit(JabisuSync.agree(deps, account))
    .pipe(Effect.mapError(() => new SettingsError({ reason: "서버에 닿지 않아요. 잠시 뒤 다시 해 주세요." })))
  if (refused?.type === "jabisu_sync_notice")
    return yield* new SettingsError({
      reason: "대화 연동 안내가 바뀌었어요. 자비수를 새 버전으로 업데이트한 뒤 다시 해 주세요.",
    })
  if (refused) return yield* new SettingsError({ reason: `서버가 받아 주지 않았어요 (${refused.status}).` })
  // What the person left out is set aside before the folder counts as moved, under one permit, so a turn that ends
  // meanwhile cannot send one of them.
  yield* JabisuSync.lock.withPermit(
    Effect.gen(function* () {
      for (const sessionID of input.here) yield* stay(deps, account.accountID, sessionID).pipe(Effect.ignore)
      yield* JabisuSync.moveRoom(deps.storage, account.accountID, input.directory)
    }),
  )

  const failed: string[] = []
  for (const chosen of input.upload) {
    const done = yield* send(deps, account.accountID, chosen).pipe(Effect.flip, Effect.option)
    if (Option.isSome(done))
      failed.push(
        done.value instanceof SettingsError ? done.value.reason : "대화를 읽지 못했어요. 잠시 뒤 다시 해 주세요.",
      )
  }
  if (failed.length === 1) return yield* new SettingsError({ reason: failed[0] ?? "" })
  if (failed.length > 1)
    return yield* new SettingsError({ reason: `대화 ${failed.length}개는 옮기지 못했어요. ${failed[0]}` })
  return yield* marks(deps)
})

/** A conversation the person left out of a move stays on this PC only, as if they had chosen 「이 PC에만」. */
const stay = Effect.fn("JabisuSyncSettings.stay")(function* (deps: Dependencies, accountID: string, sessionID: string) {
  const record = yield* JabisuSync.record(deps.storage, accountID, sessionID)
  if (record?.status === "kept" || record?.status === "conflict") return
  const session = yield* deps.sessions.get(sessionID as Session.ID).pipe(Effect.option)
  if (Option.isNone(session)) return
  const base = record ?? { ...JabisuSync.EMPTY, title: session.value.title ?? "" }
  const reasons = base.reasons.filter((reason) => reason !== JabisuSync.CHOSEN)
  yield* deps.storage.set(JabisuSync.keys.kept(accountID, sessionID), {
    ...base,
    updated: DateTime.toEpochMillis(session.value.time.updated),
    status: "local",
    reasons: [JabisuSync.CHOSEN, ...reasons],
    rev: 0,
    seq: 0,
    ids: [],
  } satisfies JabisuSync.KeptRecord)
})

/**
 * A conversation the person chose in a move goes up now: what the dialog showed for it no longer stops it, except what
 * never leaves this PC. A reason that appeared since the dialog (the answer went on) waits for the person.
 */
const send = Effect.fn("JabisuSyncSettings.send")(function* (
  deps: Dependencies,
  accountID: string,
  chosen: { readonly id: string; readonly reasons: readonly string[] },
) {
  const sessionID = chosen.id
  const shown = new Set(chosen.reasons)
  yield* JabisuSync.lock.withPermit(
    Effect.gen(function* () {
      const session = yield* deps.sessions.get(sessionID as Session.ID).pipe(Effect.option)
      if (Option.isNone(session)) return
      const record = yield* JabisuSync.record(deps.storage, accountID, sessionID)
      if (record?.status === "kept" || record?.status === "conflict") return
      const examined = yield* JabisuSync.examine(deps, session.value)
      // Nothing answered yet: it goes by itself once it has.
      if (!examined) return
      if (uploadOf(examined.judged) === "no")
        return yield* new SettingsError({
          reason: "올릴 수 없는 내용(주민등록번호·카드 번호·비밀 키 등)이 있는 대화는 이 PC에 두었어요.",
        })
      const base = record ?? JabisuSync.EMPTY
      const fresh = record !== undefined && record.status !== "held"
      yield* deps.storage.set(JabisuSync.keys.kept(accountID, sessionID), {
        ...base,
        status: "held",
        reasons: [],
        allowed: [
          ...new Set([...(base.allowed ?? []), ...examined.judged.reasons.filter((reason) => shown.has(reason))]),
        ],
        ...(fresh ? { revive: true, rev: 0, seq: 0, ids: [] } : {}),
      } satisfies JabisuSync.KeptRecord)
      yield* JabisuSync.keep(deps, sessionID).pipe(
        Effect.mapError(() => new SettingsError({ reason: "서버에 올리지 못했어요. 잠시 뒤 다시 해 주세요." })),
      )
      const after = (yield* JabisuSync.record(deps.storage, accountID, sessionID))?.status
      if (after === "held")
        return yield* new SettingsError({
          reason:
            "새로 여쭤볼 내용이 보여서 아직 올리지 않았어요. 작업실 ⋯ 메뉴의 「내 클라우드로 이동」에서 다시 골라 주세요.",
        })
      if (after === "local")
        return yield* new SettingsError({
          reason:
            "개인정보가 새로 보여서 이 PC에 두었어요. 작업실 ⋯ 메뉴의 「내 클라우드로 이동」에서 확인하고 골라 주세요.",
        })
      if (after === "too_big") return yield* new SettingsError({ reason: "대화가 너무 커서 올릴 수 없어요." })
    }),
  )
})

/** Answers 「이 PC는 어떤 PC인가요?」 again; an office PC starts receiving at once and keeps nothing. */
export const kind = Effect.fn("JabisuSyncSettings.kind")(function* (deps: Dependencies, kind: JabisuSync.PcKind) {
  const account = yield* deps.account
  yield* JabisuSync.lock.withPermit(JabisuSync.answerKind(deps.storage, kind, account?.accountID))
  if (kind === "office") yield* deps.catchUp
  return yield* status(deps)
})
