import type { Locator, Page } from "@playwright/test"
import { expect, sourceURL, story } from "../../storybook/playwright/story"
import type { Shown } from "./jabisu.fixture"

const source = (path: string) => sourceURL(new URL(path, import.meta.url))

const modules = {
  fixture: source("./jabisu.fixture.tsx"),
  notes: source("../../gui-extensions/src/updater/whats-new.tsx"),
  updates: source("../../gui-extensions/src/updater/actions.tsx"),
  updateWords: source("../../gui-extensions/src/updater/i18n/ko.ts"),
  schedule: source("../../gui-extensions/src/schedule/window.tsx"),
  scheduleWords: source("../../gui-extensions/src/schedule/i18n/ko.ts"),
}

async function show(page: Page, shown: Shown) {
  await page.evaluate(
    async ({ modules, shown }) => {
      const [fixture, notes, schedule, words] = await Promise.all([
        import(modules.fixture),
        import(modules.notes),
        ...(shown.type === "schedule" ? [import(modules.schedule), import(modules.scheduleWords)] : []),
      ])
      fixture.show(
        shown,
        notes.DialogReleaseNotes,
        schedule && { window: schedule.ScheduleWindow, words: words.default },
      )
    },
    { modules, shown },
  )
}

// Any story loads the app styles; the fixture then takes the page over.
story.beforeEach(({ mount }) => mount("ui-line-comment--editor").then(() => undefined))

story("offers to always allow only what can be remembered", async ({ page }) => {
  await show(page, { type: "permission", request: { action: "shell", save: ["git *"] } })
  await expect(page.getByRole("button", { name: "항상 허용" })).toBeVisible()
  await expect(page.getByText("이 PC에서 명령을 실행해요")).toBeVisible()

  await show(page, { type: "permission", request: { action: "shell", attended: true } })
  await expect(page.getByRole("button", { name: "한 번만 허용" })).toBeVisible()
  await expect(page.getByRole("button", { name: "항상 허용" })).toHaveCount(0)
  await expect(page.getByText("파일을 지우거나 옮기거나 쓰는 명령이에요", { exact: false })).toBeVisible()
})

story("shows the whole command, with the folder it goes to first", async ({ page }) => {
  const command = "cd C:\\Users\\me\\Desktop\nmkdir 새폴더"
  await show(page, {
    type: "permission",
    request: {
      action: "shell",
      attended: true,
      resources: ["mkdir 새폴더"],
      metadata: { command, workdir: "C:\\work" },
    },
  })
  const shown = page.locator('[data-slot="permission-patterns"] code')
  await expect(shown).toHaveCount(2)
  expect(await shown.first().evaluate((element) => (element as HTMLElement).innerText)).toBe(command)
  await expect(page.getByText("명령을 실행하는 폴더")).toBeVisible()
  await expect(shown.last()).toHaveText("C:\\work")
})

// Both are the engine's words for the AI; its own tests hold them.
story("says in Korean that a refused command was not run", async ({ page }) => {
  await show(page, { type: "refused", error: "The user declined this tool call" })
  await expect(page.getByText("거부해서 하지 않았어요")).toBeVisible()
  await show(page, { type: "refused", error: "Tool execution interrupted" })
  await expect(page.getByText("하다가 멈췄어요")).toBeVisible()
  await show(page, { type: "refused", error: "exit 1" })
  await expect(page.getByText("exit 1")).toBeVisible()
})

