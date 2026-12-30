import type { ToastOptions } from "@opencode/ui/toast"
import { expect, mock, test } from "bun:test"
import { Command, type Registry } from "../sdk"
import en from "./i18n/en"
import ko from "./i18n/ko"

const toasts: ToastOptions[] = []

await mock.module("@opencode/ui/toast", () => ({ showToast: (options: ToastOptions) => toasts.push(options) }))

const setup = (await import("./renderer")).default

// Main keeps the picture in the home while the pictures folder cannot be reached, so only the file itself is certain.
test.each([
  { language: "Korean", words: ko },
  { language: "English", words: en },
])("a report says in $language where the picture is, wherever main saved it", async ({ words }) => {
  const file = "C:\\Users\\명상\\자비수 오류 캡처\\오류-20261230-090000.png"
  const commands: Command[] = []
  const strings: Record<string, string> = words
  toasts.length = 0
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: a report uses only these of the context.
  setup({
    add: (registry: Registry<Command>, command: () => Command) => {
      if (registry === Command) commands.push(command())
    },
    build: { version: "0.0.0" },
    system: { openExternal: () => {} },
    t: (key: string, params: Record<string, string> = {}) =>
      Object.entries(params).reduce((text, [name, value]) => text.replace(`{{${name}}}`, value), strings[key] ?? key),
    uses: { capture: () => ({ status: "active", value: { window: async () => file } }) },
  } as unknown as Parameters<typeof setup>[0])

  await commands.find((command) => command.id === "report")!.run()

  expect(toasts.map((toast) => toast.description)).toEqual([expect.stringContaining(file)])
})
