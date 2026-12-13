import { JABISU } from "@opencode/ui/logo"

// 자비수 puts its free console first, for trying it with no key, then the 자비수 account, whose sign-in also carries
// conversations to the person's other PCs, and OpenRouter next: one key reaches most models, and audio transcription
// needs it. EXAONE follows: a Korean model each person connects with their own free key.
export const popularProviders = JABISU
  ? [
      "jabisu-free",
      "jabisu-account",
      "openrouter",
      "exaone",
      "openai",
      "google",
      "anthropic",
      "github-copilot",
      "opencode",
      "opencode-go",
      "vercel",
    ]
  : ["opencode-go", "opencode", "anthropic", "github-copilot", "openai", "google", "openrouter", "vercel"]

/** Providers shown with the 「recommended」 tag. */
export const recommendedProviders: ReadonlySet<string> = new Set(
  JABISU ? ["jabisu-free", "jabisu-account", "openrouter"] : ["opencode", "opencode-go"],
)
