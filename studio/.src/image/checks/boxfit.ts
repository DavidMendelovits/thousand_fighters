import { rectArea, rectIntersect, rectUnion } from '../raster'
import { result, skipped, type QaCheck } from './types'

/** Traced striking region against the move's intent: is the limb that hits inside the box the design asked for? */
export const boxFitCheck: QaCheck = {
  id: 'boxfit',
  label: 'Box fit',
  cost: 'free',
  threshold: 0.5,
  about: 'Traced striking region vs the move intent: share of the traced hit boxes inside the intended box, and reach.',
  run(ctx) {
    const hb = ctx.move.hitboxes[0]
    if (ctx.plan.phase !== 'active' || !hb) return skipped(this, 'no active hitbox on this frame')
    const hit = ctx.trace.hit
    const overlay = {
      boxes: [
        { kind: 'intent' as const, rect: hb.rect, label: 'intent' },
        ...hit.map((rect) => ({ kind: 'hit' as const, rect })),
      ],
    }
    const total = hit.reduce((t, r) => t + rectArea(r), 0)
    if (!total) return result(this, 0, 'nothing traced to strike with', overlay)
    const inside = hit.reduce((t, r) => t + rectArea(rectIntersect(r, hb.rect)), 0) / total
    const u = rectUnion(hit)!
    const reachErr = Math.abs(u.x1 - hb.rect.x1) / ctx.referenceHeight
    const score = inside * (1 - Math.min(1, reachErr))
    return result(
      this,
      score,
      `${Math.round(inside * 100)}% of the traced hit inside the intent, reach off by ${Math.round(reachErr * ctx.referenceHeight)}px`,
      overlay,
    )
  },
}
