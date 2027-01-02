import { lazy, onCleanup, Suspense } from "solid-js"
import { onIdle, SettingsPage, type Setup } from "../sdk"
import type definition from "./index"

const LawSection = lazy(() => import("./section"))

const setup: Setup<typeof definition> = (ctx) => {
  // The key belongs to the desktop's own server, whose sessions use the law tools.
  if (!ctx.desktop) return

  // Compile the section while the app idles, so Settings opens whole instead of pushing down what is below it.
  onCleanup(onIdle(() => void LawSection.preload()))

  ctx.add(SettingsPage, {
    id: "law",
    page: "general",
    available: "desktop",
    get title() {
      return ctx.t("section")
    },
    get entries() {
      return [{ id: "settings-law-key", title: ctx.t("key.title") }]
    },
    render: () => (
      <Suspense>
        <LawSection />
      </Suspense>
    ),
  })
}

export default setup
