// The job graph engine (audit 7.2). A build is a graph of small jobs. Each job has a cache key made of its inputs,
// model, prompt version and params; a node reruns only when its key changes, so an edit reruns just what is
// downstream of it. Every provider call goes through the meter: budget reservation, concurrency limit, ledger row.
import { Budget } from './budget'
import { Limiter } from './limiter'
import {
  BudgetExceededError,
  CancelledError,
  ProviderUnavailableError,
  UnknownCostError,
  costOf,
  estimateOf,
  modelInfo,
  type AbortSignalLike,
  type Clock,
  type ImageRequest,
  type ImageResult,
  type PortKind,
  type ProviderAdapter,
  type ProviderRegistry,
  type StoragePort,
  type TextRequest,
  type TextResult,
  type Usage,
  type VisionRequest,
  type VisionResult,
} from './ports'
import { renderPrompt, type PromptRegistry } from './prompts'
import type { Brief } from './schema'
import type {
  BoxOverride,
  Build,
  BuildEvent,
  BuildEventBody,
  BuildScope,
  BuildStatus,
  CellStatus,
  CheckResult,
  JobKind,
  LedgerRow,
  ModelRef,
  NodeEdits,
  NodeSpec,
  NodeState,
  NodeStatus,
  NodeVersion,
  RunConfig,
  VersionReason,
} from './types'
import { hashOf } from './util'
import { emptyCost } from './view'

export type PortName = 'text' | 'image' | 'vision' | 'review'
export type JobUse = { port: PortName; promptKey?: string }

export type BuildReader = {
  build: Build
  /** effective output of a node: its pinned version, else its current one. undefined while it is not ready. */
  out<T>(nodeId: string): T | undefined
  hash(nodeId: string): string | undefined
}

export type FollowUp = { nodeId: string; edits: (prev: NodeEdits) => NodeEdits; reason: VersionReason }

export type CallOpts = { purpose: string; guess?: Usage; moveId?: string; frame?: number }

export type JobCtx = {
  build: Build
  node: NodeState
  jobId: string
  edits: NodeEdits
  /** the version this node was on before this run */
  previous: NodeVersion | undefined
  out<T>(nodeId: string): T
  model(port: PortName): ModelRef | null
  prompt(key: string, vars: Record<string, string | number | undefined>): { text: string; version: string }
  text(
    port: 'text' | 'review',
    req: Omit<TextRequest, 'model' | 'signal'>,
    o: CallOpts & { onDelta?: (d: string) => void },
  ): Promise<TextResult>
  image(req: Omit<ImageRequest, 'model' | 'signal'>, o: CallOpts): Promise<ImageResult & { ledgerId: string }>
  vision(req: Omit<VisionRequest, 'model' | 'signal'>, o: CallOpts): Promise<VisionResult>
  progress(p: { text?: string; note?: string; done?: number; total?: number }): void
  artifact(a: {
    role: 'frame' | 'reference' | 'normalized' | 'sheet' | 'effect' | 'build'
    index?: number
    hash: string
    width?: number
    height?: number
    mime?: string
  }): unknown
  check(moveId: string, frame: number, result: CheckResult): unknown
  cell(
    moveId: string,
    frame: number,
    c: { status: CellStatus; failed: string[]; score: number; attempt: number },
  ): unknown
  scoreLedger(ledgerId: string, score: number): void
  blobs: StoragePort['blobs']
  cache: { get<T>(key: string): Promise<T | undefined>; set<T>(key: string, value: T): Promise<void> }
  clock: Clock
  signal: AbortSignalLike
}

export interface JobDef<O = unknown> {
  kind: JobKind
  /** ports the job calls. The first one is the primary: a node's model and prompt edits apply to it. */
  uses: JobUse[]
  /** small, hashable description of everything the output depends on (hashes of upstream outputs, sub-values) */
  key(b: BuildReader, node: NodeSpec): unknown
  run(ctx: JobCtx): Promise<O>
  /** follow-up reruns, e.g. QA asking for one retry of a failed cell */
  after?(out: O, b: BuildReader, node: NodeState): FollowUp[]
}

export interface Pipeline {
  /** all nodes for the build as it stands, in topological order. Grows once the moveset exists. */
  graph(b: BuildReader): NodeSpec[]
  job(kind: JobKind): JobDef
}

