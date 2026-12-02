// Anthropic Messages API over fetch: streamed text and vision. Model ids and prices are the current table from
// Anthropic's docs (per million tokens). No sampling parameters are sent: current models reject them.
import { ProviderUnavailableError, type ModelInfo, type ProviderAdapter, type Usage } from '../core/ports'
import {
  defaultFetch,
  JUDGE_SCHEMA,
  judgeInstruction,
  parseJudge,
  requestJson,
  sse,
  streamPost,
  toBase64,
  type AdapterDeps,
} from './http'

const API_VERSION = '2026-10-21'
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'
/** models that can decline a request and support the server-side fallback */
const WITH_FALLBACK = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2'])

const price = (i: number, o: number) => ({ kind: 'tokens' as const, inPerMTok: i, outPerMTok: o })
const SRC = 'Anthropic model table, cached 2026-11-03'
export const ANTHROPIC_MODELS: ModelInfo[] = [
  ...(['text', 'vision'] as const).flatMap((port) => [
    { id: 'claude-opus-5-5', port, label: 'Claude Opus 5.5', price: price(4, 20), priceSource: SRC },
    { id: 'claude-sonnet-5-5', port, label: 'Claude Sonnet 5.5', price: price(2, 10), priceSource: SRC },
    {
      id: 'claude-haiku-5-5',
      port,
      label: 'Claude Haiku 5.5',
      price: price(0.1, 0.5),
      priceSource: SRC + ' (prompts up to 100K tokens)',
    },
    { id: 'claude-fable-5-2', port, label: 'Claude Fable 5.2', price: price(8, 40), priceSource: SRC },
  ]),
]

type Msg = {
  content?: { type: string; text?: string }[]
  stop_reason?: string | null
  usage?: { input_tokens?: number; output_tokens?: number }
  model?: string
}

export function createAnthropic(d: AdapterDeps): ProviderAdapter {
  const f = d.fetch ?? defaultFetch
  const base = (d.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com').replace(/\/+$/, '')
  const headers = (model: string): Record<string, string> => {
    const key = d.env.ANTHROPIC_API_KEY
    if (!key) throw new ProviderUnavailableError('Anthropic needs ANTHROPIC_API_KEY')
    return {
      'x-api-key': key,
      'anthropic-version': API_VERSION,
      ...(WITH_FALLBACK.has(model) ? { 'anthropic-beta': FALLBACK_BETA } : {}),
    }
  }
  const common = (model: string): Record<string, unknown> => ({
    model,
    // effort is set explicitly: its default differs by model
    output_config: { effort: d.env.ANTHROPIC_EFFORT ?? 'medium' },
    ...(WITH_FALLBACK.has(model) ? { fallbacks: 'default' } : {}),
  })
  const refused = (stop: string | null | undefined) => {
    if (stop === 'refusal') throw new Error('anthropic: the model declined this request (stop_reason: refusal)')
  }

  return {
    id: 'anthropic',
    label: 'Anthropic',
    kind: 'remote',
    env: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_EFFORT'],
    capabilities: { text: { streaming: true, json: true }, vision: { multiQuestion: true } },
    models: ANTHROPIC_MODELS,
    rateLimit: { concurrency: 4 },
    availability: () =>
      d.env.ANTHROPIC_API_KEY ? { available: true } : { available: false, reason: 'ANTHROPIC_API_KEY is not set' },
    text: {
      async generate(req, onDelta) {
        const body = {
          ...common(req.model),
          max_tokens: req.maxTokens ?? 64000,
          stream: true,
          ...(req.system ? { system: req.system } : {}),
          messages: [{ role: 'user', content: req.prompt }],
        }
        const res = await streamPost(f, 'anthropic', `${base}/v1/messages`, headers(req.model), body, req.signal)
        let text = '',
          inTok: number | undefined,
          outTok: number | undefined,
          model: string | undefined,
          stop: string | null | undefined
        for await (const ev of sse(res)) {
          let j: {
            type?: string
            message?: Msg
            delta?: { type?: string; text?: string; stop_reason?: string | null }
            usage?: { input_tokens?: number; output_tokens?: number }
            error?: { message?: string }
          }
          try {
            j = JSON.parse(ev.data) as typeof j
          } catch {
            continue
          }
          if (j.type === 'message_start') {
            inTok = j.message?.usage?.input_tokens
            model = j.message?.model
          } else if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta' && j.delta.text) {
            text += j.delta.text
            onDelta?.(j.delta.text)
          } else if (j.type === 'message_delta') {
            outTok = j.usage?.output_tokens ?? outTok
            inTok = j.usage?.input_tokens ?? inTok
            stop = j.delta?.stop_reason ?? stop
          } else if (j.type === 'error') throw new Error(`anthropic: ${j.error?.message ?? 'stream error'}`)
        }
        refused(stop)
        const usage: Usage | null =
          inTok != null && outTok != null ? { inputTokens: inTok, outputTokens: outTok } : null
        return { text, usage, model }
      },
    },
    vision: {
      async ask(req) {
        const body = {
          ...common(req.model),
          max_tokens: 4000,
          output_config: { effort: 'low', format: { type: 'json_schema', schema: JUDGE_SCHEMA } },
          messages: [
            {
              role: 'user',
              content: [
                { type: 'image', source: { type: 'base64', media_type: 'image/png', data: toBase64(req.png) } },
                { type: 'text', text: judgeInstruction(req.questions) },
              ],
            },
          ],
        }
        const res = await requestJson<Msg>(f, 'anthropic', `${base}/v1/messages`, {
          headers: headers(req.model),
          body,
          signal: req.signal,
        })
        refused(res.stop_reason)
        const text = (res.content ?? [])
          .filter((b) => b.type === 'text')
          .map((b) => b.text ?? '')
          .join('')
        const u = res.usage
        return {
          answers: parseJudge(text, req.questions),
          usage:
            u?.input_tokens != null && u.output_tokens != null
              ? { inputTokens: u.input_tokens, outputTokens: u.output_tokens }
              : null,
        }
      },
    },
  }
}
