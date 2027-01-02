import { expect, test } from "bun:test"
import { Glob } from "bun"
import path from "node:path"

// A section that loads only once Settings opens appears after the ones below it, and pushes them down as someone is
// about to press them.
test("loads every settings section before Settings opens", async () => {
  const late: string[] = []
  const found: string[] = []

  for (const file of new Glob("*/renderer.tsx").scanSync(import.meta.dir)) {
    const source = await Bun.file(path.join(import.meta.dir, file)).text()

    for (const page of source.split("ctx.add(SettingsPage").slice(1)) {
      // The first component inside the page's own Suspense.
      const name = page.match(/<Suspense>\s*<(\w+)/)?.[1]

      if (!name || !new RegExp(`const ${name} = lazy\\(`).test(source)) continue
      found.push(name)

      if (!source.includes(`${name}.preload()`)) late.push(`${file}: ${name}`)
    }
  }

  expect(late).toEqual([])
  expect(found).toContain("CurrencySection")
  expect(found.length).toBeGreaterThanOrEqual(12)
})
