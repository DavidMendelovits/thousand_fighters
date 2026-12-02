import { errScore, result, skipped, type QaCheck } from './types'

export const ANCHOR_TOLERANCE_PX = 8

/** Feet on the floor line across the move's frames: how far this frame sat from the move's floor before the snap. */
export const anchorCheck: QaCheck = {
  id: 'anchor',
  label: 'Anchor',
  cost: 'free',
  threshold: 0.5,
  about: 'Feet on the floor line across frames. Drift in px before the normalizer snapped the frame.',
  run(ctx) {
    if (ctx.norm.airborne) return skipped(this, 'airborne frame')
    const d = ctx.norm.floorDrift
    return result(
      this,
      errScore(Math.abs(d), ANCHOR_TOLERANCE_PX),
      Math.abs(d) < 0.5
        ? 'on the floor line'
        : `${Math.abs(d).toFixed(1)}px ${d < 0 ? 'above' : 'below'} the floor line`,
      {
        lines: [
          { kind: 'floor', x0: -100, y0: 0, x1: 140, y1: 0, label: 'floor' },
          { kind: 'drift', x0: 0, y0: 0, x1: 0, y1: -d, label: `${d.toFixed(1)}px` },
        ],
      },
    )
  },
}
