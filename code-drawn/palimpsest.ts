// Palimpsest drawn with a WebGL fragment shader. No image files and no skeleton.
//
// How it is built:
// - The body is twenty soft lumps (ellipses, or boxes for Mondrian) joined with a smooth-min signed distance field,
//   the shader version of metaballs. Each lump chases a target on a spring, so the body jiggles and recovers.
// - The paint is a swirl of domain-warped noise, recomputed every frame. A small fluid sim (fluid.ts) runs under it:
//   the body's motion pushes the paint around and the edge wobbles with it. The preset (oil, watercolour, ink,
//   honey) is part of the spec.
// - Art forms: a form is a list of lump targets plus a "look" (palette and brushwork) in the shader. A move blends
//   into a form with keyframes. The Great Wave, The Scream, The Starry Night, Mona Lisa and Mondrian's Composition
//   are each one entry of data and a few lines of shader.
// - Hurtboxes are the lumps. Hits carry paint: whoever gets hit is soaked in the colours of the form that hit them.
import { Base, type Effect } from './base'
import { H } from './match'
import { Fluid, FLUIDS } from './fluid'
import { add, clamp, ease, H as STAGE_H, len, lerp, mul, rgb, sub, W as STAGE_W, type Capsule, type Ease, type V } from './geom'
import type { Hit, HitData, Layers, MoveInfo } from './types'

/** Lump materials in the shader. */
const TAG = { body: 0, star: 1, foam: 2, face: 3, cypress: 4, red: 5, blue: 6, yellow: 7, white: 8 } as const
type LumpKey = Record<string, [number, number, number]> // id -> [dx, dy, dr] from the rest shape, local (x forward, y up)
/** A form lump: [x, y, rx, ry, material]. */
type FormLump = [number, number, number, number, number?]
type Key = { t: number; k?: LumpKey; form?: string; w?: number; e?: Ease }
type MoveSpec = MoveInfo & {
  keys: Key[]
  /** Lumps that hit during the active frames. */
  hit?: { lumps: string[] } & HitData
  /** Glide forward during these frames. */
  slide?: [number, number, number]
  grab?: { hold: number; hit: HitData }
}

const WAVE_BLUE = '#21468c', SCREAM = '#e0662a', STAR = '#f2cf3a', MONDRIAN_RED = '#d1232a', CRIMSON = '#b8323f', OCHRE = '#e0a849'

