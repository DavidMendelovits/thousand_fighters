import type { Capsule, V } from './geom'

/** Frame data comes straight from the fighter JSON in /fighters, so the demo times moves like the game does. */
export type MoveInfo = { id: string; name: string; input: string; su: number; ac: number; rc: number; loop?: boolean }

export type Layers = {
  /** This fighter's own 2D layer (Faro). Palimpsest draws with WebGL instead. */
  body: CanvasRenderingContext2D
  /** Light and sparks, composited with CSS screen blend so glows add over everything. */
  fx: CanvasRenderingContext2D
}

export interface CodeFighter {
  readonly name: string
  readonly moves: MoveInfo[]
  x: number
  face: 1 | -1
  play(id: string): void
  busy(): boolean
  tick(): void
  state(): { move: MoveInfo; t: number }
  /** Hurtboxes, built every frame from the same shapes that get drawn. */
  hurt(): Capsule[]
  /** Live hitboxes: the striking part during active frames, plus any projectile. Each has a tag so a hit counts once. */
  hit(): Capsule[]
  /** Called when one of this fighter's hitboxes connects. */
  landed(tag: string): void
  /** Called when this fighter is hit at a point. */
  struck(at: V): void
  remix(rng: () => number): void
  spec(): unknown
}

export const phase = (m: MoveInfo, t: number) => (m.loop ? 'loop' : t < m.su ? 'startup' : t < m.su + m.ac ? 'active' : 'recovery')
