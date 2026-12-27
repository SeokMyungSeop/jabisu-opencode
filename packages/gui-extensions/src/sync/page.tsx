import { createResource, createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import { Button } from "@opencode/ui/button"
import { Checkbox } from "@opencode/ui/checkbox"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Switch } from "@opencode/ui/switch"
import { showToast } from "@opencode/ui/toast"
import { useMutation } from "@tanstack/solid-query"
import type { RpcCallOptions, RpcClient } from "@opencode/client/promise"
import { JabisuSyncRpc } from "@opencode/schema/jabisu-sync"
import { builtin, locationOf } from "../builtin-server"
import { useExtension, type ServerRef } from "../sdk"
import { ACCOUNT, signOut } from "./account"
import type definition from "./index"

// The reasons the 자비수 account plugin names, each with its own words here. Another name shows as it is.
const REASONS = [
  "email",
  "people",
  "amounts",
  "draft",
  "marker-in-answer",
  "pasted-document",
  "attachment",
  "resident-number",
  "phone",
  "card",
  "account",
  "license",
  "passport",
  "address",
  "secret",
  "marker",
  "document-number",
  "large-attachment",
  "size",
  "gone",
  "wiped",
  "chosen",
] as const

type Reason = (typeof REASONS)[number]

const isReason = (value: string): value is Reason => REASONS.some((each) => each === value)

type Client = RpcClient<typeof JabisuSyncRpc.Definition>

// How often the page looks again while signed out: the sign-in happens in the app's own dialog, which tells it nothing.
const LOOK_EVERY = 3_000

