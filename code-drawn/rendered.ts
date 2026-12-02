// One 3D source, many 2D looks. A rigged model is posed by its animation clips, rendered small or large, and run
// through a post pass that picks the look: smooth toon (HD), chunky arcade sprites, or true pixel art. Hit and hurt
// capsules come from the bones, so gameplay data does not depend on the look. Runs in the browser and headless.
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'

export type StyleId = 'hd' | 'arcade' | 'pixel' | 'raw'
export type Style = { name: string; scale: number; fps: number; tones: number; outline: number; toon: boolean; blurb: string }
export const STYLES: Record<StyleId, Style> = {
  hd: { name: 'HD toon', scale: 1, fps: 60, tones: 0, outline: 3, toon: true, blurb: 'Full res, 60 fps, toon light and ink. The Guilty Gear / Injustice-ish end.' },
  arcade: { name: 'Arcade sprite', scale: 1 / 3, fps: 15, tones: 6, outline: 1, toon: true, blurb: 'One third res, 15 fps, 6 tones per color. Street Fighter III-ish.' },
  pixel: { name: 'Pixel art', scale: 1 / 6, fps: 10, tones: 3, outline: 1, toon: true, blurb: 'One sixth res, 10 fps, 3 tones per color. 16-bit era.' },
  raw: { name: 'Raw 3D', scale: 1, fps: 60, tones: 0, outline: 0, toon: false, blurb: 'The source with plain lighting, for comparison.' },
}
export const W = 960, H = 480

type Fighter = { root: THREE.Object3D; mixer: THREE.AnimationMixer; clips: Map<string, THREE.AnimationClip>; action?: THREE.AnimationAction; clip: string; t: number; mats: THREE.MeshToonMaterial[]; plain: THREE.Material[]; face: number; main: THREE.Color }
export type Capsule = { a: [number, number]; b: [number, number]; r: number; hit: boolean; tag: string }

const HURT: [string, string, number, string][] = [
  ['Head', 'Head_end', 26, 'head'], ['Abdomen', 'Neck', 30, 'torso'],
  ['UpperArm.L', 'LowerArm.L', 12, 'arm'], ['LowerArm.L', 'Palm2.L', 12, 'arm'], ['UpperArm.R', 'LowerArm.R', 12, 'arm'], ['LowerArm.R', 'Palm2.R', 12, 'arm'],
  ['UpperLeg.L', 'LowerLeg.L', 14, 'leg'], ['LowerLeg.L', 'Foot.L', 13, 'leg'], ['UpperLeg.R', 'LowerLeg.R', 14, 'leg'], ['LowerLeg.R', 'Foot.R', 13, 'leg'],
]
const ONESHOT = new Set(['Punch', 'Jump', 'Death', 'Yes', 'No', 'Wave', 'ThumbsUp', 'WalkJump'])

