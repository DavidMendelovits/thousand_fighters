// The projection the page (and the snapshot endpoint) renders from: fold events into a BuildView.
// reduce() mutates and returns the view it is given, so a store can keep one object per build and bump a counter.
import type { Brief } from './schema'
import type {
  BoxOverride,
  BuildEvent,
  BuildScope,
  BuildStatus,
  CellStatus,
  CheckResult,
  CostState,
  LedgerRow,
  NodeEdits,
  NodeSpec,
  NodeStatus,
  NodeVersion,
  RunConfig,
} from './types'

export type NodeView = NodeSpec & {
  status: NodeStatus
  versions: NodeVersion[]
  current: number | null
  pinned: number | null
  edits: NodeEdits
  error?: string
  failReason?: string
  /** text streamed so far by the running job */
  text: string
  note?: string
  progress?: { done: number; total: number }
  /** artifacts of the running or last job, by index */
  artifacts: Record<string, { hash: string; role: string; mime: string }>
  jobId?: string
  provider?: string
  model?: string
  promptVersion?: string
  queuedAt?: number
  startedAt?: number
  finishedAt?: number
}

export type CellView = {
  status: CellStatus | 'pending'
  failed: string[]
  score: number
  attempt: number
  checks: Record<string, CheckResult>
}

export type OverrideLogEntry = { ts: number; moveId: string; frame: number; action: 'set' | 'clear'; note?: string }

export type BuildView = {
  id: string
  rev: number
  createdAt: number
  updatedAt: number
  brief: Brief | null
  config: RunConfig | null
  capUsd: number | null
  experimentId: string | null
  scope: BuildScope | null
  status: BuildStatus
  statusDetail?: string
  nodes: Record<string, NodeView>
  order: string[]
  cost: CostState
  ledger: LedgerRow[]
  qa: Record<string, Record<string, CellView>>
  overrides: Record<string, Record<string, BoxOverride>>
  overrideLog: OverrideLogEntry[]
  thumbs: Record<string, Record<string, 1 | -1>>
  clientTasks: Record<
    string,
    { provider: string; kind: 'text' | 'vision'; nodeId?: string; payload: unknown; done: boolean; ok?: boolean }
  >
  firstArtifactAt: number | null
  doneAt: number | null
}

export const emptyCost = (capUsd: number | null = null): CostState => ({
  spentUsd: 0,
  reservedUsd: 0,
  unknownCalls: 0,
  capUsd,
  calls: 0,
  byProvider: {},
})

export function emptyView(id: string): BuildView {
  return {
    id,
    rev: 0,
    createdAt: 0,
    updatedAt: 0,
    brief: null,
    config: null,
    capUsd: null,
    experimentId: null,
    scope: null,
    status: 'running',
    nodes: {},
    order: [],
    cost: emptyCost(),
    ledger: [],
    qa: {},
    overrides: {},
    overrideLog: [],
    thumbs: {},
    clientTasks: {},
    firstArtifactAt: null,
    doneAt: null,
  }
}

const cell = (v: BuildView, moveId: string, frame: number): CellView =>
  ((v.qa[moveId] ??= {})[String(frame)] ??= { status: 'pending', failed: [], score: 0, attempt: 0, checks: {} })

