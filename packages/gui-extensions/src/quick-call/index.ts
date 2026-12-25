import { Schema } from "effect"
import { Extension, Store } from "../sdk"
import { QuickCall, Shortcut } from "./contract"
import en from "./i18n/en"

/** 자비수: a key that calls the app from any program, an icon by the clock, and a start with Windows. */
export default Extension.define({
  id: "quick-call",
  provides: { quickCall: QuickCall },
  stores: {
    shortcut: Store.main(Shortcut, "Control+Alt+J"),
    // Off until the person asks: closing the window has always ended the app.
    background: Store.main(Schema.Boolean, false),
  },
  i18n: { en, ko: () => import("./i18n/ko") },
})