/** 「설정 › 계정」: whether this PC keeps its conversations, and the ones that wait for the person or stay here. */
export default function SyncPage() {
  const ctx = useExtension<typeof definition>()

  const client = (server: ServerRef) => server.client.rpc(JabisuSyncRpc.Definition)

  const [status, { mutate, refetch }] = createResource(
    () => builtin(ctx.servers),
    (server) => client(server).status({}, { location: locationOf(server) }),
  )

  const look = setInterval(() => {
    if (status.error || status.loading || status.latest?.connected !== false) return
    void refetch()
  }, LOOK_EVERY)

  onCleanup(() => clearInterval(look))

  // The waiting conversations the person ticked to keep; the rest stay on this PC when they decide.
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set())

  const act = useMutation(() => ({
    mutationFn: async (input: {
      run: (rpc: Client, options: RpcCallOptions) => Promise<JabisuSyncRpc.Status>
      done?: string
    }) => {
      const server = builtin(ctx.servers)

      if (!server) return

      mutate(await input.run(client(server), { location: locationOf(server) }))

      setPicked(new Set<string>())

      if (input.done) showToast({ variant: "success", title: input.done })
    },
    // A refused choice may still have changed where the conversation stands, so the page reads it again.
    onError: (error) => {
      showToast({ variant: "error", title: ctx.t("failed"), description: error.message })
      void refetch()
    },
  }))

  const label = (reason: string) =>
    isReason(reason) ? ctx.t(`reason.${reason}`) : ctx.t("reason.other", { name: reason })

  const reasons = (item: JabisuSyncRpc.Item) => item.reasons.map(label).join(", ")
  const title = (item: JabisuSyncRpc.Item) => item.title || ctx.t("untitled")

  const date = (item: JabisuSyncRpc.Item) =>
    new Date(item.updated).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })

  // A question the person answers in a dialog; closing it any other way is no.
  const ask = (input: { title: string; body: string; action: string }) =>
    new Promise<boolean>((resolve) => {
      ctx.dialogs.open((dialog) => (
        <Confirm
          {...input}
          cancel={ctx.t("turn.cancel")}
          onAnswer={(yes) => {
            resolve(yes)
            dialog.close()
          }}
        />
      ))
    })

  const turnOn = async (notice: string) => {
    if (!(await ask({ title: ctx.t("turn.confirm.title"), body: notice, action: ctx.t("turn.confirm.action") }))) return
    act.mutate({ run: (rpc, options) => rpc.turn({ on: true }, options) })
  }

  const leave = useMutation(() => ({
    mutationFn: async () => {
      const server = builtin(ctx.servers)

      if (!server) return
      await signOut(server)
      await refetch()
      showToast({ variant: "success", title: ctx.t("signout.done") })
    },
    onError: (error) => showToast({ variant: "error", title: ctx.t("signout.failed"), description: error.message }),
  }))

  const askToLeave = async () => {
    if (await ask({ title: ctx.t("signout.title"), body: ctx.t("signout.body"), action: ctx.t("signout.action") }))
      leave.mutate()
  }

  const turnOff = () => act.mutate({ run: (rpc, options) => rpc.turn({ on: false }, options) })

  const kind = (next: "home" | "office") => act.mutate({ run: (rpc, options) => rpc.kind({ kind: next }, options) })

  const upload = async (item: JabisuSyncRpc.Item) => {
    if (
      item.upload === "confirm" &&
      !(await ask({
        title: ctx.t("upload.confirm.title"),
        body: ctx.t("upload.confirm.body", { title: title(item), reasons: reasons(item) }),
        action: ctx.t("upload.confirm.action"),
      }))
    )
      return
    act.mutate({
      run: (rpc, options) => rpc.choose({ upload: [item.id], here: [], confirmed: item.upload === "confirm" }, options),
      done: ctx.t("upload.done"),
    })
  }

  const pick = (id: string, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current)

      if (on) next.add(id)
      else next.delete(id)

      return next
    })

  const counts = (items: readonly JabisuSyncRpc.Item[]) => {
    const upload = items.filter((item) => picked().has(item.id)).length

    return { upload, here: items.length - upload }
  }

  const all = (items: readonly JabisuSyncRpc.Item[]) => items.every((item) => picked().has(item.id))

  const toggleAll = (items: readonly JabisuSyncRpc.Item[]) =>
    setPicked(all(items) ? new Set<string>() : new Set(items.map((item) => item.id)))

  // One answer for every conversation the list shows: the ticked ones go up, the rest stay here.
  const decide = async (items: readonly JabisuSyncRpc.Item[]) => {
    const count = counts(items)

    if (
      !(await ask({
        title: ctx.t("held.confirm.title"),
        body: ctx.t("held.confirm.body", count),
        action: ctx.t("held.confirm.action"),
      }))
    )
      return

    const upload: string[] = []
    const here: string[] = []

    for (const item of items) (picked().has(item.id) ? upload : here).push(item.id)

    act.mutate({
      run: (rpc, options) => rpc.choose({ upload, here, confirmed: false }, options),
      done: ctx.t("held.done"),
    })
  }

  // The page's title and room above it, as the host's own pages have.
  return (
    <>
      <div class="settings-tab-header">
        <div class="settings-tab-header-row">
          <div class="flex flex-col gap-1">
            <h2 class="settings-tab-title">{ctx.t("title")}</h2>
            <span class="text-11-regular text-v2-text-text-muted">{ctx.t("account.intro")}</span>
          </div>
        </div>
      </div>

      <div class="settings-tab-body settings-tab-body--sectioned">
        <div class="settings-section">
          <Show when={status.error}>
            <div data-component="settings-list">
              <Row title={ctx.t("unavailable")} description="">
                <Button type="button" size="small" variant="neutral" onClick={() => void refetch()}>
                  {ctx.t("unavailable.retry")}
                </Button>
              </Row>
            </div>
          </Show>

          <Show when={!status.error && status.latest}>
            {(current) => (
              <Show
                when={current().connected}
                fallback={
                  <div data-component="settings-list" data-action="settings-account-signin">
                    <Row title={ctx.t("account.signin.title")} description={ctx.t("account.signin.description")}>
                      <Button
                        type="button"
                        size="normal"
                        variant="contrast"
                        onClick={() => ctx.layout.connect(ACCOUNT)}
                      >
                        {ctx.t("account.signin.action")}
                      </Button>
                    </Row>
                  </div>
                }
              >
                <div data-component="settings-list">
                  <Row
                    title={current().email ?? ctx.t("account.signed-in")}
                    description={ctx.t("account.signed-in.description")}
                  >
                    <Button type="button" size="small" variant="ghost" onClick={() => ctx.layout.settings("providers")}>
                      {ctx.t("account.manage")}
                    </Button>
                    <Button
                      type="button"
                      size="small"
                      variant="neutral"
                      data-action="settings-account-signout"
                      disabled={leave.isPending}
                      onClick={() => void askToLeave()}
                    >
                      {ctx.t("signout.action")}
                    </Button>
                  </Row>
                </div>

                <h3 class="settings-section-title">{ctx.t("sync.title")}</h3>
                <p class="text-13-regular text-text-weak">{ctx.t("intro")}</p>

                <Show when={current().kind === null}>
                  <div data-component="settings-list">
                    <Row title={ctx.t("kind.ask")} description={ctx.t("kind.why")}>
                      <Button
                        type="button"
                        size="small"
                        variant="neutral"
                        disabled={act.isPending}
                        onClick={() => kind("home")}
                      >
                        {ctx.t("kind.home")}
                      </Button>
                      <Button
                        type="button"
                        size="small"
                        variant="ghost"
                        disabled={act.isPending}
                        onClick={() => kind("office")}
                      >
                        {ctx.t("kind.office")}
                      </Button>
                    </Row>
                  </div>
                </Show>

                <Show when={current().kind === "office"}>
                  <div data-component="settings-list">
                    <Row
                      title={ctx.t("kind.current.office")}
                      description={ctx.t("kind.office.description", { folder: current().folder })}
                    >
                      <Button
                        type="button"
                        size="small"
                        variant="neutral"
                        disabled={act.isPending}
                        onClick={() => kind("home")}
                      >
                        {ctx.t("kind.to-home")}
                      </Button>
                    </Row>
                    <Show when={current().on || current().stopped}>
                      <Vault vault={current().vault} web={current().web} />
                    </Show>
                  </div>
                </Show>

                <Show when={current().stopped}>
                  <div data-component="settings-list">
                    <Row title={ctx.t("stopped.title")} description={ctx.t("stopped.description")}>
                      <Button
                        type="button"
                        size="small"
                        variant="neutral"
                        disabled={act.isPending}
                        onClick={() => void turnOn(current().notice)}
                      >
                        {ctx.t("stopped.action")}
                      </Button>
                    </Row>
                  </div>
                </Show>

                <Show when={current().kind === "home"}>
                  <div data-component="settings-list">
                    <Show when={!current().stopped}>
                      <Row title={ctx.t("turn.title")} description={ctx.t("turn.description")}>
                        <Switch
                          checked={current().on}
                          disabled={act.isPending}
                          onChange={(checked) => (checked ? void turnOn(current().notice) : turnOff())}
                        />
                      </Row>
                    </Show>
                    <Row title={ctx.t("kind.current.home")} description={ctx.t("kind.home.description")}>
                      <Button
                        type="button"
                        size="small"
                        variant="ghost"
                        disabled={act.isPending}
                        onClick={() => kind("office")}
                      >
                        {ctx.t("kind.to-office")}
                      </Button>
                    </Row>
                    <Vault vault={current().vault} web={current().web} />
                  </div>
                </Show>

                <Show when={current().on && !current().scanned}>
                  <div data-component="settings-list" data-action="settings-sync-scan">
                    <Row title={ctx.t("scan.title")} description={ctx.t("scan.description")}>
                      <Button type="button" size="small" variant="ghost" onClick={() => void refetch()}>
                        {ctx.t("scan.refresh")}
                      </Button>
                    </Row>
                  </div>
                </Show>

                <Show when={current().on && current().held.length > 0}>
                  <div data-component="settings-list" data-action="settings-sync-held">
                    <Row
                      title={ctx.t("held.title", { count: current().held.length })}
                      description={ctx.t("held.description")}
                    >
                      <Button
                        type="button"
                        size="small"
                        variant="ghost"
                        disabled={act.isPending}
                        onClick={() => toggleAll(current().held)}
                      >
                        {all(current().held) ? ctx.t("held.none") : ctx.t("held.all")}
                      </Button>
                    </Row>
                    <For each={current().held}>
                      {(item) => (
                        <Row nested title={title(item)} description={`${date(item)} · ${reasons(item)}`}>
                          <Checkbox
                            hideLabel
                            checked={picked().has(item.id)}
                            disabled={act.isPending}
                            onChange={(checked) => pick(item.id, checked)}
                          >
                            {ctx.t("held.pick", { title: title(item) })}
                          </Checkbox>
                        </Row>
                      )}
                    </For>
                    <Row
                      title={ctx.t("held.decide.title", counts(current().held))}
                      description={ctx.t("held.decide.description")}
                    >
                      <Button
                        type="button"
                        size="small"
                        variant="neutral"
                        disabled={act.isPending}
                        onClick={() => void decide(current().held)}
                      >
                        {ctx.t("held.decide")}
                      </Button>
                    </Row>
                  </div>
                </Show>

                <Show when={current().on && current().local.length > 0}>
                  <div data-component="settings-list" data-action="settings-sync-local">
                    <Row
                      title={ctx.t("local.title", { count: current().local.length })}
                      description={ctx.t("local.description")}
                    />
                    <For each={current().local}>
                      {(item) => (
                        <Row
                          nested
                          title={title(item)}
                          description={`${date(item)} · ${reasons(item)}${item.upload === "no" ? ` · ${ctx.t("reason.never")}` : ""}`}
                        >
                          <Show when={item.upload !== "no"}>
                            <Button
                              type="button"
                              size="small"
                              variant="ghost"
                              disabled={act.isPending}
                              onClick={() => void upload(item)}
                            >
                              {ctx.t("local.upload")}
                            </Button>
                          </Show>
                        </Row>
                      )}
                    </For>
                  </div>
                </Show>
              </Show>
            )}
          </Show>
        </div>
      </div>
    </>
  )
}

