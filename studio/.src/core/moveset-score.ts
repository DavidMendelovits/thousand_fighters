// Moveset scoring (audit 7.6): rule checks that run before any art is paid for. Schema validity is already
// enforced by the zod parse; this scores frame-data bands, coverage and uniqueness of routes, and balance.
// A model review and the root game's sim validator can be attached as extra, optional findings.
import { phases, type Move, type MoveRole, type Moveset } from './schema'
import { clamp01, mean } from './util'

export type Finding = {
  severity: 'error' | 'warn' | 'info'
  area: 'bands' | 'routes' | 'coverage' | 'balance' | 'review' | 'sim'
  moveId?: string
  text: string
}
export type SimResult = {
  status: 'ok' | 'failed' | 'unavailable'
  detail: string
  checks?: { name: string; ok: boolean; detail?: string }[]
}
export type MovesetScore = {
  overall: number
  parts: { bands: number; routes: number; coverage: number; balance: number }
  findings: Finding[]
  stats: {
    moves: number
    edges: number
    routesFound: number
    bestComboDamage: number
    fastestStartup: number
    roles: Record<string, number>
  }
  review?: { score: number; notes: string[]; source: string } | null
  sim?: SimResult
}

type Band = {
  startup: [number, number]
  frames: [number, number]
  damage: [number, number]
  advBlock: [number, number]
}
/** Frame-data bands per role, in 60Hz ticks. Wide on purpose: they catch nonsense, not taste. */
export const BANDS: Record<MoveRole, Band> = {
  starter: { startup: [3, 9], frames: [10, 28], damage: [15, 60], advBlock: [-6, 2] },
  linker: { startup: [5, 14], frames: [16, 40], damage: [30, 95], advBlock: [-10, 1] },
  launcher: { startup: [6, 16], frames: [22, 48], damage: [30, 90], advBlock: [-20, -4] },
  ender: { startup: [9, 26], frames: [28, 70], damage: [70, 160], advBlock: [-24, -2] },
  special: { startup: [6, 30], frames: [20, 80], damage: [30, 140], advBlock: [-24, 0] },
  utility: { startup: [0, 60], frames: [10, 120], damage: [0, 60], advBlock: [-60, 30] },
}
const WEIGHTS = { bands: 0.3, routes: 0.3, coverage: 0.2, balance: 0.2 }
const within = (v: number, [lo, hi]: [number, number]) => v >= lo && v <= hi
/** damage of the i-th hit of a combo is scaled down, as fighting games do */
export const comboScale = (i: number): number => Math.max(0.3, 1 - 0.12 * i)

