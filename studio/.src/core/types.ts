// Build, node, ledger and event types. Events are the wire format: the page renders from them alone.
import type { Brief, Rect } from './schema'
import type { PortKind, Usage } from './ports'

export const JOB_KINDS = [
  'brief',
  'concept',
  'bodyPlan',
  'moveset',
  'movesetScore',
  'referenceSheet',
  'frames',
  'normalize',
  'trace',
  'qa',
  'export',
] as const
export type JobKind = (typeof JOB_KINDS)[number]

export type ModelRef = { provider: string; model: string }

export type FakeDefects = {
  /** 'moveId:frame' or '*:frame' entries per defect. A defect clears on a retry that carries feedback unless listed in `persistent`. */
  scaleDrift?: string[]
  floorDrift?: string[]
  looseBlob?: string[]
  backgroundBox?: string[]
  pop?: string[]
  wrongPose?: string[]
  offPalette?: string[]
  /** cells that keep their defect after the retry, so they end up waiting for a person */
  persistent?: string[]
  /** cells the fake judge answers wrongly on */
  judgeNo?: string[]
  /** calls that fail once, by task: 'frame:moveId:frame' */
  failOnce?: string[]
  slow?: string[]
}

export type RunConfig = {
  id: string
  label: string
  description: string
  /** true when no call leaves the machine and prices are made up */
  fake: boolean
  ports: {
    text: ModelRef
    image: ModelRef
    vision: ModelRef | null
    /** text model that reviews the moveset; null = rule checks only */ review: ModelRef | null
  }
  /** prompt key -> version file under prompts/<key>/ */
  prompts: Record<string, string>
  params: {
    /** size asked of the image model; the normalizer brings it to the canvas */
    imageSize: number
    /** how many moves the moveset prompt asks for */
    moves: number
    /** per-provider concurrency override */
    concurrency?: Record<string, number>
    /** run with unknown prices under a cap; default false = refuse the call */
    acceptUnknownCost?: boolean
    fake?: { latencyMs?: number; jitter?: number; defects?: FakeDefects; priceScale?: number }
    clientTaskTimeoutMs?: number
  }
}

export type NodeEdits = {
  provider?: string
  model?: string
  promptVersion?: string
  /** replaces the prompt file's text for this node */
  promptOverride?: string
  /** extra art or design direction appended to the prompt */
  note?: string
  params?: Record<string, unknown>
  /** bump to force a new sample with the same inputs */
  nonce?: number
  /** frames nodes: per-cell failure reasons appended to the prompt, and per-cell nonces */
  cellFeedback?: Record<string, string>
  cellNonce?: Record<string, number>
  /** cells the engine already retried by itself */
  autoRetried?: number[]
}

export type NodeStatus = 'waiting' | 'queued' | 'running' | 'done' | 'failed' | 'stale' | 'skipped' | 'cancelled'

export type VersionReason = 'initial' | 'rerun' | 'auto-retry' | 'upstream' | 'imported'

export type NodeVersion = {
  n: number
  key: string
  /** hash of the output: what downstream cache keys are built from */
  hash: string
  output: unknown
  provider?: string
  model?: string
  promptVersion?: string
  edits: NodeEdits
  reason: VersionReason
  cached: boolean
  createdAt: number
  durationMs: number
  costUsd: number | null
}

export type NodeSpec = { id: string; kind: JobKind; moveId?: string; deps: string[]; label: string }

export type NodeState = NodeSpec & {
  status: NodeStatus
  versions: NodeVersion[]
  /** version number in use, or null before the first run */
  current: number | null
  pinned: number | null
  edits: NodeEdits
  error?: string
  /** key of the last failed attempt, so a failed node is not retried in a loop */
  failedKey?: string
}

export type BoxKind = 'hit' | 'hurt'
export type BoxOverride = { hit?: Rect[]; hurt?: Rect[] }

export type BuildStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'stopped_budget'

