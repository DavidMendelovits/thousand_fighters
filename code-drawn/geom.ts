// Small 2D geometry kit shared by both code-drawn fighters.
// Stage space: x right, y DOWN (canvas space), units are stage pixels on a 960x540 stage.

export const W = 960, H = 540, FLOOR = 452, WALL: [number, number] = [70, 890]

export type V = [number, number]
export const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1]]
export const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1]]
export const mul = (a: V, k: number): V => [a[0] * k, a[1] * k]
export const len = (a: V) => Math.hypot(a[0], a[1])
export const lerp = (a: number, b: number, u: number) => a + (b - a) * u
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
export const rad = (deg: number) => (deg * Math.PI) / 180

/** Angle convention for limbs (same as the game's kit): 0 = straight down, 90 = forward, 180 = up. */
export const dir = (deg: number, face: number): V => [Math.sin(rad(deg)) * face, Math.cos(rad(deg))]

/** A capsule: segment a-b swept by radius r. Every hurtbox and most hitboxes in the demo are one of these. */
export type Capsule = { a: V; b: V; r: number; tag: string }
/** A circle hitbox (projectiles, blob lumps). A circle is a capsule with a === b. */
export const circle = (c: V, r: number, tag: string): Capsule => ({ a: c, b: c, r, tag })

const segPoint = (p: V, a: V, b: V) => {
  const ab = sub(b, a), t = clamp(((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / (ab[0] * ab[0] + ab[1] * ab[1] || 1), 0, 1)
  return len(sub(p, add(a, mul(ab, t))))
}
/** Distance between two segments (good enough sampled version: exact at ends, sampled in between). */
const segSeg = (a: V, b: V, c: V, d: V) => {
  let best = Math.min(segPoint(a, c, d), segPoint(b, c, d), segPoint(c, a, b), segPoint(d, a, b))
  for (let i = 1; i < 8; i++) { const u = i / 8; best = Math.min(best, segPoint([lerp(a[0], b[0], u), lerp(a[1], b[1], u)], c, d)) }
  return best
}
export const overlaps = (p: Capsule, q: Capsule) => segSeg(p.a, p.b, q.a, q.b) < p.r + q.r

/** Axis-aligned box around a capsule: what the current game's sim would use if it took these shapes. */
export const aabb = (c: Capsule) => ({ x0: Math.min(c.a[0], c.b[0]) - c.r, x1: Math.max(c.a[0], c.b[0]) + c.r, y0: Math.min(c.a[1], c.b[1]) - c.r, y1: Math.max(c.a[1], c.b[1]) + c.r })

/** Hex colour helpers. */
export const rgb = (hex: string): [number, number, number] => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
export const shade = (hex: string, k: number) => '#' + rgb(hex).map(v => Math.round(clamp(v * k, 0, 1) * 255).toString(16).padStart(2, '0')).join('')
export const mix = (a: string, b: string, u: number) => { const p = rgb(a), q = rgb(b); return '#' + p.map((v, i) => Math.round(lerp(v, q[i], u) * 255).toString(16).padStart(2, '0')).join('') }

/** Ease curves for keyframes. */
export const ease = { lin: (u: number) => u, out: (u: number) => 1 - (1 - u) ** 3, in: (u: number) => u ** 3, io: (u: number) => (u < 0.5 ? 4 * u ** 3 : 1 - (-2 * u + 2) ** 3 / 2), snap: (u: number) => 1 - (1 - u) ** 5 }
export type Ease = keyof typeof ease

/** A point on a verlet rope: chains, coat hems. */
export type Pt = { p: V; o: V }
export const rope = (pts: Pt[], seg: number, pinA: V, pinB: V | null, gravity: number, iters = 8, drag = 0.97) => {
  for (const q of pts) { const v = mul(sub(q.p, q.o), drag); q.o = q.p; q.p = [q.p[0] + v[0], q.p[1] + v[1] + gravity] }
  const n = pts.length
  for (let k = 0; k < iters; k++) {
    pts[0].p = [...pinA]
    if (pinB) pts[n - 1].p = [...pinB]
    for (let i = 1; i < n; i++) {
      const a = pts[i - 1], b = pts[i], d = sub(b.p, a.p), l = len(d) || 1, e = (l - seg) / l
      const wa = i === 1 ? 0 : 0.5, wb = pinB && i === n - 1 ? 0 : 0.5, sum = wa + wb || 1
      a.p = add(a.p, mul(d, (e * wa) / sum)); b.p = sub(b.p, mul(d, (e * wb) / sum))
    }
  }
  pts[0].p = [...pinA]
  if (pinB) pts[n - 1].p = [...pinB]
}
export const newRope = (from: V, n: number, step: V): Pt[] => Array.from({ length: n }, (_, i) => { const p: V = [from[0] + step[0] * i, from[1] + step[1] * i]; return { p, o: [...p] as V } })

/** Shortest-way angle blend, in radians. */
export const lerpAng = (a: number, b: number, u: number) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return a + d * u }
export const smooth = (e0: number, e1: number, x: number) => { const t = clamp((x - e0) / (e1 - e0 || 1), 0, 1); return t * t * (3 - 2 * t) }
/** Hex colour with alpha, for gradients. */
export const hexA = (hex: string, a: number) => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); return `rgba(${r},${g},${b},${clamp(a, 0, 1)})` }
/** Deterministic random numbers, so a check run is the same every time. */
export const seeded = (seed: number) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
