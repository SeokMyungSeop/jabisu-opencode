import { useDialog } from "@opencode/ui/context/dialog"
import { Tooltip } from "@opencode/ui/tooltip"
import { Icon } from "@opencode/ui/icon"
import { JABISU } from "@opencode/ui/logo"
import { Show, createEffect, createMemo, createSignal } from "solid-js"
import { Schema } from "effect"
import createPresence from "solid-presence"
import { Composer } from "@/composer/composer"
import { ComposerDropzone } from "@/composer/dropzone"
import type { ComposerModel } from "@/composer/model"
import { PromptGitStatus, PromptWorkspaceSelector } from "@/new-session/workspace/selector"
import {
  PromptProjectAddButton,
  PromptProjectSelector,
  type PromptProjectController,
} from "@/new-session/project/selector"
import { useLanguage } from "@/runtime/i18n/language"
import { useWorkspaceLocation } from "@/workspaces/location"
import { useProviders } from "@/providers/catalog/providers"
import { NEW_SESSION_CONTENT_WIDTH } from "@/new-session/layout"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { Persistence } from "@/runtime/persistence/schema"
import type { NewSessionWorkspaceController } from "./workspace/controller"
import { NewSessionWordmark } from "./wordmark"
import { NewSessionStarters } from "./starters"
import { FirstStartDialog, type FirstStart } from "./first-start"

/** Where the connect dialog opens for each way to start; a key of the person's own starts at the list. */
const FIRST_START_PROVIDER: Record<FirstStart, string | undefined> = {
  account: "jabisu-account",
  free: "jabisu-free",
  key: undefined,
}
import type { ComposerStateTarget } from "@/composer/submission-state"

const providerTipDismissalDuration = 30 * 24 * 60 * 60 * 1000

export const WorkspaceOnboardingSchema = Persistence.struct({
  used: Schema.Boolean,
})

export const ProviderTipSchema = Persistence.struct({
  dismissedAt: Schema.Finite,
})

export const WorkspaceTipSchema = ProviderTipSchema

export const FirstConnectSchema = Persistence.struct({
  shown: Schema.Boolean,
})

