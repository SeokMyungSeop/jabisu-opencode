import { createSignal, Show } from "solid-js"
import { useQueryClient } from "@tanstack/solid-query"
import { isInvalidRequestError, type SessionInfo } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { displayName } from "@opencode/ui/project-avatar"
import { TextField } from "@opencode/ui/text-field"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { ServerConnection } from "@/runtime/server/registry"
import type { ServerCtx } from "@/runtime/server/runtime"
import { sessionTreeIDs } from "@/session/requests/session-request-tree"
import { sessionLabel } from "@/session/title"
import { showToast } from "@/shell/notifications/toast"
import type { LocalProject } from "@/shell/state/layout"
import { useTabs } from "@/shell/tabs/tabs"
import { notifySessionTabsRemoved } from "@/shell/titlebar/session-events"
import { pathKey } from "@/workspaces/path-key"

// What the server says went wrong with a 작업실, worded for the user.
const PROBLEMS = ["name", "taken", "busy", "in_use", "missing"] as const

type Problem = (typeof PROBLEMS)[number]

const problem = (error: unknown): Problem | undefined => {
  if (!isInvalidRequestError(error)) return
  const kind = error.kind?.replace(/^jabisu_workroom_/, "")

  return PROBLEMS.find((item) => item === kind)
}

const parent = (directory: string) => directory.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]*$/, "")

/**
 * 「이름 바꾸기」 and 「작업실 삭제」 for a 작업실 in the left list. A 작업실 made with 「새 작업실」 is renamed and thrown away
 * with its folder; a folder the user added from elsewhere only changes its name in the list or leaves the list.
 */
