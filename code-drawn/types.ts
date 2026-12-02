import type { Capsule, V } from './geom'

/**
 * A move as the demo sees it. This follows the audit doc's timeline model (section 6.1) in a reduced form:
 * input, frame counts, what it can cancel into, and a group so the UI can lay out a full moveset.
 */
export type MoveInfo = {
  id: string
  name: string
  /** Shown on the button: the input in the game's notation (5L, 6H, 236S1...). */
  input: string
  su: number
  ac: number
  rc: number
  loop?: boolean
  /** Where the move sits in the standard layout. */
  group?: Group
  /** Air move: only from the air, and landing ends it. */
  air?: boolean
  /** Dial-string follow-ups. Strings come out on whiff (MK style), inside the cancel window. */
  next?: string[]
  /** Normals cancel into specials and supers on hit or block. */
  kind?: 'normal' | 'special' | 'super' | 'grab' | 'move'
  /** Can cancel into a jump on hit (launchers). */
  jc?: boolean
  /** Combo-route role from the audit: starter, linker, launcher, ender. */
  role?: 'starter' | 'linker' | 'launcher' | 'ender'
  /** One line on what it does, for the move list. */
  note?: string
}
export type Group = 'Movement' | 'Normals' | 'Aerials' | 'Grabs' | 'Special 1' | 'Special 2' | 'Super' | 'Art forms' | 'Signature'

/** What a hit does. Advantage is authored, stun is derived from it (audit 6.1). */
export type HitData = {
  dmg: number
  /** Frame advantage on hit and on block, measured from the end of the attacker's move. */
  adv?: [number, number]
  /** Fixed hitstun, for projectiles and grabs that do not follow the attacker's move timing. */
  stun?: number
  /** Knockback in px per frame (away from the attacker). */
  kb?: number
  /** Launch speed upward. */
  lift?: number
  /** Paint that soaks into the target, 0..1. */
  soak?: number
  /** Hitstop frames. */
  stop?: number
  low?: boolean
  unblockable?: boolean
  /** Hits again every n frames while the box is out. */
  rehit?: number
  /** Stain and spark colour. */
  col?: string
}
export type Hit = Capsule & { hit: HitData }

export type Layers = {
  /** This fighter's own 2D canvas. Stains paint onto it with source-atop, so they only land on this fighter. */
  body: CanvasRenderingContext2D
  /** Normal-blend layer above every fighter (the anchor's hook, gilded frames, paper). */
  over: CanvasRenderingContext2D
  /** Light, lasers and sparks, composited with CSS screen blend. */
  fx: CanvasRenderingContext2D
  /** Shared WebGL canvas for shader fighters. */
  gl: WebGLRenderingContext | null
  scale: number
  time: number
}

export const phase = (m: MoveInfo, t: number) => (m.loop ? 'loop' : t < m.su ? 'startup' : t < m.su + m.ac ? 'active' : 'recovery')
export type { V }
