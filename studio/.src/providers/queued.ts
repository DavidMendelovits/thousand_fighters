// fal.ai and Black Forest Labs: submit a job, poll, download. Request shapes follow PR 22's providers.py, which
// ported them from v1's adapters. Once a job is accepted it is never resent automatically: it may already be billed.
import {
  CancelledError,
  NoRetryError,
  ProviderUnavailableError,
  type ModelInfo,
  type ProviderAdapter,
} from '../core/ports'
import { dataUrl, defaultFetch, imageBytes, requestJson, type AdapterDeps } from './http'

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
export const aspect = (w: number, h: number): string => `${w / gcd(w, h)}:${h / gcd(w, h)}`

export const FAL_MODELS: ModelInfo[] = [
  {
    id: 'fal-ai/nano-banana-2/edit',
    port: 'image',
    label: 'Nano Banana 2 (fal)',
    price: { kind: 'image', perImage: 0.08 },
    priceSource: 'fal.ai model page at 1K, read Nov 28 2026 (PR 22)',
    maxRefs: 14,
    transparent: false,
    extra: { resolution: '1K' },
  },
  {
    id: 'fal-ai/nano-banana-pro/edit',
    port: 'image',
    label: 'Nano Banana Pro (fal)',
    price: { kind: 'image', perImage: 0.15 },
    priceSource: 'fal.ai model page at 1K, read Nov 28 2026 (PR 22)',
    maxRefs: 14,
    transparent: false,
    extra: { resolution: '1K' },
  },
  {
    id: '*',
    port: 'image',
    label: 'any fal model id',
    price: null,
    priceSource: 'not in the table',
    maxRefs: 4,
    transparent: false,
  },
]

export function createFal(d: AdapterDeps): ProviderAdapter {
  const f = d.fetch ?? defaultFetch
  const sleep = d.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)))
  const base = (d.env.FAL_QUEUE_BASE_URL ?? 'https://queue.fal.run').replace(/\/+$/, '')
  return {
    id: 'fal',
    label: 'fal.ai',
    kind: 'remote',
    env: ['FAL_KEY', 'FAL_QUEUE_BASE_URL'],
    capabilities: { image: { edit: true, referenceImages: 14, transparentBackground: false, streaming: false } },
    models: FAL_MODELS,
    rateLimit: { concurrency: 3 },
    availability: () => (d.env.FAL_KEY ? { available: true } : { available: false, reason: 'FAL_KEY is not set' }),
    image: {
      async generate(req) {
        if (!d.env.FAL_KEY) throw new ProviderUnavailableError('fal.ai needs FAL_KEY')
        const headers = { authorization: `Key ${d.env.FAL_KEY}` }
        const m = FAL_MODELS.find((x) => x.id === req.model)
        const body: Record<string, unknown> = {
          prompt: req.prompt,
          num_images: 1,
          output_format: 'png',
          aspect_ratio: aspect(req.width, req.height),
          ...(m?.extra ?? {}),
          ...(req.params ?? {}),
        }
        const refs = (req.refs ?? []).slice(0, m?.maxRefs ?? 4)
        const field = req.model.includes('/edit')
          ? 'image_urls'
          : /instant-character|subject-reference/.test(req.model)
            ? 'image_url'
            : null
        if (refs.length) {
          if (!field) throw new Error(`fal: no reference field known for ${req.model}`)
          body[field] = field.endsWith('_urls') ? refs.map(dataUrl) : dataUrl(refs[0])
        }
        const job = await requestJson<{
          request_id?: string
          status_url?: string
          response_url?: string
          detail?: unknown
        }>(f, 'fal', `${base}/${req.model}`, { headers, body, signal: req.signal })
        if (!job.request_id && !job.response_url)
          throw new Error(`fal: ${JSON.stringify(job.detail ?? job).slice(0, 300)}`)
        const statusUrl = job.status_url ?? `${base}/${req.model}/requests/${job.request_id}/status`
        const resultUrl = job.response_url ?? `${base}/${req.model}/requests/${job.request_id}`
        try {
          for (let i = 0; ; i++) {
            if (req.signal?.aborted) throw new CancelledError()
            const st = await requestJson<{ status?: string; error?: string }>(f, 'fal', statusUrl, {
              headers,
              signal: req.signal,
            })
            if (st.status === 'COMPLETED') break
            if (st.status === 'FAILED' || st.status === 'CANCELLED')
              throw new Error(`fal ${st.status}: ${st.error ?? 'no reason given'}`)
            if (i >= 300) throw new Error('fal job timed out')
            await sleep(1000)
          }
          const res = await requestJson<{ images?: unknown[]; image?: unknown; output?: { images?: unknown[] } }>(
            f,
            'fal',
            resultUrl,
            { headers, signal: req.signal },
          )
          const img = res.images?.[0] ?? res.image ?? res.output?.images?.[0]
          return { png: await imageBytes(f, 'fal', img, req.signal), usage: { images: 1 } }
        } catch (err) {
          if (err instanceof CancelledError) throw err
          throw new NoRetryError(
            `${err instanceof Error ? err.message : String(err)} (fal request ${job.request_id} may already be billed)`,
          )
        }
      },
    },
  }
}

