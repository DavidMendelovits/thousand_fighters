// A small stable-fluids solver (Jos Stam's method) that makes paint behave like a liquid.
//
// The grid rides along with the fighter. Each frame the body's lumps push the fluid around, the velocity field is
// diffused (viscosity), made incompressible (pressure solve) and carried along by itself. A field of texture offsets
// is carried by the same flow and slowly relaxes back to zero. The shader reads those offsets: the paint pattern
// smears along the flow and the edge of the body wobbles with it.
//
// A preset is a few numbers. They are the "aura" a spec picks: thick oil, bleeding watercolour, curling ink, sagging
// honey. Same code, different physics.
import type { V } from './geom'

export type FluidPreset = {
  label: string
  /** Viscosity: how much the velocity spreads each frame (0 = none). */
  visc: number
  /** How fast smeared paint settles back, per frame. */
  relax: number
  /** How hard moving lumps push the paint. */
  force: number
  /** Swirling of its own, with no one moving. */
  stir: number
  /** Downward pull (honey sags). */
  sag: number
  /** How far the pattern follows the flow, and how much the edge wobbles. */
  amt: number
  wob: number
}
export const FLUIDS: Record<string, FluidPreset> = {
  oil: { label: 'Oil: thick, holds its strokes', visc: 0.2, relax: 0.018, force: 0.9, stir: 0.12, sag: 0, amt: 0.9, wob: 0.16 },
  watercolor: { label: 'Watercolour: thin, bleeds and spreads', visc: 0.02, relax: 0.006, force: 1.1, stir: 0.45, sag: 0, amt: 1.5, wob: 0.32 },
  ink: { label: 'Ink: fast, curls into thin swirls', visc: 0, relax: 0.022, force: 1.7, stir: 0.3, sag: 0, amt: 1.1, wob: 0.2 },
  honey: { label: 'Honey: slow and heavy, sags', visc: 0.6, relax: 0.005, force: 0.45, stir: 0.04, sag: 0.05, amt: 0.75, wob: 0.5 },
}

export class Fluid {
  readonly N = 40
  /** Stage pixels the grid covers, centred on the fighter. */
  readonly size = 380
  x0 = 0; y0 = 0
  private u: Float32Array; private v: Float32Array; private u2: Float32Array; private v2: Float32Array
  private pr: Float32Array; private dv: Float32Array
  private ox: Float32Array; private oy: Float32Array; private ox2: Float32Array; private oy2: Float32Array
  private t = 0
  readonly bytes: Uint8Array
  constructor() {
    const n = this.N * this.N, f = () => new Float32Array(n)
    this.u = f(); this.v = f(); this.u2 = f(); this.v2 = f(); this.pr = f(); this.dv = f(); this.ox = f(); this.oy = f(); this.ox2 = f(); this.oy2 = f()
    this.bytes = new Uint8Array(n * 4)
  }
  private I = (i: number, j: number) => j * this.N + i
  private sample(a: Float32Array, x: number, y: number) {
    const N = this.N, cx = Math.max(0, Math.min(N - 1.001, x)), cy = Math.max(0, Math.min(N - 1.001, y))
    const i = Math.floor(cx), j = Math.floor(cy), fx = cx - i, fy = cy - j, I = this.I
    return (a[I(i, j)] * (1 - fx) + a[I(i + 1, j)] * fx) * (1 - fy) + (a[I(i, j + 1)] * (1 - fx) + a[I(i + 1, j + 1)] * fx) * fy
  }

