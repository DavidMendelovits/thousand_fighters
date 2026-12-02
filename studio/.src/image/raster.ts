// RGBA rasters and the basic operations on them. Pure TypeScript on typed arrays: runs in Node, a browser and a worker.
import type { Rect } from '../core/schema'

export type Raster = { width: number; height: number; data: Uint8Array }
export type RGBA = [number, number, number, number]
export type Mask = { width: number; height: number; data: Uint8Array }
export type PxBox = { x0: number; y0: number; x1: number; y1: number } // inclusive pixel bounds, y down

export const ALPHA_MIN = 40

export const createRaster = (width: number, height: number, fill?: RGBA): Raster => {
  const data = new Uint8Array(width * height * 4)
  if (fill)
    for (let i = 0; i < data.length; i += 4) {
      data[i] = fill[0]
      data[i + 1] = fill[1]
      data[i + 2] = fill[2]
      data[i + 3] = fill[3]
    }
  return { width, height, data }
}

export const cloneRaster = (r: Raster): Raster => ({ width: r.width, height: r.height, data: r.data.slice() })

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return [128, 128, 128]
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** 1 where the pixel is visibly opaque. */
export function alphaMask(r: Raster, min = ALPHA_MIN): Mask {
  const data = new Uint8Array(r.width * r.height)
  for (let i = 0, p = 3; i < data.length; i++, p += 4) data[i] = r.data[p] > min ? 1 : 0
  return { width: r.width, height: r.height, data }
}

export function maskArea(m: Mask): number {
  let n = 0
  for (let i = 0; i < m.data.length; i++) n += m.data[i]
  return n
}

export function maskBox(m: Mask): PxBox | null {
  let x0 = m.width,
    y0 = m.height,
    x1 = -1,
    y1 = -1
  for (let y = 0; y < m.height; y++)
    for (let x = 0, i = y * m.width; x < m.width; x++, i++)
      if (m.data[i]) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  return x1 < 0 ? null : { x0, y0, x1, y1 }
}

export function maskIoU(a: Mask, b: Mask): number {
  let inter = 0,
    uni = 0
  for (let i = 0; i < a.data.length; i++) {
    const x = a.data[i],
      y = b.data[i]
    if (x & y) inter++
    if (x | y) uni++
  }
  return uni ? inter / uni : 1
}

/** Keep only pixels where the mask is set. */
export function applyMask(r: Raster, m: Mask): Raster {
  const out = createRaster(r.width, r.height)
  for (let i = 0, p = 0; i < m.data.length; i++, p += 4)
    if (m.data[i]) {
      out.data[p] = r.data[p]
      out.data[p + 1] = r.data[p + 1]
      out.data[p + 2] = r.data[p + 2]
      out.data[p + 3] = r.data[p + 3]
    }
  return out
}

/** Source-over composite of src onto dst at (dx, dy). */
export function blit(dst: Raster, src: Raster, dx: number, dy: number, opacity = 1): void {
  for (let y = 0; y < src.height; y++) {
    const ty = y + dy
    if (ty < 0 || ty >= dst.height) continue
    for (let x = 0; x < src.width; x++) {
      const tx = x + dx
      if (tx < 0 || tx >= dst.width) continue
      const s = (y * src.width + x) * 4,
        d = (ty * dst.width + tx) * 4
      const a = (src.data[s + 3] / 255) * opacity
      if (a <= 0) continue
      const da = dst.data[d + 3] / 255,
        oa = a + da * (1 - a)
      for (let c = 0; c < 3; c++)
        dst.data[d + c] = Math.round((src.data[s + c] * a + dst.data[d + c] * da * (1 - a)) / (oa || 1))
      dst.data[d + 3] = Math.round(oa * 255)
    }
  }
}

/** Scale by k and translate by (tx, ty) onto a new canvas. Box filter with premultiplied alpha when shrinking,
 *  bilinear when growing. dest = src * k + t. */
