import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import type {
  JabisuSchedule,
  JabisuScheduleList,
  JabisuScheduleModel,
  JabisuScheduleRun,
} from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { Dialog, DialogBody, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Loader } from "@opencode/ui/loader"
import { blank, draftOf, ScheduleForm, type Draft, type Saved, type Say } from "./form"
import { active, brief, moment, nameOf, TEMPLATES, unfinished, won, type Template } from "./words"

export type Action = "pause" | "resume" | "now" | "stop" | "remove"

export interface WindowProps {
  readonly data: JabisuScheduleList | undefined
  readonly t: Say
  readonly locale: string
  readonly now: () => Date
  /** The 작업실 a new schedule works in unless another is chosen. */
  readonly room: string
  readonly busy: boolean
  readonly act: (schedule: JabisuSchedule, action: Action) => void
  /** Keeps a schedule and tells which one to show. */
  readonly save: (value: Saved) => Promise<string | undefined>
  readonly restore: (run: JabisuScheduleRun) => void
  readonly resume: (run: JabisuScheduleRun) => void
  readonly open: (session: string) => void
  readonly pick: () => Promise<string | undefined>
  /** The AIs to choose from for a schedule, or for a new one. */
  readonly models: (id?: string) => Promise<readonly JabisuScheduleModel[] | undefined>
}

const KINDS = Object.keys(TEMPLATES) as Template[]

