// @ts-ignore Bun embeds static file imports when compiling the CLI.
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm" with { type: "file" }

export default resvgWasm as string
