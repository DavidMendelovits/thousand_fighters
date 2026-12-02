// Palimpsest drawn with a WebGL fragment shader. No image files and no skeleton.
//
// How it is built:
// - The body is a dozen soft lumps (circles) joined with a smooth-min signed distance field, the shader version of
//   metaballs. Each lump chases a target position on a spring, so the body jiggles, leans and recovers on its own.
// - The paint look is a spiral of domain-warped noise in the fighter's four pigments, recomputed every frame, so
//   the paint keeps moving. The borrowed hand is another distance field, smooth-blended into the body while near it.
// - Moves are keyframes of lump offsets and radii (PALIMPSEST.moves). A text model could write them as data.
// - Hurtboxes are the lumps themselves. The hitbox is the flick's tip lump or the hand. Same numbers as the art.
import { add, circle, clamp, ease, len, lerp, mul, rgb, sub, type Capsule, type Ease, type V } from './geom'
import type { CodeFighter, MoveInfo } from './types'
import { FLOOR } from './faro'

type LumpKey = Record<string, [number, number, number]> // id -> [dx, dy, dr] from the rest shape, local (x forward, y up)
type Key = { t: number; k: LumpKey; e?: Ease }
type MoveSpec = MoveInfo & { keys: Key[] }

// Frame data (su/ac/rc) is copied from fighters/palimpsest.json: Flick, Borrowed Hand, Seep.
export const PALIMPSEST = {
  name: 'Palimpsest',
  palette: { crimson: '#b8323f', lavender: '#7d68ad', ochre: '#e0a849', cream: '#f2e6c9', hand: '#e8b04a' },
  body: { size: 1.1, blend: 26, swirl: 2.6, flow: 0.4 },
  /** Rest shape: [x forward, y up, radius] per lump, before size. */
  lumps: {
    base0: [-38, 18, 24], base1: [0, 16, 30], base2: [38, 18, 24], low: [0, 58, 46], mid: [6, 108, 40], up: [12, 148, 32],
    crown: [16, 182, 22], armB: [-34, 122, 18], armF: [40, 118, 19], p1: [40, 118, 0], p2: [40, 118, 0], p3: [40, 118, 0],
  } as Record<string, [number, number, number]>,
  moves: [
    { id: 'idle', name: 'Idle', input: '', su: 0, ac: 0, rc: 0, loop: true, keys: [] },
    { id: 'walk', name: 'Walk', input: '→ / ←', su: 0, ac: 0, rc: 0, loop: true, keys: [] },
    { id: 'flick', name: 'Flick', input: 'LP', su: 7, ac: 3, rc: 13, keys: [
      { t: 0, k: {} },
      { t: 5, k: { armF: [-14, 6, 4], up: [-6, 0, 0], crown: [-8, -2, 0] }, e: 'out' },
      { t: 7, k: { armF: [10, 4, 0], up: [6, 0, 0], crown: [8, -4, 0], p1: [40, 8, 15], p2: [74, 10, 12], p3: [104, 12, 13] }, e: 'snap' },
      { t: 10, k: { armF: [10, 4, 0], up: [6, 0, 0], crown: [8, -4, 0], p1: [40, 6, 15], p2: [76, 6, 12], p3: [108, 4, 13] } },
      { t: 23, k: {}, e: 'io' }] },
    { id: 'hand', name: 'Borrowed Hand', input: '↓ → LP', su: 12, ac: 1, rc: 24, keys: [
      { t: 0, k: {} },
      { t: 10, k: { armF: [-6, 6, 9], up: [-12, -4, 2], crown: [-16, -8, 0], mid: [-8, -2, 2], low: [-4, 0, 2] }, e: 'out' },
      { t: 13, k: { armF: [18, 2, -6], up: [10, -2, 0], crown: [12, -6, 0], mid: [6, 0, 0] }, e: 'snap' },
      { t: 37, k: {}, e: 'io' }] },
    { id: 'seep', name: 'Seep', input: '↓ ← LK', su: 10, ac: 1, rc: 14, keys: [
      { t: 0, k: {} },
      { t: 9, k: { base0: [-30, -6, 0], base2: [30, -6, 0], base1: [0, -8, 4], low: [-10, -40, -26], mid: [10, -96, -26], up: [24, -136, -20], crown: [-10, -172, -12], armB: [-30, -112, -6], armF: [40, -108, -6] }, e: 'in' },
      { t: 14, k: { base0: [-30, -6, 0], base2: [30, -6, 0], base1: [0, -8, 4], low: [-10, -40, -26], mid: [10, -96, -26], up: [24, -136, -20], crown: [-10, -172, -12], armB: [-30, -112, -6], armF: [40, -108, -6] } },
      { t: 25, k: {}, e: 'out' }] },
  ] as MoveSpec[],
}
type Spec = typeof PALIMPSEST

