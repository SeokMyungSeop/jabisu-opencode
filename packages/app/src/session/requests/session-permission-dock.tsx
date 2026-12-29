import { For, Show } from "solid-js"
import type { PermissionRequest } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { DockPrompt } from "@opencode/session-ui/dock-prompt"
import { Icon } from "@opencode/ui/icon"
import { useLanguage } from "@/runtime/i18n/language"
import { permissionDetails, permissionKind } from "./permission-kind"

export function SessionPermissionDock(props: {
  request: PermissionRequest
  responding: boolean
  onDecide: (response: "once" | "always" | "reject") => void
}) {
  const language = useLanguage()

  const toolDescription = () => {
    const key = `settings.permissions.tool.${permissionKind(props.request)}.description`
    const value = language.t(key as Parameters<typeof language.t>[0])

    if (value === key) return ""

    return value
  }

  // 「한 번만 허용」 would say that a schedule runs once.
  const schedule = () => {
    const kind = permissionKind(props.request)
    if (kind === "schedule_add") return "permission.schedule"
    if (kind === "schedule_change") return "permission.schedule.change"
    if (kind === "schedule_remove") return "permission.schedule.remove"
  }
  const say = (part: "title" | "deny" | "keep", other: Parameters<typeof language.t>[0]) => {
    const kind = schedule()
    return language.t(kind ? (`${kind}.${part}` as Parameters<typeof language.t>[0]) : other)
  }

  return (
    <DockPrompt
      kind="permission"
      header={
        <div data-slot="permission-row" data-variant="header">
          <span data-slot="permission-icon">
            <Icon name="warning" size="normal" />
          </span>
          <div data-slot="permission-header-title">{say("title", "notification.permission.title")}</div>
        </div>
      }
      footer={
        <>
          <div />
          <div data-slot="permission-footer-actions">
            <Button variant="ghost" size="normal" onClick={() => props.onDecide("reject")} disabled={props.responding}>
              {say("deny", "ui.permission.deny")}
            </Button>
            {/* A request with nothing to save would ask again next time, whatever was promised here. */}
            <Show when={props.request.save?.length}>
              <Button
                variant="neutral"
                size="normal"
                onClick={() => props.onDecide("always")}
                disabled={props.responding}
              >
                {language.t("ui.permission.allowAlways")}
              </Button>
            </Show>
            <Button variant="submit" size="normal" onClick={() => props.onDecide("once")} disabled={props.responding}>
              {say("keep", "ui.permission.allowOnce")}
            </Button>
          </div>
        </>
      }
    >
      <Show when={props.request.message}>
        <div data-slot="permission-row">
          <span data-slot="permission-spacer" aria-hidden="true" />
          <div data-slot="permission-hint">{props.request.message}</div>
        </div>
      </Show>

      <Show when={toolDescription()}>
        <div data-slot="permission-row">
          <span data-slot="permission-spacer" aria-hidden="true" />
          <div data-slot="permission-hint">{toolDescription()}</div>
        </div>
      </Show>

      <Show when={permissionDetails(props.request).length > 0}>
        <div data-slot="permission-row">
          <span data-slot="permission-spacer" aria-hidden="true" />
          <div data-slot="permission-patterns">
            <For each={permissionDetails(props.request)}>
              {(detail) => (
                <div class="flex flex-col gap-0.5">
                  <Show when={detail.label}>
                    {(label) => (
                      <span class="text-12-regular text-text-weak">{language.t(`permission.detail.${label()}`)}</span>
                    )}
                  </Show>
                  <code class="text-12-regular text-text-base break-all whitespace-pre-wrap">{detail.text}</code>
                </div>
              )}
            </For>
          </div>
        </div>
      </Show>
    </DockPrompt>
  )
}
