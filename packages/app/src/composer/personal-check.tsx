import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { JABISU } from "@opencode/ui/logo"
import { coverPersonal, personalDetails, stops, type PersonalKind } from "@opencode/util/personal-details"
import { For, onCleanup } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useSettings } from "@/settings/model"
import type { ContextItem, Prompt } from "./state"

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

/** What the person wrote for one message: the message itself, and the notes put on files and pages that go with it. */
export type Written = { readonly prompt: Prompt; readonly context: readonly ContextItem[] }

/** The person's own words in a message; what an attached file or a page holds is not looked at. */
export const wordsOf = (written: Written) => [
  ...written.prompt.flatMap((part) => (part.type === "text" ? [part.content] : [])),
  ...written.context.flatMap((item) => (item.comment ? [item.comment] : [])),
]

/** How many of each kind of detail the texts hold, in reading order; none when they hold nothing to stop for. */
export function personalIn(texts: readonly string[]) {
  const found = texts.flatMap((text) =>
    personalDetails(text).map((detail) => ({ kind: detail.kind, stops: stops(text, detail) })),
  )

  if (!found.some((detail) => detail.stops)) return []
  const kinds = found.map((detail) => detail.kind)

  return [...new Set(kinds)].map((kind) => ({ kind, count: kinds.filter((other) => other === kind).length }))
}

/** The message and its notes with every detail covered; nothing moves, so mentions keep their places. */
export const coverWritten = (written: Written): Written => ({
  prompt: written.prompt.map((part) =>
    part.type === "text" ? { ...part, content: coverPersonal(part.content) } : part,
  ),
  context: written.context.map((item) => (item.comment ? { ...item, comment: coverPersonal(item.comment) } : item)),
})

/**
 * Asks before words with personal details go to an AI company; undefined when there is nothing to ask about. Closing
 * the dialog any other way sends nothing and leaves the words where they were written.
 */
export function usePersonalCheck() {
  const dialog = useDialog()
  const settings = useSettings()

  return (texts: readonly string[]) => {
    if (!JABISU || !settings.general.personalCheck()) return undefined
    const found = personalIn(texts)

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
