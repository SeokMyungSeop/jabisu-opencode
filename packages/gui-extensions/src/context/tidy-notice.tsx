import { createMemo, Show } from "solid-js"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { showToast } from "@opencode/ui/toast"
import { useExtension, type MountedSession } from "../sdk"
import { createAutoTidy } from "./auto-tidy"
import type definition from "./index"
import { asks } from "./tidy"
import { createSessionUsage } from "./usage"

/**
 * Above the message box of a conversation that fills its window: what tidying it now gains and costs, and the
 * person's choice. Any answer settles it for this conversation.
 */
export function TidyNotice(props: { session: MountedSession; compact: () => Promise<void> }) {
  const ctx = useExtension<typeof definition>()
  const { context } = createSessionUsage(() => props.session)

  const answer = () => ctx.stores.tidied(props.session)
  const data = () => props.session.server.data.session

  const show = createMemo(() => {
    const id = props.session.id

    if (!id) return false

    return asks({
      usage: context()?.filled,
      room: context()?.room,
      off: ctx.stores.tidy.value.off === true,
      answered: answer().value ? answer().value?.answered === true : undefined,
      child: !!data().get(id)?.parentID,
      tidying:
        data()
          .pending.list(id)
          .some((item) => item.type === "compaction") ||
        data()
          .message.list(id)
          .some((item) => item.type === "compaction" && item.status === "running"),
    })
  })

  // With that off, what the notice leaves for later is up to the person.
  const [auto] = createAutoTidy(show)

  const settle = () =>
    answer().update((draft) => {
      draft.answered = true
    })

  // The waiting compaction hides the notice at once. Only a request the server took settles the conversation: after
  // a refusal the notice is back, so the person can try again.
  const tidy = () => {
    const record = answer()

    void props.compact().then(
      () =>
        record.update((draft) => {
          draft.answered = true
        }),
      (cause: unknown) =>
        showToast({
          variant: "error",
          title: ctx.t("tidy.failed"),
          description: cause instanceof Error ? cause.message : undefined,
        }),
    )
  }

  const never = () => {
    settle()
    ctx.stores.tidy.update((draft) => {
      draft.off = true
    })
    showToast({ title: ctx.t(auto.latest ? "tidy.never.done" : "tidy.never.done.manual") })
  }

  return (
    <Show when={show()}>
      <div
        data-component="context-tidy-notice"
        role="group"
        aria-label={ctx.t("tidy.title", { percent: String(context()?.filled ?? 0) })}
        class="mb-2 flex items-start gap-3 rounded-[12px] border border-v2-border-border-base bg-v2-background-bg-layer-01 p-3"
      >
        <Icon name="status" size="small" class="mt-0.5 shrink-0 text-v2-icon-icon-base" />
        <div class="flex min-w-0 flex-1 flex-col gap-2">
          <div class="text-[14px] font-[600] text-v2-text-text-base">
            {ctx.t("tidy.title", { percent: String(context()?.filled ?? 0) })}
          </div>
          <div class="text-[13px] leading-[1.5] text-v2-text-text-muted">{ctx.t("tidy.description")}</div>
          <div class="h-1.5 w-full overflow-hidden rounded-full bg-v2-background-bg-layer-04">
            <div
              class="h-full rounded-full bg-v2-icon-icon-base"
              style={{ width: `${Math.min(context()?.filled ?? 0, 100)}%` }}
            />
          </div>
          <div class="flex flex-wrap gap-2">
            <Button type="button" data-action="context-tidy-now" variant="contrast" size="normal" onClick={tidy}>
              {ctx.t("tidy.now")}
            </Button>
            <Button type="button" data-action="context-tidy-later" variant="ghost" size="normal" onClick={settle}>
              {ctx.t(auto.latest ? "tidy.later" : "tidy.later.manual")}
            </Button>
            <Button type="button" data-action="context-tidy-never" variant="ghost-muted" size="normal" onClick={never}>
              {ctx.t("tidy.never")}
            </Button>
          </div>
        </div>
      </div>
    </Show>
  )
}