class Abort implements AbortSignalLike {
  aborted = false
  private cbs: (() => void)[] = []
  addEventListener(_t: 'abort', cb: () => void): void {
    this.cbs.push(cb)
  }
  abort(): void {
    if (this.aborted) return
    this.aborted = true
    for (const cb of this.cbs) cb()
  }
}

export type CreateBuildOpts = {
  id?: string
  brief: Brief
  config: RunConfig
  capUsd?: number | null
  useCache?: boolean
  scope?: BuildScope | null
  experimentId?: string | null
  /** outputs copied in from another build and pinned (scoped experiments share one concept and moveset) */
  imports?: Record<string, { output: unknown; hash: string }>
}

type Live = {
  build: Build
  budget: Budget
  running: Map<string, { jobId: string; abort: Abort; gen: number }>
  gen: number
  halted: null | 'cancelled' | 'budget'
  idle: (() => void)[]
  subs: Set<(e: BuildEvent) => void>
  writes: Promise<unknown>
  ticking: boolean
  again: boolean
  rows: Map<string, LedgerRow>
  /** provider calls that were sent and have not come back; the build is not idle until they settle */
  calls: number
  reasons: Map<string, VersionReason>
}

export type EngineDeps = {
  storage: StoragePort
  pipeline: Pipeline
  providers: ProviderRegistry
  prompts: PromptRegistry
  clock: Clock
  limiter?: Limiter
  /** id source, injectable for tests */
  newId?: (prefix: string) => string
}

const TEXT_FLUSH = 24

export class Engine {
  readonly limiter: Limiter
  private live = new Map<string, Live>()
  private seq = 0
  private newId: (prefix: string) => string

  constructor(private d: EngineDeps) {
    this.limiter = d.limiter ?? new Limiter()
    this.newId =
      d.newId ??
      ((p) =>
        `${p}_${d.clock.now().toString(36)}${(this.seq++).toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`)
  }

  // ---- reading ---------------------------------------------------------------------------------------------

  get(buildId: string): Build | undefined {
    return this.live.get(buildId)?.build
  }
  list(): Build[] {
    return [...this.live.values()].map((l) => l.build)
  }

  /** Load a stored build so it can be read and changed again. Jobs that were running when it was saved are lost. */
  async load(buildId: string): Promise<Build | undefined> {
    const have = this.live.get(buildId)
    if (have) return have.build
    const b = await this.d.storage.docs.get<Build>('builds', buildId)
    if (!b) return undefined
    for (const n of Object.values(b.nodes)) if (n.status === 'running' || n.status === 'queued') n.status = 'cancelled'
    this.live.set(buildId, this.wrap(b))
    return b
  }

  reader(build: Build): BuildReader {
    const eff = (id: string): NodeVersion | undefined => {
      const n = build.nodes[id]
      if (!n) return undefined
      if (n.pinned != null) return n.versions.find((v) => v.n === n.pinned)
      if (n.status !== 'done' || n.current == null) return undefined
      return n.versions.find((v) => v.n === n.current)
    }
    return { build, out: <T>(id: string) => eff(id)?.output as T | undefined, hash: (id) => eff(id)?.hash }
  }

  subscribe(buildId: string, cb: (e: BuildEvent) => void): () => void {
    const l = this.live.get(buildId)
    if (!l) return () => {}
    l.subs.add(cb)
    return () => l.subs.delete(cb)
  }

  /** Resolves when nothing is running and nothing can start. */
  whenIdle(buildId: string): Promise<void> {
    const l = this.live.get(buildId)
    if (!l) return Promise.resolve()
    if (!l.running.size && !l.ticking && !l.again && !l.calls) return l.writes.then(() => undefined)
    return new Promise<void>((res) => l.idle.push(res)).then(() => l.writes).then(() => undefined)
  }

  /** Resolves once every event emitted so far is in storage. */
  flushed(buildId: string): Promise<void> {
    return (this.live.get(buildId)?.writes ?? Promise.resolve()).then(() => undefined)
  }

  // ---- commands --------------------------------------------------------------------------------------------

