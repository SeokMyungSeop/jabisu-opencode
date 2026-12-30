import type { Page } from "@playwright/test"
import { expect, sourceURL, story } from "../../storybook/playwright/story"
import type { Context } from "@opencode/gui-extensions/sdk"

const source = (path: string) => sourceURL(new URL(path, import.meta.url))

const modules = {
  fixture: source("./extension-host.fixture.tsx"),
  file: source("../../gui-extensions/src/file/index.ts"),
  view: source("../../gui-extensions/src/file/artifact-view.tsx"),
  office: source("../../gui-extensions/src/microsoft-office/index.ts"),
  officeRenderer: source("../../gui-extensions/src/microsoft-office/renderer.tsx"),
  text: source("../../gui-extensions/src/document-text/index.ts"),
  textRenderer: source("../../gui-extensions/src/document-text/renderer.tsx"),
}

/** Shows a file as the file panel does, with the extensions that open documents. */
async function show(page: Page, path: string, bytes: Uint8Array) {
  await page.evaluate(
    async ({ modules, path, content }) => {
      const [fixture, file, view, office, officeRenderer, text, textRenderer] = await Promise.all([
        import(modules.fixture),
        import(modules.file),
        import(modules.view),
        import(modules.office),
        import(modules.officeRenderer),
        import(modules.text),
        import(modules.textRenderer),
      ])

      const { release, container } = fixture.mountExtensions({
        definitions: [
          // The one that shows a damaged file's text comes first, as extensions may.
          { ...text.default, renderer: async () => textRenderer },
          { ...office.default, renderer: async () => officeRenderer },
          {
            ...file.default,
            renderer: async () => ({
              default: (ctx: Context) =>
                ctx.add(fixture.Slot, {
                  at: "window.bottom",
                  render: () =>
                    fixture.createComponent(view.default, {
                      path,
                      content: { type: "binary", encoding: "base64", content, mimeType: "application/octet-stream" },
                    }),
                }),
            }),
          },
        ],
      })

      container.dataset.testid = "document"
      container.style.cssText = "position: fixed; inset: 0; display: flex; flex-direction: column; background: white"
      release()
    },
    { modules, path, content: Buffer.from(bytes).toString("base64") },
  )

  return page.getByTestId("document")
}

/** The beginning of a Word document, as a download that broke off leaves it: a part, without the list of them. */
function cut(texts: readonly string[]) {
  const name = Buffer.from("word/document.xml")

  const part = Buffer.from(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${texts.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join("")}`,
  )

  const header = Buffer.alloc(30)

  header.write("PK\x03\x04", "latin1")
  // More than there is.
  header.writeUInt32LE(part.length + 100, 18)
  header.writeUInt32LE(part.length + 100, 22)
  header.writeUInt16LE(name.length, 26)

  return Buffer.concat([header, name, part])
}

// Any story loads the app styles; the file then takes the page over.
story.beforeEach(({ mount }) => mount("ui-line-comment--editor").then(() => undefined))

story("shows the text that is left of a Word document cut short, and that it is not all", async ({ page }) => {
  const shown = await show(page, "방문.docx", cut(["방문 1", "방문 2"]))

  await expect(shown.getByText("방문 1", { exact: true })).toBeVisible()
  await expect(shown.getByText("끝부분이 잘렸거나", { exact: false }).first()).toBeVisible()
  await expect(shown.getByText("Text only", { exact: false })).toBeVisible()
  await expect(shown.getByText("Binary file", { exact: false })).toHaveCount(0)
})

story("says that a document with no text left is cut short or damaged", async ({ page }) => {
  const shown = await show(page, "방문.docx", cut([]))

  await expect(shown.getByText("cut short or damaged", { exact: false })).toBeVisible()
  await expect(shown.getByText("Binary file", { exact: false })).toHaveCount(0)
})
