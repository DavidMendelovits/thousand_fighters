// Experiment metrics (audit 7.8): everything is read off a build's view, so the same numbers come out of a live
// build, a stored one and the CLI. Unknown cost stays null all the way to the table.
import type { MovesetScore } from './moveset-score'
import { estimateOf, modelInfo, type ProviderRegistry } from './ports'
import type { BuildStatus, JobKind, LedgerRow, RunConfig } from './types'
import { mean, percentile } from './util'
import { effectiveVersion, type BuildView } from './view'

export type StageMetric = { kind: JobKind; jobs: number; wallMs: number; costUsd: number | null; cached: number }
export type RunMetrics = {
  buildId: string
  configId: string
  status: BuildStatus
  fake: boolean
  wallMs: number | null
  /** time to the first image on screen */
  firstArtifactMs: number | null
  stages: StageMetric[]
  costUsd: number
  unknownCostCalls: number
  calls: number
  /** null when any call's cost is unknown */
  costKnownUsd: number | null
  costPerAcceptedFrame: number | null
  images: number
  latency: { imageP50: number | null; imageP95: number | null; textP50: number | null; queueP50: number | null }
  qa: {
    cells: number
    pass: number
    passFirstTry: number
    retried: number
    needsUser: number
    passRate: number | null
    firstTryRate: number | null
    byCheck: Record<string, { runs: number; fails: number }>
  }
  moveset: { overall: number; bands: number; routes: number; coverage: number; balance: number } | null
  thumbs: { up: number; down: number }
  errors: number
}

const dur = (r: LedgerRow): number | null => (r.startedAt != null && r.doneAt != null ? r.doneAt - r.startedAt : null)
const nums = (xs: (number | null)[]): number[] => xs.filter((x): x is number => x != null)

export function metricsOf(v: BuildView): RunMetrics {
  const stages = new Map<JobKind, StageMetric>()
  for (const id of v.order) {
    const n = v.nodes[id]
    const s = stages.get(n.kind) ?? { kind: n.kind, jobs: 0, wallMs: 0, costUsd: 0, cached: 0 }
    for (const ver of n.versions) {
      s.jobs++
      s.wallMs += ver.durationMs
      if (ver.cached) s.cached++
      s.costUsd = s.costUsd == null || ver.costUsd == null ? null : s.costUsd + ver.costUsd
    }
    stages.set(n.kind, s)
  }
  const final = v.ledger.filter((r) => r.status !== 'intent')
  const okRows = final.filter((r) => r.status === 'ok')
  const images = okRows.filter((r) => r.port === 'image')
  const cells = Object.values(v.qa)
    .flatMap((m) => Object.values(m))
    .filter((c) => c.status !== 'pending')
  const pass = cells.filter((c) => c.status === 'pass').length
  const passFirstTry = cells.filter((c) => c.status === 'pass' && c.attempt <= 1).length
  const byCheck: RunMetrics['qa']['byCheck'] = {}
  for (const c of cells)
    for (const r of Object.values(c.checks)) {
      if (r.skipped) continue
      const b = (byCheck[r.check] ??= { runs: 0, fails: 0 })
      b.runs++
      if (!r.pass) b.fails++
    }
  const score = effectiveVersion(v.nodes.movesetScore ?? { versions: [], current: null, pinned: null })?.output as
    MovesetScore | undefined
  const thumbs = Object.values(v.thumbs).flatMap((m) => Object.values(m))
  const accepted =
    pass +
    Object.entries(v.thumbs).reduce(
      (t, [mid, m]) =>
        t + Object.entries(m).filter(([f, val]) => val === 1 && v.qa[mid]?.[f]?.status !== 'pass').length,
      0,
    )
  const known = v.cost.unknownCalls === 0 ? v.cost.spentUsd : null
  const p = (xs: number[], q: number) => (xs.length ? percentile(xs, q) : null)
  return {
    buildId: v.id,
    configId: v.config?.id ?? '?',
    status: v.status,
    fake: v.config?.fake ?? false,
    wallMs: v.doneAt != null ? v.doneAt - v.createdAt : null,
    firstArtifactMs: v.firstArtifactAt != null ? v.firstArtifactAt - v.createdAt : null,
    stages: [...stages.values()],
    costUsd: v.cost.spentUsd,
    unknownCostCalls: v.cost.unknownCalls,
    calls: v.cost.calls,
    costKnownUsd: known,
    costPerAcceptedFrame: known != null && accepted ? known / accepted : null,
    images: images.length,
    latency: {
      imageP50: p(nums(images.map(dur)), 50),
      imageP95: p(nums(images.map(dur)), 95),
      textP50: p(nums(okRows.filter((r) => r.port === 'text').map(dur)), 50),
      queueP50: p(nums(okRows.map((r) => (r.startedAt != null ? r.startedAt - r.queuedAt : null))), 50),
    },
    qa: {
      cells: cells.length,
      pass,
      passFirstTry,
      retried: cells.filter((c) => c.attempt > 1).length,
      needsUser: cells.filter((c) => c.status === 'needs_user').length,
      passRate: cells.length ? pass / cells.length : null,
      firstTryRate: cells.length ? passFirstTry / cells.length : null,
      byCheck,
    },
    moveset: score ? { overall: score.overall, ...score.parts } : null,
    thumbs: { up: thumbs.filter((t) => t === 1).length, down: thumbs.filter((t) => t === -1).length },
    errors: final.filter((r) => r.status === 'error').length,
  }
}