const POST_VS = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`
const POST_FS = `
precision highp float;
uniform sampler2D map; uniform vec2 res; uniform float outline; uniform int count; uniform vec3 pal[48]; uniform vec3 ink;
varying vec2 vUv;
vec3 toSrgb(vec3 c){ return pow(max(c, 0.0), vec3(1.0/2.2)); }
void main(){
  vec2 px = 1.0 / res;
  vec2 uv = (floor(vUv * res) + 0.5) * px;           // sample on the low-res grid: hard pixel edges
  vec4 c = texture2D(map, uv);
  if (c.a < 0.5) {                                   // outside the body: ink where a neighbour is inside
    float o = 0.0;
    if (outline > 0.0) {
      for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++) {
        if (abs(float(i)) > outline || abs(float(j)) > outline) continue;
        o = max(o, texture2D(map, uv + vec2(float(i), float(j)) * px).a);
      }
    }
    gl_FragColor = o > 0.5 ? vec4(ink, 1.0) : vec4(0.0);
    return;
  }
  vec3 s = toSrgb(c.rgb);
  if (count > 0) {                                   // snap to the fighter's palette: real sprite colours
    float best = 1e9; vec3 pick = s;
    for (int k = 0; k < 48; k++) { if (k >= count) break; vec3 d = s - pal[k]; float e = dot(d, d); if (e < best) { best = e; pick = pal[k]; } }
    s = pick;
  }
  gl_FragColor = vec4(s, 1.0);
}`

export class Stage3D {
  scene = new THREE.Scene()
  cam = new THREE.PerspectiveCamera(20, W / H, 1, 100)
  fighters: Fighter[] = []
  style: StyleId = 'hd'
  target: THREE.WebGLRenderTarget
  post: THREE.ShaderMaterial
  postScene = new THREE.Scene()
  postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  ramp: THREE.DataTexture
  time = 0

  constructor(public gl: THREE.WebGLRenderer) {
    gl.setClearColor(0x000000, 0)
    this.cam.position.set(0, 2.4, 19); this.cam.lookAt(0, 2.1, 0)
    const key = new THREE.DirectionalLight(0xfff1dc, 1.8); key.position.set(-4, 8, 9)
    const rim = new THREE.DirectionalLight(0x9fd0ff, 1.3); rim.position.set(6, 4, -8)
    this.scene.add(key, rim, new THREE.HemisphereLight(0xbfd7ff, 0x3a2a24, 0.5))
    const data = new Uint8Array([70, 70, 70, 255, 165, 165, 165, 255, 255, 255, 255, 255]) // three light bands
    this.ramp = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat); this.ramp.magFilter = this.ramp.minFilter = THREE.NearestFilter; this.ramp.needsUpdate = true
    this.target = new THREE.WebGLRenderTarget(W, H, { magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter })
    this.post = new THREE.ShaderMaterial({
      vertexShader: POST_VS, fragmentShader: POST_FS, transparent: true, depthTest: false,
      uniforms: { map: { value: this.target.texture }, res: { value: new THREE.Vector2(W, H) }, outline: { value: 2 }, count: { value: 0 }, pal: { value: Array.from({ length: 48 }, () => new THREE.Vector3()) }, ink: { value: new THREE.Vector3(0.06, 0.05, 0.08) } },
    })
    this.postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.post))
  }

  /** Load the model twice: P1 on the left facing right, P2 on the right facing left in its alt colour. */
  async load(buf: ArrayBuffer) {
    const gltf: any = await new Promise((ok, no) => new GLTFLoader().parse(buf, '', ok, no))
    for (const [x, face, alt] of [[-2.6, 1, false], [2.6, -1, true]] as const) {
      const root = cloneSkinned(gltf.scene); root.position.x = x; root.rotation.y = face * Math.PI / 2; root.scale.setScalar(1)
      const mats: THREE.MeshToonMaterial[] = [], plain: THREE.Material[] = []
      let main = new THREE.Color()
      root.traverse((o: any) => {
        if (!o.isMesh) return
        const src = (Array.isArray(o.material) ? o.material : [o.material]).map((m: any) => m.clone())
        o.userData.plain = src.length > 1 ? src : src[0]
        const toon = src.map((m: any) => {
          const t = new THREE.MeshToonMaterial({ color: m.color.clone(), gradientMap: this.ramp, name: m.name })
          if (alt && m.name === 'Main') { t.color.setHSL(0.58, 0.75, 0.32); m.color.copy(t.color) }
          if (m.name === 'Main') main = t.color
          mats.push(t); plain.push(m); return t
        })
        o.userData.toon = toon.length > 1 ? toon : toon[0]
        o.frustumCulled = false
      })
      this.scene.add(root)
      const clips = new Map<string, THREE.AnimationClip>(gltf.animations.map((c: THREE.AnimationClip) => [c.name, c]))
      const f: Fighter = { root, mixer: new THREE.AnimationMixer(root), clips, clip: '', t: 0, mats, plain, face, main }
      this.fighters.push(f); this.play(this.fighters.length - 1, 'Idle')
    }
    this.setStyle(this.style)
  }

  clipNames() { return [...this.fighters[0].clips.keys()] }
  play(i: number, name: string) {
    const f = this.fighters[i], clip = f.clips.get(name); if (!clip) return
    f.action?.stop(); f.action = f.mixer.clipAction(clip); f.clip = name; f.t = 0
    f.action.reset(); f.action.setLoop(ONESHOT.has(name) ? THREE.LoopOnce : THREE.LoopRepeat, Infinity); f.action.clampWhenFinished = true; f.action.play()
  }
  duration(i: number) { return this.fighters[i].action?.getClip().duration ?? 1 }

  setStyle(id: StyleId) {
    this.style = id; const s = STYLES[id]
    for (const f of this.fighters) f.root.traverse((o: any) => { if (o.isMesh) o.material = s.toon ? o.userData.toon : o.userData.plain })
    this.target.setSize(Math.round(W * s.scale), Math.round(H * s.scale))
    const u = this.post.uniforms; u.res.value.set(Math.round(W * s.scale), Math.round(H * s.scale)); u.outline.value = s.outline
    const pal = this.palette(s.tones); u.count.value = pal.length; pal.forEach((c, k) => u.pal.value[k].set(c.r, c.g, c.b))
  }

  /** Each material colour becomes a ramp of tones from shadow (cool, dark) to light (warm) — how sprite artists build a palette. */
  palette(tones: number): THREE.Color[] {
    if (!tones) return []
    const out: THREE.Color[] = [], seen = new Set<string>()
    for (const f of this.fighters) for (const m of f.mats) {
      const base = m.color.clone().convertLinearToSRGB(), key = base.getHexString(); if (seen.has(key)) continue; seen.add(key)
      const shadow = base.clone().multiplyScalar(0.28).add(new THREE.Color(0.05, 0.03, 0.12)), light = new THREE.Color(1, 0.97, 0.88)
      for (let k = 0; k < tones; k++) {
        const t = tones === 1 ? 0.5 : k / (tones - 1)
        out.push(t < 0.55 ? shadow.clone().lerp(base, t / 0.55) : base.clone().lerp(light, (t - 0.55) / 0.45 * 0.32))
      }
    }
    return out.slice(0, 48)
  }

  recolor(i: number, hue: number) { const f = this.fighters[i]; f.main.setHSL(hue, 0.75, 0.33); for (const m of f.plain as any[]) if (m.name === 'Main') m.color.copy(f.main); this.setStyle(this.style) }

  /** Advance real time; the pose only changes on the style's frame grid (animating on 2s, 4s, 6s). */
  update(dt: number) {
    this.time += dt
    const fps = STYLES[this.style].fps
    for (const [i, f] of this.fighters.entries()) {
      f.t += dt
      const d = this.duration(i)
      if (ONESHOT.has(f.clip) && f.t > d + 0.25) { this.play(i, 'Idle'); continue }
      const t = Math.floor(f.t * fps) / fps
      f.mixer.setTime(ONESHOT.has(f.clip) ? Math.min(t, d) : t % d)
    }
  }

  render() {
    this.scene.updateMatrixWorld(true)
    this.gl.setRenderTarget(this.target); this.gl.clear(); this.gl.render(this.scene, this.cam)
    this.gl.setRenderTarget(null); this.gl.clear(); this.gl.render(this.postScene, this.postCam)
  }

  /** Capsules in screen pixels, read from the bones every frame. The punching hand turns into a hitbox while it is out front and moving forward. */
  boxes(i: number): Capsule[] {
    const f = this.fighters[i], out: Capsule[] = [], bone = (n: string) => f.root.getObjectByProperty('name', n.replace(/\./g, '')) as THREE.Bone | undefined // the loader strips dots from names
    const scr = (n: string): [number, number] | null => {
      const b = bone(n); if (!b) return null
      const v = b.getWorldPosition(new THREE.Vector3()).project(this.cam)
      return [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H]
    }
    for (const [a, b, r, tag] of HURT) { const p = scr(a), q = scr(b); if (p && q) out.push({ a: p, b: q, r, hit: false, tag }) }
    if (f.clip === 'Punch') {
      const d = this.duration(i), ph = f.t / d, chest = scr('Neck')
      for (const side of ['L', 'R']) {
        const h = scr(`Palm2.${side}`), e = scr(`LowerArm.${side}`)
        if (h && e && chest && (h[0] - chest[0]) * f.face > 55 && ph > 0.25 && ph < 0.6) out.push({ a: e, b: h, r: 16, hit: true, tag: 'fist' })
      }
    }
    return out
  }

  /** Bake the current clip into a sprite sheet at this style's frame rate: what a phone would load instead of the 3D model. */
  bakeFrames(i: number, each: (k: number, n: number) => void) {
    const f = this.fighters[i], fps = STYLES[this.style].fps, d = this.duration(i), n = Math.min(48, Math.max(1, Math.round(d * fps)))
    const keep = f.t
    for (let k = 0; k < n; k++) { f.mixer.setTime(k / fps); this.render(); each(k, n) }
    f.t = keep
  }
}
