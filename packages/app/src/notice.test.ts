import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "bun:test"

const read = (file: string) => readFileSync(join(import.meta.dir, "../../..", file), "utf8").replaceAll("\r\n", "\n")

/** What a rule of 자비수's own style says, by the start of its selector. */
const rule = (selector: string) => {
  const css = read("packages/app/src/jabisu.css")
  const at = css.indexOf(selector)
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at))
}

// A reminder stays until it is closed. It lay over what a schedule would do and over 「예약하기」, and pressing it closed
// the window with all that was written in it.
test("a notice stands clear of a card that asks and of a dialog's buttons", () => {
  expect(rule('body:has([data-component="dock-prompt"]) .toast-v2-region')).toContain("bottom: max(24px, calc(100dvh")
  const dialog = rule('body:has([data-component="dialog-v2"]) .toast-v2-region')
  expect(dialog).toContain("right: auto !important")
  expect(dialog).toContain("left: 24px !important")
  expect(dialog).toContain("bottom: 24px !important")
  // The names the rules go by are those the parts carry.
  expect(read("packages/ui/src/feedback/toast/toast.tsx")).toContain('"toast-v2-region"')
  expect(read("packages/ui/src/overlays/dialog/dialog.tsx")).toContain('data-component="dialog-v2"')
})

test("pressing a notice leaves the dialog open", () => {
  const dialog = read("packages/ui/src/overlays/dialog/dialog.tsx")
  const outside = dialog.slice(
    dialog.indexOf("onPointerDownOutside"),
    dialog.indexOf("classList", dialog.indexOf("onPointerDownOutside")),
  )
  expect(outside).toContain('closest(".toast-v2-region")')
  expect(outside).toMatch(/if \(local\.preventBackdropDismiss \|\| notice\) event\.preventDefault\(\)/)
})
