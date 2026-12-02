// Code-drawn fighters demo. Standalone: not wired into the game, the studio or the CMS.
// Two slots, any fighter in either. Each fighter gets its own 2D canvas (so paint stains land only on that body),
// shader fighters share one WebGL canvas, and light (lasers, glow) is a screen-blended layer on top.
import { Base } from './base'
import { Match } from './match'
import { RigFighter } from './rig'
import { DUPLEX, DESCRIPTION } from './duplex'
import { Faro } from './faro'
import { Palimpsest } from './palimpsest'
import { FLUIDS } from './fluid'
import { allChecks, type Check } from './check'
import { FLOOR, H, W, type Capsule, type V } from './geom'
import { phase, type Group, type MoveInfo } from './types'

const ROSTER: Record<string, () => Base> = { Duplex: () => new RigFighter(DUPLEX), Faro: () => new Faro(), Palimpsest: () => new Palimpsest() }
const DUMMY: Record<string, string> = { Duplex: 'Faro', Faro: 'Duplex', Palimpsest: 'Duplex' }
const REEL: Record<string, string[]> = {
  Duplex: ['standby', 'jab', 'eye', 'sweep1', 'shot', 'plane', 'grab', 'launch', 'toner', 'duplex'],
  Faro: ['jab', 'fist', 'anchor', 'beam', 'backdash'],
}
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const cv = (id: string) => $<HTMLCanvasElement>(id)
const ctx = (id: string) => cv(id).getContext('2d')!
const bg = ctx('bg'), bodyA = ctx('bodyA'), bodyB = ctx('bodyB'), over = ctx('over'), fx = ctx('fx'), dbg = ctx('dbg')
const gl = cv('gl').getContext('webgl', { premultipliedAlpha: true, antialias: false })

const opt = { auto: true, boxes: false, block: false, pixel: false, slow: false, paused: false }
let pick: [string, string] = ['Duplex', 'Palimpsest']
let M: Match
const strings = (f: Base) => ((f.spec() as { strings?: { name: string; input: string; route: string[] }[] }).strings ?? [])
function newMatch() {
  M = new Match(ROSTER[pick[0]](), ROSTER[pick[1]]())
  M.b.autoBlock = opt.block
  reelI = 0; reelWait = 40
  panels()
}

// ---- demo reel: alternates sides, a move or a combo at a time ---------------------------------------------------
let reelI = 0, reelWait = 40
function reel() {
  if (!opt.auto || M.run && !M.run.done) return
  const { a, b } = M
  if (a.busy() || b.busy() || !a.canAct() || !b.canAct() || a.inAir() || b.inAir()) { reelWait = Math.max(reelWait, 12); return }
  // drift back to the starting spots between turns, so neither ends up pinned in a corner
  for (const [f, x] of [[a, 330], [b, 630]] as const) f.x += (x - f.x) * 0.08
  if (--reelWait > 0) return
  const f = reelI % 2 ? b : a, list = REEL[f.name] ?? (f.spec() as { reel?: string[] }).reel ?? []
  const k = Math.floor(reelI / 2), combos = strings(f)
  // every third turn is one of the fighter's named combos
  if (k % 3 === 2 && combos.length) {
    const s = combos[Math.floor(k / 3) % combos.length], d = f === a ? b : a
    f.x = d.x - f.face * 90
    M.play(f, s.route); flash(`${f.name}: ${s.name}`)
  } else if (list.length) f.play(list[k % list.length])
  reelI++; reelWait = 50
}
let banner = { text: '', life: 0 }
const flash = (text: string) => { banner = { text, life: 120 } }

// ---- render ------------------------------------------------------------------------------------------------------
let scale = 1
const ALL = ['bg', 'bodyA', 'bodyB', 'gl', 'over', 'fx', 'dbg']
function fit() {
  const w = $('stage').clientWidth, dpr = Math.min(window.devicePixelRatio || 1, 2)
  scale = (w / W) * (opt.pixel ? 0.28 : dpr)
  for (const id of ALL) { const c = cv(id), bw = Math.round(W * scale), bh = Math.round(H * scale); if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh } }
  $('stage').classList.toggle('pixel', opt.pixel)
}
const clear = (c: CanvasRenderingContext2D) => { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, c.canvas.width, c.canvas.height); c.setTransform(scale, 0, 0, scale, 0, 0) }