// ---------------------------------------------------------------------------------------------------------------
export const PALIMPSEST = {
  name: 'Palimpsest',
  palette: { crimson: CRIMSON, lavender: '#7d68ad', ochre: OCHRE, cream: '#f2e6c9', hand: '#e8b04a' },
  body: { size: 1.1, blend: 26, swirl: 2.6, flow: 0.4 },
  fluid: 'oil',
  /** Rest shape: [x forward, y up, radius] per lump, before size. f0..f7 are spare paint for the art forms. */
  lumps: {
    base0: [-38, 18, 24], base1: [0, 16, 30], base2: [38, 18, 24], low: [0, 58, 46], mid: [6, 108, 40], up: [12, 148, 32],
    crown: [16, 182, 22], armB: [-34, 122, 18], armF: [40, 118, 19], p1: [40, 118, 0], p2: [40, 118, 0], p3: [40, 118, 0],
    f0: [10, 110, 0], f1: [10, 110, 0], f2: [10, 110, 0], f3: [10, 110, 0], f4: [10, 110, 0], f5: [10, 110, 0], f6: [10, 110, 0], f7: [10, 110, 0],
  } as Record<string, [number, number, number]>,
  /**
   * Art forms. Each is the lump layout of a painting, local (x forward, y up), and a look index for the shader.
   * The paintings are all public domain: Hokusai (c.1831), Munch (1893), van Gogh (1889), Leonardo (c.1503-1519),
   * Mondrian (1930).
   */
  forms: {
    wave: { look: 1, lumps: {
      base0: [-50, 16, 26, 22], base1: [0, 18, 34, 26], base2: [46, 16, 26, 22], low: [-20, 60, 40, 40], mid: [-26, 110, 34, 34], up: [-14, 160, 28, 28],
      crown: [14, 196, 24, 24], armB: [-40, 130, 22, 22], armF: [50, 188, 22, 20], p1: [86, 176, 18, 16, TAG.foam], p2: [110, 156, 14, 14, TAG.foam],
      p3: [124, 134, 11, 11, TAG.foam], f0: [72, 200, 18, 16, TAG.foam], f1: [136, 112, 9, 9, TAG.foam], f2: [98, 136, 10, 10, TAG.foam], f3: [140, 150, 8, 8, TAG.foam] } },
    crash: { look: 1, lumps: {
      base0: [-40, 16, 26, 22], base1: [10, 18, 34, 26], base2: [56, 16, 28, 22], low: [0, 56, 42, 38], mid: [10, 100, 36, 34], up: [30, 138, 30, 28],
      crown: [60, 164, 26, 24], armB: [-24, 110, 24, 24], armF: [90, 160, 22, 20], p1: [118, 136, 18, 16, TAG.foam], p2: [136, 104, 15, 14, TAG.foam],
      p3: [142, 72, 12, 12, TAG.foam], f0: [100, 176, 16, 14, TAG.foam], f1: [150, 48, 10, 10, TAG.foam], f2: [124, 30, 12, 10, TAG.foam], f3: [156, 126, 9, 9, TAG.foam] } },
    scream: { look: 2, lumps: {
      base0: [-14, 14, 14, 12], base1: [0, 16, 18, 14], base2: [14, 14, 14, 12], low: [-6, 58, 18, 30], mid: [8, 110, 16, 30], up: [-4, 158, 15, 26],
      crown: [0, 212, 24, 32, TAG.face], armB: [-27, 204, 9, 20], armF: [27, 204, 9, 20], p1: [0, 100, 0, 0], p2: [0, 100, 0, 0], p3: [0, 100, 0, 0] } },
    starry: { look: 3, lumps: {
      base0: [-46, 22, 20, 20, TAG.cypress], low: [-48, 74, 22, 34, TAG.cypress], mid: [-44, 134, 18, 36, TAG.cypress], up: [-38, 192, 13, 32, TAG.cypress],
      crown: [-32, 244, 8, 26, TAG.cypress], base1: [16, 24, 36, 26], base2: [52, 20, 24, 20], armB: [14, 84, 38, 38], armF: [40, 136, 30, 30],
      p1: [76, 196, 18, 18, TAG.star], p2: [0, 100, 0, 0], p3: [0, 100, 0, 0] } },
    mona: { look: 4, lumps: {
      base0: [-38, 18, 26, 20], base1: [0, 16, 36, 22], base2: [38, 18, 26, 20], low: [0, 64, 42, 40], mid: [0, 114, 34, 32], up: [0, 150, 22, 18],
      crown: [0, 186, 19, 24, TAG.face], armB: [-21, 182, 10, 30], armF: [21, 182, 10, 30], p1: [-12, 74, 14, 9, TAG.face], p2: [12, 76, 14, 9, TAG.face], p3: [0, 100, 0, 0] } },
    mondrian: { look: 5, at: 60, lumps: {
      base0: [-62, 179, 30, 53, TAG.white], base1: [-62, 102, 30, 24, TAG.white], base2: [-62, 38, 30, 40, TAG.blue], low: [30, 179, 62, 53, TAG.red],
      mid: [30, 102, 62, 24, TAG.white], up: [14, 38, 46, 40, TAG.white], crown: [76, 38, 16, 40, TAG.yellow],
      armB: [0, 100, 0, 0], armF: [0, 100, 0, 0], p1: [0, 100, 0, 0], p2: [0, 100, 0, 0], p3: [0, 100, 0, 0] } },
    /** The same canvas, closed around whoever it caught. Placed on them, not on Palimpsest. */
    cage: { look: 5, lumps: {
      base0: [-72, 110, 14, 112, TAG.blue], base1: [72, 110, 14, 112, TAG.white], base2: [0, 216, 58, 12, TAG.red], low: [0, 6, 58, 8, TAG.yellow],
      mid: [-48, 182, 22, 22, TAG.red], up: [50, 40, 20, 26, TAG.white], crown: [0, 100, 0, 0],
      armB: [0, 100, 0, 0], armF: [0, 100, 0, 0], p1: [0, 100, 0, 0], p2: [0, 100, 0, 0], p3: [0, 100, 0, 0] } },
  } as Record<string, { look: number; at?: number; lumps: Record<string, FormLump> }>,
  moves: [
    { id: 'idle', name: 'Idle', input: '', su: 0, ac: 0, rc: 0, loop: true, group: 'Movement', kind: 'move', keys: [] },
    { id: 'walk', name: 'Walk', input: '6 / 4', su: 0, ac: 0, rc: 0, loop: true, group: 'Movement', kind: 'move', keys: [] },
    { id: 'block', name: 'Block', input: 'hold 4', su: 0, ac: 0, rc: 30, group: 'Movement', kind: 'move', keys: [
      { t: 0, k: { low: [0, -6, 6], mid: [-8, -10, 4], up: [-12, -16, 0], crown: [-12, -18, -2], armF: [-16, -30, 6], armB: [10, -10, 0] } },
      { t: 30, k: { low: [0, -6, 6], mid: [-8, -10, 4], up: [-12, -16, 0], crown: [-12, -18, -2], armF: [-16, -30, 6], armB: [10, -10, 0] } }] },
    { id: 'seep', name: 'Seep', input: '22', su: 10, ac: 1, rc: 14, group: 'Movement', kind: 'move', note: 'Sinks into the floor and comes up somewhere else.', keys: [
      { t: 0, k: {} },
      { t: 9, k: { base0: [-30, -6, 0], base2: [30, -6, 0], base1: [0, -8, 4], low: [-10, -40, -26], mid: [10, -96, -26], up: [24, -136, -20], crown: [-10, -172, -12], armB: [-30, -112, -6], armF: [40, -108, -6] }, e: 'in' },
      { t: 14, k: { base0: [-30, -6, 0], base2: [30, -6, 0], base1: [0, -8, 4], low: [-10, -40, -26], mid: [10, -96, -26], up: [24, -136, -20], crown: [-10, -172, -12], armB: [-30, -112, -6], armF: [40, -108, -6] } },
      { t: 25, k: {}, e: 'out' }] },
    { id: 'flick', name: 'Flick', input: '5L', su: 7, ac: 3, rc: 13, group: 'Normals', kind: 'normal', role: 'starter', next: ['flick', 'splash'],
      hit: { lumps: ['p3', 'p2'], dmg: 30, adv: [4, 1], kb: 1.5, soak: 0.12, col: CRIMSON }, keys: [
      { t: 0, k: {} },
      { t: 5, k: { armF: [-14, 6, 4], up: [-6, 0, 0], crown: [-8, -2, 0] }, e: 'out' },
      { t: 7, k: { armF: [10, 4, 0], up: [6, 0, 0], crown: [8, -4, 0], p1: [40, 8, 15], p2: [74, 10, 12], p3: [104, 12, 13] }, e: 'snap' },
      { t: 10, k: { armF: [10, 4, 0], up: [6, 0, 0], crown: [8, -4, 0], p1: [40, 6, 15], p2: [76, 6, 12], p3: [108, 4, 13] } },
      { t: 23, k: {}, e: 'io' }] },
    { id: 'splash', name: 'Splash', input: '5H', su: 10, ac: 4, rc: 18, group: 'Normals', kind: 'normal', role: 'linker',
      hit: { lumps: ['armF', 'p1', 'p2', 'p3'], dmg: 60, adv: [12, -3], kb: 2.5, soak: 0.25, col: '#7d68ad' }, note: 'A bucketful. Soaks.', keys: [
      { t: 0, k: {} },
      { t: 7, k: { armF: [-34, 14, 6], up: [-12, 0, 0], crown: [-14, -4, 0], mid: [-6, 0, 0] }, e: 'out' },
      { t: 10, k: { armF: [34, -10, 4], up: [12, 0, 0], crown: [12, -4, 0], p1: [56, -14, 16], p2: [88, -28, 14], p3: [112, -50, 13] }, e: 'snap' },
      { t: 14, k: { armF: [34, -10, 4], up: [12, 0, 0], crown: [12, -4, 0], p1: [58, -18, 14], p2: [92, -34, 12], p3: [118, -60, 11] } },
      { t: 32, k: {}, e: 'io' }] },
    { id: 'hand', name: 'Borrowed Hand', input: '5S1', su: 12, ac: 1, rc: 24, group: 'Special 1', kind: 'special', keys: [
      { t: 0, k: {} },
      { t: 10, k: { armF: [-6, 6, 9], up: [-12, -4, 2], crown: [-16, -8, 0], mid: [-8, -2, 2], low: [-4, 0, 2] }, e: 'out' },
      { t: 13, k: { armF: [18, 2, -6], up: [10, -2, 0], crown: [12, -6, 0], mid: [6, 0, 0] }, e: 'snap' },
      { t: 37, k: {}, e: 'io' }] },
    // ---- art forms
    { id: 'wave', name: 'The Great Wave', input: '236H', su: 16, ac: 21, rc: 22, group: 'Art forms', kind: 'special', role: 'ender', slide: [16, 37, 4],
      hit: { lumps: ['p1', 'p2', 'p3', 'f0', 'f1', 'f2', 'f3', 'armF', 'crown'], dmg: 35, rehit: 7, adv: [8, -6], kb: 2.5, soak: 0.26, col: WAVE_BLUE },
      note: 'Hokusai, c.1831. Rears up into the wave and crashes forward. Three hits, soaks blue.', keys: [
      { t: 0, k: {} }, { t: 12, form: 'wave', w: 1, e: 'out' }, { t: 16, form: 'wave', w: 1 }, { t: 21, form: 'crash', w: 1, e: 'snap' },
      { t: 37, form: 'crash', w: 1 }, { t: 59, k: {}, e: 'io' }] },
    { id: 'scream', name: 'The Scream', input: '214S1', su: 14, ac: 2, rc: 24, group: 'Art forms', kind: 'special', role: 'linker',
      note: 'Munch, 1893. Stretches into the figure and screams: shock rings in the sky colours. Long stun.', keys: [
      { t: 0, k: {} }, { t: 10, form: 'scream', w: 1, e: 'out' }, { t: 30, form: 'scream', w: 1 }, { t: 40, k: {}, e: 'io' }] },
    { id: 'starry', name: 'The Starry Night', input: '236236 S1+S2', su: 18, ac: 50, rc: 26, group: 'Super', kind: 'super', role: 'ender',
      note: 'van Gogh, 1889. The cypress rises, the stars orbit, then they all come down on the opponent.', keys: [
      { t: 0, k: {} }, { t: 14, form: 'starry', w: 1, e: 'out' }, { t: 74, form: 'starry', w: 1 }, { t: 94, k: {}, e: 'io' }] },
    { id: 'mona', name: 'Mona Lisa', input: '22S2', su: 4, ac: 30, rc: 16, group: 'Art forms', kind: 'special',
      note: 'Leonardo, c.1503-1519. A counter: sits for the portrait, and whoever hits it gets framed.', keys: [
      { t: 0, k: {} }, { t: 4, form: 'mona', w: 1, e: 'snap' }, { t: 34, form: 'mona', w: 1 }, { t: 50, k: {}, e: 'io' }] },
    { id: 'mondrian', name: 'Composition with Red, Blue and Yellow', input: 'L+H', su: 8, ac: 4, rc: 30, group: 'Grabs', kind: 'grab',
      hit: { lumps: ['low', 'mid', 'crown'], dmg: 0, unblockable: true }, grab: { hold: 36, hit: { dmg: 120, kb: 8, lift: 9, stun: 30, soak: 0.35, col: MONDRIAN_RED } },
      note: 'Mondrian, 1930. Unfolds into a grid, closes around the opponent, then slams.', keys: [
      { t: 0, k: {} }, { t: 6, form: 'mondrian', w: 1, e: 'snap' }, { t: 12, form: 'mondrian', w: 1 }, { t: 42, k: {}, e: 'io' }] },
  ] as MoveSpec[],
  hand: { dmg: 50, stun: 26, kb: 3, soak: 0.2, col: OCHRE } as HitData,
  ring: { dmg: 30, stun: 48, kb: 1.5, soak: 0.15, col: SCREAM } as HitData,
  star: { dmg: 35, stun: 30, kb: 2, soak: 0.2, col: STAR } as HitData,
  strings: [
    { name: 'Wet on Wet', input: '5L 5L 5H > 236H', route: ['flick', 'flick', 'splash', 'wave'] },
    { name: 'Gallery Opening', input: '5H > 214S1 > Super', route: ['splash', 'scream', 'starry'] },
    { name: 'Composition', input: 'L+H, 5S1', route: ['mondrian', 'hand'] },
  ],
  reel: ['flick', 'splash', 'wave', 'scream', 'mona', 'mondrian', 'starry', 'seep'],
}
type Spec = typeof PALIMPSEST

