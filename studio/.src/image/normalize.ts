// The normalizer (audit 7.5, port of v1's contour normalizer idea): keep the main body contour, split loose pieces
// off as effects, scale every frame of a move to the fighter's reference size and put its feet on the floor line.
// Declared size changes ("grow 1.5x") are kept.
import type { Canvas } from '../core/schema'
import type { NormCell, ReferenceStats } from '../core/types'
import { median } from '../core/util'
import { distanceToBackground, label, maskOf } from './components'
import { alphaMask, applyMask, createRaster, toLocal, transform, type Mask, type PxBox, type Raster } from './raster'

export type FrameAnalysis = {
  /** main body: the largest connected piece */
  body: Mask
  bodyArea: number
  box: PxBox
  /** x of the body's lowest band: where the feet are */
  feetX: number
  /** loose pieces big enough to be effects */
  loose: { mask: Mask; area: number; box: PxBox }[]
  /** tiny loose pieces, dropped as noise */
  specks: number
  empty: boolean
}

const SPECK_MAX = 0.004 // of the body area
const SPECK_PX = 6

export function analyzeFrame(r: Raster): FrameAnalysis {
  const m = alphaMask(r)
  const { labels, comps } = label(m)
  if (!comps.length) {
    return {
      body: { width: r.width, height: r.height, data: new Uint8Array(r.width * r.height) },
      bodyArea: 0,
      box: { x0: 0, y0: 0, x1: 0, y1: 0 },
      feetX: r.width / 2,
      loose: [],
      specks: 0,
      empty: true,
    }
  }
  const main = comps.reduce((a, b) => (b.area > a.area ? b : a))
  const body = maskOf(labels, r.width, r.height, (l) => l === main.label)
  const loose: FrameAnalysis['loose'] = []
  let specks = 0
  for (const c of comps) {
    if (c === main) continue
    if (c.area <= Math.max(SPECK_PX, SPECK_MAX * main.area)) {
      specks++
      continue
    }
    loose.push({ mask: maskOf(labels, r.width, r.height, (l) => l === c.label), area: c.area, box: c.box })
  }
  // feet: centroid x of the lowest tenth of the body
  const band = Math.max(2, Math.round((main.box.y1 - main.box.y0 + 1) * 0.1))
  let sx = 0,
    n = 0
  for (let y = main.box.y1 - band + 1; y <= main.box.y1; y++)
    for (let x = main.box.x0; x <= main.box.x1; x++)
      if (body.data[y * r.width + x]) {
        sx += x
        n++
      }
  return {
    body,
    bodyArea: main.area,
    box: main.box,
    feetX: n ? sx / n + 0.5 : (main.box.x0 + main.box.x1 + 1) / 2,
    loose,
    specks,
    empty: false,
  }
}

export type NormalizeInput = {
  frames: Raster[]
  /** declared scale per frame (1 unless the move declares a size change) */
  declared: number[]
  /** frames that are meant to be off the floor */
  airborne: boolean[]
  reference: Pick<ReferenceStats, 'area' | 'height'>
  referenceHeight: number
  canvas: Canvas
}

export type NormalizedFrame = {
  body: Raster
  effects: Raster | null
  cell: Omit<NormCell, 'hash' | 'rawHash' | 'index'>
  analysis: FrameAnalysis
}
export type NormalizeResult = { moveScale: number; frames: NormalizedFrame[] }

/** Size metric that barely changes with pose: the square root of the body's area. */
const metric = (area: number): number => Math.sqrt(Math.max(1, area))

