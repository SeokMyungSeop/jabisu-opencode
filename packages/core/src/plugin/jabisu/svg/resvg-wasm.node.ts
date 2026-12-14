import { createRequire } from "node:module"

export default process.env.OPENCODE_RESVG_WASM_PATH ??
  createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm")
