// Box tracing (audit 7.5). Boxes come from the art, per frame: split the body silhouette into a core and its limbs,
// then fit a short chain of boxes along each one. Four tentacles in an X give four chains, so the space between
// them is not covered. The move's intent picks which region strikes; the trace supplies the geometry.
import type { Canvas, Rect, StrikeRegion } from '../core/schema'
import type { Capsule, TraceFrame } from '../core/types'
import { distanceToBackground, distanceToSet, label, maskOf, simplify, traceContour } from './components'
import { maskArea, toLocal, type Mask, type PxBox } from './raster'

export type TraceOptions = {
  /** a limb is anything thinner than this share of the body's thickest point */
  coreFraction?: number
  /** limbs smaller than this share of the body are folded into the core */
  minLimbShare?: number
  maxSegments?: number
  contourEps?: number
}

type Region = { kind: 'core' | 'limb'; mask: Mask; area: number; box: PxBox; cx: number; cy: number }

/** Split a body mask into its core and limbs by morphological opening with a radius tied to the body's thickness. */
export function splitRegions(body: Mask, o: TraceOptions = {}): Region[] {
  const { width: w, height: h } = body
  const total = maskArea(body)
  if (!total) return []
  const dist = distanceToBackground(body)
  let maxD = 0
  for (let i = 0; i < dist.length; i++) if (dist[i] > maxD) maxD = dist[i]
  const r = Math.max(1.5, maxD * (o.coreFraction ?? 0.75))
  const eroded: Mask = { width: w, height: h, data: new Uint8Array(w * h) }
  for (let i = 0; i < dist.length; i++) eroded.data[i] = dist[i] > r ? 1 : 0
  const back = distanceToSet(eroded)
  const core: Mask = { width: w, height: h, data: new Uint8Array(w * h) }
  const rest: Mask = { width: w, height: h, data: new Uint8Array(w * h) }
  // +1: the chamfer metric runs slightly long on diagonals, so give the dilation a pixel of slack
  for (let i = 0; i < dist.length; i++) if (body.data[i]) (back[i] <= r + 1 ? core : rest).data[i] = 1
  const minLimb = Math.max(10, total * (o.minLimbShare ?? 0.012))
  const limbs = label(rest)
  const out: Region[] = []
  for (const c of limbs.comps) {
    if (c.area < minLimb) {
      for (let i = 0; i < core.data.length; i++) if (limbs.labels[i] === c.label) core.data[i] = 1
      continue
    }
    out.push({
      kind: 'limb',
      mask: maskOf(limbs.labels, w, h, (l) => l === c.label),
      area: c.area,
      box: c.box,
      cx: c.cx,
      cy: c.cy,
    })
  }
  const cores = label(core)
  for (const c of cores.comps)
    out.unshift({
      kind: 'core',
      mask: maskOf(cores.labels, w, h, (l) => l === c.label),
      area: c.area,
      box: c.box,
      cx: c.cx,
      cy: c.cy,
    })
  return out
}

/** A chain of boxes along a region's long axis, and the capsule that summarizes it. */
export function fitBoxes(
  reg: Pick<Region, 'mask' | 'cx' | 'cy' | 'area'>,
  maxSegments = 4,
): { boxes: PxBox[]; capsule: Capsule } {
  const { width: w, data } = reg.mask
  // principal axis from the covariance of the pixel positions
  let sxx = 0,
    syy = 0,
    sxy = 0
  const pts: number[] = []
  for (let i = 0; i < data.length; i++)
    if (data[i]) {
      const x = i % w,
        y = (i - x) / w
      pts.push(x, y)
      const dx = x - reg.cx,
        dy = y - reg.cy
      sxx += dx * dx
      syy += dy * dy
      sxy += dx * dy
    }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  const ax = Math.cos(theta),
    ay = Math.sin(theta)
  let tMin = Infinity,
    tMax = -Infinity,
    sMax = 0
  for (let i = 0; i < pts.length; i += 2) {
    const dx = pts[i] - reg.cx,
      dy = pts[i + 1] - reg.cy
    const t = dx * ax + dy * ay,
      s = Math.abs(-dx * ay + dy * ax)
    if (t < tMin) tMin = t
    if (t > tMax) tMax = t
    if (s > sMax) sMax = s
  }
  const len = tMax - tMin + 1,
    wid = 2 * sMax + 1
  // an axis-aligned region needs one box; a diagonal one needs a chain or its box covers empty space
  const diag = Math.abs(Math.sin(2 * theta))
  const k = Math.max(1, Math.min(maxSegments, Math.round((len / Math.max(1, wid)) * (0.35 + diag))))
  const boxes: PxBox[] = Array.from({ length: k }, () => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }))
  for (let i = 0; i < pts.length; i += 2) {
    const t = (pts[i] - reg.cx) * ax + (pts[i + 1] - reg.cy) * ay
    const b = boxes[Math.min(k - 1, Math.floor(((t - tMin) / len) * k))]
    if (pts[i] < b.x0) b.x0 = pts[i]
    if (pts[i] > b.x1) b.x1 = pts[i]
    if (pts[i + 1] < b.y0) b.y0 = pts[i + 1]
    if (pts[i + 1] > b.y1) b.y1 = pts[i + 1]
  }
  const rad = Math.max(1, sMax)
  return {
    boxes: boxes.filter((b) => b.x1 >= b.x0),
    capsule: {
      x0: reg.cx + ax * (tMin + rad),
      y0: reg.cy + ay * (tMin + rad),
      x1: reg.cx + ax * (tMax - rad),
      y1: reg.cy + ay * (tMax - rad),
      r: rad,
    },
  }
}

