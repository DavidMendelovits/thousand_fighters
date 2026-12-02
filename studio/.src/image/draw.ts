// Drawing primitives. Used by the fake image provider and by sprite sheet packing. Hard edges on purpose: the
// tracer and the tests want exact silhouettes.
import type { Raster, RGBA } from './raster'

const put = (r: Raster, x: number, y: number, c: RGBA): void => {
  if (x < 0 || y < 0 || x >= r.width || y >= r.height) return
  const d = (y * r.width + x) * 4
  r.data[d] = c[0]
  r.data[d + 1] = c[1]
  r.data[d + 2] = c[2]
  r.data[d + 3] = c[3]
}

export function fillRect(r: Raster, x0: number, y0: number, x1: number, y1: number, c: RGBA): void {
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(r.height - 1, Math.floor(y1)); y++)
    for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(r.width - 1, Math.floor(x1)); x++) put(r, x, y, c)
}

export function fillEllipse(r: Raster, cx: number, cy: number, rx: number, ry: number, c: RGBA, rot = 0): void {
  const R = Math.max(rx, ry) + 1,
    cs = Math.cos(rot),
    sn = Math.sin(rot)
  for (let y = Math.floor(cy - R); y <= Math.ceil(cy + R); y++)
    for (let x = Math.floor(cx - R); x <= Math.ceil(cx + R); x++) {
      const dx = x + 0.5 - cx,
        dy = y + 0.5 - cy
      const u = dx * cs + dy * sn,
        v = -dx * sn + dy * cs
      if ((u * u) / (rx * rx) + (v * v) / (ry * ry) <= 1) put(r, x, y, c)
    }
}

export const fillCircle = (r: Raster, cx: number, cy: number, rad: number, c: RGBA): void =>
  fillEllipse(r, cx, cy, rad, rad, c)

/** A thick line with round ends, radius r0 at the start tapering to r1 at the end. */
export function fillCapsule(
  r: Raster,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r0: number,
  c: RGBA,
  r1 = r0,
): void {
  const R = Math.max(r0, r1) + 1
  const minX = Math.floor(Math.min(x0, x1) - R),
    maxX = Math.ceil(Math.max(x0, x1) + R)
  const minY = Math.floor(Math.min(y0, y1) - R),
    maxY = Math.ceil(Math.max(y0, y1) + R)
  const vx = x1 - x0,
    vy = y1 - y0,
    len2 = vx * vx + vy * vy || 1
  for (let y = minY; y <= maxY; y++)
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5 - x0,
        py = y + 0.5 - y0
      const t = Math.max(0, Math.min(1, (px * vx + py * vy) / len2))
      const dx = px - vx * t,
        dy = py - vy * t,
        rad = r0 + (r1 - r0) * t
      if (dx * dx + dy * dy <= rad * rad) put(r, x, y, c)
    }
}

export function strokeRect(r: Raster, x0: number, y0: number, x1: number, y1: number, c: RGBA): void {
  fillRect(r, x0, y0, x1, y0, c)
  fillRect(r, x0, y1, x1, y1, c)
  fillRect(r, x0, y0, x0, y1, c)
  fillRect(r, x1, y0, x1, y1, c)
}