// ---- comparison table ------------------------------------------------------------------------------------------

export type Better = 'lower' | 'higher' | null
export type MetricRow = {
  id: string
  label: string
  unit: 'ms' | 'usd' | 'pct' | 'score' | 'count'
  better: Better
  values: (number | null)[]
  best: number[]
  note?: string
}

const ROWS: {
  id: string
  label: string
  unit: MetricRow['unit']
  better: Better
  get: (m: RunMetrics) => number | null
}[] = [
  { id: 'wall', label: 'Total time', unit: 'ms', better: 'lower', get: (m) => m.wallMs },
  { id: 'first', label: 'Time to first image', unit: 'ms', better: 'lower', get: (m) => m.firstArtifactMs },
  { id: 'imgP50', label: 'Image latency p50', unit: 'ms', better: 'lower', get: (m) => m.latency.imageP50 },
  { id: 'imgP95', label: 'Image latency p95', unit: 'ms', better: 'lower', get: (m) => m.latency.imageP95 },
  { id: 'cost', label: 'Cost', unit: 'usd', better: 'lower', get: (m) => m.costKnownUsd },
  {
    id: 'costFrame',
    label: 'Cost per accepted frame',
    unit: 'usd',
    better: 'lower',
    get: (m) => m.costPerAcceptedFrame,
  },
  { id: 'qaPass', label: 'QA pass rate', unit: 'pct', better: 'higher', get: (m) => m.qa.passRate },
  { id: 'qaFirst', label: 'QA pass on first try', unit: 'pct', better: 'higher', get: (m) => m.qa.firstTryRate },
  { id: 'needsUser', label: 'Cells waiting for a person', unit: 'count', better: 'lower', get: (m) => m.qa.needsUser },
  { id: 'moveset', label: 'Moveset score', unit: 'score', better: 'higher', get: (m) => m.moveset?.overall ?? null },
  { id: 'thumbsUp', label: 'Thumbs up', unit: 'count', better: 'higher', get: (m) => m.thumbs.up },
  { id: 'thumbsDown', label: 'Thumbs down', unit: 'count', better: 'lower', get: (m) => m.thumbs.down },
  { id: 'errors', label: 'Failed calls', unit: 'count', better: 'lower', get: (m) => m.errors },
]

/** Average several runs of one config into one column. null stays null if every run is null. */
export function averageRuns(runs: RunMetrics[]): (id: string) => number | null {
  return (id) => {
    const row = ROWS.find((r) => r.id === id)!
    const xs = nums(runs.map(row.get))
    return xs.length === runs.length && xs.length ? mean(xs) : null
  }
}