export function NewSessionView(props: {
  composer: ComposerModel
  project: PromptProjectController
  workspace: NewSessionWorkspaceController
  /** 자비수's 「새 작업실」: greet instead of the wordmark, and name the 작업실 still to be made. */
  workroom?: boolean
  /** 자비수's chips for common office work fill this composer with a question frame. */
  starters?: ComposerStateTarget
}) {
  const language = useLanguage()

  const [onboarding, setOnboarding, , onboardingReady] = persisted(
    Persist.global("workspace-onboarding"),
    WorkspaceOnboardingSchema,
    { used: false },
  )

  const select = (value: string) => {
    props.workspace.selection.set(value)

    if (value !== "main") setOnboarding("used", true)
  }

  return (
    <div class="@container relative flex flex-col min-h-0 h-full flex-1">
      <div
        data-component="new-session"
        class="relative flex-1 min-h-0 overflow-hidden rounded-[10px] bg-v2-background-bg-base shadow-[var(--v2-elevation-raised)]"
      >
        <ComposerDropzone
          active={props.composer.state.drag === "active"}
          input={props.composer.model.selection.current()?.capabilities.input}
        />
        <div class="absolute inset-x-0 top-[25.375%] flex justify-center px-6">
          <div class={NEW_SESSION_CONTENT_WIDTH}>
            <Show when={props.workroom} fallback={<NewSessionWordmark />}>
              <div data-component="new-workroom" class="mx-auto flex max-w-[560px] flex-col items-center text-center">
                <h1
                  class="m-0 text-[34px] font-[800] leading-[1.14] tracking-[-0.05em] text-v2-text-text-base"
                  style={{ "font-family": '"Nanum Myeongjo", Batang, "바탕", serif' }}
                >
                  {language.t("jabisu.workroom.hero.title")}
                </h1>
                <p class="mt-3 max-w-[480px] text-[15px] leading-[1.75] text-v2-text-text-muted">
                  {language.t("jabisu.workroom.hero.lead")}
                </p>
              </div>
            </Show>
            <div class="mt-8 flex flex-col gap-8">
              <div class="flex flex-col gap-4">
                <Composer model={props.composer} />
                <Show when={props.starters}>
                  {(state) => <NewSessionStarters state={state()} onFilled={props.composer.restoreFocus} />}
                </Show>
              </div>
              <Show when={props.workroom}>
                <div class="flex min-h-7 items-center justify-center gap-1.5 text-[13px] text-v2-text-text-faint">
                  <Icon name="folder" size="small" />
                  {language.t("jabisu.workroom.pending")}
                </div>
              </Show>
              <Show when={!props.workroom && props.project.empty()}>
                <PromptProjectAddButton controller={props.project} />
              </Show>
              <Show when={!props.workroom && props.project.selected()}>
                <div class="flex min-h-7 min-w-0 flex-row flex-wrap items-center justify-center gap-0 text-v2-text-text-faint">
                  <PromptProjectSelector controller={props.project} placement="bottom" />
                  {/* 자비수 is for office work, so it shows neither git status nor git workspaces. */}
                  <Show
                    when={!JABISU && props.workspace.bar.visible()}
                    fallback={
                      <Show when={!JABISU}>
                        <PromptGitStatus
                          branch={props.workspace.bar.branch()}
                          noGit={!props.workspace.project.git()}
                          class="ms-1"
                        />
                      </Show>
                    }
                  >
                    <PromptWorkspaceSelector
                      value={props.workspace.selection.value()}
                      projectRoot={props.workspace.project.root()}
                      workspaces={props.workspace.project.workspaces()}
                      branches={props.workspace.project.branches()}
                      branch={props.workspace.bar.branch()}
                      onboarding={onboardingReady() && !onboarding.used}
                      onChange={select}
                      onCreate={props.workspace.selection.create}
                      onSearch={props.workspace.project.searchBranches}
                      onDone={props.composer.restoreFocus}
                      onViewAll={props.workspace.project.openAll}
                    />
                  </Show>
                </div>
              </Show>
            </div>
          </div>
        </div>
        <NewSessionTips
          selection={props.composer.model.selection}
          onDone={props.composer.restoreFocus}
          workspaceEligible={
            !JABISU &&
            !!props.project.selected() &&
            props.workspace.bar.visible() &&
            props.workspace.selection.value() !== "create" &&
            props.workspace.project.managed() === 0
          }
          onWorkspace={() => select("create")}
        />
      </div>
    </div>
  )
}

