import { lazy, onCleanup, Suspense } from "solid-js"
import { Command, onIdle, type Setup } from "../sdk"
import type definition from "./index"

const Manager = lazy(() => import("./manager"))

const setup: Setup<typeof definition> = (ctx) => {
  // Schedules run in the desktop's own server, on this PC. The app's left list and its notices open this window.
  if (!ctx.desktop) return

  onCleanup(onIdle(() => void Manager.preload()))

  ctx.add(Command, {
    id: "open",
    get title() {
      return ctx.t("command.open")
    },
    run: () => {
      ctx.dialogs.open((dialog) => (
        <Suspense>
          <Manager dialog={dialog} />
        </Suspense>
      ))
    },
  })
}

export default setup
