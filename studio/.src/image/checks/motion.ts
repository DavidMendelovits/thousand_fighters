import { maskIoU } from '../raster'
import { result, skipped, type QaCheck } from './types'

export const IOU_MIN = 0.22

/** Jump size between frames. A frame whose silhouette overlaps none of its neighbours is a pop. */
export const motionCheck: QaCheck = {
  id: 'motion',
  label: 'Motion',
  cost: 'free',
  threshold: 0.5,
  about:
    'Jump between frames: silhouette overlap with the nearest frames. A frame that overlaps none of them is a pop.',
  run(ctx) {
    if (ctx.move.size?.ramp) return skipped(this, 'size ramps across this move')
    const near = [-2, -1, 1, 2].map((d) => ctx.index + d).filter((i) => i >= 0 && i < ctx.siblings.length)
    if (!near.length) return skipped(this, 'single frame')
    const ious = near.map((i) => ({ i, iou: maskIoU(ctx.body, ctx.siblings[i]) }))
    const best = ious.reduce((a, b) => (b.iou > a.iou ? b : a))
    return result(this, (0.5 * best.iou) / IOU_MIN, `overlap with frame ${best.i}: ${Math.round(best.iou * 100)}%`)
  },
}
