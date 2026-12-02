// Faro, the Drowned Keeper, drawn entirely with Canvas 2D paths. No image files.
//
// How it is built:
// - FARO below is the whole character as data: palette, proportions, the draw order of parts, and every move as
//   keyframes of named joint angles plus its hit data. A text model could write or edit this object; the renderer
//   never changes.
// - A part is a component ("lantern", "coat", "chain"...). Components are code, written once and reused by any
//   fighter that wants them. Their params come from the spec.
// - The coat hem and the anchor chain are verlet ropes, so they swing and trail without being animated by hand.
// - Hurtboxes are the capsules the limbs are drawn from. The hitbox is the striking limb's capsule, the anchor's
//   flukes or the beam. Art and collision cannot drift because they are the same numbers.
// - Anchor Line hooks with the edge: the anchor flies past the opponent, and on the way back only its two fluke
//   arcs can catch. They are the same curves the anchor is drawn with.
import { Base } from './base'
import { H } from './match'
import { add, circle, clamp, ease, FLOOR, hexA, len, lerp, mix, mul, newRope, rad, rope, shade, sub, type Capsule, type Ease, type Pt, type V } from './geom'
import type { Hit, HitData, Layers, MoveInfo } from './types'

const INK = '#14121c'

type Pose = { lean: number; aFu: number; aFl: number; aBu: number; aBl: number; lFu: number; lFl: number; lBu: number; lBl: number; head: number; dx: number; dy: number }
type Key = { t: number; p: Partial<Pose>; e?: Ease }
type MoveSpec = MoveInfo & { keys: Key[]; strike?: { part: 'fistF' | 'fistB' | 'footF'; r: number }; hit?: HitData; go?: [number, number] }

const BLOCK: Partial<Pose> = { lean: -4, aFu: 125, aFl: 178, aBu: 110, aBl: 170, head: -8, lFu: 30, lBu: -28 }

