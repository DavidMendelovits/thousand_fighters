import { result, type QaCheck } from './types'

/** One main body contour. Loose pieces are split into effect layers; they fail the cell unless the move declares an effect. */
export const contourCheck: QaCheck = {
  id: 'contour',
  label: 'Contour',
  cost: 'free',
  threshold: 0.5,
  about: 'One main body contour. Loose pieces are split into effects, and flagged when the move declares none.',
  run(ctx) {
    const loose = ctx.norm.effects.length
    const declared = ctx.move.events.some((e) => e.type === 'vfx' || e.type === 'spawn')
    const overlay = {
      contour: ctx.trace.contour,
      boxes: ctx.norm.effects.map((e) => ({ kind: 'effect' as const, rect: e.rect, label: 'loose' })),
    }
    if (!ctx.norm.bodyArea) return result(this, 0, 'empty frame', overlay)
    if (!loose)
      return result(
        this,
        ctx.norm.specks > 6 ? 0.7 : 1,
        ctx.norm.specks ? `one contour, ${ctx.norm.specks} specks dropped` : 'one contour',
        overlay,
      )
    if (declared)
      return result(this, 0.8, `${loose} loose piece${loose > 1 ? 's' : ''} split into effects (declared)`, overlay)
    return result(this, 0.3, `${loose} loose piece${loose > 1 ? 's' : ''} the move does not declare`, overlay)
  },
}
