// Code-drawn fighters demo. Standalone: not wired into the game, the studio or the CMS.
// Stage, Faro (Canvas 2D), Palimpsest (WebGL), light (screen blend) and hitboxes are separate stacked canvases.
import { Faro, FLOOR } from './faro'
import { Palimpsest } from './palimpsest'
import { aabb, overlaps, type Capsule, type V } from './geom'
import { phase, type CodeFighter } from './types'

const W = 960, H = 540
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const cv = (id: string) => $<HTMLCanvasElement>(id)
const bg = cv('bg').getContext('2d')!, body = cv('body').getContext('2d')!, fx = cv('fx').getContext('2d')!, dbg = cv('dbg').getContext('2d')!
const gl = cv('gl').getContext('webgl', { premultipliedAlpha: true, antialias: false })

let faro = new Faro(), pal = new Palimpsest()
const opt = { boxes: true, aabb: false, pixel: false, slow: false, paused: false, auto: true }
let sparks: { p: V; v: V; life: number; col: string }[] = []
let pops: { p: V; text: string; life: number }[] = []
let tickN = 0

// ---- auto demo reel ----------------------------------------------------------------------------------------------
const REEL: ['f' | 'p', string, number][] = [
  ['f', 'walk', 110], ['p', 'walk', 110], ['f', 'idle', 0], ['p', 'idle', 40],
  ['f', 'jab', 34], ['p', 'flick', 50], ['f', 'anchor', 75], ['p', 'hand', 90], ['f', 'beam', 70], ['p', 'seep', 55], ['p', 'seep', 70],
]
let reelI = 0, reelWait = 60
function reel() {
  if (!opt.auto) return
  if (--reelWait > 0) return
  const [who, id, wait] = REEL[reelI % REEL.length], f = who === 'f' ? faro : pal
  if (f.busy()) { reelWait = 1; return }
  f.play(id); reelI++; reelWait = wait
}

// ---- sim ---------------------------------------------------------------------------------------------------------
function exchange(a: CodeFighter, d: CodeFighter) {
  const hurt = d.hurt()
  for (const h of a.hit()) {
    const box = hurt.find(q => overlaps(h, q)); if (!box) continue
    const at: V = [(h.b[0] + box.a[0] + box.b[0]) / 3, (h.b[1] + box.a[1] + box.b[1]) / 3]
    a.landed(h.tag); d.struck(at)
    for (let i = 0; i < 14; i++) { const ang = Math.random() * 7, v = 2 + Math.random() * 6; sparks.push({ p: [...at], v: [Math.cos(ang) * v, Math.sin(ang) * v - 1], life: 16 + Math.random() * 10, col: i % 2 ? '#ffffff' : '#ffd23f' }) }
    pops.push({ p: [at[0], at[1] - 30], text: `${h.tag} → ${box.tag}`, life: 50 })
  }
}
function step() {
  tickN++; reel()
  faro.tick(); pal.tick()
  exchange(faro, pal); exchange(pal, faro)
  for (const s of sparks) { s.p = [s.p[0] + s.v[0], s.p[1] + s.v[1]]; s.v[1] += 0.25; s.life-- }
  sparks = sparks.filter(s => s.life > 0); for (const p of pops) { p.life--; p.p[1] -= 0.5 } pops = pops.filter(p => p.life > 0)
}

// ---- render ------------------------------------------------------------------------------------------------------
let scale = 1
function fit() {
  const w = $('stage').clientWidth, dpr = Math.min(window.devicePixelRatio || 1, 2)
  scale = (w / W) * (opt.pixel ? 0.28 : dpr)
  for (const id of ['bg', 'body', 'gl', 'fx', 'dbg']) { const c = cv(id); const bw = Math.round(W * scale), bh = Math.round(H * scale); if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh } }
  $('stage').classList.toggle('pixel', opt.pixel)
}
const clear = (c: CanvasRenderingContext2D) => { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, c.canvas.width, c.canvas.height); c.setTransform(scale, 0, 0, scale, 0, 0) }

