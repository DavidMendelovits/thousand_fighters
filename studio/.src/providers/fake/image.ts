// The fake image model: draws a real PNG of the character per frame, with defects on request, so every QA check
// can be seen to pass and fail without a network call.
import type { ArtHints, FakeDefects } from '../../core/types'
import { rng, seedOf } from '../../core/util'
import { fillCapsule, fillRect } from '../../image/draw'
import { createRaster, hexToRgb, type Raster, type RGBA } from '../../image/raster'
import { fakeLimb, fakeVariant, phaseAmounts, poseOf, type Part } from './poses'

export const hasDefect = (list: string[] | undefined, moveId: string | undefined, frame: number | undefined): boolean =>
  !!list?.some((k) => k === `${moveId}:${frame}` || k === `*:${frame}` || k === `${moveId}:*` || k === '*:*')

export type ActiveDefects = {
  scaleDrift: boolean
  floorDrift: boolean
  looseBlob: boolean
  backgroundBox: boolean
  pop: boolean
  wrongPose: boolean
  offPalette: boolean
}

/** Which defects apply to this cell. A retry that carries feedback comes back clean unless the cell is persistent. */
export function defectsFor(d: FakeDefects | undefined, h: ArtHints): ActiveDefects {
  const cleared = !!h.feedback && !hasDefect(d?.persistent, h.moveId, h.frame)
  const on = (l: string[] | undefined) => !cleared && h.kind === 'frame' && hasDefect(l, h.moveId, h.frame)
  return {
    scaleDrift: on(d?.scaleDrift),
    floorDrift: on(d?.floorDrift),
    looseBlob: on(d?.looseBlob),
    backgroundBox: on(d?.backgroundBox),
    pop: on(d?.pop),
    wrongPose: on(d?.wrongPose),
    offPalette: on(d?.offPalette),
  }
}

const shade = (c: [number, number, number], k: number): RGBA => [
  Math.round(c[0] * k),
  Math.round(c[1] * k),
  Math.round(c[2] * k),
  255,
]

export function drawFake(h: ArtHints, width: number, height: number, seed: number): Raster {
  const img = createRaster(width, height)
  const d = defectsFor(h.fake?.defects, h)
  const r = rng(seed ^ seedOf(`${h.moveId ?? 'ref'}:${h.frame ?? 0}`))
  let pal = {
    main: hexToRgb(h.palette.main),
    alt: hexToRgb(h.palette.alt),
    skin: hexToRgb(h.palette.skin),
    trim: hexToRgb(h.palette.trim),
  }
  if (d.offPalette)
    pal = {
      main: [255 - pal.main[0], 255 - pal.main[1], 255 - pal.main[2]],
      alt: [255 - pal.alt[0], 255 - pal.alt[1], 255 - pal.alt[2]],
      skin: [40, 220, 60],
      trim: pal.trim,
    }
  const amounts =
    h.kind === 'reference' || d.wrongPose
      ? { strike: 0, windup: 0 }
      : phaseAmounts(h.phase ?? 'startup', h.u ?? 0, h.hasHit ?? true)
  const pose = poseOf({
    plan: h.plan,
    strike: amounts.strike,
    windup: amounts.windup,
    region: h.region ?? 'forward',
    limb: fakeLimb(h.button ?? 'light'),
    variant: fakeVariant(h.moveId ?? 'ref'),
  })
  const scale = (h.scale ?? 1) * (d.scaleDrift ? 0.76 : 1)
  // a little framing jitter, as a real model never centres twice the same way
  const u = ((0.5 * height) / 100) * scale
  const fx = width * (0.42 + (r() - 0.5) * 0.03),
    fy = height * (0.86 + (r() - 0.5) * 0.015) - (d.floorDrift ? height * 0.09 : 0)
  // pop: the figure lying on its side (rotated a quarter turn), same size, still on the floor
  const map = (x: number, y: number): [number, number] =>
    d.pop ? [fx + (y - 40) * u, fy - (30 - x) * u] : [fx + x * u, fy - y * u]
  if (d.backgroundBox) fillRect(img, fx - 45 * u, fy - 112 * u, fx + 75 * u, fy + 4 * u, [38, 30, 52, 255])
  const outline = shade(pal.main, 0.3)
  const draw = (parts: Part[], grow: number, colour: (p: Part) => RGBA) => {
    for (const p of parts) {
      const [x0, y0] = map(p.x0, p.y0),
        [x1, y1] = map(p.x1, p.y1)
      fillCapsule(img, x0, y0, x1, y1, p.r0 * u + grow, colour(p), p.r1 * u + grow)
    }
  }
  draw(pose.parts, 1.2, () => outline)
  draw(pose.parts, 0, (p) => [...pal[p.color], 255] as RGBA)
  if (h.effect && h.kind === 'frame' && (h.phase === 'active' || h.phase === 'recovery')) {
    // the declared projectile: a separate piece in front of the body
    const px = 78 + (h.phase === 'recovery' ? 22 * (h.u ?? 0) : 0)
    const [cx, cy] = map(px, 58)
    fillCapsule(img, cx, cy, cx + 6 * u, cy, 6.5 * u + 1.2, outline)
    fillCapsule(img, cx, cy, cx + 6 * u, cy, 6.5 * u, [...pal.trim, 255] as RGBA)
  }
  if (d.looseBlob) {
    const [cx, cy] = map(-34, 96)
    fillCapsule(img, cx, cy, cx + 4 * u, cy - 3 * u, 6 * u, [...pal.trim, 255] as RGBA)
  }
  return img
}
