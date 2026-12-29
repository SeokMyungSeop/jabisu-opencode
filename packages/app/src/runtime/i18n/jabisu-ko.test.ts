import { fileURLToPath } from "node:url"
import { describe, expect, test } from "bun:test"
import { dict as app } from "./ko"
import { dict as appEnglish } from "./en"
import { dict as ui } from "@opencode/ui/i18n/ko"
import { dict as uiEnglish } from "@opencode/ui/i18n/en"
import { MISSING, conversation, jabisuKorean, workroom } from "./jabisu-ko"

describe("자비수 Korean", () => {
  test("calls a project 「작업실」 and fits the particle after it", () => {
    expect(workroom("프로젝트를 찾을 수 없습니다")).toBe("작업실을 찾을 수 없습니다")
    expect(workroom("모든 프로젝트와 공유됨")).toBe("모든 작업실과 공유됨")
    expect(workroom("프로젝트가 없습니다")).toBe("작업실이 없습니다")
    expect(workroom("프로젝트는 폴더입니다")).toBe("작업실은 폴더입니다")
    expect(workroom("프로젝트로 돌아가기")).toBe("작업실로 돌아가기")
    expect(workroom("이 프로젝트의 설정")).toBe("이 작업실의 설정")
  })

  test("calls a session 「대화」, a new one 「새 대화창」, and fits the particle after it", () => {
    expect(conversation("새 세션")).toBe("새 대화창")
    expect(conversation("새 세션으로 분기")).toBe("새 대화창으로 분기")
    expect(conversation("새 세션이 시작되는 위치")).toBe("새 대화창이 시작되는 위치")
    expect(conversation("세션을 내보냈습니다")).toBe("대화를 내보냈습니다")
    expect(conversation("세션이 없는 작업 트리")).toBe("대화가 없는 작업 트리")
    expect(conversation("공급자가 세션을 압축함")).toBe("공급자가 대화를 압축함")
    expect(conversation("메인 세션으로 돌아가기")).toBe("메인 대화로 돌아가기")
    expect(conversation("작업 공간으로 세션 격리")).toBe("작업 공간으로 대화 격리")
    expect(conversation("하위 에이전트 세션에는")).toBe("하위 에이전트 대화에는")
  })

  test("leaves no 「프로젝트」 or 「세션」 in the app's Korean strings, and keeps every key", () => {
    const shown: Record<string, string> = jabisuKorean({ ...app, ...ui })

    expect(Object.values(shown).filter((value) => value.includes("프로젝트") || value.includes("세션"))).toEqual([])
    expect(Object.keys(shown)).toEqual(expect.arrayContaining(Object.keys({ ...app, ...ui })))
    expect(shown["home.project.add"]).toBe("작업실 추가")
    expect(shown["desktop.onboarding.defaultProject"]).toBe("기본 작업실")
    expect(shown["settings.projects.empty.title"]).toBe("아직 작업실이 없습니다")
    expect(shown["command.session.new"]).toBe("새 대화창")
    expect(shown["home.sessions.search.placeholder"]).toBe("대화 검색")
  })

  test("has a Korean string for every English one, so no English shows in the Korean app", () => {
    const shown: Record<string, string> = jabisuKorean({ ...app, ...ui })

    expect(Object.keys({ ...appEnglish, ...uiEnglish }).filter((key) => !(key in shown))).toEqual([])
    expect(shown["settings.permissions.autoAccept.default.description"]).toBe(
      "권한 요청을 묻지 않고 승인합니다. 파일 지우기·옮기기, 작업실 밖 파일 고치기, 돈이 드는 그림 만들기는 켜져 있어도 묻습니다. 작업실마다 따로 정할 수 있습니다.",
    )
    expect(shown["command.session.previous"]).toBe("이전 대화")
    expect(shown["settings.tab.about"]).toBe("정보")
    // The ≡ menu's heading names 자비수, not OpenCode.
    expect(shown["desktop.menu.app"]).toBe("자비수")
    // A tidied conversation reads as the notice that offered it, not 「압축」.
    expect(shown["command.session.compact"]).toBe("대화 정리")
    expect(shown["ui.messagePart.compaction.running"]).toBe("정리하는 중")
  })

  test("names 자비수's own tools in Korean", async () => {
    const shown: Record<string, string> = jabisuKorean({ ...app, ...ui })
    const folder = new URL("../../../../core/src/plugin/jabisu/", import.meta.url)
    const tools = (
      await Promise.all(
        [...new Bun.Glob("**/*.ts").scanSync(fileURLToPath(folder))].map(async (file) =>
          [
            ...(await Bun.file(new URL(file.replaceAll("\\", "/"), folder)).text()).matchAll(
              /(?:export const name = |^ {4}name: )"([a-z]+(?:_[a-z]+)+)"/gm,
            ),
          ].map((match) => match[1]!),
        ),
      )
    ).flat()

    expect(tools.length).toBeGreaterThan(14)
    expect(tools.filter((name) => !shown[`ui.tool.own.${name}`])).toEqual([])
  })

  test("fills in only strings upstream has not translated yet", () => {
    expect(Object.keys(MISSING).filter((key) => key in { ...app, ...ui })).toEqual([])
  })
})
