import { declaredScale } from '../../core/schema'
import { thickness } from '../normalize'
import { errScore, result, type QaCheck } from './types'

export const SCALE_TOLERANCE = 0.05

/** Figure size against the fighter's reference size, within 5% unless the move declares a size change. */
export const scaleCheck: QaCheck = {
  id: 'scale',
  label: 'Scale',
  cost: 'free',
  threshold: 0.5,
  about: 'Figure size vs the reference height, within 5%. A declared size change moves the target.',
  run(ctx) {
    const want = declaredScale(ctx.move, ctx.index)
    const ratio = ctx.norm.scaleRatio
    const err = Math.abs(ratio - 1)
    const h = Math.round(ctx.referenceHeight * want)
    let score = errScore(err, SCALE_TOLERANCE)
    let detail = `${(ratio * 100).toFixed(0)}% of the expected size${want !== 1 ? ` (declared ${want.toFixed(2)}x)` : ''}`
    if (err > SCALE_TOLERANCE && err < 0.2 && ctx.reference.thickness > 0) {
      // silhouette area drops when a limb crosses the body (a high kick), so the torso gets a second opinion.
      // It is measured in whole pixels, so its tolerance cannot be tighter than one pixel.
      const expected = ctx.reference.thickness * (ctx.referenceHeight / Math.max(1, ctx.reference.height)) * want
      const tErr = Math.abs(thickness(ctx.body) / expected - 1)
      if (tErr <= Math.max(SCALE_TOLERANCE, 1 / expected)) {
        score = 0.6
        detail += `, but the torso is the right size (${Math.round((1 - tErr) * 100)}% match): limbs overlap the body`
      }
    }
    return result(this, score, detail, {
      lines: [{ kind: 'height', x0: -60, y0: h, x1: 120, y1: h, label: `reference ${h}px` }],
      boxes: [{ kind: 'bbox', rect: ctx.norm.bbox }],
    })
  },
}
