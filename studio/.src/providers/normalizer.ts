// Every image adapter is wrapped so the pipeline always receives the same thing: a PNG with a transparent
// background at the size that was asked for, whatever the provider returned (audit 7.5).
import type { ImagePort, ProviderAdapter } from '../core/ports'
import { decodePng, encodePng, isPng } from '../image/png'
import { keyBackground } from '../image/normalize'
import { resize } from '../image/raster'

export type Decoder = (bytes: Uint8Array) => Promise<Uint8Array> | Uint8Array

/** Returns the PNG to hand on, and notes on what had to be fixed. `toPng` converts other formats when one is given. */
export async function normalizeImage(
  bytes: Uint8Array,
  width: number,
  height: number,
  toPng?: Decoder,
): Promise<{ png: Uint8Array; notes: string[] }> {
  const notes: string[] = []
  let src = bytes
  if (!isPng(src)) {
    if (!toPng) throw new Error('the provider returned an image that is not a PNG, and no converter is installed')
    src = await toPng(src)
    notes.push('converted to PNG')
  }
  let r = decodePng(src)
  const before = r
  const keyed = keyBackground(r)
  if (keyed.info.keyed) {
    r = keyed.raster
    notes.push(`flat backdrop removed (rgb ${keyed.info.backdrop?.join(',')})`)
  }
  if (r.width !== width || r.height !== height) {
    r = resize(r, width, height)
    notes.push(`resized from ${before.width}x${before.height}`)
  }
  return { png: r === before ? src : encodePng(r), notes }
}

export function withNormalizer(a: ProviderAdapter, toPng?: Decoder): ProviderAdapter {
  if (!a.image) return a
  const inner = a.image
  const image: ImagePort = {
    async generate(req, onPreview) {
      const res = await inner.generate(req, onPreview)
      const n = await normalizeImage(res.png, req.width, req.height, toPng)
      return { ...res, png: n.png, notes: [...(res.notes ?? []), ...n.notes] }
    },
  }
  return { ...a, image }
}
