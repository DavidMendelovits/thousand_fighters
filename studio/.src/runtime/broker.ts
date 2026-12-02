// Client tasks: work the engine hands to a connected page (Chrome built-in AI). The task goes out as an event on
// the build's stream, the page answers with a command. No page, or no answer in time, is "unavailable".
import { ProviderUnavailableError, type Clock } from '../core/ports'
import type { BuildEventBody } from '../core/types'
import type { ClientBroker, ClientTask } from '../providers/chrome'

export type PendingTask = ClientTask & { taskId: string; createdAt: number }

export class Broker implements ClientBroker {
  private pending = new Map<string, { task: PendingTask; resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private lastHello = -Infinity
  private seq = 0
  timeoutMs = 20000

  constructor(
    private clock: Clock,
    private publish: (buildId: string, body: BuildEventBody) => void,
    private timer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
  ) {}

  /** A page says it can run the Prompt API. Good for 45 seconds, pages repeat it. */
  hello(capable: boolean): void {
    this.lastHello = capable ? this.clock.now() : -Infinity
  }
  connected(): boolean {
    return this.clock.now() - this.lastHello < 45000
  }
  list(): PendingTask[] {
    return [...this.pending.values()].map((p) => p.task)
  }

  run(task: ClientTask): Promise<unknown> {
    const taskId = `ct_${this.clock.now().toString(36)}_${this.seq++}`
    const t: PendingTask = { ...task, taskId, createdAt: this.clock.now() }
    return new Promise((resolve, reject) => {
      this.pending.set(taskId, { task: t, resolve, reject })
      if (task.buildId)
        this.publish(task.buildId, {
          type: 'client.task',
          taskId,
          provider: task.provider,
          kind: task.kind,
          nodeId: task.nodeId,
          payload: task.payload,
        })
      this.timer(
        () => this.finish(taskId, false, undefined, `no answer from the page in ${Math.round(this.timeoutMs / 1000)}s`),
        this.timeoutMs,
      )
    })
  }

  /** The page's answer. Returns false when the task is unknown or already settled. */
  finish(taskId: string, ok: boolean, result: unknown, error?: string): boolean {
    const p = this.pending.get(taskId)
    if (!p) return false
    this.pending.delete(taskId)
    if (p.task.buildId) {
      try {
        this.publish(p.task.buildId, { type: 'client.result', taskId, ok, detail: ok ? undefined : error })
      } catch {
        /* build gone */
      }
    }
    if (ok) p.resolve(result)
    else p.reject(new ProviderUnavailableError(error ?? 'the page could not run the task'))
    return true
  }
}
