import type { Page } from "@playwright/test"
import { expect, sourceURL, story } from "../../storybook/playwright/story"
import type { Shown } from "./jabisu.fixture"

const source = (path: string) => sourceURL(new URL(path, import.meta.url))

const modules = {
  fixture: source("./jabisu.fixture.tsx"),
  notes: source("../../gui-extensions/src/updater/whats-new.tsx"),
}

async function show(page: Page, shown: Shown) {
  await page.evaluate(
    async ({ modules, shown }) => {
      const [fixture, notes] = await Promise.all([import(modules.fixture), import(modules.notes)])
      fixture.show(shown, notes.DialogReleaseNotes)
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