story("shows 자비수's own logo wherever OpenCode's would be", async ({ page }) => {
  story.skip(process.env.VITE_OPENCODE_CHANNEL !== "jabisu", "only 자비수 has it")
  await show(page, { type: "logo" })
  const marks = page.locator('[data-component="jabisu-mark"]')
  await expect(marks).toHaveCount(2)
  await expect(page.locator('[data-component="logo-mark"], [data-component="logo-splash"]')).toHaveCount(0)
  for (const mark of await marks.all())
    await expect.poll(() => mark.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  // The letters and the jade of the dots, in light and in dark.
  const colours = () =>
    page
      .locator("svg")
      .first()
      .evaluate((logo) => [...logo.querySelectorAll("path")].slice(0, 2).map((path) => getComputedStyle(path).fill))
  const scheme = (value: string) =>
    page.evaluate((value) => document.documentElement.setAttribute("data-color-scheme", value), value)
  await scheme("light")
  expect(await colours()).toEqual(["rgb(78, 154, 124)", "rgb(15, 58, 44)"])
  await page.screenshot({ path: story.info().outputPath("light.png") })
  await scheme("dark")
  expect(await colours()).toEqual(["rgb(159, 211, 185)", "rgb(243, 239, 228)"])
  await page.screenshot({ path: story.info().outputPath("dark.png") })
})

// 명상 saw the whole settings screen move up under the wheel, leaving the bottom of the window blank: each choice has an
// input no one sees, and the ones further down the list stretched the page.
story("keeps the window still while a long list of choices is scrolled", async ({ page }) => {
  await show(page, { type: "choices" })
  const list = page.getByTestId("choices")
  await expect(list.getByRole("checkbox")).toHaveCount(40)
  // As the app's own shell holds every screen.
  const window = page.getByTestId("window")
  const stretched = () => window.evaluate((element) => element.scrollHeight - element.clientHeight)
  expect(await list.evaluate((element) => element.scrollHeight > element.clientHeight * 2)).toBe(true)
  expect(await stretched()).toBe(0)
  await list.hover()
  await page.mouse.wheel(0, 20_000)
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(1_000)
  await page.mouse.wheel(0, 20_000)
  await list.getByRole("checkbox").last().focus()
  expect(await window.evaluate((element) => element.scrollTop)).toBe(0)
})

// The box was drawn in a line all but the colour of the card under it, so no one could see there was something to choose.
for (const theme of ["light", "dark"])
  story(`draws the box of a choice so that it stands out from its card, ${theme}`, async ({ page, mount }) => {
    // In 자비수's own colours, which is where it went unseen.
    await page.addInitScript(() => localStorage.setItem("opencode-theme-id", "sanul"))
    await mount("ui-line-comment--editor", { globals: { theme } })
    await expect(page.locator("html")).toHaveAttribute("data-theme", "sanul")
    await show(page, { type: "choices" })
    const box = page.locator('[data-component="checkbox"]').first()
    // How many times brighter the lighter of two colours is, as the web's accessibility rules count it; 3 is enough for
    // the edge of a control.
    const standsOut = (part: string, property: "borderTopColor" | "color") =>
      box.locator(`[data-slot="checkbox-checkbox-${part}"]`).evaluate((element, property) => {
        const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!
        const under: string[] = []
        for (let at: Element | null = element; at; at = at.parentElement)
          under.unshift(getComputedStyle(at).backgroundColor)
        const brightness = (colors: string[]) => {
          colors.forEach((color) => {
            context.fillStyle = color
            context.fillRect(0, 0, 1, 1)
          })
          const [red, green, blue] = [...context.getImageData(0, 0, 1, 1).data].map((value) => {
            const part = value / 255
            return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
          })
          return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!
        }
        const card = brightness(["white", ...under])
        const line = brightness(["white", ...under, getComputedStyle(element)[property]])
        return (Math.max(card, line) + 0.05) / (Math.min(card, line) + 0.05)
      }, property)
    await expect.poll(() => standsOut("control", "borderTopColor")).toBeGreaterThan(3)
    await box.getByRole("checkbox").check({ force: true })
    await expect.poll(() => standsOut("control", "borderTopColor")).toBeGreaterThan(3)
    await expect.poll(() => standsOut("indicator", "color")).toBeGreaterThan(3)
  })

story("shows a notice above the message box", async ({ page }) => {
  story.skip(process.env.VITE_OPENCODE_CHANNEL !== "jabisu", "only 자비수 moves its notices")
  await show(page, { type: "toast" })
  const notice = page.locator(".toast-v2").first()
  await expect(notice).toBeVisible()
  // The message box, with the button that sends, takes the lowest 130 pixels or so.
  await expect
    .poll(() => notice.evaluate((element) => window.innerHeight - element.getBoundingClientRect().bottom))
    .toBeGreaterThanOrEqual(130)
})

story("names 자비수 when there is no newer version", async ({ page }) => {
  await show(page, { type: "toast" })
  await expect(page.locator(".toast-v2").first()).toBeVisible()
  await page.evaluate(async (modules) => {
    const [updates, words] = await Promise.all([import(modules.updates), import(modules.updateWords)])
    await updates.check(
      {
        build: { channel: "jabisu", version: "1.7.0" },
        signal: new AbortController().signal,
        t: (key: string) => words.default[key],
      },
      { check: async () => ({ status: "up-to-date" }) },
    )
  }, modules)
  const notice = page.locator(".toast-v2").filter({ hasText: "최신 상태입니다" })
  await expect(notice).toContainText("자비수")
  await expect(notice).not.toContainText("OpenCode")
})

story("leaves room for the focus line around the first way to start", async ({ page }) => {
  await show(page, { type: "start" })
  const button = page.locator('[data-action="jabisu-start-account"]')
  await expect(button).toBeVisible()
  const room = () =>
    button.evaluate((element) => {
      let scroller = element.parentElement
      while (scroller && getComputedStyle(scroller).overflowY === "visible") scroller = scroller.parentElement
      return element.getBoundingClientRect().top - (scroller?.getBoundingClientRect().top ?? 0)
    })
  await expect.poll(room).toBeGreaterThanOrEqual(3)
})

story("draws no focus line around the pages of what changed", async ({ page }) => {
  await show(page, { type: "notes" })
  await expect(page.getByRole("heading", { name: "첫째" })).toBeVisible()
  await page.keyboard.press("ArrowRight")
  await expect(page.getByRole("heading", { name: "둘째" })).toBeVisible()
  // The keys reach the pages because this element holds the focus.
  expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe("none")
})

// The last page once put another button where the pressed one was, and no key reached the pages after that.
story("closes on Escape and turns back with the arrow after the pages were turned by mouse", async ({ page }) => {
  await show(page, { type: "notes" })
  const next = page.getByRole("button", { name: "releaseNotes.action.next" })
  await next.click()
  await expect(page.getByRole("heading", { name: "둘째" })).toBeVisible()
  await page.keyboard.press("ArrowLeft")
  await expect(page.getByRole("heading", { name: "첫째" })).toBeVisible()
  await next.click()
  await expect(page.getByRole("heading", { name: "둘째" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

// Any window can lose the button that was pressed in it, and with it the focus that the keys go to.
story("closes on Escape after a press that took its own button away", async ({ page }) => {
  await show(page, { type: "schedule", empty: true, now: new Date("2026-12-29T18:00").getTime() })
  const dialog = page.getByRole("dialog")
  const reminder = dialog.getByRole("button", { name: /기한 알림/ })
  await reminder.click()
  await expect(reminder).toHaveCount(0)
  // The dialog itself holds it, and not a field, where the next key would write.
  await expect(dialog).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
})

story(
  "shows every office chip whole, in a wide window and a narrow one, and fills in its question",
  async ({ page }) => {
    for (const width of [900, 420]) {
      await show(page, { type: "starters", width })
      await page.getByRole("button", { name: "업무", exact: true }).click()
      const chips = page.locator('[data-component="new-session-starters"] > div').last().getByRole("button")
      await expect(chips).toHaveText([
        "보고서",
        "회의록",
        "보도자료",
        "할 일 뽑기",
        "문서 견주기",
        "숫자 맞추기",
        "법령 찾기",
        "내 업무 한눈에",
        "반복 업무 자동화",
        "그려서 설명하기",
      ])
      const box = (await page.getByTestId("jabisu").locator("> div").first().boundingBox())!
      for (const chip of await chips.all()) {
        const place = (await chip.boundingBox())!
        expect(place.x).toBeGreaterThanOrEqual(box.x)
        expect(place.x + place.width).toBeLessThanOrEqual(box.x + width)
        // One line each: a label that wraps makes the chip taller.
        expect(place.height).toBe(32)
        expect(await chip.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
      }
      if (process.env.JABISU_SHOT)
        await page.getByTestId("jabisu").screenshot({ path: `${process.env.JABISU_SHOT}-${width}.png` })
    }
    await page.getByRole("button", { name: "문서 견주기" }).click()
    await expect(page.getByTestId("filled")).toContainText("두 문서에서 달라진 곳을 찾아 주세요.")
    await expect(page.getByTestId("caret")).toHaveText(/^\(파일을 이 입력창에 끌어다 놓아 주세요/)
  },
)

story("asks before it keeps a schedule, with when and what, and why a run asks", async ({ page }) => {
  await show(page, {
    type: "permission",
    request: {
      action: "schedule_add",
      attended: true,
      resources: ["받은 문서 정리"],
      metadata: {
        schedule: {
          name: "받은 문서 정리",
          kind: "work",
          when: "매주 월요일 오전 9시",
          first: "2027년 1월 4일(월) 오전 9시",
          text: "이 폴더의 새 문서를 표로 정리해 줘.",
          model: "deepseek/deepseek-v4.1",
        },
      },
    },
  })
  await expect(page.getByRole("button", { name: "예약하기" })).toBeVisible()
  await expect(page.getByRole("button", { name: "한 번만 허용" })).toHaveCount(0)
  await expect(page.locator('[data-slot="permission-patterns"] code')).toHaveText([
    "받은 문서 정리",
    "매주 월요일 오전 9시 (2027년 1월 4일(월) 오전 9시부터)",
    "이 폴더의 새 문서를 표로 정리해 줘.",
    "deepseek/deepseek-v4.1",
  ])
  if (process.env.JABISU_SHOT)
    await page.getByTestId("jabisu").screenshot({ path: `${process.env.JABISU_SHOT}-카드.png` })

  const why = "읽은 글에만 적혀 있던 인터넷 주소예요: https://a.example"
  await show(page, { type: "permission", request: { action: "webfetch", attended: true, message: why } })
  await expect(page.getByText(why)).toBeVisible()
})

story("shows what each schedule did, and does what is pressed", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 })
  await show(page, { type: "schedule", now: new Date("2026-12-29T18:00").getTime() })
  const pressed = page.getByTestId("pressed")
  const detail = page.locator('[data-slot="schedule-detail"]')
  await expect(detail.getByText("매주 월·수요일 오전 9시·오후 2시 30분")).toBeVisible()
  await expect(page.getByText("허락을 기다려요")).toBeVisible()
  // What may go out unasked can be seen, and nothing is said of it where there is none.
  await expect(detail.getByText("묻지 않고 쓸 서비스")).toBeVisible()
  await expect(detail.getByText("gmail")).toBeVisible()
  // What the run at work costs is not known yet, and the list has no room for a long time.
  await expect(detail.getByText("약 17원 (지금 하는 일은 끝나면 더해요)")).toBeVisible()
  await expect(page.getByRole("button", { name: /결과보고 내기/ })).toContainText("2027. 1. 4.(월) 오전 9:00")
  if (process.env.JABISU_SHOT) await page.screenshot({ path: `${process.env.JABISU_SHOT}-목록.png` })
  await page.getByRole("button", { name: "대화에서 답하기" }).click()
  await expect(pressed).toHaveText('open "ses_3"')
  await page.getByRole("button", { name: "바꾼 파일 되돌리기 (2)" }).click()
  await expect(pressed).toHaveText("restore 2")
  await page.getByRole("button", { name: "마저 하기" }).click()
  await expect(pressed).toHaveText("resume 2")
  await detail.getByRole("button", { name: "지우기" }).click()
  await expect(pressed).toHaveText("resume 2")
  await page.getByRole("status").getByRole("button", { name: "지우기" }).click()
  await expect(pressed).toHaveText('act "sch_1" remove')

  await page.getByRole("button", { name: /아주 긴 이름/ }).click()
  await expect(page.getByRole("status")).toContainText("잔액이 모자라요")
  await expect(detail.getByText("묻지 않고 쓸 서비스")).toHaveCount(0)
  // A failure is told in red among what came of the runs.
  const failed = detail.getByText("실패", { exact: true })
  const [danger, plain] = await failed.evaluate((element) => {
    const mark = element.parentElement!.appendChild(document.createElement("i"))
    mark.style.color = "var(--v2-state-fg-danger)"
    const colors = [getComputedStyle(mark).color, getComputedStyle(element.parentElement!).color]
    mark.remove()
    return colors
  })
  expect(danger).not.toBe(plain)
  await expect(failed).toHaveCSS("color", danger!)
  await page.getByRole("button", { name: "다시 시작" }).click()
  await expect(pressed).toHaveText('act "sch_3" resume')
  await expect(page.getByText("★", { exact: false })).toHaveCount(0)
})

story("keeps a schedule's name and when it runs to be read in a narrow window", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 })
  await show(page, { type: "schedule", now: new Date("2026-12-29T18:00").getTime() })
  const detail = page.locator('[data-slot="schedule-detail"]')
  const box = async (shown: Locator) => (await shown.boundingBox())!

  const [name, first, last] = [
    detail.getByText("받은 문서 정리", { exact: true }),
    ...["하던 일 멈추기", "지우기"].map((name) => detail.getByRole("button", { name })),
  ]

  // Beside the buttons where there is room for both, and above them where there is not.
  expect((await box(last)).x).toBeGreaterThan((await box(name)).x + (await box(name)).width)
  expect((await box(last)).y).toBe((await box(first)).y)
  await page.setViewportSize({ width: 480, height: 760 })
  const long = detail.getByText("매주 월·수요일 오전 9시·오후 2시 30분")
  // One that waits for an answer has the longest word before when it was, and what it cost after it.
  const past = detail.locator('[data-slot="schedule-run"]').first().getByText("오후 5:00")

  for (const shown of [name, long, past])
    expect(
      await shown.evaluate((item) => item.scrollWidth <= item.clientWidth && item.scrollHeight <= item.clientHeight),
    ).toBe(true)
  expect((await box(name)).width).toBeGreaterThan(140)
  expect((await box(first)).y).toBeGreaterThanOrEqual((await box(name)).y + (await box(name)).height)
  // Each button of what was done holds its own words, of which those that take back files are the longest.
  const buttons = detail.locator('[data-slot="schedule-run"]').getByRole("button")
  await expect(buttons.filter({ hasText: "바꾼 파일 되돌리기 (2)" })).toHaveCount(1)
  for (const button of await buttons.all())
    expect(
      await button.evaluate((item) => {
        const range = document.createRange()
        range.selectNodeContents(item)
        const [words, edge] = [range.getBoundingClientRect(), item.getBoundingClientRect()]
        return [words.top >= edge.top, words.bottom <= edge.bottom, words.left >= edge.left, words.right <= edge.right]
      }),
    ).toEqual([true, true, true, true])
})

story("makes a schedule from a template, and changes one", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 })
  await show(page, { type: "schedule", empty: true, now: new Date("2026-12-29T18:00").getTime() })
  const pressed = page.getByTestId("pressed")
  if (process.env.JABISU_SHOT) await page.screenshot({ path: `${process.env.JABISU_SHOT}-처음.png` })
  await page.getByRole("button", { name: /주간 업무 보고/ }).click()
  await expect(page.getByLabel("이름")).toHaveValue("주간 업무 보고")
  if (process.env.JABISU_SHOT) await page.screenshot({ path: `${process.env.JABISU_SHOT}-양식.png` })
  await page.getByRole("button", { name: "예약하기" }).click()
  await expect(pressed).toContainText('"when":{"type":"days","days":["금"],"times":["16:00"]}')
  await expect(pressed).toContainText("이번 주 업무 보고를 만들어 줘.")

  for (const [name, time] of [
    ["업무 일지 쓰기", "17:50"],
    ["아침 브리핑", "08:50"],
  ] as const) {
    await show(page, { type: "schedule", empty: true, now: new Date("2026-12-29T18:00").getTime() })
    await page.getByRole("button", { name: new RegExp(name) }).click()
    await page.getByRole("button", { name: "예약하기" }).click()
    await expect(pressed).toContainText(`"days":["월","화","수","목","금"],"times":["${time}"]`)
  }
  await show(page, { type: "schedule", empty: true, now: new Date("2026-12-29T18:00").getTime() })
  await page.getByRole("button", { name: /기한 알림/ }).click()
  await expect(page.getByLabel("이름")).toHaveValue("결과보고 내기")
  await expect(page.getByText(/^12월 31일 ?\(목\)까지 내야 할 일을 하루 전에 알려요/)).toBeVisible()
  await page.getByLabel("한 번").last().fill("2027-01-07T09:00")
  await expect(page.getByText(/^1월 8일 ?\(금\)까지 내야 할 일을 하루 전에 알려요/)).toBeVisible()
  if (process.env.JABISU_SHOT) await page.screenshot({ path: `${process.env.JABISU_SHOT}-기한.png` })
  await page.getByRole("button", { name: "예약하기" }).click()
  await expect(pressed).toContainText('"when":{"type":"once","at":"2027-01-07T09:00"}')
  await expect(pressed).toContainText("내일까지 결과보고를 내야 해요.")

  await show(page, { type: "schedule", now: new Date("2026-12-29T18:00").getTime() })
  await page.locator('[data-slot="schedule-detail"]').getByRole("button", { name: "고치기" }).click()
  await page.getByLabel("이름").fill("새 이름")
  await page.getByRole("group", { name: "매주" }).getByRole("button", { name: "금" }).click()
  await page.getByRole("button", { name: "이 시간 빼기" }).last().click()
  await page.getByRole("button", { name: "저장" }).click()
  await expect(pressed).toContainText('"id":"sch_1"')
  await expect(pressed).toContainText('"name":"새 이름"')
  await expect(pressed).toContainText('"days":["월","수","금"],"times":["09:00"]')
  await expect(page.getByText("★", { exact: false })).toHaveCount(0)
})

