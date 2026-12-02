// Export (audit 7.9). Fighter source + traced boxes + overrides -> the build format the game loads: per-tick tables
// of hit and hurt rects in fighter-local integer px facing right, root offset, cancel flags and events.
// Collision rule the tables are built for: integer AABB overlap in fighter-local space, mirrored by the engine for
// the facing-left side. An override always wins over a traced box, and is kept across regeneration.
import { artFrameAt, artPlan, phases, type BodyPlan, type Concept, type Move, type Moveset, type Rect } from './schema'
import type { BoxOverride, CellStatus, NormalizeOut, QaOut, TraceOut } from './types'

export const BUILD_FORMAT_VERSION = 1

export type BoxSource = 'traced' | 'override' | 'intent' | 'none'
export type ExportedMove = {
  id: string
  name: string
  role: string
  tags: string[]
  input: Move['input']
  ticks: number
  startup: number
  active: number
  recovery: number
  hit: Move['hit'] | null
  /** drawn frames: image hash, the tick each starts on, the effects layer when there is one */
  art: { hash: string; effects: string | null; tick: number; accepted: boolean }[]
  /** one entry per tick */
  frame: number[]
  hurt: Rect[][]
  hitboxes: Rect[][]
  root: [number, number][]
  /** index into `cancels` per tick, -1 = none */
  cancel: number[]
  cancels: { on: string; into: string[] }[]
  events: { tick: number; type: string; data?: Record<string, unknown> }[]
  props: Move['props']
  /** where each drawn frame's boxes came from */
  sources: { hit: BoxSource; hurt: BoxSource }[]
}
export type FighterBuild = {
  format: 'thousand-fighters.build'
  version: number
  id: string
  name: string
  bio: string
  canvas: { width: number; height: number; floorY: number; anchorX: number }
  body: { plan: string; referenceHeight: number }
  stats: { hp: number; speed: number; power: number; jump: number }
  referenceSheet: string | null
  moves: ExportedMove[]
  routes: Moveset['routes']
  /** false while any cell is not accepted: it failed QA and no person approved it, or a person rejected it */
  publishable: boolean
  unaccepted: { moveId: string; frame: number; status: CellStatus }[]
}

export type ExportInput = {
  id: string
  concept: Concept
  body: BodyPlan
  moveset: Moveset
  canvas: FighterBuild['canvas']
  referenceSheet: string | null
  perMove: Record<string, { normalize: NormalizeOut; trace: TraceOut; qa: QaOut } | undefined>
  overrides: Record<string, Record<string, BoxOverride>>
  thumbs: Record<string, Record<string, 1 | -1>>
}

const int = (r: Rect): Rect => ({
  x0: Math.round(r.x0),
  y0: Math.round(r.y0),
  x1: Math.round(r.x1),
  y1: Math.round(r.y1),
})