/** The 「예약」 window: every schedule on the left; the chosen one, or the form for one, on the right. */
export function ScheduleWindow(props: WindowProps) {
  const [chosen, setChosen] = createSignal<string>()
  const [draft, setDraft] = createSignal<Draft>()
  const [removing, setRemoving] = createSignal(false)
  const schedules = () => props.data?.schedules ?? []
  const current = createMemo(() => schedules().find((item) => item.id === chosen()) ?? schedules()[0])

  const template = (kind: Template): Draft => {
    const deadline = kind === "deadline"
    const base = blank(deadline ? "remind" : "work", props.room, props.now())

    return {
      ...base,
      name: props.t(deadline ? "template.deadline.name" : `template.${kind}`),
      text: props.t(`template.${kind}.text`),
      choice: { ...base.choice, ...TEMPLATES[kind] },
      deadline,
    }
  }

  const show = (id: string) => {
    setDraft(undefined)
    setRemoving(false)
    setChosen(id)
  }

  const templates = () => (
    <div class="grid grid-cols-2 gap-2" data-slot="schedule-templates">
      <For each={KINDS}>
        {(kind) => (
          <button
            type="button"
            class="flex flex-col gap-0.5 rounded-[8px] border border-border-base p-3 text-left hover:bg-surface-raised-base-hover"
            onClick={() => setDraft(template(kind))}
          >
            <span class="text-13-medium text-text-strong">{props.t(`template.${kind}`)}</span>
            <span class="text-12-regular text-text-weak">{props.t(`template.${kind}.hint`)}</span>
          </button>
        )}
      </For>
    </div>
  )

  return (
    <Dialog size="x-large">
      <DialogHeader>
        <DialogTitleGroup title={props.t("title")} description={props.t("description")} />
      </DialogHeader>
      <DialogBody class="min-h-0 px-4 pb-4">
        <Show
          when={props.data}
          fallback={
            <div class="flex flex-1 items-center justify-center">
              <Loader />
            </div>
          }
        >
          <div class="grid min-h-0 flex-1 grid-cols-[220px_minmax(0,1fr)] gap-4" data-component="schedule-window">
            <nav class="flex min-h-0 flex-col gap-2 border-r border-border-base pr-3">
              <Button
                type="button"
                variant="neutral"
                icon="plus"
                onClick={() => setDraft(blank("work", props.room, props.now()))}
              >
                {props.t("new.open")}
              </Button>
              <ul class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-auto">
                <For each={schedules()}>
                  {(item) => (
                    <li>
                      <button
                        type="button"
                        class="w-full rounded-[6px] px-2 py-1.5 text-left hover:bg-surface-raised-base-hover"
                        classList={{ "bg-surface-raised-base": !draft() && item.id === current()?.id }}
                        onClick={() => show(item.id)}
                      >
                        <div
                          class="truncate text-13-medium"
                          classList={{
                            "text-text-strong": item.status === "active",
                            "text-text-weak": item.status !== "active",
                          }}
                        >
                          {item.name}
                        </div>
                        <div class="truncate text-12-regular text-text-weak">
                          <State item={item} window={props} />
                        </div>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
              <Show when={props.data?.spent}>
                {(spent) => <p class="text-12-regular text-text-weak">{props.t("spent", { won: won(spent()) })}</p>}
              </Show>
              <p class="text-11-regular text-text-weak">{props.t("awake")}</p>
            </nav>
            <Show
              when={draft()}
              keyed
              fallback={
                <Show
                  when={current()}
                  fallback={
                    <div class="flex min-w-0 flex-col gap-3 p-4">
                      <span class="text-16-medium text-text-strong">{props.t("empty.title")}</span>
                      <p class="text-13-regular text-text-weak">{props.t("empty")}</p>
                      {templates()}
                    </div>
                  }
                >
                  {(item) => (
                    <Detail
                      item={item()}
                      window={props}
                      removing={removing()}
                      setRemoving={setRemoving}
                      onEdit={() => setDraft(draftOf(item(), props.now()))}
                    />
                  )}
                </Show>
              }
            >
              {(value) => (
                <div class="flex min-h-0 min-w-0 flex-col gap-4">
                  <Show when={!value.id && !value.text}>
                    <div class="flex shrink-0 flex-wrap items-center gap-1.5" data-slot="schedule-templates">
                      <span class="me-1 text-12-regular text-text-weak">{props.t("template.short")}</span>
                      <For each={KINDS}>
                        {(kind) => (
                          <Button
                            type="button"
                            size="small"
                            variant="neutral"
                            title={props.t(`template.${kind}.hint`)}
                            onClick={() => setDraft(template(kind))}
                          >
                            {props.t(`template.${kind}`)}
                          </Button>
                        )}
                      </For>
                    </div>
                  </Show>
                  <ScheduleForm
                    draft={value}
                    t={props.t}
                    busy={props.busy}
                    now={props.now}
                    locale={props.locale}
                    model={props.data?.model}
                    models={props.models}
                    pick={props.pick}
                    onCancel={() => setDraft(undefined)}
                    onSave={(saved) => void props.save(saved).then((id) => id && show(id))}
                  />
                </div>
              )}
            </Show>
          </div>
        </Show>
      </DialogBody>
    </Dialog>
  )
}

/** What a schedule's line in the list says besides its name: what it is at, or when it is for. */
function State(props: { item: JabisuSchedule; window: WindowProps }) {
  const run = () => active(props.item)

  const time = () =>
    props.item.when.type === "once"
      ? brief(new Date(props.item.when.at).getTime(), props.window.now(), props.window.locale)
      : props.item.says

  return (
    <Show
      when={run()}
      fallback={
        props.item.status === "active" ? (
          <span title={props.item.says}>{time()}</span>
        ) : (
          props.window.t(`status.${props.item.status}`)
        )
      }
    >
      {(run) => <span class="font-[600] text-text-base">{props.window.t(`status.${run().outcome}`)}</span>}
    </Show>
  )
}

function Detail(props: {
  item: JabisuSchedule
  window: WindowProps
  removing: boolean
  setRemoving: (value: boolean) => void
  onEdit: () => void
}) {
  const t: Say = (key, params) => props.window.t(key, params)
  const run = () => active(props.item)
  const say = (at: number) => moment(at, props.window.now(), props.window.locale)
  const act = (action: Action) => props.window.act(props.item, action)

  // What a run costs is known only once it ends, so until then it is not in the sum.
  const spent = () => {
    if (!run()) return t("detail.won", { won: won(props.item.spent) })

    return props.item.spent ? t("detail.won.more", { won: won(props.item.spent) }) : t("detail.won.later")
  }

  return (
    <div class="flex min-h-0 min-w-0 flex-col gap-3" data-slot="schedule-detail">
      {/* The buttons go to a line of their own where they would leave the name no room. */}
      <div class="flex flex-wrap items-center gap-2">
        <span
          class="line-clamp-2 min-w-0 flex-[1_1_180px] break-words text-16-medium text-text-strong"
          title={props.item.name}
        >
          {props.item.name}
        </span>
        <div class="flex flex-wrap gap-2">
          <Show
            when={run()}
            fallback={
              <Button type="button" variant="neutral" disabled={props.window.busy} onClick={() => act("now")}>
                {t("action.now")}
              </Button>
            }
          >
            <Button type="button" variant="neutral" disabled={props.window.busy} onClick={() => act("stop")}>
              {t("action.stop")}
            </Button>
          </Show>
          <Show when={props.item.status !== "done"}>
            <Button
              type="button"
              variant="neutral"
              disabled={props.window.busy}
              onClick={() => act(props.item.status === "active" ? "pause" : "resume")}
            >
              {t(props.item.status === "active" ? "action.pause" : "action.resume")}
            </Button>
          </Show>
          <Button type="button" variant="neutral" onClick={() => props.onEdit()}>
            {t("action.edit")}
          </Button>
          <Button type="button" variant="ghost" onClick={() => props.setRemoving(true)}>
            {t("action.remove")}
          </Button>
        </div>
      </div>
      <Show when={props.removing}>
        <Note
          title={t("remove.title", { name: props.item.name })}
          text={t(props.item.runs.some((run) => run.changed.length) ? "remove.kept" : "remove.hint")}
        >
          <Button type="button" size="small" variant="ghost" onClick={() => props.setRemoving(false)}>
            {t("action.cancel")}
          </Button>
          <Button
            type="button"
            size="small"
            variant="contrast"
            onClick={() => {
              props.setRemoving(false)
              act("remove")
            }}
          >
            {t("action.remove")}
          </Button>
        </Note>
      </Show>
      <Show when={props.item.reason}>{(reason) => <Note title={t("status.paused")} text={reason()} />}</Show>
      <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pe-1">
        <dl class="grid grid-cols-[fit-content(40%)_minmax(0,1fr)] gap-x-4 gap-y-1 break-keep text-13-regular">
          <Line name={t("detail.when")}>{props.item.says}</Line>
          <Show when={props.item.status === "active" && props.item.due}>
            {(due) => <Line name={t("detail.next")}>{say(due())}</Line>}
          </Show>
          <Show when={props.item.kind === "work"}>
            <Line name={t("detail.room")} title={props.item.directory}>
              {nameOf(props.item.directory)}
            </Line>
            <Show when={props.item.model}>{(model) => <Line name={t("detail.model")}>{model()}</Line>}</Show>
            <Show when={props.item.unasked?.length}>
              <Line name={t("detail.unasked")}>{props.item.unasked?.join(", ")}</Line>
            </Show>
            <Line name={t("detail.spent")}>{spent()}</Line>
          </Show>
        </dl>
        <section class="flex flex-col gap-1">
          <span class="text-13-medium text-text-strong">
            {t(props.item.kind === "work" ? "detail.text" : "detail.remind")}
          </span>
          <p class="whitespace-pre-wrap break-words text-13-regular text-text-base select-text">{props.item.text}</p>
        </section>
        <section class="flex flex-col gap-1.5">
          <span class="text-13-medium text-text-strong">{t("runs.title")}</span>
          <Show
            when={props.item.runs.length}
            fallback={<p class="text-13-regular text-text-weak">{t("runs.empty")}</p>}
          >
            <ul class="flex flex-col gap-2">
              <For each={props.item.runs}>
                {(run) => <RunRow run={run} kind={props.item.kind} window={props.window} say={say} />}
              </For>
            </ul>
          </Show>
        </section>
      </div>
    </div>
  )
}

function RunRow(props: {
  run: JabisuScheduleRun
  kind: JabisuSchedule["kind"]
  window: WindowProps
  say: (at: number) => string
}) {
  const t: Say = (key, params) => props.window.t(key, params)

  return (
    <li class="flex flex-col gap-1.5 rounded-[8px] border border-border-base p-3" data-slot="schedule-run">
      {/* When it was and what it cost go to the next line where they would not be read whole. */}
      <div class="flex flex-wrap items-center gap-x-2 break-keep text-13-regular">
        <span
          class="font-[600]"
          classList={{
            "text-text-strong": props.run.outcome !== "failed",
            "text-v2-state-fg-danger": props.run.outcome === "failed",
          }}
        >
          {t(`outcome.${props.run.outcome}`)}
        </span>
        <span class="min-w-0 flex-auto text-text-weak">{props.say(props.run.started)}</span>
        <Show when={props.kind === "work" && props.run.cost > 0}>
          <span class="shrink-0 text-12-regular text-text-weak">{t("detail.won", { won: won(props.run.cost) })}</span>
        </Show>
      </div>
      <Show when={props.run.note}>
        <p class="whitespace-pre-wrap break-words text-12-regular text-text-base select-text">{props.run.note}</p>
      </Show>
      <Show when={props.run.session || props.run.changed.length}>
        <div class="flex flex-wrap gap-1.5">
          <Show when={props.run.session}>
            {(session) => (
              <Button
                type="button"
                size="small"
                variant={props.run.outcome === "waiting" ? "contrast" : "neutral"}
                onClick={() => props.window.open(session())}
              >
                {t(props.run.outcome === "waiting" ? "action.answer" : "action.open")}
              </Button>
            )}
          </Show>
          <Show when={unfinished(props.run)}>
            <Button
              type="button"
              size="small"
              variant="neutral"
              disabled={props.window.busy}
              onClick={() => props.window.resume(props.run)}
            >
              {t("action.continue")}
            </Button>
          </Show>
          <Show when={props.run.changed.length}>
            <Button
              type="button"
              size="small"
              variant="ghost"
              // The longest of these, which a narrow window has no room for in one line.
              class="h-auto min-h-[24px] break-keep py-0.5 text-start"
              title={props.run.changed.join("\n")}
              disabled={props.window.busy}
              onClick={() => props.window.restore(props.run)}
            >
              {t(props.run.back ? "action.redo" : "action.restore", { count: props.run.changed.length })}
            </Button>
          </Show>
        </div>
      </Show>
    </li>
  )
}

function Line(props: { name: string; title?: string; children: JSX.Element }) {
  return (
    <>
      <dt class="text-text-weak">{props.name}</dt>
      <dd class="min-w-0 break-words text-text-base" title={props.title}>
        {props.children}
      </dd>
    </>
  )
}

function Note(props: { title: string; text: string; children?: JSX.Element }) {
  return (
    <div class="flex items-center gap-2 rounded-[8px] bg-surface-raised-base p-3" role="status">
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <span class="text-13-medium text-text-strong">{props.title}</span>
        <span class="break-words text-12-regular text-text-weak">{props.text}</span>
      </div>
      {props.children}
    </div>
  )
}