  async createBuild(o: CreateBuildOpts): Promise<Build> {
    const id = o.id ?? this.newId('b')
    const capUsd = o.capUsd ?? null
    const build: Build = {
      id,
      createdAt: this.d.clock.now(),
      brief: o.brief,
      config: o.config,
      capUsd,
      useCache: o.useCache ?? true,
      scope: o.scope ?? null,
      experimentId: o.experimentId ?? null,
      status: 'running',
      rev: 0,
      nodes: {},
      order: [],
      overrides: {},
      thumbs: {},
      cost: emptyCost(capUsd),
    }
    const l = this.wrap(build)
    this.live.set(id, l)
    this.emit(l, {
      type: 'build.created',
      brief: o.brief,
      config: o.config,
      capUsd,
      experimentId: build.experimentId,
      scope: build.scope,
    })
    this.syncGraph(l)
    for (const [nodeId, imp] of Object.entries(o.imports ?? {})) {
      const n = build.nodes[nodeId]
      if (!n) continue
      const v: NodeVersion = {
        n: 1,
        key: `import:${imp.hash}`,
        hash: imp.hash,
        output: imp.output,
        edits: {},
        reason: 'imported',
        cached: true,
        createdAt: this.d.clock.now(),
        durationMs: 0,
        costUsd: 0,
      }
      n.versions = [v]
      n.current = 1
      n.pinned = 1
      n.status = 'done'
      this.emit(l, { type: 'job.done', nodeId, jobId: 'import', version: v })
      this.emit(l, { type: 'node.pinned', nodeId, version: 1 })
      this.syncGraph(l)
    }
    this.kick(l)
    return build
  }

  /** Rerun one node, optionally with edits. Everything upstream stays; downstream reruns only if this output changes. */
  rerun(
    buildId: string,
    nodeId: string,
    o: { edits?: NodeEdits; force?: boolean; cells?: number[] } = {},
  ): { jobId: string | null } {
    const l = this.need(buildId)
    const n = this.node(l, nodeId)
    const edits: NodeEdits = { ...n.edits, ...(o.edits ?? {}) }
    if (o.edits?.params) edits.params = { ...(n.edits.params ?? {}), ...o.edits.params }
    if (o.cells?.length) {
      const cn = { ...(edits.cellNonce ?? {}) }
      for (const c of o.cells) cn[String(c)] = (cn[String(c)] ?? 0) + 1
      edits.cellNonce = cn
    } else if (o.force || !o.edits || !Object.keys(o.edits).length) edits.nonce = (edits.nonce ?? 0) + 1
    for (const k of Object.keys(edits) as (keyof NodeEdits)[])
      if (edits[k] === undefined || edits[k] === '') delete edits[k]
    n.edits = edits
    n.failedKey = undefined
    if (n.pinned != null) {
      n.pinned = null
      this.emit(l, { type: 'node.pinned', nodeId, version: null })
    }
    this.emit(l, { type: 'node.edited', nodeId, edits })
    this.stopJob(l, nodeId)
    l.reasons.set(nodeId, 'rerun')
    this.resume(l)
    this.kick(l)
    return { jobId: l.running.get(nodeId)?.jobId ?? null }
  }

  /** Pin a node to one of its versions (null unpins). A pinned node never reruns; downstream uses the pinned output. */
  pin(buildId: string, nodeId: string, version: number | null): void {
    const l = this.need(buildId)
    const n = this.node(l, nodeId)
    if (version != null && !n.versions.some((v) => v.n === version))
      throw new Error(`${nodeId} has no version ${version}`)
    n.pinned = version
    if (version != null) this.stopJob(l, nodeId)
    this.emit(l, { type: 'node.pinned', nodeId, version })
    this.resume(l)
    this.kick(l)
  }

  /** Box override for one frame. Stored on the build, not on the trace, so it survives regeneration. */
  setOverride(buildId: string, moveId: string, frame: number, override: BoxOverride | null, note?: string): void {
    const l = this.need(buildId)
    const m = (l.build.overrides[moveId] ??= {})
    if (override) m[String(frame)] = override
    else delete m[String(frame)]
    this.emit(l, { type: 'override.set', moveId, frame, override, note })
    this.resume(l)
    this.kick(l)
  }

