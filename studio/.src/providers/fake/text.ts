// Deterministic stand-ins for the text model: a concept, a body plan and a moveset, all seeded from the brief.
import {
  CANVAS,
  type BodyPlan,
  type BodyPlanId,
  type Bone,
  type Concept,
  type Move,
  type Moveset,
  type Rect,
  type StrikeRegion,
} from '../../core/schema'
import { rng, seedOf, slug } from '../../core/util'
import { fakeLimb, fakeVariant, poseOf, standingHeight, type Part } from './poses'

const PLAN_WORDS: [RegExp, BodyPlanId][] = [
  [/blob|slime|ooze|jelly|amoeba|paint|puddle|goo/i, 'blob'],
  [/tentacle|squid|octopus|kraken|snake|serpent|eel|worm|vine/i, 'serpent'],
  [/wolf|dog|cat|tiger|lion|bear|horse|beast|hound|boar|lizard|quadruped/i, 'quadruped'],
  [/ghost|spirit|wraith|float|specter|spectre|genie|phantom/i, 'floater'],
  [/twin|duo|pair|siblings|tag team/i, 'duo'],
]

const hsl = (h: number, s: number, l: number): string => {
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
      .toString(16)
      .padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`
}

const TITLES = [
  'the Unbowed',
  'of the Low Tide',
  'the Patient',
  'Last of the Ring',
  'the Loud',
  'of Nine Gates',
  'the Borrowed',
  'Who Stayed',
]

export function fakeConcept(brief: string, seed: number): Concept {
  const r = rng(seedOf(brief) ^ seed)
  const plan = PLAN_WORDS.find(([re]) => re.test(brief))?.[1] ?? 'biped'
  const words = brief
    .replace(/[^a-zA-Z ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3)
  const base = words.length ? words[Math.floor(r() * words.length)] : 'Fighter'
  const name = `${base[0].toUpperCase()}${base.slice(1).toLowerCase()} ${TITLES[Math.floor(r() * TITLES.length)]}`
  const hue = Math.floor(r() * 360)
  return {
    name,
    bio: `${name}. ${brief.trim().replace(/\.$/, '')}. Fights at mid range, wins by making the other fighter guess wrong twice in a row.`,
    bodyPlanHint: plan,
    palette: {
      main: hsl(hue, 0.55, 0.42),
      alt: hsl((hue + 30) % 360, 0.5, 0.3),
      trim: hsl((hue + 180) % 360, 0.8, 0.62),
      skin: hsl((hue + 12) % 360, 0.35, 0.68),
    },
    artDirection: 'Flat colours, dark outline, side view facing right, full body in frame, plain empty background.',
  }
}

/** The prose the fake streams for a concept: a few sentences, then the JSON the parser reads. */
export function conceptText(c: Concept): string {
  return [
    `${c.name}.`,
    '',
    c.bio,
    '',
    `Body plan: ${c.bodyPlanHint}. Silhouette reads from across the room: one strong shape, one accent colour.`,
    `Game plan: a fast poke to start, a slower hit that links, one launcher, one ender, and two specials that change the spacing.`,
    '',
    '```json',
    JSON.stringify(c, null, 2),
    '```',
  ].join('\n')
}

const BONES: Record<BodyPlanId, [string, string | null, number, number][]> = {
  biped: [
    ['hip', null, 0, 0],
    ['spine', 'hip', 30, 90],
    ['head', 'spine', 14, 90],
    ['armF.upper', 'spine', 14, -55],
    ['armF.fore', 'armF.upper', 14, 55],
    ['armB.upper', 'spine', 13, -118],
    ['armB.fore', 'armB.upper', 12, 20],
    ['legF.thigh', 'hip', 23, -72],
    ['legF.shin', 'legF.thigh', 23, -84],
    ['legB.thigh', 'hip', 23, -108],
    ['legB.shin', 'legB.thigh', 23, -96],
  ],
  quadruped: [
    ['spine', null, 46, 0],
    ['head', 'spine', 17, 28],
    ['tail', 'spine', 30, 150],
    ['legFL', 'spine', 33, -90],
    ['legFR', 'spine', 33, -90],
    ['legHL', 'spine', 33, -90],
    ['legHR', 'spine', 33, -90],
  ],
  blob: [
    ['mass', null, 30, 0],
    ['pod', 'mass', 46, 0],
  ],
  floater: [
    ['torso', null, 64, 90],
    ['head', 'torso', 15, 85],
    ['handF', 'torso', 29, -50],
    ['handB', 'torso', 25, -125],
  ],
  serpent: [
    ['body', null, 17, 0],
    ['t1', 'body', 46, 45],
    ['t2', 'body', 46, 135],
    ['t3', 'body', 46, 225],
    ['t4', 'body', 46, 315],
  ],
  duo: [
    ['a.hip', null, 0, 0],
    ['a.spine', 'a.hip', 25, 90],
    ['b.hip', null, 0, 0],
    ['b.spine', 'b.hip', 23, 90],
  ],
}

