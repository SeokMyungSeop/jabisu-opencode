import { expect, test } from "bun:test"
import { keepLoopbackOffProxy } from "./no-proxy.js"

test("both spellings keep every given host and this PC off the proxy", () => {
  const env: NodeJS.ProcessEnv = { NO_PROXY: "intra.go.kr, localhost", no_proxy: "files.go.kr" }
  keepLoopbackOffProxy(env)
  expect(env.NO_PROXY).toBe("intra.go.kr,localhost,files.go.kr,127.0.0.1,::1")
  expect(env.no_proxy).toBe(env.NO_PROXY)
})
