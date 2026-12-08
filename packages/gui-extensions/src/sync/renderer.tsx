import { lazy, Suspense } from "solid-js"
import { SettingsPage, type Setup } from "../sdk"
import type definition from "./index"

const SyncPage = lazy(() => import("./page"))

const setup: Setup<typeof definition> = (ctx) => {
  // What this PC keeps is known to the desktop's own server, whose engine runs here.
  if (!ctx.desktop) return

  ctx.add(SettingsPage, {
    id: "sync",
    icon: "refresh",
    available: "desktop",
    get title() {
      return ctx.t("title")
    },
    get entries() {
      return [
        { id: "sync", title: ctx.t("title"), keywords: "sync 연동 보관 계정 다른 PC 사무실" },
        { id: "settings-sync-held", title: ctx.t("held.title", { count: "" }) },
        { id: "settings-sync-local", title: ctx.t("local.title", { count: "" }) },
      ]
    },
    render: () => (
      <Suspense>
        <SyncPage />
      </Suspense>
    ),
  })
}

export default setup