export function scoreMoveset(ms: Moveset): MovesetScore {
  const findings: Finding[] = []
  const by = new Map(ms.moves.map((m) => [m.id, m]))
  const add = (severity: Finding['severity'], area: Finding['area'], text: string, moveId?: string) =>
    findings.push({ severity, area, text, moveId })

  // ---- bands
  let checks = 0,
    ok = 0
  for (const m of ms.moves) {
    const p = phases(m),
      band = BANDS[m.role]
    const t = (name: string, v: number, range: [number, number]) => {
      checks++
      if (within(v, range)) ok++
      else add('warn', 'bands', `${name} ${v} is outside the ${m.role} band ${range[0]} to ${range[1]}`, m.id)
    }
    t('total frames', m.frames, band.frames)
    if (m.hit && p.hasHit) {
      t('startup', p.startup, band.startup)
      t('damage', m.hit.damage, band.damage)
      t('advantage on block', m.hit.advBlock, band.advBlock)
      checks++
      if (m.hitboxes.every((h) => h.to < m.frames && h.from <= h.to)) ok++
      else add('error', 'bands', 'a hitbox window runs past the end of the move', m.id)
    } else if (m.role !== 'utility') {
      checks++
      add('error', 'bands', `a ${m.role} needs a hitbox and hit data`, m.id)
    }
  }
  const bands = checks ? ok / checks : 0

  // ---- routes: valid edges, reachability, number of distinct routes, uniqueness
  const edges = ms.routes.edges
  let badEdges = 0
  const next = new Map<string, string[]>()
  for (const e of edges) {
    const a = by.get(e.from),
      b = by.get(e.to)
    if (!a || !b) {
      badEdges++
      add('error', 'routes', `route ${e.from} to ${e.to} names a move that does not exist`)
      continue
    }
    if (e.window[0] > e.window[1] || e.window[1] >= a.frames) {
      badEdges++
      add('warn', 'routes', `route to ${e.to} has a cancel window outside the move`, e.from)
      continue
    }
    if (e.from === e.to) {
      badEdges++
      add('warn', 'routes', 'a move cancels into itself', e.from)
      continue
    }
    next.set(e.from, [...(next.get(e.from) ?? []), e.to])
  }
  const starters = ms.moves.filter((m) => m.role === 'starter')
  const routes: string[][] = []
  const walk = (path: string[]) => {
    if (routes.length >= 500) return
    const outs = (next.get(path[path.length - 1]) ?? []).filter((id) => !path.includes(id))
    if (path.length > 1) routes.push(path)
    if (path.length < 5) for (const id of outs) walk([...path, id])
  }
  for (const s of starters) walk([s.id])
  const dmg = (path: string[]) => path.reduce((t, id, i) => t + (by.get(id)?.hit?.damage ?? 0) * comboScale(i), 0)
  const bestComboDamage = Math.round(Math.max(0, ...routes.map(dmg), ...ms.moves.map((m) => m.hit?.damage ?? 0)))
  const reachesEnder = routes.some((r) => by.get(r[r.length - 1])?.role === 'ender')
  const inRoutes = new Set(routes.flat())
  const attackers = ms.moves.filter((m) => m.hit)
  const used = attackers.length ? attackers.filter((m) => inRoutes.has(m.id)).length / attackers.length : 0
  if (!starters.length) add('error', 'routes', 'no starter: nothing begins a string')
  if (!reachesEnder) add('warn', 'routes', 'no route from a starter reaches an ender')
  if (routes.length < 3) add('warn', 'routes', `only ${routes.length} distinct routes: strings will feel flat`)
  const sigs = ms.moves.map(
    (m) =>
      `${m.role}|${m.hitboxes[0]?.region ?? '-'}|${m.hit?.level ?? '-'}|${Math.round((m.hit?.damage ?? 0) / 25)}|${Math.round(phases(m).startup / 4)}`,
  )
  const unique = new Set(sigs).size / Math.max(1, sigs.length)
  if (unique < 0.8) add('warn', 'routes', 'several moves have the same role, range, level, damage and speed')
  const routesScore = clamp01(
    0.25 * (starters.length ? 1 : 0) +
      0.2 * (reachesEnder ? 1 : 0) +
      0.2 * Math.min(1, routes.length / 6) +
      0.15 * used +
      0.2 * unique -
      0.15 * badEdges,
  )

  // ---- coverage
  const roles: Record<string, number> = {}
  for (const m of ms.moves) roles[m.role] = (roles[m.role] ?? 0) + 1
  const want: [string, boolean][] = [
    ['a starter', !!roles.starter],
    ['a linker', !!roles.linker],
    ['a launcher', !!roles.launcher],
    ['an ender', !!roles.ender],
    ['a special', !!roles.special],
    ['a low', ms.moves.some((m) => m.hit?.level === 'low')],
    ['an overhead', ms.moves.some((m) => m.hit?.level === 'overhead')],
    ['an anti-air', ms.moves.some((m) => m.hitboxes.some((h) => h.region === 'up'))],
  ]
  for (const [name, has] of want) if (!has) add('warn', 'coverage', `missing ${name}`)
  const inputs = ms.moves.map((m) => `${m.input.context}:${m.input.direction}+${m.input.button}`)
  const dupInputs = inputs.length - new Set(inputs).size
  if (dupInputs) add('error', 'coverage', `${dupInputs} moves share an input with another move`)
  const coverage = clamp01(want.filter(([, h]) => h).length / want.length - 0.15 * dupInputs)

  // ---- balance
  let bal = 1
  const startups = attackers.map((m) => phases(m).startup)
  const fastest = startups.length ? Math.min(...startups) : 0
  if (bestComboDamage > 420) {
    bal -= 0.3
    add('warn', 'balance', `best route does ${bestComboDamage} damage: over the 420 ceiling for a 1000 hp fighter`)
  }
  if (bestComboDamage < 120 && attackers.length) {
    bal -= 0.2
    add('warn', 'balance', `best route does only ${bestComboDamage} damage`)
  }
  for (const m of attackers) {
    const p = phases(m),
      h = m.hit!
    if (h.advBlock > 2) {
      bal -= 0.15
      add('warn', 'balance', `+${h.advBlock} on block: pressure never ends`, m.id)
    }
    if (h.damage / Math.max(1, p.startup) > 14) {
      bal -= 0.15
      add('warn', 'balance', `${h.damage} damage on a ${p.startup} tick startup: too much for too little`, m.id)
    }
    if (h.damage >= 90 && h.advBlock > -4) {
      bal -= 0.1
      add('warn', 'balance', 'a big hit that is safe on block has no risk', m.id)
    }
  }
  const eff = attackers.map((m) => m.hit!.damage / Math.max(1, m.frames))
  if (eff.length > 2 && Math.max(...eff) > 3 * mean(eff)) {
    bal -= 0.1
    add('info', 'balance', 'one move does far more damage per frame than the rest')
  }
  const balance = clamp01(bal)

  const overall =
    WEIGHTS.bands * bands + WEIGHTS.routes * routesScore + WEIGHTS.coverage * coverage + WEIGHTS.balance * balance
  const r3 = (v: number) => Math.round(v * 1000) / 1000
  return {
    overall: r3(overall),
    parts: { bands: r3(bands), routes: r3(routesScore), coverage: r3(coverage), balance: r3(balance) },
    findings,
    stats: {
      moves: ms.moves.length,
      edges: edges.length,
      routesFound: routes.length,
      bestComboDamage,
      fastestStartup: fastest,
      roles,
    },
  }
}

/** Fix what can be fixed without a model: drop edges to missing moves, clamp windows, make ids unique. */
export function repairMoveset(ms: Moveset): { moveset: Moveset; notes: string[] } {
  const notes: string[] = []
  const seen = new Set<string>()
  const moves: Move[] = []
  for (const m of ms.moves) {
    if (seen.has(m.id)) {
      notes.push(`dropped a second move with id ${m.id}`)
      continue
    }
    seen.add(m.id)
    const hitboxes = m.hitboxes.map((h) => ({
      ...h,
      from: Math.min(h.from, m.frames - 2),
      to: Math.min(Math.max(h.to, h.from), m.frames - 1),
    }))
    moves.push({ ...m, hitboxes })
  }
  const edges = ms.routes.edges.filter((e) => {
    const good = seen.has(e.from) && seen.has(e.to) && e.from !== e.to
    if (!good) notes.push(`dropped route ${e.from} to ${e.to}`)
    return good
  })
  return { moveset: { moves, routes: { edges } }, notes }
}
