export * as JabisuSyncRpc from "./jabisu-sync.js"

import { Schema } from "effect"
import { Rpc } from "./rpc.js"

// 대화 연동's settings (stage 3, 명상's decisions of 2026-12-08): what the 자비수 account plugin tells the app's
// 「설정 › 계정」 page, and what the person decides there. The plugin owns every record; the page only shows them and
// passes the person's choices back.

/**
 * Whether the person may still send a conversation that stays on this PC: `yes` at once, `confirm` after the page
 * asks (personal details such as a phone number), `no` never (a secret key, a resident or card number, or too large).
 */
export const Upload = Schema.Literals(["yes", "confirm", "no"])
export type Upload = typeof Upload.Type

/** One conversation the page lists. `reasons` are rule names, never the words that matched. */
export const Item = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** The conversation's last change, in epoch milliseconds. */
  updated: Schema.Number,
  reasons: Schema.Array(Schema.String),
  upload: Upload,
})
export type Item = typeof Item.Type

/** What the account keeps now, as the server counts it. */
export const Vault = Schema.Struct({
  conversations: Schema.Number,
  used: Schema.Number,
  limit: Schema.Number,
})
export type Vault = typeof Vault.Type

export const Status = Schema.Struct({
  /** A 자비수 account is connected. */
  connected: Schema.Boolean,
  /** The connected account's email, when the server gave one at sign-in. */
  email: Schema.NullOr(Schema.String),
  /** The answer to 「이 PC는 어떤 PC인가요?」, null before it was asked. */
  kind: Schema.NullOr(Schema.Literals(["home", "office"])),
  /** This PC keeps its new conversations and brings in other PCs' (내 PC after agreeing). */
  on: Schema.Boolean,
  /** Everything kept was removed on the web: keeping waits until the person agrees again on this PC. */
  stopped: Schema.Boolean,
  /**
   * Every conversation already on this PC was looked at since keeping was turned on; until then more may still come up
   * to ask about. True whenever keeping is not on.
   */
  scanned: Schema.Boolean,
  /** The notice the person agrees to when turning keeping on. */
  notice: Schema.String,
  /** The 작업실 folder where other PCs' conversations show when this PC has none of the same name. */
  folder: Schema.String,
  /** The account's 보관함, when the server answered. */
  vault: Schema.NullOr(Vault),
  /** The account's web page, where 「보관한 대화 모두 지우기」 is. */
  web: Schema.NullOr(Schema.String),
  /** Conversations waiting for the person's answer before they go up. */
  held: Schema.Array(Item),
  /** Conversations kept on this PC only. */
  local: Schema.Array(Item),
})
export type Status = typeof Status.Type

/**
 * Where this PC's conversations stand, for the marks and the 「전체 · 내 클라우드 · 이 PC만」 filter of the 작업실 list
 * (명상's decision, 2026-12-10). A conversation in neither list is on this PC only.
 */
export const Marks = Schema.Struct({
  /** This PC keeps or receives conversations for a connected account; the list tells them apart only then. */
  on: Schema.Boolean,
  /** Conversations the account keeps, which the person's other PCs show too. */
  kept: Schema.Array(Schema.String),
  /** Conversations waiting for the person's answer before they go up; on this PC only until then. */
  held: Schema.Array(Schema.String),
  /**
   * This is an office PC signed in to the account: its 작업실 stay on this PC until the person moves one to
   * 「내 클라우드」 (명상, 2026-12-14). Missing from plugins before 1.6.1.
   */
  office: Schema.optional(Schema.Boolean),
  /** The 작업실 folders moved to 「내 클라우드」 on this office PC, kept from then on. */
  rooms: Schema.optional(Schema.Array(Schema.String)),
})
export type Marks = typeof Marks.Type