export function transform(src: Raster, k: number, tx: number, ty: number, outW: number, outH: number): Raster {
  const out = createRaster(outW, outH)
  const inv = 1 / k
  for (let y = 0; y < outH; y++) {
    const sy0 = (y - ty) * inv,
      sy1 = (y + 1 - ty) * inv
    if (sy1 <= 0 || sy0 >= src.height) continue
    for (let x = 0; x < outW; x++) {
      const sx0 = (x - tx) * inv,
        sx1 = (x + 1 - tx) * inv
      if (sx1 <= 0 || sx0 >= src.width) continue
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        wsum = 0
      if (k >= 1) {
        // bilinear at the pixel centre
        const cx = (sx0 + sx1) / 2 - 0.5,
          cy = (sy0 + sy1) / 2 - 0.5
        const x0 = Math.floor(cx),
          y0 = Math.floor(cy),
          fx = cx - x0,
          fy = cy - y0
        for (let j = 0; j < 2; j++)
          for (let i = 0; i < 2; i++) {
            const px = x0 + i,
              py = y0 + j
            const w = (i ? fx : 1 - fx) * (j ? fy : 1 - fy)
            wsum += w
            if (px < 0 || py < 0 || px >= src.width || py >= src.height) continue
            const s = (py * src.width + px) * 4,
              al = src.data[s + 3] / 255
            r += src.data[s] * al * w
            g += src.data[s + 1] * al * w
            b += src.data[s + 2] * al * w
            a += al * w
          }
      } else {
        const ix0 = Math.max(0, Math.floor(sx0)),
          ix1 = Math.min(src.width - 1, Math.ceil(sx1) - 1)
        const iy0 = Math.max(0, Math.floor(sy0)),
          iy1 = Math.min(src.height - 1, Math.ceil(sy1) - 1)
        for (let py = iy0; py <= iy1; py++) {
          const wy = Math.min(py + 1, sy1) - Math.max(py, sy0)
          for (let px = ix0; px <= ix1; px++) {
            const w = (Math.min(px + 1, sx1) - Math.max(px, sx0)) * wy
            const s = (py * src.width + px) * 4,
              al = src.data[s + 3] / 255
            r += src.data[s] * al * w
            g += src.data[s + 1] * al * w
            b += src.data[s + 2] * al * w
            a += al * w
          }
        }
        wsum = inv * inv
      }
      if (a <= 0 || wsum <= 0) continue
      const d = (y * outW + x) * 4
      out.data[d] = Math.round(r / a)
      out.data[d + 1] = Math.round(g / a)
      out.data[d + 2] = Math.round(b / a)
      out.data[d + 3] = Math.round(Math.min(1, a / wsum) * 255)
    }
  }
  return out
}

export const resize = (src: Raster, w: number, h: number): Raster =>
  w === src.width && h === src.height ? src : stretch(src, w, h)

function stretch(src: Raster, w: number, h: number): Raster {
  const kx = w / src.width,
    ky = h / src.height
  if (Math.abs(kx - ky) < 1e-6) return transform(src, kx, 0, 0, w, h)
  // different aspect: scale each axis by itself (nearest on the minor error), logged by the caller
  const out = createRaster(w, h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = Math.min(src.width - 1, Math.floor(x / kx)),
        sy = Math.min(src.height - 1, Math.floor(y / ky))
      const s = (sy * src.width + sx) * 4,
        d = (y * w + x) * 4
      out.data[d] = src.data[s]
      out.data[d + 1] = src.data[s + 1]
      out.data[d + 2] = src.data[s + 2]
      out.data[d + 3] = src.data[s + 3]
    }
  return out
}

/** Image pixel box -> fighter-local rect (origin at the floor anchor, y up). */
export const toLocal = (b: PxBox, c: { anchorX: number; floorY: number }): Rect => ({
  x0: b.x0 - c.anchorX,
  x1: b.x1 + 1 - c.anchorX,
  y0: c.floorY - (b.y1 + 1),
  y1: c.floorY - b.y0,
})
/** Fighter-local rect -> image pixel box (inclusive). */
export const toPx = (r: Rect, c: { anchorX: number; floorY: number }): PxBox => ({
  x0: r.x0 + c.anchorX,
  x1: r.x1 - 1 + c.anchorX,
  y0: c.floorY - r.y1,
  y1: c.floorY - r.y0 - 1,
})

export const rectArea = (r: Rect): number => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0)
export const rectIntersect = (a: Rect, b: Rect): Rect => ({
  x0: Math.max(a.x0, b.x0),
  y0: Math.max(a.y0, b.y0),
  x1: Math.min(a.x1, b.x1),
  y1: Math.min(a.y1, b.y1),
})
export const rectContains = (r: Rect, x: number, y: number): boolean => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1
export const rectUnion = (rs: Rect[]): Rect | null =>
  rs.length
    ? {
        x0: Math.min(...rs.map((r) => r.x0)),
        y0: Math.min(...rs.map((r) => r.y0)),
        x1: Math.max(...rs.map((r) => r.x1)),
        y1: Math.max(...rs.map((r) => r.y1)),
      }
    : null