export type BuildScope = {
  /** run only these moves' art jobs (scoped experiments) */
  moveIds?: string[]
  /** skip the export job */
  noExport?: boolean
}

export type Build = {
  id: string
  createdAt: number
  brief: Brief
  config: RunConfig
  capUsd: number | null
  useCache: boolean
  scope: BuildScope | null
  experimentId: string | null
  status: BuildStatus
  rev: number
  nodes: Record<string, NodeState>
  order: string[]
  overrides: Record<string, Record<string, BoxOverride>>
  thumbs: Record<string, Record<string, 1 | -1>>
  cost: CostState
}

export type CostState = {
  spentUsd: number
  reservedUsd: number
  unknownCalls: number
  capUsd: number | null
  calls: number
  byProvider: Record<string, { spentUsd: number; unknownCalls: number; calls: number }>
}

export type LedgerRow = {
  id: string
  buildId: string
  nodeId: string
  jobId: string
  port: PortKind
  provider: string
  model: string
  promptVersion: string | null
  purpose: string
  moveId?: string
  frame?: number
  status: 'intent' | 'ok' | 'error'
  units: Usage | null
  estUsd: number | null
  /** null = unknown. Never 0 for an unknown price. */
  costUsd: number | null
  fake: boolean
  queuedAt: number
  startedAt: number | null
  firstByteAt: number | null
  doneAt: number | null
  error?: string
  qaScore?: number | null
}

export type Overlay = {
  /** all in fighter-local px on the normalized canvas */
  contour?: number[]
  boxes?: { kind: 'hit' | 'hurt' | 'effect' | 'intent' | 'bbox'; rect: Rect; label?: string }[]
  lines?: {
    kind: 'floor' | 'height' | 'drift' | 'motion'
    x0: number
    y0: number
    x1: number
    y1: number
    label?: string
  }[]
  points?: { x: number; y: number; label?: string }[]
}

export type CheckResult = {
  check: string
  score: number
  threshold: number
  pass: boolean
  detail: string
  cost: 'free' | 'paid'
  skipped?: boolean
  /** a paid check's answer carried over from the last run because the image did not change */
  reused?: boolean
  overlay?: Overlay
  source?: string
}

export type CellStatus = 'pass' | 'fail' | 'retrying' | 'needs_user'

type Base = { rev: number; ts: number; buildId: string }
export type BuildEventBody =
  | {
      type: 'build.created'
      brief: Brief
      config: RunConfig
      capUsd: number | null
      experimentId: string | null
      scope: BuildScope | null
    }
  | { type: 'build.status'; status: BuildStatus; detail?: string }
  | { type: 'graph.updated'; nodes: NodeSpec[] }
  | { type: 'node.status'; nodeId: string; status: NodeStatus }
  | { type: 'node.pinned'; nodeId: string; version: number | null }
  | { type: 'node.edited'; nodeId: string; edits: NodeEdits }
  | { type: 'node.current'; nodeId: string; version: number }
  | { type: 'job.queued'; nodeId: string; jobId: string; reason: VersionReason }
  | { type: 'job.started'; nodeId: string; jobId: string; provider?: string; model?: string; promptVersion?: string }
  | {
      type: 'job.progress'
      nodeId: string
      jobId: string
      text?: string
      note?: string
      done?: number
      total?: number
      preview?: string
    }
  | {
      type: 'job.artifact'
      nodeId: string
      jobId: string
      role: 'frame' | 'reference' | 'normalized' | 'sheet' | 'effect' | 'build'
      index?: number
      hash: string
      width?: number
      height?: number
      mime: string
    }
  | { type: 'qa.check'; nodeId: string; jobId: string; moveId: string; frame: number; result: CheckResult }
  | {
      type: 'qa.cell'
      nodeId: string
      jobId: string
      moveId: string
      frame: number
      status: CellStatus
      failed: string[]
      score: number
      attempt: number
    }
  | { type: 'job.done'; nodeId: string; jobId: string; version: NodeVersion }
  | {
      type: 'job.failed'
      nodeId: string
      jobId: string
      error: string
      reason: 'error' | 'budget' | 'cancelled' | 'unknown_cost'
    }
  | { type: 'cost.update'; cost: CostState }
  | { type: 'ledger.row'; row: LedgerRow }
  | { type: 'override.set'; moveId: string; frame: number; override: BoxOverride | null; note?: string }
  | { type: 'thumb.set'; moveId: string; frame: number; value: 1 | -1 | 0 }
  | {
      type: 'client.task'
      taskId: string
      provider: string
      kind: 'text' | 'vision'
      nodeId?: string
      payload: unknown
    }
  | { type: 'client.result'; taskId: string; ok: boolean; detail?: string }
