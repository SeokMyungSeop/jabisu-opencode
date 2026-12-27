import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { coverPersonal, personalDetails, type PersonalKind } from "@opencode/util/personal-details"
import { For, onCleanup } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import type { Prompt } from "./state"

/** What the person chose for a message with personal details: cover them, or send it as it is. */
export type PersonalAnswer = "cover" | "send"

const NAME = {
  "resident-number": "jabisu.move.reason.residentNumber",
  phone: "jabisu.move.reason.phone",
  card: "jabisu.move.reason.card",
  license: "jabisu.move.reason.license",
  account: "jabisu.move.reason.account",
  passport: "jabisu.move.reason.passport",
  address: "jabisu.move.reason.address",
  secret: "jabisu.move.reason.secret",
} as const satisfies Record<PersonalKind, string>

const words = (prompt: Prompt) => prompt.flatMap((part) => (part.type === "text" ? [part.content] : []))

/** How many of each kind of detail the person typed, in reading order; what an attached file holds is not looked at. */
export function personalIn(prompt: Prompt) {
  const kinds = words(prompt).flatMap((text) => personalDetails(text).map((detail) => detail.kind))

  return [...new Set(kinds)].map((kind) => ({ kind, count: kinds.filter((other) => other === kind).length }))
}

/** The prompt with every detail covered; nothing moves, so mentions keep their places. */
export const coverPrompt = (prompt: Prompt): Prompt =>
  prompt.map((part) => (part.type === "text" ? { ...part, content: coverPersonal(part.content) } : part))

/**
 * Asks before words with personal details go to an AI company. Closing the dialog any other way sends nothing and
 * leaves the message in the composer.
 */
export function usePersonalCheck() {
  const dialog = useDialog()

  return (prompt: Prompt) => {
    const found = personalIn(prompt)

    if (found.length === 0) return undefined

    return new Promise<PersonalAnswer | undefined>((resolve) => {
      void dialog.show(() => (
        <PersonalCheckDialog
          found={found}
          onAnswer={(answer) => {
            resolve(answer)
            dialog.close()
          }}
          onClosed={() => resolve(undefined)}
        />
      ))
    })
  }
}

export function PersonalCheckDialog(props: {
  found: readonly { readonly kind: PersonalKind; readonly count: number }[]
  onAnswer: (answer: PersonalAnswer | undefined) => void
  onClosed?: () => void
}) {
  const language = useLanguage()

  onCleanup(() => props.onClosed?.())

  return (
    <Dialog fit>
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("jabisu.personal.title")}
          description={language.t("jabisu.personal.description")}
        />
      </DialogHeader>
      <DialogBody class="flex max-w-[460px] flex-col gap-3 px-6 pb-2">
        <ul class="flex flex-wrap gap-2">
          <For each={props.found}>
            {(item) => (
              <li class="rounded-full border border-v2-border-border-base px-3 py-1 text-[13px] text-v2-text-text-base">
                {language.t("jabisu.personal.item", { name: language.t(NAME[item.kind]), count: item.count })}
              </li>
            )}
          </For>
        </ul>
        <p class="text-[12px] text-v2-text-text-faint">{language.t("jabisu.personal.note")}</p>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => props.onAnswer("send")}>
          {language.t("jabisu.personal.send")}
        </Button>
        <Button type="button" variant="contrast" autofocus onClick={() => props.onAnswer("cover")}>
          {language.t("jabisu.personal.cover")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