  /** One frame. `center` is the fighter's middle; `src` are its lumps with their velocities (stage px per frame). */
  step(center: V, moved: V, src: { p: V; v: V; r: number }[], P: FluidPreset) {
    const N = this.N, h = this.size / N, I = this.I, { u, v, ox, oy } = this
    this.t++
    this.x0 = center[0] - this.size / 2; this.y0 = center[1] - this.size / 2
    // the grid moved with the body: shift nothing (paint is attached to the body), but subtract that motion
    // from the lumps, so walking does not stir the paint
    for (const s of src) {
      const gx = (s.p[0] - this.x0) / h, gy = (s.p[1] - this.y0) / h, R = Math.max(1, s.r / h)
      const fx = (s.v[0] - moved[0]) * P.force, fy = (s.v[1] - moved[1]) * P.force
      for (let j = Math.max(1, Math.floor(gy - R)); j <= Math.min(N - 2, Math.ceil(gy + R)); j++)
        for (let i = Math.max(1, Math.floor(gx - R)); i <= Math.min(N - 2, Math.ceil(gx + R)); i++) {
          const d = Math.hypot(i - gx, j - gy); if (d > R) continue
          const k = 1 - d / R; u[I(i, j)] += fx * k * 0.5; v[I(i, j)] += fy * k * 0.5
        }
    }
    // its own swirl, and sag
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
      const a = Math.sin(j * 0.31 + this.t * 0.021) + Math.sin(i * 0.17 - this.t * 0.013), b = Math.cos(i * 0.29 - this.t * 0.017) + Math.cos(j * 0.23 + this.t * 0.019)
      u[I(i, j)] += P.stir * 0.06 * a; v[I(i, j)] += P.stir * 0.06 * b + P.sag
    }
    if (P.visc > 0) this.diffuse(u, this.u2, P.visc), this.diffuse(v, this.v2, P.visc)
    this.project()
    // carry velocity and paint offsets along the flow (semi-Lagrangian)
    this.u2.set(u); this.v2.set(v); this.ox2.set(ox); this.oy2.set(oy)
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
      const k = I(i, j), du = this.u2[k] / h, dvv = this.v2[k] / h, x = i - du, y = j - dvv
      u[k] = this.sample(this.u2, x, y) * 0.985; v[k] = this.sample(this.v2, x, y) * 0.985
      ox[k] = (this.sample(this.ox2, x, y) - this.u2[k]) * (1 - P.relax)
      oy[k] = (this.sample(this.oy2, x, y) - this.v2[k]) * (1 - P.relax)
      ox[k] = Math.max(-38, Math.min(38, ox[k])); oy[k] = Math.max(-38, Math.min(38, oy[k]))
    }
    this.project()
    for (let k = 0; k < N * N; k++) {
      this.bytes[k * 4] = Math.round(Math.max(0, Math.min(1, ox[k] / 80 + 0.5)) * 255)
      this.bytes[k * 4 + 1] = Math.round(Math.max(0, Math.min(1, oy[k] / 80 + 0.5)) * 255)
      this.bytes[k * 4 + 2] = Math.round(Math.min(1, Math.hypot(u[k], v[k]) / 8) * 255)
      this.bytes[k * 4 + 3] = 255
    }
  }
  private diffuse(a: Float32Array, a0: Float32Array, visc: number) {
    const N = this.N, I = this.I, k = visc * 2
    a0.set(a)
    for (let it = 0; it < 4; it++) for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++)
      a[I(i, j)] = (a0[I(i, j)] + k * (a[I(i - 1, j)] + a[I(i + 1, j)] + a[I(i, j - 1)] + a[I(i, j + 1)])) / (1 + 4 * k)
  }
  /** Make the flow incompressible: paint swirls instead of piling up. */
  private project() {
    const N = this.N, I = this.I, { u, v, pr, dv } = this
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) { dv[I(i, j)] = -0.5 * (u[I(i + 1, j)] - u[I(i - 1, j)] + v[I(i, j + 1)] - v[I(i, j - 1)]); pr[I(i, j)] = 0 }
    for (let it = 0; it < 14; it++) for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++)
      pr[I(i, j)] = (dv[I(i, j)] + pr[I(i - 1, j)] + pr[I(i + 1, j)] + pr[I(i, j - 1)] + pr[I(i, j + 1)]) / 4
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) { u[I(i, j)] -= 0.5 * (pr[I(i + 1, j)] - pr[I(i - 1, j)]); v[I(i, j)] -= 0.5 * (pr[I(i, j + 1)] - pr[I(i, j - 1)]) }
    for (let i = 0; i < N; i++) { u[I(i, 0)] = u[I(i, N - 1)] = v[I(i, 0)] = v[I(i, N - 1)] = 0; u[I(0, i)] = u[I(N - 1, i)] = v[I(0, i)] = v[I(N - 1, i)] = 0 }
  }
}