  setThumb(buildId: string, moveId: string, frame: number, value: 1 | -1 | 0): void {
    const l = this.need(buildId)
    const m = (l.build.thumbs[moveId] ??= {})
    if (value === 0) delete m[String(frame)]
    else m[String(frame)] = value
    this.emit(l, { type: 'thumb.set', moveId, frame, value })
    // a thumbs-up accepts a cell, which changes what the export marks publishable
    this.resume(l)
    this.kick(l)
  }

  cancel(buildId: string): void {
    const l = this.need(buildId)
    l.halted = 'cancelled'
    for (const id of [...l.running.keys()]) this.stopJob(l, id)
    this.kick(l)
  }

  /** Publish an event that did not come from a job (client task results, for example). */
  publish(buildId: string, body: BuildEventBody): void {
    this.emit(this.need(buildId), body)
  }

  // ---- scheduling ------------------------------------------------------------------------------------------

  private wrap(build: Build): Live {
    return {
      build,
      budget: new Budget(build.capUsd, !!build.config.params.acceptUnknownCost, build.cost),
      running: new Map(),
      gen: 0,
      halted: build.status === 'cancelled' ? 'cancelled' : build.status === 'stopped_budget' ? 'budget' : null,
      idle: [],
      subs: new Set(),
      writes: Promise.resolve(),
      ticking: false,
      again: false,
      rows: new Map(),
      reasons: new Map(),
      calls: 0,
    }
  }

  private need(id: string): Live {
    const l = this.live.get(id)
    if (!l) throw new Error(`no build ${id}`)
    return l
  }

  private node(l: Live, nodeId: string): NodeState {
    const n = l.build.nodes[nodeId]
    if (!n) throw new Error(`no node ${nodeId} in build ${l.build.id}`)
    return n
  }

  /** Abort a running job and forget it. Whatever it returns later is ignored. */
  private stopJob(l: Live, nodeId: string, announce = true): void {
    const r = l.running.get(nodeId)
    if (!r) return
    r.abort.abort()
    l.running.delete(nodeId)
    const n = l.build.nodes[nodeId]
    if (!n) return
    n.status = 'cancelled'
    if (announce) this.emit(l, { type: 'job.failed', nodeId, jobId: r.jobId, error: 'cancelled', reason: 'cancelled' })
  }

  private resume(l: Live): void {
    if (l.halted === 'cancelled') l.halted = null
  }

  private emit(l: Live, body: BuildEventBody): true {
    const e = { ...body, rev: ++l.build.rev, ts: this.d.clock.now(), buildId: l.build.id } as BuildEvent
    l.writes = l.writes.then(() => this.d.storage.events.append(l.build.id, [e])).catch(() => undefined)
    for (const s of l.subs) s(e)
    return true
  }

  private persist(l: Live): void {
    const snap = JSON.parse(JSON.stringify(l.build)) as Build
    l.writes = l.writes.then(() => this.d.storage.docs.put('builds', snap.id, snap)).catch(() => undefined)
  }

  private syncGraph(l: Live): void {
    const b = l.build
    const specs = this.d.pipeline.graph(this.reader(b))
    const sig = (xs: NodeSpec[]) => xs.map((s) => `${s.id}<${s.deps.join(',')}`).join('|')
    if (sig(specs) === sig(b.order.map((id) => b.nodes[id]))) return
    const next: Record<string, NodeState> = {}
    for (const s of specs) {
      const old = b.nodes[s.id]
      next[s.id] = old
        ? { ...old, ...s }
        : { ...s, status: 'waiting', versions: [], current: null, pinned: null, edits: {} }
    }
    for (const id of Object.keys(b.nodes)) if (!next[id]) this.stopJob(l, id, false)
    b.nodes = next
    b.order = specs.map((s) => s.id)
    this.emit(l, { type: 'graph.updated', nodes: specs })
  }

  private selection(
    build: Build,
    def: JobDef,
    edits: NodeEdits,
  ): { ref: ModelRef | null; promptVersion: string | null; promptKey: string | null } {
    const primary = def.uses[0]
    if (!primary) return { ref: null, promptVersion: null, promptKey: null }
    const base = build.config.ports[primary.port]
    const ref =
      base || edits.provider
        ? { provider: edits.provider ?? base?.provider ?? '', model: edits.model ?? base?.model ?? '' }
        : null
    const promptKey = primary.promptKey ?? null
    return {
      ref,
      promptKey,
      promptVersion: promptKey ? (edits.promptVersion ?? build.config.prompts[promptKey] ?? 'v1') : null,
    }
  }

