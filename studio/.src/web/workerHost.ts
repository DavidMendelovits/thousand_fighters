// The message handler of the in-browser runner, apart from the Worker glue so it can be tested in Node.
import type { BuildEvent } from '../core/types'
import { CommandError } from '../runtime/commands'
import type { Studio } from '../runtime/studio'
import type { WorkerReply, WorkerRequest } from './client'

/** how long events are collected before one message is posted, so a busy build does not flood the page */
const BATCH_MS = 30

export function createWorkerHost(studio: Studio, post: (m: WorkerReply) => void): (d: WorkerRequest) => Promise<void> {
  const subs = new Map<number, () => void>()
  return async (d) => {
    if (d.type === 'unfollow') {
      subs.get(d.sub)?.()
      subs.delete(d.sub)
      return
    }
    try {
      let result: unknown
      if (d.type === 'call') result = await studio.call(d.name, d.input)
      else if (d.type === 'meta') result = await studio.meta()
      else if (d.type === 'tools') result = studio.tools()
      else if (d.type === 'asset') {
        const b = await studio.asset(d.hash)
        if (!b) throw new CommandError(404, 'no such asset')
        result = b
      } else if (d.type === 'follow') {
        let batch: BuildEvent[] = []
        let timer: ReturnType<typeof setTimeout> | null = null
        const flush = () => {
          timer = null
          if (batch.length) {
            post({ type: 'events', sub: d.sub, events: batch })
            batch = []
          }
        }
        const off = await studio.follow(d.buildId, d.after, (e) => {
          batch.push(e)
          timer ??= setTimeout(flush, BATCH_MS)
        })
        subs.set(d.sub, off)
        result = { ok: true }
      }
      post({ id: d.id, ok: true, result })
    } catch (e) {
      post({
        id: d.id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
        status: e instanceof CommandError ? e.status : 500,
      })
    }
  }
}
