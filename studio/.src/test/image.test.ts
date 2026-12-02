// Image code on drawn shapes: tracing, the move normalizer, PNG round trip, sheets.
import { describe, expect, it } from 'vitest'
import { CANVAS, type Rect } from '../core/schema'
import { fillCapsule, fillCircle, fillEllipse, fillRect } from '../image/draw'
import { analyzeFrame, keyBackground, normalizeMove, referenceStats } from '../image/normalize'
import { decodePng, encodePng, isPng } from '../image/png'
import { alphaMask, createRaster, maskArea, rectArea, toPx, type Mask, type RGBA } from '../image/raster'
import { packRow } from '../image/sheet'
import { traceFrame } from '../image/trace'

const RED: RGBA = [200, 40, 40, 255]
const cx = CANVAS.anchorX
const cy = CANVAS.floorY - 70

/** share of the mask's pixels that fall inside at least one of the rects */
function coverage(body: Mask, rects: Rect[]): number {
  const px = rects.map((r) => toPx(r, CANVAS))
  let inside = 0
  let all = 0
  for (let y = 0; y < body.height; y++)
    for (let x = 0; x < body.width; x++) {
      if (!body.data[y * body.width + x]) continue
      all++
      if (px.some((b) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)) inside++
    }
  return inside / all
}

/** a round core with four tentacles reaching out to the corners: an X */
function tentacleX(): Mask {
  const r = createRaster(CANVAS.width, CANVAS.height)
  fillCircle(r, cx, cy, 22, RED)
  for (const [dx, dy] of [
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ] as const)
    fillCapsule(r, cx + dx * 14, cy + dy * 14, cx + dx * 62, cy + dy * 62, 6, RED, 4)
  return alphaMask(r)
}

describe('box tracing', () => {
  it('traces an X of tentacles as a core and four limbs, with boxes that follow the arms', () => {
    const body = tentacleX()
    const t = traceFrame({ body, canvas: CANVAS })
    expect(t.regions.filter((r) => r.kind === 'core').length).toBe(1)
    expect(t.regions.filter((r) => r.kind === 'limb').length).toBe(4)
    // the boxes cover the figure
    expect(coverage(body, t.hurt)).toBeGreaterThan(0.93)
    // and are far tighter than one box around it: a diagonal arm needs several small boxes
    const xs = t.hurt.flatMap((r) => [r.x0, r.x1])
    const ys = t.hurt.flatMap((r) => [r.y0, r.y1])
    const bbox = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys))
    const boxed = t.hurt.reduce((s, r) => s + rectArea(r), 0)
    expect(boxed).toBeLessThan(bbox * 0.55)
    expect(boxed).toBeLessThan(maskArea(body) * 2.2)
    for (const limb of t.regions.filter((r) => r.kind === 'limb')) expect(limb.rects.length).toBeGreaterThanOrEqual(2)
    // no hit boxes outside the active window
    expect(t.hit).toEqual([])
    expect(t.contour.length).toBeGreaterThan(16)
  })

  it('picks the limb that reaches into the intended box as the striking one', () => {
    const body = tentacleX()
    const upForward: Rect = { x0: 20, y0: 90, x1: 70, y1: 140 }
    const t = traceFrame({ body, canvas: CANVAS, strike: 'forward', intent: upForward })
    const striking = t.regions.filter((r) => r.striking)
    expect(striking.length).toBe(1)
    for (const r of t.hit) {
      expect(r.x0).toBeGreaterThanOrEqual(0)
      expect(r.y0).toBeGreaterThanOrEqual(70)
    }
    // without an intent, the direction decides: 'down' picks a lower limb
    const down = traceFrame({ body, canvas: CANVAS, strike: 'down' })
    expect(Math.max(...down.hit.map((r) => r.y1))).toBeLessThanOrEqual(75)
    // 'around' with an intent over everything: every limb strikes
    const around = traceFrame({ body, canvas: CANVAS, strike: 'around', intent: { x0: -100, y0: 0, x1: 100, y1: 160 } })
    expect(around.regions.filter((r) => r.striking).length).toBe(4)
  })

  it('gives a plain blob one region and uses its leading part as the hit box', () => {
    const r = createRaster(CANVAS.width, CANVAS.height)
    fillEllipse(r, cx, CANVAS.floorY - 30, 34, 30, RED)
    const body = alphaMask(r)
    const t = traceFrame({ body, canvas: CANVAS, strike: 'forward' })
    expect(t.regions.length).toBe(1)
    expect(t.regions[0].kind).toBe('core')
    expect(coverage(body, t.hurt)).toBeGreaterThan(0.95)
    expect(t.hit.length).toBeGreaterThan(0)
    expect(Math.min(...t.hit.map((h) => h.x0))).toBeGreaterThan(Math.min(...t.hurt.map((h) => h.x0)))
  })
})

/** a simple standing figure of a given height with its feet at (x, floor) */
function figure(w: number, h: number, x: number, floor: number, height: number, c: RGBA = RED) {
  const r = createRaster(w, h)
  const bw = height * 0.18
  fillRect(r, Math.round(x - bw), Math.round(floor - height), Math.round(x + bw), Math.round(floor - 1), c)
  return r
}

