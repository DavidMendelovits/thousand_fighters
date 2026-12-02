// What every code-drawn fighter shares, whatever draws it: the move clock, cancels, hit reactions, physics, paint soak.
// The fighter files only decide how a body looks and moves. This is the part the game's sim would own.
import { clamp, FLOOR, WALL, type Capsule, type V } from './geom'
import { Stains } from './stains'
import type { Hit, HitData, Layers, MoveInfo } from './types'

/** Things a fighter can leave in the world: sparks, frames, floor paint. */
export type Effect = { tick(): boolean; draw(L: Omit<Layers, 'body'> & { bg: CanvasRenderingContext2D }): void }
export interface World {
  spawn(e: Effect): void
  /** Paint left on the floor. Stays for the round. */
  splat(x: number, col: string, r: number): void
  shake(n: number): void
  readonly tick: number
}

export const total = (m: MoveInfo) => m.su + m.ac + m.rc
const RANK = { move: 0, normal: 0, grab: 0, special: 1, super: 2 } as const
export const GRAVITY = 0.62

export abstract class Base<M extends MoveInfo = MoveInfo> {
  abstract readonly name: string
  abstract get moves(): M[]
  /** One-line pitch for the panel. */
  abstract readonly blurb: string
  /** Paint fighters soak others; they do not get soaked themselves. */
  soakable = true
  usesGL = false
  /** Pushbox half width. */
  width = 32
  x = 480; face: 1 | -1 = 1
  /** Height of the feet above the floor. */
  lift = 0
  vx = 0; vy = 0
  hp = 1000
  stun = 0
  /** Blockstun. */
  bstun = 0
  /** Knocked down: on the floor, cannot act. */
  down = 0
  /** Held by a grab or a hook: the holder places this fighter each frame. */
  held: Base | null = null
  soak = 0
  stains = new Stains()
  /** Demo option: block anything that is blockable while idle. */
  autoBlock = false
  world!: World
  opp!: Base
  m!: M
  t = 0
  /** The current move connected (hit or block). Specials can cancel off it. */
  didHit = false
  private lastHit = new Map<string, number>()
  walkV = 1.2
  homeX = 480
  walkPh = 0
  private wasAir = false

  find(id: string) { return this.moves.find(m => m.id === id) }
  /** The floor line this fighter stands on, in stage y. */
  get ground() { return FLOOR - this.lift }
  /** Body-local (x forward, y up) to stage. */
  S = (q: V): V => [this.x + this.face * q[0], FLOOR - this.lift - q[1]]

  canAct() { return this.stun <= 0 && this.bstun <= 0 && !this.held && this.down <= 0 }
  inAir() { return this.lift > 0.01 || this.vy > 0 }
  busy() { return !this.m.loop && (this.t < total(this.m) || (!!this.m.air && this.inAir())) }
  remaining() { return Math.max(0, total(this.m) - this.t) }

  play(id: string): boolean {
    const m = this.find(id); if (!m || !this.canAct()) return false
    if (m.air && !this.inAir()) return false
    if (!m.air && this.inAir() && !m.loop) return false
    if (this.busy() && !this.cancelOK(m)) return false
    if (!this.canStart(m)) return false
    if (m.id === 'walk' && this.m.id !== 'walk') this.homeX = this.x
    this.m = m; this.t = 0; this.didHit = false; this.lastHit.clear()
    const go = (m as MoveInfo & { go?: [number, number] }).go
    if (go) { this.vx = go[0] * this.face; if (go[1]) { this.vy = go[1]; this.lift = Math.max(this.lift, 0.5) } }
    this.onStart(m)
    return true
  }
  /** Cancel rules from the audit: strings on whiff inside a window, specials and supers off a connected normal, jump off a launcher. */
  cancelOK(next: M) {
    const m = this.m, t = this.t, end = m.su + m.ac
    if (t < m.su) return false
    if (m.next?.includes(next.id) && t >= end - 1 && t <= end + 12) return true
    if (!this.didHit || t > end + 16) return false
    if (next.id === 'jump' && m.jc) return true
    return RANK[next.kind ?? 'normal'] > RANK[m.kind ?? 'normal'] && next.kind !== 'grab'
  }
  protected canStart(_m: M) { return true }
  protected onStart(_m: M) {}

