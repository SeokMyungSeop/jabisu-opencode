export * as JabisuSync from "./sync.js"

import { Clock, DateTime, Duration, Effect, Exit, Option, Schema, Scope, Semaphore, Stream } from "effect"
import type { StorageDomain } from "@opencode/plugin/effect/storage"
import type { Form } from "@opencode/schema/form"
import { HttpClient, HttpClientRequest } from "effect/http"
import { Bus } from "../../bus.js"
import { Session } from "../../session.js"
import { SessionEvent } from "../../session/event.js"
import { SessionMessage } from "../../session/message.js"
import path from "path"
import { Workroom } from "./workroom.js"

// 대화 연동 (명상's decisions, 2026-12-08; design: 대화_연동_설계.md next to the gateway): on a PC the person called
// 「내 PC」 and after they agreed to the notice, their conversations are kept in their 자비수 account so another PC can
// show them: the new ones as they go, and once after agreeing, the ones already on this PC (stage 4), except archived
// ones and, after everything kept was removed on the web, the ones from before keeping started again. Only the words
// go up (the questions, the answer text and the title); what the tools read or ran, the paths they were given, the
// model's reasoning and the engine's own summaries stay on this PC. The app judges every conversation here before
// anything leaves: one that clearly holds personal or secret data stays on this PC, and one that might (names with
// titles, many amounts, a pasted document, an attachment) waits for the person's answer in 「설정 › 계정」; until then it
// is not uploaded. An office PC uploads nothing of its own accord: only a 작업실 the person moved to 「내 클라우드」 there,
// after a confirm dialog, is kept from then on, the same way 내 PC keeps its conversations (명상, 2026-12-14).

/** The notice the person agrees to before conversations are kept; the server refuses a consent to any other one. */
// Version .3 (명상's decision, 2026-12-08): what this PC keeps for personal details may go up when the person picks it
// in a confirm dialog, except a secret key, a resident number or a card number (NEVER); the account terms say the same.
// Version .4 (stage 4): the conversations already on this PC are looked at too.
// Version .5 (명상, 2026-12-14, with 1.6.1): the place is called 「내 클라우드」, and an office PC keeps only the 작업실 the
// person moved there after a confirm dialog. The server takes .4 from apps that still show it.
export const NOTICE = "2026-12-14.5"
export const NOTICE_TEXT = [
  "켜면 자비수가 올려도 된다고 본 대화의 글(질문과 답, 대화 제목)을 「내 클라우드」(자비수 계정)에 보관해요. 다른 PC에서 보여 주기 위해서예요.",
  "· 이 PC에 이미 있던 대화도 같은 기준으로 살펴보고 올려요.",
  "· 사무실 PC는 저절로 올리지 않아요. 작업실의 「내 클라우드로 이동」을 눌러 확인 창에서 동의한 작업실만 올리고, 그 뒤 그 작업실에서 쓰는 대화는 같은 기준으로 살펴보고 따라 올려요.",
  "· 자비수가 읽은 파일의 내용, 명령 결과, 파일 경로, AI의 생각 과정은 올리지 않아요.",
  "· 주민등록번호, 전화번호, 주소, 계좌·카드 번호, 비밀 키 같은 것이 보이는 대화는 저절로 올리지 않고 이 PC에 둬요.",
  "· 그중 전화번호·주소·계좌 번호 같은 것은 확인 창에서 직접 고르신 때만 올려요. 비밀 키·주민등록번호·카드 번호는 골라도 올리지 않아요.",
  "· 올려도 될지 애매한 대화는 「설정 › 계정」에서 고르신 뒤에만 올려요.",
  "· 내 클라우드의 대화는 웹 「내 계정」에서 언제든 모두 지울 수 있어요.",
  `(대화 연동 안내 ${NOTICE} 판)`,
].join("\n")

// The server's limits (gateway README, 「대화 연동」): a larger message or conversation is refused, so it stays here.
const MESSAGE_LIMIT = 1024 * 1024
const CONVERSATION_LIMIT = 8 * 1024 * 1024
// An attachment above this keeps its conversation on this PC (design 3-3).
const ATTACHMENT_LIMIT = 10 * 1024 * 1024
// A pasted text this long reads as a document rather than a question.
const PASTED_DOCUMENT = 3000
const FETCH_TIMEOUT = Duration.seconds(15)
// How often conversations continued on another PC are looked for while the app runs.
const RECEIVE_EVERY = Duration.minutes(2)
// Conversations looked at when the app starts or the account connects, newest first.
const CATCH_UP = 50

export type PcKind = "home" | "office"

const PcRecord = Schema.Struct({
  kind: Schema.Literals(["home", "office"]),
  /** This PC as the server records it next to each conversation it keeps; random, never the PC's own name. */
  origin: Schema.String,
  at: Schema.Number,
})
type PcRecord = typeof PcRecord.Type

const ConsentRecord = Schema.Struct({ notice: Schema.String, at: Schema.Number })
type ConsentRecord = typeof ConsentRecord.Type

/**
 * Where one conversation stands: kept on the server (`kept`), waiting for the person's answer (`held`), on this PC
 * only because something clearly sensitive showed or everything kept was removed on the web (`local`, with the rule
 * names or {@link WIPED} as reasons), too large to keep (`too_big`), removed on the server by
 * the person (`gone`), or changed on another PC while this PC also wrote to it (`conflict`, settled by the next
 * receive, which moves this PC's part to a conversation of its own).
 */
const KeptRecord = Schema.Struct({
  status: Schema.Literals(["kept", "held", "local", "too_big", "gone", "conflict"]),
  /** Rule names that decided a `held` or `local` conversation; never the matched words. */
  reasons: Schema.Array(Schema.String),
  rev: Schema.Number,
  seq: Schema.Number,
  /** Messages on the server, in order. */
  ids: Schema.Array(Schema.String),
  title: Schema.String,
  /** The conversation's last change that was looked at, in epoch milliseconds. */
  updated: Schema.Number,
  /** Rule names the person let through in 「설정 › 계정」: a conversation showing only these goes up. */
  allowed: Schema.optional(Schema.Array(Schema.String)),
  /** The person asked to send a conversation the server no longer keeps: the next upload starts it over. */
  revive: Schema.optional(Schema.Boolean),
})
export type KeptRecord = typeof KeptRecord.Type

/** Why a conversation stays on this PC because the person chose 「이 PC에만」 in 「설정 › 계정」. */
export const CHOSEN = "chosen"
/**
 * What never leaves this PC, whatever the person chooses: a secret key, a resident or card number (명상, 2026-12-08),
 * and an attachment too large to keep.
 */
