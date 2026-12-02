import { histDistance, histogram, meanColor } from '../normalize'
import { result, type QaCheck } from './types'

export const HIST_MAX = 0.9

/** Palette against the reference sheet: distance between colour histograms, and between mean colours. */
export const consistencyCheck: QaCheck = {
  id: 'consistency',
  label: 'Consistency',
  cost: 'free',
  threshold: 0.5,
  about: 'Palette vs the reference sheet: colour histogram distance (0 to 2) and mean colour distance.',
  run(ctx) {
    const d = histDistance(histogram(ctx.normalized, ctx.body), ctx.reference.hist)
    const mc = meanColor(ctx.normalized, ctx.body)
    const dm =
      Math.hypot(
        mc[0] - ctx.reference.meanColor[0],
        mc[1] - ctx.reference.meanColor[1],
        mc[2] - ctx.reference.meanColor[2],
      ) / 441.7
    const score = 1 - Math.max((0.5 * d) / HIST_MAX, (0.5 * dm) / 0.25)
    return result(this, score, `histogram distance ${d.toFixed(2)}, mean colour off by ${Math.round(dm * 100)}%`)
  },
}