/** What 「내 클라우드」 keeps now, with the way to see it on the web. */
function Vault(props: Pick<JabisuSyncRpc.Status, "vault" | "web">) {
  const ctx = useExtension<typeof definition>()

  return (
    <Row
      title={ctx.t("vault.title")}
      description={
        props.vault
          ? ctx.t("vault.description", {
              count: props.vault.conversations,
              used: bytes(props.vault.used),
              limit: bytes(props.vault.limit),
            })
          : ctx.t("vault.unknown")
      }
    >
      <Show when={props.web}>
        {(web) => (
          <Button type="button" size="small" variant="ghost" onClick={() => ctx.system.openExternal(web())}>
            {ctx.t("vault.open")}
          </Button>
        )}
      </Show>
    </Row>
  )
}

/** A size in bytes, as a person reads it. */
function bytes(value: number) {
  if (value < 1024) return `${value}B`

  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)}KB`

  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)}MB`

  return `${(value / 1024 / 1024 / 1024).toFixed(1)}GB`
}

function Confirm(props: {
  title: string
  body: string
  action: string
  cancel: string
  onAnswer: (yes: boolean) => void
}) {
  // Closing the dialog any other way is no: nothing changes.
  onCleanup(() => props.onAnswer(false))

  return (
    <Dialog fit>
      <DialogHeader>
        <DialogTitleGroup title={props.title} />
      </DialogHeader>
      <DialogBody class="flex flex-col gap-2 px-6 pb-2 text-13-regular text-text-base whitespace-pre-line">
        {props.body}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => props.onAnswer(false)}>
          {props.cancel}
        </Button>
        <Button type="button" variant="contrast" autofocus onClick={() => props.onAnswer(true)}>
          {props.action}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

// The host's settings row markup; its stylesheet is loaded with the settings screen. A nested row belongs to the
// group row above it.
function Row(props: { title: string; description: string; nested?: boolean; children?: JSX.Element }) {
  return (
    <div data-component="settings-row" classList={{ "pl-4": props.nested }}>
      <div data-slot="settings-row-copy">
        <div data-slot="settings-row-title">{props.title}</div>
        <Show when={props.description}>
          <div data-slot="settings-row-description">{props.description}</div>
        </Show>
      </div>
      <Show when={props.children}>
        <div data-slot="settings-row-control" class="flex flex-wrap items-center justify-end gap-2">
          {props.children}
        </div>
      </Show>
    </div>
  )
}