function NewSessionTips(props: {
  selection: ComposerModel["model"]["selection"]
  onDone: () => void
  workspaceEligible: boolean
  onWorkspace: () => void
}) {
  const language = useLanguage()
  const dialog = useDialog()
  const sdk = useWorkspaceLocation()
  const providers = useProviders(() => sdk().directory)

  const [providerState, setProviderState, , providerReady] = persisted(
    Persist.global("new-session.provider-tip"),
    ProviderTipSchema,
    { dismissedAt: 0 },
  )

  const [workspaceState, setWorkspaceState, , workspaceReady] = persisted(
    Persist.global("new-session.workspace-tip"),
    WorkspaceTipSchema,
    { dismissedAt: 0 },
  )

  const workspaceVisible = createMemo(
    () =>
      props.workspaceEligible &&
      workspaceReady() &&
      Date.now() - workspaceState.dismissedAt >= providerTipDismissalDuration,
  )

  const providerVisible = createMemo(
    () =>
      providerReady() &&
      providers.anyConnection() === false &&
      Date.now() - providerState.dismissedAt >= providerTipDismissalDuration,
  )

  const tip = createMemo<"workspace" | "provider" | undefined>(() => {
    if (providerVisible()) return "provider"

    if (workspaceVisible()) return "workspace"
  })

  const displayed = createMemo<"workspace" | "provider" | undefined>((previous) => tip() ?? previous)
  const [ref, setRef] = createSignal<HTMLDivElement>()

  const presence = createPresence({
    show: () => tip() !== undefined,
    element: () => ref() ?? null,
  })

  const open = () => {
    const current = tip()

    if (!current) return

    if (current === "workspace") {
      setWorkspaceState("dismissedAt", Date.now())
      props.onWorkspace()

      return
    }

    openConnect()
  }

  // The connect dialog, on one provider's sign-in or, with none named, on the list of every provider.
  const connect = (provider?: string) =>
    void import("@/providers/connect/dialog").then(({ DialogConnectProvider, useProviderConnectController }) => {
      const controller = useProviderConnectController()

      controller.select(provider)
      void dialog.show(() => (
        <DialogConnectProvider
          directory={sdk().directory}
          controller={controller}
          selection={props.selection}
          onDone={props.onDone}
        />
      ))
    })

  // 자비수 asks how to start first: its account, its free console with no sign-in, or a key of the person's own. The
  // connect dialog's back button still lists every provider.
  const openConnect = () => {
    if (!JABISU) return connect()

    void dialog.show(() => <FirstStartDialog onChoose={(way) => connect(FIRST_START_PROVIDER[way])} />)
  }

  // On 자비수's first start with no provider connected, the connect dialog opens by itself, once.
  const [firstConnect, setFirstConnect, , firstConnectReady] = persisted(
    Persist.global("jabisu.first-connect"),
    FirstConnectSchema,
    { shown: false },
  )

  createEffect(() => {
    if (!JABISU || !firstConnectReady() || firstConnect.shown || providers.anyConnection() !== false) return
    setFirstConnect("shown", true)
    openConnect()
  })

  const dismiss = () => {
    const current = tip()

    if (!current) return

    if (current === "workspace") {
      setWorkspaceState("dismissedAt", Date.now())

      return
    }

    setProviderState("dismissedAt", Date.now())
  }

  return (
    <Show when={presence.present()}>
      <div class="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-10">
        <div
          ref={setRef}
          data-component="new-session-tip"
          data-visible={tip() !== undefined}
          class="group/new-session-tip pointer-events-auto relative flex h-6 max-w-full items-center transition-[opacity,transform] duration-(--motion-slow) ease-[cubic-bezier(0.215,0.61,0.355,1)] motion-reduce:transition-none"
          classList={{ "data-[visible=false]:animate-out fade-out slide-out-to-bottom-4": true }}
        >
          <button
            type="button"
            class="flex h-6 min-w-0 items-center rounded-[4px] pl-1.5 text-[13px] leading-text-compact tracking-[-0.04px] text-v2-text-text-faint transition-[background-color,color] duration-(--motion-fast) ease-in-out hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-muted focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:text-v2-text-text-muted focus-visible:outline-none"
            onClick={open}
          >
            <span class="truncate">
              {language.t(displayed() === "workspace" ? "home.workspaceTip" : "home.providerTip")}
            </span>
            <span class="flex size-6 shrink-0 items-center justify-center" aria-hidden="true">
              <Icon name="chevron-down" size="small" class="-rotate-90" />
            </span>
          </button>
          <Tooltip
            class="hover-reveal absolute left-full top-0 flex h-6 w-7 items-center justify-end delay-0 duration-0 group-hover/new-session-tip:delay-[250ms] group-hover/new-session-tip:duration-(--motion-fast) group-hover/new-session-tip:opacity-100 focus-within:delay-0 focus-within:duration-0 focus-within:opacity-100"
            placement="top"
            openDelay={1000}
            value={language.t("common.dismiss")}
          >
            <button
              type="button"
              class="flex size-6 items-center justify-center rounded-[4px] text-v2-icon-icon-muted transition-[background-color,color] duration-(--motion-fast) ease-in-out hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-icon-icon-base focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:text-v2-icon-icon-base focus-visible:outline-none"
              aria-label={language.t("common.dismiss")}
              onClick={dismiss}
            >
              <Icon name="xmark-small" />
            </button>
          </Tooltip>
        </div>
      </div>
    </Show>
  )
}
