// Domain contracts (audit section 6.1) as zod schemas. Everything that crosses a boundary (model output, HTTP body,
// storage) is parsed with one of these.
import { z } from 'zod'

export const BODY_PLANS = ['biped', 'quadruped', 'blob', 'floater', 'serpent', 'duo'] as const
export const BodyPlanId = z.enum(BODY_PLANS)
export type BodyPlanId = z.infer<typeof BodyPlanId>

/** Fighter-local integer pixels, facing right. Origin is the floor anchor, x forward, y up. x0 < x1, y0 < y1. */
export const Rect = z.object({ x0: z.number().int(), y0: z.number().int(), x1: z.number().int(), y1: z.number().int() })
export type Rect = z.infer<typeof Rect>

export const Bone = z.object({
  name: z.string(),
  parent: z.string().nullable(),
  length: z.number(),
  restAngle: z.number(),
})
export type Bone = z.infer<typeof Bone>

export const BodyPlan = z.object({
  plan: BodyPlanId,
  proportions: z.object({
    height: z.number().min(0.5).max(2),
    bulk: z.number().min(0.5).max(2),
    reach: z.number().min(0.5).max(2),
  }),
  bones: z.array(Bone).min(1).max(40),
  /** Standing height in px on the normalized canvas. Every frame is scaled to this. */
  referenceHeight: z.number().int().min(40).max(400),
})
export type BodyPlan = z.infer<typeof BodyPlan>

export const Palette = z.object({ main: z.string(), alt: z.string(), trim: z.string(), skin: z.string() })
export type Palette = z.infer<typeof Palette>

export const Concept = z.object({
  name: z.string().min(1).max(60),
  bio: z.string().min(1).max(1200),
  bodyPlanHint: BodyPlanId,
  palette: Palette,
  artDirection: z.string().max(800),
})
export type Concept = z.infer<typeof Concept>

export const MOVE_ROLES = ['starter', 'linker', 'launcher', 'ender', 'special', 'utility'] as const
export const MoveRole = z.enum(MOVE_ROLES)
export type MoveRole = z.infer<typeof MoveRole>

export const Button = z.enum(['light', 'heavy', 'special1', 'special2', 'grab'])
export const Direction = z.enum(['neutral', 'forward', 'back', 'down', 'up'])
export const CancelOn = z.enum(['hit', 'block', 'whiff', 'any'])
export const StrikeRegion = z.enum(['forward', 'up', 'down', 'around'])
export type StrikeRegion = z.infer<typeof StrikeRegion>

const span = { from: z.number().int().min(0), to: z.number().int().min(0) }

export const Hit = z.object({
  damage: z.number().min(0).max(400),
  level: z.enum(['mid', 'low', 'overhead', 'unblockable']),
  /** Authoring rule: write advantage, not stun. The compiler derives stun from it. */
  advHit: z.number().int().min(-40).max(120),
  advBlock: z.number().int().min(-60).max(30),
  hitstop: z.number().int().min(0).max(30),
  pushback: z.object({ attacker: z.number(), defender: z.number() }),
  launch: z.object({ x: z.number(), y: z.number() }).optional(),
  effects: z.array(z.string()).default([]),
})
export type Hit = z.infer<typeof Hit>

