import type { PermissionRequest } from "@opencode/client/promise"
import { DataProvider } from "@opencode/session-ui/context"
import { ToolDisplay } from "@opencode/session-ui/message-part"
import { Checkbox } from "@opencode/ui/checkbox"
import { DialogProvider, useDialog } from "@opencode/ui/context/dialog"
import { Logo, Mark, Splash } from "@opencode/ui/logo"
import { Wordmark } from "@opencode/ui/wordmark"
import { createSignal, For, onMount, type Component, type JSX } from "solid-js"
import { render } from "solid-js/web"
import type { Prompt } from "@/composer/state"
import type { ComposerStateTarget } from "@/composer/submission-state"
import { NewSessionStarters } from "@/new-session/starters"
import { NewSessionWordmark } from "@/new-session/wordmark"
import { FirstStartDialog } from "@/providers/connect/first-start"
import { LanguageProvider, UiI18nBridge } from "@/runtime/i18n/language"
import { SessionPermissionDock } from "@/session/requests/session-permission-dock"
import "@/settings/settings.css"
import { showToast, ToastRegion } from "@/shell/notifications/toast"

export type Shown =
  | {
      type: "permission"
      request: {
        action: string
        attended?: boolean
        save?: string[]
        resources?: string[]
        metadata?: { command: string; workdir: string }
      }
    }
  | { type: "toast" }
  | { type: "start" }
  | { type: "notes" }
  | { type: "logo" }
  | { type: "choices" }
  | { type: "starters"; width: number }
  | { type: "refused"; error: string }

/** The pages of what changed, passed in by the spec, as another package's source is outside this project. */
type Notes = Component<{
  highlights: { title: string; description: string }[]
  dialog: { close(): void }
  t: (key: string) => string
  onHideFuture: () => void
}>

/** Puts one piece of 자비수's own screen on the page, in Korean, with the app's providers around it. */
export function show(shown: Shown, notes: Notes) {
  const root = document.createElement("div")
  root.dataset.testid = "jabisu"
  document.body.replaceChildren(root)
  render(
    () => (
      <LanguageProvider locale="ko">
        <UiI18nBridge>
          <DialogProvider>
            <Piece shown={shown} notes={notes} />
          </DialogProvider>
        </UiI18nBridge>
      </LanguageProvider>
    ),
    root,
  )
}

function Piece(props: { shown: Shown; notes: Notes }): JSX.Element {
  const dialog = useDialog()
  const shown = props.shown

  onMount(() => {
    // The region takes notices only once it is on the page itself.
    if (shown.type === "toast") setTimeout(() => showToast({ title: "알림", persistent: true }), 100)
    if (shown.type === "start") void dialog.show(() => <FirstStartDialog onChoose={() => {}} />)
    if (shown.type === "notes")
      void dialog.show(() => (
        <props.notes
          highlights={[
            { title: "첫째", description: "첫째 글" },
            { title: "둘째", description: "둘째 글" },
          ]}
          dialog={{ close: () => {} }}
          t={(key) => key}
          onHideFuture={() => {}}
        />
      ))
  })

  if (shown.type === "toast") return <ToastRegion />
  if (shown.type === "starters") return <Starters width={shown.width} />
  if (shown.type === "logo")
    return (
      <div class="flex flex-col gap-6 p-6 bg-v2-background-bg-base">
        <Logo class="w-80" />
        <NewSessionWordmark />
        <Wordmark class="w-80" />
        <Splash class="w-16 h-20 opacity-50" />
        <Mark class="w-14 opacity-10" />
      </div>
    )
  if (shown.type === "choices")
    return (
      <main
        class="h-dvh min-h-0 min-w-0 overflow-x-hidden flex flex-col items-start contain-content"
        data-testid="window"
      >
        <div class="settings-screen">
          <div class="settings">
            <div class="settings-content">
              <div class="settings-panel" data-testid="choices">
                <div data-component="settings-list">
                  <For each={Array.from({ length: 40 }, (_, index) => index + 1)}>
                    {(index) => (
                      <div style={{ "min-height": "78px" }}>
                        <Checkbox hideLabel>{`대화 ${index}`}</Checkbox>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </div>
          </div>
        </div>
      </main>
    )
  if (shown.type === "refused")
    return (
      <DataProvider data={{ session: [], session_status: {}, session_diff: {} }} directory="C:\\work">
        <ToolDisplay
          id="tool_1"
          tool="shell"
          status="error"
          input={{ command: "del 사본.txt" }}
          metadata={{}}
          error={shown.error}
        />
      </DataProvider>
    )
  if (shown.type !== "permission") return null
  return (
    <SessionPermissionDock
      request={
        { id: "per_1", sessionID: "ses_1", resources: ['cmd /c "del 사본.txt"'], ...shown.request } as PermissionRequest
      }
      responding={false}
      onDecide={() => {}}
    />
  )
}

/** The chips over a box that says what they put in the composer. */
function Starters(props: { width: number }) {
  const [prompt, setPrompt] = createSignal<Prompt>([{ type: "text", content: "", start: 0, end: 0 }])
  const [cursor, setCursor] = createSignal(0)
  const state = {
    current: prompt,
    set: (next: Prompt, at?: number) => {
      setPrompt(next)
      setCursor(at ?? 0)
    },
  }
  const text = () => prompt().flatMap((part) => ("content" in part ? [part.content] : [])).join("")

  return (
    <div class="bg-v2-background-bg-base p-6" style={{ width: `${props.width}px` }}>
      {/* SAFETY: the chips read and set the prompt and use nothing else of the composer. */}
      <NewSessionStarters state={state as unknown as ComposerStateTarget} onFilled={() => {}} />
      <pre data-testid="filled">{text()}</pre>
      <output data-testid="caret">{text().slice(cursor())}</output>
    </div>
  )
}
