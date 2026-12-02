// Shared HTTP plumbing for the real adapters: fetch injection (so tests never touch the network), error text,
// base64, server-sent event parsing.
import { CancelledError, type AbortSignalLike } from '../core/ports'

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string | FormData; signal?: AbortSignal },
) => Promise<Response>
export type Env = Record<string, string | undefined>

export type AdapterDeps = { env: Env; fetch?: FetchLike; sleep?: (ms: number) => Promise<void> }

export const defaultFetch: FetchLike = (url, init) => fetch(url, init)

export function toAbortSignal(s?: AbortSignalLike): AbortSignal | undefined {
  if (!s) return undefined
  const c = new AbortController()
  if (s.aborted) c.abort()
  else s.addEventListener('abort', () => c.abort())
  return c.signal
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly provider: string,
    readonly body: string,
  ) {
    super(`${provider} HTTP ${status}: ${body.slice(0, 300)}`)
    this.name = 'HttpError'
  }
}

export async function requestJson<T>(
  f: FetchLike,
  provider: string,
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: unknown; form?: FormData; signal?: AbortSignalLike },
): Promise<T> {
  if (init.signal?.aborted) throw new CancelledError()
  const headers = { ...init.headers }
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  const res = await f(url, {
    method: init.method ?? (init.body !== undefined || init.form ? 'POST' : 'GET'),
    headers,
    body: init.form ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
    signal: toAbortSignal(init.signal),
  })
  const text = await res.text()
  if (!res.ok) throw new HttpError(res.status, provider, text)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`${provider}: response was not JSON: ${text.slice(0, 200)}`)
  }
}

export async function requestBytes(
  f: FetchLike,
  provider: string,
  url: string,
  signal?: AbortSignalLike,
): Promise<Uint8Array> {
  const res = await f(url, { method: 'GET', signal: toAbortSignal(signal) })
  if (!res.ok) throw new HttpError(res.status, provider, await res.text())
  return new Uint8Array(await res.arrayBuffer())
}

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64.replace(/\s+/g, ''))
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}
export const dataUrl = (png: Uint8Array): string => `data:image/png;base64,${toBase64(png)}`

/** Image returned as a URL, a data URL, or { url | b64_json | content | base64 }: get the bytes. */
export async function imageBytes(
  f: FetchLike,
  provider: string,
  img: unknown,
  signal?: AbortSignalLike,
): Promise<Uint8Array> {
  if (img && typeof img === 'object') {
    const o = img as Record<string, unknown>
    const raw = o.b64_json ?? o.content ?? o.base64
    if (typeof raw === 'string' && raw) return fromBase64(raw)
    img = o.url
  }
  if (typeof img !== 'string' || !img) throw new Error(`${provider}: no image in the response`)
  if (img.startsWith('data:')) return fromBase64(img.slice(img.indexOf(',') + 1))
  return requestBytes(f, provider, img, signal)
}

/** Parse a server-sent event stream into { event, data } records. */
export async function* sse(res: Response): AsyncGenerator<{ event: string | null; data: string }> {
  if (!res.body) return
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (value) buf += dec.decode(value, { stream: true })
    let i: number
    while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
      const block = buf.slice(0, i)
      buf = buf.slice(i).replace(/^\r?\n\r?\n/, '')
      let event: string | null = null
      const data: string[] = []
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      }
      if (data.length) yield { event, data: data.join('\n') }
    }
    if (done) break
  }
}

export async function streamPost(
  f: FetchLike,
  provider: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal?: AbortSignalLike,
): Promise<Response> {
  if (signal?.aborted) throw new CancelledError()
  const res = await f(url, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal: toAbortSignal(signal),
  })
  if (!res.ok) throw new HttpError(res.status, provider, await res.text())
  return res
}

// ---- judge questions as text ---------------------------------------------------------------------------------

import type { VisionAnswer, VisionQuestion } from '../core/ports'

export const judgeInstruction = (questions: VisionQuestion[]): string =>
  `Look at the image of one frame of a 2D fighting game character and answer each question with yes, no or unclear.\n${questions.map((q) => `- ${q.id}: ${q.q}`).join('\n')}\nReply with JSON only, in this shape: {"answers":[{"id":"<id>","answer":"yes"}]}`

export const JUDGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'answer'],
        properties: { id: { type: 'string' }, answer: { type: 'string', enum: ['yes', 'no', 'unclear'] } },
      },
    },
  },
} as const

/** Read judge answers out of a model's reply. Anything missing or malformed counts as unclear. */
export function parseJudge(text: string, questions: VisionQuestion[]): Record<string, VisionAnswer> {
  const out: Record<string, VisionAnswer> = Object.fromEntries(questions.map((q) => [q.id, 'unclear' as VisionAnswer]))
  const m = /\{[\s\S]*\}/.exec(text)
  if (!m) return out
  try {
    const j = JSON.parse(m[0]) as { answers?: unknown }
    // accepted shapes: {answers:[{id,answer}]}, {answers:{id:answer}} and, from small models, a flat {id:answer}
    const map = j.answers === undefined ? j : j.answers
    const list = Array.isArray(map)
      ? map
      : map && typeof map === 'object'
        ? Object.entries(map).map(([id, answer]) => ({ id, answer }))
        : []
    for (const a of list as { id?: unknown; answer?: unknown }[]) {
      const ans = String(a.answer).toLowerCase()
      if (typeof a.id === 'string' && a.id in out && (ans === 'yes' || ans === 'no' || ans === 'unclear'))
        out[a.id] = ans
    }
  } catch {
    /* unclear */
  }
  return out
}
