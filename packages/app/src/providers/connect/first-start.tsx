import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { freeOpen } from "@opencode/util/jabisu-free"
import { For } from "solid-js"
import type { ModelSelection } from "@/providers/models/selection"
import { useLanguage } from "@/runtime/i18n/language"
import { useWorkspaceLocation } from "@/workspaces/location"

/** How a person starts 자비수: with their account, with the free console and no sign-in, or with a key of their own. */
export type FirstStart = "account" | "free" | "key"

const WAYS = [
  { way: "account", variant: "contrast", title: "jabisu.start.account", note: "jabisu.start.account.note" },
  { way: "free", variant: "neutral", title: "jabisu.start.free", note: "jabisu.start.free.note" },
  { way: "key", variant: "ghost", title: "jabisu.start.key", note: "jabisu.start.key.note" },
] as const satisfies readonly { way: FirstStart; variant: string; title: string; note: string }[]

/** The ways offered now: the free console is one only until it closes. */
export const waysToStart = (now: number) => WAYS.filter((item) => item.way !== "free" || freeOpen(now))

/** Where the connect dialog opens for each way to start; a key of the person's own starts at the list. */
const PROVIDER: Record<FirstStart, string | undefined> = {
  account: "jabisu-account",
  free: "jabisu-free",
  key: undefined,
}

/**
 * Whether a message sent with no model should ask how to start instead of naming a model to pick: only when nothing is
 * connected. `undefined` means the providers are still loading, which is not a first start.
 */
export function asksHowToStart(input: { jabisu: boolean; connected: boolean | undefined }) {
  return input.jabisu && input.connected === false
}

/**
 * Opens the choice of how to start, or the connect dialog itself on one provider's sign-in or, with none named, on the
 * list of every provider.
 */
export function useFirstStart() {
  const dialog = useDialog()
  const sdk = useWorkspaceLocation()

  const connect = (input: { selection: ModelSelection; onDone?: () => void; provider?: string }) =>
    void import("./dialog").then(({ DialogConnectProvider, useProviderConnectController }) => {
      const controller = useProviderConnectController()

      controller.select(input.provider)
      void dialog.show(() => (
        <DialogConnectProvider
          directory={sdk().directory}
          controller={controller}
          selection={input.selection}
          onDone={input.onDone}
        />
      ))
    })

  return {
    connect,
    choose: (input: { selection: ModelSelection; onDone?: () => void }) =>
      void dialog.show(() => <FirstStartDialog onChoose={(way) => connect({ ...input, provider: PROVIDER[way] })} />),
  }
}

/**
 * 자비수's first screen with nothing connected (명상's decision, 2026-12-13): signing in comes first, as in other apps,
 * and nobody has to. Each choice opens the connect dialog where that way starts.
 */
export function FirstStartDialog(props: { onChoose: (way: FirstStart) => void }) {
  const language = useLanguage()

  return (
    <Dialog fit>
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("jabisu.start.title")}
          description={language.t("jabisu.start.description")}
        />
      </DialogHeader>
      {/* The body scrolls, so the first button needs room above it for its focus line. */}
      <DialogBody class="flex w-[420px] max-w-full flex-col gap-3 px-6 pt-1 pb-6">
        <For each={waysToStart(Date.now())}>
          {(item) => (
            <div class="flex flex-col gap-1">
              <Button
                type="button"
                data-action={`jabisu-start-${item.way}`}
                variant={item.variant}
                size="large"
                class="w-full justify-center"
                autofocus={item.way === "account"}
                onClick={() => props.onChoose(item.way)}
              >
                {language.t(item.title)}
              </Button>
              <p class="text-center text-12-regular text-text-weak">{language.t(item.note)}</p>
            </div>
          )}
        </For>
      </DialogBody>
    </Dialog>
  )
}