export const BFL_MODELS: ModelInfo[] = [
  {
    id: 'flux-2-klein-4b',
    port: 'image',
    label: 'FLUX.2 klein 4B (BFL)',
    price: { kind: 'image', perImage: 0.014 },
    priceSource: "v1's BFL adapter default (PR 22)",
    maxRefs: 4,
    transparent: false,
  },
  {
    id: 'flux-2-pro',
    port: 'image',
    label: 'FLUX.2 pro (BFL)',
    price: null,
    priceSource: "BFL's docs give credits, not dollars (PR 22)",
    maxRefs: 8,
    transparent: false,
  },
  {
    id: '*',
    port: 'image',
    label: 'any BFL model id',
    price: null,
    priceSource: 'not in the table',
    maxRefs: 4,
    transparent: false,
  },
]

export function createBfl(d: AdapterDeps): ProviderAdapter {
  const f = d.fetch ?? defaultFetch
  const sleep = d.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)))
  const base = (d.env.BFL_API_BASE_URL ?? 'https://api.bfl.ai').replace(/\/+$/, '')
  return {
    id: 'bfl',
    label: 'Black Forest Labs',
    kind: 'remote',
    env: ['BFL_API_KEY', 'BFL_API_BASE_URL'],
    capabilities: { image: { edit: true, referenceImages: 8, transparentBackground: false, streaming: false } },
    models: BFL_MODELS,
    rateLimit: { concurrency: 3 },
    availability: () =>
      d.env.BFL_API_KEY ? { available: true } : { available: false, reason: 'BFL_API_KEY is not set' },
    image: {
      async generate(req) {
        if (!d.env.BFL_API_KEY) throw new ProviderUnavailableError('BFL needs BFL_API_KEY')
        const headers = { 'x-key': d.env.BFL_API_KEY, accept: 'application/json' }
        const m = BFL_MODELS.find((x) => x.id === req.model)
        const body: Record<string, unknown> = {
          prompt: req.prompt,
          output_format: 'png',
          width: req.width,
          height: req.height,
          ...(m?.extra ?? {}),
          ...(req.params ?? {}),
        }
        ;(req.refs ?? []).slice(0, m?.maxRefs ?? 4).forEach((r, i) => {
          body[i === 0 ? 'input_image' : `input_image_${i + 1}`] = dataUrl(r)
        })
        let job: { id?: string; polling_url?: string; cost?: number }
        try {
          job = await requestJson(f, 'bfl', `${base}/v1/${req.model}`, { headers, body, signal: req.signal })
        } catch (err) {
          if (err instanceof CancelledError) throw err
          throw new NoRetryError(
            `${err instanceof Error ? err.message : String(err)} (a dropped submit may already be billed)`,
          )
        }
        if (!job.polling_url && !job.id) throw new Error(`bfl: ${JSON.stringify(job).slice(0, 300)}`)
        const poll = job.polling_url ?? `${base}/v1/get_result?id=${job.id}`
        try {
          for (let i = 0; i < 600; i++) {
            if (req.signal?.aborted) throw new CancelledError()
            await sleep(1000)
            const r = await requestJson<{
              status?: string
              result?: { sample?: string }
              sample?: string
              error?: string
              failure_reason?: string
            }>(f, 'bfl', poll, { headers, signal: req.signal })
            if (r.status === 'Ready')
              return {
                png: await imageBytes(f, 'bfl', r.result?.sample ?? r.sample, req.signal),
                usage: { images: 1 },
                notes: job.cost != null ? [`BFL reported ${job.cost} credits`] : [],
              }
            if (r.status && ['Error', 'Failed', 'Request Moderated', 'Content Moderated'].includes(r.status))
              throw new Error(`BFL ${r.status}: ${r.error ?? r.failure_reason ?? 'no reason given'}`)
          }
          throw new Error('BFL job timed out')
        } catch (err) {
          if (err instanceof CancelledError) throw err
          throw new NoRetryError(
            `${err instanceof Error ? err.message : String(err)} (BFL job ${job.id} may already be billed)`,
          )
        }
      },
    },
  }
}
