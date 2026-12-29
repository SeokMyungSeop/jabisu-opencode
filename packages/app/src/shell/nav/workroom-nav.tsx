import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, startTransition, type JSX } from "solid-js"
import { Schema } from "effect"
import { useQuery } from "@tanstack/solid-query"
import type { SessionInfo } from "@opencode/client/promise"
import { JabisuSyncRpc } from "@opencode/schema/jabisu-sync"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Icon, type IconProps } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Menu } from "@opencode/ui/menu"
import { displayName } from "@opencode/ui/project-avatar"
import { ACCOUNT, signOut as signOutOf } from "@opencode/gui-extensions/account"
import { homeSessionQuery, homeSessions } from "@/home/sessions/query"
import { useNewWorkroom } from "@/new-session/workroom"
import { openProviderConnect } from "@/providers/connect/open"
import { usePlatform } from "@/runtime/platform/platform"
import { showToast } from "@/shell/notifications/toast"
import { useLanguage } from "@/runtime/i18n/language"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { Persistence } from "@/runtime/persistence/schema"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useServerCtx } from "@/runtime/server/runtime"
import { sessionLabel } from "@/session/title"
import { useSettingsDialog } from "@/settings/command"
import { useSettingsSurface, type SettingsExtensionTab } from "@/settings/surface"
import { useCommand } from "@/shell/commands/command"
import { useSessionTabAvatarState } from "@/shell/layout/project-avatar-state"
import type { LocalProject } from "@/shell/state/layout"
import { useLayout } from "@/shell/state/layout"
import { useTabs } from "@/shell/tabs/tabs"
import { pathKey } from "@/workspaces/path-key"
import { useWorkroomActions } from "./workroom-actions"
import { roomWhere, showWorkrooms, whereBy, type RoomWhere, type Showing, type Where } from "./workroom-marks"
import { MoveToCloudDialog, type MoveChoice } from "./workroom-move"
import { scheduleWaiting } from "./schedule-news"
import { groupWorkrooms, type Workroom } from "./workrooms"

// Conversations an open room lists before 「더 보기」.
const SHOWN = 6

const JIPHYEONJEON = "jiphyeonjeon.open"

const SCHEDULE = "schedule.open"

// SAFETY: the id of the 「설정 › 계정」 page the sync extension adds on the desktop; without that page settings open
// on their first tab.
const SYNC_PAGE = "sync" as SettingsExtensionTab

const SHOWINGS = ["all", "kept", "here"] as const satisfies readonly Showing[]

const SHOWING_LABEL = {
  all: "jabisu.nav.showing.all",
  kept: "jabisu.nav.showing.kept",
  here: "jabisu.nav.showing.here",
} as const satisfies Record<Showing, string>

const WHERE_LABEL = {
  kept: "jabisu.nav.where.kept",
  held: "jabisu.nav.where.held",
  here: "jabisu.nav.where.here",
} as const satisfies Record<Where, string>

const NO_MARKS: JabisuSyncRpc.Marks = { on: false, kept: [], held: [] }

// How often the list asks where conversations stand: a turn's upload and a receive from another PC change it. The
// plugin answers from its own records on this PC, so asking is cheap.
const MARKS_EVERY = 10_000

const NavSchema = Persistence.struct({
  open: Schema.Boolean,
  width: Schema.Number,
})

/** Whether 자비수's 작업실 list shows and how wide it is, kept across restarts. */
export function createWorkroomNavState() {
  const [state, setState] = persisted(Persist.global("jabisu.nav"), NavSchema, { open: true, width: 248 })

  return {
    open: () => state.open,
    width: () => state.width,
    toggle: () => setState("open", !state.open),
    resize: (width: number) => setState("width", width),
  }
}

export type WorkroomNavState = ReturnType<typeof createWorkroomNavState>

// Rooms fixed to the top of the list, by folder.
const PinSchema = Persistence.struct({
  rooms: Persistence.record(Persistence.fallback(Schema.Boolean, () => false)),
})

/** The pin beside a 작업실 fixed to the top. */
function PinMark(props: { label: string }) {
  return (
    <svg
      role="img"
      aria-label={props.label}
      viewBox="0 0 16 16"
      class="size-3 shrink-0 text-v2-icon-icon-base"
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <title>{props.label}</title>
      <path d="M6 2h4l-.6 4.2 2.1 2.3H4.5l2.1-2.3L6 2Z" />
      <path d="M8 8.5V14" />
    </svg>
  )
}

