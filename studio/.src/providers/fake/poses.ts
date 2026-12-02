// Procedural fighter silhouettes for the fake image provider. Units: a standing biped is 100 units tall, origin at
// the feet, x forward, y up. The fake text provider reads the same geometry to write each move's intent box, so
// the art and the intent agree unless a defect is injected.
import type { BodyPlanId, Rect, StrikeRegion } from '../../core/schema'
import { lerp, seedOf } from '../../core/util'

export type Part = {
  x0: number
  y0: number
  x1: number
  y1: number
  r0: number
  r1: number
  color: 'main' | 'alt' | 'skin' | 'trim'
}
export type PoseSpec = {
  plan: BodyPlanId
  /** 0..1 how far into the strike the frame is */
  strike: number
  /** 0..1 how wound up */
  windup: number
  region: StrikeRegion
  limb: 'arm' | 'leg'
  /** small per-move variation so two forward strikes are not identical */
  variant: number
}
export type Pose = {
  parts: Part[]
  /** bounds of the striking limb, in units */ strikeBox: Rect | null
  loose?: Part[]
}

const rad = (d: number): number => (d * Math.PI) / 180
const at = (p: [number, number], len: number, deg: number): [number, number] => [
  p[0] + len * Math.cos(rad(deg)),
  p[1] + len * Math.sin(rad(deg)),
]
const cap = (a: [number, number], b: [number, number], r0: number, color: Part['color'], r1 = r0): Part => ({
  x0: a[0],
  y0: a[1],
  x1: b[0],
  y1: b[1],
  r0,
  r1,
  color,
})
const dot = (c: [number, number], r: number, color: Part['color']): Part => cap(c, c, r, color)

const boxOf = (parts: Part[]): Rect => ({
  x0: Math.floor(Math.min(...parts.map((p) => Math.min(p.x0 - p.r0, p.x1 - p.r1)))),
  y0: Math.floor(Math.min(...parts.map((p) => Math.min(p.y0 - p.r0, p.y1 - p.r1)))),
  x1: Math.ceil(Math.max(...parts.map((p) => Math.max(p.x0 + p.r0, p.x1 + p.r1)))),
  y1: Math.ceil(Math.max(...parts.map((p) => Math.max(p.y0 + p.r0, p.y1 + p.r1)))),
})

const strikeAngle = (region: StrikeRegion, v: number): number =>
  (region === 'up' ? 58 : region === 'down' ? -32 : 4) + v * 10

function biped(s: PoseSpec, scale = 1, ox = 0): Pose {
  const k = scale
  const P = (x: number, y: number): [number, number] => [ox + x * k, y * k]
  const lean = 6 + 10 * s.strike - 8 * s.windup
  const hip = P(4 * s.strike - 3 * s.windup, 46)
  const sh = at(hip, 30 * k, 90 - lean)
  const head = at(sh, 14 * k, 90 - lean * 0.5)
  const arm = s.limb === 'arm',
    leg = s.limb === 'leg'
  // a kick does not go as steep as a punch: the leg would fold onto the torso
  const ang = leg ? Math.min(strikeAngle(s.region, s.variant), 36) : strikeAngle(s.region, s.variant)
  // back limbs stay in guard
  const bElbow = at(sh, 13 * k, -118),
    bHand = at(bElbow, 12 * k, 20)
  const bKnee = P(-8, 24),
    bFoot = P(-14, 5)
  // front arm: guard -> pulled back -> thrown
  const upper = arm ? lerp(lerp(-55, -150, s.windup), ang, s.strike) : -55
  const fore = arm ? lerp(lerp(55, 80, s.windup), ang, s.strike) : 55
  const fElbow = at(sh, 14 * k, upper),
    fHand = at(fElbow, 14 * k, fore)
  // front leg: planted -> chambered -> kicked
  const thigh = leg ? lerp(lerp(-72, 15, s.windup), ang, s.strike) : -72
  const shin = leg ? lerp(lerp(-84, -100, s.windup), ang, s.strike) : -84
  const fKnee = at(hip, 23 * k, thigh),
    fFoot = leg ? at(fKnee, 23 * k, shin) : P(13, 5)
  const frontArm = [cap(sh, fElbow, 4.6 * k, 'alt'), cap(fElbow, fHand, 4.2 * k, 'skin')]
  const frontLeg = [cap(hip, leg ? fKnee : P(9, 25), 5.4 * k, 'alt'), cap(leg ? fKnee : P(9, 25), fFoot, 5 * k, 'alt')]
  const parts: Part[] = [
    cap(sh, bElbow, 4.4 * k, 'alt'),
    cap(bElbow, bHand, 4 * k, 'skin'),
    cap(hip, bKnee, 5.4 * k, 'alt'),
    cap(bKnee, bFoot, 5 * k, 'alt'),
    cap(hip, sh, 10 * k, 'main'),
    dot(at(hip, 4 * k, 90 - lean), 10.5 * k, 'trim'),
    dot(head, 9.5 * k, 'skin'),
    ...frontLeg,
    ...frontArm,
  ]
  return { parts, strikeBox: s.strike > 0.5 ? boxOf(arm ? frontArm : frontLeg) : null }
}

