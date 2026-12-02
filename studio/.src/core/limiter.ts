// Concurrency limit per key (a provider id). Shared by every build in the process, so two builds on one provider
// still respect that provider's limit.
export class Limiter {
  private active = new Map<string, number>()
  private waiting = new Map<string, (() => void)[]>()
  /** highest concurrency seen per key, for tests and the configs page */
  readonly peak = new Map<string, number>()

  async acquire(key: string, limit: number): Promise<() => void> {
    const n = Math.max(1, limit)
    while ((this.active.get(key) ?? 0) >= n) {
      await new Promise<void>((res) => {
        const q = this.waiting.get(key) ?? []
        q.push(res)
        this.waiting.set(key, q)
      })
    }
    const now = (this.active.get(key) ?? 0) + 1
    this.active.set(key, now)
    this.peak.set(key, Math.max(this.peak.get(key) ?? 0, now))
    let released = false
    return () => {
      if (released) return
      released = true
      this.active.set(key, (this.active.get(key) ?? 1) - 1)
      this.waiting.get(key)?.shift()?.()
    }
  }

  inFlight(key: string): number {
    return this.active.get(key) ?? 0
  }
}
