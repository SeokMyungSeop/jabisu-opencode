import { expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "fs"
import path from "path"
import { freeOpen } from "@opencode/util/jabisu-free"
import { dict as ui } from "@opencode/ui/i18n/ko"
import { roots } from "@opencode/util/global-roots"
import { dict } from "@/runtime/i18n/ko"
import { jabisuKorean } from "@/runtime/i18n/jabisu-ko"
import { pageLabels } from "./pages"
import { clientSettings } from "./search-catalog"

// 자비수's manual leads people to a page of the settings and to what is on it. It once sent them to the wrong page for
// the color of the screen, and the AI told everyone who asked the same.
const root = path.resolve(import.meta.dirname, "../../../..")
const read = (file: string) => readFileSync(path.join(root, file), "utf8").replaceAll("\r\n", "\n")
/** What the screen says, which 자비수 words its own way in places; the manual once gave a name only OpenCode has. */
const shown: Record<string, string> = jabisuKorean({ ...dict, ...ui })
const said = (key: string) => shown[key] ?? key

/** A way into the settings of 자비수, not of Windows, up to the next one or the end of the line. */
const PLACE = /(?<!윈도우 |Windows |환경 )설정 (?:→|›) (.*?)(?=(?<!윈도우 |Windows |환경 )설정 (?:→|›)|$)/g

/** What stands on each page, by the page's name: its own rows, and those an extension puts there. */
const pages = () => {
  const found = new Map<string, Set<string>>(Object.values(pageLabels).map((key) => [said(key), new Set<string>()]))
  for (const entry of clientSettings)
    for (const key of [entry.label, entry.section]) if (key) found.get(said(pageLabels[entry.tab]))!.add(said(key))
  // Its switch is listed only in 자비수's own build, and what may be added stands on tabs of a page.
  found.get("환경 설정")!.add(said("jabisu.personal.setting.title"))
  found.get("확장")!.add(said("command.category.mcp"))
  // The account has a page of its own, which its extension makes.
  found.set("계정", new Set())
  const extensions = "packages/gui-extensions/src"
  for (const entry of readdirSync(path.join(root, extensions), { withFileTypes: true })) {
    const setup = `${extensions}/${entry.name}/renderer.tsx`
    if (!entry.isDirectory() || !existsSync(path.join(root, setup))) continue
    if (!/ctx\.add\(SettingsPage, \{\s*id: "[^"]*",\s*page: "general"/.test(read(setup))) continue
    for (const [, words] of read(`${extensions}/${entry.name}/i18n/ko.ts`).matchAll(/:\s*"((?:[^"\\]|\\.)*)"/g))
      found.get("환경 설정")!.add(words)
  }
  return found
}

const folder = "packages/core/src/plugin/jabisu/skills/jabisu-guide"
const files = [...readdirSync(path.join(root, folder)).map((file) => `${folder}/${file}`), "README.md"]

test("the manual names places in the settings that are there", () => {
  const found = pages()
  const wrong: string[] = []
  let places = 0

  for (const file of files)
    for (const line of read(file).replaceAll("*", "").split("\n"))
      for (const [whole, rest] of line.matchAll(PLACE)) {
        places++
        const [page, row] = rest.split(/ (?:→|›) /).map((part) => part.replace(/^「/, ""))
        const name = [...found.keys()].filter((key) => page.startsWith(key)).toSorted((a, b) => b.length - a.length)[0]
        if (!name) wrong.push(`${path.basename(file)}: ${whole.slice(0, 60)}`)
        // What comes after a page that ends there is a sentence of its own, such as `설정 → 알림에서 …`.
        const next = page.length > name?.length + 4 || row === undefined ? undefined : row
        const quoted = /^[^「→]{0,6}「([^」]+)」/.exec(page.slice(name?.length ?? 0))?.[1]
        for (const place of [next, quoted])
          if (
            name &&
            name !== "계정" &&
            place &&
            ![...found.get(name)!].some((words) => words.length > 1 && place.startsWith(words))
          )
            wrong.push(`${path.basename(file)}: ${name} → ${place.slice(0, 40)}`)
      }

  expect(wrong).toEqual([])
  expect(places).toBeGreaterThan(40)
})

// One who gives a PC away follows this, and what it left out would stay there with the person's keys and conversations.
test("the manual names every place that keeps something of the person", () => {
  const guide = read(`${folder}/SKILL.md`)
  const given = guide.slice(guide.indexOf("PC를 반납하거나 남에게 줄 때"), guide.indexOf("대화 기록이 어디 있나"))
  const app = /io\.github\.seokmyungseop\.jabisu/.exec(read("packages/desktop/resources/windows/installer.nsh"))![0]
  for (const place of [
    "share\\opencode",
    ".config\\opencode",
    "state\\opencode",
    `%APPDATA%\\${app}`,
    "자비수 작업실",
    "자비수 업무",
    "자비수 집현전",
    "자비수 오류 캡처",
  ])
    expect(given).toContain(place)
  // Every folder the engine keeps things in, of which the one with the transcripts was forgotten.
  const names: Record<string, string> = {
    data: "%USERPROFILE%\\.local\\share\\opencode",
    cache: "%USERPROFILE%\\.cache\\opencode",
    config: "%USERPROFILE%\\.config\\opencode",
    state: "%USERPROFILE%\\.local\\state\\opencode",
    tmp: "%TEMP%\\opencode",
  }
  for (const root of Object.keys(roots("opencode"))) expect(given).toContain(names[root] ?? `a folder called ${root}`)
  expect(read("packages/gui-extensions/src/support/main.ts")).toContain("자비수 오류 캡처")
  // The key of the law service goes to a place of its own.
  expect(guide).toContain("법제처 인증키는 설정 → 환경 설정 → 법령 찾기")
  expect(read("packages/gui-extensions/src/support/guide.tsx")).toContain("https://sejong-nexus.ai.kr/jabisu/guide/")
})

// Each of these was once told wrongly, or that there is no such thing.
test("the manual says how to move, to take back what was sent and to write a second line", () => {
  const lines = read(`${folder}/SKILL.md`).split("\n")
  const line = (name: string) => lines.find((text) => text.startsWith(`- **${name}`)) ?? ""
  expect(line("새 PC로 옮기기")).toContain("복사해서 옮기지 않는다")
  expect(line("새 PC로 옮기기")).toContain("「자비수 업무」 폴더를 복사")
  expect(line("입력창에서 줄 바꾸기")).toContain("Shift + Enter")
  const back = line("보낸 글을 취소하거나")
  for (const words of ["「메시지 되돌리기」", "`/undo`", "`/redo`", "파일은 돌아오지 않"]) expect(back).toContain(words)
  expect(read("packages/app/src/session/commands/use-session-commands.tsx")).toMatch(
    /slash: "undo"[\s\S]*slash: "redo"/,
  )
  // Names that stand too far from what is done with them for the test below to look at.
  const meanwhile = line("답이 나오는 중에 또 보내기")
  for (const key of ["title", "queue"])
    expect(meanwhile).toContain(`「${shown[`settings.general.row.followUpBehavior.${key}`]}」`)
  expect(line("지난 대화 찾기")).toContain(`「${shown["home.sessions.search.placeholder"]}」`)
  const trouble = read(`${folder}/trouble.md`)
  const sounds = trouble.split("\n").find((text) => text.includes("알림이나 소리를 끄고 싶다"))!
  expect(sounds).toContain(`「${shown["settings.general.notifications.agent.title"]}」`)
  expect(sounds).toContain(`「${shown["sound.option.none"]}」`)
  // What a firewall has to let through is what 자비수 reaches.
  const walls = line("인터넷이 안 되거나 방화벽이 막을 때")
  for (const host of ["openrouter.ai", "www.law.go.kr", "github.com", "pypi.org", "llm.sejong-nexus.ai.kr"])
    expect(walls).toContain(`\`${host}\``)
  expect(read("packages/core/src/plugin/jabisu/law/api.ts")).toContain("https://www.law.go.kr")
  expect(line("녹음을 받아쓴 글은 어디 있나")).toContain(".cache\\opencode\\transcripts")
  expect(line("버그나 불편을")).toContain("그림은 저절로 가지 않는다")
  // Each way to say it that a model answered to without the manual stands in what makes it open one.
  const opens = lines.find((text) => text.startsWith("description:"))!
  for (const words of ["답 나오는 중인데 또 보내도 돼?", "녹음 받아쓴 글 어디 있어?", "알림 소리 바꾸고 싶어"])
    expect(opens).toContain(words)
  // A key refused on saving is not kept, so asking again does not help.
  expect(line("법령 찾기의 인증키")).toContain("키를 다시 넣고 「저장」")
})

/** The sentences of a line, without the marks around its words. */
const sentences = (line: string) => line.replaceAll("*", "").split(/(?<=[.?!])\s+/)
/** What an extension of 자비수 calls something on the screen. */
const words = (extension: string, key: string) => {
  const said = new RegExp(`^  "?${key.replaceAll(".", "\\.")}"?:\\s*"([^"]+)"`, "m")
  return said.exec(read(`packages/gui-extensions/src/${extension}/i18n/ko.ts`))?.[1] ?? `nothing called ${key}`
}

// Each of these could be turned into its opposite with every other test still passing, and the AI then told people so.
test("the manual does not say the opposite of what 자비수 does", () => {
  const lines = (file: string) => read(`${folder}/${file}`).split("\n")
  const line = (file: string, name: string) =>
    lines(file).find((text) => text.startsWith(`- **${name}`)) ?? `no line on ${name}`

  // There are sounds to choose from, not only on and off.
  const sounds = line("trouble.md", "알림이나 소리를 끄고 싶다")
  expect(Object.keys(shown).filter((key) => /^sound\.option\.(?!none)/.test(key)).length).toBeGreaterThan(5)
  expect(sentences(sounds).some((said) => /「효과음」.*소리 가운데 고른다/.test(said))).toBe(true)
  expect(sounds).not.toMatch(/고를 수 없|고르지 못|바꿀 수 없/)

  // One need not wait for an answer to say more, and one key sends it the other way this once.
  const more = line("SKILL.md", "답이 나오는 중에 또 보내기")
  expect(sentences(more).some((said) => /기다리지 않고 보내도 된다/.test(said))).toBe(true)
  expect(lines("workroom.md").some((text) => /^- AI가 일하는 중에도 .*보낼 수 있어요/.test(text))).toBe(true)
  // How to do so this once stands before how to do so always, or the AI told people to change the setting for it.
  expect(more).toMatch(
    /이번 말만 하던 일이 끝난 뒤에 전하려면 Enter 대신 Ctrl\+Enter로 보낸다\..*늘 그렇게 하려면 설정/,
  )
  const beside = lines("workroom.md").filter((said) => said.includes("일하는 중에도"))
  expect(beside.some((text) => sentences(text).some((said) => /한 번만.*반대로.*Ctrl\+Enter/.test(said)))).toBe(true)
  for (const text of [more, ...beside]) expect(text).not.toMatch(/기다려야|끝난 뒤에만|보낼 수 없|보내지 못|보내면 안/)
  expect(shown["settings.general.row.followUpBehavior.description"]).toContain("반대로 보내요")
  expect(read("packages/app/src/settings/general/general.tsx")).toContain('formatKeybind("mod+enter"')

  // What a schedule uses unasked is on the card, in the window and in what a conversation lists.
  const services = `「${shown["permission.detail.services"]}」`
  expect(`「${words("schedule", "detail.unasked")}」`).toBe(services)
  const unasked = lines("schedule.md").filter((text) => text.includes(services))
  expect(unasked).toHaveLength(1)
  for (const told of [
    new RegExp(`카드의 ${services}.*묻지 않고 써요`),
    new RegExp(`「예약」 창에서 .*${services} 줄에 보여요`),
    /"예약 목록 보여 줘"라고 해도 알려 줘요/,
    /빼려면 그 예약을 지우고 다시 만드세요/,
  ])
    expect(sentences(unasked[0]).some((said) => told.test(said))).toBe(true)
  expect(unasked[0]).not.toMatch(/나오지 않|보이지 않|알려 주지 않/)

  // The AI of a schedule is changed in its window, by what stands on the screen there; it once took a new schedule.
  const steps = ["action.edit", "form.model", "action.save"].map((key) => `「${words("schedule", key)}」`).join(".*")
  const changing = lines("schedule.md").filter((text) => new RegExp(steps).test(text))
  expect(changing).toHaveLength(1)
  expect(changing[0]).toContain("새로 만들 필요는 없어요")
  expect(line("trouble.md", "예약이 돌지 않았다")).toMatch(new RegExp(`설정 → 공급자.*${steps}`))
  // One tried for a moment in a conversation that then goes on with another is not in the list.
  const listed = "목록에 없는 AI는 그 AI로 새 대화를 한 번 하면"
  expect(words("schedule", "form.model.hint")).toContain(listed)
  expect(lines("schedule.md").some((text) => new RegExp(`「쓸 AI」에서 골라요.*${listed}`).test(text))).toBe(true)

  // 자비수 starting with Windows can be turned off, and it was told more than once that it cannot.
  const start = `「${words("quick-call", "login.title")}」`
  for (const text of [
    line("SKILL.md", "컴퓨터를 켤 때마다 자비수가 저절로"),
    line("trouble.md", "컴퓨터를 켤 때마다 자비수가 저절로"),
  ]) {
    expect(text).toContain(`설정 → 환경 설정 → 「${words("quick-call", "section")}」`)
    expect(text).toContain(`${start}를 끈다`)
    expect(text).toContain("처음에는 꺼져 있는")
    expect(text).not.toMatch(/끌 수 없|끄지 못/)
  }
  expect(lines("SKILL.md").find((text) => text.startsWith("description:"))).toContain("켤 때마다 저절로 떠")

  // Closing the window ends a schedule's work, not the schedule.
  expect(line("SKILL.md", "예약을 걸고 창을 닫아도 되나")).toMatch(/창을 닫거나 PC를 꺼도 예약은 지워지지 않/)
  expect(lines("schedule.md").some((text) => /창을 닫거나 PC를 꺼도 .*예약은 지워지지 않/.test(text))).toBe(true)

  // What goes to others without one's seeing it: the sheets one hid, and one's name with a picture sent to the maker.
  expect(lines("documents.md").some((text) => /숨긴 시트의 글도 AI에게 가/.test(text))).toBe(true)
  const named = "구글 계정의 이름과 이메일이 함께 기록"
  expect(read("packages/gui-extensions/src/support/i18n/ko.ts")).toContain(named)
  for (const text of [
    line("SKILL.md", "버그나 불편을"),
    lines("trouble.md").findLast((said) => said.includes("「오류 신고」")),
  ])
    expect(text).toContain(`${named}된다`)
})

/** What is to be pressed elsewhere: in Windows, Edge, the installer, or on a page of the web. */
const ELSEWHERE = [
  "추가 정보",
  "실행",
  "유지",
  "더 보기",
  "그래도 계속",
  "작업 끝내기",
  "제거",
  "설치",
  "≡",
  "+ 다운로드",
]
/** What is pressed, turned on or chosen, or stands on the way to it. */
const PRESSED =
  /「([^」]{1,40})」(?=[^「」\n]{0,10}(?:누르|눌러|누른|누릅|고르|골라|고른|고릅|켜|켠|켭|끄|끈|끕))|→ 「([^」]{1,40})」|「([^」]{1,40})」 →/g

test("the manual names buttons that are there, and the day the free model ends", () => {
  const words = new Set(Object.values(shown))
  const take = (file: string) => {
    for (const [, said] of read(file).matchAll(/"((?:[^"\\]|\\.)*)"/g)) words.add(said)
  }
  const under = (folder: string, fits: RegExp) => {
    for (const entry of readdirSync(path.join(root, folder), { recursive: true, withFileTypes: true }))
      if (entry.isFile() && fits.test(entry.name))
        take(path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
  }
  under("packages/gui-extensions/src", /^ko\.ts$/)
  under("packages/desktop/src", /^ko\.ts$/)
  under("packages/core/src/plugin/jabisu", /\.ts$/)
  const known = [...words].map((said) => said.replace(/\{\{\s*\w+\s*\}\}/g, "○"))
  const pressed = files.flatMap((file) =>
    [...read(file).replaceAll("*", "").matchAll(PRESSED)].map(([, ...names]) => names.find(Boolean)!),
  )
  const wrong = pressed.filter(
    (name) =>
      !ELSEWHERE.includes(name) &&
      // Something to say to 자비수, the name of a file, or a number as it stands on a button.
      !/ [가-힣]+ 줘$|\.\w{2,4}$|^\d/.test(name) &&
      !known.some((said) => said === name || (name.length > 2 && said.includes(name))),
  )

  expect([...new Set(wrong)]).toEqual([])
  expect(pressed.length).toBeGreaterThan(80)
  // The guide tells when the free model ends, which the app goes by.
  expect(read(`${folder}/SKILL.md`)).toContain("2027년 1월 31일까지만")
  expect(freeOpen(Date.parse("2027-01-31T23:59:59+09:00"))).toBe(true)
  expect(freeOpen(Date.parse("2027-02-01T00:00:00+09:00"))).toBe(false)
})
