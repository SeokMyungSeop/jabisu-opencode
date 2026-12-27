import { createResource, createSignal, For, Show } from "solid-js"
import type { JabisuSyncRpc } from "@opencode/schema/jabisu-sync"
import { Button } from "@opencode/ui/button"
import { Checkbox } from "@opencode/ui/checkbox"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { useLanguage } from "@/runtime/i18n/language"
import { choiceOf, choosable, firstPicks, type MoveChoice } from "./workroom-move-choice"

export type { MoveChoice }

// 「내 클라우드로 이동」 on an office PC (명상, 2026-12-14): an office PC's 작업실 stay on this PC until the person moves
// one, after this dialog. The account plugin judges each conversation on this PC first, with the rules 내 PC uses, and
// nothing leaves before 「승인」. Conversations written in the 작업실 afterwards follow by themselves.

export type MoveLook = { readonly items: readonly JabisuSyncRpc.Looked[]; readonly notice: string }

// The rule names the plugin reports, in the words 「설정 › 계정」 uses for them.
const REASON = {
  email: "jabisu.move.reason.email",
  people: "jabisu.move.reason.people",
  amounts: "jabisu.move.reason.amounts",
  draft: "jabisu.move.reason.draft",
  "marker-in-answer": "jabisu.move.reason.marker",
  "pasted-document": "jabisu.move.reason.pastedDocument",
  attachment: "jabisu.move.reason.attachment",
  "resident-number": "jabisu.move.reason.residentNumber",
  phone: "jabisu.move.reason.phone",
  card: "jabisu.move.reason.card",
  account: "jabisu.move.reason.account",
  license: "jabisu.move.reason.license",
  passport: "jabisu.move.reason.passport",
  address: "jabisu.move.reason.address",
  secret: "jabisu.move.reason.secret",
  marker: "jabisu.move.reason.marker",
  "document-number": "jabisu.move.reason.documentNumber",
  "large-attachment": "jabisu.move.reason.largeAttachment",
  chosen: "jabisu.move.reason.chosen",
  wiped: "jabisu.move.reason.wiped",
} as const satisfies Record<string, string>

/** The words for a rule name, or the name itself for a rule this app does not know yet. */
const reasonKey = (reason: string) =>
  // SAFETY: `reason in REASON` was just checked, so the name is one of REASON's own keys.
  reason in REASON ? REASON[reason as keyof typeof REASON] : undefined

export function MoveToCloudDialog(props: {
  room: string
  look: () => Promise<MoveLook>
  move: (choice: MoveChoice) => Promise<void>
}) {
  const dialog = useDialog()
  const language = useLanguage()
  const [looked] = createResource(() => props.look())
  const [picked, setPicked] = createSignal<ReadonlySet<string>>()
  const [agreed, setAgreed] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  // Open from the start: ticking the box below agrees to it. The person may fold it away.
  const [showNotice, setShowNotice] = createSignal(true)

  const items = () => looked()?.items ?? []
  const chosen = () => picked() ?? firstPicks(items())

  const pick = (id: string, on: boolean) => {
    const next = new Set(chosen())

    if (on) next.add(id)
    else next.delete(id)

    setPicked(next)
  }

  const reasons = (item: JabisuSyncRpc.Looked) =>
    item.reasons
      .map((reason) => {
        const key = reasonKey(reason)

        return key ? language.t(key) : reason
      })
      .join(", ")

  const state = (item: JabisuSyncRpc.Looked) => {
    switch (true) {
      case item.verdict === "kept":
        return language.t("jabisu.move.item.kept")
      case item.verdict === "empty":
        return language.t("jabisu.move.item.empty")
      case item.upload === "no":
        return language.t("jabisu.move.item.never", { reasons: reasons(item) })
      case item.verdict === "local":
        return language.t("jabisu.move.item.personal", { reasons: reasons(item) })
      case item.verdict === "ask":
        return language.t("jabisu.move.item.ask", { reasons: reasons(item) })
      default:
        return language.t("jabisu.move.item.ok")
    }
  }

  const approve = async () => {
    setBusy(true)

    try {
      await props.move(choiceOf(items(), chosen()))
    } finally {
      setBusy(false)
      dialog.close()
    }
  }

  return (
    <Dialog fit>
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("jabisu.move.title", { room: props.room })}
          description={language.t("jabisu.move.description")}
        />
      </DialogHeader>
      <DialogBody class="flex max-w-[560px] flex-col gap-3">
        <p
          role="note"
          class="rounded-[6px] border border-v2-border-border-base bg-v2-overlay-simple-overlay-hover px-3 py-2 text-[13px] font-[600] text-v2-text-text-base"
        >
          {language.t("jabisu.move.warning")}
        </p>
        <div class="flex flex-col gap-1">
          <span class="text-[12px] text-v2-text-text-faint">{language.t("jabisu.move.checked")}</span>
          <Show when={!looked.loading} fallback={<span class="text-[13px]">{language.t("jabisu.move.looking")}</span>}>
            <Show
              when={!looked.error}
              fallback={<span class="text-[13px]">{language.t("jabisu.move.lookFailed")}</span>}
            >
              <Show
                when={items().length > 0}
                fallback={<span class="text-[13px]">{language.t("jabisu.move.none")}</span>}
              >
                <ul class="flex max-h-[260px] flex-col gap-1 overflow-y-auto">
                  <For each={items()}>
                    {(item) => (
                      <li
                        class="flex items-start gap-2 rounded-[6px] px-1 py-1"
                        classList={{ "opacity-60": !choosable(item) }}
                      >
                        <Show when={choosable(item)} fallback={<span class="size-4 shrink-0" aria-hidden="true" />}>
                          <Checkbox
                            hideLabel
                            checked={chosen().has(item.id)}
                            disabled={busy()}
                            onChange={(checked) => pick(item.id, checked)}
                          >
                            {language.t("jabisu.move.pick", {
                              title: item.title || language.t("jabisu.move.untitled"),
                            })}
                          </Checkbox>
                        </Show>
                        <div class="flex min-w-0 flex-col">
                          <span class="truncate text-[13px] text-v2-text-text-base">
                            {item.title || language.t("jabisu.move.untitled")}
                          </span>
                          <span class="text-[12px] text-v2-text-text-faint">{state(item)}</span>
                        </div>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </Show>
          </Show>
        </div>
        <div class="flex flex-col gap-1">
          <button
            type="button"
            class="self-start text-[12px] text-v2-text-text-accent underline-offset-2 hover:underline"
            aria-expanded={showNotice()}
            onClick={() => setShowNotice(!showNotice())}
          >
            {language.t(showNotice() ? "jabisu.move.notice.hide" : "jabisu.move.notice.show")}
          </button>
          <Show when={showNotice()}>
            <p
              tabIndex={0}
              class="max-h-[160px] overflow-y-auto rounded-[6px] border border-v2-border-border-base px-3 py-2 whitespace-pre-line text-[12px] text-v2-text-text-faint"
            >
              {looked()?.notice}
            </p>
          </Show>
        </div>
        <Checkbox checked={agreed()} disabled={busy()} onChange={(checked) => setAgreed(checked)}>
          {language.t("jabisu.move.agree")}
        </Checkbox>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" disabled={busy()} onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button
          variant="contrast"
          disabled={!agreed() || busy() || looked.loading || !!looked.error}
          onClick={() => void approve()}
        >
          {language.t("jabisu.move.approve")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
