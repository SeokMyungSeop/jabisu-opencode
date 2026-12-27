import { Select } from "@opencode/ui/select"
import { Switch } from "@opencode/ui/switch"
import { showToast } from "@opencode/ui/toast"
import { Show, type Accessor, type JSX } from "solid-js"
import { useExtension, type IpcClient, type Live } from "../sdk"
import { SHORTCUTS, type QuickCall, type Shortcut } from "./contract"
import type definition from "./index"

type Client = IpcClient<typeof QuickCall.spec>

/** 「자비수 바로 부르기」: the keys that call the app, and whether it waits behind its icon, starts with Windows, and is in Explorer's menu. */
export default function QuickCallSection(props: { quickCall: Accessor<Live<Client>> }) {
  const ctx = useExtension<typeof definition>()

  const client = () => {
    const live = props.quickCall()

    return live.status === "active" ? live.value : undefined
  }

  const state = () => client()?.state()

  const change = (run: (client: Client) => Promise<void>) => {
    const current = client()

    if (!current) return
    void run(current).catch(() => showToast({ variant: "error", title: ctx.t("failed") }))
  }

  const label = (keys: Shortcut) =>
    keys === "off" ? ctx.t("shortcut.off") : keys.replace("Control", "Ctrl").replaceAll("+", " + ")

  return (
    <Show when={state()}>
      {(current) => (
        <div class="settings-section">
          <h3 class="settings-section-title">{ctx.t("section")}</h3>

          <div data-component="settings-list">
            <Row
              title={ctx.t("shortcut.title")}
              description={
                current().held || current().shortcut === "off" ? ctx.t("shortcut.description") : ctx.t("shortcut.taken")
              }
            >
              <div data-action="settings-quick-call-shortcut">
                <Select
                  options={[...SHORTCUTS]}
                  current={current().shortcut}
                  label={label}
                  placement="bottom-end"
                  gutter={6}
                  onSelect={(keys) => keys && change((client) => client.setShortcut(keys))}
                />
              </div>
            </Row>
            <Row title={ctx.t("background.title")} description={ctx.t("background.description")}>
              <div data-action="settings-quick-call-background">
                <Switch
                  checked={current().background}
                  onChange={(enabled) => change((client) => client.setBackground(enabled))}
                />
              </div>
            </Row>
            <Row title={ctx.t("login.title")} description={ctx.t("login.description")}>
              <div data-action="settings-quick-call-login">
                <Switch
                  checked={current().login}
                  onChange={(enabled) => change((client) => client.setLogin(enabled))}
                />
              </div>
            </Row>
            <Row title={ctx.t("menu.title")} description={ctx.t("menu.description")}>
              <div data-action="settings-quick-call-menu">
                <Switch checked={current().menu} onChange={(enabled) => change((client) => client.setMenu(enabled))} />
              </div>
            </Row>
          </div>
        </div>
      )}
    </Show>
  )
}

// The host's settings row markup; its stylesheet is loaded with the settings screen.
function Row(props: { title: string; description: string; children: JSX.Element }) {
  return (
    <div data-component="settings-row">
      <div data-slot="settings-row-copy">
        <div data-slot="settings-row-title">{props.title}</div>
        <div data-slot="settings-row-description">{props.description}</div>
      </div>
      <div data-slot="settings-row-control">{props.children}</div>
    </div>
  )
}