type Lump = { id: string; p: V; v: V; r: number }

const VERT = `attribute vec2 aPos; uniform vec4 uRect; uniform vec2 uStage;
void main(){ vec2 s = mix(uRect.xy, uRect.zw, aPos); gl_Position = vec4(s.x / uStage.x * 2.0 - 1.0, 1.0 - s.y / uStage.y * 2.0, 0.0, 1.0); }`

const FRAG = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes; uniform float uScale, uTime, uFlash, uBlend, uFace, uSwirl, uFlow, uHandAng;
uniform vec4 uBall[16]; uniform vec4 uHand; uniform vec2 uCenter;
uniform vec3 uC0, uC1, uC2, uC3, uHandCol;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y); }
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ v += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return v; }
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float seg(vec2 p, vec2 a, vec2 b, float r){ vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h) - r; }
float body(vec2 p){ float d = 1e5; for (int i = 0; i < 16; i++){ vec4 b = uBall[i]; if (b.z > 0.5) d = smin(d, length(p - b.xy) - b.z, uBlend); } return d; }
float sdHand(vec2 q){ // +x = the way the hand reaches. A palm and five fingers, the fingers wriggle.
  vec2 d = abs(q) - vec2(8.0, 7.5); float f = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - 4.0;
  for (int i = 0; i < 4; i++){ float fi = float(i), y = -7.5 + fi * 5.0, L = 12.0 - abs(fi - 1.6) * 2.4, w = sin(uTime * 7.0 + fi * 1.3) * 1.6;
    f = smin(f, seg(q, vec2(8.0, y), vec2(8.0 + L, y * 1.2 + w), 2.7), 3.0); }
  return smin(f, seg(q, vec2(0.0, 9.0), vec2(9.0, 16.0), 3.0), 3.0);
}
float hand(vec2 p){ if (uHand.w < 0.5) return 1e5; vec2 q = p - uHand.xy; float c = cos(uHandAng), s = sin(uHandAng);
  q = vec2(c * q.x + s * q.y, -s * q.x + c * q.y); q.x *= uFace; return sdHand(q / uHand.z) * uHand.z; }