function drawStage() {
  clear(bg)
  const g = bg.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#0d1222'); g.addColorStop(0.7, '#1d2236'); g.addColorStop(1, '#2a2235')
  bg.fillStyle = g; bg.fillRect(0, 0, W, H)
  bg.fillStyle = '#231d2d'; bg.fillRect(0, FLOOR, W, H - FLOOR)
  bg.strokeStyle = '#3d3450'; bg.lineWidth = 2; bg.beginPath(); bg.moveTo(0, FLOOR); bg.lineTo(W, FLOOR); bg.stroke()
  for (const f of [faro, pal]) { bg.save(); bg.translate(f.x, FLOOR + 4); bg.scale(1, 0.16); bg.beginPath(); bg.arc(0, 0, 70, 0, 7); bg.fillStyle = 'rgba(0,0,0,0.35)'; bg.fill(); bg.restore() }
  bg.fillStyle = 'rgba(255,255,255,0.22)'; bg.font = '13px system-ui, sans-serif'; bg.textAlign = 'center'
  bg.fillText('Every pixel on this stage is drawn by code. No image files.', W / 2, H - 22)
}

function capPath(c: CanvasRenderingContext2D, k: Capsule) {
  const d: V = [k.b[0] - k.a[0], k.b[1] - k.a[1]], ang = Math.atan2(d[1], d[0])
  c.beginPath(); c.arc(k.b[0], k.b[1], k.r, ang - Math.PI / 2, ang + Math.PI / 2); c.arc(k.a[0], k.a[1], k.r, ang + Math.PI / 2, ang + Math.PI * 1.5); c.closePath()
}
function drawBoxes() {
  if (!opt.boxes) return
  for (const f of [faro, pal]) {
    for (const k of f.hurt()) { capPath(dbg, k); dbg.fillStyle = 'rgba(70,220,120,0.13)'; dbg.fill(); dbg.strokeStyle = 'rgba(70,220,120,0.85)'; dbg.lineWidth = 1.2; dbg.stroke() }
    for (const k of f.hit()) { capPath(dbg, k); dbg.fillStyle = 'rgba(255,60,60,0.3)'; dbg.fill(); dbg.strokeStyle = '#ff4a4a'; dbg.lineWidth = 2; dbg.stroke() }
    if (opt.aabb) for (const k of [...f.hurt(), ...f.hit()]) { const b = aabb(k); dbg.strokeStyle = 'rgba(255,255,255,0.35)'; dbg.lineWidth = 1; dbg.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0) }
  }
}
function frameBar(f: CodeFighter, x: number, align: 'left' | 'right') {
  const { move: m, t } = f.state(), c = dbg
  c.textAlign = align; c.fillStyle = '#fff'; c.font = '600 15px system-ui, sans-serif'
  c.fillText(`${f.name}: ${m.name}${m.input ? '  ' + m.input : ''}`, x, 26)
  c.font = '12px system-ui, sans-serif'; c.fillStyle = 'rgba(255,255,255,0.75)'
  if (m.loop) { c.fillText('looping', x, 44); return }
  const total = m.su + m.ac + m.rc, cw = Math.min(7, 330 / total), x0 = align === 'left' ? x : x - total * cw
  c.fillText(`startup ${m.su} · active ${m.ac} · recovery ${m.rc} · frame ${Math.min(t, total)} (${phase(m, t)})`, x, 44)
  for (let i = 0; i < total; i++) {
    const col = i < m.su ? '#43a047' : i < m.su + m.ac ? '#e53935' : '#1e88e5'
    c.globalAlpha = i < t ? 1 : 0.3; c.fillStyle = col; c.fillRect(x0 + i * cw, 52, cw - 1, 10)
  }
  c.globalAlpha = 1
}
function drawFx() {
  for (const s of sparks) { fx.fillStyle = s.col; fx.globalAlpha = Math.min(1, s.life / 10); fx.fillRect(s.p[0] - 2, s.p[1] - 2, 4, 4) }
  fx.globalAlpha = 1
  dbg.textAlign = 'center'; dbg.font = '600 13px system-ui, sans-serif'
  for (const p of pops) { dbg.globalAlpha = Math.min(1, p.life / 20); dbg.fillStyle = '#ffe27a'; dbg.fillText(p.text, p.p[0], p.p[1]) }
  dbg.globalAlpha = 1
}