export function normalizeMove(inp: NormalizeInput): NormalizeResult {
  const { canvas } = inp
  const an = inp.frames.map(analyzeFrame)
  // what sqrt(area) should be for a figure standing at the reference height
  const unit = metric(inp.reference.area) * (inp.referenceHeight / Math.max(1, inp.reference.height))
  const ks = an
    .map((a, i) => (a.empty ? NaN : (unit * inp.declared[i]) / metric(a.bodyArea)))
    .filter((k) => Number.isFinite(k))
  const moveScale = ks.length ? median(ks) : 1
  // the move's own floor line in raw pixels: the median bottom of its grounded frames
  const grounded = an.filter((a, i) => !a.empty && !inp.airborne[i]).map((a) => a.box.y1 + 1)
  const rawFloor = grounded.length ? median(grounded) : median(an.filter((a) => !a.empty).map((a) => a.box.y1 + 1))
  const frames = an.map((a, i): NormalizedFrame => {
    if (a.empty) {
      return {
        body: createRaster(canvas.width, canvas.height),
        effects: null,
        analysis: a,
        cell: {
          scale: moveScale,
          scaleRatio: 0,
          floorDrift: 0,
          airborne: inp.airborne[i],
          bodyArea: 0,
          bbox: { x0: 0, y0: 0, x1: 0, y1: 0 },
          effects: [],
          specks: a.specks,
        },
      }
    }
    const k = moveScale
    const drift = (a.box.y1 + 1 - rawFloor) * k // + = below the move's floor line
    // feet to the anchor; grounded frames snap to the floor, airborne frames keep their height above it
    const tx = Math.round(canvas.anchorX - a.feetX * k)
    const ty = Math.round(canvas.floorY - (a.box.y1 + 1) * k + (inp.airborne[i] ? drift : 0))
    const src = inp.frames[i]
    const body = transform(applyMask(src, a.body), k, tx, ty, canvas.width, canvas.height)
    let effects: Raster | null = null
    const fx: NormCell['effects'] = []
    for (const l of a.loose) {
      effects ??= createRaster(canvas.width, canvas.height)
      const layer = transform(applyMask(src, l.mask), k, tx, ty, canvas.width, canvas.height)
      for (let p = 0; p < layer.data.length; p += 4)
        if (layer.data[p + 3]) {
          effects.data[p] = layer.data[p]
          effects.data[p + 1] = layer.data[p + 1]
          effects.data[p + 2] = layer.data[p + 2]
          effects.data[p + 3] = layer.data[p + 3]
        }
      const b = {
        x0: Math.floor(l.box.x0 * k + tx),
        y0: Math.floor(l.box.y0 * k + ty),
        x1: Math.ceil((l.box.x1 + 1) * k + tx) - 1,
        y1: Math.ceil((l.box.y1 + 1) * k + ty) - 1,
      }
      fx.push({ rect: toLocal(b, canvas), area: Math.round(l.area * k * k) })
    }
    const nb = {
      x0: Math.floor(a.box.x0 * k + tx),
      y0: Math.floor(a.box.y0 * k + ty),
      x1: Math.ceil((a.box.x1 + 1) * k + tx) - 1,
      y1: Math.ceil((a.box.y1 + 1) * k + ty) - 1,
    }
    return {
      body,
      effects,
      analysis: a,
      cell: {
        scale: k,
        scaleRatio: (metric(a.bodyArea) * k) / (unit * inp.declared[i]),
        floorDrift: drift,
        airborne: inp.airborne[i],
        bodyArea: Math.round(a.bodyArea * k * k),
        bbox: toLocal(nb, canvas),
        effects: fx,
        specks: a.specks,
      },
    }
  })
  return { moveScale, frames }
}

// ---- colour statistics ---------------------------------------------------------------------------------------

/** 64-bin colour histogram (4 levels per channel) over solidly opaque pixels, normalized to sum 1. */
export function histogram(r: Raster, m?: Mask): number[] {
  const h = new Array<number>(64).fill(0)
  let n = 0
  for (let i = 0, p = 0; p < r.data.length; i++, p += 4) {
    if (r.data[p + 3] <= 200 || (m && !m.data[i])) continue
    h[(r.data[p] >> 6) * 16 + (r.data[p + 1] >> 6) * 4 + (r.data[p + 2] >> 6)]++
    n++
  }
  return n ? h.map((v) => v / n) : h
}

