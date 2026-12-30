import { Extension } from "../sdk"
import en from "./i18n/en"

/**
 * Text previews in the file view of Hangul (HWP, HWPX) documents, Word, Excel and PowerPoint 97-2003 files, and newer ones
 * too damaged to be drawn.
 */
export default Extension.define({
  id: "document-text",
  i18n: { en, ko: () => import("./i18n/ko") },
})