describe('move normalizer', () => {
  const reference = referenceStats(figure(256, 256, 128, 230, 110))

  it('brings frames drawn at different sizes and positions to one scale, one floor line and one anchor', () => {
    const frames = [figure(256, 256, 90, 200, 100), figure(256, 256, 150, 200, 100), figure(256, 256, 120, 200, 100)]
    const n = normalizeMove({
      frames,
      declared: [1, 1, 1],
      airborne: [false, false, false],
      reference,
      referenceHeight: 110,
      canvas: CANVAS,
    })
    expect(n.moveScale).toBeCloseTo(1.1, 1)
    for (const f of n.frames) {
      expect(f.cell.scaleRatio).toBeCloseTo(1, 1)
      expect(f.cell.bbox.y0).toBe(0) // feet on the floor line
      expect(Math.abs(f.cell.bbox.y1 - 110)).toBeLessThanOrEqual(2)
      expect(Math.abs((f.cell.bbox.x0 + f.cell.bbox.x1) / 2)).toBeLessThanOrEqual(2) // centred on the anchor
    }
  })

  it('uses one scale for the whole move, so a single off-size frame shows up instead of being hidden', () => {
    const frames = [
      figure(256, 256, 120, 200, 100),
      figure(256, 256, 120, 200, 100),
      figure(256, 256, 120, 200, 130),
      figure(256, 256, 120, 200, 100),
    ]
    const n = normalizeMove({
      frames,
      declared: [1, 1, 1, 1],
      airborne: [false, false, false, false],
      reference,
      referenceHeight: 110,
      canvas: CANVAS,
    })
    expect(n.frames[0].cell.scaleRatio).toBeCloseTo(1, 1)
    expect(n.frames[2].cell.scaleRatio).toBeGreaterThan(1.2)
  })

  it('keeps a declared size change: grow 1.5x stays 1.5x', () => {
    const frames = [figure(256, 256, 120, 220, 80), figure(256, 256, 120, 220, 100), figure(256, 256, 120, 220, 120)]
    const n = normalizeMove({
      frames,
      declared: [1, 1.25, 1.5],
      airborne: [false, false, false],
      reference,
      referenceHeight: 110,
      canvas: CANVAS,
    })
    for (const f of n.frames) expect(f.cell.scaleRatio).toBeCloseTo(1, 1)
    const heights = n.frames.map((f) => f.cell.bbox.y1 - f.cell.bbox.y0)
    expect(heights[2] / heights[0]).toBeCloseTo(1.5, 1)
  })

  it('reports a frame that floats above the move floor line and snaps it, but leaves airborne frames in the air', () => {
    const frames = [figure(256, 256, 120, 200, 100), figure(256, 256, 120, 200, 100), figure(256, 256, 120, 180, 100)]
    const grounded = normalizeMove({
      frames,
      declared: [1, 1, 1],
      airborne: [false, false, false],
      reference,
      referenceHeight: 110,
      canvas: CANVAS,
    })
    expect(grounded.frames[2].cell.floorDrift).toBeLessThan(-15)
    expect(grounded.frames[2].cell.bbox.y0).toBe(0)
    const air = normalizeMove({
      frames,
      declared: [1, 1, 1],
      airborne: [false, false, true],
      reference,
      referenceHeight: 110,
      canvas: CANVAS,
    })
    expect(air.frames[2].cell.bbox.y0).toBeGreaterThan(15)
  })

  it('splits loose pieces off as effect layers and drops specks', () => {
    const r = figure(256, 256, 120, 200, 100)
    fillCircle(r, 200, 120, 12, [240, 220, 60, 255]) // a projectile
    fillRect(r, 30, 30, 31, 31, [255, 255, 255, 255]) // noise
    const a = analyzeFrame(r)
    expect(a.loose.length).toBe(1)
    expect(a.specks).toBe(1)
    const n = normalizeMove({
      frames: [r],
      declared: [1],
      airborne: [false],
      reference,
      referenceHeight: 110,
      canvas: CANVAS,
    })
    expect(n.frames[0].effects).not.toBeNull()
    expect(n.frames[0].cell.effects.length).toBe(1)
    expect(n.frames[0].cell.effects[0].rect.x0).toBeGreaterThan(40)
    // the body layer holds the figure only
    expect(analyzeFrame(n.frames[0].body).loose.length).toBe(0)
  })

  it('handles an empty frame without throwing', () => {
    const n = normalizeMove({
      frames: [createRaster(64, 64)],
      declared: [1],
      airborne: [false],
      reference,
      referenceHeight: 110,
      canvas: CANVAS,
    })
    expect(n.frames[0].cell.scaleRatio).toBe(0)
  })
})

describe('png and sheets', () => {
  it('round-trips RGBA through PNG', () => {
    const r = figure(40, 30, 20, 28, 20, [1, 2, 3, 200])
    const png = encodePng(r)
    expect(isPng(png)).toBe(true)
    expect(isPng(new Uint8Array([1, 2, 3]))).toBe(false)
    const back = decodePng(png)
    expect([back.width, back.height]).toEqual([40, 30])
    expect(Array.from(back.data)).toEqual(Array.from(r.data))
  })

  it('keys a flat backdrop out and leaves an image with alpha alone', () => {
    const flat = createRaster(40, 40, [0, 255, 0, 255])
    fillCircle(flat, 20, 20, 8, RED)
    const k = keyBackground(flat)
    expect(k.info.keyed).toBe(true)
    expect(k.raster.data[3]).toBe(0)
    expect(k.raster.data[(20 * 40 + 20) * 4 + 3]).toBe(255)
    const clear = createRaster(40, 40)
    fillCircle(clear, 20, 20, 8, RED)
    expect(keyBackground(clear).info.keyed).toBe(false)
  })

  it('packs frames into one row with a layout that says where each one is', () => {
    const frames = [figure(32, 32, 16, 30, 20), figure(32, 32, 16, 30, 24), figure(32, 32, 16, 30, 28)]
    const { sheet, layout } = packRow(frames)
    expect([sheet.width, sheet.height]).toEqual([96, 32])
    expect(layout.frames.map((f) => f.x)).toEqual([0, 32, 64])
    expect(layout.cell).toEqual({ w: 32, h: 32 })
  })
})