  /** May this hitbox hit now? One hit per tag per move, or every `rehit` frames. */
  mayHit(h: Hit) {
    const last = this.lastHit.get(h.tag)
    return last === undefined || (!!h.hit.rehit && this.world.tick - last >= h.hit.rehit)
  }
  /** The match calls this when one of this fighter's hitboxes connects. */
  connect(h: Hit, victim: Base, blocked: boolean) { this.lastHit.set(h.tag, this.world.tick); this.didHit = true; this.landed(h.tag, victim, blocked) }
  /** Fighter-specific follow-up when a box connects (a hook catches, a projectile pops). */
  landed(_tag: string, _victim: Base, _blocked: boolean) {}

  isBlocking(h: HitData) {
    if (h.unblockable) return false
    if (this.m.id === 'block' && this.t < total(this.m) + 1) return true
    return this.bstun > 0 || (this.autoBlock && !this.busy() && this.canAct() && !this.inAir())
  }
  /** Counters (Mona Lisa) get a look at a hit before it lands. Return true to eat it. */
  tryCounter(_h: Hit, _from: Base) { return false }

  react(h: HitData, from: Base, at: V, blocked: boolean, rem: number) {
    const away = this.x >= from.x ? 1 : -1
    if (blocked) {
      this.bstun = Math.max(6, rem + (h.adv?.[1] ?? -2))
      this.vx = away * (h.kb ?? 2) * 0.7
      return
    }
    this.hp = Math.max(0, this.hp - h.dmg)
    const juggle = this.inAir()
    this.stun = h.stun ?? Math.max(10, rem + (h.adv?.[0] ?? 2))
    if (this.soakable && h.soak) {
      this.soak = Math.min(1, this.soak + h.soak)
      this.stains.add(this.hurt(), at, h.col ?? '#b8323f', 8 + 14 * h.soak)
      if (this.soak > 0.5) this.stun += 4 // soaked: heavier, slower to recover
    }
    this.vx = away * (h.kb ?? 1.5)
    if (h.lift) { this.vy = h.lift; this.lift = Math.max(this.lift, 1) } else if (juggle) { this.vy = Math.max(this.vy, 4.5) }
    this.m = this.moves[0]; this.t = 0
    this.onStruck(at, h)
  }
  protected onStruck(_at: V, _h: HitData) {}

  /** Walk speed after paint soak. */
  get speed() { return 1 - this.soak * 0.45 }

  /** Run once at the top of each fighter's tick. */
  protected baseTick() {
    this.t++
    if (this.stun > 0) this.stun--
    if (this.bstun > 0) this.bstun--
    if (this.down > 0) this.down--
    const m = this.m
    if (!m.loop && this.t >= total(m) && !(m.air && this.inAir())) { this.m = this.moves[0]; this.t = 0 }
    if (this.m.id === 'walk' && !this.held) {
      this.x += this.walkV * this.speed
      const near = this.opp && Math.abs(this.opp.x - this.x) < this.width + this.opp.width + 30 && Math.sign(this.opp.x - this.x) === Math.sign(this.walkV)
      if (Math.abs(this.x - this.homeX) > 70 || near) this.walkV = -this.walkV
      this.walkPh += this.walkV * 0.075 * this.face
    }
    if (!this.held) {
      this.x += this.vx
      this.vx *= this.inAir() ? 0.985 : 0.8
      if (Math.abs(this.vx) < 0.05) this.vx = 0
      if (this.inAir()) {
        this.lift += this.vy; this.vy -= GRAVITY
        if (this.stun > 0) this.stun = Math.max(this.stun, 2) // stays stunned until it lands
        if (this.lift <= 0) {
          this.lift = 0; this.vy = 0
          if (this.stun > 0) { this.stun = 0; this.down = 26 } // a juggle ends in a knockdown
          if (this.m.air) { this.m = this.moves[0]; this.t = 0 }
        }
      }
    }
    this.x = clamp(this.x, WALL[0], WALL[1])
    this.wasAir = this.inAir()
    this.soak = Math.max(0, this.soak - 0.0012)
    this.stains.tick(this.soak)
    if (this.opp && !this.busy() && this.canAct() && !this.inAir()) this.face = this.opp.x >= this.x ? 1 : -1
  }
  /** 0..1 how hard the fighter is recoiling, for drawing. */
  get recoil() { return this.held ? 1 : this.down > 0 ? 1 : clamp(this.stun / 10, 0, 1) }
  landedNow() { return !this.wasAir }

  abstract tick(): void
  abstract hurt(): Capsule[]
  abstract hit(): Hit[]
  abstract draw(L: Layers): void
  abstract spec(): unknown
  remix(_rng: () => number) {}
}
