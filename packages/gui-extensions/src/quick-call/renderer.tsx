import { lazy, Suspense } from "solid-js"
import { SettingsPage, type Setup } from "../sdk"
import type definition from "./index"

const QuickCallSection = lazy(() => import("./section"))

const setup: Setup<typeof definition> = (ctx) => {
  // The key, the icon and the start with Windows are 자비수's on Windows; main provides them nowhere else.
  if (ctx.desktop?.os !== "windows" || ctx.build.channel !== "jabisu") return
  const quickCall = ctx.uses.quickCall

  ctx.add(SettingsPage, {
    id: "quick-call",
    page: "general",
    available: "desktop",
    get title() {
      return ctx.t("section")
    },
    get entries() {
      return [
        {
          id: "settings-quick-call-shortcut",
          title: ctx.t("shortcut.title"),
          description: ctx.t("shortcut.description"),
          keywords: "단축키 바로 부르기 shortcut hotkey global",
        },
        {
          id: "settings-quick-call-background",
          title: ctx.t("background.title"),
          description: ctx.t("background.description"),
          keywords: "트레이 아이콘 닫기 tray background",
        },
        {
          id: "settings-quick-call-login",
          title: ctx.t("login.title"),
          description: ctx.t("login.description"),
          keywords: "시작 프로그램 자동 실행 startup autostart",
        },
      ]
    },
    render: () => (
      <Suspense>
        <QuickCallSection quickCall={quickCall} />
      </Suspense>
    ),
  })
}

export default setup
