import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// `bun run test` gives the tests a home of their own. Run by itself, `bun test` left what their commands had said in the
// person's.
if (!process.env.OPENCODE_TEST_HOME) {
  const home = mkdtempSync(join(tmpdir(), "opencode-test-home-"))
  Object.assign(process.env, {
    OPENCODE_TEST_HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_STATE_HOME: join(home, ".local", "state"),
  })
  process.on("exit", () => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
}

process.env.OPENCODE_DB = ":memory:"
process.env.NPM_CONFIG_AUDIT = "false"