export function meanColor(r: Raster, m?: Mask): [number, number, number] {
  let a = 0,
    b = 0,
    c = 0,
    n = 0
  for (let i = 0, p = 0; p < r.data.length; i++, p += 4) {
    if (r.data[p + 3] <= 200 || (m && !m.data[i])) continue
    a += r.data[p]
    b += r.data[p + 1]
    c += r.data[p + 2]
    n++
  }
  return n ? [a / n, b / n, c / n] : [0, 0, 0]
}

export const histDistance = (a: number[], b: number[]): number =>
  a.reduce((t, v, i) => t + Math.abs(v - (b[i] ?? 0)), 0)

/** Stats of a reference image: the figure every frame is compared with. */
export function referenceStats(r: Raster): ReferenceStats {
  const a = analyzeFrame(r)
  return {
    area: a.bodyArea,
    height: a.box.y1 - a.box.y0 + 1,
    width: a.box.x1 - a.box.x0 + 1,
    hist: histogram(r, a.body),
    meanColor: meanColor(r, a.body),
    thickness: thickness(a.body),
  }
}

/** Radius of the largest circle that fits inside the mask: the torso. Barely changes when limbs move. */
export function thickness(m: Mask): number {
  const d = distanceToBackground(m)
  let max = 0
  for (let i = 0; i < d.length; i++) if (d[i] > max) max = d[i]
  return max
}

// ---- keying: any model's output -> transparent background ---------------------------------------------------------

export type KeyInfo = { keyed: boolean; backdrop: [number, number, number] | null; hadAlpha: boolean }

/** If the image has no real transparency and a flat backdrop touches the border, flood that backdrop to
 *  transparent. Only colour connected to the border goes, so a character wearing the backdrop colour keeps it.
 *  (Port of PR 22's to_magenta + key, without the magenta step.) */
export function keyBackground(r: Raster, tol = 60): { raster: Raster; info: KeyInfo } {
  const { width: w, height: h, data } = r
  let clear = 0
  for (let p = 3; p < data.length; p += 4) if (data[p] < 250) clear++
  if (clear / (w * h) > 0.05) return { raster: r, info: { keyed: false, backdrop: null, hadAlpha: true } }
  const edge: number[][] = [[], [], []]
  const take = (x: number, y: number) => {
    const p = (y * w + x) * 4
    edge[0].push(data[p])
    edge[1].push(data[p + 1])
    edge[2].push(data[p + 2])
  }
  for (let x = 0; x < w; x++) {
    take(x, 0)
    take(x, h - 1)
  }
  for (let y = 0; y < h; y++) {
    take(0, y)
    take(w - 1, y)
  }
  const bg: [number, number, number] = [median(edge[0]), median(edge[1]), median(edge[2])]
  let close = 0
  for (let i = 0; i < edge[0].length; i++)
    if (Math.abs(edge[0][i] - bg[0]) + Math.abs(edge[1][i] - bg[1]) + Math.abs(edge[2][i] - bg[2]) < tol) close++
  if (close / edge[0].length < 0.85) return { raster: r, info: { keyed: false, backdrop: null, hadAlpha: false } }
  const near = new Uint8Array(w * h)
  for (let i = 0, p = 0; i < near.length; i++, p += 4)
    near[i] = Math.abs(data[p] - bg[0]) + Math.abs(data[p + 1] - bg[1]) + Math.abs(data[p + 2] - bg[2]) < tol ? 1 : 0
  const { labels, comps } = label({ width: w, height: h, data: near })
  const border = new Set<number>()
  for (let x = 0; x < w; x++) {
    border.add(labels[x])
    border.add(labels[(h - 1) * w + x])
  }
  for (let y = 0; y < h; y++) {
    border.add(labels[y * w])
    border.add(labels[y * w + w - 1])
  }
  border.delete(0)
  void comps
  const out = { width: w, height: h, data: data.slice() }
  for (let i = 0; i < near.length; i++) if (border.has(labels[i])) out.data[i * 4 + 3] = 0
  return { raster: out, info: { keyed: true, backdrop: bg, hadAlpha: false } }
}
