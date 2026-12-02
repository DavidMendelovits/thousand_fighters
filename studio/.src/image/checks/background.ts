import { alphaMask, maskBox } from '../raster'
import { result, type QaCheck } from './types'

// thresholds carried over from qa.py (set on Faro's 68 cells and simulated failures); box fill raised a little so
// compact body plans (blobs) do not trip it
export const BOX_FILL = 0.86,
  TINT_MIN = 0.07,
  SEMI_MIN = 0.15

/** Background box, glow, haze and edge contact on the raw frame (port of today's qa.py). */
export const backgroundCheck: QaCheck = {
  id: 'background',
  label: 'Background',
  cost: 'free',
  threshold: 0.5,
  about: 'Background box, glow, haze and edge contact on the raw frame.',
  run(ctx) {
    const r = ctx.raw,
      m = alphaMask(r),
      box = maskBox(m)
    if (!box) return result(this, 0, 'empty frame')
    let n = 0,
      tint = 0,
      visible = 0,
      semi = 0,
      inBox = 0,
      edge = 0
    const { width: w, height: h, data } = r
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4,
          a = data[p + 3]
        if (a > 10) {
          visible++
          if (a < 200) semi++
        }
        if (a <= 40) continue
        n++
        // residue of a magenta key backdrop: strong red and blue, almost no green
        if (data[p] > 170 && data[p + 2] > 170 && data[p + 1] < 0.45 * Math.min(data[p], data[p + 2])) tint++
        if (x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1) inBox++
        if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) edge++
      }
    const fill = inBox / ((box.x1 - box.x0 + 1) * (box.y1 - box.y0 + 1))
    const issues: string[] = []
    if (fill > BOX_FILL) issues.push(`background box (fills ${Math.round(fill * 100)}% of its bounds)`)
    if (tint / n > TINT_MIN) issues.push(`glow (${Math.round((tint / n) * 100)}% tinted)`)
    if (semi / Math.max(1, visible) > SEMI_MIN)
      issues.push(`haze (${Math.round((semi / visible) * 100)}% semi-transparent)`)
    if (edge > 3) issues.push('touches the frame edge')
    return result(this, 1 - 0.6 * issues.length, issues.length ? issues.join('; ') : 'clean background')
  },
}