export function fakeBodyPlan(plan: BodyPlanId, seed: number): BodyPlan {
  const r = rng(seed ^ 0x51ed)
  const bones: Bone[] = BONES[plan].map(([name, parent, length, restAngle]) => ({ name, parent, length, restAngle }))
  return {
    plan,
    proportions: { height: 1, bulk: +(0.9 + r() * 0.3).toFixed(2), reach: +(0.9 + r() * 0.3).toFixed(2) },
    bones,
    referenceHeight: CANVAS.referenceHeight,
  }
}

// ---- moveset -------------------------------------------------------------------------------------------------

type Tpl = {
  id: string
  name: string
  role: Move['role']
  button: Move['input']['button']
  direction: Move['input']['direction']
  region: StrikeRegion
  frames: number
  from: number
  to: number
  damage: number
  advHit: number
  advBlock: number
  level: 'mid' | 'low' | 'overhead'
  launch?: boolean
  tags: string[]
  cancelInto?: string[]
  lunge?: number
  grow?: number
  effect?: boolean
  noHit?: boolean
  describe: string
}

const TEMPLATES: Tpl[] = [
  {
    id: 'jab',
    name: 'Jab',
    role: 'starter',
    button: 'light',
    direction: 'neutral',
    region: 'forward',
    frames: 17,
    from: 4,
    to: 6,
    damage: 30,
    advHit: 5,
    advBlock: -1,
    level: 'mid',
    tags: ['normal', 'light'],
    cancelInto: ['normal', 'special'],
    describe: 'A short, fast straight strike at chest height.',
  },
  {
    id: 'strong',
    name: 'Strong Hit',
    role: 'linker',
    button: 'heavy',
    direction: 'neutral',
    region: 'forward',
    frames: 30,
    from: 9,
    to: 12,
    damage: 70,
    advHit: 3,
    advBlock: -5,
    level: 'mid',
    tags: ['normal', 'heavy'],
    cancelInto: ['special', 'launcher', 'ender'],
    lunge: 14,
    describe: 'A committed heavy strike with the whole body behind it.',
  },
  {
    id: 'low-poke',
    name: 'Low Poke',
    role: 'starter',
    button: 'light',
    direction: 'down',
    region: 'down',
    frames: 22,
    from: 6,
    to: 8,
    damage: 35,
    advHit: 2,
    advBlock: -3,
    level: 'low',
    tags: ['normal', 'light', 'low'],
    cancelInto: ['normal', 'special'],
    describe: 'A quick strike aimed at the shins.',
  },
  {
    id: 'riser',
    name: 'Riser',
    role: 'launcher',
    button: 'heavy',
    direction: 'down',
    region: 'up',
    frames: 34,
    from: 8,
    to: 12,
    damage: 60,
    advHit: 30,
    advBlock: -12,
    level: 'mid',
    launch: true,
    tags: ['normal', 'heavy', 'launcher'],
    cancelInto: ['special'],
    describe: 'An upward strike that lifts the opponent off the floor.',
  },
  {
    id: 'closer',
    name: 'Closer',
    role: 'ender',
    button: 'heavy',
    direction: 'forward',
    region: 'forward',
    frames: 42,
    from: 14,
    to: 18,
    damage: 110,
    advHit: 40,
    advBlock: -9,
    level: 'overhead',
    tags: ['normal', 'heavy', 'ender'],
    lunge: 20,
    describe: 'A big overhead finisher that knocks down.',
  },
  {
    id: 'burst',
    name: 'Burst',
    role: 'special',
    button: 'special1',
    direction: 'neutral',
    region: 'around',
    frames: 40,
    from: 12,
    to: 20,
    damage: 90,
    advHit: 20,
    advBlock: -14,
    level: 'mid',
    tags: ['special'],
    describe: 'Everything thrown outward at once.',
  },
  {
    id: 'swell',
    name: 'Swell',
    role: 'utility',
    button: 'special2',
    direction: 'down',
    region: 'forward',
    frames: 48,
    from: 0,
    to: 0,
    damage: 0,
    advHit: 0,
    advBlock: 0,
    level: 'mid',
    tags: ['special', 'buff'],
    grow: 1.5,
    noHit: true,
    describe: 'Grows to one and a half times normal size.',
  },
  {
    id: 'toss',
    name: 'Toss',
    role: 'special',
    button: 'special1',
    direction: 'forward',
    region: 'forward',
    frames: 44,
    from: 14,
    to: 16,
    damage: 55,
    advHit: 6,
    advBlock: -4,
    level: 'mid',
    tags: ['special', 'projectile'],
    effect: true,
    describe: 'Throws a projectile forward. The projectile is its own piece, apart from the body.',
  },
  {
    id: 'rush',
    name: 'Rush',
    role: 'special',
    button: 'special2',
    direction: 'forward',
    region: 'forward',
    frames: 36,
    from: 10,
    to: 16,
    damage: 80,
    advHit: 12,
    advBlock: -10,
    level: 'mid',
    tags: ['special'],
    lunge: 60,
    describe: 'A long advancing strike that covers half the screen.',
  },
  {
    id: 'sky-hit',
    name: 'Sky Hit',
    role: 'linker',
    button: 'heavy',
    direction: 'up',
    region: 'up',
    frames: 28,
    from: 7,
    to: 10,
    damage: 55,
    advHit: 8,
    advBlock: -6,
    level: 'mid',
    tags: ['normal', 'heavy'],
    cancelInto: ['special', 'ender'],
    describe: 'A rising strike that hits tall and jumping opponents.',
  },
]

