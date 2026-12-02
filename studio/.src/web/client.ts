// One client interface, two runners behind it: the API server over HTTP, or the same engine in a Web Worker with
// fake providers and memory storage. The page cannot tell them apart.
import { BUILD_EVENT_TYPES, type BuildEvent } from '../core/types'
import type { CommandInput, CommandName, ToolInfo } from '../runtime/commands'
import type { Meta } from '../runtime/studio'

export type Transport = 'sse' | 'polling' | 'worker'
export type Runner = 'server' | 'browser'

export interface StudioClient {
  runner: Runner
  call<T = unknown>(name: CommandName, input: CommandInput<CommandName> | Record<string, unknown>): Promise<T>
  meta(): Promise<Meta>
  tools(): Promise<ToolInfo[]>
  /** Events after `after`, in order, then live. Returns a function that stops it. */
  follow(
    buildId: string,
    after: number,
    onEvents: (events: BuildEvent[]) => void,
    onTransport?: (t: Transport) => void,
  ): () => void
  assetUrl(hash: string): Promise<string>
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

// ---- HTTP -------------------------------------------------------------------------------------------------------

export class HttpClient implements StudioClient {
  runner: Runner = 'server'
  constructor(private base = '') {}

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(this.base + path, init)
    const text = await res.text()
    let data: unknown
    try {
      data = text ? JSON.parse(text) : {}
    } catch {
      throw new ApiError(res.status, `the API did not answer with JSON (${res.status})`)
    }
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `request failed (${res.status})`)
    return data as T
  }
  async call<T>(name: CommandName, input: unknown): Promise<T> {
    return (
      await this.json<{ result: T }>(`/api/tools/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input ?? {}),
      })
    ).result
  }
  meta() {
    return this.json<Meta>('/api/meta')
  }
  async tools() {
    return (await this.json<{ tools: ToolInfo[] }>('/api/tools')).tools
  }
  async assetUrl(hash: string) {
    return `${this.base}/api/assets/${hash}`
  }

  follow(
    buildId: string,
    after: number,
    onEvents: (e: BuildEvent[]) => void,
    onTransport?: (t: Transport) => void,
  ): () => void {
    let rev = after,
      stopped = false,
      es: EventSource | null = null,
      timer: ReturnType<typeof setTimeout> | null = null,
      errors = 0
    const take = (events: BuildEvent[]) => {
      const fresh = events.filter((e) => e.rev > rev)
      if (!fresh.length) return
      rev = fresh[fresh.length - 1].rev
      onEvents(fresh)
    }
    const poll = async () => {
      if (stopped) return
      try {
        take((await this.json<{ events: BuildEvent[] }>(`/api/builds/${buildId}/events?after=${rev}`)).events)
      } catch {
        /* next round */
      }
      if (!stopped) timer = setTimeout(poll, 700)
    }
    const startPolling = () => {
      es?.close()
      es = null
      if (stopped || timer) return
      onTransport?.('polling')
      void poll()
    }
    const forcePoll = typeof localStorage !== 'undefined' && localStorage.getItem('studio.transport') === 'polling'
    if (forcePoll || typeof EventSource === 'undefined') startPolling()
    else {
      es = new EventSource(`${this.base}/api/builds/${buildId}/events?lastEventId=${rev}`)
      es.onopen = () => {
        errors = 0
        onTransport?.('sse')
      }
      // a stream that keeps failing (a proxy that buffers, a serverless timeout) falls back to polling
      es.onerror = () => {
        if (++errors >= 3 || es?.readyState === 2) startPolling()
      }
      const on = (m: MessageEvent<string>) => {
        try {
          take([JSON.parse(m.data) as BuildEvent])
        } catch {
          /* ignore a bad frame */
        }
      }
      for (const t of BUILD_EVENT_TYPES) es.addEventListener(t, on as EventListener)
    }
    return () => {
      stopped = true
      es?.close()
      if (timer) clearTimeout(timer)
    }
  }
}

// ---- Web Worker -------------------------------------------------------------------------------------------------

export type WorkerRequest =
  | { id: number; type: 'call'; name: string; input: unknown }
  | { id: number; type: 'meta' }
  | { id: number; type: 'tools' }
  | { id: number; type: 'asset'; hash: string }
  | { id: number; type: 'follow'; sub: number; buildId: string; after: number }
  | { type: 'unfollow'; sub: number }
export type WorkerReply =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string; status: number }
  | { type: 'events'; sub: number; events: BuildEvent[] }

export class WorkerClient implements StudioClient {
  runner: Runner = 'browser'
  private seq = 1
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private subs = new Map<number, (e: BuildEvent[]) => void>()
  private urls = new Map<string, Promise<string>>()
  constructor(private worker: Worker) {
    worker.onmessage = (m: MessageEvent<WorkerReply>) => {
      const d = m.data
      if ('type' in d) {
        this.subs.get(d.sub)?.(d.events)
        return
      }
      const w = this.waiting.get(d.id)
      if (!w) return
      this.waiting.delete(d.id)
      if (d.ok) w.resolve(d.result)
      else w.reject(new ApiError(d.status, d.error))
    }
  }
  private ask<T>(req: Record<string, unknown>): Promise<T> {
    const id = this.seq++
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.worker.postMessage({ ...req, id })
    })
  }
  call<T>(name: CommandName, input: unknown) {
    return this.ask<T>({ type: 'call', name, input })
  }
  meta() {
    return this.ask<Meta>({ type: 'meta' })
  }
  tools() {
    return this.ask<ToolInfo[]>({ type: 'tools' })
  }
  assetUrl(hash: string) {
    let u = this.urls.get(hash)
    if (!u) {
      u = this.ask<{ bytes: Uint8Array; mime: string }>({ type: 'asset', hash }).then((b) =>
        URL.createObjectURL(new Blob([b.bytes as BlobPart], { type: b.mime })),
      )
      this.urls.set(hash, u)
    }
    return u
  }
  follow(
    buildId: string,
    after: number,
    onEvents: (e: BuildEvent[]) => void,
    onTransport?: (t: Transport) => void,
  ): () => void {
    const sub = this.seq++
    this.subs.set(sub, onEvents)
    onTransport?.('worker')
    void this.ask({ type: 'follow', sub, buildId, after }).catch(() => undefined)
    return () => {
      this.subs.delete(sub)
      this.worker.postMessage({ type: 'unfollow', sub })
    }
  }
}

// ---- choosing --------------------------------------------------------------------------------------------------

export type RunnerChoice = 'auto' | Runner
export const runnerChoice = (): RunnerChoice => {
  const v = typeof localStorage !== 'undefined' ? localStorage.getItem('studio.runner') : null
  return v === 'server' || v === 'browser' ? v : 'auto'
}
export const setRunnerChoice = (c: RunnerChoice) => {
  if (c === 'auto') localStorage.removeItem('studio.runner')
  else localStorage.setItem('studio.runner', c)
}

async function apiHealth(ms = 1500): Promise<{ ok: boolean; durable: boolean }> {
  try {
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), ms)
    const res = await fetch('/api/health', { signal: ctl.signal })
    clearTimeout(t)
    const j = res.ok ? ((await res.json()) as { ok?: boolean; durable?: boolean }) : {}
    return { ok: j.ok === true, durable: j.durable !== false }
  } catch {
    return { ok: false, durable: false }
  }
}

const browserClient = () => new WorkerClient(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }))

/** The API when it answers, else the in-browser runner. The toggle in the header overrides it. */
export async function pickClient(): Promise<{ client: StudioClient; reason: string }> {
  const choice = runnerChoice()
  if (choice === 'browser') return { client: browserClient(), reason: 'in-browser runner chosen' }
  const api = await apiHealth()
  if (api.ok && (api.durable || choice === 'server')) return { client: new HttpClient(), reason: 'API server' }
  if (api.ok)
    return {
      client: browserClient(),
      reason:
        'the API here keeps nothing between requests, so builds run in this tab. Choose "API server" to use it anyway',
    }
  return {
    client: browserClient(),
    reason:
      choice === 'server'
        ? 'the API server did not answer, so this is the in-browser runner'
        : 'no API server found, so this is the in-browser runner',
  }
}