let glError = ''
function render(time: number) {
  fit(); drawStage(); clear(body); clear(fx); clear(dbg)
  faro.draw({ body, fx })
  if (gl && !glError) { try { pal.draw(gl, scale, [W, H], time / 1000) } catch (e) { glError = String(e); console.error(e) } }
  if (glError) { dbg.fillStyle = '#f88'; dbg.font = '13px system-ui'; dbg.textAlign = 'left'; dbg.fillText('WebGL unavailable: ' + glError.slice(0, 80), 20, 90) }
  drawFx(); drawBoxes()
  frameBar(pal, 18, 'left'); frameBar(faro, W - 18, 'right')
}

// ---- loop --------------------------------------------------------------------------------------------------------
let last = performance.now(), acc = 0, fps = 60, cost = 0
function loop(now: number) {
  const dt = Math.min(100, now - last); last = now
  if (!opt.paused) { acc += dt * (opt.slow ? 0.25 : 1); while (acc >= 1000 / 60) { step(); acc -= 1000 / 60 } }
  const t0 = performance.now(); render(now); cost = cost * 0.9 + (performance.now() - t0) * 0.1
  fps = fps * 0.95 + (1000 / Math.max(1, dt)) * 0.05
  $('perf').textContent = `${fps.toFixed(0)} fps · draw ${cost.toFixed(1)} ms/frame · shader area ${(pal.shadedArea / 1000).toFixed(0)}k stage px · ${cv('gl').width}×${cv('gl').height} backing`
  requestAnimationFrame(loop)
}

// ---- UI ----------------------------------------------------------------------------------------------------------
function buttons() {
  for (const [f, id] of [[pal, 'pal-moves'], [faro, 'faro-moves']] as const) {
    const box = $(id); box.innerHTML = ''
    for (const m of f.moves) {
      const b = document.createElement('button'); b.innerHTML = `${m.name}${m.input ? `<small>${m.input}</small>` : ''}`
      b.onclick = () => { opt.auto = false; syncToggles(); f.play(m.id) }
      box.append(b)
    }
  }
}
function syncToggles() { for (const k of Object.keys(opt) as (keyof typeof opt)[]) { const el = document.querySelector<HTMLInputElement>(`[data-opt="${k}"]`); if (el) el.checked = opt[k] } }
document.querySelectorAll<HTMLInputElement>('[data-opt]').forEach(el => { el.onchange = () => { (opt as Record<string, boolean>)[el.dataset.opt!] = el.checked } })
$('step').onclick = () => { opt.paused = true; syncToggles(); step() }
$('reset').onclick = () => { faro = new Faro(); pal = new Palimpsest(); sparks = []; pops = []; reelI = 0; reelWait = 30; showSpec() }
let seed = 7
const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
$('remix').onclick = () => { faro.remix(rng); pal.remix(rng); showSpec() }
function showSpec() {
  const fs = JSON.stringify(faro.spec(), null, 1), ps = JSON.stringify(pal.spec(), null, 1)
  $('faro-spec').textContent = fs; $('pal-spec').textContent = ps
  const kb = (s: string) => (new Blob([s]).size / 1024).toFixed(1)
  $('faro-size').textContent = `${kb(JSON.stringify(faro.spec()))} KB of data`; $('pal-size').textContent = `${kb(JSON.stringify(pal.spec()))} KB of data`
}
window.addEventListener('keydown', e => { if (e.key === ' ') { opt.paused = !opt.paused; syncToggles(); e.preventDefault() } if (e.key === '.') { opt.paused = true; syncToggles(); step() } })
buttons(); syncToggles(); showSpec(); requestAnimationFrame(loop)
// exposed for automated checks
Object.assign(window, { demo: { get faro() { return faro }, get pal() { return pal }, opt, step } })