function feetX(parts: Part[]): number {
  const bottom = Math.min(...parts.map((p) => Math.min(p.y0 - p.r0, p.y1 - p.r1)))
  const top = Math.max(...parts.map((p) => Math.max(p.y0 + p.r0, p.y1 + p.r1)))
  const band = bottom + 0.1 * (top - bottom)
  const xs: number[] = []
  for (const p of parts) {
    if (p.y0 - p.r0 < band) xs.push(p.x0)
    if (p.y1 - p.r1 < band) xs.push(p.x1)
  }
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0
}

/** Where a move is meant to hit, in fighter-local px, read off the same geometry the fake image provider draws. */
export function intentRect(
  plan: BodyPlanId,
  t: Pick<Tpl, 'region' | 'id' | 'button' | 'grow'>,
  referenceHeight: number,
): Rect {
  const pose = poseOf({
    plan,
    strike: 1,
    windup: 0,
    region: t.region,
    limb: fakeLimb(t.button),
    variant: fakeVariant(t.id),
  })
  const f = (referenceHeight / standingHeight(plan)) * (t.grow ?? 1)
  const b = pose.strikeBox ?? { x0: 10, y0: 30, x1: 60, y1: 70 }
  const fx = feetX(pose.parts),
    bottom = Math.min(...pose.parts.map((p) => Math.min(p.y0 - p.r0, p.y1 - p.r1)))
  const pad = 9
  return {
    x0: Math.round((b.x0 - fx) * f) - pad,
    y0: Math.max(0, Math.round((b.y0 - bottom) * f) - pad),
    x1: Math.round((b.x1 - fx) * f) + pad,
    y1: Math.round((b.y1 - bottom) * f) + pad,
  }
}

export type FakeMovesetOpts = {
  plan: BodyPlanId
  moves: number
  seed: number
  referenceHeight: number
  /** 'b' writes a deliberately lopsided moveset so scores differ between fake models */ flavor?: 'a' | 'b'
}

