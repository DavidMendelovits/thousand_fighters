// Faro, the Drowned Keeper, drawn entirely with Canvas 2D paths. No image files.
//
// How it is built:
// - FARO below is the whole character as data: palette, proportions, the draw order of parts, and every move as
//   keyframes of named joint angles. A text model could write or edit this object; the renderer never changes.
// - A part is a component ("lantern", "coat", "chain"...). Components are code, written once and reused by any
//   fighter that wants them. Their params come from the spec.
// - The coat hem and the anchor chain are verlet ropes, so they swing and trail without being animated by hand.
// - Hurtboxes are the capsules the limbs are drawn from. The hitbox is the striking part's capsule, or the anchor /
//   beam shape. Art and collision cannot drift because they are the same numbers.
import { add, circle, clamp, ease, len, lerp, mix, mul, newRope, rad, rope, shade, sub, type Capsule, type Ease, type Pt, type V } from './geom'
import type { CodeFighter, Layers, MoveInfo } from './types'

export const FLOOR = 452
const INK = '#14121c'

type Pose = { lean: number; aFu: number; aFl: number; aBu: number; aBl: number; lFu: number; lFl: number; lBu: number; lBl: number; head: number; dx: number; dy: number }
type Key = { t: number; p: Partial<Pose>; e?: Ease }
type MoveSpec = MoveInfo & { keys: Key[]; strike?: { part: 'fistF' | 'fistB' | 'footF'; r: number } }

// ---------------------------------------------------------------------------------------------------------------
// The character, as data. Frame data (su/ac/rc) is copied from fighters/faro.json and the kit's Jab.
export const FARO = {
  name: 'Faro',
  palette: { coat: '#1f5a5e', trousers: '#2b3a30', boots: '#5c3f27', skin: '#9fb3b8', trim: '#ffcf5a', brass: '#9a7434', steel: '#8d9aa0', belt: '#5b3a22' },
  body: { height: 1.14, bulk: 1.08, arms: 1.2, legs: 1.04, coat: 1.0 },
  parts: ['chain', 'arm:back', 'leg:back', 'coat:skirt', 'leg:front', 'coat:torso', 'belt', 'capelet', 'head:lantern', 'arm:front'],
  base: { lean: 8, aFu: 55, aFl: 145, aBu: 12, aBl: 30, lFu: 24, lFl: -6, lBu: -22, lBl: -24, head: 0, dx: 0, dy: 0 } as Pose,
  moves: [
    { id: 'idle', name: 'Idle', input: '', su: 0, ac: 0, rc: 0, loop: true, keys: [] },
    { id: 'walk', name: 'Walk', input: '→ / ←', su: 0, ac: 0, rc: 0, loop: true, keys: [] },
    { id: 'jab', name: 'Jab', input: 'LP', su: 4, ac: 3, rc: 7, strike: { part: 'fistF', r: 11 }, keys: [
      { t: 0, p: {} }, { t: 3, p: { aFu: 35, aFl: 160, lean: 6 }, e: 'out' }, { t: 4, p: { aFu: 90, aFl: 90, lean: 16, dx: 6, aBu: 0 }, e: 'snap' },
      { t: 7, p: { aFu: 90, aFl: 90, lean: 16, dx: 6, aBu: 0 } }, { t: 14, p: {}, e: 'io' }] },
    { id: 'anchor', name: 'Anchor Line', input: '← → HP', su: 14, ac: 1, rc: 30, keys: [
      { t: 0, p: {} }, { t: 10, p: { lean: -14, aBu: -80, aBl: -120, aFu: 70, aFl: 110, lFu: 30, lBu: -30, dx: -6 }, e: 'out' },
      { t: 14, p: { lean: 26, aBu: 100, aBl: 95, aFu: 20, aFl: 60, lFu: 42, lFl: 4, lBu: -34, lBl: -40, dx: 12 }, e: 'snap' },
      { t: 30, p: { lean: 22, aBu: 92, aBl: 88, aFu: 25, aFl: 70, lFu: 40, lFl: 2, lBu: -32, lBl: -36, dx: 10 } }, { t: 45, p: {}, e: 'io' }] },
    { id: 'beam', name: 'Lighthouse Beam', input: '↓ → HK', su: 9, ac: 1, rc: 30, keys: [
      { t: 0, p: {} }, { t: 8, p: { lean: -12, head: -18, aFu: -20, aFl: -10, aBu: -30, aBl: -30, lFu: 34, lBu: -34, dy: -6 }, e: 'out' },
      { t: 9, p: { lean: 18, head: 14, aFu: -30, aFl: -20, aBu: -40, aBl: -40, lFu: 38, lBu: -38, lBl: -36, dx: 4 }, e: 'snap' },
      { t: 28, p: { lean: 16, head: 10, aFu: -26, aFl: -16, aBu: -36, aBl: -36, lFu: 36, lBu: -36, lBl: -34, dx: 4 } }, { t: 40, p: {}, e: 'io' }] },
  ] as MoveSpec[],
}
type Spec = typeof FARO