type Lump = { id: string; p: V; v: V; rx: number; ry: number; tag: number }
type Target = { x: number; y: number; rx: number; ry: number; tag: number }
type Ring = { o: V; r: number; life: number; tag: string; done: boolean }
type Star = { st: 'off' | 'orbit' | 'fly' | 'gone'; v: V }

// ---------------------------------------------------------------------------------------------------------------
const VERT = `attribute vec2 aPos; uniform vec4 uRect; uniform vec2 uStage;
void main(){ vec2 s = mix(uRect.xy, uRect.zw, aPos); gl_Position = vec4(s.x / uStage.x * 2.0 - 1.0, 1.0 - s.y / uStage.y * 2.0, 0.0, 1.0); }`

const FRAG = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes; uniform float uScale, uTime, uFlash, uBlend, uFace, uSwirl, uFlow, uHandAng, uLook, uLookW, uAmt, uWob;
uniform vec4 uBall[20]; uniform vec4 uTag[5]; uniform vec4 uHand; uniform vec2 uCenter; uniform vec4 uFaceB; uniform vec4 uFlowRect;
uniform vec3 uC0, uC1, uC2, uC3, uHandCol;
uniform sampler2D uFlowTex;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y); }
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ v += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return v; }
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float seg(vec2 p, vec2 a, vec2 b, float r){ vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h) - r; }
float dE(vec2 p, vec4 b){ vec2 r = max(b.zw, vec2(0.5)); return (length((p - b.xy) / r) - 1.0) * min(r.x, r.y); }
float dB(vec2 p, vec4 b){ vec2 d = abs(p - b.xy) - b.zw + 3.0; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - 3.0; }
float gTag; float gOwn;
float body(vec2 p){
  float d = 1e5; gOwn = 1e5; gTag = 0.0;
  for (int j = 0; j < 5; j++){
    vec4 t = uTag[j];
    for (int k = 0; k < 4; k++){
      vec4 b = uBall[j * 4 + k];
      float tg = k == 0 ? t.x : (k == 1 ? t.y : (k == 2 ? t.z : t.w));
      if (b.z > 0.5 && b.w > 0.5){
        bool box = tg > 4.5;
        float di = box ? dB(p, b) : dE(p, b);
        d = smin(d, di, box ? 2.0 : uBlend);
        if (di < gOwn){ gOwn = di; gTag = tg; }
      }
    }
  }
  return d;
}
float sdHand(vec2 q){
  vec2 d = abs(q) - vec2(8.0, 7.5); float f = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - 4.0;
  for (int i = 0; i < 4; i++){ float fi = float(i), y = -7.5 + fi * 5.0, L = 12.0 - abs(fi - 1.6) * 2.4, w = sin(uTime * 7.0 + fi * 1.3) * 1.6;
    f = smin(f, seg(q, vec2(8.0, y), vec2(8.0 + L, y * 1.2 + w), 2.7), 3.0); }
  return smin(f, seg(q, vec2(0.0, 9.0), vec2(9.0, 16.0), 3.0), 3.0);
}
float hand(vec2 p){ if (uHand.w < 0.5) return 1e5; vec2 q = p - uHand.xy; float c = cos(uHandAng), s = sin(uHandAng);
  q = vec2(c * q.x + s * q.y, -s * q.x + c * q.y); q.x *= uFace; return sdHand(q / uHand.z) * uHand.z; }
