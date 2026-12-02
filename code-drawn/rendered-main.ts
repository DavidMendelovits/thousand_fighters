// Page for rendered.ts: pick a look, play moves, see bone hitboxes, bake a sprite sheet.
import * as THREE from 'three'
import { Stage3D, STYLES, W, H, type StyleId, type Capsule } from './rendered'
import robotUrl from './robot.glb?url'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const glCanvas = $<HTMLCanvasElement>('gl'), over = $<HTMLCanvasElement>('over'), bg = $<HTMLCanvasElement>('bg')
for (const c of [glCanvas, over, bg]) { c.width = W; c.height = H }
const gl = new THREE.WebGLRenderer({ canvas: glCanvas, alpha: true, antialias: false, preserveDrawingBuffer: true })
gl.setPixelRatio(1); gl.setSize(W, H, false)
const S = new Stage3D(gl)
const opt = { boxes: true, slow: false }
let hitT = 0, hitAt: [number, number] = [0, 0], shake = 0

function stage() {
  const c = bg.getContext('2d')!, g = c.createLinearGradient(0, 0, 0, H)
  g.addColorStop(0, '#221d38'); g.addColorStop(0.55, '#4b3150'); g.addColorStop(0.78, '#7a4a52'); g.addColorStop(0.78, '#2a1d22'); g.addColorStop(1, '#100b0e')
  c.fillStyle = g; c.fillRect(0, 0, W, H)
  c.fillStyle = 'rgba(255,220,180,0.08)'; for (let i = 0; i < 9; i++) c.fillRect(60 + i * 110, H * 0.78, 2, H * 0.22)
}

function segDist(a: [number, number], b: [number, number], c: [number, number], d: [number, number]) {
  const pt = (p: [number, number], s: [number, number], e: [number, number]) => { const vx = e[0] - s[0], vy = e[1] - s[1], L = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, ((p[0] - s[0]) * vx + (p[1] - s[1]) * vy) / L)); return Math.hypot(p[0] - s[0] - vx * t, p[1] - s[1] - vy * t) }
  return Math.min(pt(a, c, d), pt(b, c, d), pt(c, a, b), pt(d, a, b))
}

function drawBoxes(all: Capsule[][]) {
  const c = over.getContext('2d')!; c.clearRect(0, 0, W, H)
  if (opt.boxes) for (const list of all) for (const k of list) {
    c.strokeStyle = k.hit ? 'rgba(255,60,60,0.55)' : 'rgba(80,190,255,0.35)'; c.lineWidth = k.r * 2; c.lineCap = 'round'
    c.beginPath(); c.moveTo(...k.a); c.lineTo(...k.b); c.stroke()
  }
  if (hitT > 0) { c.fillStyle = `rgba(255,230,120,${hitT / 30})`; c.font = 'bold 34px system-ui'; c.fillText('HIT', hitAt[0] - 30, hitAt[1] - 30 - (30 - hitT)); hitT-- }
}

let last = performance.now()
function frame(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000) * (opt.slow ? 0.25 : 1); last = now
  S.update(dt)
  const p2 = S.fighters[1]
  if (shake > 0) { p2.root.position.x = 2.6 + Math.sin(shake * 2.3) * 0.08 * (shake / 10); shake-- } else p2.root.position.x = 2.6
  S.render()
  const a = S.boxes(0), b = S.boxes(1)
  for (const h of a.filter(k => k.hit)) for (const q of b) if (hitT < 20 && segDist(h.a, h.b, q.a, q.b) < h.r + q.r) { hitT = 30; hitAt = h.b; shake = 10 }
  drawBoxes([a, b])
  requestAnimationFrame(frame)
}

function panel() {
  const styles = $('styles'); styles.innerHTML = ''
  for (const [id, s] of Object.entries(STYLES)) {
    const btn = document.createElement('button'); btn.textContent = s.name; btn.className = id === S.style ? 'on' : ''
    btn.onclick = () => { S.setStyle(id as StyleId); $('blurb').textContent = s.blurb; panel() }; styles.append(btn)
  }
  $('blurb').textContent = STYLES[S.style].blurb
  const moves = $('moves'); moves.innerHTML = ''
  for (const n of ['Idle', 'Walking', 'Running', 'Punch', 'Jump', 'WalkJump', 'Death', 'Dance', 'Wave']) {
    const btn = document.createElement('button'); btn.textContent = n === 'Punch' ? 'Punch (hits)' : n; btn.onclick = () => S.play(0, n); moves.append(btn)
  }
}

function bake() {
  const fps = STYLES[S.style].fps, cell = [340, 340], out = $<HTMLCanvasElement>('sheet'), cols = 8
  let n = 0
  S.bakeFrames(0, (k, total) => {
    n = total; out.width = cell[0] * Math.min(cols, total); out.height = cell[1] * Math.ceil(total / cols)
    if (k === 0) { const c = out.getContext('2d')!; c.clearRect(0, 0, out.width, out.height) }
    out.getContext('2d')!.drawImage(glCanvas, 160, 60, cell[0], cell[1], (k % cols) * cell[0], Math.floor(k / cols) * cell[1], cell[0], cell[1])
  })
  $('sheetNote').textContent = `${S.fighters[0].clip}: ${n} frames at ${fps} fps in the ${STYLES[S.style].name} look. A phone can load this PNG instead of running 3D.`
  const a = $<HTMLAnchorElement>('dl'); a.href = out.toDataURL('image/png'); a.download = `robot-${S.fighters[0].clip}-${S.style}.png`; a.style.display = 'inline'
}

$<HTMLInputElement>('boxes').onchange = e => { opt.boxes = (e.target as HTMLInputElement).checked }
$<HTMLInputElement>('slow').onchange = e => { opt.slow = (e.target as HTMLInputElement).checked }
$<HTMLInputElement>('hue').oninput = e => S.recolor(1, +(e.target as HTMLInputElement).value / 360)
$('bake').onclick = bake

// A page hosted in a locked-down frame may refuse fetch() on a data: URL, so an inlined model is decoded directly.
async function modelBytes(url: string): Promise<ArrayBuffer> {
  if (!url.startsWith('data:')) return (await fetch(url)).arrayBuffer()
  const bin = atob(url.slice(url.indexOf(',') + 1)), out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out.buffer
}

function fail(e: unknown) {
  ;(window as any).showFail?.(String((e as Error)?.message ?? e))
  console.error(e)
  const c = over.getContext('2d')!; c.fillStyle = '#fff'; c.font = '20px system-ui'
  c.fillText('The 3D model did not load: ' + String((e as Error)?.message ?? e).slice(0, 70), 24, 40)
}

stage()
modelBytes(robotUrl).then(async buf => {
  await S.load(buf); panel(); requestAnimationFrame(frame)
  ;(window as any).demo = { S }
}).catch(fail)