export const NEVER: ReadonlySet<string> = new Set(["secret", "resident-number", "card", "large-attachment"])

const Stamp = Schema.Struct({ at: Schema.Number })

const decodePc = Schema.decodeUnknownOption(PcRecord)
const decodeConsent = Schema.decodeUnknownOption(ConsentRecord)
const decodeKept = Schema.decodeUnknownOption(KeptRecord)
const decodeStamp = Schema.decodeUnknownOption(Stamp)
const encodeMessage = Schema.encodeSync(SessionMessage.Info)

export const keys = {
  pc: "pc",
  consent: (accountID: string) => `consent:${accountID}`,
  off: (accountID: string) => `off:${accountID}`,
  kept: (accountID: string, sessionID: string) => `kept:${accountID}:${sessionID}`,
  /** Where the list of changed conversations was read up to. */
  cursor: (accountID: string) => `cursor:${accountID}`,
  /** The server's count of 「보관한 대화 모두 지우기」 when this PC last listed: a new count means one happened since. */
  epoch: (accountID: string) => `epoch:${accountID}`,
  /** Conversations a receive had to leave for later, such as one answering at the time. */
  pending: (accountID: string) => `pending:${accountID}`,
  /** Which app process receives for the account now, and until when; another process waits its turn. */
  receiving: (accountID: string) => `receiving:${accountID}`,
  /**
   * When keeping started again after everything kept was removed on the web: a conversation started before then that
   * this PC holds no record of stays here. It outlasts turning keeping off and on, which the removal did not undo.
   */
  since: (accountID: string) => `since:${accountID}`,
  /** The agreement (its time) for which every conversation already on this PC was looked at. */
  scanned: (accountID: string) => `scanned:${accountID}`,
  /** 작업실 folders the person moved to 「내 클라우드」 on an office PC, as the 작업실 list named them. */
  rooms: (accountID: string) => `rooms:${accountID}`,
}

/**
 * One look at a time in this process, whichever folder's instance asks: an upload, a deletion and a receive that
 * rebuilds a conversation never touch the same conversation or its record at once.
 */
export const lock = Semaphore.makeUnsafe(1)

// ---------------------------------------------------------------------------------------------------------------------
// What goes up: the words only.

export type Piece = { readonly id: string; readonly data: unknown }
export type Attachment = { readonly mime: string; readonly bytes: number }
export type Text = {
  /** The reduced messages, encoded as the engine stores them, in the conversation's order. */
  readonly pieces: readonly Piece[]
  /** What the person wrote, as it goes up. */
  readonly questions: readonly string[]
  /** The answers' text, as it goes up. */
  readonly answers: readonly string[]
  /** What the person attached, which stays here; only its kind and size decide anything. */
  readonly attachments: readonly Attachment[]
}

/** A message the engine has finished writing; one still being written is left for the next look. */
export function settled(message: SessionMessage.Info) {
  if (message.type === "assistant") return message.time.completed !== undefined
  if (message.type === "shell" || message.type === "compaction") return message.status !== "running"
  return true
}

/**
 * The conversation as it may be kept: the person's questions without attachments or file paths, the answers' text
 * without reasoning, tool calls or provider data (the tools used are named in the message's metadata), the agent and
 * model switches and the turn ends. Everything else (system and synthetic messages, summaries, skills, shell runs,
 * folder switches) stays on this PC.
 */
export function textOnly(messages: readonly SessionMessage.Info[]): Text {
  const pieces: Piece[] = []
  const questions: string[] = []
  const answers: string[] = []
  const attachments: Attachment[] = []
  // Tools called in the steps since the last answer text; a step that only called tools leaves its names to the next.
  let tools = new Set<string>()
  for (const message of messages) {
    if (!settled(message)) continue
    if (message.type === "user") {
      tools = new Set()
      for (const file of message.files ?? []) attachments.push({ mime: file.mime, bytes: decodedBytes(file.data) })
    }
    if (message.type === "assistant") {
      for (const part of message.content) if (part.type === "tool") tools.add(part.name)
      // A message received from another PC names its tools in metadata, its calls having stayed there.
      for (const name of named(message.metadata)) tools.add(name)
    }
    const reduced = reduce(message, [...tools])
    if (!reduced) continue
    if (reduced.type === "assistant") tools = new Set()
    if (reduced.type === "user") questions.push(reduced.text)
    if (reduced.type === "assistant")
      for (const part of reduced.content) if (part.type === "text") answers.push(part.text)
    pieces.push({ id: reduced.id, data: encodeMessage(reduced) })
  }
  return { pieces, questions, answers, attachments }
}

function reduce(message: SessionMessage.Info, tools: readonly string[]): SessionMessage.Info | undefined {
  const base = { id: message.id, time: { created: message.time.created } }
  switch (message.type) {
    case "user":
      return { ...base, type: "user", text: withoutPaths(withoutFileMentions(message)) }
    case "assistant": {
      const content = message.content.flatMap((part) =>
        part.type === "text" && part.text.trim() ? [{ type: "text" as const, text: withoutPaths(part.text) }] : [],
      )
      // A step that only called tools has nothing to read on another PC.
      if (content.length === 0) return undefined
      return {
        ...base,
        type: "assistant",
        agent: message.agent,
        model: message.model,
        content,
        ...(message.finish === undefined ? {} : { finish: message.finish }),
        ...(tools.length > 0 ? { metadata: { jabisu: { tools } } } : {}),
        time: {
          created: message.time.created,
          ...(message.time.completed === undefined ? {} : { completed: message.time.completed }),
        },
      }
    }
    case "agent-switched":
      return {
        ...base,
        type: "agent-switched",
        agent: message.agent,
        ...(message.previous === undefined ? {} : { previous: message.previous }),
      }
    case "model-switched":
      return {
        ...base,
        type: "model-switched",
        model: message.model,
        ...(message.previous === undefined ? {} : { previous: message.previous }),
      }
    case "idle":
      return { ...base, type: "idle", outcome: message.outcome }
    default:
      return undefined
  }
}

