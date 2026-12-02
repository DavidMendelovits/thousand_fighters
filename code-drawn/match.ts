// Two fighters, one stage. Runs at a fixed 60 Hz with no DOM, so the same code drives the page and the checks.
import { Base, type Effect, type World } from './base'
import { overlaps, WALL, type V } from './geom'
import type { Hit, Layers } from './types'

export type Pop = { p: V; text: string; life: number; col: string }
export type ComboRun = { f: Base; list: string[]; i: number; wait: number; tries: number; log: string[]; done: boolean }

export class Match implements World {
  tick = 0
  stop = 0
  shakeT = 0
  fx: Effect[] = []
  sparks: { p: V; v: V; life: number; col: string }[] = []
  pops: Pop[] = []
  /** Floor paint: drawn on the stage layer. */
  splats: { x: number; col: string; r: number; seed: number }[] = []
  /** Hits in the current combo, per defender. */
  combo = new Map<Base, number>()
  best = new Map<Base, number>()
  /** Events for the checks: every hit and block, in order. */
  log: { t: number; by: string; tag: string; on: string; blocked: boolean; combo: number }[] = []
  run: ComboRun | null = null

  constructor(public a: Base, public b: Base) {
    a.x = 330; b.x = 630; a.face = 1; b.face = -1
    for (const [f, o] of [[a, b], [b, a]] as const) { f.world = this; f.opp = o; f.homeX = f.x; f.m = f.moves[0] }
    this.combo.set(a, 0); this.combo.set(b, 0); this.best.set(a, 0); this.best.set(b, 0)
  }
  spawn(e: Effect) { this.fx.push(e) }
  splat(x: number, col: string, r: number) { this.splats.push({ x, col, r, seed: Math.random() * 99 }); if (this.splats.length > 40) this.splats.shift() }
  shake(n: number) { this.shakeT = Math.max(this.shakeT, n) }

  /** Queue a combo: move ids, plus 'wait:n' to hold for n frames. */
  play(f: Base, list: string[]) { this.run = { f, list, i: 0, wait: 0, tries: 0, log: [], done: false } }

  step() {
    if (this.shakeT > 0) this.shakeT--
    for (const s of this.sparks) { s.p = [s.p[0] + s.v[0], s.p[1] + s.v[1]]; s.v[1] += 0.25; s.life-- }
    this.sparks = this.sparks.filter(s => s.life > 0)
    for (const p of this.pops) { p.life--; p.p[1] -= 0.4 }
    this.pops = this.pops.filter(p => p.life > 0)
    if (this.stop > 0) { this.stop--; return } // hitstop: the whole fight freezes for a beat
    this.tick++ // counts only frames that run, so rehit timers are not eaten by hitstop
    this.driveCombo()
    this.a.tick(); this.b.tick()
    this.push()
    this.exchange(this.a, this.b); this.exchange(this.b, this.a)
    for (const [f, n] of this.combo) if (n && f.canAct() && !f.inAir()) { this.combo.set(f, 0) }
    this.fx = this.fx.filter(e => e.tick())
  }

  private driveCombo() {
    const r = this.run; if (!r || r.done) return
    if (r.wait > 0) { r.wait--; return }
    const tok = r.list[r.i]
    if (tok === undefined) { r.done = true; return }
    if (tok.startsWith('wait:')) { r.wait = +tok.slice(5); r.i++; return }
    if (r.f.play(tok)) { r.log.push(`${tok}@${this.tick}`); r.i++; r.tries = 0 }
    else if (++r.tries > 90) { r.log.push(`${tok} never came out`); r.done = true }
  }

  /** Pushboxes: grounded fighters cannot walk through each other. */
  private push() {
    const { a, b } = this
    if (a.held || b.held || a.inAir() || b.inAir()) return
    const min = a.width + b.width, d = b.x - a.x
    if (Math.abs(d) < min) {
      const fix = (min - Math.abs(d)) / 2 * (d >= 0 ? 1 : -1)
      a.x -= fix; b.x += fix
      if (a.x < WALL[0]) { b.x += WALL[0] - a.x; a.x = WALL[0] } if (b.x > WALL[1]) { a.x -= b.x - WALL[1]; b.x = WALL[1] }
      if (b.x < WALL[0]) { a.x += WALL[0] - b.x; b.x = WALL[0] } if (a.x > WALL[1]) { b.x -= a.x - WALL[1]; a.x = WALL[1] }
    }
  }

  private exchange(a: Base, d: Base) {
    const hurt = d.hurt()
    if (!hurt.length) return
    for (const h of a.hit()) {
      if (!a.mayHit(h)) continue
      const box = hurt.find(q => overlaps(h, q)); if (!box) continue
      const at: V = [(h.a[0] + h.b[0] + box.a[0] + box.b[0]) / 4, (h.a[1] + h.b[1] + box.a[1] + box.b[1]) / 4]
      if (d.tryCounter(h, a)) { a.connect(h, d, true); this.pops.push({ p: [d.x, d.ground - 230], text: 'COUNTER', life: 60, col: '#ffd76a' }); continue }
      const blocked = d.isBlocking(h.hit)
      const inCombo = d.stun > 0 || d.held === a || (d.inAir() && !d.canAct())
      a.connect(h, d, blocked)
      d.react(h.hit, a, at, blocked, a.remaining())
      const n = blocked ? 0 : inCombo ? (this.combo.get(d) ?? 0) + 1 : 1
      this.combo.set(d, n); this.best.set(d, Math.max(this.best.get(d) ?? 0, n))
      this.log.push({ t: this.tick, by: a.name, tag: h.tag, on: d.name, blocked, combo: n })
      this.stop = Math.max(this.stop, h.hit.stop ?? Math.min(12, 4 + Math.round(h.hit.dmg / 22)))
      if (h.hit.dmg >= 90) this.shake(10)
      const col = blocked ? '#8fd3ff' : h.hit.col ?? '#ffd23f'
      for (let i = 0; i < (blocked ? 8 : 14); i++) { const ang = Math.random() * 7, v = 2 + Math.random() * 6; this.sparks.push({ p: [...at], v: [Math.cos(ang) * v, Math.sin(ang) * v - 1], life: 14 + Math.random() * 10, col: i % 2 ? '#ffffff' : col }) }
      if (h.hit.soak && !blocked) for (let i = 0; i < 2; i++) this.splat(d.x + (Math.random() - 0.5) * 80, h.hit.col ?? '#b8323f', 10 + h.hit.soak * 30)
      this.pops.push({ p: [at[0], at[1] - 26], text: blocked ? `${h.tag} blocked` : h.tag, life: 45, col: blocked ? '#8fd3ff' : '#ffe27a' })
    }
  }

  drawFx(L: Omit<Layers, 'body'> & { bg: CanvasRenderingContext2D }) { for (const e of this.fx) e.draw(L) }
}

/** Shorthand used by fighters to make a hit. */
export const H = (a: V, b: V, r: number, tag: string, hit: Hit['hit']): Hit => ({ a, b, r, tag, hit })
