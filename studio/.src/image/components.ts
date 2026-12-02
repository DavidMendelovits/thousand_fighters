// Connected components, contours and distance transforms on masks.
import type { Mask, PxBox } from './raster'

export type Component = { label: number; area: number; box: PxBox; cx: number; cy: number }

/** 8-connected labelling. labels[i] is 0 for background, else the component's label (1-based, by discovery). */
export function label(m: Mask): { labels: Int32Array; comps: Component[] } {
  const { width: w, height: h, data } = m
  const labels = new Int32Array(w * h)
  const comps: Component[] = []
  const stack = new Int32Array(w * h)
  for (let start = 0; start < data.length; start++) {
    if (!data[start] || labels[start]) continue
    const id = comps.length + 1
    let sp = 0,
      area = 0,
      sx = 0,
      sy = 0,
      x0 = w,
      y0 = h,
      x1 = -1,
      y1 = -1
    stack[sp++] = start
    labels[start] = id
    while (sp) {
      const i = stack[--sp],
        x = i % w,
        y = (i - x) / w
      area++
      sx += x
      sy += y
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= w) continue
          const j = ny * w + nx
          if (data[j] && !labels[j]) {
            labels[j] = id
            stack[sp++] = j
          }
        }
      }
    }
    comps.push({ label: id, area, box: { x0, y0, x1, y1 }, cx: sx / area, cy: sy / area })
  }
  return { labels, comps }
}

export const maskOf = (labels: Int32Array, w: number, h: number, pick: (l: number) => boolean): Mask => {
  const data = new Uint8Array(w * h)
  for (let i = 0; i < data.length; i++) data[i] = labels[i] && pick(labels[i]) ? 1 : 0
  return { width: w, height: h, data }
}

/** Two-pass 3-4 chamfer distance to the nearest unset pixel, in pixels (approximately Euclidean). */
export function distanceToBackground(m: Mask): Float32Array {
  return chamfer(m.width, m.height, (i) => !m.data[i])
}
/** Distance to the nearest set pixel. */
export function distanceToSet(m: Mask): Float32Array {
  return chamfer(m.width, m.height, (i) => !!m.data[i])
}

function chamfer(w: number, h: number, isZero: (i: number) => boolean): Float32Array {
  const INF = 1e9
  const d = new Float32Array(w * h)
  for (let i = 0; i < d.length; i++) d[i] = isZero(i) ? 0 : INF
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? INF : d[y * w + x])
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!d[i]) continue
      d[i] = Math.min(d[i], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4)
    }
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x
      if (!d[i]) continue
      d[i] = Math.min(d[i], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4)
    }
  for (let i = 0; i < d.length; i++) d[i] = d[i] >= INF ? Math.max(w, h) : d[i] / 3
  return d
}

/** Outer boundary of the first component found, Moore-neighbour tracing. Returns pixel coordinates [x0,y0,x1,y1...]. */
export function traceContour(m: Mask): number[] {
  const { width: w, height: h, data } = m
  let start = -1
  for (let i = 0; i < data.length; i++)
    if (data[i]) {
      start = i
      break
    }
  if (start < 0) return []
  const get = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] === 1
  const dirs = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
  ]
  const sx = start % w,
    sy = (start - sx) / w
  const pts: number[] = [sx, sy]
  let x = sx,
    y = sy,
    dir = 6
  for (let guard = 0; guard < w * h * 4; guard++) {
    let found = false
    for (let k = 0; k < 8; k++) {
      const nd = (dir + 6 + k) % 8 // start two steps counter-clockwise from the way we came
      const nx = x + dirs[nd][0],
        ny = y + dirs[nd][1]
      if (get(nx, ny)) {
        x = nx
        y = ny
        dir = nd
        found = true
        break
      }
    }
    if (!found || (x === sx && y === sy)) break
    pts.push(x, y)
  }
  return pts
}

/** Douglas-Peucker on a closed polyline given as [x,y,...]. */
export function simplify(pts: number[], eps: number): number[] {
  const n = pts.length / 2
  if (n <= 4) return pts
  const keep = new Uint8Array(n)
  keep[0] = 1
  keep[n - 1] = 1
  const stack: [number, number][] = [[0, n - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    const ax = pts[a * 2],
      ay = pts[a * 2 + 1],
      bx = pts[b * 2],
      by = pts[b * 2 + 1]
    const dx = bx - ax,
      dy = by - ay,
      len = Math.hypot(dx, dy) || 1
    let far = -1,
      best = eps
    for (let i = a + 1; i < b; i++) {
      const dist = Math.abs((pts[i * 2] - ax) * dy - (pts[i * 2 + 1] - ay) * dx) / len
      if (dist > best) {
        best = dist
        far = i
      }
    }
    if (far >= 0) {
      keep[far] = 1
      stack.push([a, far], [far, b])
    }
  }
  const out: number[] = []
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1])
  return out
}
