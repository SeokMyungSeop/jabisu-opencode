import { Schema } from "effect"
import { For } from "solid-js"
import type { ComposerStateTarget } from "@/composer/submission-state"
import { useLanguage } from "@/runtime/i18n/language"
import { Persistence } from "@/runtime/persistence/schema"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { STARTER_KINDS, STARTERS, starterPrompt, starterRoom, type Starter } from "./starter"

/** Which chips the person last chose to see; everyday work until they do. */
export const StarterKindSchema = Persistence.struct({ kind: Schema.Literals(STARTER_KINDS) })

export function NewSessionStarters(props: { state: ComposerStateTarget; onFilled: () => void }) {
  const language = useLanguage()
  const room = () => starterRoom(props.state.current())

  const [shown, setShown] = persisted(Persist.global("jabisu.starters"), StarterKindSchema, { kind: "daily" })

  const fill = (starter: Starter) => {
    const next = starterPrompt(language.t(`jabisu.starter.${starter}.frame`), props.state.current())

    props.state.set(next.prompt, next.cursor)
    props.onFilled()
  }

  // Hidden rather than removed while there are words, so the composer's surroundings do not jump as one types.
  return (
    <div
      data-component="new-session-starters"
      role="group"
      aria-label={language.t("jabisu.starter.label")}
      aria-hidden={!room()}
      class="flex flex-col items-center gap-3"
      classList={{ invisible: !room() }}
    >
      <div class="flex items-center gap-1 rounded-full bg-v2-overlay-simple-overlay-hover p-0.5">
        <For each={STARTER_KINDS}>
          {(kind) => (
            <button
              type="button"
              tabIndex={room() ? 0 : -1}
              aria-pressed={shown.kind === kind}
              class="h-6 rounded-full px-3 text-[12px] text-v2-text-text-muted transition-[background-color,color] duration-(--motion-fast) ease-in-out hover:text-v2-text-text-base focus-visible:text-v2-text-text-base focus-visible:underline focus-visible:outline-none aria-pressed:bg-v2-background-bg-base aria-pressed:text-v2-text-text-base"
              onClick={() => setShown("kind", kind)}
            >
              {language.t(`jabisu.starter.${kind}`)}
            </button>
          )}
        </For>
      </div>
      <div class="flex flex-wrap items-center justify-center gap-2">
        <For each={STARTERS[shown.kind]}>
          {(starter) => (
            <button
              type="button"
              tabIndex={room() ? 0 : -1}
              class="h-8 rounded-full border border-v2-border-border-base px-3.5 text-[13px] text-v2-text-text-muted transition-[background-color,color] duration-(--motion-fast) ease-in-out hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:text-v2-text-text-base focus-visible:outline-none"
              onClick={() => fill(starter)}
            >
              {language.t(`jabisu.starter.${starter}.label`)}
            </button>
          )}
        </For>
      </div>
    </div>
  )
}