// ---------------------------------------------------------------------------------------------------------------
// Skeleton. Angles: 0 = down, 90 = forward, 180 = up (the game's kit uses the same convention).
type J = Record<'hip' | 'sh' | 'shF' | 'shB' | 'neck' | 'head' | 'elF' | 'fiF' | 'elB' | 'fiB' | 'knF' | 'anF' | 'knB' | 'anB', V> & { R: number; u: V; n: V }

function fk(p: Pose, b: Spec['body']): J {
  const s = b.height, T = 62 * s, NK = 8 * s, R = 17 * s, UA = 29 * s * b.arms, FA = 27 * s * b.arms, TH = 46 * s * b.legs, SH = 44 * s * b.legs
  const D = (deg: number): V => [Math.sin(rad(deg)), -Math.cos(rad(deg))] // local: x forward, y up
  const at = (o: V, deg: number, l: number): V => add(o, mul(D(deg), l))
  const legs = (hip: V) => { const knF = at(hip, p.lFu, TH), knB = at(hip, p.lBu, TH); return { knF, knB, anF: at(knF, p.lFl, SH), anB: at(knB, p.lBl, SH) } }
  const l0 = legs([0, 0]), lift = 9 * s - Math.min(l0.anF[1], l0.anB[1])
  const hip: V = [p.dx, lift + p.dy], L = legs(hip)
  const u = D(180 - p.lean), n: V = [u[1], -u[0]]
  const sh = at(hip, 180 - p.lean, T), neck = at(sh, 180 - p.lean - p.head * 0.5, NK), head = at(neck, 180 - p.lean - p.head, R * 1.15)
  const shF = add(sh, mul(n, 6 * s * b.bulk)), shB = add(sh, mul(n, -8 * s * b.bulk))
  const elF = at(shF, p.aFu, UA), elB = at(shB, p.aBu, UA)
  return { hip, sh, shF, shB, neck, head, elF, fiF: at(elF, p.aFl, FA), elB, fiB: at(elB, p.aBl, FA), ...L, R, u, n }
}

const poseAt = (m: MoveSpec, t: number, base: Pose): Pose => {
  const full = (k: Key) => ({ ...base, ...k.p })
  const ks = m.keys
  if (!ks.length) return { ...base }
  if (t <= ks[0].t) return full(ks[0])
  for (let i = 1; i < ks.length; i++) if (t <= ks[i].t) {
    const a = full(ks[i - 1]), b = full(ks[i]), u = ease[ks[i].e ?? 'io']((t - ks[i - 1].t) / (ks[i].t - ks[i - 1].t || 1))
    return Object.fromEntries(Object.keys(a).map(k => [k, lerp(a[k as keyof Pose], b[k as keyof Pose], u)])) as Pose
  }
  return full(ks[ks.length - 1])
}

// ---------------------------------------------------------------------------------------------------------------
// Drawing helpers
type Ctx = CanvasRenderingContext2D
/** A tapered capsule with cylindrical shading across it. The basic brush for every limb. */
function cap(c: Ctx, a: V, b: V, ra: number, rb: number, col: string, light = 1) {
  const d = sub(b, a), l = len(d) || 1, nx = -d[1] / l, ny = d[0] / l, ang = Math.atan2(d[1], d[0])
  c.beginPath()
  c.arc(b[0], b[1], rb, ang - Math.PI / 2, ang + Math.PI / 2)
  c.arc(a[0], a[1], ra, ang + Math.PI / 2, ang + Math.PI * 1.5)
  c.closePath()
  const m = mul(add(a, b), 0.5), r = Math.max(ra, rb)
  const g = c.createLinearGradient(m[0] - nx * r, m[1] - ny * r, m[0] + nx * r, m[1] + ny * r)
  g.addColorStop(0, shade(col, 1.25 * light)); g.addColorStop(0.45, shade(col, light)); g.addColorStop(1, shade(col, 0.55 * light))
  c.fillStyle = g; c.fill(); c.strokeStyle = INK; c.lineWidth = 2.4; c.stroke()
}
/** Closed shape through points with rounded corners (quadratic curves through edge midpoints). */
function blob(c: Ctx, pts: V[], fill: string | CanvasGradient, stroke = true) {
  c.beginPath()
  const m = (i: number) => mul(add(pts[i % pts.length], pts[(i + 1) % pts.length]), 0.5)
  c.moveTo(...m(0))
  for (let i = 1; i <= pts.length; i++) c.quadraticCurveTo(...pts[i % pts.length], ...m(i))
  c.closePath(); c.fillStyle = fill; c.fill()
  if (stroke) { c.strokeStyle = INK; c.lineWidth = 2.4; c.stroke() }
}
const dot = (c: Ctx, p: V, r: number, col: string, ink = true) => { c.beginPath(); c.arc(p[0], p[1], r, 0, 7); c.fillStyle = col; c.fill(); if (ink) { c.strokeStyle = INK; c.lineWidth = 2; c.stroke() } }

