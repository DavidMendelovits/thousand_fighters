// A generic fighter built from a spec: a biped skeleton, parts on bones, keyframed poses, and a small effects library
// (beams, thrown objects, grabs). Nothing in here knows about printers. A new fighter is a new spec object.
//
// - Bones: the biped body plan from the audit (11 channels, the same convention as the game's kit). 0 = down,
//   90 = forward, 180 = up, angles are absolute.
// - Parts: shapes pinned to a bone (box, pill, disc) with decorations. A part can also have a "packed" placement,
//   so the same parts can fold into a second form (a printer) and unfold into the robot. The `form` channel drives it.
// - Hurtboxes come from parts marked `hurt`. A move's hitbox is one of its parts during the active frames.
//   Beams and thrown objects carry their own hitboxes. All of it is the drawn geometry.
import { Base } from './base'
import { H } from './match'
import { add, clamp, ease, FLOOR, hexA, len, lerp, lerpAng, mul, rad, shade, smooth, sub, type Capsule, type Ease, type V } from './geom'
import type { Hit, HitData, Layers, MoveInfo } from './types'

export type Pose = Record<string, number>
export type BoneId = 'torso' | 'head' | 'uaF' | 'faF' | 'uaB' | 'faB' | 'thF' | 'shinF' | 'thB' | 'shinB' | 'footF' | 'footB'
export type Deco = 'drawer' | 'tray' | 'lcd' | 'visor' | 'barrel' | 'slot' | 'roller' | 'panel' | 'vents' | 'stripe'
export type PartSpec = {
  id: string; bone: BoneId
  /** 0..1 along the bone. */
  at?: number
  /** px across the bone (positive = the bone's left, which is backward for an upright bone). */
  off?: number
  /** Size along and across the bone. */
  w: number; h: number
  rot?: number
  shape: 'box' | 'pill' | 'disc'
  col: string
  deco?: Deco[]
  hurt?: boolean
  /** Packed form: [x forward, y up, angle (deg, 90 = upright), w?, h?]. Size 0 hides the part. */
  pk?: [number, number, number, number?, number?]
  /** 0..1, when this part moves during a transform. */
  delay?: number
}
type Key = [number, string | Pose, Ease?]
type Beam = { from: string; o?: V; ang: number; sweep?: number; len: number; dur: number; w: number; col?: string; hit: HitData }
type Shot = { kind: 'page' | 'plane' | 'cloud' | 'wall'; from: string; o?: V; v: V; g?: number; life: number; home?: boolean; hit: HitData }
export type Ev = { t: number; beam?: Beam; shot?: Shot; shake?: number }
export type RigMove = MoveInfo & {
  anim: Key[]
  hit?: { part: string; r?: number } & HitData
  go?: [number, number]
  ev?: Ev[]
  grab?: { hold: number; how: 'fwd' | 'back' | 'up'; hit: HitData }
  /** What the fighter's little screen says during the move. */
  lcd?: string
  /** Fully blocks while the form channel is below this (printer mode is a solid box). */
  shell?: boolean
}
export type RigSpec = {
  name: string
  /** The description the spec was written from. */
  description: string
  plan: 'biped'
  body: { height: number; bulk: number; arms: number; legs: number; torso: number }
  palette: Record<string, string>
  parts: PartSpec[]
  poses: Record<string, Pose>
  moves: RigMove[]
  /** Named combo routes, as move ids. 'wait:n' holds for n frames. */
  strings: { name: string; input: string; route: string[] }[]
  /** Moves that play in the demo reel. */
  reel: string[]
}