function NavButton(props: {
  icon: IconProps["name"] | JSX.Element
  label: string
  hint?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      class="group flex h-8 w-full shrink-0 items-center gap-2 rounded-[6px] px-2 text-[13px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
      onClick={() => props.onClick()}
    >
      {typeof props.icon === "string" ? (
        <Icon name={props.icon as IconProps["name"]} size="small" class="shrink-0 text-v2-icon-icon-base" />
      ) : (
        props.icon
      )}
      <span class="min-w-0 truncate">{props.label}</span>
      <Show when={props.hint}>
        {(hint) => (
          <span class="ms-auto shrink-0 text-[12px] text-v2-text-text-faint" aria-hidden="true">
            <bdi dir="ltr">{hint()}</bdi>
          </span>
        )}
      </Show>
    </button>
  )
}

/** The clock beside 「예약」, which the icon set has none of. */
function ClockMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      class="size-4 shrink-0 text-v2-icon-icon-base"
      fill="none"
      stroke="currentColor"
      stroke-width="1.3"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <circle cx="8" cy="8" r="5.4" />
      <path d="M8 4.9V8l2.1 1.4" />
    </svg>
  )
}

/** The person beside the account row. */
function PersonMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      class="size-4 shrink-0 text-v2-icon-icon-base"
      fill="none"
      stroke="currentColor"
      stroke-width="1.3"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <circle cx="8" cy="5.6" r="2.6" />
      <path d="M2.9 13.4a5.1 5.1 0 0 1 10.2 0" />
    </svg>
  )
}