  private keyOf(l: Live, n: NodeState): string {
    const b = l.build
    const def = this.d.pipeline.job(n.kind)
    const sel = this.selection(b, def, n.edits)
    const uses = def.uses.map((u, i) => {
      const ref = i === 0 ? sel.ref : b.config.ports[u.port]
      const ver = u.promptKey ? (i === 0 ? sel.promptVersion : (b.config.prompts[u.promptKey] ?? 'v1')) : null
      return {
        port: u.port,
        ref,
        promptKey: u.promptKey ?? null,
        version: ver,
        promptHash: u.promptKey && ver ? (this.d.prompts.get(u.promptKey, ver)?.hash ?? null) : null,
      }
    })
    const { autoRetried: _a, provider: _p, model: _m, promptVersion: _v, ...edits } = n.edits
    void _a
    void _p
    void _m
    void _v
    const params = def.uses.length
      ? { imageSize: b.config.params.imageSize, moves: b.config.params.moves, fake: b.config.params.fake ?? null }
      : null
    return hashOf({ kind: n.kind, input: def.key(this.reader(b), n), uses, edits, params })
  }

  private kick(l: Live): void {
    if (l.ticking) {
      l.again = true
      return
    }
    l.ticking = true
    try {
      do {
        l.again = false
        this.tick(l)
      } while (l.again)
    } finally {
      l.ticking = false
    }
  }

  private setStatus(l: Live, n: NodeState, s: NodeStatus): void {
    if (n.status === s) return
    n.status = s
    this.emit(l, { type: 'node.status', nodeId: n.id, status: s })
  }

  private inScope(b: Build, n: NodeState): boolean {
    const sc = b.scope
    if (!sc) return true
    if (n.kind === 'export' && sc.noExport) return false
    if (sc.moveIds && n.moveId && !sc.moveIds.includes(n.moveId)) return false
    return true
  }

  private tick(l: Live): void {
    const b = l.build
    this.syncGraph(l)
    const r = this.reader(b)
    const dead = new Set<string>()
    for (const id of b.order) {
      const n = b.nodes[id]
      if (l.running.has(id)) continue
      if (n.pinned != null) {
        this.setStatus(l, n, 'done')
        continue
      }
      if (!this.inScope(b, n)) {
        this.setStatus(l, n, 'skipped')
        dead.add(id)
        continue
      }
      const ready = n.deps.every((d) => r.hash(d) !== undefined)
      if (!ready) {
        if (n.deps.some((d) => dead.has(d))) dead.add(id)
        this.setStatus(l, n, n.current != null ? 'stale' : 'waiting')
        continue
      }
      const key = this.keyOf(l, n)
      const cur = n.current != null ? n.versions.find((v) => v.n === n.current) : undefined
      if (cur && cur.key === key) {
        this.setStatus(l, n, 'done')
        continue
      }
      if (n.failedKey === key) {
        this.setStatus(l, n, 'failed')
        dead.add(id)
        continue
      }
      if (l.halted) {
        dead.add(id)
        if (n.status !== 'failed' && n.status !== 'cancelled')
          this.setStatus(l, n, n.current != null ? 'stale' : 'waiting')
        continue
      }
      const hit = n.versions.find((v) => v.key === key)
      if (hit) {
        n.current = hit.n
        n.status = 'done'
        n.error = undefined
        this.emit(l, { type: 'node.current', nodeId: id, version: hit.n })
        l.again = true
        continue
      }
      const reason = l.reasons.get(id) ?? (cur ? 'upstream' : 'initial')
      l.reasons.delete(id)
      this.launch(l, n, key, reason)
    }
    if (l.running.size || l.again || l.calls) {
      this.setBuildStatus(l, 'running')
      return
    }
    const nodes = b.order.map((id) => b.nodes[id])
    const failed = nodes.find((n) => n.status === 'failed')
    const status: BuildStatus =
      l.halted === 'budget' ? 'stopped_budget' : l.halted === 'cancelled' ? 'cancelled' : failed ? 'failed' : 'done'
    this.setBuildStatus(l, status, failed?.error)
    this.persist(l)
    const waiters = l.idle
    l.idle = []
    for (const w of waiters) w()
  }

