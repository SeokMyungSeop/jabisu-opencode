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
})
export type Marks = typeof Marks.Type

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
    /** Answers 「이 PC는 어떤 PC인가요?」 again. */
    kind: { input: Schema.toStandardSchemaV1(Schema.Struct({ kind: Schema.Literals(["home", "office"]) })), ...status },
  },
  events: {},
})