function blob(s: PoseSpec): Pose {
  const L = 46 * s.strike
  // a blob sits on the floor, so its low strike goes out nearly flat
  const ang = s.region === 'down' ? -6 + s.variant * 4 : strikeAngle(s.region, s.variant)
  // the pseudopod's area comes out of the body, so the blob keeps its mass
  const A0 = Math.PI * 30 * 26,
    f = Math.sqrt(Math.max(0.5, (A0 - 2 * 8 * L) / A0))
  const squash = 1 + 0.18 * s.windup - 0.08 * s.strike
  const rx = 30 * f * squash,
    ry = (26 * f) / squash
  const c: [number, number] = [2 * s.strike, ry]
  const parts: Part[] = []
  // an ellipse as a fan of circles along its long axis
  for (let i = -4; i <= 4; i++) {
    const u = i / 4,
      x = c[0] + u * (rx - ry * 0.55)
    parts.push(dot([x, c[1]], ry * Math.sqrt(Math.max(0.3, 1 - u * u * 0.45)), 'main'))
  }
  parts.push(
    dot([c[0] + rx * 0.35, c[1] + ry * 0.3], 3.2, 'trim'),
    dot([c[0] + rx * 0.62, c[1] + ry * 0.25], 2.6, 'trim'),
  )
  if (L < 6) return { parts, strikeBox: null }
  const from: [number, number] = [c[0] + rx * 0.5, c[1] + (s.region === 'up' ? ry * 0.4 : 0)]
  const pod = [cap(from, at(from, L + 8, ang), 8, 'main', 6.5)]
  return { parts: [...parts, ...pod], strikeBox: s.strike > 0.5 ? boxOf(pod) : null }
}

function tentacle(from: [number, number], len: number, deg: number, curl: number, color: Part['color']): Part[] {
  const a = at(from, len / 3, deg),
    b = at(a, len / 3, deg + curl),
    c = at(b, len / 3, deg + 2 * curl)
  return [cap(from, a, 5.6, color, 5), cap(a, b, 5, color, 4.4), cap(b, c, 4.4, color, 3.6)]
}

function serpent(s: PoseSpec): Pose {
  const body: [number, number] = [0, 44 + 6 * s.strike * (s.region === 'around' ? 1 : 0)]
  const parts: Part[] = [dot(body, 17, 'main'), dot([body[0] + 6, body[1] + 5], 4, 'trim')]
  const curl = (1 - s.strike) * 24
  if (s.region === 'around') {
    // the X: four tentacles thrown out on the diagonals
    const arms = [45, 135, 225, 315].map((d, i) =>
      tentacle(
        at(body, 13, d),
        23,
        lerp([-70, -110, 250, 290][i], d, Math.max(s.strike, 0.15)),
        curl * (i % 2 ? 1 : -1),
        i < 2 ? 'alt' : 'main',
      ),
    )
    return { parts: [...parts, ...arms.flat()], strikeBox: s.strike > 0.5 ? boxOf(arms.flat()) : null }
  }
  const ang = strikeAngle(s.region, s.variant)
  const legs = [tentacle(at(body, 13, 250), 40, 262, -6, 'main'), tentacle(at(body, 13, 290), 40, 278, 6, 'main')]
  const back = tentacle(at(body, 14, 160), 34, 150, 28, 'alt')
  const whip = tentacle(
    at(body, 14, 20),
    lerp(34, 52, s.strike),
    lerp(lerp(40, 120, s.windup), ang, s.strike),
    curl * 1.2,
    'alt',
  )
  return { parts: [...parts, ...legs.flat(), ...back, ...whip], strikeBox: s.strike > 0.5 ? boxOf(whip) : null }
}