function drawStage() {
  const g = bg.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#0d1222'); g.addColorStop(0.7, '#1d2236'); g.addColorStop(1, '#2a2235')
  bg.fillStyle = g; bg.fillRect(0, 0, W, H)
  bg.fillStyle = '#231d2d'; bg.fillRect(0, FLOOR, W, H - FLOOR)
  bg.strokeStyle = '#3d3450'; bg.lineWidth = 2; bg.beginPath(); bg.moveTo(0, FLOOR); bg.lineTo(W, FLOOR); bg.stroke()
  // paint on the floor: flattened blobs that stay for the round
  for (const s of M.splats) {
    bg.save(); bg.translate(s.x, FLOOR + 6); bg.scale(1, 0.22); bg.fillStyle = s.col; bg.globalAlpha = 0.8
    bg.beginPath()
    for (let i = 0; i <= 14; i++) { const a = (i / 14) * Math.PI * 2, r = s.r * (0.75 + 0.35 * Math.sin(a * 3 + s.seed)); if (i) bg.lineTo(Math.cos(a) * r * 1.6, Math.sin(a) * r); else bg.moveTo(Math.cos(a) * r * 1.6, Math.sin(a) * r) }
    bg.fill(); bg.restore()
  }
  bg.globalAlpha = 1
  for (const f of [M.a, M.b]) { bg.save(); bg.translate(f.x, FLOOR + 4); bg.scale(1, 0.16); bg.beginPath(); bg.arc(0, 0, 70 * Math.max(0.4, 1 - f.lift / 300), 0, 7); bg.fillStyle = 'rgba(0,0,0,0.35)'; bg.fill(); bg.restore() }
  bg.fillStyle = 'rgba(255,255,255,0.22)'; bg.font = '13px system-ui, sans-serif'; bg.textAlign = 'center'
  bg.fillText('Every pixel on this stage is drawn by code. No image files.', W / 2, H - 22)
}
function capPath(c: CanvasRenderingContext2D, k: Capsule) {
  const d: V = [k.b[0] - k.a[0], k.b[1] - k.a[1]], ang = Math.atan2(d[1], d[0])
  c.beginPath(); c.arc(k.b[0], k.b[1], k.r, ang - Math.PI / 2, ang + Math.PI / 2); c.arc(k.a[0], k.a[1], k.r, ang + Math.PI / 2, ang + Math.PI * 1.5); c.closePath()
}
function drawBoxes() {
  if (!opt.boxes) return
  for (const f of [M.a, M.b]) {
    for (const k of f.hurt()) { capPath(dbg, k); dbg.fillStyle = 'rgba(70,220,120,0.13)'; dbg.fill(); dbg.strokeStyle = 'rgba(70,220,120,0.85)'; dbg.lineWidth = 1.2; dbg.stroke() }
    for (const k of f.hit()) { capPath(dbg, k); dbg.fillStyle = 'rgba(255,60,60,0.3)'; dbg.fill(); dbg.strokeStyle = '#ff4a4a'; dbg.lineWidth = 2; dbg.stroke() }
  }
}
function hud(f: Base, x: number, align: 'left' | 'right') {
  const m = f.m as MoveInfo, t = f.t, c = dbg, w = 330, x0 = align === 'left' ? x : x - w
  // health and soak
  c.fillStyle = 'rgba(0,0,0,0.5)'; c.fillRect(x0, 12, w, 12)
  c.fillStyle = f.hp > 300 ? '#ffcf5a' : '#ff5a4a'; const hw = (w * f.hp) / 1000; c.fillRect(align === 'left' ? x0 : x0 + w - hw, 12, hw, 12)
  if (f.soak > 0.01) { c.fillStyle = 'rgba(120,170,255,0.9)'; const sw = w * f.soak; c.fillRect(align === 'left' ? x0 : x0 + w - sw, 26, sw, 3) }
  c.textAlign = align; c.fillStyle = '#fff'; c.font = '600 15px system-ui, sans-serif'
  c.fillText(`${f.name}: ${m.name}${m.input ? '  ' + m.input : ''}`, x, 46)
  c.font = '12px system-ui, sans-serif'; c.fillStyle = 'rgba(255,255,255,0.75)'
  const status = f.held ? 'held' : f.down > 0 ? 'knocked down' : f.stun > 0 ? `hitstun ${f.stun}` : f.bstun > 0 ? `blockstun ${f.bstun}` : f.soak > 0.5 ? 'soaked: slower' : ''
  if (m.loop) { c.fillText(status || 'neutral', x, 62); return }
  const total = m.su + m.ac + m.rc, cw = Math.min(6, w / total), b0 = align === 'left' ? x : x - total * cw
  c.fillText(`startup ${m.su} · active ${m.ac} · recovery ${m.rc} · frame ${Math.min(t, total)} (${phase(m, t)})${status ? ' · ' + status : ''}`, x, 62)
  for (let i = 0; i < total; i++) { c.globalAlpha = i < t ? 1 : 0.3; c.fillStyle = i < m.su ? '#43a047' : i < m.su + m.ac ? '#e53935' : '#1e88e5'; c.fillRect(b0 + i * cw, 70, cw - 1, 8) }
  c.globalAlpha = 1
}
function drawPops() {
  for (const s of M.sparks) { fx.fillStyle = s.col; fx.globalAlpha = Math.min(1, s.life / 10); fx.fillRect(s.p[0] - 2, s.p[1] - 2, 4, 4) }
  fx.globalAlpha = 1
  dbg.textAlign = 'center'
  for (const p of M.pops) { dbg.globalAlpha = Math.min(1, p.life / 20); dbg.fillStyle = p.col; dbg.font = p.text === 'COUNTER' ? '800 26px system-ui' : '600 13px system-ui, sans-serif'; dbg.fillText(p.text, p.p[0], p.p[1]) }
  dbg.globalAlpha = 1
  for (const [d, n] of M.combo) if (n >= 2) {
    const left = d === M.b, x = left ? 40 : W - 40
    dbg.textAlign = left ? 'left' : 'right'; dbg.fillStyle = '#ffcf5a'; dbg.font = '800 30px system-ui'; dbg.fillText(`${n} HITS`, x, 130)
  }
  if (banner.life > 0) { banner.life--; dbg.globalAlpha = Math.min(1, banner.life / 20); dbg.textAlign = 'center'; dbg.font = '700 18px system-ui'; dbg.fillStyle = '#fff'; dbg.fillText(banner.text, W / 2, 112); dbg.globalAlpha = 1 }
}