export function reduce(v: BuildView, e: BuildEvent): BuildView {
  if (e.rev <= v.rev) return v // replayed event
  v.rev = e.rev
  v.updatedAt = e.ts
  switch (e.type) {
    case 'build.created':
      v.createdAt = e.ts
      v.brief = e.brief
      v.config = e.config
      v.capUsd = e.capUsd
      v.experimentId = e.experimentId
      v.scope = e.scope
      v.cost.capUsd = e.capUsd
      break
    case 'build.status':
      v.status = e.status
      v.statusDetail = e.detail
      v.doneAt = e.status === 'running' ? null : e.ts
      break
    case 'graph.updated': {
      const ids = new Set(e.nodes.map((n) => n.id))
      for (const n of e.nodes) {
        const old = v.nodes[n.id]
        v.nodes[n.id] = old
          ? { ...old, ...n }
          : { ...n, status: 'waiting', versions: [], current: null, pinned: null, edits: {}, text: '', artifacts: {} }
      }
      for (const id of Object.keys(v.nodes)) if (!ids.has(id)) delete v.nodes[id]
      v.order = e.nodes.map((n) => n.id)
      break
    }
    case 'node.status': {
      const n = v.nodes[e.nodeId]
      if (n) n.status = e.status
      break
    }
    case 'node.pinned': {
      const n = v.nodes[e.nodeId]
      if (n) n.pinned = e.version
      break
    }
    case 'node.edited': {
      const n = v.nodes[e.nodeId]
      if (n) n.edits = e.edits
      break
    }
    case 'node.current': {
      const n = v.nodes[e.nodeId]
      if (n) {
        n.current = e.version
        n.status = 'done'
        n.error = undefined
      }
      break
    }
    case 'job.queued': {
      const n = v.nodes[e.nodeId]
      if (n) {
        n.status = 'queued'
        n.jobId = e.jobId
        n.queuedAt = e.ts
        n.text = ''
        n.note = undefined
        n.progress = undefined
        n.error = undefined
        n.failReason = undefined
      }
      break
    }
    case 'job.started': {
      const n = v.nodes[e.nodeId]
      if (n) {
        n.status = 'running'
        n.startedAt = e.ts
        n.provider = e.provider
        n.model = e.model
        n.promptVersion = e.promptVersion
      }
      break
    }
    case 'job.progress': {
      const n = v.nodes[e.nodeId]
      if (!n || n.jobId !== e.jobId) break
      if (e.text) n.text += e.text
      if (e.note !== undefined) n.note = e.note
      if (e.total !== undefined) n.progress = { done: e.done ?? 0, total: e.total }
      break
    }
    case 'job.artifact': {
      const n = v.nodes[e.nodeId]
      if (n) n.artifacts[String(e.index ?? 0)] = { hash: e.hash, role: e.role, mime: e.mime }
      if (v.firstArtifactAt == null && (e.role === 'frame' || e.role === 'reference')) v.firstArtifactAt = e.ts
      break
    }
    case 'qa.check':
      cell(v, e.moveId, e.frame).checks[e.result.check] = e.result
      break
    case 'qa.cell': {
      const c = cell(v, e.moveId, e.frame)
      c.status = e.status
      c.failed = e.failed
      c.score = e.score
      c.attempt = e.attempt
      break
    }
    case 'job.done': {
      const n = v.nodes[e.nodeId]
      if (!n) break
      n.versions = [...n.versions.filter((x) => x.n !== e.version.n), e.version]
      n.current = e.version.n
      n.status = 'done'
      n.finishedAt = e.ts
      n.error = undefined
      n.failReason = undefined
      break
    }
    case 'job.failed': {
      const n = v.nodes[e.nodeId]
      if (n) {
        n.status = e.reason === 'cancelled' ? 'cancelled' : 'failed'
        n.error = e.error
        n.failReason = e.reason
        n.finishedAt = e.ts
      }
      break
    }
    case 'cost.update':
      v.cost = e.cost
      break
    case 'ledger.row': {
      const i = v.ledger.findIndex((r) => r.id === e.row.id)
      if (i >= 0) v.ledger[i] = e.row
      else v.ledger.push(e.row)
      break
    }
    case 'override.set': {
      const m = (v.overrides[e.moveId] ??= {})
      if (e.override) m[String(e.frame)] = e.override
      else delete m[String(e.frame)]
      v.overrideLog.push({
        ts: e.ts,
        moveId: e.moveId,
        frame: e.frame,
        action: e.override ? 'set' : 'clear',
        note: e.note,
      })
      break
    }
    case 'thumb.set': {
      const m = (v.thumbs[e.moveId] ??= {})
      if (e.value === 0) delete m[String(e.frame)]
      else m[String(e.frame)] = e.value
      break
    }
    case 'client.task':
      v.clientTasks[e.taskId] = {
        provider: e.provider,
        kind: e.kind,
        nodeId: e.nodeId,
        payload: e.payload,
        done: false,
      }
      break
    case 'client.result': {
      const t = v.clientTasks[e.taskId]
      if (t) {
        t.done = true
        t.ok = e.ok
      }
      break
    }
  }
  return v
}

export const reduceAll = (id: string, events: BuildEvent[]): BuildView => events.reduce(reduce, emptyView(id))

/** The version a node is using: the pinned one, else the current one. */
export function effectiveVersion(n: {
  versions: NodeVersion[]
  current: number | null
  pinned: number | null
}): NodeVersion | undefined {
  const want = n.pinned ?? n.current
  return want == null ? undefined : n.versions.find((x) => x.n === want)
}

export const outputOf = <T>(v: BuildView, nodeId: string): T | undefined => {
  const n = v.nodes[nodeId]
  return n ? (effectiveVersion(n)?.output as T | undefined) : undefined
}