// ---------------------------------------------------------------------------------------------------------------
// The character, as data. Jab and Anchor Line frame data started from fighters/faro.json.
export const FARO = {
  name: 'Faro',
  palette: { coat: '#1f5a5e', trousers: '#2b3a30', boots: '#5c3f27', skin: '#9fb3b8', trim: '#ffcf5a', brass: '#9a7434', steel: '#8d9aa0', belt: '#5b3a22' },
  body: { height: 1.14, bulk: 1.08, arms: 1.2, legs: 1.04, coat: 1.0 },
  parts: ['chain', 'arm:back', 'leg:back', 'coat:skirt', 'leg:front', 'coat:torso', 'belt', 'capelet', 'head:lantern', 'arm:front'],
  base: { lean: 8, aFu: 55, aFl: 145, aBu: 12, aBl: 30, lFu: 24, lFl: -6, lBu: -22, lBl: -24, head: 0, dx: 0, dy: 0 } as Pose,
  /** Reaction poses the shared hit code blends toward. */
  react: {
    hurt: { lean: -20, head: -16, aFu: 20, aFl: 50, aBu: -20, aBl: 0, dx: -6 },
    tumble: { lean: -45, head: -20, lFu: 60, lFl: 20, lBu: -50, lBl: -70, aFu: 150, aBu: 170 },
    down: { lean: -70, lFu: 95, lFl: 70, lBu: 80, lBl: 40, head: -20, aFu: 160, aBu: 160 },
    block: BLOCK,
  } as Record<string, Partial<Pose>>,
  moves: [
    { id: 'idle', name: 'Idle', input: '', su: 0, ac: 0, rc: 0, loop: true, group: 'Movement', kind: 'move', keys: [] },
    { id: 'walk', name: 'Walk', input: '6 / 4', su: 0, ac: 0, rc: 0, loop: true, group: 'Movement', kind: 'move', keys: [] },
    { id: 'backdash', name: 'Backdash', input: '44', su: 0, ac: 0, rc: 18, group: 'Movement', kind: 'move', go: [-8, 0], keys: [
      { t: 0, p: {} }, { t: 4, p: { lean: -14, lFu: 10, lBu: -40, aFu: 70 }, e: 'out' }, { t: 18, p: {}, e: 'io' }] },
    { id: 'block', name: 'Block', input: 'hold 4', su: 0, ac: 0, rc: 30, group: 'Movement', kind: 'move', keys: [{ t: 0, p: BLOCK }, { t: 30, p: BLOCK }] },
    { id: 'jab', name: 'Jab', input: '5L', su: 4, ac: 3, rc: 7, group: 'Normals', kind: 'normal', role: 'starter', next: ['jab', 'fist'],
      strike: { part: 'fistF', r: 11 }, hit: { dmg: 30, adv: [4, 1], kb: 1.5 }, keys: [
      { t: 0, p: {} }, { t: 3, p: { aFu: 35, aFl: 160, lean: 6 }, e: 'out' }, { t: 4, p: { aFu: 90, aFl: 90, lean: 16, dx: 6, aBu: 0 }, e: 'snap' },
      { t: 7, p: { aFu: 90, aFl: 90, lean: 16, dx: 6, aBu: 0 } }, { t: 14, p: {}, e: 'io' }] },
    { id: 'fist', name: 'Chain Fist', input: '5H', su: 9, ac: 3, rc: 16, group: 'Normals', kind: 'normal', role: 'linker', go: [3, 0],
      strike: { part: 'fistB', r: 14 }, hit: { dmg: 70, adv: [12, -4], kb: 2.5 }, note: 'The chain-wrapped arm. Staggers long enough to throw the anchor.', keys: [
      { t: 0, p: {} }, { t: 6, p: { aBu: -40, aBl: -20, lean: -8, aFu: 70, aFl: 120 }, e: 'out' },
      { t: 9, p: { aBu: 92, aBl: 90, lean: 24, dx: 12, aFu: 25, aFl: 110, lBu: -36 }, e: 'snap' },
      { t: 12, p: { aBu: 92, aBl: 90, lean: 24, dx: 12, aFu: 25, aFl: 110, lBu: -36 } }, { t: 28, p: {}, e: 'io' }] },
    { id: 'anchor', name: 'Anchor Line', input: '5S1', su: 10, ac: 24, rc: 22, group: 'Special 1', kind: 'special', role: 'linker',
      note: 'The anchor flies past and hooks with its flukes on the way back, then reels the opponent in.', keys: [
      { t: 0, p: {} }, { t: 8, p: { lean: -14, aBu: -80, aBl: -120, aFu: 70, aFl: 110, lFu: 30, lBu: -30, dx: -6 }, e: 'out' },
      { t: 10, p: { lean: 26, aBu: 100, aBl: 95, aFu: 20, aFl: 60, lFu: 42, lFl: 4, lBu: -34, lBl: -40, dx: 12 }, e: 'snap' },
      { t: 34, p: { lean: 4, aBu: 70, aBl: 150, aFu: 30, aFl: 80, lFu: 30, lFl: 0, lBu: -30, lBl: -30, dx: -4 } }, { t: 56, p: {}, e: 'io' }] },
    { id: 'beam', name: 'Lighthouse Beam', input: '5S2', su: 9, ac: 10, rc: 24, group: 'Special 2', kind: 'special', role: 'ender',
      hit: { dmg: 90, stun: 30, kb: 7, lift: 5, col: '#ffe9a0' }, keys: [
      { t: 0, p: {} }, { t: 8, p: { lean: -12, head: -18, aFu: -20, aFl: -10, aBu: -30, aBl: -30, lFu: 34, lBu: -34, dy: -6 }, e: 'out' },
      { t: 9, p: { lean: 18, head: 14, aFu: -30, aFl: -20, aBu: -40, aBl: -40, lFu: 38, lBu: -38, lBl: -36, dx: 4 }, e: 'snap' },
      { t: 28, p: { lean: 16, head: 10, aFu: -26, aFl: -16, aBu: -36, aBl: -36, lFu: 36, lBu: -36, lBl: -34, dx: 4 } }, { t: 43, p: {}, e: 'io' }] },
  ] as MoveSpec[],
  strings: [
    { name: "Keeper's Line", input: '5L 5L 5H > 5S1, 5S2', route: ['jab', 'jab', 'fist', 'anchor', 'beam'] },
  ],
  /** The anchor's hook. Fluke arcs in the anchor's own frame (x across, y along the shank away from the ring). */
  hook: { flukes: [[-14, 20], [0, 33], [14, 20]] as V[], r: 5.5, reel: 11, release: 85, hit: { dmg: 40, unblockable: true, kb: 0, stun: 90, col: '#8d9aa0' } as HitData, pull: { dmg: 50, stun: 34, kb: 1.5 } as HitData },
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
const mixPose = (a: Pose, b: Partial<Pose>, u: number): Pose => { const o = { ...a }; for (const k of Object.keys(b) as (keyof Pose)[]) o[k] = lerp(a[k], b[k]!, u); return o }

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

export class Faro extends Base<MoveSpec> {
  readonly name = 'Faro'
  readonly blurb = 'Canvas 2D shapes on a bone rig. Coat hem and anchor chain are verlet ropes. Anchor Line hooks with the flukes.'
  spec_: Spec = structuredClone(FARO)
  get moves() { return this.spec_.moves }
  private clock = 0
  private pose: Pose = { ...FARO.base }
  private j: J = fk(FARO.base, FARO.body)
  private skirt: Pt[][] = []
  private chain: Pt[] = []
  /** Anchor: 'hang' on the hand, 'out' flying past, 'back' reeling in. `ang` is the drawn angle, shared with the hook. */
  private anc = { st: 'hang' as 'hang' | 'out' | 'back', p: [0, 0] as V, t: 0, ang: 0, victim: null as Base | null, off: 0 }
  private beam = { on: 0, len: 0 }
  private struckT = 0
  private flicker = 1

  constructor() { super(); this.m = this.moves[0]; this.reset() }
  private reset() {
    this.j = fk(this.pose, this.spec_.body)
    const s = this.spec_.body.height
    this.skirt = this.waist().map(w => newRope(w, 4, [0, 25 * s * this.spec_.body.coat]))
    this.chain = newRope(this.S(this.j.fiB), 18, [0, 3 * s])
    this.anc.st = 'hang'; this.anc.victim = null
  }
  spec() { return this.spec_ }

  /** Nothing else starts while the anchor is out. */
  protected canStart(m: MoveSpec) { return !!m.loop || this.anc.st === 'hang' }
  protected onStruck() { this.struckT = 14; this.unhook() }

  tick() {
    this.clock++
    const A = this.anc, m0 = this.m
    // the anchor holds Anchor Line open until it is back on the hand
    if (m0.id === 'anchor' && A.st !== 'hang' && this.t >= m0.su + m0.ac - 1 && !A.victim) this.t = m0.su + m0.ac - 2
    if (A.victim) this.t = Math.min(this.t, m0.su + m0.ac - 2)
    this.baseTick()
    const m = this.m, sp = this.spec_, s = sp.body.height
    // pose
    let p: Pose
    const breathe = Math.sin(this.clock * 0.055)
    if (m.id === 'walk') {
      const a = Math.sin(this.walkPh), c = Math.cos(this.walkPh)
      p = { ...sp.base, lean: 12, lFu: 6 + 30 * a, lFl: 6 + 30 * a - 22 * Math.max(0, c), lBu: 6 - 30 * a, lBl: 6 - 30 * a - 22 * Math.max(0, -c), aBu: 12 - 16 * a, aBl: 30 - 16 * a, aFu: 55 + 8 * a, dy: 3 * Math.abs(c) }
    } else {
      p = poseAt(m, this.t, sp.base)
      const calm = m.loop ? 1 : 0.25
      p.lean += breathe * 2 * calm; p.aFu += breathe * 3 * calm; p.aFl += breathe * 4 * calm; p.dy -= (breathe + 1) * 1.2 * calm
    }
    const k = this.recoil
    if (k > 0) p = mixPose(p, sp.react[this.down > 0 ? 'down' : this.inAir() || this.held ? 'tumble' : 'hurt'], k)
    if (this.bstun > 0) p = mixPose(p, sp.react.block, 1)
    if (this.struckT > 0) this.struckT--
    this.pose = p
    this.j = fk(p, sp.body)
    this.flicker = 0.88 + 0.12 * Math.sin(this.clock * 0.31) * Math.sin(this.clock * 0.13 + 1)

    // coat hem: verlet ropes pinned at the waist, pushed out of the legs
    const legsCaps = this.legCaps()
    this.waist().forEach((w, i) => {
      rope(this.skirt[i], 25 * s * sp.body.coat, w, null, 0.55, 6, 0.93)
      for (const q of this.skirt[i]) for (const L of legsCaps) push(q, L, 1.5)
    })

    // anchor line
    const hand = this.S(this.j.fiB), HK = sp.hook
    if (m.id === 'anchor' && this.t === m.su && A.st === 'hang') { A.st = 'out'; A.t = 0; A.p = [...hand] }
    if (A.st === 'out') { A.t++; A.p = [A.p[0] + this.face * 20, A.p[1] + 0.3]; const past = (A.p[0] - this.opp.x) * this.face > 34 && A.t >= 4; if (A.t >= 13 || past) { A.st = 'back'; A.t = 0 } } // turns back once it is past the opponent, so the edge drags into them
    else if (A.st === 'back') {
      A.t++
      const v = A.victim
      if (v) { // reel the catch in: the flukes keep their grip, the opponent comes with them
        A.p = [A.p[0] - this.face * HK.reel, lerp(A.p[1], hand[1], 0.08)]
        v.x = clamp(A.p[0] + A.off, 70, 890); v.lift = Math.max(0, v.lift * 0.9)
        if (Math.abs(v.x - this.x) < HK.release || A.t > 50) this.release()
      } else {
        const d = sub(hand, A.p), l = len(d)
        if (l < 18) A.st = 'hang'; else A.p = add(A.p, mul(d, Math.min(1, 17 / l)))
      }
    }
    if (A.st === 'hang') rope(this.chain, 2.8 * s, hand, null, 0.6, 8, 0.95)
    else { const l = len(sub(A.p, hand)); rope(this.chain, Math.max(2.8 * s, l / (this.chain.length - 1) * 1.02), hand, A.p, 0.3, 8, 0.9) }
    const pts = this.chain, e = pts[pts.length - 1].p, dd = sub(e, pts[pts.length - 4].p)
    A.ang = Math.atan2(dd[1], dd[0]) - Math.PI / 2

    // lighthouse beam
    const B = this.beam
    if (m.id === 'beam') {
      if (this.t === m.su) { B.on = 1; B.len = 0 }
      if (this.t < m.su) this.flicker += (this.t / m.su) * 0.6
    }
    if (B.on > 0) { B.len = Math.min(440 * s, B.len + 120 * s); B.on = Math.max(0, B.on - 1 / 26) }
  }

  /** The two fluke arcs, in stage space: where the anchor is drawn and the only part that can catch. */
  private flukes(): Capsule[] {
    const A = this.anc, s = this.spec_.body.height, c = Math.cos(A.ang), sn = Math.sin(A.ang), e = this.chain[this.chain.length - 1].p
    const W = ([x, y]: V): V => [e[0] + (x * c - y * sn) * s, e[1] + (x * sn + y * c) * s]
    const [l, m, r] = this.spec_.hook.flukes.map(W)
    return [{ a: l, b: m, r: this.spec_.hook.r * s, tag: 'anchor' }, { a: m, b: r, r: this.spec_.hook.r * s, tag: 'anchor' }]
  }
  landed(tag: string, victim: Base, blocked: boolean) {
    const A = this.anc
    if (tag === 'anchor' && !blocked && !victim.held && A.st === 'back' && !A.victim) {
      victim.held = this; victim.vx = 0; victim.vy = 0
      A.victim = victim; A.off = victim.x - A.p[0]; A.t = 0
    }
  }
  private release() {
    const A = this.anc, v = A.victim!; A.victim = null; v.held = null
    A.st = 'hang' // the catch is in arm's reach: the anchor is back on the hand
    v.react(this.spec_.hook.pull, this, [v.x, v.ground - 80], false, 0)
    this.world.shake(6)
    this.t = this.m.su + this.m.ac + this.m.rc - 12
  }
  private unhook() { const v = this.anc.victim; if (v) { v.held = null; v.stun = Math.max(v.stun, 8); this.anc.victim = null } }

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
  hit(): Hit[] {
    const out: Hit[] = [], m = this.m, s = this.spec_.body.height, j = this.j
    if (m.strike && m.hit && this.t >= m.su && this.t < m.su + m.ac) {
      const [a, b] = m.strike.part === 'fistB' ? [j.elB, j.fiB] : [j.elF, j.fiF]
      out.push(H(this.S(a), this.S(b), m.strike.r * s, m.id, m.hit))
    }
    const A = this.anc
    if (A.st === 'back' && !A.victim && m.id === 'anchor') for (const k of this.flukes()) out.push({ ...k, hit: this.spec_.hook.hit })
    if (m.id === 'beam' && m.hit && this.t >= m.su && this.t < m.su + m.ac) { const o = this.beamOrigin(); out.push(H(o, add(o, [this.face * Math.max(60, this.beam.len) * 0.92, 0]), j.R * 1.6, 'beam', m.hit)) }
    return out
  }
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

  // ---------------------------------------------------------------------------------------------------------------
  draw(L: Layers) {
    const c = L.body, sp = this.spec_, P = sp.palette, j = this.j, b = sp.body, s = b.height, S = this.S
    const shake: V = this.struckT > 0 ? [(Math.random() - 0.5) * 6 * (this.struckT / 14), 0] : [0, 0]
    c.save(); c.translate(...shake); c.lineCap = c.lineJoin = 'round'
    for (const part of sp.parts) {
      const [kind, which] = part.split(':')
      if (kind === 'chain' && !this.anc.victim) this.drawChain(c)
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
    this.stains.draw(c, this.hurt())
    // a hooked opponent: the chain and anchor wrap in front of them
    if (this.anc.victim) { L.over.save(); L.over.lineCap = L.over.lineJoin = 'round'; this.drawChain(L.over); L.over.restore() }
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
/** Push a rope point out of a capsule. */
function push(q: Pt, L: Capsule, pad: number) {
  const ab = sub(L.b, L.a), t = clamp(((q.p[0] - L.a[0]) * ab[0] + (q.p[1] - L.a[1]) * ab[1]) / (ab[0] * ab[0] + ab[1] * ab[1] || 1), 0, 1)
  const cp = add(L.a, mul(ab, t)), d = sub(q.p, cp), l = len(d), r = L.r + pad
  if (l < r && l > 0.001) q.p = add(cp, mul(d, r / l))
}
