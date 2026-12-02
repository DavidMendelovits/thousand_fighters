// Paint that sticks to whoever it hits.
// A stain is pinned to one of the victim's hurtbox capsules (by tag, a position along it and an offset across it),
// so it rides that limb as it moves. It is painted onto the victim's own canvas with source-atop, so it can only
// land on the victim's pixels, and it drips down over time. Any fighter that draws on its own 2D canvas can be
// soaked; nothing about the victim's art has to know about paint.
import { add, clamp, len, mul, sub, type Capsule, type V } from './geom'

type Stain = { tag: string; u: number; off: number; r: number; col: string; age: number; seed: number; drip: number }

export class Stains {
  list: Stain[] = []
  /** Pin a splat where a hit landed. */
  add(hurt: Capsule[], at: V, col: string, size: number) {
    let best: Capsule | null = null, bd = 1e9, bu = 0
    for (const k of hurt) {
      const ab = sub(k.b, k.a), L2 = ab[0] * ab[0] + ab[1] * ab[1] || 1
      const u = clamp(((at[0] - k.a[0]) * ab[0] + (at[1] - k.a[1]) * ab[1]) / L2, 0, 1)
      const d = len(sub(at, add(k.a, mul(ab, u)))) - k.r
      if (d < bd) { bd = d; best = k; bu = u }
    }
    if (!best) return
    const seed = Math.random() * 1000
    for (let i = 0; i < 3; i++) {
      this.list.push({ tag: best.tag, u: clamp(bu + (Math.random() - 0.5) * 0.5, 0, 1), off: (Math.random() - 0.5) * 1.4, r: size * (0.6 + Math.random() * 0.6), col, age: 0, seed: seed + i * 17, drip: 0 })
    }
    if (this.list.length > 60) this.list.splice(0, this.list.length - 60)
  }
  tick(soak: number) {
    for (const s of this.list) { s.age++; s.drip = Math.min(60, s.drip + 0.25 + soak * 0.5) }
  }
  clear() { this.list = [] }

  /** Paint the stains over what the fighter already drew on its canvas. */
  draw(c: CanvasRenderingContext2D, hurt: Capsule[]) {
    if (!this.list.length) return
    const byTag = new Map(hurt.map(k => [k.tag, k]))
    c.save(); c.globalCompositeOperation = 'source-atop'
    for (const s of this.list) {
      const k = byTag.get(s.tag); if (!k) continue
      const ab = sub(k.b, k.a), l = len(ab) || 1, n: V = [-ab[1] / l, ab[0] / l]
      const p = add(add(k.a, mul(ab, s.u)), mul(n, s.off * k.r * 0.8))
      c.fillStyle = s.col; c.globalAlpha = 0.9
      // the splat: a ragged disc made of overlapping circles, then a few flecks
      c.beginPath()
      for (let i = 0; i < 7; i++) { const a = s.seed + i * 2.4, rr = s.r * (0.45 + 0.4 * frac(Math.sin(a) * 99)); c.moveTo(p[0] + Math.cos(a) * s.r * 0.45 + rr, p[1] + Math.sin(a) * s.r * 0.45); c.arc(p[0] + Math.cos(a) * s.r * 0.45, p[1] + Math.sin(a) * s.r * 0.45, rr, 0, 7) }
      c.fill()
      for (let i = 0; i < 4; i++) { const a = s.seed * 3 + i * 1.7, d = s.r * (1.1 + frac(Math.cos(a) * 77) * 0.8); c.beginPath(); c.arc(p[0] + Math.cos(a) * d, p[1] + Math.sin(a) * d, s.r * 0.12, 0, 7); c.fill() }
      // drips run straight down the screen, whatever the limb is doing
      c.lineCap = 'round'; c.strokeStyle = s.col
      for (let i = 0; i < 2; i++) {
        const x = p[0] + (frac(Math.sin(s.seed + i) * 51) - 0.5) * s.r, L = s.drip * (0.5 + frac(Math.cos(s.seed * 2 + i) * 31))
        c.lineWidth = s.r * 0.28; c.beginPath(); c.moveTo(x, p[1]); c.lineTo(x, p[1] + L); c.stroke()
        c.beginPath(); c.arc(x, p[1] + L, s.r * 0.2, 0, 7); c.fill()
      }
      // a little wet highlight
      c.globalAlpha = 0.35; c.fillStyle = '#ffffff'; c.beginPath(); c.arc(p[0] - s.r * 0.25, p[1] - s.r * 0.25, s.r * 0.18, 0, 7); c.fill()
    }
    c.restore()
  }
}
const frac = (v: number) => v - Math.floor(v)
