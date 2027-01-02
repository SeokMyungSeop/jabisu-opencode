import { lazy, onCleanup, Suspense } from "solid-js"
import { onIdle, SettingsPage, type Setup } from "../sdk"
import type definition from "./index"

const SyncPage = lazy(() => import("./page"))

const setup: Setup<typeof definition> = (ctx) => {
  // What this PC keeps is known to the desktop's own server, whose engine runs here.
  if (!ctx.desktop) return

  // Compile the page while the app idles, so Settings opens with it drawn.
  onCleanup(onIdle(() => void SyncPage.preload()))

  // The person's account comes first in Settings, as in other apps: signing in, then what the account keeps.
  ctx.add(SettingsPage, {
    id: "sync",
    icon: "lock",
    first: true,
    available: "desktop",
    get title() {
      return ctx.t("title")
    },
    get entries() {
      return [
        {
          id: "sync",
          title: ctx.t("title"),
          keywords: "account login sign in sync 계정 로그인 연동 보관 다른 PC 사무실",
        },
        { id: "settings-account-signin", title: ctx.t("account.signin.title") },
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