let glError = ''
function render(time: number) {
  fit()
  for (const c of [bg, bodyA, bodyB, over, fx, dbg]) clear(c)
  if (gl) { gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT) }
  drawStage()
  const sk = M.shakeT > 0 ? (Math.random() - 0.5) * M.shakeT * 0.9 : 0
  $('shake').style.transform = sk ? `translate(${sk}px, ${-Math.abs(sk) * 0.5}px)` : ''
  for (const [f, body] of [[M.a, bodyA], [M.b, bodyB]] as const) {
    if (f.usesGL && (!gl || glError)) continue
    try { f.draw({ body, over, fx, gl, scale, time: time / 1000 }) } catch (e) { glError = String(e); console.error(e) }
  }
  M.drawFx({ bg, over, fx, gl, scale, time: time / 1000 })
  if (glError || (!gl && (M.a.usesGL || M.b.usesGL))) { dbg.fillStyle = '#f88'; dbg.font = '13px system-ui'; dbg.textAlign = 'left'; dbg.fillText('WebGL unavailable: ' + (glError || 'no context').slice(0, 80), 20, 100) }
  drawPops(); drawBoxes()
  hud(M.a, 18, 'left'); hud(M.b, W - 18, 'right')
}

// ---- loop --------------------------------------------------------------------------------------------------------
let last = performance.now(), acc = 0, fps = 60, cost = 0
function step() { reel(); M.step() }
function loop(now: number) {
  const dt = Math.min(100, now - last); last = now
  if (!opt.paused) { acc += dt * (opt.slow ? 0.25 : 1); while (acc >= 1000 / 60) { step(); acc -= 1000 / 60 } }
  const t0 = performance.now(); render(now); cost = cost * 0.9 + (performance.now() - t0) * 0.1
  fps = fps * 0.95 + (1000 / Math.max(1, dt)) * 0.05
  const area = [M.a, M.b].reduce((n, f) => n + ((f as unknown as { shadedArea?: number }).shadedArea ?? 0), 0)
  $('perf').textContent = `${fps.toFixed(0)} fps · draw ${cost.toFixed(1)} ms/frame · shader area ${(area / 1000).toFixed(0)}k stage px`
  requestAnimationFrame(loop)
}

