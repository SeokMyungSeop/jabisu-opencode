import { Switch } from "@opencode/ui/switch"
import { showToast } from "@opencode/ui/toast"
import { createResource, type JSX } from "solid-js"
import { builtin, locationOf } from "../builtin-server"
import { useExtension } from "../sdk"
import type definition from "./index"

/**
 * Whether a conversation that fills its window asks to be tidied, which 「다시 묻지 않기」 on the notice turns off, and
 * whether the engine tidies a full one by itself.
 */
export default function TidySection() {
  const ctx = useExtension<typeof definition>()
  const tidy = ctx.stores.tidy

  // The engine's own setting, kept in the person's configuration file: on unless a file says otherwise.
  const [auto, { mutate }] = createResource(
    () => builtin(ctx.servers),
    async (server) => {
      const entries = await server.client.config.get({ location: locationOf(server) })

      return entries.reduce((on, entry) => (entry.type === "document" ? (entry.info.compaction?.auto ?? on) : on), true)
    },
    { initialValue: true },
  )

  const setAuto = (on: boolean) => {
    const server = builtin(ctx.servers)

    if (!server) return
    mutate(on)
    void server.client.config.update({ compaction: { auto: on ? null : false } }).catch(() => {
      mutate(!on)
      showToast({ variant: "error", title: ctx.t("tidy.auto.failed") })
    })
  }

  return (
    <div class="settings-section">
      <h3 class="settings-section-title">{ctx.t("tidy.section")}</h3>

      <div data-component="settings-list">
        <Row title={ctx.t("tidy.ask.title")} description={ctx.t("tidy.ask.description")}>
          <div data-action="settings-tidy-ask">
            <Switch
              checked={tidy.value.off !== true}
              onChange={(checked) =>
                tidy.update((draft) => {
                  if (checked) delete draft.off
                  else draft.off = true
                })
              }
            />
          </div>
        </Row>
        <Row title={ctx.t("tidy.auto.title")} description={ctx.t("tidy.auto.description")}>
          <div data-action="settings-tidy-auto">
            <Switch checked={auto.latest} onChange={setAuto} />
          </div>
        </Row>
      </div>
    </div>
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