// ---------------------------------------------------------------------------------------------------------------
// Skeleton
type J = Record<'hip' | 'sh' | 'shF' | 'shB' | 'neck' | 'head' | 'elF' | 'fiF' | 'elB' | 'fiB' | 'knF' | 'anF' | 'knB' | 'anB', V> & { R: number; u: V; n: V }
const D = (deg: number): V => [Math.sin(rad(deg)), -Math.cos(rad(deg))]
const at = (o: V, deg: number, l: number): V => add(o, mul(D(deg), l))
export function fk(p: Pose, b: RigSpec['body']): J {
  const s = b.height, T = 62 * s * b.torso, NK = 8 * s, R = 17 * s, UA = 29 * s * b.arms, FA = 27 * s * b.arms, TH = 46 * s * b.legs, SH = 44 * s * b.legs
  const legs = (hip: V) => { const knF = at(hip, p.lFu, TH), knB = at(hip, p.lBu, TH); return { knF, knB, anF: at(knF, p.lFl, SH), anB: at(knB, p.lBl, SH) } }
  const l0 = legs([0, 0]), lift = 12 * s - Math.min(l0.anF[1], l0.anB[1])
  const hip: V = [p.dx, lift + p.dy], L = legs(hip)
  const u = D(180 - p.lean), n: V = [u[1], -u[0]]
  const sh = at(hip, 180 - p.lean, T), neck = at(sh, 180 - p.lean - p.head * 0.5, NK), head = at(neck, 180 - p.lean - p.head, R * 1.3)
  const shF = add(sh, mul(n, 8 * s * b.bulk)), shB = add(sh, mul(n, -8 * s * b.bulk))
  const elF = at(shF, p.aFu, UA), elB = at(shB, p.aBu, UA)
  return { hip, sh, shF, shB, neck, head, elF, fiF: at(elF, p.aFl, FA), elB, fiB: at(elB, p.aBl, FA), ...L, R, u, n }
}
function bone(j: J, id: BoneId): [V, V] {
  switch (id) {
    case 'torso': return [j.hip, j.sh]
    case 'head': return [j.neck, add(j.head, sub(j.head, j.neck))]
    case 'uaF': return [j.shF, j.elF]; case 'faF': return [j.elF, j.fiF]
    case 'uaB': return [j.shB, j.elB]; case 'faB': return [j.elB, j.fiB]
    case 'thF': return [j.hip, j.knF]; case 'shinF': return [j.knF, j.anF]
    case 'thB': return [j.hip, j.knB]; case 'shinB': return [j.knB, j.anB]
    case 'footF': return [j.anF, add(j.anF, [30, 0])]; case 'footB': return [j.anB, add(j.anB, [30, 0])]
  }
}

/** Where a part is this frame: centre (body-local), angle (radians, local), size. */
type Frame = { c: V; a: number; w: number; h: number }
const frameAxes = (f: Frame) => { const X: V = [Math.cos(f.a), Math.sin(f.a)], Y: V = [-X[1], X[0]]; return { X, Y } }

// ---------------------------------------------------------------------------------------------------------------
type Ent = { tag: string; alive: boolean; tick(): void; hits(): Hit[]; draw(L: Layers): void; landed(): void }

export class RigFighter extends Base<RigMove> {
  readonly name: string
  readonly blurb: string
  spec_: RigSpec
  get moves() { return this.spec_.moves }
  private clock = 0
  pose: Pose
  private j: J
  private frames = new Map<string, Frame>()
  private ents: Ent[] = []
  private grabbed: { v: Base; t: number; from: V } | null = null
  private landT = 0

  constructor(spec: RigSpec) {
    super()
    this.spec_ = structuredClone(spec)
    this.name = spec.name; this.blurb = spec.description
    this.width = 34 * spec.body.bulk
    this.m = this.moves[0]
    this.pose = this.full('guard')
    this.j = fk(this.pose, spec.body)
    this.layout()
  }
  spec() { return this.spec_ }
  private full(p: string | Pose): Pose { const P = this.spec_.poses; return { ...P.guard, ...(typeof p === 'string' ? P[p] : p) } }