// ---- panels ------------------------------------------------------------------------------------------------------
const ORDER: Group[] = ['Movement', 'Normals', 'Aerials', 'Grabs', 'Special 1', 'Special 2', 'Art forms', 'Super', 'Signature']
const esc = (s: string) => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
function panels() {
  for (const [i, f] of [M.a, M.b].entries()) {
    const box = $(`slot${i}`), name = pick[i]
    const groups = new Map<string, MoveInfo[]>()
    for (const m of f.moves as MoveInfo[]) { if (m.id === 'idle') continue; const g = m.group ?? 'Signature'; groups.set(g, [...(groups.get(g) ?? []), m]) }
    const specJson = JSON.stringify(f.spec()), kb = (new Blob([specJson]).size / 1024).toFixed(1)
    box.innerHTML = `
      <div class="head"><select data-slot="${i}">${Object.keys(ROSTER).map(n => `<option${n === name ? ' selected' : ''}>${n}</option>`).join('')}</select>
      <span class="size">${f.moves.length - 1} moves · ${kb} KB of data</span></div>
      <p>${esc(f.blurb)}</p>
      ${name === 'Palimpsest' ? `<label class="fluid">Paint physics <select data-fluid="${i}">${Object.entries(FLUIDS).map(([k, v]) => `<option value="${k}"${(f.spec() as { fluid: string }).fluid === k ? ' selected' : ''}>${v.label}</option>`).join('')}</select></label>` : ''}
      <div class="groups">${ORDER.filter(g => groups.has(g)).map(g => `<div class="group"><h3>${g}</h3><div class="moves">${groups.get(g)!.map(m => `<button data-move="${m.id}" title="${esc(m.note ?? '')}">${esc(m.name)}${m.input ? `<small>${esc(m.input)}</small>` : ''}</button>`).join('')}</div></div>`).join('')}
      ${strings(f).length ? `<div class="group"><h3>Combos</h3><div class="moves">${strings(f).map((s, k) => `<button class="combo" data-combo="${k}">${esc(s.name)}<small>${esc(s.input)}</small></button>`).join('')}</div></div>` : ''}</div>
      <div class="checks" id="checks${i}"><h3>Checks</h3><p class="mute">running…</p></div>
      ${name === 'Duplex' ? `<details open><summary>Description in, fighter out</summary>
        <p class="label">Description</p><blockquote>${esc(DESCRIPTION)}</blockquote>
        <p class="note">In the real pipeline a language model writes the spec below from that paragraph, against a fixed schema (body plan, parts, poses, moves, combos), and the checks under it accept or reject the result. For this demo I wrote the spec by hand against the same schema, so no model was called. The renderer, physics and checks are the real code.</p>
        <p class="label">Spec (${kb} KB)</p><pre>${esc(JSON.stringify(f.spec(), null, 1))}</pre></details>`
        : `<details><summary>The whole character as data</summary><pre>${esc(JSON.stringify(f.spec(), null, 1))}</pre></details>`}`
    box.querySelector<HTMLSelectElement>('select[data-slot]')!.onchange = e => { pick[i] = (e.target as HTMLSelectElement).value; newMatch() }
    box.querySelector<HTMLSelectElement>('select[data-fluid]')?.addEventListener('change', e => { (f.spec() as { fluid: string }).fluid = (e.target as HTMLSelectElement).value })
    box.querySelectorAll<HTMLButtonElement>('[data-move]').forEach(b => { b.onclick = () => { manual(); f.play(b.dataset.move!) } })
    box.querySelectorAll<HTMLButtonElement>('[data-combo]').forEach(b => { b.onclick = () => {
      manual(); const s = strings(f)[+b.dataset.combo!], d = f === M.a ? M.b : M.a
      if (!f.inAir() && !d.inAir()) f.x = d.x - f.face * 90
      M.play(f, s.route); flash(`${f.name}: ${s.name}`)
    } })
    setTimeout(() => showChecks(i, name), 30)
  }
}
const checkCache = new Map<string, Check[]>()
function showChecks(i: number, name: string) {
  const f = ROSTER[name](), dummyName = DUMMY[name]
  const list = checkCache.get(name) ?? allChecks(ROSTER[name], ROSTER[dummyName], strings(f), name === 'Duplex')
  checkCache.set(name, list)
  const pass = list.filter(c => c.ok).length
  $(`checks${i}`).innerHTML = `<h3>Checks: ${pass} / ${list.length} pass <span class="mute">(combos played against ${dummyName}, no browser needed)</span></h3>
    <ul>${list.map(c => `<li class="${c.ok ? 'ok' : 'bad'}"><b>${c.ok ? '✓' : '✗'} ${esc(c.name)}</b> ${esc(c.detail)}</li>`).join('')}</ul>`
}
function manual() { opt.auto = false; syncToggles() }

function syncToggles() { for (const k of Object.keys(opt) as (keyof typeof opt)[]) { const el = document.querySelector<HTMLInputElement>(`[data-opt="${k}"]`); if (el) el.checked = opt[k] } }
document.querySelectorAll<HTMLInputElement>('[data-opt]').forEach(el => { el.onchange = () => { (opt as Record<string, boolean>)[el.dataset.opt!] = el.checked; M.b.autoBlock = opt.block } })
$('step').onclick = () => { opt.paused = true; syncToggles(); step() }
$('reset').onclick = () => newMatch()
$('swap').onclick = () => { pick = [pick[1], pick[0]]; newMatch() }
let seed = 7
const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
$('remix').onclick = () => { M.a.remix(rng); M.b.remix(rng); panels() }
window.addEventListener('keydown', e => { if (e.key === ' ') { opt.paused = !opt.paused; syncToggles(); e.preventDefault() } if (e.key === '.') { opt.paused = true; syncToggles(); step() } })
newMatch(); syncToggles(); requestAnimationFrame(loop)
// exposed for automated checks
Object.assign(window, { demo: { get M() { return M }, opt, step, pick: (a: string, b: string) => { pick = [a, b]; newMatch() } } })
