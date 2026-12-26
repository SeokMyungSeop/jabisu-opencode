import { expect, test } from "bun:test"
import { dict as en } from "@/runtime/i18n/en"
import { dict as ko } from "@/runtime/i18n/ko"
import { permissionDetails, permissionKind } from "./permission-kind"

test("explains a request a person must answer by what is at stake", () => {
  const kind = (request: Partial<Parameters<typeof permissionKind>[0]>) =>
    permissionKind({ action: "edit", attended: true, resources: ["C:/Users/me/Desktop/a.txt"], ...request })
  expect(kind({ action: "shell", attended: false })).toBe("shell")
  expect(kind({ action: "shell" })).toBe("shell_change")
  expect(kind({ attended: false })).toBe("edit")
  expect(kind({})).toBe("edit_outside")
  expect(kind({ resources: ["//server/share/a.txt"] })).toBe("edit_outside")
  expect(kind({ resources: ["opencode.json"] })).toBe("edit_settings")
  expect(kind({ resources: ["a.txt"], metadata: { kind: "file_remove" } })).toBe("file_remove")
  expect(kind({ attended: false, metadata: { kind: "file_remove" } })).toBe("edit")
  expect(kind({ metadata: { kind: "worktree_remove" } })).toBe("worktree_remove")
  expect(kind({ metadata: { kind: "session_move" } })).toBe("session_move")
  expect(kind({ action: "sketchy_install" })).toBe("sketchy_install")
})

test("shows a person the whole command, with the folder it goes to first", () => {
  const command = "cd C:\\Users\\me\\Desktop; mkdir 새폴더"
  const request = { resources: ["mkdir 새폴더"], metadata: { command, workdir: "C:\\work" } }
  expect(permissionDetails({ ...request, attended: true })).toEqual([
    { text: command },
    { text: "C:\\work", label: "folder" },
  ])
  expect(permissionDetails(request)).toEqual([{ text: "mkdir 새폴더" }])
})

test("names where a moved file goes, and what else is changed with a deletion", () => {
  const desktop = "C:/Users/me/Desktop"
  expect(
    permissionDetails({
      attended: true,
      resources: ["보고서.txt", `${desktop}/보고서.txt`, "a.txt", `${desktop}/b.txt`],
      metadata: { removed: [{ file: "보고서.txt", to: `${desktop}/보고서.txt` }, { file: "a.txt" }] },
    }),
  ).toEqual([
    { text: `보고서.txt → ${desktop}/보고서.txt` },
    { text: "a.txt" },
    { text: `${desktop}/b.txt`, label: "changed" },
  ])
})

test("has the words for each in Korean and English", () => {
  for (const kind of [
    "shell",
    "shell_change",
    "edit_outside",
    "edit_settings",
    "file_remove",
    "worktree_remove",
    "session_move",
  ])
    for (const dict of [en, ko] as Record<string, string>[])
      expect(dict[`settings.permissions.tool.${kind}.description`]).toBeTruthy()
})
