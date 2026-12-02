// Page state: one BuildView per build, folded from events with the same reducer the server uses.
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import type { BuildEvent } from '../core/types'
import { emptyView, reduce, type BuildView } from '../core/view'
import type { Meta } from '../runtime/studio'
import type { StudioClient, Transport } from './client'

export type Ctx = {
  client: StudioClient
  meta: Meta
  reason: string
  go: (hash: string) => void
  reloadMeta: () => Promise<void>
}
export const StudioContext = createContext<Ctx | null>(null)
export const useStudio = (): Ctx => {
  const c = useContext(StudioContext)
  if (!c) throw new Error('no studio context')
  return c
}

class BuildStore {
  view: BuildView
  version = 0
  transport: Transport | 'connecting' = 'connecting'
  private listeners = new Set<() => void>()
  private stop: (() => void) | null = null
  private snap = {
    view: null as unknown as BuildView,
    version: -1,
    transport: 'connecting' as Transport | 'connecting',
  }
  constructor(
    private client: StudioClient,
    readonly id: string,
  ) {
    this.view = emptyView(id)
    this.snap.view = this.view
  }
  subscribe = (cb: () => void) => {
    this.listeners.add(cb)
    if (!this.stop)
      this.stop = this.client.follow(this.id, this.view.rev, this.onEvents, (t) => {
        this.transport = t
        this.bump()
      })
    return () => {
      this.listeners.delete(cb)
      if (!this.listeners.size) {
        this.stop?.()
        this.stop = null
      }
    }
  }
  private onEvents = (events: BuildEvent[]) => {
    for (const e of events) reduce(this.view, e)
    this.bump()
  }
  private bump() {
    this.version++
    for (const l of this.listeners) l()
  }
  // a fresh object only when something changed, as useSyncExternalStore requires
  getSnapshot = () => {
    if (this.snap.version !== this.version)
      this.snap = { view: this.view, version: this.version, transport: this.transport }
    return this.snap
  }
}

const stores = new Map<string, BuildStore>()
export function useBuild(id: string): { view: BuildView; version: number; transport: Transport | 'connecting' } {
  const { client } = useStudio()
  const key = `${client.runner}:${id}`
  let s = stores.get(key)
  if (!s) {
    s = new BuildStore(client, id)
    stores.set(key, s)
  }
  return useSyncExternalStore(s.subscribe, s.getSnapshot)
}

const urlCache = new Map<string, string>()
/** URL for a content-addressed asset. Undefined until it is ready. */
export function useAsset(hash: string | null | undefined): string | undefined {
  const { client } = useStudio()
  const key = hash ? `${client.runner}:${hash}` : ''
  const [, tick] = useState(0)
  useEffect(() => {
    if (!hash || urlCache.has(key)) return
    let live = true
    void client
      .assetUrl(hash)
      .then((u) => {
        urlCache.set(key, u)
        if (live) tick((n) => n + 1)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [client, hash, key])
  return hash ? urlCache.get(key) : undefined
}

/** Poll something on an interval while `active`. */
export function usePolled<T>(
  load: () => Promise<T>,
  deps: unknown[],
  everyMs: number | null,
): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [n, setN] = useState(0)
  useEffect(() => {
    let live = true
    const run = () =>
      load().then(
        (d) => {
          if (live) {
            setData(d)
            setError(null)
          }
        },
        (e: unknown) => {
          if (live) setError(e instanceof Error ? e.message : String(e))
        },
      )
    void run()
    const t = everyMs ? setInterval(run, everyMs) : null
    return () => {
      live = false
      if (t) clearInterval(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller lists what the loader depends on
  }, [...deps, n, everyMs])
  return { data, error, reload: () => setN((x) => x + 1) }
}
