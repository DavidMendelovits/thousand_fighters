import type { Clock, ProviderAdapter, ProviderRegistry } from '../core/ports'
import { createAnthropic } from './anthropic'
import { createChrome, type ClientBroker } from './chrome'
import { createFakeProvider } from './fake'
import type { Env, FetchLike } from './http'
import { withNormalizer } from './normalizer'
import { createBfl, createFal } from './queued'
import { applyPriceOverrides, createDeepInfra, createLocal, createOpenAI } from './remote'

export type RegistryDeps = {
  clock: Clock
  env?: Env
  fetch?: FetchLike
  broker?: ClientBroker
  /** false in the browser runner: fake and chrome only */ remote?: boolean
}

export function registryOf(list: ProviderAdapter[]): ProviderRegistry {
  const by = new Map(list.map((a) => [a.id, a]))
  return { get: (id) => by.get(id), list: () => list }
}

export function createRegistry(d: RegistryDeps): ProviderRegistry & { notes: string[] } {
  const env = d.env ?? {}
  const deps = { env, fetch: d.fetch, sleep: (ms: number) => d.clock.sleep(ms) }
  const list: ProviderAdapter[] = [createFakeProvider({ clock: d.clock })]
  if (d.remote !== false)
    list.push(
      createDeepInfra(deps),
      createAnthropic(deps),
      createOpenAI(deps),
      createFal(deps),
      createBfl(deps),
      createLocal(deps),
    )
  list.push(createChrome({ broker: d.broker }))
  const notes = applyPriceOverrides(list, env.STUDIO_PRICES)
  return { ...registryOf(list.map((a) => (a.kind === 'fake' ? a : withNormalizer(a)))), notes }
}

/** Every env var the studio reads, for the README and the configs page. Values are never sent to the page. */
export const ENV_VARS: { name: string; used: string; secret: boolean }[] = [
  { name: 'DEEPINFRA_API_KEY', used: 'DeepInfra text, vision, image and embeddings', secret: true },
  { name: 'DEEPINFRA_BASE_URL', used: 'override for the DeepInfra endpoint', secret: false },
  { name: 'ANTHROPIC_API_KEY', used: 'Anthropic text and vision', secret: true },
  { name: 'ANTHROPIC_BASE_URL', used: 'override for the Anthropic endpoint', secret: false },
  { name: 'ANTHROPIC_EFFORT', used: 'effort level for Anthropic text calls (default medium)', secret: false },
  { name: 'OPENAI_API_KEY', used: 'OpenAI text, vision and image', secret: true },
  { name: 'OPENAI_BASE_URL', used: 'override for the OpenAI endpoint', secret: false },
  { name: 'FAL_KEY', used: 'fal.ai image models', secret: true },
  { name: 'FAL_QUEUE_BASE_URL', used: 'override for the fal queue endpoint', secret: false },
  { name: 'BFL_API_KEY', used: 'Black Forest Labs image models', secret: true },
  { name: 'BFL_API_BASE_URL', used: 'override for the BFL endpoint', secret: false },
  {
    name: 'LOCAL_BASE_URL',
    used: 'OpenAI-compatible server on your machine; setting it enables the local provider',
    secret: false,
  },
  { name: 'LOCAL_API_KEY', used: 'key for the local server, if it wants one', secret: true },
  {
    name: 'STUDIO_PRICES',
    used: 'JSON price overrides, e.g. {"deepinfra/<model>":{"in":0.2,"out":0.6}}',
    secret: false,
  },
  { name: 'STUDIO_ALLOW_REAL', used: 'set to 1 to let the server run configs that call paid providers', secret: false },
  { name: 'STUDIO_DATA_DIR', used: 'where the filesystem store writes (default studio/.data)', secret: false },
  { name: 'STUDIO_STORAGE', used: 'memory or fs (default fs locally, memory on Vercel)', secret: false },
  { name: 'PORT', used: 'API port (default 8787)', secret: false },
]
