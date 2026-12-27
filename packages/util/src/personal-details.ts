// What a person would not want to leave this PC by accident, found in plain text by its shape. 대화 연동 keeps such
// conversations here with these rules, and the composer uses them to ask before a message goes to an AI company. A rule
// that finds less lets something leave: 대화 연동 promises that some kinds never do, so narrow one only by what its value
// or its text says, never by the spaces and signs around it.

/** The details found, in the order they are looked for; a later rule leaves what an earlier one took. */
export const PERSONAL_KINDS = [
  "resident-number",
  "phone",
  "card",
  "license",
  "account",
  "passport",
  "address",
  "secret",
] as const

export type PersonalKind = (typeof PERSONAL_KINDS)[number]

export type PersonalDetail = { readonly kind: PersonalKind; readonly start: number; readonly end: number }

const RRN = /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\s?[-–—]\s?[1-8]\d{6}(?!\d)/
// A date before an amount looks the same: 「261227 1500000」.
const RRN_SPACED = /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\s[1-8]\d{6}(?!\d)/
const RRN_BARE = /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[1-8]\d{6}(?!\d)/
// 「010-1234-5678」, 「010 - 1234 - 5678」 and 「+82 10-1234-5678」, but no decimal such as 0.0171428571.
const MOBILE =
  /(?<!(?<!\d)0\.|[\d-])(?:\+82[-.\s]?(?:\(0\)|0)?|0)1[016789](?:\s?[-–.]\s?|\s)?\d{3,4}(?:\s?[-–.]\s?|\s)?\d{4}(?![\d-])/
const LANDLINE = /(?<![\d-])0(?:2|[3-6][1-5]|70)[-.)]\s?\d{3,4}[-. ]\d{4}(?![\d-])/
const CARD = /(?<![\d-])(?:\d{4}[- \xa0]){3}\d{4}(?![\d-])|(?<![\d-])3[47]\d{2}[- \xa0]\d{6}[- \xa0]\d{5}(?![\d-])/g
// Sixteen digits in a row are often a serial number.
const CARD_JOINED = /(?<![\d-])[3-69]\d{15}(?![\d-])/
const ACCOUNT = /(?<![\d-])\d{2,6}-\d{2,6}-\d{2,7}(?:-\d{1,3})?(?![\d-])/g
const LICENSE =
  /(?<![\d-])(?:\d{2}|서울|부산|경기|강원|충북|충남|전북|전남|경북|경남|제주|대구|인천|광주|대전|울산)[- ]?\d{2}[- ]\d{6}[- ]\d{2}(?![\d-])/
const PASSPORT = /(?<![A-Za-z0-9])[MSRODG](?:\d{8}|\d{3}[A-Z]\d{4})(?![A-Za-z0-9])/
// 「1203호로」 and 「1203호에」 are the same home; 「2호선」 and 「3호기」 are something else.
const UNIT = /\d+\s*동\s*\d+\s*호(?![선기차관점텔봉수])/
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
    /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----)?/,
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
    // A type or an empty value in code, such as `password: string;`, is no password.
    /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|비밀번호|암호)\s*[:=]\s*(?!(?:string|undefined|null|boolean|true|false)(?:[;,)}\s]|$))\S{4,}/i,
    // 「비번」 is a day off as well.
    /(?:비번|패스워드)\s*[:=]\s*(?=\S*[0-9A-Za-z])\S{4,}/,
  ]
    .map((pattern) => pattern.source)
    .join("|"),
  "i",
)

/** Where a detail may be, what must be near it, and what its value must pass in its text. */
const RULES: Record<
  PersonalKind,
  {
    readonly shapes: readonly RegExp[]
    readonly near?: RegExp
    readonly real?: (value: string, text: string) => boolean
  }
> = {
  "resident-number": {
    shapes: [RRN, RRN_BARE, RRN_SPACED],
    real: (value, text) => !/^\d+\s\d+$/.test(value) || /주민/.test(text),
  },
  phone: { shapes: [MOBILE, LANDLINE] },
  card: {
    shapes: [CARD, CARD_JOINED],
    real: (value, text) => luhn(value.replace(/\D/g, "")) && (/\D/.test(value) || /카드|card|visa/i.test(text)),
  },
  account: {
    shapes: [ACCOUNT],
    near: /계좌|입금|송금|이체|예금주|은행/,
    // 「123-45-67890」 beside 「사업자」 is a business number, which is public.
    real: (value, text) =>
      value.replace(/\D/g, "").length >= 10 && !(/^\d{3}-\d{2}-\d{5}$/.test(value) && /사업자/.test(text)),
  },
  // 「2026-000123-01」 is a contract or document number unless the text is about a licence.
  license: { shapes: [LICENSE], real: (value, text) => !/^\d{4}/.test(value) || /면허/.test(text) },
  passport: { shapes: [PASSPORT], near: /여권/ },
  address: { shapes: [UNIT] },
  secret: { shapes: [SECRET] },
}

function* matches(kind: PersonalKind, text: string): Generator<PersonalDetail> {
  const { shapes, near, real } = RULES[kind]

  if (near && !near.test(text)) return

  for (const shape of shapes)
    for (const match of text.matchAll(new RegExp(shape.source, `${shape.flags.replace("g", "")}g`))) {
      // A value already covered over is no detail any more.
      if ((real && !real(match[0], text)) || covered(match[0], kind) === match[0]) continue
      yield { kind, start: match.index, end: match.index + match[0].length }
    }
}

/** Whether a text holds a detail of this kind. */
export const hasPersonal = (kind: PersonalKind, text: string) => !matches(kind, text).next().done

/** Every detail in a text, in reading order and never overlapping. */
export function personalDetails(text: string): PersonalDetail[] {
  const found: PersonalDetail[] = []

  for (const kind of PERSONAL_KINDS)
    for (const detail of matches(kind, text))
      if (!found.some((other) => detail.start < other.end && other.start < detail.end)) found.push(detail)

  return found.sort((a, b) => a.start - b.start)
}

/**
 * Whether a detail is worth stopping a message for: a landline alone is not, since every 공문 carries its office's. It is
 * still covered along with the rest.
 */
export const stops = (text: string, detail: PersonalDetail) =>
  detail.kind !== "phone" || !LANDLINE.test(text.slice(detail.start, detail.end))

/** One detail's text with its value covered; separators and the word naming it stay, and so does its length. */
function covered(value: string, kind: PersonalKind) {
  if (kind !== "secret") return value.replace(/[0-9A-Za-z]/g, "○")
  const named = /^[^:=\s]*\s*[:=]\s*/.exec(value)?.[0] ?? ""

  return named + value.slice(named.length).replace(/\S/g, "○")
}

/**
 * The text with every detail covered by 「○」, as public documents do; stars would turn into bold type in an answer that
 * repeats them. Its length stays, so positions in it still hold.
 */
export function coverPersonal(text: string) {
  return personalDetails(text)
    .toReversed()
    .reduce(
      (result, { kind, start, end }) =>
        result.slice(0, start) + covered(result.slice(start, end), kind) + result.slice(end),
      text,
    )
}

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
