import { Extension } from "../sdk"
import en from "./i18n/en"

/** 자비수 예약: what the AI does by itself, or reminds of, at set times. The engine keeps and runs them. */
export default Extension.define({
  id: "schedule",
  i18n: { en, ko: () => import("./i18n/ko") },
})