story("lets the person choose the AI of a schedule, and tells which cannot be used now", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 700 })
  const now = new Date("2026-12-29T18:00").getTime()
  const pressed = page.getByTestId("pressed")
  const ai = page.getByRole("button", { name: /^쓸 AI/ })
  // By its mark, since the window keeps what opens over it from being found by its role.
  const options = page.locator('[role="option"]')
  const detail = page.locator('[data-slot="schedule-detail"]')
  const flash = '"model":{"providerID":"openrouter","id":"deepseek/deepseek-v4.1-flash"}'

  // One who does not touch it gets what is shown.
  await show(page, { type: "schedule", empty: true, now })
  await page.getByRole("button", { name: /업무 일지 쓰기/ }).click()
  await expect(ai).toHaveText("DeepSeek V4.1 Flash (OpenRouter)")
  await page.getByRole("button", { name: "예약하기" }).click()
  await expect(pressed).toContainText(flash)
  await ai.click()
  await expect(options).toHaveText([
    "DeepSeek V4.1 Flash (OpenRouter)",
    "DeepSeek V4.1 Flash (DeepSeek)",
    "Claude Haiku 5.5",
  ])
  await options.filter({ hasText: "Claude Haiku 5.5" }).click()
  await expect(ai).toHaveText("Claude Haiku 5.5")
  await page.getByRole("button", { name: "예약하기" }).click()
  await expect(pressed).toContainText('"model":{"providerID":"openrouter","id":"anthropic/claude-haiku-5.5"}')
  // A reminder has none.
  await page.getByText("알려 주기", { exact: true }).click()
  await expect(ai).toHaveCount(0)
  await page.getByRole("button", { name: "예약하기" }).click()
  await expect(pressed).not.toContainText('"model"')

  await show(page, { type: "schedule", now })
  await expect(detail.getByText("DeepSeek V4.1 Flash (OpenRouter)")).toBeVisible()
  await page.getByRole("button", { name: /아주 긴 이름/ }).click()
  await detail.getByRole("button", { name: "고치기" }).click()
  await expect(ai).toHaveText("Gemini 3.1 Pro Preview Custom Tools (OpenRouter)")
  await expect(ai).toHaveAttribute("data-invalid", "")
  // That it cannot be used is read whole in a narrow window too, however long its name is, and clear of the tick.
  await page.setViewportSize({ width: 480, height: 700 })
  const gone = page.getByText("지금 쓸 수 없어요", { exact: true })
  const cut = (text: Locator) => text.evaluate((shown) => shown.scrollWidth > shown.clientWidth)
  const right = (box: Awaited<ReturnType<Locator["boundingBox"]>>) => box!.x + box!.width
  await gone.scrollIntoViewIfNeeded()
  const form = right(await page.locator('[data-component="schedule-form"]').boundingBox())
  for (const shown of [ai, gone]) expect(right(await shown.boundingBox())).toBeLessThanOrEqual(form)
  await ai.click()
  const first = options.first()
  for (const [width, short] of [
    [560, false],
    [400, true],
  ] as const) {
    await page.setViewportSize({ width, height: 700 })
    await expect.poll(() => cut(first.getByText("Gemini 3.1 Pro", { exact: false }).last())).toBe(short)
    expect(right(await first.getByText("지금 쓸 수 없어요", { exact: true }).boundingBox())).toBeLessThanOrEqual(
      (await first.locator('[data-slot="menu-v2-item-indicator"]').boundingBox())!.x,
    )
  }
  await options.filter({ hasText: "DeepSeek V4.1 Flash (OpenRouter)" }).click()
  await expect(ai).not.toHaveAttribute("data-invalid", "")
  await expect(gone).toHaveCount(0)
  await page.getByRole("button", { name: "저장" }).click()
  await expect(pressed).toContainText('"id":"sch_3"')
  await expect(pressed).toContainText(flash)
  await expect(page.getByText("★", { exact: false })).toHaveCount(0)
})

story("closes a list of choices alone on Escape, and keeps what was written in the window", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 })
  await show(page, { type: "schedule", now: new Date("2026-12-29T18:00").getTime() })
  await page.locator('[data-slot="schedule-detail"]').getByRole("button", { name: "고치기" }).click()
  const name = page.locator("#schedule-name")
  const options = page.locator('[role="option"]')
  await name.fill("새 이름")

  for (const list of [
    page.locator('[data-slot="schedule-when"]').getByRole("button").first(),
    page.getByLabel(/^쓸 AI/),
  ]) {
    const chosen = await list.textContent()
    for (const open of [() => list.click(), () => list.press("Enter")]) {
      await open()
      await expect(options).not.toHaveCount(0)
      await page.keyboard.press("Escape")
      await expect(options).toHaveCount(0)
      await expect(name).toHaveValue("새 이름")
      await expect(list).toHaveText(chosen!)
    }
  }
  // With no list open it closes the window, as before.
  await page.keyboard.press("Escape")
  await expect(name).toHaveCount(0)
})
