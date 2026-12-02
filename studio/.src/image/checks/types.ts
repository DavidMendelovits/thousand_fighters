// QA checks are plug-ins (audit 7.4): a score from 0 to 1, a threshold, and overlay data for the page.
import type { ArtFrame, Canvas, Move } from '../../core/schema'
import type { CheckResult, NormCell, Overlay, ReferenceStats, TraceFrame } from '../../core/types'
import { clamp01 } from '../../core/util'
import type { Mask, Raster } from '../raster'

export type CellCtx = {
  move: Move
  index: number
  plan: ArtFrame
  canvas: Canvas
  referenceHeight: number
  /** the frame as the provider returned it, background keyed out */
  raw: Raster
  /** the frame after normalization */
  normalized: Raster
  body: Mask
  norm: NormCell
  /** normalized body masks of every frame of the move, by frame index */
  siblings: Mask[]
  trace: TraceFrame
  reference: ReferenceStats
}

export interface QaCheck {
  id: string
  label: string
  cost: 'free' | 'paid'
  threshold: number
  /** what it measures, shown on the configs page */
  about: string
  run(ctx: CellCtx): CheckResult | Promise<CheckResult>
}

export const result = (
  c: QaCheck,
  score: number,
  detail: string,
  overlay?: Overlay,
  extra?: Partial<CheckResult>,
): CheckResult => {
  const s = clamp01(score)
  return {
    check: c.id,
    score: Math.round(s * 1000) / 1000,
    threshold: c.threshold,
    pass: s >= c.threshold,
    detail,
    cost: c.cost,
    overlay,
    ...extra,
  }
}

export const skipped = (c: QaCheck, detail: string): CheckResult => ({
  check: c.id,
  score: 1,
  threshold: c.threshold,
  pass: true,
  detail,
  cost: c.cost,
  skipped: true,
})

/** Map an error against a tolerance onto a score: 1 at no error, the threshold (0.5) exactly at the tolerance. */
export const errScore = (err: number, tol: number): number => clamp01(1 - (0.5 * err) / tol)