  private setBuildStatus(l: Live, s: BuildStatus, detail?: string): void {
    if (l.build.status === s) return
    l.build.status = s
    this.emit(l, { type: 'build.status', status: s, detail })
  }

  private launch(l: Live, n: NodeState, key: string, reason: VersionReason): void {
    const b = l.build
    const def = this.d.pipeline.job(n.kind)
    const jobId = this.newId('j')
    const abort = new Abort()
    const gen = ++l.gen
    l.running.set(n.id, { jobId, abort, gen })
    n.status = 'queued'
    n.error = undefined
    this.emit(l, { type: 'job.queued', nodeId: n.id, jobId, reason })
    const sel = this.selection(b, def, n.edits)
    const edits = { ...n.edits }
    const previous = n.current != null ? n.versions.find((v) => v.n === n.current) : undefined
    const t0 = this.d.clock.now()
    let cost: number | null = 0
    const addCost = (c: number | null) => {
      cost = cost == null || c == null ? null : cost + c
    }

    const run = async (): Promise<{ output: unknown; cached: boolean }> => {
      if (b.useCache) {
        const c = await this.d.storage.docs.get<{ output: unknown }>('cache', key)
        if (c) return { output: c.output, cached: true }
      }
      n.status = 'running'
      this.emit(l, {
        type: 'job.started',
        nodeId: n.id,
        jobId,
        provider: sel.ref?.provider,
        model: sel.ref?.model,
        promptVersion: sel.promptVersion ?? undefined,
      })
      const ctx = this.ctx(l, n, def, { jobId, abort, edits, previous, sel, addCost })
      const output = await def.run(ctx)
      ctx.progress({}) // flush buffered text
      return { output, cached: false }
    }

    run().then(
      ({ output, cached }) => {
        if (l.running.get(n.id)?.gen !== gen) return
        l.running.delete(n.id)
        const v: NodeVersion = {
          n: n.versions.length + 1,
          key,
          hash: hashOf(output),
          output,
          provider: sel.ref?.provider,
          model: sel.ref?.model,
          promptVersion: sel.promptVersion ?? undefined,
          edits,
          reason,
          cached,
          createdAt: this.d.clock.now(),
          durationMs: this.d.clock.now() - t0,
          costUsd: cached ? 0 : cost,
        }
        n.versions.push(v)
        n.current = v.n
        n.status = 'done'
        n.failedKey = undefined
        if (!cached)
          l.writes = l.writes.then(() => this.d.storage.docs.put('cache', key, { output })).catch(() => undefined)
        this.emit(l, { type: 'job.done', nodeId: n.id, jobId, version: v })
        for (const f of def.after?.(output, this.reader(b), n) ?? []) {
          const t = b.nodes[f.nodeId]
          if (!t || t.pinned != null) continue
          t.edits = f.edits(t.edits)
          t.failedKey = undefined
          l.reasons.set(t.id, f.reason)
          this.emit(l, { type: 'node.edited', nodeId: t.id, edits: t.edits })
        }
        this.kick(l)
      },
      (err: unknown) => {
        if (l.running.get(n.id)?.gen !== gen) return
        l.running.delete(n.id)
        this.fail(l, n, jobId, key, err)
      },
    )
  }