  private poseAt(m: RigMove, t: number): Pose {
    const ks = m.anim
    if (!ks.length) return this.full('guard')
    if (t <= ks[0][0]) return this.full(ks[0][1])
    for (let i = 1; i < ks.length; i++) if (t <= ks[i][0]) {
      const a = this.full(ks[i - 1][1]), b = this.full(ks[i][1]), u = ease[ks[i][2] ?? 'io']((t - ks[i - 1][0]) / (ks[i][0] - ks[i - 1][0] || 1))
      const out: Pose = {}
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) out[k] = lerp(a[k] ?? 0, b[k] ?? 0, u)
      return out
    }
    return this.full(ks[ks.length - 1][1])
  }
  private mixPose(a: Pose, b: Pose, u: number): Pose { const o: Pose = { ...a }; for (const k of Object.keys(b)) o[k] = lerp(a[k] ?? 0, b[k], u); return o }

  protected canStart(m: RigMove) { return !this.grabbed || m.id === 'idle' }
  protected onStart(_m: RigMove) { this.ents = this.ents.filter(e => e.alive) }

  tick() {
    this.clock++
    if (this.grabbed && !this.canAct()) this.release(false)
    this.baseTick()
    const m = this.m, sp = this.spec_
    // pose
    let p: Pose
    if (m.id === 'walk') {
      const a = Math.sin(this.walkPh), c = Math.cos(this.walkPh)
      p = this.full({ lean: 10, lFu: 6 + 30 * a, lFl: 6 + 30 * a - 24 * Math.max(0, c), lBu: 6 - 30 * a, lBl: 6 - 30 * a - 24 * Math.max(0, -c), aBu: 30 - 18 * a, aFu: 50 + 14 * a, dy: 3 * Math.abs(c) })
    } else if (m.loop && this.inAir()) p = this.full('air')
    else {
      p = this.poseAt(m, this.t)
      if (m.loop) { const br = Math.sin(this.clock * 0.06); p.dy -= (br + 1) * 1.2; p.aFl += br * 3; p.visor = (p.visor ?? 0) + 0.1 * br }
    }
    if (this.landT > 0) { this.landT--; p.dy -= this.landT * 1.5 }
    const k = this.recoil
    if (k > 0) p = this.mixPose(p, this.full(this.down > 0 ? 'down' : this.inAir() || this.held ? 'tumble' : 'hurt'), k)
    if (this.bstun > 0) p = this.mixPose(p, this.full('block'), 1)
    this.pose = p
    this.j = fk(p, sp.body)
    this.layout()
    // events
    for (const e of m.ev ?? []) if (e.t === this.t) this.fire(e)
    this.ents.forEach(e => e.tick()); this.ents = this.ents.filter(e => e.alive)
    if (this.grabbed) this.holdTick()
  }

  // ---- parts ----------------------------------------------------------------------------------------------------
  private layout() {
    const s = this.spec_.body.height, form = clamp(this.pose.form ?? 1, 0, 1)
    for (const P of this.spec_.parts) {
      const [a, b] = bone(this.j, P.bone), d = sub(b, a), l = len(d) || 1
      const ang = Math.atan2(d[1], d[0]) + rad(P.rot ?? 0)
      const c = add(add(a, mul(d, P.at ?? 0.5)), mul([-d[1] / l, d[0] / l], (P.off ?? 0) * s))
      const robot: Frame = { c, a: ang, w: P.w * s, h: P.h * s }
      if (!P.pk) { this.frames.set(P.id, robot); continue }
      const pk = P.pk, packed: Frame = { c: [pk[0] * s, pk[1] * s], a: rad(pk[2]), w: (pk[3] ?? P.w) * s, h: (pk[4] ?? P.h) * s }
      const u = smooth(0, 1, (form - (P.delay ?? 0) * 0.45) / 0.55)
      this.frames.set(P.id, { c: [lerp(packed.c[0], robot.c[0], u), lerp(packed.c[1], robot.c[1], u)], a: lerpAng(packed.a, robot.a, u), w: lerp(packed.w, robot.w, u), h: lerp(packed.h, robot.h, u) })
    }
  }
  /** A point on a part in its own frame (units of half size, x along, y across), in stage space. */
  partPoint(id: string, o: V = [0, 0]): V {
    const f = this.frames.get(id)!, { X, Y } = frameAxes(f)
    return this.S(add(f.c, add(mul(X, o[0] * f.w / 2), mul(Y, o[1] * f.h / 2))))
  }
  private partCap(id: string, grow = 0): Capsule {
    const f = this.frames.get(id)!, { X, Y } = frameAxes(f)
    const long = f.w >= f.h, ax = long ? X : Y, half = Math.max(0, Math.abs((long ? f.w : f.h) - (long ? f.h : f.w)) / 2), r = Math.min(f.w, f.h) / 2
    return { a: this.S(sub(f.c, mul(ax, half))), b: this.S(add(f.c, mul(ax, half))), r: r + grow, tag: id }
  }
  hurt(): Capsule[] {
    return this.spec_.parts.filter(P => P.hurt && (this.frames.get(P.id)?.w ?? 0) > 3).map(P => this.partCap(P.id))
  }
  hit(): Hit[] {
    const out: Hit[] = [], m = this.m
    if (m.hit && this.t >= m.su && this.t < m.su + m.ac && !this.grabbed) {
      const c = this.partCap(m.hit.part, (m.hit.r ?? 0) - Math.min(this.frames.get(m.hit.part)!.w, this.frames.get(m.hit.part)!.h) / 2)
      out.push(H(c.a, c.b, Math.max(c.r, 6), m.id, m.hit))
    }
    for (const e of this.ents) out.push(...e.hits())
    return out
  }
  isBlocking(h: HitData) { return (this.m.shell && (this.pose.form ?? 1) < 0.4) || super.isBlocking(h) }

  // ---- effects library: beams, thrown things, grabs -----------------------------------------------------------
  private fire(e: Ev) {
    if (e.shake) this.world.shake(e.shake)
    const m = this.m, me = this
    if (e.beam) {
      const B = e.beam, tag = `${m.id}:beam${e.t}`
      let age = 0, length = 0, end: V = [0, 0], o: V = [0, 0], dirV: V = [1, 0]
      const ent: Ent = {
        tag, alive: true,
        tick() {
          if (me.m !== m || !me.canAct()) { ent.alive = false; return }
          age++; length = Math.min(B.len, length + B.len / 4)
          const a = rad(B.ang + (B.sweep ?? 0) * clamp(age / B.dur, 0, 1))
          o = me.partPoint(B.from, B.o ?? [0, -1]); dirV = [Math.cos(a) * me.face, -Math.sin(a)]
          let L = length
          if (dirV[1] > 0.01) L = Math.min(L, (FLOOR - o[1]) / dirV[1]) // stops at the floor
          end = add(o, mul(dirV, L))
          if (age > B.dur) ent.alive = false
        },
        hits() { return age > 1 ? [H(o, end, B.w / 2, tag, B.hit)] : [] },
        landed() {},
        draw(L) {
          const c = L.fx, col = B.col ?? me.spec_.palette.laser, k = Math.min(1, age / 3) * (age > B.dur - 3 ? (B.dur - age) / 3 : 1)
          c.save(); c.lineCap = 'round'
          for (const [w, a] of [[B.w * 3.2, 0.18], [B.w * 1.6, 0.45], [B.w * 0.6, 1]] as const) { c.strokeStyle = w === B.w * 0.6 ? hexA('#ffffff', a * k) : hexA(col, a * k); c.lineWidth = w; c.beginPath(); c.moveTo(...o); c.lineTo(...end); c.stroke() }
          // scorch where it ends
          const g = c.createRadialGradient(...end, 0, ...end, B.w * 3); g.addColorStop(0, hexA('#ffffff', 0.9 * k)); g.addColorStop(1, hexA(col, 0)); c.fillStyle = g; c.fillRect(end[0] - B.w * 3, end[1] - B.w * 3, B.w * 6, B.w * 6)
          c.restore()
        },
      }
      ent.tick(); this.ents.push(ent)
    }
    if (e.shot) this.ents.push(makeShot(this, e.shot, `${m.id}:${e.shot.kind}${e.t}`))
  }
  landed(tag: string, victim: Base, blocked: boolean) {
    for (const e of this.ents) if (e.tag === tag) e.landed()
    const m = this.m
    if (m.grab && tag === m.id && !blocked && !victim.held) {
      victim.held = this; victim.stun = 0; victim.vx = 0; victim.vy = 0
      this.grabbed = { v: victim, t: 0, from: [victim.x, victim.lift] }
      this.t = m.su + m.ac // freeze the move clock at the catch until the throw
    }
  }
  private holdTick() {
    const g = this.grabbed!, m = this.m, G = m.grab!, k = g.t / G.hold
    g.t++; this.t = Math.min(this.t, m.su + m.ac)
    const hand = this.partPoint('fistF')
    const v = g.v
    if (G.how === 'fwd') { v.x = lerp(v.x, hand[0] + this.face * 14, 0.4); v.lift = lerp(v.lift, Math.max(0, FLOOR - hand[1] - 70), 0.3) }
    if (G.how === 'back') { v.x = this.x + this.face * Math.cos(k * Math.PI) * 60; v.lift = Math.sin(k * Math.PI) * 90 }
    if (G.how === 'up') { v.x = lerp(v.x, this.x + this.face * 50, 0.3); v.lift = lerp(v.lift, 40 + k * 70, 0.2) }
    if (g.t >= G.hold) this.release(true)
  }
  private release(thrown: boolean) {
    const g = this.grabbed!; this.grabbed = null
    const v = g.v; v.held = null
    if (!thrown) { v.stun = 10; return }
    const G = this.m.grab!, at: V = [v.x, v.ground - 60]
    if (G.how === 'back') this.face = (this.face * -1) as 1 | -1
    v.react({ ...G.hit, kb: (G.hit.kb ?? 0) * (G.how === 'back' ? 1 : 1) }, this, at, false, 0)
    if (G.how === 'back') this.face = (this.face * -1) as 1 | -1
    this.world.shake(8)
    this.t = this.m.su + this.m.ac + 1
  }
  get lcd() {
    if (this.grabbed) return 'PAPER JAM'
    if (this.stun > 0 || this.down > 0) return 'ERROR'
    if (this.hp < 300) return 'LOW TONER'
    return this.m.lcd ?? (this.m.id === 'walk' ? 'ONLINE' : 'READY')
  }

  // ---- drawing --------------------------------------------------------------------------------------------------
  draw(L: Layers) {
    const c = L.body, sp = this.spec_
    c.save(); c.lineJoin = 'round'; c.lineCap = 'round'
    for (const P of sp.parts) {
      const f = this.frames.get(P.id)!
      if (f.w < 2 || f.h < 2) continue
      this.drawPart(c, P, f)
    }
    c.restore()
    this.stains.draw(c, this.hurt())
    for (const e of this.ents) e.draw(L)
    // the visor glows on the light layer
    const v = clamp(this.pose.visor ?? 0, 0, 1), heat = clamp(this.pose.heat ?? 0, 0, 1)
    if (v > 0.05) this.glow(L.fx, this.partPoint('head', [0.15, -0.8]), 26 + 30 * v, sp.palette.laser, 0.55 * v)
    if (heat > 0.05) this.glow(L.fx, this.partPoint('faB', [1, 0]), 20 + 50 * heat, '#ff8a2a', 0.7 * heat)
  }
  private glow(c: CanvasRenderingContext2D, p: V, r: number, col: string, a: number) {
    const g = c.createRadialGradient(...p, 0, ...p, r); g.addColorStop(0, hexA('#ffffff', a)); g.addColorStop(0.25, hexA(col, a * 0.8)); g.addColorStop(1, hexA(col, 0))
    c.fillStyle = g; c.fillRect(p[0] - r, p[1] - r, r * 2, r * 2)
  }
  private drawPart(c: CanvasRenderingContext2D, P: PartSpec, f: Frame) {
    const { X, Y } = frameAxes(f), o = this.S(f.c), F = this.face
    c.save()
    // part frame: x along the part, y across, in stage pixels
    c.transform(F * X[0], -X[1], F * Y[0], -Y[1], o[0], o[1])
    const w = f.w, h = f.h, col = P.col, ink = '#17161d'
    c.beginPath()
    if (P.shape === 'disc') c.ellipse(0, 0, w / 2, h / 2, 0, 0, 7)
    else c.roundRect(-w / 2, -h / 2, w, h, P.shape === 'pill' ? Math.min(w, h) / 2 : Math.min(5, w / 4, h / 4))
    const g = c.createLinearGradient(0, h / 2, 0, -h / 2)
    g.addColorStop(0, shade(col, 1.12)); g.addColorStop(0.55, col); g.addColorStop(1, shade(col, 0.68))
    c.fillStyle = g; c.fill(); c.lineWidth = 2.2; c.strokeStyle = ink; c.stroke()
    const pal = this.spec_.palette
    for (const d of P.deco ?? []) {
      c.save()
      if (d === 'drawer') { // a paper drawer: seam and a finger slot
        c.fillStyle = shade(col, 0.82); c.fillRect(-w / 2 + 3, -h * 0.12, w - 6, h * 0.24)
        c.beginPath(); c.roundRect(-w * 0.08, -h * 0.32, w * 0.16, h * 0.64, 3); c.fillStyle = ink; c.fill()
      }
      if (d === 'tray') { // a paper tray with sheets in it
        c.fillStyle = '#fbfbf7'; c.fillRect(-w * 0.4, h * 0.05, w * 0.8, h * 0.35)
        c.strokeStyle = '#c9c9c2'; c.lineWidth = 1; for (let i = 0; i < 3; i++) { c.beginPath(); c.moveTo(-w * 0.35, h * (0.13 + i * 0.09)); c.lineTo(w * 0.35, h * (0.13 + i * 0.09)); c.stroke() }
      }
      if (d === 'slot') { c.beginPath(); c.roundRect(-w * 0.06, -h * 0.46, w * 0.12, h * 0.62, 2); c.fillStyle = ink; c.fill() }
      if (d === 'panel') {
        c.fillStyle = shade(col, 0.75); c.beginPath(); c.roundRect(w * 0.06, -h * 0.47, w * 0.4, h * 0.42, 4); c.fill()
        const st = this.stun > 0 ? '#ff4a3a' : '#5bd66a'
        for (const [i, cc] of [[0, st], [1, '#ffb53a'], [2, '#d7d7d7']] as const) { c.beginPath(); c.arc(w * 0.13, -h * 0.4 + i * h * 0.12, Math.max(2, h * 0.04), 0, 7); c.fillStyle = cc; c.fill() }
      }
      if (d === 'vents') { c.strokeStyle = shade(col, 0.5); c.lineWidth = 2; for (let i = -2; i <= 2; i++) { c.beginPath(); c.moveTo(-w * 0.3, i * h * 0.13); c.lineTo(w * 0.05, i * h * 0.13); c.stroke() } }
      if (d === 'barrel') {
        c.beginPath(); c.ellipse(w / 2, 0, w * 0.08, h * 0.42, 0, 0, 7); c.fillStyle = ink; c.fill()
        const heat = clamp(this.pose.heat ?? 0, 0, 1)
        c.beginPath(); c.ellipse(w / 2, 0, w * 0.05, h * 0.3, 0, 0, 7); c.fillStyle = `rgb(${120 + 135 * heat},${40 + 110 * heat},${30})`; c.fill()
        c.strokeStyle = shade(col, 1.4); c.lineWidth = 2; for (const x of [0.1, 0.25]) { c.beginPath(); c.moveTo(w * x, -h / 2 + 2); c.lineTo(w * x, h / 2 - 2); c.stroke() }
      }
      if (d === 'roller') { c.strokeStyle = shade(col, 1.6); c.lineWidth = 1.5; for (const x of [-0.25, 0, 0.25]) { c.beginPath(); c.moveTo(x * w, -h * 0.4); c.lineTo(x * w, h * 0.4); c.stroke() } }
      if (d === 'stripe') { c.fillStyle = pal.accent; c.fillRect(-w / 2 + 2, -h * 0.12, w - 4, h * 0.24) }
      if (d === 'visor') {
        const v = clamp(this.pose.visor ?? 0, 0, 1)
        c.beginPath(); c.roundRect(w * 0.0, -h * 0.5 - 1, w * 0.26, h * 0.8, 3); c.fillStyle = ink; c.fill()
        c.beginPath(); c.roundRect(w * 0.05, -h * 0.5 + 1, w * 0.16, h * 0.74, 2); c.fillStyle = `rgb(${150 + 105 * v},${30 + 60 * v},${40 + 50 * v})`; c.fill()
      }
      c.restore()
    }
    c.restore()
    if (P.deco?.includes('lcd')) this.drawLcd(c, f)
  }
  /** The little status screen. Drawn upright whatever the part's angle, so the text reads. */
  private drawLcd(c: CanvasRenderingContext2D, f: Frame) {
    const { X, Y } = frameAxes(f), w = f.w, h = f.h
    const p = this.S(add(f.c, add(mul(X, w * 0.27), mul(Y, -h * 0.22))))
    let dir: V = [this.face * Y[0], -Y[1]]
    if (dir[0] < 0) dir = [-dir[0], -dir[1]]
    c.save(); c.translate(...p); c.rotate(Math.atan2(dir[1], dir[0]))
    const ww = h * 0.5, hh = Math.max(7, w * 0.15)
    c.beginPath(); c.roundRect(-ww / 2, -hh / 2, ww, hh, 2); c.fillStyle = '#0c2a28'; c.fill(); c.strokeStyle = '#17161d'; c.lineWidth = 1.5; c.stroke()
    c.fillStyle = this.spec_.palette.lcd; c.font = `700 ${Math.max(5, hh * 0.6)}px ui-monospace, monospace`; c.textAlign = 'center'; c.textBaseline = 'middle'
    c.fillText(this.lcd, 0, 0.5, ww - 3)
    c.restore()
  }
}

