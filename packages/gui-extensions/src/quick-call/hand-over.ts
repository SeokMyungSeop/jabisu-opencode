import { HAND_OVER_ARGUMENT } from "./call"

/** The words of the entry in Explorer's menu. */
const LABEL = "자비수에게 맡기기"

/** The files and folders a start of the app names. Explorer starts it once for each one the person selected. */
export function handedOver(argv: readonly string[]) {
  return argv.flatMap((argument) => {
    const path = argument.startsWith(HAND_OVER_ARGUMENT) ? argument.slice(HAND_OVER_ARGUMENT.length) : ""

    return path ? [path] : []
  })
}

/**
 * The registry file that puts the entry in Explorer's menu for files and folders of this person, or takes it away
 * without a program. One file holds every key, so `reg import` writes them together.
 */
export function menuRegistry(program?: string) {
  const text = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`

  const keys = ["*", "Directory"].flatMap((kind) => {
    const key = `HKEY_CURRENT_USER\\Software\\Classes\\${kind}\\shell\\Jabisu`

    if (!program) return [`[-${key}]`, ""]

    return [
      `[${key}]`,
      `@=${text(LABEL)}`,
      `"Icon"=${text(`"${program}",0`)}`,
      "",
      `[${key}\\command]`,
      `@=${text(`"${program}" "${HAND_OVER_ARGUMENT}%1"`)}`,
      "",
    ]
  })

  return ["Windows Registry Editor Version 5.00", "", ...keys].join("\r\n")
}
