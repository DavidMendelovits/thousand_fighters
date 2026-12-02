// One adapter for every OpenAI-compatible server: OpenAI itself, DeepInfra, and the local slot (Ollama, llama.cpp,
// vLLM, or anything else that serves /chat/completions and /images/generations).
import {
  ProviderUnavailableError,
  type Capabilities,
  type ModelInfo,
  type ProviderAdapter,
  type ProviderKind,
  type Usage,
} from '../core/ports'
import {
  dataUrl,
  defaultFetch,
  HttpError,
  imageBytes,
  judgeInstruction,
  parseJudge,
  requestJson,
  sse,
  streamPost,
  type AdapterDeps,
} from './http'

export type OpenAICompatOptions = AdapterDeps & {
  id: string
  label: string
  kind: ProviderKind
  baseUrl: string
  /** env var holding the key; null = no key needed */
  keyEnv: string | null
  /** other env vars it reads, for the docs and the configs page */
  otherEnv?: string[]
  models: ModelInfo[]
  capabilities: Capabilities
  concurrency: number
  /** false when the server is only usable once a base URL is set (the local slot) */
  availableWithoutKey?: boolean
  unavailableReason?: string
  /** images with reference images go to /images/edits as multipart (OpenAI). Otherwise references are dropped. */
  imageEdits?: boolean
  /** extra fields for image bodies, e.g. { response_format: 'b64_json' } */
  imageBody?: Record<string, unknown>
}

type ChatChunk = {
  choices?: { delta?: { content?: string | null }; message?: { content?: string | null } }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null
  model?: string
}
type ImageResponse = { data?: { b64_json?: string; url?: string }[]; error?: { message?: string } }

const usageOf = (u: ChatChunk['usage']): Usage | null =>
  u && u.prompt_tokens != null && u.completion_tokens != null
    ? { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens }
    : null

export function createOpenAICompat(o: OpenAICompatOptions): ProviderAdapter {
  const f = o.fetch ?? defaultFetch
  const base = o.baseUrl.replace(/\/+$/, '')
  const key = () => (o.keyEnv ? o.env[o.keyEnv] : undefined)
  const headers = (): Record<string, string> => {
    const k = key()
    if (o.keyEnv && !k && !o.availableWithoutKey) throw new ProviderUnavailableError(`${o.label} needs ${o.keyEnv}`)
    return k ? { authorization: `Bearer ${k}` } : {}
  }
  const info = (model: string, port: ModelInfo['port']) => o.models.find((m) => m.id === model && m.port === port)

  return {
    id: o.id,
    label: o.label,
    kind: o.kind,
    env: [...(o.keyEnv ? [o.keyEnv] : []), ...(o.otherEnv ?? [])],
    capabilities: o.capabilities,
    models: o.models,
    rateLimit: { concurrency: o.concurrency },
    availability: () => {
      if (o.unavailableReason) return { available: false, reason: o.unavailableReason }
      if (o.keyEnv && !key() && !o.availableWithoutKey) return { available: false, reason: `${o.keyEnv} is not set` }
      return { available: true }
    },
    text: {
      async generate(req, onDelta) {
        const messages = [
          ...(req.system ? [{ role: 'system', content: req.system }] : []),
          { role: 'user', content: req.prompt },
        ]
        const body: Record<string, unknown> = {
          model: req.model,
          messages,
          stream: true,
          stream_options: { include_usage: true },
        }
        if (req.maxTokens) body.max_tokens = req.maxTokens
        if (req.json) body.response_format = { type: 'json_object' }
        const res = await streamPost(f, o.id, `${base}/chat/completions`, headers(), body, req.signal)
        let text = '',
          usage: Usage | null = null,
          model: string | undefined
        for await (const ev of sse(res)) {
          if (ev.data === '[DONE]') break
          let chunk: ChatChunk
          try {
            chunk = JSON.parse(ev.data) as ChatChunk
          } catch {
            continue
          }
          model ??= chunk.model
          const d = chunk.choices?.[0]?.delta?.content
          if (d) {
            text += d
            onDelta?.(d)
          }
          usage = usageOf(chunk.usage) ?? usage
        }
        return { text, usage, model }
      },
    },
    vision: {
      async ask(req) {
        const body = {
          model: req.model,
          max_tokens: 400,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: judgeInstruction(req.questions) },
                { type: 'image_url', image_url: { url: dataUrl(req.png) } },
              ],
            },
          ],
        }
        const res = await requestJson<ChatChunk>(f, o.id, `${base}/chat/completions`, {
          headers: headers(),
          body,
          signal: req.signal,
        })
        return {
          answers: parseJudge(res.choices?.[0]?.message?.content ?? '', req.questions),
          usage: usageOf(res.usage),
        }
      },
    },
    image: {
      async generate(req) {
        const m = info(req.model, 'image')
        const size = `${req.width}x${req.height}`
        const extra = { ...(o.imageBody ?? {}), ...(m?.extra ?? {}), ...(req.params ?? {}) }
        const wantTransparent = req.transparent && m?.transparent !== false
        const notes: string[] = []
        const call = async (transparent: boolean): Promise<ImageResponse> => {
          const refs = (req.refs ?? []).slice(0, m?.maxRefs ?? 0)
          if (refs.length && o.imageEdits) {
            const form = new FormData()
            form.set('model', req.model)
            form.set('prompt', req.prompt)
            form.set('size', size)
            for (const [k, v] of Object.entries(extra)) form.set(k, String(v))
            if (transparent) {
              form.set('background', 'transparent')
              form.set('output_format', 'png')
            }
            refs.forEach((r, i) =>
              form.append('image[]', new Blob([r as BlobPart], { type: 'image/png' }), `ref${i}.png`),
            )
            return requestJson<ImageResponse>(f, o.id, `${base}/images/edits`, {
              headers: headers(),
              form,
              signal: req.signal,
            })
          }
          if ((req.refs?.length ?? 0) > refs.length || (refs.length && !o.imageEdits))
            notes.push('reference images were not sent: this endpoint takes none')
          const body: Record<string, unknown> = { model: req.model, prompt: req.prompt, size, n: 1, ...extra }
          if (transparent) {
            body.background = 'transparent'
            body.output_format = 'png'
          }
          return requestJson<ImageResponse>(f, o.id, `${base}/images/generations`, {
            headers: headers(),
            body,
            signal: req.signal,
          })
        }
        let res: ImageResponse
        try {
          res = await call(!!wantTransparent)
        } catch (err) {
          // some models refuse background=transparent (gpt-image-2 has since Sep 30 2026): ask again without it and key later
          if (
            wantTransparent &&
            m?.transparent == null &&
            err instanceof HttpError &&
            err.status === 400 &&
            /transparent|background/i.test(err.body)
          ) {
            notes.push('transparent background refused; keyed from a flat backdrop instead')
            res = await call(false)
          } else throw err
        }
        if (!res.data?.[0]) throw new Error(`${o.id}: ${res.error?.message ?? 'no image in the response'}`)
        return { png: await imageBytes(f, o.id, res.data[0], req.signal), usage: { images: 1 }, notes }
      },
    },
    embed: {
      async embed(req) {
        const res = await requestJson<{ data: { embedding: number[] }[]; usage?: { prompt_tokens?: number } }>(
          f,
          o.id,
          `${base}/embeddings`,
          { headers: headers(), body: { model: req.model, input: req.inputs }, signal: req.signal },
        )
        return {
          vectors: res.data.map((d) => d.embedding),
          usage: res.usage?.prompt_tokens != null ? { inputTokens: res.usage.prompt_tokens, outputTokens: 0 } : null,
        }
      },
    },
  }
}
