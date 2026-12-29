/** The model 자비수 starts with, as the engine does (`RECOMMENDED` in core's model.ts). */
export const RECOMMENDED = "deepseek/deepseek-v4.1-flash"

type Provider = { readonly id: string; readonly models: Readonly<Record<string, { readonly id: string }>> }
type Key = { providerID: string; modelID: string }

/**
 * What a new conversation starts with when nobody chose a model. The first connected provider's newest model came
 * first, and with OpenAI beside OpenRouter that was one that cost tens of times as much as the engine's own choice.
 */
export function startingModel(providers: readonly Provider[], valid: (model: Key) => boolean) {
  const each = providers.flatMap((provider) => {
    const models = Object.values(provider.models)
    return { provider, pick: models.find((model) => model.id === RECOMMENDED), first: models[0] }
  })
  return [
    ...each.map((item) => ({ ...item, model: item.pick })),
    ...each.map((item) => ({ ...item, model: item.first })),
  ]
    .flatMap((item) => (item.model ? [{ providerID: item.provider.id, modelID: item.model.id }] : []))
    .find(valid)
}
