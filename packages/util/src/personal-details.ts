// What a person would not want to leave this PC by accident, found in plain text by its shape, for two readers with
// opposite needs. 대화 연동 keeps such conversations here and promises that some kinds never leave, so it takes every value
// that could be one (`hasPersonal`). The composer asks before a message goes to an AI company, and a question about what
// is plainly something else teaches people to click it away, so it leaves those out (`personalDetails`). Exceptions belong
// to the second alone: write them as `harmless`, never into a shape.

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
// 「010-1234-5678」, 「010 - 1234 - 5678」 and 「+82 10-1234-5678」.
const MOBILE =
  /(?<![\d-])(?:\+82[-.\s]?(?:\(0\)|0)?|0)1[016789](?:\s?[-–.]\s?|\s)?\d{3,4}(?:\s?[-–.]\s?|\s)?\d{4}(?![\d-])/
const LANDLINE = /(?<![\d-])0(?:2|[3-6][1-5]|70)[-.)]\s?\d{3,4}[-. ]\d{4}(?![\d-])/
const CARD = /(?<![\d-])(?:\d{4}[- \xa0]){3}\d{4}(?![\d-])|(?<![\d-])3[47]\d{2}[- \xa0]\d{6}[- \xa0]\d{5}(?![\d-])/g
// Sixteen digits in a row are often a serial number.
const CARD_JOINED = /(?<![\d-])[3-69]\d{15}(?![\d-])/
const ACCOUNT = /(?<![\d-])\d{2,6}-\d{2,6}-\d{2,7}(?:-\d{1,3})?(?![\d-])/g
const LICENSE =
  /(?<![\d-])(?:\d{2}|서울|부산|경기|강원|충북|충남|전북|전남|경북|경남|제주|대구|인천|광주|대전|울산)[- ]?\d{2}[- ]\d{6}[- ]\d{2}(?![\d-])/
const PASSPORT = /(?<![A-Za-z0-9])[MSRODG](?:\d{8}|\d{3}[A-Z]\d{4})(?![A-Za-z0-9])/
// 「1203호로」 and 「1203호에」 are the same home; 「2호선」 and 「3호기」 are something else. The number
// is looked at from its start only, or a long run of digits would be read again from each of them.
const UNIT = /(?<!\d)\d+\s*동\s*\d+\s*호(?![선기차관점텔봉수])/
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
    /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]{0,20000}?-----END [A-Z ]*PRIVATE KEY-----)?/,
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
    // A value given after its type in code, 「password: string = "hunter2"」, then any other.
    /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token)[\"']?\s*\??:[\w\s|&<>[\].]{0,200}=\s*\S{4,}/i,
    /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|비밀번호|암호)[\"']?\s*[:=]\s*\S{4,}/i,
    // 「비번」 is a day off as well.
    /(?:비번|패스워드)\s*[:=]\s*(?=\S*[0-9A-Za-z])\S{4,}/,
  ]
    .map((pattern) => pattern.source)
    .join("|"),
  "i",
)

/** Whether a text speaks of something. A long table asks this for each of its values, so the answer is kept. */
type About = (words: RegExp) => boolean

const aboutText = (text: string): About => {
  const known = new Map<RegExp, boolean>()

  return (words) => {
    const answer = known.get(words) ?? words.test(text)
    known.set(words, answer)

    return answer
  }
}

const RESIDENT = /주민(?:등록)?\s*번호|주민등록|주민\s*[:：]/
const CARD_NUMBER = /(?:카드|card)\s*(?:번호|number|no\b|[:：]|\d)|신용\s?카드|체크\s?카드/i
const BUSINESS = /사업자/
const DRIVING = /면허/

type Rule = {
  readonly shapes: readonly RegExp[]
  /** What the text must speak of. */
  readonly near?: RegExp
  /** What a value must pass, in its text, to be one at all. */
  readonly real?: (value: string, about: About) => boolean
  /** What looks like one and plainly is not. */
  readonly harmless?: (value: string, about: About, before: string) => boolean
}

const RULES: Record<PersonalKind, Rule> = {
  "resident-number": {
    shapes: [RRN, RRN_BARE, RRN_SPACED],
    real: (value, about) => !/^\d+\s\d+$/.test(value) || about(RESIDENT),
  },
  phone: {
    shapes: [MOBILE, LANDLINE],
    // 「0.0171428571」
    harmless: (value, _, before) => /^\d+$/.test(value) && /(?<!\d)0\.$/.test(before),
  },
  card: {
    shapes: [CARD, CARD_JOINED],
    real: (value, about) => luhn(value.replace(/\D/g, "")) && (/\D/.test(value) || about(CARD_NUMBER)),
  },
  account: {
    shapes: [ACCOUNT],
    near: /계좌|입금|송금|이체|예금주|은행/,
    real: (value) => value.replace(/\D/g, "").length >= 10,
    // 「123-45-67890」 beside 「사업자」 is a business number, which is public.
    harmless: (value, about) => /^\d{3}-\d{2}-\d{5}$/.test(value) && about(BUSINESS),
  },
  license: {
    shapes: [LICENSE],
    // 「2026-000123-01」 is a contract or document number unless the text is about a licence.
    harmless: (value, about) => /^\d{4}/.test(value) && !about(DRIVING),
  },
  passport: { shapes: [PASSPORT], near: /여권/ },
  address: { shapes: [UNIT] },
  secret: {
    shapes: [SECRET],
    // A type or an empty value in code, such as `password: string;`.
    harmless: (value) => /[:=]\s*(?:string|undefined|null|boolean|true|false)[;,)}\]]*$/.test(value),
  },
}

function* matches(kind: PersonalKind, text: string, about: About): Generator<PersonalDetail> {
  const { shapes, near, real } = RULES[kind]

  if (near && !about(near)) return

  for (const shape of shapes) {
    const search = new RegExp(shape.source, `${shape.flags.replace("g", "")}g`)

    for (let match = search.exec(text); match; match = search.exec(text)) {
      const value = match[0]

      // A value already covered over is no detail any more. What is none may hide the start of one: a year before a card.
      if ((real && !real(value, about)) || covered(value, kind) === value) search.lastIndex = match.index + 1
      else yield { kind, start: match.index, end: match.index + value.length }
    }
  }
}

/** Whether a text holds anything that could be a detail of this kind, for 대화 연동. */
export const hasPersonal = (kind: PersonalKind, text: string) => !matches(kind, text, aboutText(text)).next().done

/** Every detail in a text worth covering, in reading order and never overlapping. */
export function personalDetails(text: string): PersonalDetail[] {
  const found: PersonalDetail[] = []
  const taken = new Uint8Array(text.length)
  const about = aboutText(text)

  for (const kind of PERSONAL_KINDS)
    for (const detail of matches(kind, text, about)) {
      if (taken.subarray(detail.start, detail.end).includes(1)) continue
      const before = text.slice(Math.max(0, detail.start - 3), detail.start)
      if (RULES[kind].harmless?.(text.slice(detail.start, detail.end), about, before)) continue
      taken.fill(1, detail.start, detail.end)
      found.push(detail)
    }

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
  const details = personalDetails(text)

  return details
    .map(
      ({ kind, start, end }, index) =>
        text.slice(details[index - 1]?.end ?? 0, start) + covered(text.slice(start, end), kind),
    )
    .concat(text.slice(details.at(-1)?.end ?? 0))
    .join("")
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
