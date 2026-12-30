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
  // Of these it does not say 「자비수」, and a model answered without the manual.
  for (const words of ["답 나오는 중인데 또 보내도 돼?", "녹음 글로 바꾼 거 어디 있어?", "알림 소리 바꾸고 싶어"])
    expect(told).toContain(`「${words}」`)
  // A key refused on saving is not kept, so asking again does not help.
  expect(line("법령 찾기의 인증키")).toContain("키를 다시 넣고 「저장」")
})

/** What each conversation is told of when to open the manual, beside what the manual says of itself. */
const told = read("packages/core/src/plugin/jabisu/answer.ts")
/** The sentences of a line, without the marks around its words. */
const sentences = (line: string) => line.replaceAll("*", "").split(/(?<=[.?!])\s+/)
/** What an extension of 자비수 calls something on the screen. */
const words = (extension: string, key: string) => {
  const said = new RegExp(`^  "?${key.replaceAll(".", "\\.")}"?:\\s*"([^"]+)"`, "m")
  return said.exec(read(`packages/gui-extensions/src/${extension}/i18n/ko.ts`))?.[1] ?? `nothing called ${key}`
}
const lines = (file: string) => read(`${folder}/${file}`).split("\n")
/** The line of a page that is on something, by the words it begins with. */
const line = (file: string, name: string) =>
  lines(file).find((text) => text.startsWith(`- **${name}`)) ?? `no line on ${name}`

