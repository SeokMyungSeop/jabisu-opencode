// Run by itself, `bun test` would work in the person's own OpenCode folders and leave files there. `bun run test` gives the
// tests an empty home first, and takes the same file names.
if (!process.env.OPENCODE_TEST_HOME) {
  console.error("Run `bun run test ./test/<file>` instead: `bun test` would use your own OpenCode folders.")
  process.exit(1)
}
