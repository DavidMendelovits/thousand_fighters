// The fake provider: deterministic, seeded, no network. It makes the whole studio demonstrable: it streams concept
// text token by token, returns a moveset as JSON, draws real PNG frames, and answers judge questions.
// Its prices are made up so the cost meters move; every row it writes is marked fake.
import {
  CancelledError,
  type AbortSignalLike,
  type Clock,
  type ProviderAdapter,
  type RequestMeta,
} from '../../core/ports'
import { BodyPlanId, CANVAS } from '../../core/schema'
import type { ArtHints, RunConfig } from '../../core/types'
import { rng, seedOf } from '../../core/util'
import { encodePng } from '../../image/png'
import { drawFake, hasDefect } from './image'
import { conceptText, fakeBodyPlan, fakeConcept, fakeMoveset, fakeReview } from './text'

type FakeParams = NonNullable<RunConfig['params']['fake']>

const MODELS: ProviderAdapter['models'] = [
  {
    id: 'fake-text-a',
    port: 'text',
    label: 'Fake text A',
    price: { kind: 'tokens', inPerMTok: 0.5, outPerMTok: 1.5 },
    priceSource: 'made up (fake provider)',
  },
  {
    id: 'fake-text-b',
    port: 'text',
    label: 'Fake text B (lopsided movesets)',
    price: { kind: 'tokens', inPerMTok: 0.1, outPerMTok: 0.3 },
    priceSource: 'made up (fake provider)',
  },
  {
    id: 'fake-image-fast',
    port: 'image',
    label: 'Fake image, fast',
    price: { kind: 'image', perImage: 0.004 },
    priceSource: 'made up (fake provider)',
    maxRefs: 4,
    transparent: true,
  },
  {
    id: 'fake-image-slow',
    port: 'image',
    label: 'Fake image, slow',
    price: { kind: 'image', perImage: 0.04 },
    priceSource: 'made up (fake provider)',
    maxRefs: 8,
    transparent: true,
  },
  {
    id: 'fake-image-unpriced',
    port: 'image',
    label: 'Fake image, no price listed',
    price: null,
    priceSource: 'left unknown on purpose, to show how unknown prices are handled',
    maxRefs: 4,
    transparent: true,
  },
  {
    id: 'fake-vision',
    port: 'vision',
    label: 'Fake judge',
    price: { kind: 'tokens', inPerMTok: 0.1, outPerMTok: 0.5 },
    priceSource: 'made up (fake provider)',
  },
]

const SPEED: Record<string, number> = {
  'fake-image-fast': 1,
  'fake-image-slow': 4,
  'fake-image-unpriced': 1.5,
  'fake-text-a': 1,
  'fake-text-b': 0.6,
}

export type FakeOptions = {
  clock: Clock
  /** latency used when the config does not set one */ defaultLatencyMs?: number
}

export function createFakeProvider(o: FakeOptions): ProviderAdapter {
  const failed = new Set<string>()
  const wait = async (ms: number, signal?: AbortSignalLike) => {
    if (signal?.aborted) throw new CancelledError()
    if (ms > 0) await o.clock.sleep(ms)
    if (signal?.aborted) throw new CancelledError()
  }
  const params = (meta?: RequestMeta): FakeParams => (meta?.hints?.fake as FakeParams | undefined) ?? {}
  const latency = (meta: RequestMeta | undefined, model: string, key: string): number => {
    const p = params(meta)
    const base = p.latencyMs ?? o.defaultLatencyMs ?? 120
    const jitter = p.jitter ?? 0.4
    return base * (SPEED[model] ?? 1) * (1 + (rng(seedOf(key))() - 0.5) * 2 * jitter)
  }
  const failOnce = (meta: RequestMeta | undefined, key: string) => {
    const list = params(meta).defects?.failOnce
    const id = `${meta?.buildId}:${key}`
    if (list?.includes(key) && !failed.has(id)) {
      failed.add(id)
      throw new Error(`fake provider: injected failure for ${key}`)
    }
  }

  return {
    id: 'fake',
    label: 'Fake (offline)',
    kind: 'fake',
    env: [],
    capabilities: {
      text: { streaming: true, json: true },
      image: { edit: true, referenceImages: 8, transparentBackground: true, streaming: false },
      vision: { multiQuestion: true },
    },
    models: MODELS,
    rateLimit: { concurrency: 4 },
    availability: () => ({ available: true }),
    text: {
      async generate(req, onDelta) {
        const h = req.meta?.hints ?? {},
          seed = req.meta?.seed ?? 1,
          task = req.meta?.task ?? 'concept'
        failOnce(req.meta, `text:${task}`)
        let text: string
        if (task === 'concept') text = conceptText(fakeConcept(String(h.brief ?? req.prompt), seed))
        else if (task === 'bodyPlan')
          text = JSON.stringify(fakeBodyPlan(BodyPlanId.parse(h.plan ?? 'biped'), seed), null, 1)
        else if (task === 'moveset')
          text = JSON.stringify(
            fakeMoveset({
              plan: BodyPlanId.parse(h.plan ?? 'biped'),
              moves: Number(h.moves ?? 8),
              seed,
              referenceHeight: Number(h.referenceHeight ?? CANVAS.referenceHeight),
              flavor: req.model === 'fake-text-b' ? 'b' : 'a',
            }),
            null,
            1,
          )
        else if (task === 'review') text = JSON.stringify(fakeReview(h.moveset as never, seed))
        else text = `fake answer for ${task}`
        // stream it: words for prose, bigger pieces for JSON
        const pieces = task === 'concept' ? (text.match(/\S+\s*/g) ?? [text]) : (text.match(/[\s\S]{1,160}/g) ?? [text])
        const per = latency(req.meta, req.model, `t:${task}`) / (task === 'concept' ? 8 : 3)
        for (const piece of pieces) {
          await wait(per, req.signal)
          onDelta?.(piece)
        }
        return {
          text,
          usage: { inputTokens: Math.ceil(req.prompt.length / 4), outputTokens: Math.ceil(text.length / 4) },
          model: req.model,
        }
      },
    },
    image: {
      async generate(req) {
        const h = req.meta?.hints as ArtHints | undefined
        if (!h) throw new Error('fake image provider needs art hints')
        const key = `${h.kind}:${h.moveId ?? 'ref'}:${h.frame ?? 0}`
        const slow = hasDefect(h.fake?.defects?.slow, h.moveId, h.frame) ? 6 : 1
        await wait(latency(req.meta, req.model, `i:${key}:${h.feedback ?? ''}`) * slow, req.signal)
        failOnce(req.meta, key)
        const size = Math.min(req.width, 512) // draw small: the normalizer rescales anyway
        const img = drawFake(h, size, Math.round((size * req.height) / req.width), req.meta?.seed ?? 1)
        return { png: encodePng(img), usage: { images: 1 } }
      },
    },
    vision: {
      async ask(req) {
        const h = (req.meta?.hints ?? {}) as { moveId?: string; frame?: number; fake?: FakeParams }
        await wait(latency(req.meta, req.model, `v:${h.moveId}:${h.frame}`) / 3, req.signal)
        const wrong = hasDefect(h.fake?.defects?.judgeNo, h.moveId, h.frame)
        const answers = Object.fromEntries(
          req.questions.map((q) => [q.id, (q.expect ?? true) !== wrong ? 'yes' : 'no'] as const),
        )
        return {
          answers,
          usage: { inputTokens: 700 + 20 * req.questions.length, outputTokens: 12 * req.questions.length },
        }
      },
    },
  }
}
