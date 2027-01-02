import { showToast } from "@opencode/ui/toast"
import { createSignal, lazy, onCleanup, Suspense } from "solid-js"
import { builtin } from "../builtin-server"
import { createKeyed, onIdle, SettingsPage, type ServerRef, type Setup } from "../sdk"
import type { HandedOver } from "./contract"
import type definition from "./index"

const QuickCallSection = lazy(() => import("./section"))

const setup: Setup<typeof definition> = (ctx) => {
  // The key, the icon and the start with Windows are 자비수's on Windows; main provides them nowhere else.
  if (ctx.desktop?.os !== "windows" || ctx.build.channel !== "jabisu") return

  // Compile the section while the app idles, so Settings opens whole instead of pushing down what is below it.
  onCleanup(onIdle(() => void QuickCallSection.preload()))
  const quickCall = ctx.uses.quickCall
  const [given, setGiven] = createSignal<readonly HandedOver[]>([])

  const client = () => {
    const live = quickCall()

    return live.status === "active" ? live.value : undefined
  }

  // What Explorer handed over opens a 「새 작업실」 with it attached; the person then says what to do with it.
  const open = async (server: ServerRef, items: readonly HandedOver[]) => {
    const { root } = await server.client.jabisu.workroom.root()
    ctx.layout.draft(server.id, root, undefined, { workroom: true, attach: items })
  }

  createKeyed(client, (current) => {
    const take = () =>
      void current.take().then((items) => {
        if (items.length > 0) setGiven((waiting) => [...waiting, ...items])
      })

    void current.on("given", take)
    // The app may have been started by it.
    take()
  })

  createKeyed(
    () => (given().length > 0 ? builtin(ctx.servers) : undefined),
    (server) => {
      const items = given()
      setGiven([])
      void open(server, items).catch(() => showToast({ variant: "error", title: ctx.t("menu.failed") }))
    },
  )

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
        {
          id: "settings-quick-call-menu",
          title: ctx.t("menu.title"),
          description: ctx.t("menu.description"),
          keywords: "탐색기 오른쪽 클릭 우클릭 맡기기 explorer context menu",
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