export function exportMove(
  m: Move,
  x: ExportInput['perMove'][string],
  ov: Record<string, BoxOverride> = {},
  thumbs: Record<string, 1 | -1> = {},
): { move: ExportedMove; unaccepted: FighterBuild['unaccepted'] } {
  const plan = artPlan(m),
    p = phases(m)
  const unaccepted: FighterBuild['unaccepted'] = []
  const sources: ExportedMove['sources'] = []
  const boxes = plan.map((f) => {
    const t = x?.trace.frames[f.index],
      o = ov[String(f.index)]
    const hurt = o?.hurt ?? t?.hurt ?? []
    let hit = o?.hit ?? (f.phase === 'active' ? (t?.hit ?? []) : [])
    let hitSource: BoxSource = o?.hit ? 'override' : hit.length ? 'traced' : 'none'
    if (f.phase === 'active' && !hit.length && m.hitboxes[0] && !o?.hit) {
      hit = [m.hitboxes[0].rect]
      hitSource = 'intent'
    }
    sources.push({ hit: hitSource, hurt: o?.hurt ? 'override' : t ? 'traced' : 'none' })
    return { hurt: hurt.map(int), hit: hit.map(int) }
  })
  const art = plan.map((f) => {
    const n = x?.normalize.cells[f.index],
      q = x?.qa.cells[f.index]
    const status: CellStatus = q?.status ?? 'needs_user'
    // a person's word wins both ways: thumbs-up accepts a cell QA failed, thumbs-down rejects one QA passed
    const thumb = thumbs[String(f.index)]
    const accepted = thumb === 1 || (status === 'pass' && thumb !== -1)
    if (!accepted) unaccepted.push({ moveId: m.id, frame: f.index, status })
    return { hash: n?.hash ?? '', effects: n?.effectsHash ?? null, tick: f.tick, accepted }
  })
  const frame: number[] = [],
    hurt: Rect[][] = [],
    hitboxes: Rect[][] = [],
    root: [number, number][] = [],
    cancel: number[] = []
  const cancels = m.cancels.map((c) => ({ on: c.on, into: c.into }))
  let rx = 0,
    ry = 0
  for (let t = 0; t < m.frames; t++) {
    const i = artFrameAt(plan, t)
    for (const mo of m.motion)
      if (t >= mo.from && t <= mo.to) {
        rx += mo.dx
        ry += mo.dy
      }
    const active = m.hitboxes.some((h) => t >= h.from && t <= h.to)
    const mode = m.hurtboxes.find((h) => t >= h.from && t <= h.to)?.mode
    const invul =
      mode === 'invulnerable' ||
      (m.props.invulnerable && t >= m.props.invulnerable.from && t <= m.props.invulnerable.to)
    frame.push(i)
    hurt.push(invul ? [] : boxes[i].hurt)
    // the hit boxes of the nearest drawn active frame apply for the whole active window
    const src = active
      ? boxes[i].hit.length
        ? boxes[i]
        : (boxes.find((_, k) => plan[k].phase === 'active' && boxes[k].hit.length) ?? boxes[i])
      : null
    hitboxes.push(src ? src.hit : [])
    root.push([Math.round(rx), Math.round(ry)])
    cancel.push(m.cancels.findIndex((c) => t >= c.from && t <= c.to))
  }
  return {
    unaccepted,
    move: {
      id: m.id,
      name: m.name,
      role: m.role,
      tags: m.tags,
      input: m.input,
      ticks: m.frames,
      startup: p.startup,
      active: p.active,
      recovery: p.recovery,
      hit: m.hit ?? null,
      art,
      frame,
      hurt,
      hitboxes,
      root,
      cancel,
      cancels,
      events: m.events.map((e) => ({ tick: e.frame, type: e.type, data: e.data })),
      props: m.props,
      sources,
    },
  }
}

export function exportFighter(inp: ExportInput): FighterBuild {
  const moves: ExportedMove[] = [],
    unaccepted: FighterBuild['unaccepted'] = []
  for (const m of inp.moveset.moves) {
    const x = inp.perMove[m.id]
    if (!x) continue // out of scope for this build
    const r = exportMove(m, x, inp.overrides[m.id], inp.thumbs[m.id])
    moves.push(r.move)
    unaccepted.push(...r.unaccepted)
  }
  const bulk = inp.body.proportions.bulk,
    reach = inp.body.proportions.reach
  return {
    format: 'thousand-fighters.build',
    version: BUILD_FORMAT_VERSION,
    id: inp.id,
    name: inp.concept.name,
    bio: inp.concept.bio,
    canvas: inp.canvas,
    body: { plan: inp.body.plan, referenceHeight: inp.body.referenceHeight },
    stats: {
      hp: Math.round(1000 * bulk),
      speed: +(1 / bulk).toFixed(2),
      power: +((bulk + reach) / 2).toFixed(2),
      jump: 1,
    },
    referenceSheet: inp.referenceSheet,
    moves,
    routes: inp.moveset.routes,
    publishable: unaccepted.length === 0 && moves.length === inp.moveset.moves.length,
    unaccepted,
  }
}

/** Animation JSON that goes with a move's sprite sheet. */
export type AnimationJson = {
  move: string
  image: string
  frameWidth: number
  frameHeight: number
  anchor: { x: number; y: number }
  frames: { index: number; x: number; y: number; w: number; h: number; tick: number; durationTicks: number }[]
  totalTicks: number
}
export function animationJson(
  m: Move,
  sheetHash: string,
  cell: { w: number; h: number },
  canvas: { anchorX: number; floorY: number },
): AnimationJson {
  const plan = artPlan(m)
  return {
    move: m.id,
    image: sheetHash,
    frameWidth: cell.w,
    frameHeight: cell.h,
    anchor: { x: canvas.anchorX, y: canvas.floorY },
    totalTicks: m.frames,
    frames: plan.map((f, i) => ({
      index: i,
      x: i * cell.w,
      y: 0,
      w: cell.w,
      h: cell.h,
      tick: f.tick,
      durationTicks: Math.max(1, (plan[i + 1]?.tick ?? m.frames) - f.tick),
    })),
  }
}
