import type { useLanguage } from "@/runtime/i18n/language"

const LEVEL = {
  default: "jabisu.thinking.default",
  none: "jabisu.thinking.none",
  // A model that only takes on or off.
  thinking: "jabisu.thinking.on",
  minimal: "jabisu.thinking.minimal",
  low: "jabisu.thinking.low",
  medium: "jabisu.thinking.medium",
  high: "jabisu.thinking.high",
  xhigh: "jabisu.thinking.xhigh",
  max: "jabisu.thinking.max",
} as const

const known = (id: string): id is keyof typeof LEVEL => Object.hasOwn(LEVEL, id)

/** How a model's thinking level reads beside its name. A level someone named in their own configuration keeps its name. */
export function thinkingLabel(id: string, language: Pick<ReturnType<typeof useLanguage>, "t">) {
  return known(id) ? language.t(LEVEL[id]) : id
}