// ---------------------------------------------------------------------------------------------------------------
/** Thrown things. Each kind is a little bit of code; a spec just names one and gives it numbers. */
function makeShot(f: RigFighter, S: Shot, tag: string): Ent {
  let p = f.partPoint(S.from, S.o ?? [1, 0]), v: V = [S.v[0] * f.face, -S.v[1]], life = S.life, spin = 0, hitOnce = false
  const face = f.face
  if (S.kind === 'cloud') p = [f.x + face * 30, f.ground - 70]
  if (S.kind === 'wall') p = [f.x + face * 80, FLOOR - 55]
  const puffs = Array.from({ length: 9 }, (_, i) => ({ o: [(Math.random() - 0.5) * 90, (Math.random() - 0.5) * 60] as V, r: 22 + Math.random() * 22, ph: i }))
  const e: Ent = {
    tag, alive: true,
    tick() {
      life--; spin += 0.35
      if (S.kind === 'page' || S.kind === 'plane') {
        if (S.home && life < S.life - 14) { const tgt: V = [f.opp.x, f.opp.ground - 70], d = sub(tgt, p), l = len(d) || 1; v = add(mul(v, 0.9), mul(d, 1.1 / l)); const sp = len(v); v = mul(v, 7.5 / (sp || 1)) }
        v[1] += S.g ?? 0; p = add(p, v)
        if (p[1] > FLOOR - 4) life = 0
      }
      if (S.kind === 'cloud') p = add(p, [face * 0.6, -0.15])
      if (life <= 0 || (hitOnce && S.kind !== 'cloud' && S.kind !== 'wall') || p[0] < -60 || p[0] > 1020) e.alive = false
    },
    hits() {
      if (S.kind === 'cloud') return life < S.life - 6 ? [H([p[0] - 40, p[1]], [p[0] + 40, p[1]], 36, tag, S.hit)] : []
      if (S.kind === 'wall') return life > 8 ? [H([p[0], p[1] - 40], [p[0], p[1] + 40], 18, tag, S.hit)] : []
      return [H(p, p, S.kind === 'plane' ? 16 : 14, tag, S.hit)]
    },
    landed() { hitOnce = true },
    draw(L) {
      const c = L.over
      c.save(); c.lineJoin = 'round'
      if (S.kind === 'page') {
        c.translate(...p); c.rotate(spin); c.scale(1, 0.55 + 0.45 * Math.cos(spin * 0.7))
        c.fillStyle = '#fbfbf7'; c.strokeStyle = '#17161d'; c.lineWidth = 1.6; c.fillRect(-11, -14, 22, 28); c.strokeRect(-11, -14, 22, 28)
        c.fillStyle = '#9b9b95'; for (let i = 0; i < 5; i++) c.fillRect(-7, -9 + i * 4.5, i === 4 ? 8 : 14, 1.6)
      }
      if (S.kind === 'plane') {
        c.translate(...p); c.rotate(Math.atan2(v[1], v[0]))
        c.beginPath(); c.moveTo(20, 0); c.lineTo(-14, -12); c.lineTo(-6, 0); c.lineTo(-14, 10); c.closePath(); c.fillStyle = '#fbfbf7'; c.fill(); c.strokeStyle = '#17161d'; c.lineWidth = 1.8; c.stroke()
        c.beginPath(); c.moveTo(20, 0); c.lineTo(-6, 0); c.strokeStyle = '#9b9b95'; c.stroke()
      }
      if (S.kind === 'cloud') {
        const k = Math.min(1, life / 25)
        for (const q of puffs) { const r = q.r * (1 + 0.1 * Math.sin(spin * 0.3 + q.ph)), x = p[0] + q.o[0], y = p[1] + q.o[1]; const g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, `rgba(20,20,26,${0.8 * k})`); g.addColorStop(1, 'rgba(20,20,26,0)'); c.fillStyle = g; c.fillRect(x - r, y - r, r * 2, r * 2) }
      }
      if (S.kind === 'wall') {
        const rise = Math.min(1, (S.life - life) / 8), k = Math.min(1, life / 8)
        c.globalAlpha = k
        for (let i = 0; i < 6; i++) { const y = FLOOR - i * 18 * rise; c.fillStyle = i % 2 ? '#f3f3ee' : '#fbfbf7'; c.strokeStyle = '#17161d'; c.lineWidth = 1.5; c.beginPath(); c.rect(p[0] - 16 + Math.sin(i * 2.1) * 3, y - 18, 32, 17); c.fill(); c.stroke() }
      }
      c.restore()
    },
  }
  return e
}