export type TraceInput = {
  body: Mask
  canvas: Canvas
  /** set on frames inside the move's active window: which way the move strikes */
  strike?: StrikeRegion | null
  /** where the move is meant to hit. When given, the limb that reaches into it is the one that strikes. */
  intent?: Rect | null
  effects?: Rect[]
}

/** Trace one normalized frame: hurt boxes for every region, hit boxes for the striking region on active frames. */
export function traceFrame(inp: TraceInput, o: TraceOptions = {}): Omit<TraceFrame, 'index'> {
  const { canvas } = inp
  const regions = splitRegions(inp.body, o)
  const fitted = regions.map((r) => ({ r, ...fitBoxes(r, o.maxSegments ?? 4) }))
  const local = (b: PxBox): Rect => toLocal(b, canvas)
  const cap = (c: Capsule): Capsule => ({
    x0: c.x0 + 0.5 - canvas.anchorX,
    y0: canvas.floorY - (c.y0 + 0.5),
    x1: c.x1 + 0.5 - canvas.anchorX,
    y1: canvas.floorY - (c.y1 + 0.5),
    r: c.r,
  })
  let striking = new Set<number>()
  if (inp.strike && fitted.length) {
    const limbs = fitted.map((f, i) => ({ f, i })).filter((x) => x.f.r.kind === 'limb')
    const pool = limbs.length ? limbs : fitted.map((f, i) => ({ f, i }))
    const reach = (x: (typeof pool)[number]): number => {
      const b = x.f.r.box
      if (inp.strike === 'up') return -b.y0
      if (inp.strike === 'down') return b.y1 + 0.5 * b.x1
      return b.x1
    }
    // the move's intent picks the limb: the one with the most of itself inside the intended box
    const inIntent = (x: (typeof pool)[number]): number => {
      if (!inp.intent) return 0
      const it = inp.intent
      return x.f.boxes
        .map(local)
        .reduce(
          (t, r) =>
            t +
            Math.max(0, Math.min(r.x1, it.x1) - Math.max(r.x0, it.x0)) *
              Math.max(0, Math.min(r.y1, it.y1) - Math.max(r.y0, it.y0)),
          0,
        )
    }
    const boxArea = (x: (typeof pool)[number]): number =>
      x.f.boxes.reduce((t, b) => t + (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1), 0)
    const scored = pool.map((x) => ({ x, share: inIntent(x) / Math.max(1, boxArea(x)) }))
    const bestIn = scored.reduce((a, b) => (b.share > a.share ? b : a))
    if (inp.strike === 'around') {
      const inside = scored.filter((s) => s.share >= 0.25)
      striking = new Set((inside.length ? inside.map((s) => s.x) : pool).map((x) => x.i))
    } else if (bestIn.share >= 0.25) striking = new Set([bestIn.x.i])
    else striking = new Set([pool.reduce((a, b) => (reach(b) > reach(a) ? b : a)).i])
  }
  const out = fitted.map((f, i) => ({
    kind: f.r.kind,
    rects: f.boxes.map(local),
    capsule: cap(f.capsule),
    striking: striking.has(i),
  }))
  const contourPx = simplify(traceContour(inp.body), o.contourEps ?? 1.2)
  const contour: number[] = []
  for (let i = 0; i < contourPx.length; i += 2)
    contour.push(contourPx[i] - canvas.anchorX, canvas.floorY - contourPx[i + 1])
  return {
    hurt: out.flatMap((r) => r.rects),
    hit: out.filter((r) => r.striking).flatMap((r) => hitPart(r.rects, r.kind, inp.strike ?? 'forward')),
    effects: inp.effects ?? [],
    regions: out,
    contour,
  }
}

/** The part of a striking region that hits: the whole limb, or the leading part of a body with no limb. */
function hitPart(rects: Rect[], kind: 'core' | 'limb', strike: StrikeRegion): Rect[] {
  if (kind === 'limb' || strike === 'around' || rects.length > 1) return rects
  const r = rects[0]
  if (strike === 'up') return [{ ...r, y0: Math.round(r.y0 + (r.y1 - r.y0) * 0.6) }]
  if (strike === 'down') return [{ ...r, y1: Math.round(r.y0 + (r.y1 - r.y0) * 0.4) }]
  return [{ ...r, x0: Math.round(r.x0 + (r.x1 - r.x0) * 0.6) }]
}