/** The person's text with each attached file's mention reduced to the file's name. */
function withoutFileMentions(message: SessionMessage.User) {
  const mentions = (message.files ?? [])
    .flatMap((file) => (file.mention ? [{ ...file.mention, name: file.name }] : []))
    .filter((mention) => message.text.slice(mention.start, mention.end) === mention.text)
    .sort((a, b) => b.start - a.start)
  let text = message.text
  let before = Number.POSITIVE_INFINITY
  for (const mention of mentions) {
    // Overlapping mentions would cut each other; the later one is left to the path rule.
    if (mention.end > before) continue
    const name = lastSegment(mention.name ?? mention.text.replace(/^@/, ""))
    text = `${text.slice(0, mention.start)}@${name}${text.slice(mention.end)}`
    before = mention.start
  }
  return text
}

const Named = Schema.Struct({ jabisu: Schema.Struct({ tools: Schema.Array(Schema.String) }) })
const decodeNamed = Schema.decodeUnknownOption(Named)

/** The tools an answer received from another PC names in its metadata. */
function named(metadata: unknown): readonly string[] {
  return Option.match(decodeNamed(metadata), { onNone: () => [], onSome: (value) => value.jabisu.tools })
}

function lastSegment(value: string) {
  const parts = value.split(/[\\/]+/).filter(Boolean)
  return parts.at(-1) ?? value
}

