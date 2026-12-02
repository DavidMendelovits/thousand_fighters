// Budget reservation, after v1's per-slot reservation: reserve the estimate before a paid call, settle with the
// real cost after. A call that would cross the cap is refused before it is sent.
import { BudgetExceededError, UnknownCostError } from './ports'
import type { CostState } from './types'

export type Reservation = { id: number; provider: string; estUsd: number | null }

export class Budget {
  private next = 1
  private held = new Map<number, Reservation>()
  readonly state: CostState

  constructor(
    capUsd: number | null,
    private acceptUnknown: boolean,
    state?: CostState,
  ) {
    this.state = state ?? { spentUsd: 0, reservedUsd: 0, unknownCalls: 0, capUsd, calls: 0, byProvider: {} }
    this.state.capUsd = capUsd
    this.state.reservedUsd = 0
  }

  get remainingUsd(): number | null {
    return this.state.capUsd == null ? null : this.state.capUsd - this.state.spentUsd - this.state.reservedUsd
  }

  /** Throws BudgetExceededError when the estimate does not fit under the cap, and UnknownCostError when the price is
   *  unknown, a cap is set and unknown prices were not accepted for this build. */
  reserve(provider: string, estUsd: number | null): Reservation {
    const cap = this.state.capUsd
    if (estUsd == null) {
      if (cap != null && !this.acceptUnknown)
        throw new UnknownCostError(
          `${provider}: price unknown, and this build has a cap of $${cap.toFixed(2)}. Set acceptUnknownCost to run it anyway.`,
        )
    } else if (cap != null && this.state.spentUsd + this.state.reservedUsd + estUsd > cap + 1e-9) {
      throw new BudgetExceededError(
        `cap $${cap.toFixed(2)} reached: $${this.state.spentUsd.toFixed(4)} spent, $${this.state.reservedUsd.toFixed(4)} reserved, next call estimated at $${estUsd.toFixed(4)}`,
      )
    }
    const r: Reservation = { id: this.next++, provider, estUsd }
    this.held.set(r.id, r)
    this.state.reservedUsd += estUsd ?? 0
    return r
  }

  /** The call finished. costUsd null = it ran but what it cost is unknown. */
  settle(r: Reservation, costUsd: number | null): void {
    if (!this.release(r)) return
    const p = (this.state.byProvider[r.provider] ??= { spentUsd: 0, unknownCalls: 0, calls: 0 })
    this.state.calls++
    p.calls++
    if (costUsd == null) {
      this.state.unknownCalls++
      p.unknownCalls++
    } else {
      this.state.spentUsd += costUsd
      p.spentUsd += costUsd
    }
  }

  /** The call did not run (or failed before it could be billed). */
  release(r: Reservation): boolean {
    if (!this.held.delete(r.id)) return false
    this.state.reservedUsd = Math.max(0, this.state.reservedUsd - (r.estUsd ?? 0))
    return true
  }
}