// ---------------------------------------------------------------------------------------------------------------
export class Faro implements CodeFighter {
  readonly name = 'Faro'
  spec_: Spec = structuredClone(FARO)
  get moves() { return this.spec_.moves }
  x = 640; face: 1 | -1 = -1
  private m: MoveSpec = FARO.moves[0]
  private t = 0
  private clock = 0
  private walkPh = 0
  private walkV = -1.3
  private homeX = 640
  private pose: Pose = { ...FARO.base }
  private j: J = fk(FARO.base, FARO.body)
  private skirt: Pt[][] = []
  private chain: Pt[] = []
  // anchor projectile: 'hang' on the hand, 'out' flying, 'back' reeling in
  private anc = { st: 'hang' as 'hang' | 'out' | 'back', p: [0, 0] as V, t: 0, hit: false }
  private beam = { on: 0, len: 0, hit: false }
  private struckT = 0
  private flicker = 1
  private strikeLanded = false

  constructor() { this.reset() }
  private reset() {
    this.j = fk(this.pose, this.spec_.body)
    const s = this.spec_.body.height
    this.skirt = this.waist().map(w => newRope(w, 4, [0, 25 * s * this.spec_.body.coat]))
    this.chain = newRope(this.S(this.j.fiB), 18, [0, 3 * s])
    this.anc.st = 'hang'
  }
  /** local (x forward, y up) to stage */
  private S = (q: V): V => [this.x + this.face * q[0], FLOOR - q[1]]

  play(id: string) {
    const m = this.spec_.moves.find(k => k.id === id); if (!m) return
    if (!m.loop && (this.busy() || this.anc.st !== 'hang')) return
    if (m.id === 'walk' && this.m.id !== 'walk') { this.homeX = this.x }
    this.m = m; this.t = 0; this.strikeLanded = false
  }
  busy() { return !this.m.loop && this.t < this.m.su + this.m.ac + this.m.rc }
  state() { return { move: this.m as MoveInfo, t: this.t } }