/** Asks before signing out: the conversations stay on this PC, and keeping them in the account stops until then. */
function SignOutDialog(props: { onConfirm: () => void }) {
  const dialog = useDialog()
  const language = useLanguage()

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup
          title={language.t("jabisu.nav.account.signOut.title")}
          description={language.t("jabisu.nav.account.signOut.description")}
        />
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button
          variant="contrast"
          onClick={() => {
            dialog.close()
            props.onConfirm()
          }}
        >
          {language.t("jabisu.nav.account.signOut")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

/** Where a conversation is, at the end of its row: a cloud, a question mark, or this PC. */
function WhereMark(props: { where: Where; label?: string }) {
  return (
    <svg
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : true}
      viewBox="0 0 16 16"
      class="size-3.5 shrink-0"
      classList={{
        "text-v2-text-text-accent": props.where === "kept",
        "text-v2-text-text-faint": props.where === "here",
        "text-v2-text-text-base": props.where === "held",
      }}
      fill="none"
      stroke="currentColor"
      stroke-width="1.3"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      {/* A direct child of the svg, as in PinMark: inside a Show it would be an HTML title, which shows no tooltip. */}
      <title>{props.label}</title>
      <Show when={props.where === "kept"}>
        <path d="M4.6 12.5h6.9a2.6 2.6 0 0 0 .5-5.15A4 4 0 0 0 4.3 6.6 3 3 0 0 0 4.6 12.5Z" />
      </Show>
      <Show when={props.where === "here"}>
        <rect x="2.5" y="3.5" width="11" height="7" rx="1" />
        <path d="M6 13h4M8 10.5V13" />
      </Show>
      <Show when={props.where === "held"}>
        <circle cx="8" cy="8" r="5.5" />
        <path d="M6.6 6.4a1.5 1.5 0 1 1 2.2 1.3c-.5.3-.8.6-.8 1.1M8 10.9v.1" />
      </Show>
    </svg>
  )
}

/**
 * A 작업실's folder: the plain folder, or with a cloud inside when 「내 클라우드」 has its conversations, all of them
 * (the folder in the cloud's color) or some. Drawn on the folder icon's own 20-unit grid so the two line up.
 */
function RoomFolder(props: { where?: RoomWhere; label?: string }) {
  return (
    <Show
      when={props.where === "kept" || props.where === "some"}
      fallback={<Icon name="folder" size="small" class="shrink-0 text-v2-icon-icon-base" />}
    >
      <svg
        role="img"
        aria-label={props.label}
        viewBox="0 0 20 20"
        class="size-3.5 shrink-0"
        classList={{
          "text-v2-text-text-accent": props.where === "kept",
          "text-v2-icon-icon-base": props.where === "some",
        }}
        fill="none"
        stroke="currentColor"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <title>{props.label}</title>
        <path d="M2.08301 2.91675V16.2501H17.9163V5.41675H9.99967L8.33301 2.91675H2.08301Z" />
        <g
          transform="translate(5.1 6.2) scale(0.62)"
          stroke-width="1.6"
          class="text-v2-text-text-accent"
          fill={props.where === "kept" ? "currentColor" : "none"}
          fill-opacity="0.3"
        >
          <path d="M4.6 12.5h6.9a2.6 2.6 0 0 0 .5-5.15A4 4 0 0 0 4.3 6.6 3 3 0 0 0 4.6 12.5Z" />
        </g>
      </svg>
    </Show>
  )
}

/** The light beside a conversation, or a closed 작업실, the AI is working in. */
function WorkingDot() {
  const language = useLanguage()

  return (
    <span
      role="img"
      aria-label={language.t("jabisu.nav.working")}
      title={language.t("jabisu.nav.working")}
      // 녹청색 (verdigris), apart from the theme's green so the light reads as 「at work」 rather than 「done」.
      class="size-2 shrink-0 rounded-full bg-[#14a08f] shadow-[0_0_6px_#14a08f] motion-safe:animate-pulse"
    />
  )
}

/**
 * 자비수's left-hand list, as in Claude and ChatGPT: 「새 작업실」, conversation search and 집현전 on top, then every
 * 작업실 with its conversations. The room of the conversation on screen opens by itself.
 */
export function WorkroomNav() {
  const language = useLanguage()
  const command = useCommand()
  const layout = useLayout()
  const servers = useServers()
  const tabs = useTabs()
  const openSettings = useSettingsDialog()
  const settings = useSettingsSurface()
  const dialog = useDialog()
  const platform = usePlatform()
  const openWorkroom = useNewWorkroom()

  // The tab on screen: its server lists the rooms, and its folder or conversation is the one marked.
  const current = createMemo(() => {
    const route = layout.route()

    if (route.type === "session") return { server: route.server, session: route.sessionId }

    if (route.type !== "draft") return

    const draft = tabs.store.find((tab) => tab.type === "draft" && tab.draftID === route.draftID)

    return draft?.type === "draft" ? { server: draft.server, directory: draft.directory } : undefined
  })

  const server = createMemo(() => {
    const key = current()?.server

    return servers.visible.find((conn) => ServerConnection.key(conn) === key) ?? servers.visible[0]
  })

  const ctx = useServerCtx(server)
  const load = useQuery(() => homeSessionQuery(ctx(), server()))
  const actions = useWorkroomActions({ server, ctx })
  // The room whose 「상단 고정·이름 바꾸기·작업실 삭제」 menu is open, from its ⋯ button or a right click.
  const [menu, setMenu] = createSignal<string>()
  // The conversation whose 「대화 이름 바꾸기·대화 삭제」 menu is open.
  const [conversationMenu, setConversationMenu] = createSignal<string>()
  const working = (sessionID: string) => ctx()?.data.session.status(sessionID) === "running"
  const [pins, setPins] = persisted(Persist.global("jabisu.pins"), PinSchema, { rooms: {} })
  const pinned = (project: LocalProject) => pins.rooms[pathKey(project.worktree)] === true

  const rooms = createMemo(() => {
    const context = ctx()

    if (!context) return []

    return groupWorkrooms(
      context.projects.list(),
      homeSessions(context, load.isPending ? [] : (load.data?.() ?? [])),
      pinned,
    )
  })

  // The room holding the tab on screen.
  const here = createMemo(() => {
    const now = current()

    if (!now) return

    if ("directory" in now) return now.directory ? pathKey(now.directory) : undefined

    const room = rooms().find((item) => item.sessions.some((session) => session.id === now.session))

    return room ? pathKey(room.project.worktree) : undefined
  })

  // Where each conversation stands, as the 자비수 account plugin on this PC's own server records it. Another server,
  // or a PC that neither keeps nor receives, tells nothing apart, and the list then looks as it always did.
  const own = () => {
    const conn = server()

    return !!conn && ServerConnection.builtin(conn)
  }

  const marks = useQuery(() => ({
    queryKey: ["jabisu-sync-marks", server()] as const,
    enabled: !!ctx() && own(),
    refetchInterval: MARKS_EVERY,
    retry: false,
    // A read that fails throws, so the last marks stay until the next read instead of the list losing them.
    queryFn: async () => {
      const context = ctx()

      if (!context) return NO_MARKS

      return context.sdk.api
        .rpc(JabisuSyncRpc.Definition)
        .marks({}, { location: { directory: context.data.location.default().directory } })
    },
  }))

  // Who is signed in to the 자비수 account on this PC, for the row above 「설정」. A server without the account plugin
  // answers nothing, and the row stays away.
  const who = useQuery(() => ({
    queryKey: ["jabisu-account-who", server()] as const,
    enabled: !!ctx() && own(),
    refetchInterval: MARKS_EVERY,
    retry: false,
    queryFn: async () => {
      const context = ctx()

      if (!context) return null

      return context.sdk.api
        .rpc(JabisuSyncRpc.Definition)
        .who({}, { location: { directory: context.data.location.default().directory } })
    },
  }))

  const signedIn = () => (who.isPending ? undefined : who.data) ?? undefined

  // Signed in, the account row opens a menu, by either mouse button, as other apps' account rows do.
  const [accountMenu, setAccountMenu] = createSignal(false)

  // Signing out removes the account's credential on this PC, as 「설정 › 공급자」 does; the server then lists the
  // providers and models again without it.
  const signOut = async () => {
    const context = ctx()

    if (!context) return
    await signOutOf({ client: context.sdk.api, data: context.data })
    await Promise.all([who.refetch(), marks.refetch()])
    showToast({ variant: "success", icon: "circle-check", title: language.t("jabisu.nav.account.signOut.done") })
  }

  const askSignOut = () =>
    void dialog.show(() => (
      <SignOutDialog
        onConfirm={() =>
          void signOut().catch((cause: unknown) =>
            showToast({
              variant: "error",
              title: language.t("jabisu.nav.account.signOut.failed"),
              description: cause instanceof Error ? cause.message : undefined,
            }),
          )
        }
      />
    ))

  const openAccount = () => {
    const conn = server()

    if (!conn) return

    openProviderConnect({
      dialog,
      server: conn,
      integration: ACCOUNT,
      onClose: () => {
        void who.refetch()
        void marks.refetch()
      },
    })
  }

  // A choice in 「설정 › 계정」 changes where conversations stand: read again once the person is back from settings.
  createEffect(
    on(
      () => layout.route().type === "settings",
      (open, was) => {
        if (!was || open) return
        void marks.refetch()
        void who.refetch()
      },
      { defer: true },
    ),
  )

  // A turn that ends here goes up a moment later: look twice soon after, instead of at the next turn of the clock.
  const busy = createMemo(
    () =>
      rooms()
        .flatMap((room) => room.sessions)
        .filter((session) => working(session.id)).length,
  )
  createEffect(
    on(
      busy,
      (now, before) => {
        if (before === undefined || now >= before) return
        const looks = [1_500, 4_000].map((after) => setTimeout(() => void marks.refetch(), after))
        onCleanup(() => looks.forEach(clearTimeout))
      },
      { defer: true },
    ),
  )

  // Reading `data` suspends while the first read is on its way.
  const known = () => (marks.isPending ? undefined : marks.data) ?? NO_MARKS

  // An office PC's 작업실 stay on this PC until the person moves one to 「내 클라우드」 (명상, 2026-12-14); one moved
  // follows by itself from then on, so the menu offers the move only for the others.
  const movedRooms = createMemo(() => new Set((known().rooms ?? []).map((room) => pathKey(room))))

  // A moved room is offered again while a conversation of it is still on this PC only (one the person left out, or
  // one that showed something new since), so the person can still choose for it.
  const movable = (room: Workroom<LocalProject>) =>
    known().on &&
    known().office === true &&
    (!movedRooms().has(pathKey(room.project.worktree)) ||
      room.sessions.some((session) => where()(session.id) !== "kept"))

  const askMove = (room: Workroom<LocalProject>) => {
    const context = ctx()

    if (!context) return

    const location = { directory: context.data.location.default().directory }
    const name = displayName(room.project)
    const rpc = () => context.sdk.api.rpc(JabisuSyncRpc.Definition)

    const move = async (choice: MoveChoice) => {
      try {
        await rpc().move(
          { directory: room.project.worktree, upload: [...choice.upload], here: [...choice.here], confirmed: true },
          { location },
        )
        showToast({ variant: "success", icon: "circle-check", title: language.t("jabisu.move.done", { room: name }) })
      } catch (cause) {
        // A refused conversation leaves the rest moved: the list is read again either way.
        showToast({
          variant: "error",
          title: language.t("jabisu.move.failed"),
          description: cause instanceof Error ? cause.message : undefined,
        })
      } finally {
        void marks.refetch()
      }
    }

    void dialog.show(() => (
      <MoveToCloudDialog
        room={name}
        look={() => rpc().look({ sessions: room.sessions.map((session) => session.id) }, { location })}
        move={move}
      />
    ))
  }

  const told = () => known().on
  const where = createMemo(() => whereBy(known()))
  // 「전체」 on every start, so no conversation is out of sight unless the person just chose so.
  const [showing, setShowing] = createSignal<Showing>("all")

  const shown = createMemo(() => {
    const now = current()

    return showWorkrooms(rooms(), told() ? showing() : "all", where(), {
      session: now && "session" in now ? now.session : undefined,
      room: (room) => pathKey(room.project.worktree) === here(),
    })
  })

  const waiting = createMemo(() =>
    told() ? rooms().reduce((sum, room) => sum + room.sessions.filter((s) => where()(s.id) === "held").length, 0) : 0,
  )

  const whereLabel = (kind: Where) => language.t(WHERE_LABEL[kind])

  // Rooms the user opened or closed; the others follow the tab on screen.
  const [toggled, setToggled] = createSignal<Record<string, boolean>>({})
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({})

  const isOpen = (room: Workroom<LocalProject>) => {
    const key = pathKey(room.project.worktree)

    return toggled()[key] ?? key === here()
  }

  const toggle = (room: Workroom<LocalProject>) => {
    const key = pathKey(room.project.worktree)
    const open = isOpen(room)
    setToggled((all) => ({ ...all, [key]: !open }))
  }

  const openSession = (room: Workroom<LocalProject>, session: SessionInfo) => {
    const conn = server()
    const context = ctx()

    if (!conn || !context) return
    void context.data.session.message.sync(session.id).catch(() => undefined)
    void startTransition(() => {
      const tab = tabs.addSessionTab({ server: ServerConnection.key(conn), sessionId: session.id })
      tabs.select(tab)
      context.data.session.remember(session)
      context.projects.open(room.project.worktree)
      context.projects.touch(room.project.worktree)
    })
  }

  const newConversation = (room: Workroom<LocalProject>) => {
    const conn = server()
    const context = ctx()

    if (!conn || !context) return
    context.projects.open(room.project.worktree)
    context.projects.touch(room.project.worktree)
    void tabs.newDraft({ server: ServerConnection.key(conn), directory: room.project.worktree })
  }

  const row = "flex h-8 w-full min-w-0 items-center gap-2 rounded-[6px] px-2 text-start text-[13px]"

  const accountRow =
    "flex h-8 w-full shrink-0 items-center gap-2 rounded-[6px] px-2 text-start text-[13px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"

  const Room = (props: { room: Workroom<LocalProject> }): JSX.Element => {
    const key = () => pathKey(props.room.project.worktree)
    const all = () => expanded()[key()] === true
    const shown = () => (all() ? props.room.sessions : props.room.sessions.slice(0, SHOWN))

    // Only where this PC keeps conversations: the folder tells at a glance what 「내 클라우드」 has of the room.
    const mark = () => (told() ? roomWhere(props.room.sessions, where(), movedRooms().has(key())) : undefined)

    const markLabel = () => {
      const now = mark()

      if (now?.where === "kept") return language.t("jabisu.nav.room.kept")

      if (now?.where === "some") return language.t("jabisu.nav.room.some", { kept: now.kept, here: now.here })

      return undefined
    }

    return (
      <div class="flex flex-col gap-0.5">
        <div
          class="group/room relative"
          data-menu={menu() === key()}
          onContextMenu={(event) => {
            event.preventDefault()
            setMenu(key())
          }}
        >
          <button
            type="button"
            class={`${row} pe-8 text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover`}
            classList={{ "font-[600]": key() === here() }}
            aria-expanded={isOpen(props.room)}
            title={props.room.project.worktree}
            onClick={() => toggle(props.room)}
          >
            <RoomFolder where={mark()?.where} label={markLabel()} />
            <span class="min-w-0 truncate">{displayName(props.room.project)}</span>
            <Show when={props.room.pinned}>
              <PinMark label={language.t("jabisu.room.pinned")} />
            </Show>
            {/* A closed room still shows that the AI is at work in one of its conversations. */}
            <Show when={!isOpen(props.room) && props.room.sessions.some((session) => working(session.id))}>
              <WorkingDot />
            </Show>
            <Show when={!isOpen(props.room) && props.room.sessions.length > 0}>
              <span class="ms-auto shrink-0 text-[12px] font-[400] text-v2-text-text-faint group-hover/room:invisible group-data-[menu=true]/room:invisible">
                {language.t("jabisu.nav.count", { count: props.room.sessions.length })}
              </span>
            </Show>
          </button>
          <div class="absolute inset-y-0 end-1 flex items-center opacity-0 group-hover/room:opacity-100 group-data-[menu=true]/room:opacity-100 focus-within:opacity-100">
            <Menu
              gutter={4}
              modal={false}
              placement="bottom-end"
              open={menu() === key()}
              onOpenChange={(open) => setMenu(open ? key() : undefined)}
            >
              <Menu.Trigger
                as={IconButton}
                variant="ghost-muted"
                size="small"
                icon={<Icon name="outline-dots" />}
                aria-label={language.t("jabisu.nav.menu")}
              />
              <Menu.Portal>
                <Menu.Content>
                  <Show when={movable(props.room)}>
                    <Menu.Item onSelect={() => askMove(props.room)}>{language.t("jabisu.room.move")}</Menu.Item>
                    <Menu.Separator />
                  </Show>
                  <Menu.Item onSelect={() => setPins("rooms", key(), !props.room.pinned)}>
                    {language.t(props.room.pinned ? "jabisu.room.unpin" : "jabisu.room.pin")}
                  </Menu.Item>
                  <Menu.Item onSelect={() => void actions.rename(props.room.project)}>
                    {language.t("jabisu.room.rename")}
                  </Menu.Item>
                  <Menu.Separator />
                  <Menu.Item onSelect={() => actions.pack(props.room.project, props.room.sessions)}>
                    {language.t("jabisu.room.pack")}
                  </Menu.Item>
                  <Menu.Item onSelect={() => void actions.unpack(props.room.project)}>
                    {language.t("jabisu.room.unpack")}
                  </Menu.Item>
                  <Menu.Separator />
                  <Menu.Item onSelect={() => void actions.remove(props.room.project, props.room.sessions)}>
                    {language.t("jabisu.room.delete")}
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu>
          </div>
        </div>
        <Show when={isOpen(props.room)}>
          <div class="ms-[15px] flex flex-col gap-0.5 border-s border-v2-border-border-base ps-2">
            <For each={shown()}>
              {(session) => {
                const active = () => {
                  const now = current()

                  return !!now && "session" in now && now.session === session.id
                }

                const state = useSessionTabAvatarState(
                  () => {
                    const conn = server()

                    // SAFETY: rows render only while rooms() has a server context, so the empty key that matches no
                    // server is never what the state looks up.
                    return conn ? ServerConnection.key(conn) : ("" as ServerConnection.Key)
                  },
                  () => session.id,
                  () => true,
                  () => session,
                )

                return (
                  <div
                    class="group/conversation relative"
                    data-menu={conversationMenu() === session.id}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      setConversationMenu(session.id)
                    }}
                  >
                    <button
                      type="button"
                      class={`${row} pe-8`}
                      classList={{
                        "bg-v2-background-bg-accent/12 font-[600] text-v2-text-text-accent-hover": active(),
                        "text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover": !active(),
                      }}
                      aria-current={active() ? "page" : undefined}
                      onClick={() => openSession(props.room, session)}
                    >
                      <span class="min-w-0 truncate">
                        {sessionLabel(session, language.t("jabisu.nav.newConversation"))}
                      </span>
                      {/* The row's end: the AI's light or the new-answer dot, then where the conversation is. */}
                      <span class="ms-auto flex shrink-0 items-center gap-1.5">
                        <Show
                          when={state.loading()}
                          fallback={
                            <Show when={state.unread() && !active()}>
                              <span
                                class="size-1.5 shrink-0 rounded-full bg-v2-text-text-accent group-hover/conversation:invisible"
                                title={language.t("jabisu.nav.unread")}
                              />
                            </Show>
                          }
                        >
                          <WorkingDot />
                        </Show>
                        <Show when={told()}>
                          <WhereMark where={where()(session.id)} label={whereLabel(where()(session.id))} />
                        </Show>
                      </span>
                    </button>
                    <div class="absolute inset-y-0 end-1 flex items-center opacity-0 group-hover/conversation:opacity-100 group-data-[menu=true]/conversation:opacity-100 focus-within:opacity-100">
                      <Menu
                        gutter={4}
                        modal={false}
                        placement="bottom-end"
                        open={conversationMenu() === session.id}
                        onOpenChange={(open) => setConversationMenu(open ? session.id : undefined)}
                      >
                        <Menu.Trigger
                          as={IconButton}
                          variant="ghost-muted"
                          size="small"
                          icon={<Icon name="outline-dots" />}
                          aria-label={language.t("jabisu.nav.conversationMenu")}
                        />
                        <Menu.Portal>
                          <Menu.Content>
                            <Show when={told() && where()(session.id) === "held"}>
                              <Menu.Item onSelect={() => settings.open(SYNC_PAGE)}>
                                {language.t("jabisu.nav.where.choose")}
                              </Menu.Item>
                              <Menu.Separator />
                            </Show>
                            <Menu.Item onSelect={() => actions.retitle(session)}>
                              {language.t("jabisu.conversation.rename")}
                            </Menu.Item>
                            <Menu.Separator />
                            <Menu.Item onSelect={() => actions.forget(session)}>
                              {language.t("jabisu.conversation.delete")}
                            </Menu.Item>
                          </Menu.Content>
                        </Menu.Portal>
                      </Menu>
                    </div>
                  </div>
                )
              }}
            </For>
            <Show when={props.room.sessions.length > SHOWN}>
              <button
                type="button"
                class={`${row} text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover`}
                onClick={() => setExpanded((list) => ({ ...list, [key()]: !all() }))}
              >
                {all()
                  ? language.t("jabisu.nav.less")
                  : language.t("jabisu.nav.more", { count: props.room.sessions.length - SHOWN })}
              </button>
            </Show>
            <button
              type="button"
              class={`${row} text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover`}
              onClick={() => newConversation(props.room)}
            >
              <Icon name="edit" size="small" class="shrink-0" />
              <span class="min-w-0 truncate">{language.t("jabisu.nav.newConversation")}</span>
            </button>
          </div>
        </Show>
      </div>
    )
  }

  return (
    <nav
      aria-label={language.t("jabisu.nav.label")}
      data-component="jabisu-nav"
      class="flex size-full min-h-0 flex-col gap-0.5"
      // The browser's own menu here offers only 「Select All」; a 작업실 opens its own menu instead.
      onContextMenu={(event) => event.preventDefault()}
    >
      {/* 자비수's 「새 작업실」 heads the list in its sun color, the one accent on screen. */}
      <button
        type="button"
        data-action="jabisu-new-workroom"
        class="mb-2 flex h-9 w-full shrink-0 items-center justify-center gap-1.5 rounded-full bg-v2-background-bg-contrast text-[14px] font-[700] tracking-[-0.02em] text-v2-text-text-contrast shadow-[var(--v2-elevation-button-contrast)] hover:brightness-125"
        onClick={() => void openWorkroom(current()?.server)}
      >
        <Icon name="plus" size="small" class="shrink-0" />
        <span class="min-w-0 truncate">{language.t("jabisu.workroom.new")}</span>
      </button>
      {/* With a 자비수 account keeping conversations: every conversation, the kept ones, or this PC's only. */}
      <Show when={told()}>
        <div
          role="radiogroup"
          aria-label={language.t("jabisu.nav.showing.label")}
          data-component="jabisu-nav-showing"
          class="mb-2 flex h-7 shrink-0 items-stretch rounded-full border border-v2-border-border-base p-0.5 text-[12px]"
        >
          <For each={SHOWINGS}>
            {(kind) => (
              <button
                type="button"
                role="radio"
                aria-checked={showing() === kind}
                data-showing={kind}
                class="flex min-w-0 flex-1 items-center justify-center gap-1 rounded-full px-1"
                classList={{
                  "bg-v2-overlay-simple-overlay-pressed font-[600] text-v2-text-text-base": showing() === kind,
                  "text-v2-text-text-muted hover:text-v2-text-text-base": showing() !== kind,
                }}
                onClick={() => setShowing(kind)}
              >
                <Show when={kind !== "all"}>
                  <WhereMark where={kind === "kept" ? "kept" : "here"} />
                </Show>
                <span class="min-w-0 truncate">{language.t(SHOWING_LABEL[kind])}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
      <NavButton
        icon="magnifying-glass"
        label={language.t("jabisu.nav.search")}
        hint={command.keybind("command.palette")}
        onClick={() => command.trigger("command.palette")}
      />
      {/* 집현전 lives on the desktop's own server, so its command exists only in the desktop app. */}
      <Show when={command.options.some((option) => option.id === JIPHYEONJEON)}>
        <NavButton
          icon="archive"
          label={language.t("jabisu.nav.jiphyeonjeon")}
          onClick={() => command.trigger(JIPHYEONJEON)}
        />
      </Show>
      <Show when={command.options.some((option) => option.id === SCHEDULE)}>
        <NavButton
          icon={<ClockMark />}
          label={language.t("jabisu.nav.schedule")}
          hint={scheduleWaiting() ? language.t("jabisu.nav.schedule.waiting", { count: scheduleWaiting() }) : undefined}
          onClick={() => command.trigger(SCHEDULE)}
        />
      </Show>
      <div class="mt-4 mb-1 shrink-0 px-2 text-[12px] font-[600] text-v2-text-text-faint">
        {language.t("jabisu.nav.workrooms")}
      </div>
      <div class="-me-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto pe-1">
        <Show when={waiting() > 0}>
          <button
            type="button"
            data-action="jabisu-nav-waiting"
            class={`${row} shrink-0 text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover`}
            onClick={() => settings.open(SYNC_PAGE)}
          >
            <WhereMark where="held" />
            <span class="min-w-0 truncate">{language.t("jabisu.nav.where.waiting", { count: waiting() })}</span>
          </button>
        </Show>
        <For each={shown()}>{(room) => <Room room={room} />}</For>
        <Show when={ctx() && rooms().length === 0}>
          <p class="px-2 text-[12px] text-v2-text-text-faint">{language.t("jabisu.nav.empty")}</p>
        </Show>
        <Show when={rooms().length > 0 && shown().length === 0}>
          <p class="px-2 text-[12px] text-v2-text-text-faint">
            {language.t(showing() === "kept" ? "jabisu.nav.showing.kept.empty" : "jabisu.nav.showing.here.empty")}
          </p>
        </Show>
      </div>
      <div class="mt-2 flex shrink-0 flex-col gap-0.5 border-t border-v2-border-border-base pt-2">
        {/* The person's account, where other apps show it: 「로그인」 until they sign in, then who they are. */}
        <Show when={signedIn()}>
          {(account) => (
            <Show
              when={account().connected}
              fallback={
                <button
                  type="button"
                  data-action="jabisu-nav-account"
                  class={`${accountRow} font-[600]`}
                  title={language.t("jabisu.nav.account.title")}
                  onClick={openAccount}
                >
                  <PersonMark />
                  <span class="min-w-0 truncate">{language.t("jabisu.nav.account.signIn")}</span>
                </button>
              }
            >
              <Menu gutter={4} modal={false} placement="top-start" open={accountMenu()} onOpenChange={setAccountMenu}>
                <Menu.Trigger
                  data-action="jabisu-nav-account"
                  class={accountRow}
                  title={language.t("jabisu.nav.account.title")}
                  onContextMenu={(event: MouseEvent) => {
                    event.preventDefault()
                    setAccountMenu(true)
                  }}
                >
                  <PersonMark />
                  <span class="min-w-0 truncate">{account().email ?? language.t("jabisu.nav.account.signedIn")}</span>
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Content>
                    <Menu.Item onSelect={() => settings.open(SYNC_PAGE)}>
                      {language.t("jabisu.nav.account.settings")}
                    </Menu.Item>
                    <Show when={account().web}>
                      {(web) => (
                        <Menu.Item onSelect={() => platform.openExternal(web())}>
                          {language.t("jabisu.nav.account.web")}
                        </Menu.Item>
                      )}
                    </Show>
                    <Menu.Separator />
                    <Menu.Item onSelect={askSignOut}>{language.t("jabisu.nav.account.signOut")}</Menu.Item>
                  </Menu.Content>
                </Menu.Portal>
              </Menu>
            </Show>
          )}
        </Show>
        <NavButton icon="settings-gear" label={language.t("sidebar.settings")} onClick={() => openSettings()} />
      </div>
    </nav>
  )
}
