import { createResource, onCleanup } from "solid-js"
import type { JabisuScheduleList } from "@opencode/client/promise"
import { showToast } from "@opencode/ui/toast"
import { useMutation } from "@tanstack/solid-query"
import { builtin, locationOf } from "../builtin-server"
import { useExtension, type DialogHandle, type ServerRef } from "../sdk"
import type definition from "./index"
import type { Say } from "./form"
import { ScheduleWindow } from "./window"

// A run at work moves on while the window shows, so it is read again this often.
const REFRESH_MS = 2_000

/** The 「예약」 window over the desktop's own server, which keeps the schedules on this PC. */
export default function Manager(props: { dialog: DialogHandle }) {
  const ctx = useExtension<typeof definition>()

  // SAFETY: every key the window asks for is in the extension's words; it is handed them so that a test can show it.
  const t = ((key: string, params?: Record<string, string | number>) =>
    ctx.t(key as Parameters<typeof ctx.t>[0], params as Parameters<typeof ctx.t>[1])) as Say

  const [list, { mutate, refetch }] = createResource(
    () => builtin(ctx.servers),
    (server) => server.client.jabisu.schedule.list({ location: locationOf(server) }),
  )

  const [work] = createResource(
    () => builtin(ctx.servers),
    (server) => server.client.jabisu.work.get({ location: locationOf(server) }),
  )

  const timer = setInterval(() => void refetch(), REFRESH_MS)

  onCleanup(() => clearInterval(timer))

  const change = useMutation(() => ({
    mutationFn: async (body: (server: ServerRef) => Promise<JabisuScheduleList | undefined>) => {
      const server = builtin(ctx.servers)
      const next = server && (await body(server))

      if (next) mutate(next)

      return next
    },
    onError: (error) => showToast({ variant: "error", title: ctx.t("failed"), description: error.message }),
  }))

  const run = (body: (server: ServerRef) => Promise<JabisuScheduleList | undefined>) =>
    change.mutateAsync(body).catch(() => undefined)

  const open = (session: string) => {
    const server = builtin(ctx.servers)

    if (!server) return
    ctx.sessions.open(server.id, session)
    props.dialog.close()
  }

  return (
    <ScheduleWindow
      data={list.latest}
      t={t}
      locale={ctx.locale.locale()}
      now={() => new Date()}
      room={ctx.sessions.current()?.directory ?? work.latest?.jabisu.path ?? ""}
      busy={change.isPending}
      pick={async () => ctx.desktop?.chooseFolder(ctx.t("form.room.pick"))}
      models={async (id) => {
        const server = builtin(ctx.servers)

        // Without them it is kept with the AI it has, or would have had.
        return server?.client.jabisu.schedule.models({ location: locationOf(server), id }).catch(() => undefined)
      }}
      open={open}
      act={(schedule, action) =>
        void run((server) =>
          server.client.jabisu.schedule.act({ location: locationOf(server), id: schedule.id, action }),
        ).then((next) => {
          if (next && action === "now" && schedule.kind === "work")
            showToast({ variant: "success", title: ctx.t("started.title"), description: ctx.t("started.hint") })
        })
      }
      save={async (value) => {
        const before = new Set(list.latest?.schedules.map((item) => item.id))

        const next = await run((server) =>
          server.client.jabisu.schedule.save({ location: locationOf(server), ...value }),
        )

        return next && (value.id ?? next.schedules.find((item) => !before.has(item.id))?.id)
      }}
      restore={(item) =>
        void run(async (server) => {
          const { files, left, again } = await server.client.jabisu.schedule.restore({
            location: locationOf(server),
            run: item.id,
          })

          if (files.length)
            showToast({
              variant: "success",
              title: ctx.t(again ? "redone.title" : "restored.title"),
              description: ctx.t(again ? "redone.hint" : "restored.hint", { files: files.join(", ") }),
            })
          if (left.length)
            showToast({
              variant: "error",
              title: ctx.t("restored.left.title"),
              description: ctx.t("restored.left.hint", { files: left.join(", ") }),
            })

          return undefined
        })
      }
      resume={(item) =>
        void run(async (server) => {
          const { session } = await server.client.jabisu.schedule.continue({
            location: locationOf(server),
            run: item.id,
          })

          open(session)

          return undefined
        })
      }
    />
  )
}