// The folders of a path on this PC: a file URL, a drive or network share, or a home folder. Each folder must end in a
// separator, so the file's own name stays and the words after it are untouched. A folder name may hold spaces but not
// end in one before a separator, so the words between two paths on one line are never taken for a folder.
const FOLDERS = [
  /file:\/\/\/?(?:[^/\s]+\/)+/gi,
  /(?<![A-Za-z])[A-Za-z]:[\\/](?:(?:(?!\s[\\/])[^\\/:*?"<>|\r\n])+[\\/])+/g,
  /\\\\[^\\/\s]+\\(?:(?:(?!\s\\)[^\\/:*?"<>|\r\n])+\\)+/g,
  /(?<![\w.])\/(?:Users|home|root|mnt|Volumes)\/(?:(?:(?!\s\/)[^/\r\n])+\/)+/g,
]

/** The text with the folders of every local path taken out, leaving file names. */
export function withoutPaths(text: string) {
  return FOLDERS.reduce((result, pattern) => result.replace(pattern, ""), text)
}

function decodedBytes(base64: string) {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0
  return Math.floor((base64.length * 3) / 4) - padding
}

// ---------------------------------------------------------------------------------------------------------------------
// The judgement, made on this PC only and on exactly what would go up.

export type Verdict = {
  /** `local`: clearly sensitive, stays on this PC. `ask`: might be, waits for the person. `ok`: may be kept. */
  readonly verdict: "ok" | "ask" | "local"
  readonly reasons: readonly string[]
}

/** Where a rule looks: everything that goes up, only what the person wrote (with the title), or only the answers. */
type Rule = {
  readonly name: string
  readonly test: (text: string) => boolean
  readonly in?: "written" | "answers"
}

const any = (pattern: RegExp) => (text: string) => pattern.test(text)
const count = (pattern: RegExp, at: number) => (text: string) => (text.match(pattern)?.length ?? 0) >= at
const near = (keyword: RegExp, test: (text: string) => boolean) => (text: string) => keyword.test(text) && test(text)

const RRN = /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\s?[-–]\s?[1-8]\d{6}(?!\d)/
const RRN_BARE = /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[1-8]\d{6}(?!\d)/
const MOBILE = /(?<![\d-])01[016789][-. ]?\d{3,4}[-. ]?\d{4}(?![\d-])/
const LANDLINE = /(?<![\d-])0(?:2|[3-6][1-5]|70)[-.)]\s?\d{3,4}[-. ]\d{4}(?![\d-])/
const CARD = /(?<![\d-])(?:\d{4}[- ]){3}\d{4}(?![\d-])|(?<![\d-])3[47]\d{2}[- ]\d{6}[- ]\d{5}(?![\d-])/g
const ACCOUNT = /(?<![\d-])\d{2,6}-\d{2,6}-\d{2,7}(?:-\d{1,3})?(?![\d-])/g
const LICENSE =
  /(?<![\d-])(?:\d{2}|서울|부산|경기|강원|충북|충남|전북|전남|경북|경남|제주|대구|인천|광주|대전|울산)[- ]?\d{2}[- ]\d{6}[- ]\d{2}(?![\d-])/
const PASSPORT = /(?<![A-Za-z0-9])[MSRODG](?:\d{8}|\d{3}[A-Z]\d{4})(?![A-Za-z0-9])/
const UNIT = /\d+\s*동\s*\d+\s*호(?![가-힣])/
const SECRET = new RegExp(
  [
    /\bsk-(?:or-v1-|ant-|proj-)?[A-Za-z0-9_-]{20,}/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bgh[pousr]_[A-Za-z0-9]{30,}/,
    /\bgithub_pat_[A-Za-z0-9_]{30,}/,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
    /\bAIza[0-9A-Za-z_-]{35}\b/,
    /\bjb[ar]_[A-Za-z0-9_-]{16,}/,
    /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
    /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|비밀번호|암호)\s*[:=]\s*\S{4,}/i,
  ]
    .map((pattern) => pattern.source)
    .join("|"),
  "i",
)
const MARKER = /대외비|비공개|내부\s?결재|개인정보\s?포함|취급\s?주의/
const DOCUMENT_NUMBER = /[가-힣]{2,}(?:과|팀|국|실|담당관|센터|사업소|본부|단)-\d{2,6}(?!\d)/
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
const PERSON =
  /[가-힣]{2,4}\s?(?:주무관|사무관|서기관|부이사관|이사관|과장|팀장|국장|실장|계장|대리|주임|부장|차장|본부장|교수|원장|센터장|위원장)/g
const AMOUNT = /\d{1,3}(?:,\d{3})+\s*원|\d+(?:\.\d+)?\s*(?:만|억|천만|백만)\s*원/g
const DRAFT = [
  /수신자?\s*[:：]/,
  /붙임\s+\d?\.?\s*\S/,
  /\s끝\.\s*$/m,
  /(?:기안|결재|협조)자?\s*[:：]/,
  /시행\s+[가-힣]+-\d+/,
]

const LOCAL: readonly Rule[] = [
  { name: "resident-number", test: (text) => RRN.test(text) || RRN_BARE.test(text) },
  { name: "phone", test: (text) => MOBILE.test(text) || LANDLINE.test(text) },
  { name: "card", test: (text) => (text.match(CARD) ?? []).some((value) => luhn(value.replace(/\D/g, ""))) },
  {
    name: "account",
    test: near(/계좌|입금|송금|이체|예금주|은행/, (text) =>
      (text.match(ACCOUNT) ?? []).some((value) => value.replace(/\D/g, "").length >= 10),
    ),
  },
  { name: "license", test: any(LICENSE) },
  { name: "passport", test: near(/여권/, any(PASSPORT)) },
  { name: "address", test: any(UNIT) },
  { name: "secret", test: any(SECRET) },
  // A marking the person wrote, or one in the title, labels their material; in an answer it is as often advice
  // (「비공개 자료는 넣지 마세요」) as a quote, so there the person is asked instead.
  { name: "marker", test: any(MARKER), in: "written" },
  { name: "document-number", test: any(DOCUMENT_NUMBER) },
]

const ASK: readonly Rule[] = [
  { name: "email", test: any(EMAIL) },
  { name: "people", test: count(PERSON, 3) },
  { name: "amounts", test: count(AMOUNT, 5) },
  { name: "draft", test: (text) => DRAFT.filter((pattern) => pattern.test(text)).length >= 2 },
  { name: "marker-in-answer", test: any(MARKER), in: "answers" },
  { name: "pasted-document", test: (text) => text.length > PASTED_DOCUMENT, in: "written" },
]

/** Reasons that keep a conversation on this PC by themselves: sending one anyway needs the person's confirmation. */
export const PERSONAL: ReadonlySet<string> = new Set([...LOCAL.map((rule) => rule.name), "large-attachment"])

function luhn(digits: string) {
  let sum = 0
  for (let index = 0; index < digits.length; index++) {
    let digit = Number(digits[digits.length - 1 - index])
    if (index % 2 === 1) {
      digit *= 2
      if (digit > 9) digit -= 9
    }
    sum += digit
  }
  return digits.length >= 13 && sum % 10 === 0
}

/**
 * Whether a conversation may be kept, judged on its title and the words that would go up. What the person let through
 * in 「설정 › 계정」 (`allowed`) no longer stops it, except what never leaves this PC.
 */
export function classify(input: {
  readonly title?: string
  readonly text: Text
  readonly allowed?: ReadonlySet<string>
}): Verdict {
  const written = [input.title ?? "", ...input.text.questions]
  const texts = { written, answers: input.text.answers, all: [...written, ...input.text.answers] }
  const stops = (name: string) => NEVER.has(name) || !input.allowed?.has(name)
  const hit = (rules: readonly Rule[]) =>
    rules.filter((rule) => texts[rule.in ?? "all"].some((text) => rule.test(text))).map((rule) => rule.name)
  const local = hit(LOCAL)
  if (input.text.attachments.some((file) => file.bytes > ATTACHMENT_LIMIT)) local.push("large-attachment")
  const kept = local.filter(stops)
  if (kept.length > 0) return { verdict: "local", reasons: kept }
  const ask = hit(ASK)
  if (input.text.attachments.length > 0) ask.push("attachment")
  const asked = ask.filter(stops)
  if (asked.length > 0) return { verdict: "ask", reasons: asked }
  return { verdict: "ok", reasons: [] }
}

// ---------------------------------------------------------------------------------------------------------------------
// The PC kind and the consent, asked when the account is connected.

export const PC_FIELD = "pc"
export const SYNC_FIELD = "sync"

// Each question first says why it is asked (명상, 2026-12-08); the notice itself is unchanged, so its version stays.
const PC_WHY = [
  "왜 묻나요? 대화 연동을 켜면 대화를 자비수 계정에 보관해서 다른 PC에서도 이어 볼 수 있어요. 그런데 사무실 PC의 대화에는 업무 자료가 섞이기 쉬워요. 그래서 사무실 PC에서는 대화를 하나도 올리지 않으려고 먼저 여쭤봐요.",
  "이 PC에서 처음 한 번만 물어요.",
].join("\n")
const SYNC_WHY =
  "왜 묻나요? 대화를 자비수 서버에 보관하는 일이라, 켜기 전에 꼭 동의를 받아요. 켜지 않으면 대화는 이 PC에만 있어요."

/**
 * The questions the connect dialog asks first: the kind of PC (only until it was answered once on this PC) and, on 내
 * PC, whether to keep conversations, with the notice above the choices.
 */
export function form(known: PcKind | undefined): Form.Fields | undefined {
  const sync = {
    type: "string" as const,
    key: SYNC_FIELD,
    title: "대화 연동을 켤까요?",
    description: `${SYNC_WHY}\n\n${NOTICE_TEXT}`,
    required: true,
    options: [
      { label: "켜기", value: "on", description: "다른 PC에서도 이 PC의 대화를 볼 수 있어요." },
      { label: "나중에", value: "off", description: "이 PC의 대화는 올리지 않아요. 나중에 다시 켤 수 있어요." },
    ],
  }
  if (known === "office") return undefined
  if (known === "home") return [sync]
  return [
    {
      type: "string" as const,
      key: PC_FIELD,
      title: "이 PC는 어떤 PC인가요?",
      description: PC_WHY,
      required: true,
      options: [
        {
          label: "내 PC",
          value: "home",
          description: "민감한 내용이 없는 대화만 계정에 보관해요. 연동을 켤지는 다음 질문에서 정해요.",
        },
        {
          label: "사무실 PC",
          value: "office",
          description: "이 PC의 대화는 하나도 올리지 않아요. 다른 PC에서 보관한 대화를 보는 것은 돼요.",
        },
      ],
    },
    { ...sync, when: [{ key: PC_FIELD, op: "eq" as const, value: "home" }] },
  ]
}

export type Storage = Pick<StorageDomain, "get" | "set" | "remove" | "scan">

export const pc = Effect.fn("JabisuSync.pc")(function* (storage: Storage) {
  return Option.getOrUndefined(decodePc(yield* storage.get(keys.pc)))
})

/** The account this PC agreed to keep conversations for, and against which notice. */
export const consent = Effect.fn("JabisuSync.consent")(function* (storage: Storage, accountID: string) {
  return Option.getOrUndefined(decodeConsent(yield* storage.get(keys.consent(accountID))))
})

export type Connected = {
  readonly server: string
  readonly accountID: string
  readonly access: string
  /** The account's email as the server gave it at sign-in, for showing who is signed in. */
  readonly email?: string
}

/**
 * Records the answers once the account is connected: the PC kind, and on 내 PC the person's choice. Choosing 켜기 turns
 * keeping on at the server against this app's notice; the server refuses a notice it no longer shows, and keeping
 * then stays off. Nothing here fails the sign-in, which already succeeded.
 */
export const remember = Effect.fn("JabisuSync.remember")(function* (
  deps: { readonly http: HttpClient.HttpClient; readonly storage: Storage },
  answer: Readonly<Record<string, unknown>> | undefined,
  account: Connected,
) {
  const chosen = answer?.[PC_FIELD] === "home" || answer?.[PC_FIELD] === "office" ? answer[PC_FIELD] : undefined
  const kind = chosen ? yield* answerKind(deps.storage, chosen, account.accountID) : (yield* pc(deps.storage))?.kind
  if (!kind) return
  // An office PC is asked nothing more: what the person moved to 「내 클라우드」 there stays moved.
  if (kind === "office") return
  if (answer?.[SYNC_FIELD] === "off") return yield* deps.storage.remove(keys.consent(account.accountID))
  if (answer?.[SYNC_FIELD] !== "on") return
  const refused = yield* agree(deps, account)
  if (refused)
    yield* Effect.logWarning("the 자비수 account did not turn keeping conversations on", {
      status: refused.status,
      type: refused.type,
    })
})

/** Records the kind of this PC; a PC that becomes an office PC keeps nothing on its own, so its agreement goes. */
export const answerKind = Effect.fn("JabisuSync.answerKind")(function* (
  storage: Storage,
  kind: PcKind,
  accountID: string | undefined,
) {
  const previous = yield* pc(storage)
  if (kind !== previous?.kind)
    yield* storage.set(keys.pc, {
      kind,
      origin: previous?.origin ?? crypto.randomUUID(),
      at: yield* Clock.currentTimeMillis,
    })
  // A change between 내 PC and an office PC asks again: turning 내 PC into an office PC stops what it kept on its own,
  // and turning an office PC into 내 PC must not start keeping the whole PC on the strength of one 작업실 moved there.
  // What was moved is forgotten either way. Answering the same kind again keeps everything going.
  if (accountID !== undefined && kind !== previous?.kind && (kind === "office" || previous?.kind === "office")) {
    yield* storage.remove(keys.consent(accountID))
    yield* storage.remove(keys.rooms(accountID))
  }
  return kind
})

/**
 * Turns keeping on at the server against this app's notice and records the agreement on this PC; the refusal, when
 * the server refused (a notice it no longer shows, say).
 */
export const agree = Effect.fn("JabisuSync.agree")(function* (
  deps: { readonly http: HttpClient.HttpClient; readonly storage: Storage },
  account: Connected,
) {
  const response = yield* request(deps.http, "POST", `${account.server}/v1/sync/on`, account.access, { notice: NOTICE })
  if (response.status !== 200) return { status: response.status, type: errorType(response.body) }
  // Agreeing again, as when signing in again, keeps the first agreement's time, for which this PC's conversations
  // were already looked at. After everything kept was removed on the web, keeping starts over from now: what was on
  // this PC then stays here (명상, 2026-12-08).
  const now = yield* Clock.currentTimeMillis
  const agreed = yield* consent(deps.storage, account.accountID)
  const wiped = (yield* deps.storage.get(keys.off(account.accountID))) !== undefined
  if (wiped) yield* deps.storage.set(keys.since(account.accountID), { at: now })
  yield* deps.storage.set(keys.consent(account.accountID), { notice: NOTICE, at: wiped ? now : (agreed?.at ?? now) })
  yield* deps.storage.remove(keys.off(account.accountID))
  return undefined
})

// ---------------------------------------------------------------------------------------------------------------------
// Keeping: every finished turn, rename and deletion in this folder, and once when the app starts or the account
// connects.

export type Dependencies = {
  readonly http: HttpClient.HttpClient
  readonly storage: Storage
  readonly bus: Bus.Interface
  readonly sessions: Session.Interface
  /** The folder this plugin instance serves, whose conversations are looked at when the app starts. */
  readonly location: Session.Info["location"]
  /** The connected account with a fresh token, or undefined when signed out. */
  readonly account: Effect.Effect<Connected | undefined>
  /** The person's home folder, under which the 작업실 folder is. */
  readonly home: string
  /** Brings in what other PCs kept since the last look; run under {@link lock}. */
  readonly receive?: Effect.Effect<void, unknown>
}

export const start = Effect.fn("JabisuSync.start")(function* (deps: Dependencies) {
  const scope = yield* Scope.Scope
  const waiting = new Set<string>()

  const schedule = (sessionID: string, removed = false) => {
    if (!removed && waiting.has(sessionID)) return Effect.void
    if (!removed) waiting.add(sessionID)
    return lock
      .withPermit(
        Effect.suspend(() => {
          waiting.delete(sessionID)
          return removed ? forget(deps, sessionID) : keep(deps, sessionID)
        }),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("failed to keep a conversation in the 자비수 account", { cause }),
        ),
        Effect.forkIn(scope, { startImmediately: true }),
        Effect.asVoid,
      )
  }

  const receive = deps.receive
  const received = receive
    ? lock
        .withPermit(receive)
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("failed to bring in conversations kept from another PC", { cause }),
          ),
        )
    : Effect.void

  const catchUp = Effect.fn("JabisuSync.catchUp")(function* () {
    // An office PC receives too, without uploading; the receive itself knows who may.
    yield* received
    const ready = yield* readiness(deps)
    if (!ready) return
    // An office PC looks only in the 작업실 moved to 「내 클라우드」, whose conversations the move itself sent.
    if (ready.rooms) {
      if (!within(ready, deps.location.directory)) return
    }
    // Once after agreeing, every conversation already on 내 PC, whichever folder it is in; one look at a time in
    // this process, which the other folders' instances leave to it.
    else if (!(yield* scanned(deps.storage, ready)))
      return yield* scanning.withPermitsIfAvailable(1)(scan(deps)).pipe(Effect.asVoid)
    const listed = yield* deps.sessions
      .list({ directory: deps.location.directory, parentID: null, order: "desc", limit: CATCH_UP })
      .pipe(Effect.orElseSucceed(() => ({ data: [] as Session.Info[] })))
    for (const session of listed.data) if (yield* due(deps.storage, ready, session)) yield* schedule(session.id)
  })

  // Another PC's continuations arrive while the app runs; every folder's instance asks, and the receive itself makes
  // sure one look runs at a time and not more often than it should.
  if (receive) yield* Effect.sleep(RECEIVE_EVERY).pipe(Effect.andThen(received), Effect.forever, Effect.forkScoped)

  yield* deps.bus
    .subscribe([
      SessionEvent.Execution.Succeeded,
      SessionEvent.Execution.Failed,
      SessionEvent.Execution.Interrupted,
      SessionEvent.Renamed,
    ])
    .pipe(
      Stream.runForEach((event) => schedule(event.data.sessionID)),
      Effect.forkScoped({ startImmediately: true }),
    )
  yield* deps.bus.subscribe(SessionEvent.Deleted).pipe(
    Stream.runForEach((event) => schedule(event.data.sessionID, true)),
    Effect.forkScoped({ startImmediately: true }),
  )
  return { catchUp: () => catchUp().pipe(Effect.catchCause(() => Effect.void)) }
})

export type Ready = {
  readonly account: Connected
  readonly consent: ConsentRecord
  readonly origin: string
  /** See {@link keys.since}; 0 when everything kept was never removed. */
  readonly since: number
  /**
   * On an office PC, the 작업실 moved to 「내 클라우드」 there ({@link roomKey}s): only their conversations are kept.
   * Undefined on 내 PC, which keeps every folder's.
   */
  readonly rooms?: ReadonlySet<string>
}

/**
 * Keeping runs on 내 PC, and on an office PC for the 작업실 moved to 「내 클라우드」 there, for an account this PC agreed
 * for and the server has not turned off since.
 */
export const readiness = Effect.fn("JabisuSync.readiness")(function* (deps: Pick<Dependencies, "storage" | "account">) {
  const kind = yield* pc(deps.storage)
  if (kind?.kind !== "home" && kind?.kind !== "office") return undefined
  const account = yield* deps.account
  if (!account) return undefined
  const agreed = yield* consent(deps.storage, account.accountID)
  if (!agreed) return undefined
  if ((yield* deps.storage.get(keys.off(account.accountID))) !== undefined) return undefined
  const moved =
    kind.kind === "office" ? new Set((yield* rooms(deps.storage, account.accountID)).map(roomKey)) : undefined
  if (moved && moved.size === 0) return undefined
  const since = Option.getOrUndefined(decodeStamp(yield* deps.storage.get(keys.since(account.accountID))))?.at ?? 0
  return { account, consent: agreed, origin: kind.origin, since, ...(moved ? { rooms: moved } : {}) } satisfies Ready
})

/** A folder as the moved 작업실 are compared: resolved, and on Windows in any letter case. */
export function roomKey(directory: string) {
  const resolved = path.resolve(directory)
  return process.platform === "win32" ? resolved.toLowerCase() : resolved
}

/**
 * Whether a folder is kept: always on 내 PC; on an office PC only when it is itself a moved 작업실. A folder inside a
 * moved one is a 작업실 of its own whose conversations the dialog did not show, so it waits for its own move.
 */
export function within(ready: Pick<Ready, "rooms">, directory: string) {
  return !ready.rooms || ready.rooms.has(roomKey(directory))
}

const decodeRooms = Schema.decodeUnknownOption(Schema.Array(Schema.String))

/** The 작업실 folders moved to 「내 클라우드」 on this PC for the account, as the list named them. */
export const rooms = Effect.fn("JabisuSync.rooms")(function* (storage: Storage, accountID: string) {
  return Option.getOrElse(decodeRooms(yield* storage.get(keys.rooms(accountID))), (): readonly string[] => [])
})

/** Records a 작업실 moved to 「내 클라우드」 on this PC; one already moved stays as it is. */
export const moveRoom = Effect.fn("JabisuSync.moveRoom")(function* (
  storage: Storage,
  accountID: string,
  directory: string,
) {
  const moved = yield* rooms(storage, accountID)
  const key = roomKey(directory)
  if (moved.some((each) => roomKey(each) === key)) return
  yield* storage.set(keys.rooms(accountID), [...moved, directory])
})

/**
 * Whether a conversation this PC holds no record of may be looked at: not one the person archived, nor one started
 * before keeping started again after everything kept was removed on the web.
 */
const open = (info: Session.Info, ready: Ready) =>
  info.time.archived === undefined && DateTime.toEpochMillis(info.time.created) >= ready.since

/** Whether a conversation needs a look: it changed since the last one, or it was never looked at and may be. */
const due = Effect.fn("JabisuSync.due")(function* (storage: Storage, ready: Ready, info: Session.Info) {
  const kept = yield* record(storage, ready.account.accountID, info.id)
  if (!kept) return open(info, ready)
  return kept.updated < DateTime.toEpochMillis(info.time.updated)
})

/** Whether every conversation already on this PC was looked at for this agreement. */
export const scanned = Effect.fn("JabisuSync.scanned")(function* (storage: Storage, ready: Ready) {
  const stamp = Option.getOrUndefined(decodeStamp(yield* storage.get(keys.scanned(ready.account.accountID))))
  return stamp?.at === ready.consent.at
})

/** Conversations one listing reads while looking at the ones already on this PC. */
const SCAN_PAGE = 100
/** Failed uploads in a row after which that look stops until the app starts again. */
const SCAN_FAILURES = 3
/** One look at the conversations already on this PC at a time in this process. */
const scanning = Semaphore.makeUnsafe(1)

/**
 * Looks at every conversation already on this PC, newest first and whichever folder it is in, one at a time under
 * {@link lock}, then records that it did for this agreement; it looks again when the agreement changed meanwhile
 * (turned off and on) and stops when keeping does. A failed upload leaves the look unfinished, so the next start
 * looks again, passing quickly over what was already looked at.
 */
export const scan = Effect.fn("JabisuSync.scan")(function* (
  deps: Pick<Dependencies, "http" | "storage" | "sessions" | "account" | "home">,
) {
  while (true) {
    const ready = yield* readiness(deps)
    // An office PC never looks through all its conversations: the move to 「내 클라우드」 sends a 작업실's own.
    if (!ready || ready.rooms || (yield* scanned(deps.storage, ready))) return
    let cursor: Session.ListCursor | undefined
    let failed = 0
    let finished = true
    while (true) {
      const page = yield* deps.sessions
        .list(
          cursor === undefined
            ? { parentID: null, archived: false, order: "desc", limit: SCAN_PAGE }
            : { cursor, limit: SCAN_PAGE },
        )
        .pipe(Effect.option)
      if (Option.isNone(page) || !(yield* readiness(deps))) return
      for (const info of page.value.data) {
        if (!(yield* due(deps.storage, ready, info))) continue
        const looked = yield* lock.withPermit(keep(deps, info.id)).pipe(Effect.exit)
        if (Exit.isSuccess(looked)) {
          failed = 0
          continue
        }
        finished = false
        failed += 1
        yield* Effect.logWarning("failed to keep a conversation already on this PC", { cause: looked.cause })
        if (failed >= SCAN_FAILURES) return
      }
      cursor = page.value.cursor.next
      if (page.value.data.length < SCAN_PAGE || cursor === undefined) break
    }
    if (!finished) return
    yield* deps.storage.set(keys.scanned(ready.account.accountID), { at: ready.consent.at })
  }
})

export const record = Effect.fn("JabisuSync.record")(function* (
  storage: Storage,
  accountID: string,
  sessionID: string,
) {
  return Option.getOrUndefined(decodeKept(yield* storage.get(keys.kept(accountID, sessionID))))
})

/** Why a conversation that was kept stays on this PC only: everything kept was removed on the web. */
export const WIPED = "wiped"

/**
 * Keeping was turned off on the web, which removes everything kept (「보관한 대화 모두 지우기」), whether this PC heard
 * it then or learns it later from a new {@link keys.epoch}: this PC stops uploading until the person agrees again,
 * and the conversations on this PC stay here, on this PC only, even once keeping is on again (명상, 2026-12-08).
 * What this PC knew of the server's copies no longer matches anything there.
 */
export const stopped = Effect.fn("JabisuSync.stopped")(function* (storage: Storage, accountID: string) {
  const now = yield* Clock.currentTimeMillis
  yield* storage.set(keys.off(accountID), { at: now })
  yield* storage.remove(keys.cursor(accountID))
  yield* storage.remove(keys.pending(accountID))
  yield* storage.remove(keys.epoch(accountID))
  for (const { sessionID, record: kept } of yield* records(storage, accountID)) {
    // Ones this PC already keeps to itself say why; the rest were on the server, or waited to go there.
    if (kept && (kept.status === "local" || kept.status === "too_big" || kept.status === "gone")) continue
    yield* storage.set(keys.kept(accountID, sessionID), {
      ...(kept ?? { title: "", updated: now }),
      status: "local",
      reasons: [WIPED],
      rev: 0,
      seq: 0,
      ids: [],
      revive: false,
    } satisfies KeptRecord)
  }
})

/** Every conversation this PC keeps a record of for the account; undefined where a record is unreadable. */
export const records = Effect.fn("JabisuSync.records")(function* (storage: Storage, accountID: string) {
  const prefix = keys.kept(accountID, "")
  const found: { readonly sessionID: string; readonly record: KeptRecord | undefined }[] = []
  let after: string | undefined
  while (true) {
    const page = yield* storage.scan({ prefix, ...(after === undefined ? {} : { after }) })
    for (const entry of page.entries)
      found.push({
        sessionID: entry.key.slice(prefix.length),
        record: Option.getOrUndefined(decodeKept(entry.value)),
      })
    if (page.next === undefined || page.entries.length === 0) break
    after = page.next
  }
  return found
})

export const EMPTY: KeptRecord = { status: "held", reasons: [], rev: 0, seq: 0, ids: [], title: "", updated: 0 }

/**
 * What would go up of a conversation and how it is judged, on this PC only; undefined until a question has its
 * answer, when there is nothing to keep yet, not even the title, which a conversation can be given before its first
 * question. What the person let through (`allowed`) no longer stops it, except what never leaves this PC.
 */
export const examine = Effect.fn("JabisuSync.examine")(function* (
  deps: Pick<Dependencies, "sessions" | "home">,
  info: Session.Info,
  allowed: ReadonlySet<string> = new Set(),
) {
  const messages = yield* deps.sessions.messages({ sessionID: info.id, order: "asc" })
  const text = textOnly(messages)
  if (text.questions.length === 0 || text.answers.length === 0) return undefined
  const title = withoutPaths(info.title ?? "")
  // A 작업실's name lets another PC put the conversation in its 작업실 of the same name; it is judged with the title.
  const room = Workroom.owned({ home: deps.home }, info.location.directory)
    ? path.basename(info.location.directory)
    : undefined
  const judged = classify({
    title: room
      ? `${title}
${room}`
      : title,
    text,
    allowed,
  })
  return { text, title, room, judged }
})

/** Looks at one conversation and brings the server in line with what may be kept of it. */
export const keep = Effect.fn("JabisuSync.keep")(function* (
  deps: Pick<Dependencies, "http" | "storage" | "sessions" | "account" | "home">,
  sessionID: string,
) {
  const ready = yield* readiness(deps)
  if (!ready) return
  const session = yield* deps.sessions.get(sessionID as Session.ID).pipe(Effect.option)
  if (Option.isNone(session)) return
  const info = session.value
  // Sub-agent runs belong to their parent's conversation. Which folder's instance looks is the bus's to decide: it
  // delivers a conversation's events only to the instance of the folder that owns it.
  if (info.parentID) return
  // An office PC keeps only what is in a 작업실 moved to 「내 클라우드」.
  if (!within(ready, info.location.directory)) return
  // A conversation looked at before goes on being looked at; another one only when it may be.
  const stored = yield* record(deps.storage, ready.account.accountID, sessionID)
  if (!stored && !open(info, ready)) return

  const key = keys.kept(ready.account.accountID, sessionID)
  const previous = stored ?? EMPTY
  const updated = DateTime.toEpochMillis(info.time.updated)
  const save = (next: Partial<KeptRecord>) => deps.storage.set(key, { ...previous, updated, ...next })
  // Once something clearly sensitive showed, or the person removed it on the server, it stays here.
  if (previous.status === "local" || previous.status === "gone" || previous.status === "too_big") return yield* save({})

  const examined = yield* examine(deps, info, new Set(previous.allowed ?? []))
  if (!examined) return
  const { text, title, room, judged } = examined
  const url = `${ready.account.server}/v1/sync/conversations/${encodeURIComponent(sessionID)}`

  if (judged.verdict === "local") {
    if (previous.ids.length > 0 || previous.rev > 0) {
      const removed = yield* request(deps.http, "DELETE", url, ready.account.access)
      if (removed.status !== 200 && removed.status !== 404 && removed.status !== 410)
        return yield* Effect.fail(new Error(`the server kept the conversation (${removed.status})`))
    }
    return yield* save({ status: "local", reasons: judged.reasons, rev: 0, seq: 0, ids: [] })
  }
  // Until the person answers, an uncertain conversation is not uploaded, nor is anything added to one kept before.
  if (judged.verdict === "ask") return yield* save({ status: "held", reasons: judged.reasons })

  const sizes = text.pieces.map((piece) => Buffer.byteLength(JSON.stringify(piece.data)))
  if (sizes.some((size) => size > MESSAGE_LIMIT) || sizes.reduce((a, b) => a + b, 0) > CONVERSATION_LIMIT)
    return yield* save({ status: "too_big", reasons: ["size"] })

  // A conversation the person sends again after the server removed it starts there anew, under the same ID.
  const revive = previous.revive === true
  const base = revive ? { rev: 0, seq: 0, ids: [] } : previous
  const known = new Set(base.ids)
  const current = new Set(text.pieces.map((piece) => piece.id))
  const fresh = text.pieces.filter((piece) => !known.has(piece.id))
  const removed = base.ids.filter((id) => !current.has(id))
  if (previous.status === "kept" && fresh.length === 0 && removed.length === 0 && previous.title === title)
    return yield* save({})

  const body = (from: { readonly rev: number; readonly seq: number }, pieces: readonly Piece[]) => ({
    base_rev: from.rev,
    after_seq: from.seq,
    title,
    updated_at: updated,
    origin: ready.origin,
    info: {
      format: "jabisu-text-1",
      created: DateTime.toEpochMillis(info.time.created),
      ...(info.agent === undefined ? {} : { agent: info.agent }),
      ...(info.model === undefined ? {} : { model: info.model }),
      ...(room === undefined ? {} : { room }),
    },
    messages: pieces,
    removed,
    ...(revive ? { revive: true } : {}),
  })
  let response = yield* request(deps.http, "PUT", url, ready.account.access, body(base, fresh))
  if (response.status === 409 && errorType(response.body) === "jabisu_sync_conflict") {
    // An earlier upload may have reached the server while its answer was lost: when everything the server has that
    // this PC did not record is this conversation's own, the server's version is this PC's and the upload resumes.
    const detail = conflict(response.body)
    // The server's revisions only grow: one behind what this PC recorded means everything kept was removed on the web
    // since, which this PC has not heard yet. What is here stays here.
    if (detail && detail.rev < base.rev) return yield* stopped(deps.storage, ready.account.accountID)
    const news = detail?.news
    const own = news !== undefined && !news.more && news.messages.every((each) => current.has(each.id))
    if (!detail || !own) return yield* save({ status: "conflict", reasons: ["changed-elsewhere"] })
    const landed = new Set(news.messages.map((each) => each.id))
    const rest = fresh.filter((piece) => !landed.has(piece.id))
    response = yield* request(deps.http, "PUT", url, ready.account.access, body(detail, rest))
  }
  const type = errorType(response.body)
  if (response.status === 200) {
    const saved = decodeSaved(response.body)
    if (Option.isNone(saved)) return yield* Effect.fail(new Error("the server's answer was not understood"))
    // New messages land after the ones already kept, so the server now holds exactly what would go up, in order.
    const ids = text.pieces.map((piece) => piece.id)
    const { rev, seq } = saved.value
    return yield* save({ status: "kept", reasons: [], rev, seq, ids, title, revive: false })
  }
  if (response.status === 409 && type === "jabisu_sync_off")
    return yield* stopped(deps.storage, ready.account.accountID)
  if (response.status === 409) return yield* save({ status: "conflict", reasons: ["changed-elsewhere"] })
  if (response.status === 410) return yield* save({ status: "gone", reasons: [], rev: 0, seq: 0, ids: [] })
  if (response.status === 413) return yield* save({ status: "too_big", reasons: ["size"] })
  // Full (507), signed out (401) or the server away: nothing is recorded, so the next look tries again.
  return yield* Effect.fail(new Error(`the server did not keep the conversation (${response.status} ${type ?? ""})`))
})

/** A conversation deleted on this PC is deleted from the account too, if it was kept there. */
export const forget = Effect.fn("JabisuSync.forget")(function* (
  deps: Pick<Dependencies, "http" | "storage" | "sessions" | "account">,
  sessionID: string,
) {
  const account = yield* deps.account
  if (!account) return
  // A receive rebuilds a conversation by deleting it and bringing it back under the same ID: that is no deletion.
  if (Option.isSome(yield* deps.sessions.get(sessionID as Session.ID).pipe(Effect.option))) return
  const previous = yield* record(deps.storage, account.accountID, sessionID)
  if (!previous) return
  if (previous.ids.length > 0 || previous.rev > 0) {
    const url = `${account.server}/v1/sync/conversations/${encodeURIComponent(sessionID)}`
    const removed = yield* request(deps.http, "DELETE", url, account.access)
    if (removed.status !== 200 && removed.status !== 404 && removed.status !== 410)
      return yield* Effect.fail(new Error(`the server kept the deleted conversation (${removed.status})`))
  }
  yield* deps.storage.remove(keys.kept(account.accountID, sessionID))
})

// ---------------------------------------------------------------------------------------------------------------------

type Reply = { readonly status: number; readonly body: unknown }

export function request(
  http: HttpClient.HttpClient,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  token: string,
  body?: unknown,
): Effect.Effect<Reply, unknown> {
  const base = HttpClientRequest.make(method)(url).pipe(
    HttpClientRequest.acceptJson,
    HttpClientRequest.bearerToken(token),
  )
  return HttpClient.withScope(http)
    .execute(body === undefined ? base : HttpClientRequest.bodyJsonUnsafe(base, body))
    .pipe(
      Effect.flatMap((response) =>
        response.json.pipe(
          Effect.orElseSucceed(() => undefined),
          Effect.map((json): Reply => ({ status: response.status, body: json })),
        ),
      ),
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: FETCH_TIMEOUT,
        orElse: () => Effect.fail(new Error("자비수 계정 서버가 답하지 않아요")),
      }),
    )
}

const Refusal = Schema.Struct({ error: Schema.Struct({ type: Schema.optional(Schema.String) }) })
const decodeRefusal = Schema.decodeUnknownOption(Refusal)

export function errorType(body: unknown) {
  return Option.getOrUndefined(decodeRefusal(body))?.error.type
}

const Conflict = Schema.Struct({
  error: Schema.Struct({
    jabisu: Schema.Struct({
      rev: Schema.Number,
      seq: Schema.Number,
      news: Schema.optional(
        Schema.Struct({
          messages: Schema.Array(Schema.Struct({ id: Schema.String })),
          more: Schema.optional(Schema.Boolean),
        }),
      ),
    }),
  }),
})
const decodeConflict = Schema.decodeUnknownOption(Conflict)

function conflict(body: unknown) {
  return Option.getOrUndefined(decodeConflict(body))?.error.jabisu
}

const decodeSaved = Schema.decodeUnknownOption(Schema.Struct({ rev: Schema.Number, seq: Schema.Number }))