// Each of these could be turned into its opposite with every other test still passing, and the AI then told people so.
test("the manual does not say the opposite of what 자비수 does", () => {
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
  // Without this both models told whoever had changed the setting that the key does what it did before.
  expect(more).toContain("바꾼 뒤에는 거꾸로 Ctrl+Enter로 보낸 말만 바로 전해진다")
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
  // A new schedule is kept by another button than one that is changed, whose button was told for both.
  const [keep, save] = ["action.keep", "action.save"].map((key) => `「${words("schedule", key)}」`)
  expect(read("packages/gui-extensions/src/schedule/form.tsx")).toContain('draft.id ? "action.save" : "action.keep"')
  expect(lines("schedule.md").find((text) => text.startsWith("- 창에서 만들기"))).toContain(`${keep}를 누르면 저장돼요`)
  expect(lines("schedule.md").find((text) => text.startsWith("- 예약에 쓸 AI 고르기"))).toContain(
    `새 예약은 ${keep}로 저장해요(${save}은 만들어 둔 예약을 고칠 때만 나와요)`,
  )
  // A reminder has no AI, and one who asked for another in it was sent to choose one all the same.
  const chosen = [...steps.matchAll(/「[^」]+」/g)].map(([said]) => said)
  const ai = line("SKILL.md", "예약이 쓸 AI(하이쿠, 딥시크 등) 바꾸기")
  // Whoever read the first page alone said that nothing more can come into the list.
  for (const said of [
    ...chosen,
    `${listed} 나온다`,
    "말로는 못 바꾼다",
    `「${words("schedule", "kind.remind")}」 예약에는 AI가 없다`,
  ])
    expect(ai).toContain(said)
  expect(changing[0]).toContain(`「${words("schedule", "kind.remind")}」 예약은 AI가 일하지 않아서 ${chosen[1]}가 없고`)
  // Whoever answered from the first page alone let the free console do the work of a schedule.
  expect(line("SKILL.md", "무료인가")).toContain("AI가 일하는 예약은 무료 콘솔로 할 수 없고, 「알려 주기」만 된다")
  // A repository someone puts there while a schedule is at work is put aside too, and was thought to be lost.
  expect(read("packages/core/src/plugin/jabisu/safety.ts")).toMatch(/STEERS = .*\\\.git/)
  const aside = lines("schedule.md").find((text) => text.includes("작업실에서 빼서 따로 두고"))
  expect(aside).toContain(".git 폴더가 함께 들어오면")
  expect(aside).toContain(".git이 든 폴더를 작업실에 넣어도 함께 빼 둘 수 있어요(고친 파일은 옛 글로 돌아가요)")
  expect(aside).toContain("뺀 것은 지난 결과에 적힌 폴더에 있으니 옮겨 오면 돼요")
  expect(lines("SKILL.md").find((text) => text.includes("(schedule.md)"))).toContain("없어지거나 바뀐 파일")
  // Of what is not kept to be brought back, the AI said that it had been put aside.
  expect(read("packages/core/src/plugin/jabisu/schedule/alone.ts")).toContain('new Set([".git", "node_modules"])')
  expect(aside).toContain("다른 파일과 node_modules 폴더는 그대로 있어요")
  expect(
    lines("schedule.md").some((text) => text.includes(".git과 node_modules는 고치기 전 모습을 남기지 않으니")),
  ).toBe(true)

  // What a schedule did to a file can be taken back, of which a model without the manual knew nothing.
  const back = line("SKILL.md", "예약이 고친 파일 되돌리기")
  const [restore] = words("schedule", "action.restore").split(" (")
  for (const said of [
    ": 작업실 안의 파일만 된다.",
    `지난 결과에서 「${restore}」를 누른다`,
    "읽기 전용 파일도 된다",
    "닫고 누른다",
  ])
    expect(back.replaceAll("*", "")).toContain(said)
  expect(back).toContain("30일이 지나거나 예약을 지우면 되돌릴 수 없다")
  // Once the files are back the button has another name, and both models told people to press the one that is gone.
  expect(read("packages/gui-extensions/src/schedule/window.tsx")).toContain(
    'props.run.back ? "action.redo" : "action.restore"',
  )
  const [redo] = words("schedule", "action.redo").split(" (")
  expect(lines("schedule.md").find((text) => text.startsWith("- 바꾼 파일 되돌리기"))).toContain(
    `「${restore}」를 누르면 돌아와요. 되돌린 뒤에는 그 단추가 「${redo}」로 바뀌고, 누르면 예약이 만든 내용으로 다시 가요`,
  )
  const refused = line("trouble.md", "예약이 바꾼 파일을 되돌리지 못한다")
  expect(refused).toContain("읽기 전용 파일이 안 되던 것은 1.7.1에서 고쳤다")
  expect(read("packages/core/src/plugin/jabisu/schedule/runner.ts")).toMatch(/KEEP = \{.* days: 30 \}/)
  expect(refused).toContain("원래 내용은 30일 동안 남아 있다")
  // Only what is in the 작업실 is kept; both models said that a file on the desktop comes back as well.
  expect(read("packages/core/src/plugin/jabisu/schedule/powershell.ts")).toContain(
    'FINAL = "작업실 밖에 있던 파일은 고치거나 지우면 되돌릴 수 없어요."',
  )
  const elsewhere = "작업실 밖의 파일(바탕화면, 업무 저장 폴더 등)은"
  expect(back).toContain(`${elsewhere} 고친 뒤에 되돌릴 수 없으니, 허락하기 전에 사본을 둔다`)
  expect(refused).toContain(`${elsewhere} 원래 내용을 남기지 않아서 되돌릴 수 없다`)
  expect(lines("schedule.md").find((text) => text.startsWith("- 바꾼 파일 되돌리기"))).toContain(
    "예약이 작업실 안에서 고치거나 지운 파일은 그 전 모습을 30일 동안",
  )
  expect(lines("schedule.md").find((text) => text.includes(elsewhere))).toMatch(
    /고치기 전 모습을 남기지 않아요\..*허락해서 고친 뒤에는 되돌릴 수 없어요\..*허락하기 전에 사본을 만들어 두세요/,
  )
  expect(read("packages/gui-extensions/src/support/i18n/ko.ts")).toContain(
    "작업실 밖의 파일은 남기지 않아서 되돌릴 수 없고",
  )
  expect(read("README.md")).toContain("작업실 밖의 파일은 고치면 되돌릴 수 없고")
  // What Python saves outside is stopped with no question, and the run ends as done; people waited to be asked.
  expect(read("packages/core/src/plugin/jabisu/schedule/held.ts")).toContain('stop("작업실 밖의 파일을 고칠")')
  const papers = lines("schedule.md").findIndex((text) => text.includes("작업실 밖의 엑셀·워드·한글 파일은"))
  expect(lines("schedule.md")[papers - 1]).toContain(
    "작업실 밖의 파일을 고칠 때(엑셀·워드·한글 파일은 바로 아래를 보세요)",
  )
  for (const said of [
    "예약이 고치지 못할 때가 많아요",
    `허락 창도 뜨지 않고, 원본을 그대로 둔 채 「${words("schedule", "outcome.done")}」으로 끝나요`,
    "작업실에 사본을 두고",
  ])
    expect(lines("schedule.md")[papers]).toContain(said)
  // Whoever read the first page alone said that nothing tells of a high cost.
  expect(read("packages/app/src/shell/nav/schedule-news.tsx")).toContain("MUCH = { won: 10_000,")
  expect(line("SKILL.md", "돈이 얼마 드나")).toContain("이번 달 합계가 만 원을 넘으면 한 번 알려 준다")
  expect(lines("schedule.md").find((text) => text.startsWith("- 요금은"))).toContain("만 원을 넘으면 한 번 알려 줘요")
  // What a schedule cost stays in the sum of the month when it is removed.
  expect(read("packages/core/src/plugin/jabisu/schedule/store.ts")).toContain("also by those that were removed since")
  expect(lines("schedule.md").find((text) => text.startsWith("- 요금은"))).toContain(
    "예약을 지워도 그 예약에 든 돈은 「예약」 창의 이번 달 합계에 그대로 남아요",
  )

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
  expect(told).toContain("「컴퓨터 켤 때마다 저절로 떠」")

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

// Asked what was new, the AI said that no one had told it, and of what was new it told what had been so before.
test("the manual knows what the last update brought", () => {
  // The pages that the app shows after an update, newest first. A new release needs a new line here.
  const newest = /version: "([^"]+)"/.exec(read("packages/gui-extensions/src/updater/jabisu-highlights.ts"))?.[1]
  const news = line("SKILL.md", "이번 업데이트로 바뀐 점")
  expect(news).toContain(`${newest}에서는`)
  for (const said of ["예약마다 일할 AI를 고를 수 있고", "체크 표시를 바르게 읽고"]) expect(news).toContain(said)
  const [section, again, open, tell] = ["section.title", "again.title", "again.action", "releaseNotes.title"].map(
    (key) => words("updater", key),
  )
  expect(news).toContain(`설정 → 환경 설정 → ${section}의 「${again}」에서 「${open}」를 누르면 다시 볼 수 있다`)
  // The window can be kept from coming up, and the AI said that nothing does so.
  expect(news).toContain(`안 뜨게 하려면 바로 위 「${tell}」를 끈다`)
  expect(read("packages/gui-extensions/src/updater/section.tsx")).toMatch(/"releaseNotes\.title"[\s\S]*"again\.title"/)

  // How a long document is counted, and what stays of it on the PC.
  const long = /LONG_DOCUMENT_LINES = (\d+)/.exec(read("packages/core/src/tool/read-filesystem.ts"))?.[1]
  const counted = line("SKILL.md", "몇 명·몇 건인지 물으면 정확한가")
  const kept = line("SKILL.md", "문서를 따로 저장하나, 언제 지우나")
  const documents = lines("documents.md").find((said) => said.includes("프로그램으로 세요"))
  expect(counted).toContain("프로그램으로 세서 잘 틀리지 않는다")
  for (const text of [counted, documents]) {
    expect(text).toContain(`긴 문서(${long}줄이 넘는 것)`)
    expect(text).toContain("눈으로 세지 않고 프로그램으로 세")
  }
  expect(read("packages/core/src/tool/read-copy.ts")).toContain("KEPT = 24 * 60 * 60 * 1000")
  for (const text of [kept, documents]) expect(text).toMatch(/임시 폴더.*하루가 지나면 (?:저절로 지운다|지워요)/)
  // The text of the work folders stays until its document or folder goes, and was told to go after a day as well.
  const index = read("packages/core/src/plugin/jabisu/work/index.ts")
  expect(index).toContain('path.join(global.data, "jabisu", "work"')
  expect(index).toContain("delete from files where folder not in (select folder from roots)")
  for (const text of [kept, lines("search.md").find((said) => said.includes("읽어 둔 글은"))])
    expect(text).toMatch(
      /%USERPROFILE%\\\.local\\share\\opencode`?\)?에 계속 (?:둔다|두고).*그 문서를 지우거나 업무 비서에서 그 폴더를 빼면 함께 (?:지운다|지워요)/,
    )
  expect(kept).toContain("하루 뒤에 지우지 않고")
  expect(kept).toContain("대화에서 읽은 글은 대화 기록에 남고, 그 대화를 지우면 함께 지워진다")
  // A dropped file is copied too, and the AI told people that nothing of it stays once the conversation goes.
  expect(kept).toContain("이 PC의 네 곳에 남는다")
  expect(kept).toMatch(
    /끌어다 놓은 파일은 작업실 폴더에도 복사해 둔다\. 대화를 지워도 남으니, 없애려면 탐색기에서 지운다/,
  )
  expect(kept).toContain("직접 추가한 폴더에는 복사하지 않는다")
  expect(lines("workroom.md").some((text) => /복사한 파일은 그 대화를 지워도 작업실 폴더에 남으니/.test(text))).toBe(
    true,
  )
  // The AI makes no copy itself, so it answered that there is none with the copy beside it, unless every conversation
  // is told. In a folder the person added there is none, for which it looks before it answers.
  const copied = told.split("\n").find((text) => text.includes("대화에 넣은 파일(「Attached file」로 온 것)"))
  for (const said of [
    "네가 하지 않아도 자비수가 작업실에 복사해 둔다",
    "없다고 하지 말고",
    "작업실을 찾아본 뒤 답한다",
  ])
    expect(copied).toContain(said)
  expect(read("packages/app/src/composer/comment-note.ts")).toMatch(/`Attached \$\{.*"folder" : "file"\}: /)
  const workroom = read("packages/core/src/plugin/jabisu/workroom.ts")
  const copies = workroom.indexOf('Effect.fn("Workroom.keep")')
  expect(workroom.slice(copies, copies + 400)).toContain("if (!owned(deps.global, folder)")
  expect(lines("SKILL.md").find((text) => text.includes("(documents.md)"))).toContain("몇 건인지 세기")

  // Why it is slow at first, and what it no longer reads wrongly.
  const slow = line("trouble.md", "업데이트한 뒤 느려졌다")
  for (const said of ["PDF와 엑셀을 한 번 다시 읽느라", "다 읽으면 괜찮아지니 기다리면 된다"])
    expect(slow).toContain(said)
  const misread = line("trouble.md", "엑셀의 날짜·요일이나 PDF의 체크 표시를 엉뚱하게 읽었다")
  for (const said of ["(aaa)", "46204", "체크 표시를 4로", "1.7.1에서 고쳤다", "다시 읽어 달라고"])
    expect(misread).toContain(said)
  expect(line("SKILL.md", "엑셀 요일이 (aaa), 날짜가 46204, PDF 체크가 4로 나오던 것")).toMatch(
    /: 1\.7\.1에서 고쳤다\. .*다시 읽어 달라고 한다/,
  )
  expect(line("trouble.md", "미리 보기에서 엑셀 칸이 ####로 보인다")).toContain("파일에 든 값은 그대로다")
  // A menu that went, of which only this page tells.
  for (const said of ["1.7.0에서 메뉴를 뺐다", "자료와 대화는 그대로다"])
    expect(line("trouble.md", "집현전이 없어졌다")).toContain(said)
  // A file cut short is read all the same, which a model without the manual said it is not.
  const short = line("SKILL.md", "끊긴 엑셀·워드·파워포인트·한글을 넣어도 되나")
  for (const said of [
    ": 된다. 읽을 수 있는 데까지 읽고",
    "빠진 곳이 있다고 말해 준다",
    "전체가 아니니 파일을 다시 받아 넣게 한다",
    "온전하면 읽지만, 끊기면 아예 못 읽을 때가 많다",
  ])
    expect(short.replaceAll("*", "")).toContain(said)
  expect(documents).toContain("긴 문서나 PDF를 읽을 때 그 글을")
  expect(
    lines("documents.md").some((said) =>
      /바로 못 보는 AI\(딥시크 등\)로 바꿔도, 그 PDF의 글을 읽어서.*그림과 사진은 보지 못해요/.test(said),
    ),
  ).toBe(true)
  // A longer one is not shown to any model for the look of it, and people asked for its charts.
  const pages = /const PAGES = (\d+)/.exec(read("packages/core/src/plugin/jabisu/pdf.ts"))?.[1]
  expect(lines("documents.md").find((said) => said.includes(`PDF가 ${pages}쪽을 넘으면`))).toMatch(
    /글로 읽어요\. .*도표·체크 표시는 보지 못하니, 볼 쪽만 뽑은 PDF를 새 대화에 붙이세요\./,
  )
  // A scan is looked at whatever its length, but not one with letters laid over it, nor by a model that takes in little.
  expect(lines("documents.md").find((said) => said.includes("글자가 없는 스캔은"))).toMatch(
    new RegExp(
      `글자가 없는 스캔은 ${pages}쪽이 넘어도 통째로 봐요\\..*한 번에 받는 양이 적은 AI는 쪽이 많은 스캔을 못 보니.*글자를 입힌 스캔.*${pages}쪽이 넘으면 글로 읽어요`,
    ),
  )
  const charts = line("SKILL.md", "PDF 속 그림·도표나 스캔한 PDF도 보나")
  for (const said of [
    `글이 든 PDF가 ${pages}쪽을 넘으면 글만 읽고 그림은 못 보니, 볼 쪽만 뽑은 PDF를 새 대화에 붙이게 한다`,
    // Without this a model said of a long scan that it cannot be seen either, or that one of 450 pages goes in whole.
    "글자가 없는 스캔은 넘어도 보지만, 수백 쪽이면 나눠 붙이게 한다",
  ])
    expect(charts).toContain(said)
  expect(line("trouble.md", "PDF나 스캔한 문서를 못 읽는다")).toMatch(
    new RegExp(`PDF가 ${pages}쪽을 넘으면 그 모델도 글만 읽으니, .*그 쪽만 뽑아 새 대화에 붙이게 한다`),
  )

  // Told that a file was not read to its end, a model without the manual went through every folder it could reach, and
  // one with it told what helps in general without a look at the file that was there, or asked for the name it had just
  // been told of a file in the work folders.
  const cut = line("trouble.md", "파일이 끝까지 안 읽혔다")
  for (const said of ["업무 폴더(`work_search`)에서 찾아 읽어 본 뒤에", "다시 받아 넣는다", "합계는 전체가 아니다"])
    expect(cut).toContain(said)
  expect(read("packages/core/src/plugin/jabisu/work/search-tool.ts")).toContain('name = "work_search"')
  expect(lines("SKILL.md").find((text) => text.includes("먼저 `glob`으로 작업실을 보고"))).toMatch(
    /없으면 말에 나온 파일 이름으로 `work_search`를 불러 업무 폴더에서 찾는다.*다른 폴더를 뒤지지 말고 파일 이름을 묻거나/,
  )
  // What it can do that a model thinks it cannot, told in what makes it open the manual. One example for each way to ask
  // left a model that was asked in other words to answer of itself: 7 of 15 times, and none of 15 with these.
  const opens = lines("SKILL.md").find((text) => text.startsWith("description:"))!
  for (const said of [
    "긴 명단을 프로그램으로 세고",
    "끊긴 엑셀·워드도 읽을 수 있는 데까지 읽고",
    "PDF의 체크 표시를 바르게 읽고",
    // Without it a model said that it sees the charts of 250 pages, and did not open the manual: 5 of 5 times.
    `글이 든 PDF가 ${pages}쪽 넘으면 그림을 못 보고`,
    "예약이 작업실에서 고친 파일을 되돌려 준다",
    "'묻는' 말이면 아는 대로 답하지 말고 먼저 연다",
    "일을 '시키는' 말이면 그 속에 파일·오류·업데이트 이야기가 있어도 열지 않는다",
    // Asked in words as short as some of these, a model did not open it.
    "명단 넣으면 몇 명인지 정확히 세?",
    "너 몇 버전이야?",
    "파일을 못 읽는대",
    "너무 느려",
    "왜 자꾸 물어봐?",
    "이번 업데이트로 뭐가 달라졌어?",
    "파일이 끝까지 안 읽힌 것 같아",
  ])
    expect(opens).toContain(said)
  // Work with a file or a fault in it was taken for a question on 자비수.
  const work = opens.slice(opens.indexOf("열지 않는다. 예)"))
  for (const said of ["이 명단에서 몇 명인지 세 줘", "답장 써 줘", "인수인계서 써 줘"]) expect(work).toContain(said)
  // It goes with every conversation.
  expect(opens.length).toBeLessThan(650)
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
