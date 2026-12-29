import { Schema } from "effect"
import { createSignal, onCleanup } from "solid-js"
import type { JabisuScheduleNews } from "@opencode/client/promise"
import { useLanguage } from "@/runtime/i18n/language"
import { Persistence } from "@/runtime/persistence/schema"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { usePlatform } from "@/runtime/platform/platform"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useServerCtx } from "@/runtime/server/runtime"
import { useCommand } from "@/shell/commands/command"
import { openNotificationSession } from "@/shell/notifications/notification"
import { showToast } from "@/shell/notifications/toast"
import { useTabs } from "@/shell/tabs/tabs"

// 자비수's schedules run in the desktop's own server while no conversation of theirs is open, so the app asks that
// server what the person should hear of. Each piece is handed out once, whichever window asks first.
const LOOK_MS = 10_000

// After days away there may be many; more than this are told of as one.
const EACH = 3

// Schedules may run as often as asked, so the person hears once a month that they have come to this much.
const MUCH = { won: 10_000, perDollar: 1_400 }

const ToldSchema = Persistence.struct({ month: Schema.String })

const [waiting, setWaiting] = createSignal(0)

/** How many schedules wait for the person's approval. */
export const scheduleWaiting = waiting

/** What a notice says of a run or a reminder. */
export function noticeOf(news: Pick<JabisuScheduleNews, "kind" | "name" | "text" | "outcome" | "note">) {
  // One shown after its time says so, or 「3시 회의」 of yesterday would pass for today's.
  if (news.kind === "remind")
    return {
      title: "jabisu.schedule.remind",
      body: news.note ? `${news.text}\n(${news.note})` : news.text,
    } as const

  if (news.outcome === "waiting") return { title: "jabisu.schedule.waiting", body: news.note } as const

  if (news.outcome === "partly") return { title: "jabisu.schedule.partly", body: news.note } as const

  if (news.outcome === "failed") return { title: "jabisu.schedule.failed", body: news.note } as const

  if (news.outcome === "stopped") return { title: "jabisu.schedule.stopped", body: news.note } as const

  return { title: "jabisu.schedule.done", body: news.note } as const
}

/** Tells of what schedules did, in a notification while the window is away and in the window otherwise. */
export function ScheduleNews() {
  const language = useLanguage()
  const platform = usePlatform()
  const servers = useServers()
  const tabs = useTabs()
  const command = useCommand()
  const server = () => servers.visible.find((conn) => ServerConnection.builtin(conn))
  const ctx = useServerCtx(server)
  const [told, setTold] = persisted(Persist.global("jabisu.schedule.much"), ToldSchema, { month: "" })

  const tell = (news: JabisuScheduleNews) => {
    const conn = server()
    const notice = noticeOf(news)
    const title = language.t(notice.title, { name: news.name })
    const description = notice.body ?? (news.outcome === "waiting" ? language.t("jabisu.schedule.waiting.hint") : "")

    const open = () => {
      if (conn && news.session) openNotificationSession(tabs, ServerConnection.key(conn), news.session)
      else command.trigger("schedule.open")
    }

    void platform.notify(title, description, open)
    showToast({
      title,
      description,
      // A reminder, or a question, is not to be missed while the person looks elsewhere.
      persistent: news.kind === "remind" || news.outcome === "waiting",
      actions: [{ label: language.t(news.session ? "common.open" : "jabisu.schedule.see"), onClick: open }],
    })
  }

  const look = async () => {
    const api = ctx()?.sdk.api

    if (!api) return
    const list = await api.jabisu.schedule.list({}).catch(() => undefined)

    if (!list) return
    setWaiting(list.schedules.filter((item) => item.runs[0]?.outcome === "waiting").length)

    const now = new Date()
    const month = `${now.getFullYear()}-${now.getMonth() + 1}`
    const won = list.spent * MUCH.perDollar

    if (won > MUCH.won && told.month !== month) {
      setTold("month", month)
      showToast({
        title: language.t("jabisu.schedule.much", { won: Math.round(won).toLocaleString("ko-KR") }),
        description: language.t("jabisu.schedule.much.hint"),
        persistent: true,
        actions: [{ label: language.t("jabisu.schedule.see"), onClick: () => command.trigger("schedule.open") }],
      })
    }
    const all = await api.jabisu.schedule.news({}).catch(() => [])
    const kept = all.length > EACH ? all.filter((news) => news.outcome === "waiting").slice(0, EACH) : all

    if (all.length > kept.length)
      showToast({
        title: language.t("jabisu.schedule.many", { count: all.length }),
        persistent: true,
        actions: [{ label: language.t("jabisu.schedule.see"), onClick: () => command.trigger("schedule.open") }],
      })
    for (const news of kept) tell(news)
  }

  // One look at a time, so that a slow one is not overtaken.
  let timer: ReturnType<typeof setTimeout> | undefined

  const next = () => {
    timer = setTimeout(() => void look().finally(next), LOOK_MS)
  }

  next()
  onCleanup(() => clearTimeout(timer))

  return null
}
