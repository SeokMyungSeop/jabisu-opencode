export * as FileName from "./file-name.js"

/**
 * The path as Windows can keep it. A model names files as people title them: 「주민자치: 포스터.png」 would write into a
 * hidden stream of an empty 「주민자치」, and 「준비됐나요?.png」 into nothing.
 */
export function writable(file: string) {
  // The drive, also after the prefix of a long path (「\\?\C:\」), is no name.
  const drive = /^(?:[\\/]{2}[?.][\\/])?(?:[A-Za-z]:(?=[\\/]))?/.exec(file)?.[0] ?? ""

  return (
    drive +
    file
      .slice(drive.length)
      .split(/([\\/])/)
      .map((part) => {
        if (/^(?:[\\/]|\.*)$/.test(part)) return part
        const kept = part
          // oxlint-disable-next-line no-control-regex -- the control characters are what Windows refuses
          .replace(/[<>"?*\x00-\x1f]/g, "")
          .replace(/\s*[:|]\s*/g, " - ")
          .replace(/^(?: - )+/, "")
          .replace(/[. ]+$/, "")

        if (kept === part) return part

        // Nothing but signs before the extension leaves no name: 「???.png」.
        return /^(?:\.[^.]+)?$/.test(kept) ? `이름 없음${kept}` : kept
      })
      .join("")
  )
}