function quadruped(s: PoseSpec): Pose {
  const lunge = 10 * s.strike - 6 * s.windup
  const hind: [number, number] = [-24 + lunge * 0.3, 36],
    fore: [number, number] = [22 + lunge, 38 + 4 * s.windup]
  const head = at(
    fore,
    17,
    28 - 30 * s.strike * (s.region === 'down' ? 1 : 0) + 25 * s.strike * (s.region === 'up' ? 1 : 0),
  )
  const ang = strikeAngle(s.region, s.variant)
  const pawA = at(fore, 19, lerp(lerp(-80, -30, s.windup), ang, s.strike))
  const paw = [cap(fore, pawA, 5, 'alt'), cap(pawA, at(pawA, 18, lerp(-95, ang, s.strike)), 4.6, 'alt')]
  const parts: Part[] = [
    cap(hind, at(hind, 30, 150 + 20 * s.windup), 4, 'alt', 2.6),
    cap(hind, [hind[0] - 6, 18], 5.2, 'alt'),
    cap([hind[0] - 6, 18], [hind[0] - 2, 5], 4.8, 'alt'),
    cap([hind[0] + 9, 34], [hind[0] + 8, 17], 5.2, 'alt'),
    cap([hind[0] + 8, 17], [hind[0] + 12, 5], 4.8, 'alt'),
    cap(fore, [fore[0] - 9, 18], 5, 'alt'),
    cap([fore[0] - 9, 18], [fore[0] - 7, 5], 4.6, 'alt'),
    cap(hind, fore, 12, 'main'),
    dot(head, 9.5, 'skin'),
    dot(at(head, 5, 20), 2.5, 'trim'),
    ...paw,
  ]
  return { parts, strikeBox: s.strike > 0.5 ? boxOf(paw) : null }
}

function floater(s: PoseSpec): Pose {
  const top: [number, number] = [2 * s.strike, 70],
    tail: [number, number] = [-8 - 4 * s.strike, 6]
  const head = at(top, 15, 85)
  const ang = strikeAngle(s.region, s.variant)
  const e1 = at(top, 14, lerp(lerp(-50, -140, s.windup), ang, s.strike)),
    h1 = at(e1, 15, lerp(50, ang, s.strike))
  const e2 = at(top, 13, -125),
    h2 = at(e2, 12, 10)
  const arm = [cap(top, e1, 4.6, 'alt'), cap(e1, h1, 4.4, 'skin', 5.4)]
  const parts: Part[] = [
    cap(top, e2, 4.4, 'alt'),
    cap(e2, h2, 4.2, 'skin'),
    cap(top, [top[0] - 2, 44], 11, 'main'),
    cap([top[0] - 2, 44], tail, 10, 'main', 3),
    dot(head, 9.5, 'skin'),
    dot(at(head, 4, 10), 2.4, 'trim'),
    ...arm,
  ]
  return { parts, strikeBox: s.strike > 0.5 ? boxOf(arm) : null }
}

function duo(s: PoseSpec): Pose {
  const a = biped(s, 0.82, 10),
    b = biped({ ...s, strike: 0, windup: s.windup * 0.5 }, 0.78, -12)
  return { parts: [...b.parts, ...a.parts], strikeBox: a.strikeBox }
}

export function poseOf(s: PoseSpec): Pose {
  switch (s.plan) {
    case 'blob':
      return blob(s)
    case 'serpent':
      return serpent(s)
    case 'quadruped':
      return quadruped(s)
    case 'floater':
      return floater(s)
    case 'duo':
      return duo(s)
    default:
      return biped(s)
  }
}

/** Standing height of a plan's idle pose in units, measured from its parts. */
export function standingHeight(plan: BodyPlanId): number {
  const b = boxOf(poseOf({ plan, strike: 0, windup: 0, region: 'forward', limb: 'arm', variant: 0 }).parts)
  return b.y1 - b.y0
}

/** Strike and windup amounts for a drawn frame, from its phase. */
export function phaseAmounts(
  phase: 'startup' | 'active' | 'recovery',
  u: number,
  hasHit: boolean,
): { strike: number; windup: number } {
  if (!hasHit) return { strike: 0, windup: 0.5 * Math.sin(Math.PI * u) }
  if (phase === 'startup') return { strike: 0, windup: u }
  if (phase === 'active') return { strike: 1, windup: 0 }
  return { strike: Math.max(0, 0.45 * (1 - u)), windup: 0 }
}

/** Which limb the fake draws a move with, and a small per-move angle variation. Both sides of the fake use these. */
export const fakeLimb = (button: string): 'arm' | 'leg' => (button === 'heavy' ? 'leg' : 'arm')
export const fakeVariant = (moveId: string): number => ((seedOf(moveId) % 200) - 100) / 100