float scene(vec2 p){ return smin(body(p), hand(p), 14.0); }
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uScale;
  float db = body(p), dh = hand(p), d = smin(db, dh, 14.0), px = 1.0 / uScale;
  float alpha = 1.0 - smoothstep(-px, px, d);
  if (alpha <= 0.0) discard;
  float emb = clamp((scene(p + vec2(-4.0, -5.0)) - d) / 6.4, -1.0, 1.0); // light from the upper left
  vec2 q = (p - uCenter) / 80.0; q.x *= uFace;
  float r = length(q), a = atan(q.y, q.x), t = uTime * uFlow;
  vec2 w = vec2(fbm(q * 1.7 + t * 0.15), fbm(q * 1.7 + 4.1 - t * 0.12));
  float sw = a + log(r + 0.2) * uSwirl - t + (w.x - 0.5) * 3.0;
  float band = sin(sw * 2.0), band2 = fbm(q * 2.4 + w * 2.5 + vec2(sw * 0.25, 0.0));
  vec3 col = mix(uC0, uC1, smoothstep(-0.25, 0.35, band));
  col = mix(col, uC2, smoothstep(0.52, 0.7, band2));
  col = mix(col, uC3, smoothstep(0.93, 0.99, abs(sin(sw * 6.0 + band2 * 7.0))) * 0.8);
  col = mix(col, uHandCol, smoothstep(6.0, -6.0, dh - db) * 0.7);
  col *= 0.9 + 0.1 * noise(vec2(sw * 14.0, r * 40.0));
  col *= 0.74 + 0.4 * (emb * 0.5 + 0.5);
  col += uC3 * pow(max(emb, 0.0), 3.0) * smoothstep(0.5, 0.75, band2) * 0.6;
  col = mix(col, vec3(0.078, 0.071, 0.11), smoothstep(-3.0, -2.0, d));
  col = mix(col, vec3(1.0), uFlash);
  gl_FragColor = vec4(col * alpha, alpha);
}`

export class Palimpsest implements CodeFighter {
  readonly name = 'Palimpsest'
  spec_: Spec = structuredClone(PALIMPSEST)
  get moves() { return this.spec_.moves }
  x = 320; face: 1 | -1 = 1
  private m: MoveSpec = PALIMPSEST.moves[0]
  private t = 0
  private clock = 0
  private walkV = 1.1
  private walkPh = 0
  private homeX = 320
  private seepDir = 1
  private lumps: Lump[] = []
  private hand = { on: false, p: [0, 0] as V, t: 0, hit: false }
  private flash = 0
  private flickLanded = false

  constructor() { this.reset() }
  private reset() {
    this.lumps = Object.entries(this.spec_.lumps).map(([id, [x, y, r]]) => ({ id, p: this.S([x * this.spec_.body.size, y * this.spec_.body.size]), v: [0, 0] as V, r: r * this.spec_.body.size }))
  }
  private S = (q: V): V => [this.x + this.face * q[0], FLOOR - q[1]]

  play(id: string) {
    const m = this.spec_.moves.find(k => k.id === id); if (!m) return
    if (!m.loop && this.busy()) return
    if (m.id === 'walk' && this.m.id !== 'walk') this.homeX = this.x
    if (m.id === 'seep') this.seepDir = this.x > 420 ? -1 : this.x < 220 ? 1 : this.seepDir
    this.m = m; this.t = 0; this.flickLanded = false
  }
  busy() { return !this.m.loop && this.t < this.m.su + this.m.ac + this.m.rc }
  state() { return { move: this.m as MoveInfo, t: this.t } }

  private offsets(): LumpKey {
    const ks = this.m.keys, t = this.t
    if (!ks.length) return {}
    const at = (k: Key, id: string) => k.k[id] ?? [0, 0, 0]
    let a = ks[ks.length - 1], b = a, u = 1
    for (let i = 1; i < ks.length; i++) if (t <= ks[i].t) { a = ks[i - 1]; b = ks[i]; u = ease[b.e ?? 'io'](clamp((t - a.t) / (b.t - a.t || 1), 0, 1)); break }
    const out: LumpKey = {}
    for (const id of Object.keys(this.spec_.lumps)) { const p = at(a, id), q = at(b, id); out[id] = [lerp(p[0], q[0], u), lerp(p[1], q[1], u), lerp(p[2], q[2], u)] }
    return out
  }

  tick() {
    this.clock++; this.t++
    const sp = this.spec_, s = sp.body.size
    if (!this.m.loop && this.t >= this.m.su + this.m.ac + this.m.rc) { this.m = sp.moves[0]; this.t = 0 }
    if (this.m.id === 'walk') { this.x += this.walkV; if (Math.abs(this.x - this.homeX) > 60) this.walkV = -this.walkV; this.walkPh += Math.abs(this.walkV) * 0.09 }
    // seep: sink (su), slide along the floor fast, rise somewhere else
    if (this.m.id === 'seep' && this.t > 9 && this.t <= 14) this.x = clamp(this.x + this.seepDir * 36, 90, 560)
    const off = this.offsets(), walking = this.m.id === 'walk'
    Object.entries(sp.lumps).forEach(([id, [x, y, r]], i) => {
      const o = off[id] ?? [0, 0, 0], L = this.lumps[i]
      let tx = x + o[0], ty = y + o[1], tr = r + o[2]
      tx += Math.sin(this.clock * 0.05 + i * 1.1) * 3; ty += Math.cos(this.clock * 0.043 + i * 1.7) * 3; tr *= 1 + 0.04 * Math.sin(this.clock * 0.07 + i)
      if (walking) { tx += ty * 0.1; if (id === 'base0') ty += Math.max(0, Math.sin(this.walkPh)) * 10; if (id === 'base2') ty += Math.max(0, -Math.sin(this.walkPh)) * 10 }
      const T = this.S([tx * s, ty * s])
      L.v = mul(add(L.v, mul(sub(T, L.p), 0.2)), 0.74); L.p = add(L.p, L.v)
      L.r = lerp(L.r, Math.max(0, tr * s), 0.35)
    })
    // borrowed hand
    const H = this.hand
    if (this.m.id === 'hand' && this.t === this.m.su) { H.on = true; H.t = 0; H.hit = false; H.p = add(this.lumps[8].p, [this.face * 16 * s, 0]) }
    if (H.on) { H.t++; H.p = [H.p[0] + this.face * 7.5, H.p[1] + Math.sin(H.t * 0.25) * 0.8]; if (H.p[0] < -60 || H.p[0] > 1020 || (H.hit && H.t > 4)) H.on = false }
    if (this.flash > 0) this.flash--
  }

  hurt(): Capsule[] {
    if (this.m.id === 'seep' && this.t >= 6 && this.t <= 17) return [] // underground: nothing to hit
    return this.lumps.filter(l => l.r > 7).map(l => circle(l.p, l.r * 0.9, l.id))
  }
  hit(): Capsule[] {
    const out: Capsule[] = [], m = this.m
    if (m.id === 'flick' && !this.flickLanded && this.t >= m.su && this.t < m.su + m.ac) { const tip = this.lumps[11]; out.push(circle(tip.p, tip.r + 2, 'flick')) }
    if (this.hand.on && !this.hand.hit) out.push(circle(add(this.hand.p, [this.face * 10 * this.handScale(), 0]), 17 * this.handScale(), 'hand'))
    return out
  }
  landed(tag: string) { if (tag === 'flick') this.flickLanded = true; if (tag === 'hand') { this.hand.hit = true; this.hand.t = 0 } }
  struck(at: V) {
    this.flash = 8
    for (const L of this.lumps) { const d = sub(L.p, at), l = len(d) || 1; if (l < 120) L.v = add(L.v, mul(d, (7 * (1 - l / 120)) / l)) }
  }
  private handScale = () => 1.7 * this.spec_.body.size

  remix(rng: () => number) {
    const sets = [['#b8323f', '#7d68ad', '#e0a849', '#f2e6c9'], ['#1f6f8b', '#99c24d', '#f18f01', '#f6f1d1'], ['#2d1e2f', '#e94f37', '#f6f7eb', '#44bba4'],
      ['#3a0ca3', '#f72585', '#4cc9f0', '#ffffff'], ['#264653', '#e9c46a', '#e76f51', '#f4efe6'], ['#5f0f40', '#9a031e', '#fb8b24', '#e36414']]
    const [a, b, c, d] = sets[Math.floor(rng() * sets.length)]
    const sp = this.spec_
    sp.palette = { crimson: a, lavender: b, ochre: c, cream: d, hand: c }
    sp.body = { size: 0.85 + rng() * 0.45, blend: 14 + rng() * 22, swirl: 1.2 + rng() * 3, flow: 0.2 + rng() * 0.8 }
    this.reset()
  }
  spec() { return this.spec_ }

  // ---------------------------------------------------------------------------------------------------------------
  private gl: WebGLRenderingContext | null = null
  private prog: WebGLProgram | null = null
  private loc: Record<string, WebGLUniformLocation | null> = {}
  private balls = new Float32Array(64)

  /** Draw into a WebGL canvas the size of the stage. scale = backing pixels per stage pixel. */
  draw(gl: WebGLRenderingContext, scale: number, stage: V, time: number) {
    if (this.gl !== gl) this.init(gl)
    const L = this.loc, sp = this.spec_
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT)
    gl.useProgram(this.prog)
    this.balls.fill(0)
    this.lumps.slice(0, 16).forEach((l, i) => this.balls.set([l.p[0], l.p[1], l.r, 0], i * 4))
    gl.uniform4fv(L.uBall, this.balls)
    gl.uniform2f(L.uRes, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.uniform2f(L.uStage, stage[0], stage[1])
    gl.uniform1f(L.uScale, scale); gl.uniform1f(L.uTime, time); gl.uniform1f(L.uFlash, this.flash / 10)
    gl.uniform1f(L.uBlend, sp.body.blend * sp.body.size); gl.uniform1f(L.uFace, this.face); gl.uniform1f(L.uSwirl, sp.body.swirl); gl.uniform1f(L.uFlow, sp.body.flow)
    gl.uniform2f(L.uCenter, ...this.lumps[4].p)
    const H = this.hand, hs = this.handScale()
    gl.uniform4f(L.uHand, H.p[0], H.p[1], hs, H.on ? 1 : 0)
    gl.uniform1f(L.uHandAng, H.hit ? -0.6 * this.face : Math.sin(H.t * 0.25) * 0.15)
    const P = sp.palette
    gl.uniform3f(L.uC0, ...rgb(P.crimson)); gl.uniform3f(L.uC1, ...rgb(P.lavender)); gl.uniform3f(L.uC2, ...rgb(P.ochre)); gl.uniform3f(L.uC3, ...rgb(P.cream)); gl.uniform3f(L.uHandCol, ...rgb(P.hand))
    // Shade only the boxes around the body and the hand, not the whole screen: fill rate is the cost on phones.
    const pad = sp.body.blend + 12
    const boxes: number[][] = []
    const lb = this.lumps.filter(l => l.r > 0.5)
    if (lb.length) boxes.push([Math.min(...lb.map(l => l.p[0] - l.r)) - pad, Math.min(...lb.map(l => l.p[1] - l.r)) - pad, Math.max(...lb.map(l => l.p[0] + l.r)) + pad, Math.max(...lb.map(l => l.p[1] + l.r)) + pad])
    if (H.on) { const hb = [H.p[0] - 50 * hs / 1.7, H.p[1] - 50 * hs / 1.7, H.p[0] + 50 * hs / 1.7, H.p[1] + 50 * hs / 1.7]; const b = boxes[0]
      if (b && hb[0] < b[2] && hb[2] > b[0] && hb[1] < b[3] && hb[3] > b[1]) boxes[0] = [Math.min(b[0], hb[0]), Math.min(b[1], hb[1]), Math.max(b[2], hb[2]), Math.max(b[3], hb[3])]
      else boxes.push(hb) }
    this.shadedArea = 0
    for (const b of boxes) { gl.uniform4f(L.uRect, b[0], b[1], b[2], b[3]); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); this.shadedArea += Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]) }
  }
  /** Stage pixels the shader ran on last frame (for the perf readout). */
  shadedArea = 0

  private init(gl: WebGLRenderingContext) {
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader'); return s }
    const p = gl.createProgram()!
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link')
    this.gl = gl; this.prog = p
    for (const n of ['uRect', 'uStage', 'uRes', 'uScale', 'uTime', 'uFlash', 'uBlend', 'uFace', 'uSwirl', 'uFlow', 'uHandAng', 'uBall', 'uHand', 'uCenter', 'uC0', 'uC1', 'uC2', 'uC3', 'uHandCol']) this.loc[n] = gl.getUniformLocation(p, n) ?? gl.getUniformLocation(p, n + '[0]')
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
    const a = gl.getAttribLocation(p, 'aPos'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0)
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  }
}
