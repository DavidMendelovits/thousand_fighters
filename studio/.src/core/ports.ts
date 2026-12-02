// Ports: the only way the pipeline touches a model, a clock or storage. Adapters live in providers/ and server/.

export type PortKind = 'text' | 'image' | 'vision' | 'embed'

/** Context every request carries. Real adapters ignore it. The fake and the browser adapter read it. */
export type RequestMeta = {
  buildId?: string
  nodeId?: string
  /** What the call is for: 'concept', 'bodyPlan', 'moveset', 'review', 'frame', 'reference', 'judge'. */
  task?: string
  /** Structured hints the fake provider draws from. */
  hints?: Record<string, unknown>
  seed?: number
}

export type Usage = { inputTokens?: number; outputTokens?: number; images?: number }

export type TextRequest = {
  model: string
  system?: string
  prompt: string
  json?: boolean
  maxTokens?: number
  signal?: AbortSignalLike
  meta?: RequestMeta
}
export type TextResult = { text: string; usage: Usage | null; model?: string }
export interface TextPort {
  generate(req: TextRequest, onDelta?: (delta: string) => void): Promise<TextResult>
}

export type ImageRequest = {
  model: string
  prompt: string
  width: number
  height: number
  /** PNG bytes of reference images (character sheet, previous frame). Dropped to the adapter's limit. */
  refs?: Uint8Array[]
  transparent?: boolean
  params?: Record<string, unknown>
  signal?: AbortSignalLike
  meta?: RequestMeta
}
export type ImageResult = {
  png: Uint8Array
  usage: Usage | null
  notes?: string[]
  /** provider-reported cost when it gives one */ costUsd?: number | null
}
export interface ImagePort {
  generate(req: ImageRequest, onPreview?: (png: Uint8Array) => void): Promise<ImageResult>
}

export type VisionQuestion = {
  id: string
  q: string
  /** the answer the move spec expects; only the fake reads it */ expect?: boolean
}
export type VisionAnswer = 'yes' | 'no' | 'unclear'
export type VisionRequest = {
  model: string
  png: Uint8Array
  questions: VisionQuestion[]
  signal?: AbortSignalLike
  meta?: RequestMeta
}
export type VisionResult = { answers: Record<string, VisionAnswer>; usage: Usage | null }
export interface VisionPort {
  ask(req: VisionRequest): Promise<VisionResult>
}

export type EmbedRequest = { model: string; inputs: string[]; signal?: AbortSignalLike; meta?: RequestMeta }
export type EmbedResult = { vectors: number[][]; usage: Usage | null }
export interface EmbedPort {
  embed(req: EmbedRequest): Promise<EmbedResult>
}

export type AbortSignalLike = { readonly aborted: boolean; addEventListener(type: 'abort', cb: () => void): void }

/** USD. null means unknown, and unknown is never treated as zero. */
export type Price =
  | { kind: 'tokens'; inPerMTok: number; outPerMTok: number }
  | { kind: 'image'; perImage: number }
  | { kind: 'free' }
  | null

export type ModelInfo = {
  id: string
  port: PortKind
  label?: string
  price: Price
  /** Where the price came from, shown in the UI. */
  priceSource?: string
  maxRefs?: number
  /** true: can be asked for a transparent background. false: never ask. null: ask, fall back to keying. */
  transparent?: boolean | null
  sizes?: string[]
  /** fields sent as-is in the request body */
  extra?: Record<string, unknown>
}

export type Capabilities = {
  text?: { streaming: boolean; json: boolean }
  image?: { edit: boolean; referenceImages: number; transparentBackground: boolean | null; streaming: boolean }
  vision?: { multiQuestion: boolean }
  embed?: Record<string, never>
}

export type ProviderKind = 'fake' | 'remote' | 'local' | 'browser'

export interface ProviderAdapter {
  id: string
  label: string
  kind: ProviderKind
  /** Env vars the adapter reads. The first one is the key whose presence makes it available. */
  env: string[]
  capabilities: Capabilities
  models: ModelInfo[]
  rateLimit: { concurrency: number; perMinute?: number }
  /** Whether it can run right now, and why not. Never reveals a key. */
  availability(): { available: boolean; reason?: string }
  text?: TextPort
  image?: ImagePort
  vision?: VisionPort
  embed?: EmbedPort
}

export type ProviderRegistry = { get(id: string): ProviderAdapter | undefined; list(): ProviderAdapter[] }

export function modelInfo(p: ProviderAdapter, model: string, port: PortKind): ModelInfo | undefined {
  return (
    p.models.find((m) => m.id === model && m.port === port) ?? p.models.find((m) => m.id === '*' && m.port === port)
  )
}

/** Cost of one call. null when the price or the units are unknown. */
export function costOf(price: Price | undefined, usage: Usage | null): number | null {
  if (!price) return null
  if (price.kind === 'free') return 0
  if (price.kind === 'image') return price.perImage * (usage?.images ?? 1)
  if (!usage || usage.inputTokens == null || usage.outputTokens == null) return null
  return (usage.inputTokens * price.inPerMTok + usage.outputTokens * price.outPerMTok) / 1e6
}

/** Estimate before the call, from the price table and a guess at the units. null when the price is unknown. */
export function estimateOf(price: Price | undefined, guess: Usage): number | null {
  if (!price) return null
  return costOf(price, {
    inputTokens: guess.inputTokens ?? 0,
    outputTokens: guess.outputTokens ?? 0,
    images: guess.images ?? 1,
  })
}

export interface Clock {
  now(): number
  sleep(ms: number): Promise<void>
}

export type Blob = { bytes: Uint8Array; mime: string }

/** Storage seam. Memory and filesystem implementations exist; R2 for blobs and Postgres for docs and events fit the
 *  same three interfaces. */
export interface StoragePort {
  blobs: { put(bytes: Uint8Array, mime: string): Promise<string>; get(hash: string): Promise<Blob | null> }
  docs: {
    get<T>(collection: string, id: string): Promise<T | null>
    put<T>(collection: string, id: string, value: T): Promise<void>
    list<T>(collection: string): Promise<T[]>
  }
  events: {
    append<E extends { rev: number }>(stream: string, events: E[]): Promise<void>
    after<E extends { rev: number }>(stream: string, rev: number): Promise<E[]>
  }
}

export class BudgetExceededError extends Error {
  readonly code = 'budget'
  constructor(message: string) {
    super(message)
    this.name = 'BudgetExceededError'
  }
}
export class UnknownCostError extends Error {
  readonly code = 'unknown_cost'
  constructor(message: string) {
    super(message)
    this.name = 'UnknownCostError'
  }
}
export class ProviderUnavailableError extends Error {
  readonly code = 'unavailable'
  constructor(message: string) {
    super(message)
    this.name = 'ProviderUnavailableError'
  }
}
export class CancelledError extends Error {
  readonly code = 'cancelled'
  constructor(message = 'cancelled') {
    super(message)
    this.name = 'CancelledError'
  }
}
/** The provider may already have accepted and billed the job: never resend it automatically. */
export class NoRetryError extends Error {
  readonly code = 'no_retry'
  constructor(message: string) {
    super(message)
    this.name = 'NoRetryError'
  }
}
