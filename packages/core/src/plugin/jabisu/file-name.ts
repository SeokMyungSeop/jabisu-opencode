export * as FileName from "./file-name.js"

/**
 * The path as Windows can keep it. A model names files as people title them: 「주민자치: 포스터.png」 would write into a
 * hidden stream of an empty 「주민자치」, and 「준비됐나요?.png」 into nothing.
 */
export function writable(file: string) {
  const drive = /^[A-Za-z]:(?=[\\/])/.exec(file)?.[0] ?? ""

  return (
    drive +
    file
      .slice(drive.length)
      .split(/([\\/])/)
      .map((part) => {
        if (part.length < 2) return part.replace(/[<>:"|?*]/, "_")
        const kept = part
          // oxlint-disable-next-line no-control-regex -- the control characters are what Windows refuses
          .replace(/[<>"?*\x00-\x1f]/g, "")
          .replace(/\s*[:|]\s*/g, " - ")
          .replace(/^(?: - )+/, "")

        if (/^\.+$/.test(part)) return part

        return kept.replace(/^(?=\.[^.]+$)/, "이름 없음").replace(/[. ]+$/, "") || "이름 없음"
      })
      .join("")
  )
}
