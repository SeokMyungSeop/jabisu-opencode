/**
 * Keeps requests to this PC off any proxy. Bun reads lowercase `no_proxy` alone whenever it is set, so both spellings get
 * the same merged list.
 */
export function keepLoopbackOffProxy(env: NodeJS.ProcessEnv) {
  const noProxy = [
    ...new Set(
      [env.NO_PROXY, env.no_proxy, "127.0.0.1,localhost,::1"].flatMap((value) =>
        (value ?? "").split(",").flatMap((entry) => entry.trim() || []),
      ),
    ),
  ].join(",")

  env.NO_PROXY = noProxy
  env.no_proxy = noProxy
}
