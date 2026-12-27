export * as WorkDuties from "./duties.js"

import path from "path"
import type { WorkDatabase } from "./database-types.js"
import { WorkIndex } from "./index.js"

// 「업무 카드」 (stage 2 of the work assistant, agreed 2026-10-26): what the files on this PC say about each duty in the
// profile, and which subjects keep coming up that no duty names (회색지대). Names, dates and counts only, from the index;
// whether a file belongs to a duty is a guess the person confirms.

export type DutyKind = "main" | "cover" | "related"

export interface Duty {
  readonly kind: DutyKind
  readonly name: string
  /** The projects written under it. */
  readonly parts: readonly string[]
}

const SECTIONS: readonly { readonly title: RegExp; readonly kind: DutyKind }[] = [
  { title: /^주업무/, kind: "main" },
  { title: /^대행/, kind: "cover" },
  { title: /^관련 업무/, kind: "related" },
]

// 「(2026-09-01~)」 after a duty, and the lines a new profile starts with.
const PERIOD = /\s*\(\s*\d{4}[^)]*\)\s*$/
const EMPTY = /^\((?:아직 없음|확인 필요)|^</

// People write the list as they are used to in a 공문 or a memo: 「1. 」 over 「가. 」, 「□」 over 「○」 over 「-」.
const ITEM = /^(\s*)(?:([-*ㅇo]|\d{1,2}[.)]|[가-하][.)]|\((?:\d{1,2}|[가-하])\))\s+|([□■○●◦▪•·∙‣①-⑳])\s*)(.+)$/
const MARKS = [
  /^[□■]/,
  /^\d+\./,
  /^[가-하]\./,
  /^\d+\)/,
  /^[가-하]\)/,
  /^\(\d/,
  /^\([가-하]/,
  /^[①-⑳]/,
  /^[○●◦ㅇo]/,
  /^[-*•▪‣]/,
  /^[·∙]/,
]
const sort = (mark: string) => MARKS.findIndex((marks) => marks.test(mark))

/** The duties written in the profile, in its order; past duties and notes are left out. */
export function parse(profile: string): Duty[] {
  const duties: { kind: DutyKind; name: string; parts: string[] }[] = []
  let kind: DutyKind | undefined
  // How the section's first item is written, which its other duties follow; an item further in, or with another sort of
  // mark, is a project of the one above.
  let top: { readonly indent: number; readonly sort: number } | undefined
  // The projects of the item above; those under a line left out are left out with it.
  let parts: string[] = []

  for (const line of profile.replaceAll("\t", "    ").split(/\r?\n/)) {
    const heading = /^##\s+(.+)$/.exec(line)?.[1]

    if (heading) {
      kind = SECTIONS.find((section) => section.title.test(heading.trim()))?.kind
      top = undefined
      continue
    }

    const item = ITEM.exec(line)

    if (!kind || !item) continue
    const name = item[4]!.replace(PERIOD, "").trim()

    if (!name || EMPTY.test(name)) continue

    const at = { indent: item[1]!.length, sort: sort((item[2] ?? item[3])!) }

    if (top && at.indent >= top.indent && (at.indent >= top.indent + 2 || at.sort !== top.sort)) {
      parts.push(name)
      continue
    }

    top = at
    parts = []

    if (kind !== "cover" || !/^나를 대신/.test(name))
      duties.push({ kind, name: name.replace(/^내가 대신하는 업무:\s*/, ""), parts })
  }

  return duties
}

// Words every office file has, which say nothing about whose work it is.
const COMMON = new Set(
  (
    "업무 관리 지원 추진 운영 사업 계획 관련 협조 총괄 기타 대행 담당 자료 보고 회의 결과 안내 제출 요청 문서 파일 최종 최종본 수정 수정본 사본 붙임 첨부 " +
    "양식 서식 서류 검토 신청 신청서 현황 목록 명단 참고 별첨 통보 알림 공문 보고서 계획서 계획안 결과보고 결과보고서 회의록 회의자료 스크린샷 카카오톡 작성 " +
    "변경 제안 제안서 내용 기준 공고 공고문 조사 점검 실적 예산 정산 상반기 하반기 분기 과장 팀장 주무관 행정 보도자료 홍보 발표 발표자료 교육 시험 연습"
  ).split(" "),
)

/** The words of a name that tell it apart, longest first. */
export function core(name: string) {
  return [...new Set(name.split(/[^0-9A-Za-z가-힣]+/))]
    .filter((word) => word.length >= 2 && !COMMON.has(word) && !/^\d+[년월일차]?$/.test(word))
    .toSorted((a, b) => b.length - a.length)
}

// Words that only frame a duty's name; what is left of 「예산 관리」 is common, yet all there is to look for.
const FRAME = new Set("업무 관리 지원 추진 운영 사업 계획 관련 협조 총괄 기타 대행 담당".split(" "))

/** The words to look a duty up by: those that tell it apart or, without any, what its name is about. */
function sought(name: string) {
  const telling = core(name)

  return telling.length > 0
    ? telling
    : name.split(/[^0-9A-Za-z가-힣]+/).filter((word) => word.length >= 2 && !FRAME.has(word))
}

/** What a duty and the projects under it are called; one covered for another starts with that person's seat. */
const names = (duty: Duty) => [duty.kind === "cover" ? duty.name.replace(/^[^—]*—\s*/, "") : duty.name, ...duty.parts]

export interface Trace {
  readonly duty: Duty
  readonly files: readonly WorkIndex.Hit[]
  /** Whether there are more files than were looked at. */
  readonly more: boolean
}

const LOOK = 60

/** The files whose names or text have a duty's words, newest first; `own` are 자비수's notes, which name every duty. */
export function trace(db: WorkDatabase, duty: Duty, own: (file: string) => boolean = () => false): Trace {
  const found = new Map<string, WorkIndex.Hit>()
  let more = false

  for (const name of names(duty)) {
    const words = sought(name)
    // Two telling words together, or the one that tells most when no file has both.
    const tries = words.length > 1 ? [words.slice(0, 2), words.slice(0, 1)] : [words]

    for (const attempt of tries) {
      if (attempt.length === 0) break
      const all = WorkIndex.search(db, { words: attempt, where: "all", limit: LOOK })
      const hits = all.filter((hit) => !own(hit.path))

      if (all.length === LOOK) more = true

      for (const hit of hits) if (!found.has(hit.path)) found.set(hit.path, hit)

      if (hits.length > 0) break
    }
  }

  return { duty, files: [...found.values()].toSorted((a, b) => b.modified - a.modified), more }
}

export interface Subject {
  readonly word: string
  readonly files: readonly WorkIndex.Hit[]
}

const RECENT = 90 * 24 * 60 * 60 * 1000
const SUBJECTS = 8

/** Words that name at least three recent documents and no duty: work that may have come to the person unannounced. */
export function unclaimed(db: WorkDatabase, duties: readonly Duty[], now: number): Subject[] {
  const claimed = duties.flatMap((duty) => names(duty).flatMap(core))
  const recent = WorkIndex.search(db, {
    words: [],
    where: "all",
    extensions: [...WorkIndex.DOCUMENTS],
    since: now - RECENT,
    limit: 2_000,
  })
  const subjects = new Map<string, WorkIndex.Hit[]>()

  for (const hit of recent)
    for (const word of core(path.parse(hit.name).name)) {
      if (!/^[가-힣]{3,}$/.test(word) || claimed.some((other) => other.includes(word) || word.includes(other))) continue
      subjects.set(word, [...(subjects.get(word) ?? []), hit])
    }

  return [...subjects]
    .map(([word, files]) => ({ word, files }))
    .filter((subject) => subject.files.length >= 3)
    .toSorted((a, b) => b.files.length - a.files.length || a.word.localeCompare(b.word, "ko"))
    .slice(0, SUBJECTS)
}

export interface Repeat {
  readonly name: string
  readonly months: readonly string[]
}

const month = (at: number) => {
  const date = new Date(at)

  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`
}

/** Documents that come back: the same name but for its numbers, in two months or more. */
export function repeats(files: readonly WorkIndex.Hit[]): Repeat[] {
  const same = new Map<string, Set<string>>()

  for (const file of files) {
    const name = path
      .parse(file.name)
      .name.replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
      .replace(/\d+\s*(?:년도?|월|일|분기|차|주차?|호)?/g, " ")
      .replace(/최종본?|수정본?|사본|복사본/g, " ")
      .replace(/[\s_.,·-]+/g, " ")
      .trim()

    if (name.length < 2) continue
    same.set(name, (same.get(name) ?? new Set()).add(month(file.modified)))
  }

  return [...same]
    .filter(([, months]) => months.size >= 2)
    .map(([name, months]) => ({ name, months: [...months].toSorted() }))
    .toSorted((a, b) => b.months.length - a.months.length)
    .slice(0, 10)
}