export function fakeMoveset(o: FakeMovesetOpts): Moveset {
  const r = rng(o.seed ^ 0xa11ce)
  const n = Math.max(3, Math.min(TEMPLATES.length, o.moves))
  const picks = TEMPLATES.slice(0, n)
  const jit = (v: number, by: number): number => v + Math.round((r() - 0.5) * 2 * by)
  const moves: Move[] = picks.map((t) => {
    const from = t.noHit ? 0 : jit(t.from, 1),
      len = t.to - t.from
    const lopsided = o.flavor === 'b'
    const m: Move = {
      id: t.id,
      name: t.name,
      role: lopsided && t.role === 'ender' ? 'linker' : t.role,
      tags: t.tags,
      input: { button: t.button, direction: t.direction, context: 'ground' },
      frames: t.frames,
      artFrames: t.frames >= 40 ? 5 : 4,
      description: t.describe,
      anim: [
        { frame: 0, pose: 'guard' },
        { frame: Math.max(1, from - 2), pose: 'windup' },
        { frame: from, pose: 'strike' },
        { frame: t.frames - 1, pose: 'guard' },
      ],
      hitboxes: t.noHit
        ? []
        : [{ from, to: from + len, region: t.region, rect: intentRect(o.plan, t, o.referenceHeight) }],
      hurtboxes: [],
      hit: t.noHit
        ? undefined
        : {
            damage: lopsided && t.id === 'jab' ? 95 : jit(t.damage, 4),
            level: t.level,
            advHit: t.advHit,
            advBlock: lopsided && t.id === 'jab' ? 4 : t.advBlock,
            hitstop: t.damage >= 90 ? 12 : t.damage >= 60 ? 9 : 6,
            pushback: { attacker: 2, defender: Math.round(4 + t.damage / 12) },
            launch: t.launch ? { x: 2, y: 14 } : undefined,
            effects: [],
          },
      cancels:
        t.cancelInto && !t.noHit
          ? [{ from, to: Math.min(t.frames - 1, from + len + 6), on: 'hit', into: t.cancelInto }]
          : [],
      motion: t.lunge ? [{ from: Math.max(0, from - 4), to: from + len, dx: t.lunge / (len + 5), dy: 0 }] : [],
      events: [
        ...(t.effect
          ? [{ frame: from, type: 'spawn' as const, data: { entity: 'projectile', motion: 'straight' } }]
          : []),
        ...(t.grow ? [{ frame: 20, type: 'form' as const, data: { scale: t.grow } }] : []),
      ],
      props: {},
      size: t.grow ? { scale: t.grow, ramp: true } : undefined,
    }
    return m
  })
  const has = (id: string) => moves.some((m) => m.id === id)
  const edge = (from: string, to: string, on: 'hit' | 'block' | 'any' = 'hit') => {
    const a = moves.find((m) => m.id === from)!,
      b = moves.find((m) => m.id === to)!
    const h = a.hitboxes[0]
    return {
      from,
      to,
      input: { button: b.input.button, direction: b.input.direction },
      window: [h ? h.from : 0, Math.min(a.frames - 1, (h ? h.to : 0) + 6)] as [number, number],
      on,
    }
  }
  const want: [string, string][] = [
    ['jab', 'strong'],
    ['jab', 'low-poke'],
    ['low-poke', 'strong'],
    ['strong', 'riser'],
    ['strong', 'closer'],
    ['riser', 'closer'],
    ['jab', 'burst'],
    ['strong', 'toss'],
    ['riser', 'burst'],
    ['sky-hit', 'closer'],
    ['low-poke', 'rush'],
    ['strong', 'sky-hit'],
  ]
  const edges = want.filter(([a, b]) => has(a) && has(b)).map(([a, b]) => edge(a, b))
  return { moves, routes: { edges: o.flavor === 'b' ? edges.slice(0, 3) : edges } }
}

export function fakeReview(ms: Moveset, seed: number): { score: number; notes: string[] } {
  const r = rng(seed ^ ms.moves.length)
  const roles = new Set(ms.moves.map((m) => m.role))
  const notes = [
    roles.has('launcher') ? 'Has a launcher, so juggles exist.' : 'No launcher: combos stay on the ground.',
    ms.routes.edges.length >= ms.moves.length
      ? 'Routes branch enough to mix up.'
      : 'Few routes: strings will feel flat.',
  ]
  return { score: +(0.55 + 0.1 * roles.size * 0.5 + r() * 0.1).toFixed(2), notes }
}

export const fakeFighterId = (name: string): string => slug(name)