export type BuildEvent = Base & BuildEventBody
export type BuildEventType = BuildEvent['type']
export const BUILD_EVENT_TYPES: BuildEventType[] = [
  'build.created',
  'build.status',
  'graph.updated',
  'node.status',
  'node.pinned',
  'node.edited',
  'node.current',
  'job.queued',
  'job.started',
  'job.progress',
  'job.artifact',
  'qa.check',
  'qa.cell',
  'job.done',
  'job.failed',
  'cost.update',
  'ledger.row',
  'override.set',
  'thumb.set',
  'client.task',
  'client.result',
]

// ---- typed node outputs ------------------------------------------------------------------------------------

export type ReferenceStats = {
  area: number
  height: number
  width: number
  hist: number[]
  meanColor: [number, number, number]
  /** radius of the thickest part of the body (the torso), in px */ thickness: number
}
export type ReferenceOut = { hash: string; width: number; height: number; stats: ReferenceStats }
export type FrameCell = {
  index: number
  hash: string
  key: string
  attempt: number
  ledgerId: string | null
  feedback?: string
}
export type FramesOut = { moveId: string; width: number; height: number; cells: FrameCell[] }
export type NormCell = {
  index: number
  hash: string
  rawHash: string
  /** factor applied to the raw frame */
  scale: number
  /** size of the figure after normalization over what the move declares, 1 = exact */
  scaleRatio: number
  /** how far the raw figure's feet were from the move's floor line, in normalized px (before the snap) */
  floorDrift: number
  airborne: boolean
  bodyArea: number
  bbox: Rect
  /** loose pieces split off the body, as their own layers */
  effects: { rect: Rect; area: number }[]
  /** image of the loose pieces on the same canvas, when there are any */
  effectsHash?: string
  specks: number
}
export type NormalizeOut = { moveId: string; moveScale: number; cells: NormCell[] }
export type Capsule = { x0: number; y0: number; x1: number; y1: number; r: number }
export type TraceFrame = {
  index: number
  hurt: Rect[]
  hit: Rect[]
  effects: Rect[]
  regions: { kind: 'core' | 'limb'; rects: Rect[]; capsule: Capsule; striking: boolean }[]
  contour: number[]
}
export type TraceOut = { moveId: string; frames: TraceFrame[] }
export type QaCell = {
  index: number
  hash: string
  /** hash of the normalized image the checks looked at */ normHash?: string
  status: CellStatus
  score: number
  checks: CheckResult[]
  attempt: number
}
export type QaOut = { moveId: string; cells: QaCell[]; passRate: number }

/** Structured description of an art request, sent beside the prompt. Real adapters ignore it; the fake draws from it. */
export type ArtHints = {
  kind: 'reference' | 'frame'
  plan: import('./schema').BodyPlanId
  palette: import('./schema').Palette
  moveId?: string
  button?: string
  frame?: number
  phase?: 'startup' | 'active' | 'recovery'
  u?: number
  hasHit?: boolean
  region?: import('./schema').StrikeRegion
  /** declared scale for this frame */
  scale?: number
  /** the move declares a projectile or effect, drawn as a separate piece */
  effect?: boolean
  /** QA feedback from the previous attempt at this cell */
  feedback?: string
  fake?: RunConfig['params']['fake']
}