// The painting each form turns into: palette and brushwork.
vec3 look(float L, vec2 q, float sw, float band, float band2){
  if (L < 1.5){ // The Great Wave: Prussian blue, pale crests
    vec3 c = mix(vec3(0.09, 0.20, 0.40), vec3(0.22, 0.40, 0.66), smoothstep(-0.4, 0.6, sin(sw * 3.0 + q.y * 4.0)));
    return mix(c, vec3(0.66, 0.76, 0.84), smoothstep(0.75, 0.95, sin(sw * 9.0 + band2 * 5.0)) * 0.8); }
  if (L < 2.5){ // The Scream: bands of orange and red sky, blue-black water
    float s = sin(q.y * 7.0 + sin(q.x * 3.0 + uTime) * 1.4 - uTime * 1.5);
    vec3 c = mix(vec3(0.75, 0.24, 0.12), vec3(0.93, 0.55, 0.18), smoothstep(-0.5, 0.5, s));
    return mix(c, vec3(0.16, 0.22, 0.36), smoothstep(0.4, 0.9, sin(q.y * 3.0 - q.x * 2.0 + uTime * 0.7))); }
  if (L < 3.5){ // The Starry Night: deep blue, short swirling dashes
    vec3 c = mix(vec3(0.07, 0.12, 0.36), vec3(0.20, 0.36, 0.70), smoothstep(-0.5, 0.5, band));
    float dash = smoothstep(0.55, 0.9, sin(sw * 12.0) * sin(length(q) * 40.0 + band2 * 6.0));
    return mix(c, vec3(0.62, 0.76, 0.92), dash * 0.7); }
  if (L < 4.5){ // Mona Lisa: sfumato browns and olives
    vec3 c = mix(vec3(0.17, 0.12, 0.07), vec3(0.36, 0.33, 0.18), smoothstep(-0.6, 1.2, -q.y + band2 * 0.6));
    return c * (0.85 + 0.25 * fbm(q * 3.0)); }
  return vec3(0.95, 0.93, 0.88);
}
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uScale;
  // the fluid: how far the paint here has been pushed
  vec2 fuv = (p - uFlowRect.xy) / uFlowRect.zw;
  float inside = step(0.0, fuv.x) * step(fuv.x, 1.0) * step(0.0, fuv.y) * step(fuv.y, 1.0);
  vec3 fl = texture2D(uFlowTex, clamp(fuv, 0.0, 1.0)).rgb;
  vec2 off = (fl.xy - 0.5) * 80.0 * inside;
  vec2 pw = p + off * uWob;
  float de = smin(body(pw + vec2(-4.0, -5.0)), hand(pw + vec2(-4.0, -5.0)), 14.0);
  float dh = hand(pw), db = body(pw), tag = gTag, own = gOwn;
  float d = smin(db, dh, 14.0), px = 1.0 / uScale;
  float alpha = 1.0 - smoothstep(-px, px, d);
  if (alpha <= 0.0) discard;
  float emb = clamp((de - d) / 6.4, -1.0, 1.0); // light from the upper left
  vec2 pp = p + off * uAmt;
  vec2 q = (pp - uCenter) / 80.0; q.x *= uFace;
  float r = length(q), a = atan(q.y, q.x), t = uTime * uFlow;
  vec2 w = vec2(fbm(q * 1.7 + t * 0.15), fbm(q * 1.7 + 4.1 - t * 0.12));
  float sw = a + log(r + 0.2) * uSwirl - t + (w.x - 0.5) * 3.0 + fl.z * 2.0;
  float band = sin(sw * 2.0), band2 = fbm(q * 2.4 + w * 2.5 + vec2(sw * 0.25, 0.0));
  vec3 col = mix(uC0, uC1, smoothstep(-0.25, 0.35, band));
  col = mix(col, uC2, smoothstep(0.52, 0.7, band2));
  col = mix(col, uC3, smoothstep(0.93, 0.99, abs(sin(sw * 6.0 + band2 * 7.0))) * 0.8);
  if (uLookW > 0.0) col = mix(col, look(uLook, q, sw, band, band2), uLookW);
  vec3 ink = vec3(0.078, 0.071, 0.11);
  if (tag > 0.5 && tag < 1.5){ // star: bright core, rings of brushstrokes
    col = mix(vec3(1.0, 0.82, 0.25), vec3(1.0, 0.98, 0.85), smoothstep(-2.0, -12.0, own));
    col = mix(col, vec3(0.92, 0.7, 0.18), 0.35 * step(0.5, fract(own * 0.16 + uTime * 0.5)));
  } else if (tag > 1.5 && tag < 2.5){ // foam claws
    col = mix(vec3(0.95, 0.94, 0.88), vec3(0.55, 0.68, 0.82), step(0.68, noise(pp * 0.35)));
  } else if (tag > 2.5 && tag < 3.5){ // a face
    vec3 skin = uLook < 2.5 ? vec3(0.80, 0.72, 0.52) : vec3(0.85, 0.64, 0.40);
    col = skin * (0.9 + 0.12 * fbm(pp * 0.08));
    vec2 f = (p - uFaceB.xy) / max(uFaceB.zw, vec2(1.0));
    if (uLook < 2.5){ // the scream: hollow eyes, open mouth
      float e = min(length((vec2(abs(f.x), f.y) - vec2(0.34, -0.12)) / vec2(0.16, 0.24)), length((f - vec2(0.0, 0.46)) / vec2(0.17, 0.28)));
      col = mix(vec3(0.16, 0.12, 0.10), col, smoothstep(0.85, 1.1, e));
    } else { // the smile
      float e = length((vec2(abs(f.x), f.y) - vec2(0.32, -0.12)) / vec2(0.12, 0.05));
      float m = abs(f.y - (0.46 - 0.6 * f.x * f.x)) / 0.035 + step(0.3, abs(f.x)) * 9.0;
      col = mix(vec3(0.24, 0.14, 0.08), col, smoothstep(0.85, 1.1, min(e, m)));
    }
  } else if (tag > 3.5 && tag < 4.5){ // cypress: dark green flames
    col = mix(vec3(0.06, 0.12, 0.07), vec3(0.22, 0.34, 0.16), smoothstep(-0.3, 0.6, sin(pp.y * 0.22 + sin(pp.x * 0.25 + uTime) * 1.8)));
  } else if (tag > 4.5){ // Mondrian cells with heavy black lines
    col = tag < 5.5 ? vec3(0.82, 0.12, 0.14) : (tag < 6.5 ? vec3(0.10, 0.22, 0.58) : (tag < 7.5 ? vec3(0.95, 0.78, 0.12) : vec3(0.95, 0.93, 0.88)));
    col = mix(col, ink, smoothstep(-6.0, -5.0, own));
    emb = 0.3;
  }
  col = mix(col, uHandCol, smoothstep(6.0, -6.0, dh - db) * 0.7);
  if (tag < 4.5) col *= 0.9 + 0.1 * noise(vec2(sw * 14.0, r * 40.0));
  col *= 0.74 + 0.4 * (emb * 0.5 + 0.5);
  col += uC3 * pow(max(emb, 0.0), 3.0) * smoothstep(0.5, 0.75, band2) * 0.5;
  col = mix(col, ink, smoothstep(-3.0, -2.0, d));
  col = mix(col, vec3(1.0), uFlash);
  gl_FragColor = vec4(col * alpha, alpha);
}`

// ---------------------------------------------------------------------------------------------------------------
export class Palimpsest extends Base<MoveSpec> {
  readonly name = 'Palimpsest'
  readonly blurb = 'Twenty soft lumps in a WebGL shader, on top of a small fluid sim. Turns into five famous paintings. Soaks whoever it hits.'
  spec_: Spec = structuredClone(PALIMPSEST)
  get moves() { return this.spec_.moves }
  soakable = false
  usesGL = true
  width = 38
  private clock = 0
  private seepDir = 1
  private lumps: Lump[] = []
  private hand = { on: false, p: [0, 0] as V, t: 0, hit: false }
  private rings: Ring[] = []
  private stars: Star[] = []
  private grabbed: { v: Base; t: number; cx: number } | null = null
  private flash = 0
  private look = 0
  private lookW = 0
  readonly fluid = new Fluid()
  private lastCenter: V | null = null

  constructor() { super(); this.m = this.moves[0]; this.reset() }
  private reset() {
    const s = this.spec_.body.size
    this.lumps = Object.entries(this.spec_.lumps).map(([id, [x, y, r]]) => ({ id, p: this.S([x * s, y * s]), v: [0, 0] as V, rx: r * s, ry: r * s, tag: 0 }))
    this.stars = Array.from({ length: 6 }, () => ({ st: 'off' as const, v: [0, 0] as V }))
  }
  spec() { return this.spec_ }
  private lump(id: string) { return this.lumps.find(l => l.id === id)! }

  protected canStart(m: MoveSpec) { return !this.grabbed || !!m.loop }
  protected onStart(m: MoveSpec) {
    if (m.id === 'seep') this.seepDir = this.x > 620 ? -1 : this.x < 340 ? 1 : this.seepDir
    if (m.id === 'starry') this.stars.forEach(s => (s.st = 'orbit'))
  }
  protected onStruck(at: V) {
    this.flash = 8
    for (const L of this.lumps) { const d = sub(L.p, at), l = len(d) || 1; if (l < 120) L.v = add(L.v, mul(d, (7 * (1 - l / 120)) / l)) }
    if (this.grabbed) { const v = this.grabbed.v; v.held = null; v.stun = Math.max(v.stun, 8); this.grabbed = null }
  }

  /** Where each lump wants to be this frame: the rest shape, keyframe offsets, and the art form blended in. */
  private targets(): Target[] {
    const sp = this.spec_, m = this.m, ks = m.keys, t = this.t
    const keyT = (k: Key | undefined, cx = 0): Target[] => {
      const F = k?.form ? sp.forms[k.form] : undefined, w = k?.form ? (k.w ?? 1) : 0, fx = (F?.at ?? 0) + cx
      return Object.entries(sp.lumps).map(([id, [x, y, r]]) => {
        const o = k?.k?.[id] ?? [0, 0, 0], rest: Target = { x: x + o[0], y: y + o[1], rx: r + o[2], ry: r + o[2], tag: TAG.body }
        const f = F?.lumps[id]
        if (!f || w <= 0) return rest
        return { x: lerp(rest.x, f[0] + fx, w), y: lerp(rest.y, f[1], w), rx: lerp(rest.rx, f[2], w), ry: lerp(rest.ry, f[3], w), tag: w > 0.5 ? (f[4] ?? TAG.body) : TAG.body }
      })
    }
    if (this.grabbed) { this.look = 5; this.lookW = 1; return keyT({ t: 0, form: 'cage', w: 1 }, this.grabbed.cx) }
    if (!ks.length) { this.look = 0; this.lookW = 0; return keyT(undefined) }
    let a = ks[ks.length - 1], b = a, u = 1
    if (t <= ks[0].t) { a = b = ks[0]; u = 1 }
    else for (let i = 1; i < ks.length; i++) if (t <= ks[i].t) { a = ks[i - 1]; b = ks[i]; u = ease[b.e ?? 'io'](clamp((t - a.t) / (b.t - a.t || 1), 0, 1)); break }
    const A = keyT(a), B = keyT(b)
    const la = a.form ? sp.forms[a.form].look : 0, lb = b.form ? sp.forms[b.form].look : 0
    this.look = lb || la; this.lookW = lerp(a.form ? a.w ?? 1 : 0, b.form ? b.w ?? 1 : 0, u)
    return A.map((p, i) => ({ x: lerp(p.x, B[i].x, u), y: lerp(p.y, B[i].y, u), rx: lerp(p.rx, B[i].rx, u), ry: lerp(p.ry, B[i].ry, u), tag: u < 0.5 ? p.tag : B[i].tag }))
  }

  tick() {
    this.clock++
    if (this.grabbed) this.t = Math.min(this.t, this.m.su + this.m.ac - 1)
    this.baseTick()
    const sp = this.spec_, s = sp.body.size, m = this.m
    const walking = m.id === 'walk'
    if (walking) this.walkPh += Math.abs(this.walkV) * 0.09
    if (m.id === 'seep' && this.t > 9 && this.t <= 14) this.x = clamp(this.x + this.seepDir * 36, 90, 870)
    if (m.slide && this.t >= m.slide[0] && this.t < m.slide[1]) this.x = clamp(this.x + this.face * m.slide[2], 70, 890)
    const T = this.targets(), recoil = this.recoil
    T.forEach((tg, i) => {
      const L = this.lumps[i]
      if (L.id.startsWith('f') && this.starTick(L, i)) return
      let tx = tg.x, ty = tg.y
      tx += Math.sin(this.clock * 0.05 + i * 1.1) * 3; ty += Math.cos(this.clock * 0.043 + i * 1.7) * 3
      const k = 1 + 0.04 * Math.sin(this.clock * 0.07 + i)
      if (walking) { tx += ty * 0.1; if (L.id === 'base0') ty += Math.max(0, Math.sin(this.walkPh)) * 10; if (L.id === 'base2') ty += Math.max(0, -Math.sin(this.walkPh)) * 10 }
      if (recoil > 0) { tx -= ty * 0.25 * recoil; ty *= 1 - 0.3 * recoil * (this.down > 0 ? 1.8 : 1) } // knocked back, or flattened when down
      const P = this.S([tx * s, ty * s])
      L.v = mul(add(L.v, mul(sub(P, L.p), 0.2)), 0.74); L.p = add(L.p, L.v)
      L.rx = lerp(L.rx, Math.max(0, tg.rx * s * k), 0.35); L.ry = lerp(L.ry, Math.max(0, tg.ry * s * k), 0.35); L.tag = tg.tag
    })
    // Borrowed Hand
    const Hh = this.hand
    if (m.id === 'hand' && this.t === m.su) { Hh.on = true; Hh.t = 0; Hh.hit = false; Hh.p = add(this.lump('armF').p, [this.face * 16 * s, 0]) }
    if (Hh.on) { Hh.t++; Hh.p = [Hh.p[0] + this.face * 7.5, Hh.p[1] + Math.sin(Hh.t * 0.25) * 0.8]; if (Hh.p[0] < -60 || Hh.p[0] > 1020 || (Hh.hit && Hh.t > 4)) Hh.on = false }
    // The Scream: shock rings
    if (m.id === 'scream' && this.t === m.su) this.rings.push({ o: this.lump('crown').p, r: 30, life: 46, tag: `ring${this.clock}`, done: false })
    for (const R of this.rings) { R.r += 9; R.life-- }
    this.rings = this.rings.filter(R => R.life > 0)
    // Mondrian: hold, then slam
    const g = this.grabbed
    if (g) {
      g.t++; g.v.lift = lerp(g.v.lift, 24, 0.2)
      if (g.t >= m.grab!.hold) {
        this.grabbed = null; g.v.held = null
        g.v.react(m.grab!.hit, this, [g.v.x, g.v.ground - 90], false, 0)
        this.world.shake(10); this.t = m.su + m.ac + 1
      }
    }
    if (this.flash > 0) this.flash--
  }

  /** The Starry Night: stars orbit while it gathers, then each one flies at the opponent. Returns true if it moved the lump. */
  private starTick(L: Lump, i: number): boolean {
    const k = i - this.lumps.findIndex(l => l.id === 'f0'), S = this.stars[k]
    if (!S || S.st === 'off') return false
    const m = this.m, s = this.spec_.body.size
    if (m.id !== 'starry' && S.st === 'orbit') { S.st = 'gone' }
    if (S.st === 'gone') { L.rx = lerp(L.rx, 0, 0.3); L.ry = L.rx; if (L.rx < 0.6) { L.rx = L.ry = 0; S.st = 'off' } return true }
    L.tag = TAG.star
    if (S.st === 'orbit') {
      const c = this.S([10 * s, 130 * s]), a = this.clock * 0.09 + (k * Math.PI * 2) / 6, R = 120 * s
      const P: V = [c[0] + Math.cos(a) * R, c[1] + Math.sin(a) * R * 0.55]
      L.v = mul(add(L.v, mul(sub(P, L.p), 0.25)), 0.7); L.p = add(L.p, L.v)
      L.rx = L.ry = lerp(L.rx, 13 * s, 0.15)
      if (this.t >= m.su + k * 4) { S.st = 'fly'; const d = sub([this.opp.x, this.opp.ground - 80], L.p), l = len(d) || 1; S.v = mul(d, 12 / l) }
      return true
    }
    // flying: home in a little
    const d = sub([this.opp.x, this.opp.ground - 80], L.p), l = len(d) || 1
    S.v = mul(add(mul(S.v, 0.9), mul(d, 1.4 / l)), 1); const sp = len(S.v) || 1; S.v = mul(S.v, 12 / sp)
    L.p = add(L.p, S.v); L.rx = L.ry = 13 * s
    if (L.p[0] < 0 || L.p[0] > STAGE_W || L.p[1] > STAGE_H || this.t > m.su + m.ac) S.st = 'gone'
    return true
  }

  hurt(): Capsule[] {
    if (this.m.id === 'seep' && this.t >= 6 && this.t <= 17) return [] // underground: nothing to hit
    return this.lumps.filter(l => Math.min(l.rx, l.ry) > 7 && l.tag !== TAG.star).map(l => this.lumpCap(l, 0.9))
  }
  private lumpCap(l: Lump, k: number, grow = 0): Capsule {
    const long = l.rx >= l.ry, half = Math.abs(l.rx - l.ry) * k, r = Math.min(l.rx, l.ry) * k + grow
    const ax: V = long ? [half, 0] : [0, half]
    return { a: sub(l.p, ax), b: add(l.p, ax), r, tag: l.id }
  }
  hit(): Hit[] {
    const out: Hit[] = [], m = this.m, sp = this.spec_
    if (m.hit && this.t >= m.su && this.t < m.su + m.ac && !this.grabbed)
      for (const id of m.hit.lumps) { const l = this.lump(id); if (Math.min(l.rx, l.ry) > 3) { const c = this.lumpCap(l, 1, 2); out.push(H(c.a, c.b, c.r, m.id, m.hit)) } }
    if (this.hand.on && !this.hand.hit) out.push(H(add(this.hand.p, [this.face * 10 * this.handScale(), 0]), add(this.hand.p, [this.face * 10 * this.handScale(), 0]), 17 * this.handScale(), 'hand', sp.hand))
    for (const R of this.rings) if (!R.done) { const x = R.o[0] + this.face * R.r; out.push(H([x, this.ground - 12], [x, this.ground - 190], 16, R.tag, sp.ring)) }
    this.lumps.forEach(l => { if (l.id.startsWith('f')) { const k = Number(l.id.slice(1)), S = this.stars[k]; if (S?.st === 'fly') out.push(H(l.p, l.p, l.rx + 2, `star${k}`, sp.star)) } })
    return out
  }
  landed(tag: string, victim: Base, blocked: boolean) {
    if (tag === 'hand') { this.hand.hit = true; this.hand.t = 0 }
    if (tag.startsWith('ring')) { const R = this.rings.find(r => r.tag === tag); if (R) R.done = true }
    if (tag.startsWith('star')) { const S = this.stars[Number(tag.slice(4))]; if (S) S.st = 'gone' }
    const m = this.m
    if (tag === m.id && m.grab && !blocked && !victim.held && !this.grabbed) {
      victim.held = this; victim.stun = 0; victim.vx = 0; victim.vy = 0
      this.grabbed = { v: victim, t: 0, cx: (victim.x - this.x) * this.face / this.spec_.body.size }
    }
  }
  /** Mona Lisa: a hit during the sitting gets eaten, and the attacker ends up in a gilded frame. */
  tryCounter(_h: Hit, from: Base) {
    const m = this.m
    if (m.id !== 'mona' || this.t < m.su || this.t >= m.su + m.ac) return false
    from.m = from.moves[0]; from.t = 0; from.stun = 70; from.vx = 0
    this.world.spawn(framed(from))
    this.flash = 6; this.t = m.su + m.ac
    return true
  }
  private handScale = () => 1.7 * this.spec_.body.size

  remix(rng: () => number) {
    const sets = [['#b8323f', '#7d68ad', '#e0a849', '#f2e6c9'], ['#1f6f8b', '#99c24d', '#f18f01', '#f6f1d1'], ['#2d1e2f', '#e94f37', '#f6f7eb', '#44bba4'],
      ['#3a0ca3', '#f72585', '#4cc9f0', '#ffffff'], ['#264653', '#e9c46a', '#e76f51', '#f4efe6'], ['#5f0f40', '#9a031e', '#fb8b24', '#e36414']]
    const [a, b, c, d] = sets[Math.floor(rng() * sets.length)]
    const sp = this.spec_
    sp.palette = { crimson: a, lavender: b, ochre: c, cream: d, hand: c }
    sp.body = { size: 0.85 + rng() * 0.45, blend: 14 + rng() * 22, swirl: 1.2 + rng() * 3, flow: 0.2 + rng() * 0.8 }
    sp.fluid = Object.keys(FLUIDS)[Math.floor(rng() * 4)]
    this.reset()
  }

  // ---------------------------------------------------------------------------------------------------------------
  private gl: WebGLRenderingContext | null = null
  private prog: WebGLProgram | null = null
  private buf: WebGLBuffer | null = null
  private tex: WebGLTexture | null = null
  private loc: Record<string, WebGLUniformLocation | null> = {}
  private balls = new Float32Array(80)
  private tags = new Float32Array(20)
  /** Stage pixels the shader ran on last frame (for the perf readout). */
  shadedArea = 0

  /** Draw into the shared WebGL canvas. The page clears it once per frame; fighters only add. */
  draw(Ls: Layers) {
    const gl = Ls.gl
    this.drawRings(Ls)
    if (!gl) return
    if (this.gl !== gl) this.init(gl)
    // the fluid runs at draw time: it only changes the look, never a hitbox
    const c = this.lump('mid').p, moved: V = this.lastCenter ? sub(c, this.lastCenter) : [0, 0]
    this.lastCenter = c
    this.fluid.step(c, moved, this.lumps.filter(l => l.rx > 4).map(l => ({ p: l.p, v: l.v, r: l.rx })), FLUIDS[this.spec_.fluid] ?? FLUIDS.oil)
    const L = this.loc, sp = this.spec_, F = FLUIDS[sp.fluid] ?? FLUIDS.oil
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.useProgram(this.prog)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf)
    const a = gl.getAttribLocation(this.prog!, 'aPos'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0)
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.fluid.N, this.fluid.N, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.fluid.bytes)
    gl.uniform1i(L.uFlowTex, 0)
    gl.uniform4f(L.uFlowRect, this.fluid.x0, this.fluid.y0, this.fluid.size, this.fluid.size)
    gl.uniform1f(L.uAmt, F.amt); gl.uniform1f(L.uWob, F.wob)
    this.balls.fill(0); this.tags.fill(0)
    this.lumps.slice(0, 20).forEach((l, i) => { this.balls.set([l.p[0], l.p[1], l.rx, l.ry], i * 4); this.tags[i] = l.tag })
    gl.uniform4fv(L.uBall, this.balls); gl.uniform4fv(L.uTag, this.tags)
    const face = this.lump('crown'); gl.uniform4f(L.uFaceB, face.p[0], face.p[1], face.rx, face.ry)
    gl.uniform2f(L.uRes, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.uniform2f(L.uStage, STAGE_W, STAGE_H)
    gl.uniform1f(L.uScale, Ls.scale); gl.uniform1f(L.uTime, Ls.time); gl.uniform1f(L.uFlash, this.flash / 10)
    gl.uniform1f(L.uBlend, sp.body.blend * sp.body.size); gl.uniform1f(L.uFace, this.face); gl.uniform1f(L.uSwirl, sp.body.swirl); gl.uniform1f(L.uFlow, sp.body.flow)
    gl.uniform1f(L.uLook, this.look); gl.uniform1f(L.uLookW, this.lookW)
    gl.uniform2f(L.uCenter, ...this.lump('mid').p)
    const Hh = this.hand, hs = this.handScale()
    gl.uniform4f(L.uHand, Hh.p[0], Hh.p[1], hs, Hh.on ? 1 : 0)
    gl.uniform1f(L.uHandAng, Hh.hit ? -0.6 * this.face : Math.sin(Hh.t * 0.25) * 0.15)
    const P = sp.palette
    gl.uniform3f(L.uC0, ...rgb(P.crimson)); gl.uniform3f(L.uC1, ...rgb(P.lavender)); gl.uniform3f(L.uC2, ...rgb(P.ochre)); gl.uniform3f(L.uC3, ...rgb(P.cream)); gl.uniform3f(L.uHandCol, ...rgb(P.hand))
    // Shade only the boxes around the body, the hand and flying stars, not the whole screen: fill rate is the cost on phones.
    const pad = sp.body.blend + 14, boxes: number[][] = []
    const near = this.lumps.filter(l => l.rx > 0.5 && !(l.tag === TAG.star && this.starFlying(l)))
    if (near.length) boxes.push([Math.min(...near.map(l => l.p[0] - l.rx)) - pad, Math.min(...near.map(l => l.p[1] - l.ry)) - pad, Math.max(...near.map(l => l.p[0] + l.rx)) + pad, Math.max(...near.map(l => l.p[1] + l.ry)) + pad])
    for (const l of this.lumps) if (l.rx > 0.5 && l.tag === TAG.star && this.starFlying(l)) boxes.push([l.p[0] - 30, l.p[1] - 30, l.p[0] + 30, l.p[1] + 30])
    if (Hh.on) { const r = 50 * hs / 1.7; boxes.push([Hh.p[0] - r, Hh.p[1] - r, Hh.p[0] + r, Hh.p[1] + r]) }
    this.shadedArea = 0
    for (const b of boxes) { gl.uniform4f(L.uRect, b[0], b[1], b[2], b[3]); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); this.shadedArea += Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]) }
  }
  private starFlying(l: Lump) { const S = this.stars[Number(l.id.slice(1))]; return l.id.startsWith('f') && S?.st === 'fly' }
  /** The Scream's shock rings: wavy arcs in the painting's colours, on the light layer. */
  private drawRings(Ls: Layers) {
    const c = Ls.fx
    for (const R of this.rings) {
      const k = Math.min(1, R.life / 12)
      for (const [dr, col] of [[0, '#f08a3a'], [-16, '#d9452b'], [-32, '#f2c14e'], [-48, '#3a5a9a']] as const) {
        const r = R.r + dr; if (r < 10) continue
        c.beginPath()
        for (let i = 0; i <= 40; i++) {
          const a = -1.1 + (2.2 * i) / 40, rr = r + Math.sin(a * 9 + R.r * 0.08) * 6
          const x = R.o[0] + this.face * Math.cos(a) * rr, y = R.o[1] + Math.sin(a) * rr * 0.9
          if (i) c.lineTo(x, y); else c.moveTo(x, y)
        }
        c.strokeStyle = col; c.globalAlpha = 0.75 * k; c.lineWidth = 7; c.lineCap = 'round'; c.stroke()
      }
      c.globalAlpha = 1
    }
  }

  private init(gl: WebGLRenderingContext) {
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader'); return s }
    const p = gl.createProgram()!
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link')
    this.gl = gl; this.prog = p
    for (const n of ['uRect', 'uStage', 'uRes', 'uScale', 'uTime', 'uFlash', 'uBlend', 'uFace', 'uSwirl', 'uFlow', 'uHandAng', 'uBall', 'uTag', 'uHand', 'uCenter', 'uFaceB', 'uFlowRect', 'uFlowTex', 'uLook', 'uLookW', 'uAmt', 'uWob', 'uC0', 'uC1', 'uC2', 'uC3', 'uHandCol'])
      this.loc[n] = gl.getUniformLocation(p, n) ?? gl.getUniformLocation(p, n + '[0]')
    this.buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
    this.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }
}

// ---------------------------------------------------------------------------------------------------------------
/** The Mona Lisa counter's effect: a gilded frame around the attacker while they stand stunned in it. */
function framed(v: Base): Effect {
  let life = 70
  return {
    tick() { life--; return life > 0 && v.stun > 0 },
    draw(L) {
      const hs = v.hurt(); if (!hs.length) return
      const x0 = Math.min(...hs.map(k => Math.min(k.a[0], k.b[0]) - k.r)) - 18, x1 = Math.max(...hs.map(k => Math.max(k.a[0], k.b[0]) + k.r)) + 18
      const y0 = Math.min(...hs.map(k => Math.min(k.a[1], k.b[1]) - k.r)) - 18, y1 = Math.max(...hs.map(k => Math.max(k.a[1], k.b[1]) + k.r)) + 10
      const c = L.over, k = Math.min(1, (70 - life) / 6, life / 8), w = 16
      c.save(); c.globalAlpha = k
      const g = c.createLinearGradient(x0, y0, x1, y1)
      g.addColorStop(0, '#7a5a1c'); g.addColorStop(0.3, '#f3d27a'); g.addColorStop(0.55, '#b4862e'); g.addColorStop(0.8, '#ffe8a0'); g.addColorStop(1, '#6e4f17')
      c.lineWidth = w; c.strokeStyle = g; c.strokeRect(x0, y0, x1 - x0, y1 - y0)
      c.lineWidth = 2; c.strokeStyle = '#3a2a0c'; c.strokeRect(x0 - w / 2, y0 - w / 2, x1 - x0 + w, y1 - y0 + w); c.strokeRect(x0 + w / 2, y0 + w / 2, x1 - x0 - w, y1 - y0 - w)
      for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) { c.beginPath(); c.arc(x, y, w * 0.8, 0, 7); c.fillStyle = g; c.fill(); c.strokeStyle = '#3a2a0c'; c.stroke() }
      c.fillStyle = '#d9b45c'; c.fillRect((x0 + x1) / 2 - 46, y1 + 14, 92, 18); c.fillStyle = '#2a1c06'; c.font = '600 11px Georgia, serif'; c.textAlign = 'center'; c.textBaseline = 'middle'
      c.fillText('Untitled (Framed)', (x0 + x1) / 2, y1 + 23.5)
      c.restore()
    },
  }
}