export const Move = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .max(40),
  name: z.string().min(1).max(60),
  role: MoveRole,
  tags: z.array(z.string()).default([]),
  input: z.object({
    button: Button,
    direction: Direction.default('neutral'),
    context: z.enum(['ground', 'air', 'string']).default('ground'),
  }),
  /** Total length in 60Hz ticks. Startup, active and recovery are derived from the hitbox windows. */
  frames: z.number().int().min(4).max(180),
  /** How many frames of art are drawn for the move. */
  artFrames: z.number().int().min(2).max(8).default(4),
  /** Art direction for the frames, in plain words. */
  description: z.string().max(600).default(''),
  anim: z
    .array(z.object({ frame: z.number().int().min(0), pose: z.string(), ease: z.string().optional() }))
    .default([]),
  /** Intent: when the move hits and roughly where. The geometry itself is traced from the art per frame. */
  hitboxes: z.array(z.object({ ...span, region: StrikeRegion, rect: Rect })).default([]),
  hurtboxes: z.array(z.object({ ...span, mode: z.enum(['default', 'low', 'invulnerable']) })).default([]),
  hit: Hit.optional(),
  cancels: z.array(z.object({ ...span, on: CancelOn, into: z.array(z.string()).min(1) })).default([]),
  motion: z.array(z.object({ ...span, dx: z.number(), dy: z.number() })).default([]),
  events: z
    .array(
      z.object({
        frame: z.number().int().min(0),
        type: z.enum(['spawn', 'teleport', 'buff', 'sound', 'vfx', 'form']),
        data: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .default([]),
  props: z
    .object({
      armor: z.object({ ...span, hits: z.number().int().min(1) }).optional(),
      invulnerable: z.object(span).optional(),
    })
    .default({}),
  /** Declared size change. "grow 1.5x" is { scale: 1.5, ramp: true }. The normalizer keeps it. */
  size: z.object({ scale: z.number().min(0.4).max(3), ramp: z.boolean().default(false) }).optional(),
})
export type Move = z.infer<typeof Move>

export const RouteEdge = z.object({
  from: z.string(),
  to: z.string(),
  input: z.object({ button: Button, direction: Direction.default('neutral') }),
  window: z.tuple([z.number().int().min(0), z.number().int().min(0)]),
  on: CancelOn,
})
export type RouteEdge = z.infer<typeof RouteEdge>

export const Moveset = z.object({
  moves: z.array(Move).min(1).max(40),
  routes: z.object({ edges: z.array(RouteEdge).default([]) }).default({ edges: [] }),
})
export type Moveset = z.infer<typeof Moveset>

export const Stats = z.object({ hp: z.number(), speed: z.number(), power: z.number(), jump: z.number() })

/** Fighter source: what a person or a generator writes. The export job compiles it to the build format. */
export const FighterSpec = z.object({
  id: z.string(),
  name: z.string(),
  bio: z.string(),
  body: BodyPlan,
  entities: z.array(
    z.object({ id: z.number().int(), kind: z.enum(['fighter', 'helper', 'projectile']), name: z.string() }),
  ),
  stats: Stats,
  resources: z.object({ meter: z.number().default(100) }).default({ meter: 100 }),
  moves: z.array(Move),
  routes: z.object({ edges: z.array(RouteEdge) }),
  art: z.object({
    referenceSheet: z.string().nullable(),
    frames: z.record(z.string(), z.array(z.string())),
    effects: z.record(z.string(), z.array(z.string())).default({}),
  }),
})
export type FighterSpec = z.infer<typeof FighterSpec>

export const Brief = z.object({
  text: z.string().min(1).max(4000),
  seed: z.number().int().default(1),
  archetype: z.string().optional(),
})
export type Brief = z.infer<typeof Brief>

/** The normalized canvas every frame ends up on. */
export const CANVAS = { width: 256, height: 256, floorY: 228, anchorX: 112, referenceHeight: 110 } as const
export type Canvas = { width: number; height: number; floorY: number; anchorX: number }

// ---- derived frame data ------------------------------------------------------------------------------------

export type Phases = { startup: number; active: number; recovery: number; hasHit: boolean }

/** Startup, active and recovery in ticks, derived from the hitbox windows. A move with no hitbox is all startup. */
export function phases(m: Pick<Move, 'frames' | 'hitboxes'>): Phases {
  if (!m.hitboxes.length) return { startup: m.frames, active: 0, recovery: 0, hasHit: false }
  const first = Math.min(...m.hitboxes.map((h) => h.from))
  const last = Math.min(m.frames - 1, Math.max(...m.hitboxes.map((h) => h.to)))
  return {
    startup: first,
    active: Math.max(1, last - first + 1),
    recovery: Math.max(0, m.frames - 1 - last),
    hasHit: true,
  }
}

export type ArtFrame = {
  index: number
  tick: number
  phase: 'startup' | 'active' | 'recovery'
  /** 0..1 inside its phase */ u: number
}

/** Which tick each drawn frame stands for. Frame 0 is the start pose, the active window always gets a frame. */
export function artPlan(m: Pick<Move, 'frames' | 'hitboxes' | 'artFrames'>): ArtFrame[] {
  const p = phases(m),
    n = m.artFrames
  if (!p.hasHit)
    return Array.from({ length: n }, (_, i) => ({
      index: i,
      tick: Math.round((i * (m.frames - 1)) / Math.max(1, n - 1)),
      phase: 'startup' as const,
      u: n > 1 ? i / (n - 1) : 0,
    }))
  const nActive = n >= 6 ? 2 : 1
  const nStartup = Math.max(1, Math.min(n - nActive - 1, Math.round((n - nActive) / 2)))
  const nRecovery = Math.max(0, n - nActive - nStartup)
  const out: ArtFrame[] = []
  for (let i = 0; i < nStartup; i++)
    out.push({
      index: out.length,
      tick: Math.round((i * p.startup) / nStartup),
      phase: 'startup',
      u: nStartup > 1 ? i / (nStartup - 1) : 0,
    })
  for (let i = 0; i < nActive; i++)
    out.push({
      index: out.length,
      tick: p.startup + Math.round((i * (p.active - 1)) / Math.max(1, nActive - 1 || 1)),
      phase: 'active',
      u: nActive > 1 ? i / (nActive - 1) : 0,
    })
  for (let i = 0; i < nRecovery; i++)
    out.push({
      index: out.length,
      tick: Math.min(m.frames - 1, p.startup + p.active + Math.round(((i + 1) * p.recovery) / (nRecovery + 1))),
      phase: 'recovery',
      u: (i + 1) / (nRecovery + 1),
    })
  return out
}

/** The drawn frame shown on a given tick: the last one whose tick is at or before it. */
export function artFrameAt(plan: ArtFrame[], tick: number): number {
  let best = 0
  for (const f of plan) if (f.tick <= tick) best = f.index
  return best
}

/** Declared scale for a drawn frame. 1 unless the move declares a size change. */
export function declaredScale(m: Pick<Move, 'size' | 'artFrames'>, index: number): number {
  if (!m.size) return 1
  if (!m.size.ramp) return m.size.scale
  return 1 + (m.size.scale - 1) * (m.artFrames > 1 ? index / (m.artFrames - 1) : 1)
}
