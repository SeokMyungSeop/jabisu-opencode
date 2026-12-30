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
        message?: string
        metadata?: { command?: string; workdir?: string; schedule?: Record<string, unknown> }
      }
    }
  | { type: "toast" }
  | { type: "start" }
  | { type: "notes" }
  | { type: "logo" }
  | { type: "choices" }
  | { type: "starters"; width: number }
  | { type: "refused"; error: string }
  | { type: "schedule"; empty?: boolean; now: number }

/** The pages of what changed, passed in by the spec, as another package's source is outside this project. */
type Notes = Component<{
  highlights: { title: string; description: string }[]
  dialog: { close(): void }
  t: (key: string) => string
  onHideFuture: () => void
}>

/** The 「예약」 window and its words, passed in by the spec for the same reason. */
type Schedules = { window: Component<Record<string, unknown>>; words: Record<string, string> }

/** Puts one piece of 자비수's own screen on the page, in Korean, with the app's providers around it. */
export function show(shown: Shown, notes: Notes, schedules?: Schedules) {
  const root = document.createElement("div")
  root.dataset.testid = "jabisu"
  document.body.replaceChildren(root)
  render(
    () => (
      <LanguageProvider locale="ko">
        <UiI18nBridge>
          <DialogProvider>
            <Piece shown={shown} notes={notes} schedules={schedules} />
          </DialogProvider>
        </UiI18nBridge>
      </LanguageProvider>
    ),
    root,
  )
}

function Piece(props: { shown: Shown; notes: Notes; schedules?: Schedules }): JSX.Element {
  const dialog = useDialog()
  const shown = props.shown

  onMount(() => {
    // The region takes notices only once it is on the page itself.
    if (shown.type === "toast") setTimeout(() => showToast({ title: "알림", persistent: true }), 100)
    if (shown.type === "start") void dialog.show(() => <FirstStartDialog onChoose={() => {}} />)
    if (shown.type === "schedule" && props.schedules) {
      const { window, words } = props.schedules
      void dialog.show(() => <Schedule window={window} words={words} empty={shown.empty} now={shown.now} />)
    }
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

/** The 「예약」 window over schedules that stand still; what is pressed is written below it. */
function Schedule(props: {
  window: Component<Record<string, unknown>>
  words: Record<string, string>
  empty?: boolean
  now: number
}) {
  const HOUR = 3_600_000
  const base = {
    directory: "C:\\Users\\me\\Documents\\받은 문서",
    perDay: 1,
    spent: 0.012,
    model: "DeepSeek V4.1 Flash (OpenRouter)",
  }
  const run = {
    due: props.now - HOUR,
    started: props.now - HOUR,
    ended: props.now - HOUR + 60_000,
    cost: 0.004,
    changed: [],
  }
  const schedules = [
    {
      ...{ ...base, id: "sch_1", kind: "work", name: "받은 문서 정리", status: "active", due: props.now + 15 * HOUR },
      text: "이 폴더에 새로 들어온 문서를 읽고, 제목·보낸 곳·기한을 표로 정리해 줘.",
      unasked: ["gmail"],
      when: { type: "days", days: ["월", "수"], times: ["09:00", "14:30"] },
      says: "매주 월·수요일 오전 9시·오후 2시 30분",
      runs: [
        { ...run, id: 3, outcome: "waiting", session: "ses_3", note: "명령 실행: Remove-Item 임시.txt" },
        {
          ...run,
          id: 2,
          outcome: "partly",
          session: "ses_2",
          note: "허락을 못 받아 뺀 일: 명령 실행: Remove-Item 임시.txt",
          changed: ["목록.csv", "정리.md"],
        },
        { ...run, id: 1, outcome: "done", session: "ses_1" },
      ],
    },
    {
      ...{ ...base, id: "sch_2", kind: "remind", name: "결과보고 내기", status: "active", due: props.now + HOUR },
      text: "내일까지 결과보고를 내야 해요.",
      when: { type: "once", at: "2027-01-04T09:00" },
      says: "2027년 1월 4일(월) 오전 9시에 한 번",
      runs: [],
    },
    {
      ...{
        ...base,
        id: "sch_3",
        kind: "work",
        name: "아주 긴 이름을 가진 예약은 이렇게 한 줄에서 잘려 보여야 해요",
        status: "paused",
        model: "Gemini 3.1 Pro Preview Custom Tools (OpenRouter)",
      },
      reason: "3번 잇달아 실패해서 멈췄어요. 오류: 잔액이 모자라요",
      text: "아침마다 정리해 줘.",
      when: { type: "every", minutes: 60, from: "09:00", to: "18:00" },
      says: "1시간마다 (오전 9시부터 오후 6시까지)",
      runs: [{ ...run, id: 4, outcome: "failed", session: "ses_4", note: "오류: 잔액이 모자라요" }],
    },
  ]
  const models = [
    { providerID: "openrouter", id: "deepseek/deepseek-v4.1-flash", name: base.model, usable: true },
    { providerID: "deepseek", id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash (DeepSeek)", usable: true },
    { providerID: "openrouter", id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5", usable: true },
  ]
  const gone = {
    providerID: "openrouter",
    id: "google/gemini-3.1-pro-preview-customtools",
    name: "Gemini 3.1 Pro Preview Custom Tools (OpenRouter)",
    usable: false,
  }
  const [pressed, setPressed] = createSignal("")
  const say = (what: string) => (value: unknown, more?: unknown) => {
    setPressed([what, JSON.stringify(value), more].filter(Boolean).join(" "))
    return Promise.resolve(undefined)
  }

  return (
    <>
      <props.window
        data={{ schedules: props.empty ? [] : schedules, spent: props.empty ? 0 : 0.024, model: base.model }}
        t={(key: string, params: Record<string, string | number> = {}) =>
          (props.words[key] ?? `★${key}`).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name]))
        }
        locale="ko"
        now={() => new Date(props.now)}
        room={base.directory}
        busy={false}
        act={(schedule: { id: string }, action: string) => void say("act")(schedule.id, action)}
        save={say("save")}
        restore={(item: { id: number }) => void say("restore")(item.id)}
        resume={(item: { id: number }) => void say("resume")(item.id)}
        open={(session: string) => void say("open")(session)}
        pick={() => Promise.resolve("C:\\Users\\me\\Documents\\다른 폴더")}
        models={(id?: string) => Promise.resolve(id === "sch_3" ? [gone, ...models] : models)}
      />
      <output data-testid="pressed" class="sr-only">
        {pressed()}
      </output>
    </>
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
  const text = () =>
    prompt()
      .flatMap((part) => ("content" in part ? [part.content] : []))
      .join("")

  return (
    <div class="bg-v2-background-bg-base p-6" style={{ width: `${props.width}px` }}>
      {/* SAFETY: the chips read and set the prompt and use nothing else of the composer. */}
      <NewSessionStarters state={state as unknown as ComposerStateTarget} onFilled={() => {}} />
      <pre data-testid="filled">{text()}</pre>
      <output data-testid="caret">{text().slice(cursor())}</output>
    </div>
  )
}