  tick() {
    this.clock++; this.t++
    const m = this.m, sp = this.spec_
    if (!m.loop && this.t >= m.su + m.ac + m.rc && this.anc.st === 'hang') { this.m = sp.moves[0]; this.t = 0 }
    // pose
    let p: Pose
    const breathe = Math.sin(this.clock * 0.055)
    if (this.m.id === 'walk') {
      this.x += this.walkV
      if (Math.abs(this.x - this.homeX) > 70) this.walkV = -this.walkV
      this.walkPh += this.walkV * 0.075 * -this.face
      const a = Math.sin(this.walkPh), c = Math.cos(this.walkPh)
      p = { ...sp.base, lean: 12, lFu: 6 + 30 * a, lFl: 6 + 30 * a - 22 * Math.max(0, c), lBu: 6 - 30 * a, lBl: 6 - 30 * a - 22 * Math.max(0, -c), aBu: 12 - 16 * a, aBl: 30 - 16 * a, aFu: 55 + 8 * a, dy: 3 * Math.abs(c) }
    } else {
      p = poseAt(this.m, this.t, sp.base)
      const calm = this.m.loop ? 1 : 0.25
      p.lean += breathe * 2 * calm; p.aFu += breathe * 3 * calm; p.aFl += breathe * 4 * calm; p.dy -= (breathe + 1) * 1.2 * calm
    }
    if (this.struckT > 0) { this.struckT--; const k = this.struckT / 14; p = { ...p, lean: p.lean - 18 * k, head: p.head - 14 * k, dx: p.dx - 6 * k } }
    this.pose = p
    this.j = fk(p, sp.body)
    const s = sp.body.height
    this.flicker = 0.88 + 0.12 * Math.sin(this.clock * 0.31) * Math.sin(this.clock * 0.13 + 1)

    // coat hem: verlet ropes pinned at the waist, pushed out of the legs
    const legsCaps = this.legCaps()
    this.waist().forEach((w, i) => {
      rope(this.skirt[i], 25 * s * sp.body.coat, w, null, 0.55, 6, 0.93)
      for (const q of this.skirt[i]) for (const L of legsCaps) push(q, L, 1.5)
    })

    // anchor line
    const hand = this.S(this.j.fiB), A = this.anc
    if (this.m.id === 'anchor' && this.t === this.m.su && A.st === 'hang') { A.st = 'out'; A.t = 0; A.hit = false; A.p = [...hand] }
    if (A.st === 'out') { A.t++; A.p = [A.p[0] + this.face * 13, A.p[1] + 0.15]; if (A.t > 20 || A.hit) A.st = 'back' }
    if (A.st === 'back') {
      const d = sub(hand, A.p), l = len(d)
      if (l < 18) { A.st = 'hang' } else A.p = add(A.p, mul(d, Math.min(1, 17 / l)))
    }
    if (A.st === 'hang') rope(this.chain, 2.8 * s, hand, null, 0.6, 8, 0.95)
    else {
      const l = len(sub(A.p, hand))
      rope(this.chain, Math.max(2.8 * s, l / (this.chain.length - 1) * 1.02), hand, A.p, 0.3, 8, 0.9)
    }

    // lighthouse beam
    const B = this.beam
    if (this.m.id === 'beam') {
      if (this.t === this.m.su) { B.on = 1; B.len = 0; B.hit = false }
      if (this.t < this.m.su) this.flicker += (this.t / this.m.su) * 0.6
    }
    if (B.on > 0) { B.len = Math.min(440 * s, B.len + 120 * s); B.on = Math.max(0, B.on - 1 / 26) }
  }

  private waist(): V[] {
    const j = this.j, b = this.spec_.body, s = b.height, w = 20 * s * b.bulk
    const top = add(j.hip, mul(j.u, 6 * s))
    return [-1, -0.5, 0, 0.5, 0.95].map(k => this.S(add(top, mul(j.n, k * w))))
  }
  private legCaps(): Capsule[] {
    const j = this.j, s = this.spec_.body.height
    return [[j.hip, j.knF, 'thighF'], [j.knF, j.anF, 'shinF'], [j.hip, j.knB, 'thighB'], [j.knB, j.anB, 'shinB']].map(([a, b, tag]) => ({ a: this.S(a as V), b: this.S(b as V), r: 9.5 * s, tag: tag as string }))
  }

  hurt(): Capsule[] {
    const j = this.j, b = this.spec_.body, s = b.height, S = this.S
    return [
      { a: S(j.hip), b: S(j.sh), r: 20 * s * b.bulk, tag: 'torso' },
      circle(S(j.head), j.R * 1.25, 'head'),
      { a: S(j.shF), b: S(j.elF), r: 8.5 * s, tag: 'armF' }, { a: S(j.elF), b: S(j.fiF), r: 8 * s, tag: 'foreF' },
      { a: S(j.shB), b: S(j.elB), r: 8.5 * s, tag: 'armB' }, { a: S(j.elB), b: S(j.fiB), r: 8 * s, tag: 'foreB' },
      ...this.legCaps(),
    ]
  }
  hit(): Capsule[] {
    const out: Capsule[] = [], m = this.m, s = this.spec_.body.height
    if (m.strike && !this.strikeLanded && this.t >= m.su && this.t < m.su + m.ac) out.push({ a: this.S(this.j.elF), b: this.S(this.j.fiF), r: m.strike.r * s, tag: 'jab' })
    const A = this.anc
    if (A.st === 'out' && !A.hit) out.push(circle(add(A.p, [this.face * 10 * s, 12 * s]), 15 * s, 'anchor'))
    const B = this.beam
    if (B.on > 0.62 && !B.hit) { const o = this.beamOrigin(); out.push({ a: o, b: add(o, [this.face * B.len * 0.92, 0]), r: this.j.R * 1.6, tag: 'beam' }) }
    return out
  }
  landed(tag: string) {
    if (tag === 'jab') this.strikeLanded = true
    if (tag === 'anchor') this.anc.hit = true
    if (tag === 'beam') this.beam.hit = true
  }
  struck(_at: V) { this.struckT = 14 }
  private beamOrigin = (): V => this.S(add(this.j.head, [this.j.R * 0.9, 0]))

