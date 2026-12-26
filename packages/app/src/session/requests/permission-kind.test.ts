import { expect, test } from "bun:test"
import { dict as en } from "@/runtime/i18n/en"
import { dict as ko } from "@/runtime/i18n/ko"
import { permissionKind } from "./permission-kind"

test("explains a request a person must answer by what is at stake", () => {
  expect(permissionKind({ action: "shell" })).toBe("shell")
  expect(permissionKind({ action: "shell", attended: true })).toBe("shell_change")
  expect(permissionKind({ action: "edit" })).toBe("edit")
  expect(permissionKind({ action: "edit", attended: true })).toBe("edit_outside")
  expect(permissionKind({ action: "edit", attended: true, metadata: { kind: "session_move" } })).toBe("session_move")
  expect(permissionKind({ action: "sketchy_install", attended: true })).toBe("sketchy_install")
})

test("has the words for each in Korean and English", () => {
  for (const kind of ["shell", "shell_change", "edit_outside", "session_move"])
    for (const dict of [en, ko] as Record<string, string>[])
      expect(dict[`settings.permissions.tool.${kind}.description`]).toBeTruthy()
})