/**
 * How one conversation of a 작업실 would go up, judged on this PC only, for the 「내 클라우드로 이동」 dialog:
 * `ok` may go, `ask` might hold something to check, `local` holds personal details (`upload` says whether it may
 * still go after the person confirms), `empty` has no answered question yet and goes once it has one, `kept` is in
 * 「내 클라우드」 already. `reasons` are rule names, never the words that matched.
 */
export const Looked = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  verdict: Schema.Literals(["ok", "ask", "local", "empty", "kept"]),
  reasons: Schema.Array(Schema.String),
  upload: Upload,
})
export type Looked = typeof Looked.Type

/**
 * Moving a 작업실 to 「내 클라우드」 on an office PC: the folder, the conversations to send now, the ones to keep on
 * this PC only, and that the person confirmed the dialog. Conversations written in the 작업실 afterwards follow by
 * themselves, judged as 내 PC judges its own.
 */
export const Move = Schema.Struct({
  directory: Schema.String,
  /** The conversations to send now, each with the reasons the dialog showed for it: only those are let through. */
  upload: Schema.Array(Schema.Struct({ id: Schema.String, reasons: Schema.Array(Schema.String) })),
  here: Schema.Array(Schema.String),
  confirmed: Schema.Boolean,
})
export type Move = typeof Move.Type

/** Who is signed in to the 자비수 account on this PC, for the account row of the 작업실 list. */
export const Who = Schema.Struct({
  /** A 자비수 account is connected. */
  connected: Schema.Boolean,
  /** Its email, when the server gave one at sign-in. */
  email: Schema.NullOr(Schema.String),
  /** The account's web page, null while signed out. */
  web: Schema.NullOr(Schema.String),
})
export type Who = typeof Who.Type

/**
 * The person's answer for some conversations at once: the ones to send and the ones to keep on this PC only.
 * `confirmed` says the page asked first, which a conversation kept here for personal details needs to go up.
 */
export const Choice = Schema.Struct({
  upload: Schema.Array(Schema.String),
  here: Schema.Array(Schema.String),
  confirmed: Schema.Boolean,
})
export type Choice = typeof Choice.Type

/** Why an action did not happen, in words the page shows. */
const errors = { refused: Schema.toStandardSchemaV1(Schema.Struct({})) }

const status = { output: Schema.toStandardSchemaV1(Status), errors }

export const Definition = Rpc.define({
  id: "jabisu.sync",
  methods: {
    status: { input: Schema.toStandardSchemaV1(Schema.Struct({})), ...status },
    /** Read often by the 작업실 list, so it asks the server nothing. */
    who: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(Who),
      errors,
    },
    /** Read often by the 작업실 list, so it asks the server nothing. */
    marks: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(Marks),
      errors,
    },
    /** The answer for the conversations waiting for it, or 「그래도 올리기」 for one kept on this PC. */
    choose: { input: Schema.toStandardSchemaV1(Choice), ...status },
    /** Turns keeping on (agreeing to `Status.notice`) or off on this PC. */
    turn: { input: Schema.toStandardSchemaV1(Schema.Struct({ on: Schema.Boolean })), ...status },
    /** How the given conversations of a 작업실 would go up, for the 「내 클라우드로 이동」 dialog; uploads nothing. */
    look: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ sessions: Schema.Array(Schema.String) })),
      // `notice` is what moving agrees to, as 「설정 › 계정」 shows it before keeping is turned on.
      output: Schema.toStandardSchemaV1(Schema.Struct({ items: Schema.Array(Looked), notice: Schema.String })),
      errors,
    },
    /** Moves a 작업실 to 「내 클라우드」 on an office PC, agreeing to `Status.notice`; answers the new marks. */
    move: { input: Schema.toStandardSchemaV1(Move), output: Schema.toStandardSchemaV1(Marks), errors },
    /** Answers 「이 PC는 어떤 PC인가요?」 again. */
    kind: { input: Schema.toStandardSchemaV1(Schema.Struct({ kind: Schema.Literals(["home", "office"]) })), ...status },
  },
  events: {},
})
