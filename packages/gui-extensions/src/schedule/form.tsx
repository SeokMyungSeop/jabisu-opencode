import { createMemo, createResource, createSignal, For, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import type { JabisuSchedule, JabisuScheduleModel, JabisuScheduleWhen } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { IconButton } from "@opencode/ui/icon-button"
import { Icon } from "@opencode/ui/icon"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { Select } from "@opencode/ui/select"
import { TextInput } from "@opencode/ui/text-input"
import { Textarea } from "@opencode/ui/textarea"
import { choiceOf, dayAfter, DAYS, fresh, MODES, nameOf, perDay, whenOf, type Choice, type Mode } from "./words"

export type Say = (key: string, params?: Record<string, string | number>) => string

export interface Draft {
  readonly id?: string
  readonly kind: "work" | "remind"
  readonly name: string
  readonly text: string
  readonly directory: string
  readonly choice: Choice
  /** What the AI it works with is called. */
  readonly model?: string
  /** Whether it reminds of a deadline the day before, so that the form says which day that is. */
  readonly deadline?: boolean
}

export interface Saved {
  readonly id?: string
  readonly kind: "work" | "remind"
  readonly name: string
  readonly text: string
  readonly directory: string
  readonly when: JabisuScheduleWhen
  readonly model?: Pick<JabisuScheduleModel, "providerID" | "id">
}

export const draftOf = (schedule: JabisuSchedule, now: Date): Draft => ({
  id: schedule.id,
  kind: schedule.kind,
  name: schedule.name,
  text: schedule.text,
  directory: schedule.directory,
  choice: choiceOf(schedule.when, now),
  ...(schedule.model ? { model: schedule.model } : {}),
})

const APART = [10, 15, 30, 60, 120, 180, 360, 720]

const DATES = [...Array.from({ length: 31 }, (_, index) => index + 1), 0]

/** Makes a schedule, or changes one: what, in which 작업실, with which AI, and when. */
export function ScheduleForm(props: {
  draft: Draft
  t: Say
  busy: boolean
  now: () => Date
  locale: string
  /** What the AI is called that a new one works with unless another is chosen. */
  model?: string
  /** The AIs to choose from, the one it works with first; nothing when they cannot be read. */
  models: (id?: string) => Promise<readonly JabisuScheduleModel[] | undefined>
  pick: () => Promise<string | undefined>
  onSave: (value: Saved) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = createStore<{ -readonly [Key in keyof Draft]: Draft[Key] }>({
    ...props.draft,
    choice: { ...props.draft.choice },
  })

  const choice = () => draft.choice
  const set = (changes: Partial<Choice>) => setDraft("choice", (old) => ({ ...old, ...changes }))
  const when = createMemo(() => whenOf(choice()))
  const [touched, setTouched] = createSignal(false)
  const [picked, setPicked] = createSignal<JabisuScheduleModel>()

  const [models] = createResource(
    () => draft.kind === "work",
    () => props.models(props.draft.id),
  )

  // Read while it loads, it would hide the whole window until then.
  const offered = () => (models.loading ? undefined : models())
  const model = () => picked() ?? offered()?.[0]
  const called = () => props.draft.model ?? props.model

  const ready = () =>
    !!when() && !!draft.name.trim() && !!draft.text.trim() && (draft.kind === "remind" || !!draft.directory)

  const toggle = <Value,>(list: readonly Value[], value: Value) =>
    list.includes(value) ? list.filter((item) => item !== value) : [...list, value]

  return (
    <form
      class="flex min-h-0 min-w-0 flex-1 flex-col"
      data-component="schedule-form"
      onSubmit={(event) => {
        event.preventDefault()
        setTouched(true)
        const time = when()

        if (!ready() || !time || props.busy) return
        const ai = draft.kind === "work" && model()
        props.onSave({
          ...(draft.id ? { id: draft.id } : {}),
          kind: draft.kind,
          name: draft.name.trim(),
          text: draft.text.trim(),
          directory: draft.directory,
          when: time,
          ...(ai ? { model: { providerID: ai.providerID, id: ai.id } } : {}),
        })
      }}
    >
      <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pe-1">
        {/* What a schedule is stays as it was made: a reminder has no 작업실 or AI to work with. */}
        <Show when={!draft.id}>
          <div class="flex flex-col gap-1.5">
            <SegmentedControl
              aria-label={props.t("form.kind")}
              value={draft.kind}
              onChange={(value) => value && setDraft("kind", value as Draft["kind"])}
            >
              <SegmentedControlItem value="work">{props.t("kind.work")}</SegmentedControlItem>
              <SegmentedControlItem value="remind">{props.t("kind.remind")}</SegmentedControlItem>
            </SegmentedControl>
            <p class="text-12-regular text-text-weak">{props.t(`kind.${draft.kind}.hint`)}</p>
          </div>
        </Show>
        <Labelled label={props.t("form.name")} for="schedule-name">
          <TextInput
            id="schedule-name"
            class="!w-full"
            autofocus
            appearance="large"
            invalid={touched() && !draft.name.trim()}
            placeholder={props.t(`form.name.${draft.kind}`)}
            value={draft.name}
            onInput={(event) => setDraft("name", event.currentTarget.value)}
          />
        </Labelled>
        <Labelled label={props.t("form.when")}>
          <div class="flex flex-wrap items-center gap-2" data-slot="schedule-when">
            <Select<Mode>
              options={[...MODES]}
              current={choice().mode}
              value={(mode) => mode}
              label={(mode) => props.t(`when.${mode}`)}
              onSelect={(mode) => mode && set({ mode })}
            />
            <Show when={choice().mode === "once"}>
              <TextInput
                type="datetime-local"
                class="!w-56"
                aria-label={props.t("when.once")}
                value={choice().at}
                onInput={(event) => set({ at: event.currentTarget.value })}
              />
            </Show>
            <Show when={choice().mode === "every"}>
              <Select<number>
                options={
                  APART.includes(choice().minutes) ? APART : [...APART, choice().minutes].toSorted((a, b) => a - b)
                }
                current={choice().minutes}
                value={(minutes) => String(minutes)}
                label={(minutes) =>
                  minutes % 60
                    ? props.t("when.minutes", { count: minutes })
                    : props.t("when.hours", { count: minutes / 60 })
                }
                onSelect={(minutes) => minutes && set({ minutes })}
              />
              <Time label={props.t("when.from")} value={choice().from} onChange={(from) => set({ from })} />
              <span class="text-13-regular text-text-weak">{props.t("when.from")}</span>
              <Time label={props.t("when.to")} value={choice().to} onChange={(to) => set({ to })} />
              <span class="text-13-regular text-text-weak">{props.t("when.to")}</span>
            </Show>
            <Show when={choice().mode !== "once" && choice().mode !== "every"}>
              <For each={choice().times.map((_, index) => index)}>
                {(index) => (
                  <span class="flex items-center">
                    <Time
                      label={props.t("form.when")}
                      value={choice().times[index] ?? ""}
                      onChange={(time) => set({ times: choice().times.map((old, at) => (at === index ? time : old)) })}
                    />
                    <Show when={choice().times.length > 1}>
                      <IconButton
                        type="button"
                        variant="ghost-muted"
                        icon={<Icon name="close" />}
                        aria-label={props.t("when.time.remove")}
                        onClick={() => set({ times: choice().times.filter((_, at) => at !== index) })}
                      />
                    </Show>
                  </span>
                )}
              </For>
              <Button
                type="button"
                size="small"
                variant="ghost"
                icon="plus"
                onClick={() => set({ times: [...choice().times, "17:00"] })}
              >
                {props.t("when.time.add")}
              </Button>
            </Show>
          </div>
          <Show when={choice().mode === "weekly"}>
            <div class="flex flex-wrap gap-1" role="group" aria-label={props.t("when.weekly")}>
              <For each={DAYS}>
                {(day) => (
                  <Pick on={choice().days.includes(day)} onClick={() => set({ days: toggle(choice().days, day) })}>
                    {day}
                  </Pick>
                )}
              </For>
            </div>
          </Show>
          <Show when={choice().mode === "every"}>
            <div class="flex flex-wrap gap-1" role="group" aria-label={props.t("when.on")}>
              <For each={DAYS}>
                {(day) => (
                  <Pick on={choice().on.includes(day)} onClick={() => set({ on: toggle(choice().on, day) })}>
                    {day}
                  </Pick>
                )}
              </For>
            </div>
          </Show>
          <Show when={choice().mode === "monthly"}>
            <div class="flex flex-wrap gap-1" role="group" aria-label={props.t("when.monthly")}>
              <For each={DATES}>
                {(date) => (
                  <Pick
                    on={choice().dates.includes(date)}
                    onClick={() => set({ dates: toggle(choice().dates, date) })}
                    label={date ? props.t("when.date", { date }) : undefined}
                  >
                    {date || props.t("when.last")}
                  </Pick>
                )}
              </For>
            </div>
          </Show>
          <Show
            when={
              draft.deadline &&
              draft.kind === "remind" &&
              choice().mode === "once" &&
              dayAfter(choice().at, props.locale)
            }
          >
            {(date) => <p class="text-12-regular text-text-weak">{props.t("form.deadline", { date: date() })}</p>}
          </Show>
          <Show when={draft.kind === "work" && perDay(choice()) > 3}>
            <p class="text-12-regular text-text-weak">{props.t("when.often", { count: perDay(choice()) })}</p>
          </Show>
        </Labelled>
        <Labelled label={props.t(draft.kind === "work" ? "form.text" : "form.remind")} for="schedule-text">
          <Textarea
            id="schedule-text"
            class="!w-full"
            rows={draft.kind === "work" ? 6 : 2}
            invalid={touched() && !draft.text.trim()}
            placeholder={props.t(draft.kind === "work" ? "form.text.placeholder" : "form.remind.placeholder")}
            value={draft.text}
            onInput={(event) => setDraft("text", event.currentTarget.value)}
          />
          <Show when={draft.kind === "work"}>
            <p class="text-12-regular text-text-weak">{props.t("form.text.hint")}</p>
          </Show>
        </Labelled>
        <Show when={draft.kind === "work"}>
          <Labelled label={props.t("form.room")}>
            <div class="flex items-center gap-2">
              <span class="min-w-0 truncate text-13-regular text-text-base" title={draft.directory}>
                {draft.directory ? nameOf(draft.directory) : props.t("form.room.pick")}
              </span>
              <Button
                type="button"
                size="small"
                variant="neutral"
                onClick={() => void props.pick().then((folder) => folder && setDraft("directory", folder))}
              >
                {props.t("form.room.change")}
              </Button>
            </div>
          </Labelled>
          <Labelled label={props.t("form.model")}>
            <Show
              when={model() || called()}
              fallback={<p class="text-12-regular text-text-weak">{props.t("form.model.none")}</p>}
            >
              {/* That one cannot be used stands apart from its name, so that a long name is cut short before it is. */}
              <div class="flex flex-wrap items-center gap-x-2">
                <div class="max-w-full">
                  <Select<JabisuScheduleModel>
                    aria-label={props.t("form.model")}
                    placement="bottom-start"
                    contentClass="!max-w-[min(30rem,calc(100vw-1rem))]"
                    options={[...(offered() ?? [])]}
                    current={model()}
                    placeholder={called()}
                    disabled={!offered()}
                    invalid={model()?.usable === false}
                    value={(item) => `${item.providerID}/${item.id}`}
                    label={(item) => item.name}
                    onSelect={(item) => item && setPicked(item)}
                  >
                    {(item) => (
                      <>
                        <span class="min-w-0 truncate">{item.name}</span>
                        <Show when={!item.usable}>
                          <span class="shrink-0 text-text-weak">{props.t("form.model.gone")}</span>
                        </Show>
                      </>
                    )}
                  </Select>
                </div>
                <Show when={model()?.usable === false}>
                  <span class="text-12-regular text-v2-state-fg-danger">{props.t("form.model.gone")}</span>
                </Show>
              </div>
              <p class="text-12-regular text-text-weak">{props.t("form.model.hint")}</p>
            </Show>
          </Labelled>
        </Show>
      </div>
      <div class="flex shrink-0 justify-end gap-2 pt-3">
        <Button type="button" variant="ghost" onClick={() => props.onCancel()}>
          {props.t("action.cancel")}
        </Button>
        <Button type="submit" variant="contrast" disabled={props.busy || (touched() && !ready())}>
          {props.t(draft.id ? "action.save" : "action.keep")}
        </Button>
      </div>
    </form>
  )
}

export const blank = (kind: Draft["kind"], directory: string, now: Date): Draft => ({
  kind,
  name: "",
  text: "",
  directory,
  choice: kind === "remind" ? { ...fresh(now), mode: "once" } : fresh(now),
})

function Labelled(props: { label: string; for?: string; children: JSX.Element }) {
  return (
    <div class="flex flex-col gap-1.5">
      <label class="text-13-medium text-text-strong" for={props.for}>
        {props.label}
      </label>
      {props.children}
    </div>
  )
}

function Time(props: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <TextInput
      type="time"
      class="!w-36"
      aria-label={props.label}
      value={props.value}
      onInput={(event) => props.onChange(event.currentTarget.value)}
    />
  )
}

/** A day of the week or a date that is on or off. */
function Pick(props: { on: boolean; label?: string; onClick: () => void; children: JSX.Element }) {
  return (
    <button
      type="button"
      aria-pressed={props.on}
      aria-label={props.label}
      class="h-7 min-w-7 rounded-[6px] border px-1.5 text-13-regular"
      classList={{
        "border-transparent bg-surface-raised-base text-text-weak hover:bg-surface-raised-base-hover": !props.on,
        "border-border-strong-base bg-surface-raised-base-hover text-text-strong font-[600]": props.on,
      }}
      onClick={() => props.onClick()}
    >
      {props.children}
    </button>
  )
}