/** One column per config. `best` holds the indexes of the winning columns per row (ties share it). */
export function compare(columns: RunMetrics[][]): MetricRow[] {
  return ROWS.map((r) => {
    const values = columns.map((runs) => (runs.length ? averageRuns(runs)(r.id) : null))
    const known = nums(values)
    let best: number[] = []
    if (r.better && known.length > 1) {
      const target = r.better === 'lower' ? Math.min(...known) : Math.max(...known)
      if (new Set(known).size > 1) best = values.flatMap((v, i) => (v === target ? [i] : []))
    }
    const note =
      r.unit === 'usd' && values.some((v) => v == null) ? 'unknown where a call had no listed price' : undefined
    return { id: r.id, label: r.label, unit: r.unit, better: r.better, values, best, note }
  })
}

// ---- estimates before a run -----------------------------------------------------------------------------------

export type Estimate = {
  usd: number | null
  images: number
  textCalls: number
  visionCalls: number
  unknown: string[]
  unavailable: string[]
  fake: boolean
}

/** Rough cost of one build with this config, from the price table. null when any price in it is unknown. */
export function estimateBuild(
  c: RunConfig,
  providers: ProviderRegistry,
  o: { moves?: number; framesPerMove?: number; retryShare?: number } = {},
): Estimate {
  const moves = o.moves ?? c.params.moves,
    fpm = o.framesPerMove ?? 4.3
  const images = Math.ceil(1 + moves * fpm * (1 + (o.retryShare ?? 0.15)))
  const textCalls = 3,
    visionCalls = c.ports.vision ? Math.ceil(moves * fpm) : 0
  const unknown: string[] = [],
    unavailable: string[] = []
  let usd: number | null = 0
  const add = (
    port: 'text' | 'image' | 'vision',
    ref: { provider: string; model: string } | null,
    n: number,
    guess: { inputTokens?: number; outputTokens?: number; images?: number },
  ) => {
    if (!ref || !n) return
    const a = providers.get(ref.provider)
    if (!a) {
      unavailable.push(`${ref.provider} (unknown provider)`)
      usd = null
      return
    }
    const av = a.availability()
    if (!av.available) unavailable.push(`${a.label}: ${av.reason ?? 'not configured'}`)
    const est = estimateOf(modelInfo(a, ref.model, port)?.price, guess)
    if (est == null) {
      unknown.push(`${ref.provider}/${ref.model}`)
      usd = null
    } else if (usd != null) usd += est * n
  }
  add('text', c.ports.text, textCalls, { inputTokens: 2500, outputTokens: 3500 })
  add('text', c.ports.review, c.ports.review ? 1 : 0, { inputTokens: 4000, outputTokens: 500 })
  add('image', c.ports.image, images, { images: 1 })
  add('vision', c.ports.vision, visionCalls, { inputTokens: 900, outputTokens: 60 })
  return {
    usd,
    images,
    textCalls: textCalls + (c.ports.review ? 1 : 0),
    visionCalls,
    unknown: [...new Set(unknown)],
    unavailable: [...new Set(unavailable)],
    fake: c.fake,
  }
}

export const fmtUsd = (v: number | null): string =>
  v == null ? 'unknown' : v < 0.01 && v > 0 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`
export const fmtMs = (v: number | null): string =>
  v == null ? 'n/a' : v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(v < 10000 ? 2 : 1)} s`
export function fmtMetric(unit: MetricRow['unit'], v: number | null): string {
  if (v == null) return unit === 'usd' ? 'unknown' : 'n/a'
  if (unit === 'ms') return fmtMs(v)
  if (unit === 'usd') return fmtUsd(v)
  if (unit === 'pct') return `${Math.round(v * 100)}%`
  if (unit === 'score') return v.toFixed(2)
  return String(Math.round(v * 10) / 10)
}
