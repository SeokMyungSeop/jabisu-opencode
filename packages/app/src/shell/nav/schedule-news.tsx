import { createSignal, onCleanup } from "solid-js"
import type { JabisuScheduleNews } from "@opencode/client/promise"
import { useLanguage } from "@/runtime/i18n/language"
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

const [waiting, setWaiting] = createSignal(0)

/** How many schedules wait for the person's approval. */
export const scheduleWaiting = waiting

/** What a notice says of a run or a reminder. */
export function noticeOf(news: Pick<JabisuScheduleNews, "kind" | "name" | "text" | "outcome" | "note">) {
  if (news.kind === "remind") return { title: "jabisu.schedule.remind", body: news.text } as const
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
    for (const news of await api.jabisu.schedule.news({}).catch(() => [])) tell(news)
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
