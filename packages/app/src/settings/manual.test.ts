import { expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "fs"
import path from "path"
import { dict } from "@/runtime/i18n/ko"
import { pageLabels } from "./pages"
import { clientSettings } from "./search-catalog"

// 자비수's manual leads people to a page of the settings and to what is on it. It once sent them to the wrong page for
// the color of the screen, and the AI told everyone who asked the same.
const root = path.resolve(import.meta.dirname, "../../../..")
const read = (file: string) => readFileSync(path.join(root, file), "utf8").replaceAll("\r\n", "\n")
const said = (key: string) => (dict as Record<string, string>)[key] ?? key

/** A way into the settings of 자비수, not of Windows, up to the next one or the end of the line. */
const PLACE = /(?<!윈도우 |Windows |환경 )설정 (?:→|›) (.*?)(?=(?<!윈도우 |Windows |환경 )설정 (?:→|›)|$)/g

/** What stands on each page, by the page's name: its own rows, and those an extension puts there. */
const pages = () => {
  const found = new Map<string, Set<string>>(Object.values(pageLabels).map((key) => [said(key), new Set<string>()]))
  for (const entry of clientSettings)
    for (const key of [entry.label, entry.section]) if (key) found.get(said(pageLabels[entry.tab]))!.add(said(key))
  // Its switch is listed only in 자비수's own build, and what may be added stands on tabs of a page.
  found.get("환경 설정")!.add(said("jabisu.personal.setting.title"))
  found.get("확장")!.add(said("command.category.mcp"))
  // The account has a page of its own, which its extension makes.
  found.set("계정", new Set())
  const extensions = "packages/gui-extensions/src"
  for (const entry of readdirSync(path.join(root, extensions), { withFileTypes: true })) {
    const setup = `${extensions}/${entry.name}/renderer.tsx`
    if (!entry.isDirectory() || !existsSync(path.join(root, setup))) continue
    if (!/ctx\.add\(SettingsPage, \{\s*id: "[^"]*",\s*page: "general"/.test(read(setup))) continue
    for (const [, words] of read(`${extensions}/${entry.name}/i18n/ko.ts`).matchAll(/:\s*"((?:[^"\\]|\\.)*)"/g))
      found.get("환경 설정")!.add(words)
  }
  return found
}

test("the manual names places in the settings that are there", () => {
  const folder = "packages/core/src/plugin/jabisu/skills/jabisu-guide"
  const files = [...readdirSync(path.join(root, folder)).map((file) => `${folder}/${file}`), "README.md"]
  const found = pages()
  const wrong: string[] = []
  let places = 0

  for (const file of files)
    for (const line of read(file).replaceAll("*", "").split("\n"))
      for (const [whole, rest] of line.matchAll(PLACE)) {
        places++
        const [page, row] = rest.split(/ (?:→|›) /).map((part) => part.replace(/^「/, ""))
        const name = [...found.keys()].filter((key) => page.startsWith(key)).toSorted((a, b) => b.length - a.length)[0]
        if (!name) wrong.push(`${path.basename(file)}: ${whole.slice(0, 60)}`)
        // What comes after a page that ends there is a sentence of its own, such as `설정 → 알림에서 …`.
        const next = page.length > name?.length + 4 || row === undefined ? undefined : row
        const quoted = /^[^「→]{0,6}「([^」]+)」/.exec(page.slice(name?.length ?? 0))?.[1]
        for (const place of [next, quoted])
          if (
            name &&
            name !== "계정" &&
            place &&
            ![...found.get(name)!].some((words) => words.length > 1 && place.startsWith(words))
          )
            wrong.push(`${path.basename(file)}: ${name} → ${place.slice(0, 40)}`)
      }

  expect(wrong).toEqual([])
  expect(places).toBeGreaterThan(40)
})
