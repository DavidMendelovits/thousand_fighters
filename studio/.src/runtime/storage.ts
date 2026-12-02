// In-memory storage: used by tests, the in-browser runner and serverless demos. Blobs are content-addressed.
import type { Blob, Clock, StoragePort } from '../core/ports'
import { sha256 } from '../core/util'

export function memoryStorage(): StoragePort & { size(): { blobs: number; docs: number; events: number } } {
  const blobs = new Map<string, Blob>()
  const docs = new Map<string, Map<string, unknown>>()
  const events = new Map<string, { rev: number }[]>()
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
  return {
    blobs: {
      async put(bytes, mime) {
        const hash = sha256(bytes).slice(0, 40)
        if (!blobs.has(hash)) blobs.set(hash, { bytes: bytes.slice(), mime })
        return hash
      },
      async get(hash) {
        return blobs.get(hash) ?? null
      },
    },
    docs: {
      async get<T>(c: string, id: string) {
        const v = docs.get(c)?.get(id)
        return v === undefined ? null : (copy(v) as T)
      },
      async put<T>(c: string, id: string, value: T) {
        if (!docs.has(c)) docs.set(c, new Map())
        docs.get(c)!.set(id, copy(value))
      },
      async list<T>(c: string) {
        return [...(docs.get(c)?.values() ?? [])].map((v) => copy(v) as T)
      },
    },
    events: {
      async append(stream, es) {
        const list = events.get(stream) ?? []
        list.push(...es)
        events.set(stream, list)
      },
      async after<E extends { rev: number }>(stream: string, rev: number) {
        return ((events.get(stream) ?? []) as E[]).filter((e) => e.rev > rev)
      },
    },
    size: () => ({
      blobs: blobs.size,
      docs: [...docs.values()].reduce((t, m) => t + m.size, 0),
      events: [...events.values()].reduce((t, l) => t + l.length, 0),
    }),
  }
}

export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }
