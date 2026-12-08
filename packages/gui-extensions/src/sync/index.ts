import { Extension } from "../sdk"
import en from "./i18n/en"

/**
 * 자비수 대화 연동: the 「설정 › 연동」 page. It shows what this PC keeps to itself and what waits for the person, and
 * passes their choices to the 자비수 account plugin, which owns every record.
 */
export default Extension.define({
  id: "sync",
  i18n: { en, ko: () => import("./i18n/ko") },
})
