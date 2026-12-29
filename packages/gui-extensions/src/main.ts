import { Extension } from "./sdk/main"
import context from "./context"
import btw from "./btw"
import debug from "./debug"
import terminal from "./terminal"
import file from "./file"
import review from "./review"
import details from "./details"
import browser from "./browser"
import pairing from "./pairing"
import updater from "./updater"
import ssh from "./ssh"
import wsl from "./wsl"
import microsoftOffice from "./microsoft-office"
import documentText from "./document-text"
import transcription from "./transcription"
import jiphyeonjeon from "./jiphyeonjeon"
import schedule from "./schedule"
import support from "./support"
import bundledSkills from "./bundled-skills"
import work from "./work"
import bring from "./bring"
import law from "./law"
import sync from "./sync"
import quickCall from "./quick-call"

/**
 * Built-in extensions with their main entries. Lists every built-in so their ids stay reserved. `builtins.typecheck.ts`
 * checks that it provides every Ipc the renderer composition uses.
 */
export const builtins = Extension.compose(
  context,
  btw,
  debug,
  terminal,
  file,
  review,
  details,
  { ...browser, main: () => import("./browser/main") },
  { ...pairing, main: () => import("./pairing/main") },
  { ...updater, main: () => import("./updater/main") },
  { ...ssh, main: () => import("./ssh/main") },
  { ...wsl, main: () => import("./wsl/main") },
  microsoftOffice,
  documentText,
  transcription,
  jiphyeonjeon,
  { ...support, main: () => import("./support/main") },
  bundledSkills,
  schedule,
  work,
  law,
  bring,
  { ...quickCall, main: () => import("./quick-call/main") },
  sync,
)