  remix(rng: () => number) {
    const pick = <T,>(a: T[]) => a[Math.floor(rng() * a.length)]
    const coats = ['#1f5a5e', '#5a1f2e', '#2e3b66', '#4a4a24', '#3b2a55', '#1d1d24', '#6b3a1c']
    const lights = ['#ffcf5a', '#7fe0ff', '#ff7a5a', '#b6ff7a', '#e7a6ff', '#ffffff']
    const sp = this.spec_
    sp.palette.coat = pick(coats); sp.palette.trim = pick(lights); sp.palette.trousers = mix(pick(coats), '#222222', 0.5)
    sp.palette.skin = pick(['#9fb3b8', '#c7a07a', '#7d8a6a', '#b9a3c9', '#e0c3a0'])
    sp.body = { height: 0.92 + rng() * 0.32, bulk: 0.85 + rng() * 0.5, arms: 0.9 + rng() * 0.45, legs: 0.85 + rng() * 0.35, coat: 0.55 + rng() * 0.7 }
    this.reset()
  }
  spec() { return this.spec_ }

  // ---------------------------------------------------------------------------------------------------------------
  draw(L: Layers) {
    const c = L.body, sp = this.spec_, P = sp.palette, j = this.j, b = sp.body, s = b.height, S = this.S
    const shake: V = this.struckT > 0 ? [(Math.random() - 0.5) * 6 * (this.struckT / 14), 0] : [0, 0]
    c.save(); c.translate(...shake); c.lineCap = c.lineJoin = 'round'
    for (const part of sp.parts) {
      const [kind, which] = part.split(':')
      if (kind === 'chain') this.drawChain(c)
      if (kind === 'arm') this.drawArm(c, which === 'front')
      if (kind === 'leg') this.drawLeg(c, which === 'front')
      if (part === 'coat:skirt') this.drawSkirt(c)
      if (part === 'coat:torso') {
        const hw = 20 * s * b.bulk, sw = 23 * s * b.bulk
        const pts: V[] = [add(j.hip, mul(j.n, -hw)), add(add(j.sh, mul(j.n, -sw)), mul(j.u, -14 * s)), add(j.sh, mul(j.n, -sw * 0.8)), add(j.neck, mul(j.n, -4 * s)),
          add(j.neck, mul(j.n, 6 * s)), add(j.sh, mul(j.n, sw * 0.85)), add(add(j.sh, mul(j.n, sw)), mul(j.u, -20 * s)), add(j.hip, mul(j.n, hw * 0.9))].map(S)
        const a = S(add(j.sh, mul(j.n, -sw))), z = S(add(j.sh, mul(j.n, sw)))
        const g = c.createLinearGradient(...a, ...z); g.addColorStop(0, shade(P.coat, 0.55)); g.addColorStop(0.6, P.coat); g.addColorStop(1, shade(P.coat, 1.3))
        blob(c, pts, g)
        // buttons down the front
        for (let i = 0; i < 4; i++) dot(c, S(add(add(j.hip, mul(j.u, (18 + i * 11) * s)), mul(j.n, hw * 0.55))), 2.1 * s, P.brass, false)
      }
      if (kind === 'belt') {
        const hw = 21 * s * b.bulk, y = add(j.hip, mul(j.u, 10 * s))
        const a = S(add(y, mul(j.n, -hw))), z = S(add(y, mul(j.n, hw * 0.95)))
        c.beginPath(); c.moveTo(...a); c.lineTo(...z); c.strokeStyle = INK; c.lineWidth = 9 * s; c.stroke(); c.strokeStyle = P.belt; c.lineWidth = 6 * s; c.stroke()
        const bk = S(add(y, mul(j.n, hw * 0.45))); c.fillStyle = P.brass; c.strokeStyle = INK; c.lineWidth = 1.6
        c.fillRect(bk[0] - 4 * s, bk[1] - 4 * s, 8 * s, 8 * s); c.strokeRect(bk[0] - 4 * s, bk[1] - 4 * s, 8 * s, 8 * s)
      }
      if (kind === 'capelet') {
        const w = 27 * s * b.bulk
        const pts: V[] = [add(j.neck, mul(j.n, -7 * s)), add(add(j.sh, mul(j.n, -w)), mul(j.u, -10 * s)), add(add(j.sh, mul(j.n, -w * 0.7)), mul(j.u, -24 * s)),
          add(j.sh, mul(j.u, -26 * s)), add(add(j.sh, mul(j.n, w * 0.8)), mul(j.u, -22 * s)), add(add(j.sh, mul(j.n, w * 0.95)), mul(j.u, -6 * s)), add(j.neck, mul(j.n, 8 * s))].map(S)
        const top = S(j.neck), bot = S(add(j.sh, mul(j.u, -26 * s)))
        const g = c.createLinearGradient(...top, ...bot); g.addColorStop(0, shade(P.coat, 1.35)); g.addColorStop(1, shade(P.coat, 0.75))
        blob(c, pts, g)
      }
      if (part === 'head:lantern') this.drawLantern(c)
    }
    // the lamp lights the body: paint warm light over what is already on this layer only
    c.globalCompositeOperation = 'source-atop'
    const h = S(j.head), lg = c.createRadialGradient(...h, 4, ...h, 120 * s)
    lg.addColorStop(0, hexA(P.trim, 0.42 * this.flicker)); lg.addColorStop(1, hexA(P.trim, 0))
    c.fillStyle = lg; c.fillRect(h[0] - 140 * s, h[1] - 140 * s, 280 * s, 280 * s)
    if (this.struckT > 0) { c.fillStyle = `rgba(255,255,255,${(this.struckT / 14) * 0.7})`; c.fillRect(h[0] - 200, h[1] - 100, 400, 400) }
    c.globalCompositeOperation = 'source-over'
    c.restore()
    this.drawLight(L.fx, shake)
  }

