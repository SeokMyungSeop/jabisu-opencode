import { Switch } from "@opencode/ui/switch"
import { useExtension } from "../sdk"
import type definition from "./index"

/** Whether a conversation that fills its window asks to be tidied; 「다시 묻지 않기」 on the notice turns this off. */
export default function TidySection() {
  const ctx = useExtension<typeof definition>()
  const tidy = ctx.stores.tidy

  return (
    <div class="settings-section">
      <h3 class="settings-section-title">{ctx.t("tidy.section")}</h3>

      <div data-component="settings-list">
        <div data-component="settings-row">
          <div data-slot="settings-row-copy">
            <div data-slot="settings-row-title">{ctx.t("tidy.ask.title")}</div>
            <div data-slot="settings-row-description">{ctx.t("tidy.ask.description")}</div>
          </div>
          <div data-slot="settings-row-control">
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
          </div>
        </div>
      </div>
    </div>
  )
}
