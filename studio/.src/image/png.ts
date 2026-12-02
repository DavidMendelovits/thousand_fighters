// PNG in and out through fast-png (pure JS, no native code), so the same code runs on Vercel and in a browser.
import { decode, encode } from 'fast-png'
import { createRaster, type Raster } from './raster'

export function decodePng(bytes: Uint8Array): Raster {
  const img = decode(bytes)
  const { width, height, channels } = img
  const depth = img.depth
  const src = img.data
  const out = createRaster(width, height)
  const shift = depth === 16 ? 8 : 0
  const pal = img.palette
  const o = out.data,
    n = width * height
  if (pal) {
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const c = pal[src[i]] ?? [0, 0, 0]
      o[d] = c[0]
      o[d + 1] = c[1]
      o[d + 2] = c[2]
      o[d + 3] = c.length > 3 ? (c[3] as number) : 255
    }
  } else if (channels === 4 && shift === 0) o.set(src as Uint8Array)
  else if (channels >= 3) {
    for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += channels) {
      o[d] = src[s] >> shift
      o[d + 1] = src[s + 1] >> shift
      o[d + 2] = src[s + 2] >> shift
      o[d + 3] = channels === 4 ? src[s + 3] >> shift : 255
    }
  } else {
    for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += channels) {
      const g = src[s] >> shift
      o[d] = g
      o[d + 1] = g
      o[d + 2] = g
      o[d + 3] = channels === 2 ? src[s + 1] >> shift : 255
    }
  }
  return out
}

export const encodePng = (r: Raster): Uint8Array =>
  encode({ width: r.width, height: r.height, data: r.data, channels: 4, depth: 8 })

const SIG = [0x89, 0x50, 0x4e, 0x47]
export const isPng = (b: Uint8Array): boolean => b.length > 8 && SIG.every((v, i) => b[i] === v)