  private drawArm(c: Ctx, front: boolean) {
    const P = this.spec_.palette, j = this.j, b = this.spec_.body, s = b.height, S = this.S, k = front ? 1 : 0.68
    const sh = S(front ? j.shF : j.shB), el = S(front ? j.elF : j.elB), fi = S(front ? j.fiF : j.fiB)
    cap(c, sh, el, 9.5 * s * b.bulk, 8.5 * s * b.bulk, P.coat, k)
    cap(c, el, fi, 8.5 * s * b.bulk, 8 * s * b.bulk, P.coat, k)
    if (!front) { // chain wrapped around the back forearm
      for (let i = 1; i <= 3; i++) { const q: V = [lerp(el[0], fi[0], 0.2 + i * 0.2), lerp(el[1], fi[1], 0.2 + i * 0.2)]; link(c, q, Math.atan2(fi[1] - el[1], fi[0] - el[0]) + Math.PI / 2, 10 * s, 3.4 * s, shade(P.steel, k)) }
    }
    const cuff: V = [lerp(el[0], fi[0], 0.82), lerp(el[1], fi[1], 0.82)]
    cap(c, cuff, fi, 8.6 * s * b.bulk, 8.6 * s * b.bulk, shade(P.coat, 0.8 * k))
    const d = sub(fi, el), l = len(d) || 1, f = add(fi, mul(d, (5 * s) / l))
    dot(c, f, 7.8 * s, shade(P.skin, k))
    c.beginPath(); c.arc(f[0], f[1], 5 * s, Math.atan2(d[1], d[0]) - 1, Math.atan2(d[1], d[0]) + 1); c.strokeStyle = shade(P.skin, 0.55 * k); c.lineWidth = 1.5; c.stroke()
  }
  private drawLeg(c: Ctx, front: boolean) {
    const P = this.spec_.palette, j = this.j, s = this.spec_.body.height, S = this.S, k = front ? 1 : 0.68
    const hip = S(j.hip), kn = S(front ? j.knF : j.knB), an = S(front ? j.anF : j.anB)
    cap(c, hip, kn, 11 * s, 9 * s, P.trousers, k)
    cap(c, kn, an, 9 * s, 8 * s, P.trousers, k)
    const top: V = [lerp(kn[0], an[0], 0.45), lerp(kn[1], an[1], 0.45)]
    cap(c, top, an, 9.5 * s, 9 * s, P.boots, k)
    const toe: V = [an[0] + this.face * 17 * s, an[1] + 6 * s], heel: V = [an[0] - this.face * 9 * s, an[1] + 8 * s]
    blob(c, [[an[0] - this.face * 8 * s, an[1] - 6 * s], [an[0] + this.face * 6 * s, an[1] - 4 * s], toe, [toe[0], toe[1] + 4 * s], [heel[0], heel[1] + 2 * s], heel], shade(P.boots, k * 0.9))
  }
  private drawSkirt(c: Ctx) {
    const P = this.spec_.palette, sk = this.skirt, s = this.spec_.body.height
    const pts: V[] = []
    sk[0].forEach(q => pts.push(q.p))
    for (let i = 0; i < sk.length; i++) {
      const bot = sk[i][sk[i].length - 1].p
      pts.push(bot)
      if (i < sk.length - 1) { const nx = sk[i + 1][sk[i + 1].length - 1].p; pts.push([lerp(bot[0], nx[0], 0.5), lerp(bot[1], nx[1], 0.5) - (i % 2 ? 9 : 4) * s]) }
    }
    for (let i = sk[sk.length - 1].length - 1; i >= 0; i--) pts.push(sk[sk.length - 1][i].p)
    const top = sk[2][0].p, bot = sk[2][sk[2].length - 1].p
    const g = c.createLinearGradient(...top, ...bot); g.addColorStop(0, shade(P.coat, 0.95)); g.addColorStop(1, shade(P.coat, 0.6))
    c.beginPath(); c.moveTo(...pts[0]); for (const q of pts.slice(1)) c.lineTo(...q); c.closePath()
    c.fillStyle = g; c.fill(); c.strokeStyle = INK; c.lineWidth = 2.4; c.stroke()
    // a few fold lines follow the ropes
    c.strokeStyle = shade(P.coat, 0.45); c.lineWidth = 1.6
    for (const i of [1, 3]) { c.beginPath(); sk[i].forEach((q, n) => (n ? c.lineTo(...q.p) : c.moveTo(...q.p))); c.stroke() }
  }
  private drawLantern(c: Ctx) {
    const P = this.spec_.palette, j = this.j, S = this.S, R = j.R, h = S(j.head), nk = S(j.neck)
    c.save(); c.translate(...h); c.rotate(Math.atan2(h[0] - nk[0], nk[1] - h[1]))
    // collar
    c.beginPath(); c.roundRect(-R * 0.75, R * 0.85, R * 1.5, R * 0.5, 4); c.fillStyle = shade(P.coat, 0.7); c.fill(); c.strokeStyle = INK; c.lineWidth = 2.4; c.stroke()
    // brass base band
    c.beginPath(); c.roundRect(-R * 1.02, R * 0.72, R * 2.04, R * 0.34, 3); c.fillStyle = P.brass; c.fill(); c.stroke()
    // glass with the flame light
    const f = this.flicker, g = c.createRadialGradient(0, R * 0.15, 1, 0, R * 0.1, R * 1.25 * f)
    g.addColorStop(0, '#fffbe8'); g.addColorStop(0.35, shade(P.trim, 1.15)); g.addColorStop(1, shade(P.trim, 0.5))
    c.beginPath(); c.roundRect(-R * 0.88, -R * 0.95, R * 1.76, R * 1.7, R * 0.25); c.fillStyle = g; c.fill(); c.stroke()
    // flame
    c.beginPath(); c.moveTo(0, R * 0.45); c.quadraticCurveTo(R * 0.32, R * 0.05, 0, -R * 0.45 * f); c.quadraticCurveTo(-R * 0.32, R * 0.05, 0, R * 0.45); c.fillStyle = '#ffffff'; c.fill()
    // cage bars
    c.strokeStyle = shade(P.brass, 0.6); c.lineWidth = 2
    for (const x of [-0.45, 0, 0.45]) { c.beginPath(); c.moveTo(x * R, -R * 0.95); c.lineTo(x * R, R * 0.75); c.stroke() }
    c.beginPath(); c.moveTo(-R * 0.88, -R * 0.1); c.lineTo(R * 0.88, -R * 0.1); c.stroke()
    // cap, knob, ring
    const cg = c.createLinearGradient(-R, 0, R, 0); cg.addColorStop(0, shade(P.brass, 0.6)); cg.addColorStop(0.5, shade(P.brass, 1.3)); cg.addColorStop(1, shade(P.brass, 0.6))
    blob(c, [[-R * 1.12, -R * 0.92], [-R * 0.55, -R * 1.5], [R * 0.55, -R * 1.5], [R * 1.12, -R * 0.92]], cg)
    dot(c, [0, -R * 1.62], R * 0.17, P.brass)
    c.beginPath(); c.arc(0, -R * 1.95, R * 0.27, 0, 7); c.strokeStyle = INK; c.lineWidth = 4.5; c.stroke(); c.strokeStyle = P.brass; c.lineWidth = 2; c.stroke()
    c.restore()
  }
  private drawChain(c: Ctx) {
    const P = this.spec_.palette, s = this.spec_.body.height, pts = this.chain.map(q => q.p)
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], m: V = mul(add(a, b), 0.5), ang = Math.atan2(b[1] - a[1], b[0] - a[0])
      link(c, m, ang, Math.max(5.5 * s, len(sub(b, a)) * 1.25), i % 2 ? 3.6 * s : 1.6 * s, P.steel)
    }
    // anchor at the end, pointing along the last link
    const e = pts[pts.length - 1], d = sub(e, pts[pts.length - 4]), ang = Math.atan2(d[1], d[0]) - Math.PI / 2
    c.save(); c.translate(...e); c.rotate(ang); c.scale(s, s)
    const stroke = (fn: () => void) => { c.beginPath(); fn(); c.strokeStyle = INK; c.lineWidth = 7; c.stroke(); c.strokeStyle = P.steel; c.lineWidth = 4; c.stroke() }
    stroke(() => { c.arc(0, 4, 4, 0, 7) })
    stroke(() => { c.moveTo(0, 8); c.lineTo(0, 32) })
    stroke(() => { c.moveTo(-8, 13); c.lineTo(8, 13) })
    stroke(() => { c.moveTo(-14, 20); c.quadraticCurveTo(-10, 34, 0, 33); c.quadraticCurveTo(10, 34, 14, 20) })
    for (const sx of [-1, 1]) blob(c, [[sx * 14, 22], [sx * 19, 14], [sx * 10, 18]], P.steel)
    c.restore()
  }
  private drawLight(c: Ctx, shake: V) {
    const P = this.spec_.palette, j = this.j, s = this.spec_.body.height, h = add(this.S(j.head), shake), f = this.flicker
    const g = c.createRadialGradient(...h, 2, ...h, 95 * s * f)
    g.addColorStop(0, hexA(P.trim, 0.75)); g.addColorStop(0.3, hexA(P.trim, 0.25)); g.addColorStop(1, hexA(P.trim, 0))
    c.fillStyle = g; c.fillRect(h[0] - 120 * s, h[1] - 120 * s, 240 * s, 240 * s)
    // pool of light on the floor
    c.save(); c.translate(h[0], FLOOR); c.scale(1, 0.18)
    const pg = c.createRadialGradient(0, 0, 0, 0, 0, 110 * s); pg.addColorStop(0, hexA(P.trim, 0.28 * f)); pg.addColorStop(1, hexA(P.trim, 0))
    c.fillStyle = pg; c.fillRect(-120 * s, -120 * s, 240 * s, 240 * s); c.restore()
    const B = this.beam
    if (B.on > 0) {
      const o = this.beamOrigin(), R = j.R, e: V = [o[0] + this.face * B.len, o[1]]
      const bg = c.createLinearGradient(...o, ...e); bg.addColorStop(0, hexA('#fff6d0', 0.95 * B.on)); bg.addColorStop(0.5, hexA(P.trim, 0.55 * B.on)); bg.addColorStop(1, hexA(P.trim, 0))
      c.beginPath(); c.moveTo(o[0], o[1] - R * 0.7); c.lineTo(e[0], e[1] - R * 2.6); c.lineTo(e[0], e[1] + R * 2.6); c.lineTo(o[0], o[1] + R * 0.7); c.closePath(); c.fillStyle = bg; c.fill()
      c.beginPath(); c.moveTo(...o); c.lineTo(e[0], e[1]); c.strokeStyle = hexA('#ffffff', 0.8 * B.on); c.lineWidth = R * 0.5; c.stroke()
    }
  }
}

/** One chain link: an outlined ellipse. */
function link(c: Ctx, m: V, ang: number, l: number, w: number, col: string) {
  c.save(); c.translate(...m); c.rotate(ang)
  c.beginPath(); c.ellipse(0, 0, l / 2, w, 0, 0, 7); c.strokeStyle = INK; c.lineWidth = 4.2; c.stroke(); c.strokeStyle = col; c.lineWidth = 2; c.stroke()
  c.restore()
}
const hexA = (hex: string, a: number) => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); return `rgba(${r},${g},${b},${clamp(a, 0, 1)})` }
/** Push a rope point out of a capsule. */
function push(q: Pt, L: Capsule, pad: number) {
  const ab = sub(L.b, L.a), t = clamp(((q.p[0] - L.a[0]) * ab[0] + (q.p[1] - L.a[1]) * ab[1]) / (ab[0] * ab[0] + ab[1] * ab[1] || 1), 0, 1)
  const cp = add(L.a, mul(ab, t)), d = sub(q.p, cp), l = len(d), r = L.r + pad
  if (l < r && l > 0.001) q.p = add(cp, mul(d, r / l))
}
