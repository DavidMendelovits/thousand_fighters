// The OpenAI-compatible providers: OpenAI, DeepInfra and the local slot.
import type { ModelInfo, Price, ProviderAdapter } from '../core/ports'
import { createOpenAICompat } from './openaiCompat'
import type { AdapterDeps } from './http'

const tok = (i: number, o: number): Price => ({ kind: 'tokens', inPerMTok: i, outPerMTok: o })
const PR22 = 'image_models.json on the pluggable-image-models branch (PR 22)'

export const OPENAI_MODELS: ModelInfo[] = [
  {
    id: 'gpt-image-2',
    port: 'image',
    label: 'GPT Image 2',
    price: { kind: 'image', perImage: 0.21 },
    priceSource: PR22,
    maxRefs: 16,
    transparent: null,
    extra: { quality: 'high' },
  },
  {
    id: 'gpt-image-2.5-sunburst',
    port: 'image',
    label: 'GPT Image 2.5 Sunburst',
    price: { kind: 'image', perImage: 0.05 },
    priceSource: PR22,
    maxRefs: 16,
    transparent: true,
  },
  {
    id: '*',
    port: 'image',
    label: 'any OpenAI image model',
    price: null,
    priceSource: 'not in the table',
    maxRefs: 16,
    transparent: null,
  },
  {
    id: '*',
    port: 'text',
    label: 'any OpenAI chat model',
    price: null,
    priceSource: 'not in the table: set STUDIO_PRICES',
  },
  {
    id: '*',
    port: 'vision',
    label: 'any OpenAI vision model',
    price: null,
    priceSource: 'not in the table: set STUDIO_PRICES',
  },
  {
    id: '*',
    port: 'embed',
    label: 'any OpenAI embedding model',
    price: null,
    priceSource: 'not in the table: set STUDIO_PRICES',
  },
]

export function createOpenAI(d: AdapterDeps): ProviderAdapter {
  return createOpenAICompat({
    ...d,
    id: 'openai',
    label: 'OpenAI',
    kind: 'remote',
    keyEnv: 'OPENAI_API_KEY',
    otherEnv: ['OPENAI_BASE_URL'],
    baseUrl: d.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    models: OPENAI_MODELS,
    concurrency: 4,
    imageEdits: true,
    capabilities: {
      text: { streaming: true, json: true },
      image: { edit: true, referenceImages: 16, transparentBackground: null, streaming: false },
      vision: { multiQuestion: true },
      embed: {},
    },
  })
}

// DeepInfra's prices change often and were not checked against its site in this pass, so the table lists the model
// ids the run configs use with no price. Set STUDIO_PRICES to fill them in; until then a capped build refuses them.
const DI = 'not verified: set STUDIO_PRICES (see README)'
export const DEEPINFRA_MODELS: ModelInfo[] = [
  {
    id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    port: 'text',
    label: 'Llama 3.3 70B Turbo',
    price: null,
    priceSource: DI,
  },
  {
    id: 'meta-llama/Llama-3.2-11B-Vision-Instruct',
    port: 'vision',
    label: 'Llama 3.2 11B Vision',
    price: null,
    priceSource: DI,
  },
  {
    id: 'black-forest-labs/FLUX-1-schnell',
    port: 'image',
    label: 'FLUX.1 schnell',
    price: null,
    priceSource: DI,
    maxRefs: 0,
    transparent: false,
  },
  { id: 'BAAI/bge-m3', port: 'embed', label: 'bge-m3', price: null, priceSource: DI },
  { id: '*', port: 'text', price: null, priceSource: DI },
  { id: '*', port: 'vision', price: null, priceSource: DI },
  { id: '*', port: 'image', price: null, priceSource: DI, maxRefs: 0, transparent: false },
  { id: '*', port: 'embed', price: null, priceSource: DI },
]

export function createDeepInfra(d: AdapterDeps): ProviderAdapter {
  return createOpenAICompat({
    ...d,
    id: 'deepinfra',
    label: 'DeepInfra',
    kind: 'remote',
    keyEnv: 'DEEPINFRA_API_KEY',
    otherEnv: ['DEEPINFRA_BASE_URL'],
    baseUrl: d.env.DEEPINFRA_BASE_URL ?? 'https://api.deepinfra.com/v1/openai',
    models: DEEPINFRA_MODELS,
    concurrency: 6,
    imageEdits: false,
    imageBody: { response_format: 'b64_json' },
    capabilities: {
      text: { streaming: true, json: true },
      image: { edit: false, referenceImages: 0, transparentBackground: false, streaming: false },
      vision: { multiQuestion: true },
      embed: {},
    },
  })
}

const FREE: Price = { kind: 'free' }
/** Any OpenAI-compatible server on your own machine or network: Ollama, llama.cpp, vLLM, LM Studio, ComfyUI bridges. */
export function createLocal(d: AdapterDeps): ProviderAdapter {
  const base = d.env.LOCAL_BASE_URL
  return createOpenAICompat({
    ...d,
    id: 'local',
    label: 'Local (OpenAI-compatible)',
    kind: 'local',
    keyEnv: 'LOCAL_API_KEY',
    otherEnv: ['LOCAL_BASE_URL'],
    availableWithoutKey: true,
    baseUrl: base ?? 'http://127.0.0.1:11434/v1',
    unavailableReason: base ? undefined : 'LOCAL_BASE_URL is not set',
    concurrency: 1,
    imageEdits: false,
    imageBody: { response_format: 'b64_json' },
    models: (['text', 'vision', 'image', 'embed'] as const).map((port) => ({
      id: '*',
      port,
      label: 'whatever the server serves',
      price: FREE,
      priceSource: 'your own hardware',
      maxRefs: 0,
      transparent: false,
    })),
    capabilities: {
      text: { streaming: true, json: true },
      image: { edit: false, referenceImages: 0, transparentBackground: false, streaming: false },
      vision: { multiQuestion: true },
      embed: {},
    },
  })
}

/** Price overrides from the STUDIO_PRICES env var: {"deepinfra/<model>": {"in": 0.2, "out": 0.6}, "bfl/flux-2-pro": {"image": 0.03}} */
export function applyPriceOverrides(adapters: ProviderAdapter[], json: string | undefined): string[] {
  if (!json) return []
  let table: Record<string, { in?: number; out?: number; image?: number }>
  try {
    table = JSON.parse(json) as typeof table
  } catch {
    return ['STUDIO_PRICES is not valid JSON; ignored']
  }
  const notes: string[] = []
  for (const [key, p] of Object.entries(table)) {
    const i = key.indexOf('/')
    const a = adapters.find((x) => x.id === key.slice(0, i))
    const model = key.slice(i + 1)
    if (!a || !p || typeof p !== 'object') {
      notes.push(`STUDIO_PRICES: skipped ${key}`)
      continue
    }
    const price: Price =
      typeof p.image === 'number'
        ? { kind: 'image', perImage: p.image }
        : typeof p.in === 'number' && typeof p.out === 'number'
          ? tok(p.in, p.out)
          : null
    if (!price) {
      notes.push(`STUDIO_PRICES: skipped ${key}`)
      continue
    }
    const ports = price.kind === 'image' ? (['image'] as const) : (['text', 'vision', 'embed'] as const)
    for (const port of ports) {
      const m = a.models.find((x) => x.id === model && x.port === port)
      if (m) {
        m.price = price
        m.priceSource = 'STUDIO_PRICES'
      } else if (a.models.some((x) => x.port === port))
        a.models.unshift({ id: model, port, price, priceSource: 'STUDIO_PRICES' })
    }
  }
  return notes
}