export function useWorkroomActions(input: {
  server: () => ServerConnection.Any | undefined
  ctx: () => ServerCtx | undefined
}) {
  const dialog = useDialog()
  const language = useLanguage()
  const platform = usePlatform()
  const tabs = useTabs()
  const queryClient = useQueryClient()

  const describe = (error: unknown, fallback: string) => {
    const kind = problem(error)

    return kind ? language.t(`jabisu.room.error.${kind}`) : error instanceof Error ? error.message : fallback
  }

  // Whether 「새 작업실」 made the folder, so the server may rename it and the desktop may throw it away.
  const owned = async (project: LocalProject) => {
    const ctx = input.ctx()
    const conn = input.server()

    if (!ctx || !conn || !ServerConnection.local(conn)) return false
    const reply = await ctx.sdk.api.jabisu.workroom.root().catch(() => undefined)

    return !!reply && pathKey(parent(project.worktree)) === pathKey(reply.root)
  }

  // The renamed folder takes the old one's place in the list, and drafts written for it follow it.
  const relocate = (ctx: ServerCtx, conn: ServerConnection.Any, from: string, to: string) => {
    const index = ctx.projects.list().findIndex((item) => pathKey(item.worktree) === pathKey(from))
    const last = ctx.projects.last()

    ctx.projects.remove(from)
    ctx.projects.open(to)

    if (index >= 0) ctx.projects.move(to, index)

    if (last && pathKey(last) === pathKey(from)) ctx.projects.touch(to)

    for (const tab of tabs.store)
      if (tab.type === "draft" && tab.directory && pathKey(tab.directory) === pathKey(from))
        tabs.updateDraft(tab.draftID, { directory: to })

    void queryClient.invalidateQueries({ queryKey: ["home-sessions", conn] })
  }

  const renameFolder = async (project: LocalProject, name: string) => {
    const ctx = input.ctx()
    const conn = input.server()

    if (!ctx || !conn) return
    const renamed = await ctx.sdk.api.jabisu.workroom.rename({ directory: project.worktree, name })
    relocate(ctx, conn, project.worktree, renamed.directory)
  }

  // Same as the project settings: a project the server knows keeps its name there, any other one in the app.
  const renameInList = async (project: LocalProject, name: string) => {
    const ctx = input.ctx()

    if (!ctx) return

    if (project.id && project.id !== "global") {
      ctx.sync.project.update(await ctx.sdk.api.project.update({ projectID: project.id, name }))

      return
    }

    ctx.sync.project.meta(project.worktree, { name })
  }

  function RenameDialog(props: { project: LocalProject; owned: boolean }) {
    const [name, setName] = createSignal(displayName(props.project))
    const [error, setError] = createSignal<string>()
    const [saving, setSaving] = createSignal(false)

    const save = async (event?: SubmitEvent) => {
      event?.preventDefault()
      const next = name().trim()

      if (!next || next === displayName(props.project)) return dialog.close()
      setSaving(true)
      setError(undefined)
      await (props.owned ? renameFolder(props.project, next) : renameInList(props.project, next))
        .then(() => dialog.close())
        .catch((cause: unknown) => setError(describe(cause, language.t("jabisu.room.failed.rename"))))
        .finally(() => setSaving(false))
    }

    return (
      <Dialog fit>
        <DialogHeader hideClose>
          <DialogTitleGroup
            title={language.t("jabisu.room.rename.title")}
            description={language.t(props.owned ? "jabisu.room.rename.owned" : "jabisu.room.rename.listOnly")}
          />
        </DialogHeader>
        <form class="contents" onSubmit={(event) => void save(event)}>
          <DialogBody class="px-5 pb-2">
            <TextField
              autofocus
              label={language.t("jabisu.room.rename.label")}
              value={name()}
              onChange={(value) => {
                setName(value)
                setError(undefined)
              }}
              validationState={error() ? "invalid" : undefined}
              error={error()}
            />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button type="submit" variant="contrast" disabled={saving() || !name().trim()}>
              {language.t("jabisu.room.rename.save")}
            </Button>
          </DialogFooter>
        </form>
      </Dialog>
    )
  }

  // Deletes conversations and closes their tabs. Returns how many could not be deleted.
  const forget = async (ctx: ServerCtx, conn: ServerConnection.Any, sessions: readonly SessionInfo[]) => {
    const all = ctx.data.session.list()

    const results = await Promise.all(
      sessions.map((session) =>
        ctx.data.session.remove(session.id).then(
          () => {
            notifySessionTabsRemoved({
              server: ServerConnection.key(conn),
              directory: session.location.directory,
              sessionIDs: sessionTreeIDs(all, session.id),
            })

            return true
          },
          () => false,
        ),
      ),
    )

    void queryClient.invalidateQueries({ queryKey: ["home-sessions", conn] })

    return results.filter((done) => !done).length
  }

  // Leaves the list; a draft written for the folder closes with it.
  const leave = (ctx: ServerCtx, project: LocalProject) => {
    ctx.projects.close(project.worktree)

    // From the end, so closing one leaves the others' places unchanged.
    for (let index = tabs.store.length - 1; index >= 0; index--) {
      const tab = tabs.store[index]

      if (tab?.type === "draft" && tab.directory && pathKey(tab.directory) === pathKey(project.worktree))
        tabs.closeTab(index)
    }
  }

  function DeleteDialog(props: { project: LocalProject; owned: boolean; sessions: readonly SessionInfo[] }) {
    const [busy, setBusy] = createSignal(false)
    // The recycle bin is the desktop's; a folder on another computer only leaves the list.
    const trash = () => props.owned && !!platform.trashWorkroom

    const keep = () => {
      const ctx = input.ctx()

      if (ctx) leave(ctx, props.project)
      dialog.close()
    }

    const fail = (description: string) =>
      showToast({ variant: "error", title: language.t("jabisu.room.failed.delete"), description })

    // The server first stops what it runs in the folder and refuses while the AI works there; then the desktop moves
    // the folder to the recycle bin, which fails while a file in it is open.
    const throwAway = async () => {
      const ctx = input.ctx()
      const bin = platform.trashWorkroom

      if (!ctx || !bin) return
      setBusy(true)

      const released = await ctx.sdk.api.jabisu.workroom.release({ directory: props.project.worktree }).then(
        () => true,
        (cause: unknown) => {
          fail(describe(cause, language.t("jabisu.room.failed.delete")))

          return false
        },
      )

      const trashed = released ? await bin(props.project.worktree).catch(() => undefined) : false

      setBusy(false)

      if (!released) return

      if (trashed === undefined) return fail(language.t("jabisu.room.error.in_use"))

      if (!trashed) return fail(language.t("jabisu.room.error.missing"))

      // The folder is gone, so its conversations go with it, as the dialog warned.
      const conn = input.server()
      const left = conn ? await forget(ctx, conn, props.sessions) : 0

      if (left > 0)
        showToast({
          variant: "error",
          title: language.t("jabisu.room.failed.conversations"),
          description: language.t("jabisu.room.failed.conversations.description", { count: left }),
        })

      leave(ctx, props.project)
      dialog.close()
    }

    const description = () => {
      if (trash()) return language.t("jabisu.room.delete.owned")

      return language.t(props.owned ? "jabisu.room.delete.kept" : "jabisu.room.delete.listOnly")
    }

    return (
      <Dialog fit>
        <DialogHeader hideClose>
          <DialogTitleGroup
            title={language.t("jabisu.room.delete.title", { name: displayName(props.project) })}
            description={description()}
          />
        </DialogHeader>
        <Show when={trash() && props.sessions.length > 0}>
          <DialogBody class="px-5 pb-2">
            <p
              role="alert"
              class="m-0 rounded-[8px] bg-v2-state-bg-danger px-3 py-2 text-[13px] font-[600] text-v2-state-fg-danger"
            >
              {language.t("jabisu.room.delete.conversations", { count: props.sessions.length })}
            </p>
          </DialogBody>
        </Show>
        <DialogFooter>
          <Button variant="ghost" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Show
            when={trash()}
            fallback={
              <Button variant="danger" onClick={keep}>
                {language.t("jabisu.room.delete.confirm")}
              </Button>
            }
          >
            <Button variant="neutral" disabled={busy()} onClick={keep}>
              {language.t("jabisu.room.delete.keepFolder")}
            </Button>
            <Button variant="danger" disabled={busy()} onClick={() => void throwAway()}>
              {language.t("jabisu.room.delete.withFolder")}
            </Button>
          </Show>
        </DialogFooter>
      </Dialog>
    )
  }

  // 「대화 꺼내기」: reads the conversations packed in the folder in, and says how many came.
  const unpack = async (project: LocalProject) => {
    const ctx = input.ctx()
    const conn = input.server()

    if (!ctx || !conn) return
    await ctx.sdk.api.jabisu.workroom.unpack({ directory: project.worktree }).then(
      (result) => {
        void queryClient.invalidateQueries({ queryKey: ["home-sessions", conn] })
        result.brought.forEach((id) => void ctx.data.session.message.reload(id).catch(() => {}))
        showToast({
          variant: result.brought.length > 0 ? "success" : "default",
          title:
            result.brought.length > 0
              ? language.t("jabisu.room.unpack.done", { count: result.brought.length })
              : language.t(result.kept > 0 ? "jabisu.room.unpack.kept" : "jabisu.room.unpack.none"),
        })
      },
      (cause: unknown) =>
        showToast({ variant: "error", title: describe(cause, language.t("jabisu.room.unpack.failed")) }),
    )
  }

  function PackDialog(props: { project: LocalProject; count: number }) {
    const [busy, setBusy] = createSignal(false)

    const confirm = async () => {
      const ctx = input.ctx()

      if (!ctx) return dialog.close()
      setBusy(true)
      await ctx.sdk.api.jabisu.workroom.pack({ directory: props.project.worktree }).then(
        (result) =>
          showToast({
            variant: "success",
            title: language.t("jabisu.room.pack.done", { count: result.packed }),
            description: result.folder,
          }),
        (cause: unknown) =>
          showToast({ variant: "error", title: describe(cause, language.t("jabisu.room.pack.failed")) }),
      )
      setBusy(false)
      dialog.close()
    }

    return (
      <Dialog fit>
        <DialogHeader hideClose>
          <DialogTitleGroup
            title={language.t("jabisu.room.pack.title", { name: displayName(props.project) })}
            description={language.t("jabisu.room.pack.description", { count: props.count })}
          />
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="contrast" disabled={busy() || props.count === 0} onClick={() => void confirm()}>
            {language.t("jabisu.room.pack")}
          </Button>
        </DialogFooter>
      </Dialog>
    )
  }

  function RetitleDialog(props: { session: SessionInfo }) {
    const [title, setTitle] = createSignal(sessionLabel(props.session, language.t("jabisu.nav.newConversation")))
    const [saving, setSaving] = createSignal(false)

    const save = async (event?: SubmitEvent) => {
      event?.preventDefault()
      const ctx = input.ctx()
      const conn = input.server()
      const next = title().trim()

      if (!ctx || !conn || !next || next === sessionLabel(props.session, language.t("jabisu.nav.newConversation")))
        return dialog.close()
      setSaving(true)
      await ctx.sdk.api.session
        .update({ sessionID: props.session.id, title: next })
        .then(() => {
          ctx.data.session.remember({ ...(ctx.data.session.get(props.session.id) ?? props.session), title: next })
          // Renaming advances the conversation's time on the server; read it again so the list keeps its order.
          ctx.data.session.invalidate(props.session.id)
          void ctx.data.session.sync(props.session.id).catch(() => {})
          queryClient.setQueryData<SessionInfo[]>(["home-sessions", conn], (current) =>
            current?.map((item) => (item.id === props.session.id ? { ...item, title: next } : item)),
          )
          dialog.close()
        })
        .catch((cause: unknown) => {
          showToast({
            variant: "error",
            title: language.t("jabisu.conversation.failed.rename"),
            description: cause instanceof Error ? cause.message : undefined,
          })
        })
        .finally(() => setSaving(false))
    }

    return (
      <Dialog fit>
        <DialogHeader hideClose>
          <DialogTitleGroup title={language.t("jabisu.conversation.rename.title")} />
        </DialogHeader>
        <form class="contents" onSubmit={(event) => void save(event)}>
          <DialogBody class="px-5 pb-2">
            <TextField autofocus label={language.t("jabisu.room.rename.label")} value={title()} onChange={setTitle} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button type="submit" variant="contrast" disabled={saving() || !title().trim()}>
              {language.t("jabisu.room.rename.save")}
            </Button>
          </DialogFooter>
        </form>
      </Dialog>
    )
  }

  function ForgetDialog(props: { session: SessionInfo }) {
    const [busy, setBusy] = createSignal(false)

    const confirm = async () => {
      const ctx = input.ctx()
      const conn = input.server()

      if (!ctx || !conn) return dialog.close()

      // Deleting stops nothing on its own, so a conversation at work is left alone until it finishes.
      if (ctx.data.session.status(props.session.id) === "running") {
        showToast({
          variant: "error",
          title: language.t("jabisu.conversation.failed.delete"),
          description: language.t("jabisu.conversation.error.busy"),
        })

        return dialog.close()
      }

      setBusy(true)
      const left = await forget(ctx, conn, [props.session])
      setBusy(false)

      if (left > 0) showToast({ variant: "error", title: language.t("jabisu.conversation.failed.delete") })
      dialog.close()
    }

    return (
      <Dialog fit>
        <DialogHeader hideClose>
          <DialogTitleGroup
            title={language.t("jabisu.conversation.delete.title", {
              name: sessionLabel(props.session, language.t("jabisu.nav.newConversation")),
            })}
            description={language.t("jabisu.conversation.delete.description")}
          />
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="danger" disabled={busy()} onClick={() => void confirm()}>
            {language.t("jabisu.conversation.delete")}
          </Button>
        </DialogFooter>
      </Dialog>
    )
  }

  return {
    rename: async (project: LocalProject) => {
      const made = await owned(project)
      void dialog.show(() => <RenameDialog project={project} owned={made} />)
    },
    remove: async (project: LocalProject, sessions: readonly SessionInfo[]) => {
      const made = await owned(project)
      void dialog.show(() => <DeleteDialog project={project} owned={made} sessions={sessions} />)
    },
    /** 「대화 담기」: writes the room's conversations into its folder, after saying they will travel with it. */
    pack: (project: LocalProject, sessions: readonly SessionInfo[]) =>
      void dialog.show(() => <PackDialog project={project} count={sessions.length} />),
    unpack,
    /** 「대화 이름 바꾸기」 for one conversation in the list. */
    retitle: (session: SessionInfo) => void dialog.show(() => <RetitleDialog session={session} />),
    /** 「대화 삭제」 for one conversation in the list; its 작업실 and files stay. */
    forget: (session: SessionInfo) => void dialog.show(() => <ForgetDialog session={session} />),
  }
}