  private fail(l: Live, n: NodeState, jobId: string, key: string, err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err)
    const reason =
      err instanceof BudgetExceededError
        ? 'budget'
        : err instanceof UnknownCostError
          ? 'unknown_cost'
          : err instanceof CancelledError || l.halted === 'cancelled'
            ? 'cancelled'
            : 'error'
    n.status = reason === 'cancelled' ? 'cancelled' : 'failed'
    n.error = msg
    n.failedKey = key
    this.emit(l, { type: 'job.failed', nodeId: n.id, jobId, error: msg, reason })
    if (reason === 'budget') {
      l.halted = 'budget'
      for (const id of [...l.running.keys()]) this.stopJob(l, id)
    }
    this.kick(l)
  }

  // ---- the context a job runs with ---------------------------------------------------------------------------

  private ctx(
    l: Live,
    n: NodeState,
    def: JobDef,
    x: {
      jobId: string
      abort: Abort
      edits: NodeEdits
      previous: NodeVersion | undefined
      sel: { ref: ModelRef | null; promptVersion: string | null; promptKey: string | null }
      addCost: (c: number | null) => void
    },
  ): JobCtx {
    const b = l.build
    const r = this.reader(b)
    const { jobId, abort, edits, sel } = x
    let buf = ''
    const flush = () => {
      if (!buf) return
      this.emit(l, { type: 'job.progress', nodeId: n.id, jobId, text: buf })
      buf = ''
    }
    const model = (port: PortName): ModelRef | null => (def.uses[0]?.port === port ? sel.ref : b.config.ports[port])
    const versionOf = (key: string) => (key === sel.promptKey ? sel.promptVersion! : (b.config.prompts[key] ?? 'v1'))

    const metered = async <T extends { usage: Usage | null; costUsd?: number | null }>(
      port: PortKind,
      ref: ModelRef | null,
      o: CallOpts,
      promptVersion: string | null,
      fn: (a: ProviderAdapter, firstByte: () => void) => Promise<T>,
    ): Promise<T & { ledgerId: string }> => {
      if (abort.aborted) throw new CancelledError()
      if (!ref) throw new ProviderUnavailableError(`no ${port} model configured`)
      const a = this.d.providers.get(ref.provider)
      if (!a) throw new ProviderUnavailableError(`unknown provider ${ref.provider}`)
      const av = a.availability()
      if (!av.available)
        throw new ProviderUnavailableError(`${a.label} is not available: ${av.reason ?? 'not configured'}`)
      const info = modelInfo(a, ref.model, port)
      const est = estimateOf(info?.price, o.guess ?? { inputTokens: 1500, outputTokens: 800, images: 1 })
      const res = l.budget.reserve(a.id, est) // throws when the cap would be crossed: the call is never sent
      const row: LedgerRow = {
        id: this.newId('l'),
        buildId: b.id,
        nodeId: n.id,
        jobId,
        port,
        provider: a.id,
        model: ref.model,
        promptVersion,
        purpose: o.purpose,
        moveId: o.moveId ?? n.moveId,
        frame: o.frame,
        status: 'intent',
        units: null,
        estUsd: est,
        costUsd: null,
        fake: a.kind === 'fake',
        queuedAt: this.d.clock.now(),
        startedAt: null,
        firstByteAt: null,
        doneAt: null,
      }
      // intent is written before the call, as v1's GenerationAttemptLedger did
      this.emit(l, { type: 'ledger.row', row: { ...row } })
      this.emit(l, { type: 'cost.update', cost: structuredCopy(l.budget.state) })
      const limit = b.config.params.concurrency?.[a.id] ?? a.rateLimit.concurrency
      const release = await this.limiter.acquire(a.id, limit)
      l.calls++
      try {
        if (abort.aborted) throw new CancelledError()
        row.startedAt = this.d.clock.now()
        const out = await fn(a, () => {
          row.firstByteAt ??= this.d.clock.now()
        })
        row.doneAt = this.d.clock.now()
        row.firstByteAt ??= row.doneAt
        row.units = out.usage
        row.costUsd = out.costUsd !== undefined ? out.costUsd : costOf(info?.price, out.usage)
        row.status = 'ok'
        l.budget.settle(res, row.costUsd)
        x.addCost(row.costUsd)
        return { ...out, ledgerId: row.id }
      } catch (err) {
        row.doneAt = this.d.clock.now()
        row.status = 'error'
        row.error = err instanceof Error ? err.message : String(err)
        l.budget.release(res)
        throw err
      } finally {
        release()
        l.rows.set(row.id, { ...row })
        this.emit(l, { type: 'ledger.row', row: { ...row } })
        this.emit(l, { type: 'cost.update', cost: structuredCopy(l.budget.state) })
        // a call that outlived its job (the job was stopped) still has to be counted before the build reads as idle
        if (--l.calls === 0) this.kick(l)
      }
    }

    const alive = () => !abort.aborted

    return {
      build: b,
      node: n,
      jobId,
      edits,
      previous: x.previous,
      clock: this.d.clock,
      signal: abort,
      blobs: this.d.storage.blobs,
      out: <T>(id: string): T => {
        const v = r.out<T>(id)
        if (v === undefined) throw new Error(`${n.id}: input ${id} is not ready`)
        return v
      },
      model,
      prompt: (key, vars) => {
        const version = versionOf(key)
        const file = this.d.prompts.get(key, version)
        if (!file) throw new Error(`no prompt ${key}/${version}`)
        let text = key === sel.promptKey && edits.promptOverride ? edits.promptOverride : file.text
        text = renderPrompt(text, vars)
        if (key === sel.promptKey && edits.note) text += `\n\nExtra direction: ${edits.note}`
        return { text, version }
      },
      text: (port, req, o) => {
        const ref = model(port)
        return metered('text', ref, o, sel.promptKey ? versionOf(sel.promptKey) : null, (a, fb) => {
          if (!a.text) throw new ProviderUnavailableError(`${a.label} has no text port`)
          return a.text.generate(
            {
              ...req,
              model: ref!.model,
              signal: abort,
              meta: { buildId: b.id, nodeId: n.id, seed: b.brief.seed, ...req.meta },
            },
            (d) => {
              fb()
              o.onDelta?.(d)
            },
          )
        })
      },
      image: (req, o) => {
        const ref = model('image')
        return metered(
          'image',
          ref,
          { ...o, guess: o.guess ?? { images: 1 } },
          sel.promptKey ? versionOf(sel.promptKey) : null,
          (a) => {
            if (!a.image) throw new ProviderUnavailableError(`${a.label} has no image port`)
            return a.image.generate({
              ...req,
              model: ref!.model,
              signal: abort,
              meta: { buildId: b.id, nodeId: n.id, seed: b.brief.seed, ...req.meta },
            })
          },
        )
      },
      vision: (req, o) => {
        const ref = model('vision')
        return metered(
          'vision',
          ref,
          { ...o, guess: o.guess ?? { inputTokens: 900, outputTokens: 60 } },
          b.config.prompts.judge ?? 'v1',
          (a) => {
            if (!a.vision) throw new ProviderUnavailableError(`${a.label} has no vision port`)
            return a.vision.ask({
              ...req,
              model: ref!.model,
              signal: abort,
              meta: { buildId: b.id, nodeId: n.id, seed: b.brief.seed, ...req.meta },
            })
          },
        )
      },
      progress: (p) => {
        if (!alive()) return
        if (p.text) {
          buf += p.text
          if (buf.length < TEXT_FLUSH && p.note === undefined && p.total === undefined) return
        }
        flush()
        if (p.note !== undefined || p.total !== undefined)
          this.emit(l, { type: 'job.progress', nodeId: n.id, jobId, note: p.note, done: p.done, total: p.total })
      },
      artifact: (a) =>
        alive() &&
        this.emit(l, {
          type: 'job.artifact',
          nodeId: n.id,
          jobId,
          role: a.role,
          index: a.index,
          hash: a.hash,
          width: a.width,
          height: a.height,
          mime: a.mime ?? 'image/png',
        }),
      check: (moveId, frame, result) =>
        alive() && this.emit(l, { type: 'qa.check', nodeId: n.id, jobId, moveId, frame, result }),
      cell: (moveId, frame, c) =>
        alive() && this.emit(l, { type: 'qa.cell', nodeId: n.id, jobId, moveId, frame, ...c }),
      scoreLedger: (ledgerId, score) => {
        const row = l.rows.get(ledgerId)
        if (!row || row.qaScore === score) return
        row.qaScore = score
        this.emit(l, { type: 'ledger.row', row: { ...row } })
      },
      cache: {
        get: async <T>(key: string) =>
          b.useCache ? ((await this.d.storage.docs.get<{ v: T }>('cache', `x:${key}`))?.v ?? undefined) : undefined,
        set: async <T>(key: string, v: T) => {
          await this.d.storage.docs.put('cache', `x:${key}`, { v })
        },
      },
    }
  }
}

const structuredCopy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
