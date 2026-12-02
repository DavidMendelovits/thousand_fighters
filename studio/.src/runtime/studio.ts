// The studio service: everything the server, the in-browser runner and the CLI can do, behind one object.
import { ARCHETYPES, BUILTIN_CONFIGS, SAMPLE_BRIEFS } from '../core/configs'
import { Engine } from '../core/engine'
import { compare, estimateBuild, metricsOf, type Estimate, type MetricRow, type RunMetrics } from '../core/metrics'
import type { SimResult } from '../core/moveset-score'
import type { Clock, StoragePort } from '../core/ports'
import type { PromptRegistry } from '../core/prompts'
import { CANVAS, type BodyPlan, type Brief, type Concept, type Moveset } from '../core/schema'
import type { Build, BuildEvent, BuildStatus, RunConfig } from '../core/types'
import { effectiveVersion, reduceAll, type BuildView } from '../core/view'
import { CHECK_INFO, createPipeline, type ExportOut } from '../jobs/pipeline'
import type { Env, FetchLike } from '../providers/http'
import { ENV_VARS, createRegistry } from '../providers/registry'
import { Broker, type PendingTask } from './broker'
import { COMMANDS, CommandError, toolList, type CommandName, type ToolInfo } from './commands'

export type StudioDeps = {
  storage: StoragePort
  clock: Clock
  prompts: PromptRegistry
  env?: Env
  fetch?: FetchLike
  mode: 'server' | 'browser' | 'cli'
  /** false: fake and browser providers only (the in-browser runner) */
  remote?: boolean
  sim?: (x: { concept: Concept; body: BodyPlan; moveset: Moveset }) => Promise<SimResult>
  storageKind?: string
}

export type BuildSummary = {
  id: string
  createdAt: number
  status: BuildStatus
  configId: string
  fake: boolean
  brief: string
  name: string | null
  experimentId: string | null
  spentUsd: number
  unknownCalls: number
  capUsd: number | null
}
export type Experiment = {
  id: string
  name: string
  createdAt: number
  brief: Brief
  configIds: string[]
  repeats: number
  capUsd: number | null
  baseBuildId: string | null
  moveIds: string[] | null
  runs: { configId: string; buildId: string; repeat: number }[]
}
export type ExperimentResult = {
  experiment: Experiment
  status: 'running' | 'done'
  columns: {
    configId: string
    label: string
    fake: boolean
    runs: RunMetrics[]
    buildIds: string[]
    estimate: Estimate
  }[]
  rows: MetricRow[]
}
export type Meta = {
  mode: StudioDeps['mode']
  storage: string
  allowReal: boolean
  configs: RunConfig[]
  providers: {
    id: string
    label: string
    kind: string
    available: boolean
    reason?: string
    env: string[]
    concurrency: number
    ports: string[]
    models: { id: string; port: string; label?: string; price: unknown; priceSource?: string; maxRefs?: number }[]
  }[]
  prompts: { key: string; version: string; hash: string; text: string }[]
  checks: { id: string; label: string; cost: string; threshold: number; about: string }[]
  archetypes: typeof ARCHETYPES
  sampleBriefs: string[]
  canvas: typeof CANVAS
  env: { name: string; used: string; secret: boolean; set: boolean }[]
  notes: string[]
}
export type ExportBundle = { buildId: string; ready: boolean; export: ExportOut | null; fighter: unknown }

const summary = (b: Build): BuildSummary => ({
  id: b.id,
  createdAt: b.createdAt,
  status: b.status,
  configId: b.config.id,
  fake: b.config.fake,
  brief: b.brief.text.slice(0, 140),
  name:
    ((b.nodes.concept && effectiveVersion(b.nodes.concept)?.output) as { concept?: Concept } | undefined)?.concept
      ?.name ?? null,
  experimentId: b.experimentId,
  spentUsd: b.cost.spentUsd,
  unknownCalls: b.cost.unknownCalls,
  capUsd: b.capUsd,
})

export class Studio {
  readonly engine: Engine
  readonly broker: Broker
  private providers: ReturnType<typeof createRegistry>
  private env: Env
  private seq = 0

  constructor(private d: StudioDeps) {
    this.env = d.env ?? {}
    this.broker = new Broker(d.clock, (buildId, body) => this.engine.publish(buildId, body))
    this.providers = createRegistry({
      clock: d.clock,
      env: this.env,
      fetch: d.fetch,
      broker: this.broker,
      remote: d.remote,
    })
    this.engine = new Engine({
      storage: d.storage,
      pipeline: createPipeline({ sim: d.sim }),
      providers: this.providers,
      prompts: d.prompts,
      clock: d.clock,
    })
  }

  get allowReal(): boolean {
    return this.env.STUDIO_ALLOW_REAL === '1'
  }
  private id(prefix: string): string {
    return `${prefix}_${this.d.clock.now().toString(36)}${(this.seq++).toString(36)}${Math.floor(Math.random() * 46656).toString(36)}`
  }

  // ---- reads -------------------------------------------------------------------------------------------------

  async configs(): Promise<RunConfig[]> {
    const custom = await this.d.storage.docs.list<RunConfig>('configs')
    return [...BUILTIN_CONFIGS, ...custom.filter((c) => !BUILTIN_CONFIGS.some((b) => b.id === c.id))]
  }
  private async config(id: string): Promise<RunConfig> {
    const c = (await this.configs()).find((x) => x.id === id)
    if (!c) throw new CommandError(404, `no run config ${id}`)
    return c
  }

  async meta(): Promise<Meta> {
    return {
      mode: this.d.mode,
      storage: this.d.storageKind ?? 'memory',
      allowReal: this.allowReal,
      configs: await this.configs(),
      providers: this.providers.list().map((p) => {
        const av = p.availability()
        return {
          id: p.id,
          label: p.label,
          kind: p.kind,
          available: av.available,
          reason: av.reason,
          env: p.env,
          concurrency: p.rateLimit.concurrency,
          ports: (['text', 'image', 'vision', 'embed'] as const).filter((k) => p[k]),
          models: p.models.map((m) => ({
            id: m.id,
            port: m.port,
            label: m.label,
            price: m.price,
            priceSource: m.priceSource,
            maxRefs: m.maxRefs,
          })),
        }
      }),
      prompts: this.d.prompts.list().map((p) => ({ key: p.key, version: p.version, hash: p.hash, text: p.text })),
      checks: CHECK_INFO(),
      archetypes: ARCHETYPES,
      sampleBriefs: SAMPLE_BRIEFS,
      canvas: CANVAS,
      // only whether a variable is set, never its value
      env: ENV_VARS.map((e) => ({ ...e, set: !!this.env[e.name] })),
      notes: this.providers.notes,
    }
  }

  private async live(buildId: string): Promise<Build> {
    const b = this.engine.get(buildId) ?? (await this.engine.load(buildId))
    if (!b) throw new CommandError(404, `no build ${buildId}`)
    return b
  }

  async events(buildId: string, after = 0): Promise<BuildEvent[]> {
    await this.engine.flushed(buildId)
    return this.d.storage.events.after<BuildEvent>(buildId, after)
  }

  /** Replay from `after`, then follow live. Events arrive in revision order, each exactly once. */
  async follow(buildId: string, after: number, cb: (e: BuildEvent) => void): Promise<() => void> {
    await this.live(buildId)
    let last = after
    let buffer: BuildEvent[] | null = []
    const send = (e: BuildEvent) => {
      if (e.rev > last) {
        last = e.rev
        cb(e)
      }
    }
    const off = this.engine.subscribe(buildId, (e) => (buffer ? buffer.push(e) : send(e)))
    for (const e of await this.events(buildId, after)) send(e)
    for (const e of buffer) send(e)
    buffer = null
    return off
  }

  async view(buildId: string): Promise<BuildView> {
    const events = await this.events(buildId, 0)
    if (!events.length) throw new CommandError(404, `no build ${buildId}`)
    return reduceAll(buildId, events)
  }

  async listBuilds(): Promise<BuildSummary[]> {
    const stored = await this.d.storage.docs.list<Build>('builds')
    const by = new Map(stored.map((b) => [b.id, b]))
    for (const b of this.engine.list()) by.set(b.id, b)
    return [...by.values()]
      .map(summary)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 200)
  }

  asset(hash: string) {
    return this.d.storage.blobs.get(hash)
  }

  async exportBundle(buildId: string): Promise<ExportBundle> {
    const v = await this.view(buildId)
    const node = v.nodes.export
    const out = (node && effectiveVersion(node)?.output) as ExportOut | undefined
    if (!out || node.status !== 'done') return { buildId, ready: false, export: null, fighter: null }
    const blob = await this.d.storage.blobs.get(out.build)
    return {
      buildId,
      ready: true,
      export: out,
      fighter: blob ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as unknown) : null,
    }
  }

  // ---- builds ------------------------------------------------------------------------------------------------

  private guard(c: RunConfig): void {
    if (c.fake) {
      const real = [c.ports.text, c.ports.image, c.ports.vision, c.ports.review].filter(
        (r) => r && this.providers.get(r.provider)?.kind === 'remote',
      )
      if (!real.length) return
    }
    if (this.d.mode === 'browser')
      throw new CommandError(
        403,
        `${c.id} calls real providers. The in-browser runner only runs fake configs: start the API server for real runs.`,
      )
    if (!this.allowReal)
      throw new CommandError(
        403,
        `${c.id} calls real, paid providers. Set STUDIO_ALLOW_REAL=1 on the server (and the provider keys) to allow it.`,
      )
  }

  async createBuild(o: {
    brief: Brief
    configId?: string
    config?: RunConfig
    capUsd?: number | null
    useCache?: boolean
    experimentId?: string
    scope?: Build['scope']
    imports?: Record<string, { output: unknown; hash: string }>
  }): Promise<{ buildId: string }> {
    const config = o.config ?? (await this.config(o.configId ?? 'fake-fast'))
    this.guard(config)
    for (const [key, version] of Object.entries(config.prompts))
      if (!this.d.prompts.get(key, version))
        throw new CommandError(400, `run config ${config.id} names prompt ${key}/${version}, which does not exist`)
    this.broker.timeoutMs = config.params.clientTaskTimeoutMs ?? 20000
    // real runs default to the audit's $20 cap; fake runs have no cap unless one is given
    const capUsd = o.capUsd !== undefined ? o.capUsd : config.fake ? null : 20
    const b = await this.engine.createBuild({
      id: this.id('b'),
      brief: o.brief,
      config,
      capUsd,
      useCache: o.useCache ?? true,
      experimentId: o.experimentId ?? null,
      scope: o.scope ?? null,
      imports: o.imports,
    })
    return { buildId: b.id }
  }

  // ---- experiments -------------------------------------------------------------------------------------------

  async createExperiment(o: {
    name?: string
    brief?: Brief
    configIds: string[]
    repeats?: number
    capUsd?: number | null
    baseBuildId?: string
    moveIds?: string[]
  }): Promise<{ experimentId: string; buildIds: string[] }> {
    const configs = await Promise.all(o.configIds.map((id) => this.config(id)))
    configs.forEach((c) => this.guard(c))
    let brief = o.brief,
      imports: Record<string, { output: unknown; hash: string }> | undefined,
      scope: Build['scope'] = null
    if (o.baseBuildId) {
      const base = await this.live(o.baseBuildId)
      brief ??= base.brief
      imports = {}
      for (const id of ['brief', 'concept', 'bodyPlan', 'moveset', 'movesetScore']) {
        const v = base.nodes[id] && effectiveVersion(base.nodes[id])
        if (!v) throw new CommandError(409, `the base build has no ${id} yet`)
        imports[id] = { output: v.output, hash: v.hash }
      }
      scope = { moveIds: o.moveIds?.length ? o.moveIds : undefined, noExport: true }
    }
    if (!brief) throw new CommandError(400, 'an experiment needs a brief or a base build')
    const exp: Experiment = {
      id: this.id('x'),
      name: o.name || `${configs.map((c) => c.id).join(' vs ')}`,
      createdAt: this.d.clock.now(),
      brief,
      configIds: o.configIds,
      repeats: o.repeats ?? 1,
      capUsd: o.capUsd ?? null,
      baseBuildId: o.baseBuildId ?? null,
      moveIds: o.moveIds?.length ? o.moveIds : null,
      runs: [],
    }
    for (const c of configs)
      for (let r = 0; r < exp.repeats; r++) {
        // experiments never read the cache: every config has to do its own work to be measured
        const { buildId } = await this.createBuild({
          brief: { ...brief, seed: brief.seed + r },
          config: c,
          capUsd: o.capUsd,
          useCache: false,
          experimentId: exp.id,
          scope,
          imports,
        })
        exp.runs.push({ configId: c.id, buildId, repeat: r })
      }
    await this.d.storage.docs.put('experiments', exp.id, exp)
    return { experimentId: exp.id, buildIds: exp.runs.map((r) => r.buildId) }
  }

  async experiment(id: string): Promise<ExperimentResult> {
    const exp = await this.d.storage.docs.get<Experiment>('experiments', id)
    if (!exp) throw new CommandError(404, `no experiment ${id}`)
    const all = await this.configs()
    const columns: ExperimentResult['columns'] = []
    for (const configId of exp.configIds) {
      const c = all.find((x) => x.id === configId)
      const runs = exp.runs.filter((r) => r.configId === configId)
      const metrics: RunMetrics[] = []
      for (const r of runs) metrics.push(metricsOf(await this.view(r.buildId)))
      columns.push({
        configId,
        label: c?.label ?? configId,
        fake: c?.fake ?? false,
        runs: metrics,
        buildIds: runs.map((r) => r.buildId),
        estimate: c
          ? estimateBuild(c, this.providers)
          : { usd: null, images: 0, textCalls: 0, visionCalls: 0, unknown: [], unavailable: [], fake: false },
      })
    }
    const running = columns.some((c) => c.runs.some((m) => m.status === 'running'))
    return { experiment: exp, status: running ? 'running' : 'done', columns, rows: compare(columns.map((c) => c.runs)) }
  }

  async listExperiments(): Promise<Experiment[]> {
    return (await this.d.storage.docs.list<Experiment>('experiments')).sort((a, b) => b.createdAt - a.createdAt)
  }

  /** Resolves when every build of the experiment has stopped. */
  async experimentDone(id: string): Promise<ExperimentResult> {
    const exp = await this.d.storage.docs.get<Experiment>('experiments', id)
    if (!exp) throw new CommandError(404, `no experiment ${id}`)
    await Promise.all(exp.runs.map((r) => this.engine.whenIdle(r.buildId)))
    return this.experiment(id)
  }

  // ---- the command table -------------------------------------------------------------------------------------

  tools(): ToolInfo[] {
    return toolList()
  }

  async call(name: string, raw: unknown): Promise<unknown> {
    if (!(name in COMMANDS)) throw new CommandError(404, `no tool ${name}`)
    const parsed = COMMANDS[name as CommandName].input.safeParse(raw ?? {})
    if (!parsed.success)
      throw new CommandError(
        400,
        `invalid input for ${name}: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`,
        parsed.error.issues,
      )
    const i = parsed.data as never as Record<string, never>
    try {
      return await this.run(name as CommandName, i)
    } catch (e) {
      if (e instanceof CommandError) throw e
      const m = e instanceof Error ? e.message : String(e)
      throw new CommandError(/^no (build|node)/.test(m) ? 404 : 400, m)
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- inputs were validated against the command's schema just above
  private async run(name: CommandName, i: any): Promise<unknown> {
    const e = this.engine
    switch (name) {
      case 'build.create':
        return this.createBuild(i)
      case 'build.cancel':
        await this.live(i.buildId)
        e.cancel(i.buildId)
        return { ok: true }
      case 'build.get':
        return this.view(i.buildId)
      case 'build.list':
        return { builds: await this.listBuilds() }
      case 'build.events': {
        const events = await this.events(i.buildId, i.after)
        return { events, rev: events.length ? events[events.length - 1].rev : i.after }
      }
      case 'node.rerun':
        await this.live(i.buildId)
        return e.rerun(i.buildId, i.nodeId, { edits: i.edits, force: i.force })
      case 'node.pin':
        await this.live(i.buildId)
        e.pin(i.buildId, i.nodeId, i.version)
        return { ok: true }
      case 'cell.rerun': {
        await this.live(i.buildId)
        const nodeId = `frames:${i.moveId}`
        const prev = e.get(i.buildId)?.nodes[nodeId]
        if (!prev) throw new CommandError(404, `no move ${i.moveId} in build ${i.buildId}`)
        // a manual rerun drops the stored QA feedback for those cells unless a note replaces it
        const fb = { ...(prev.edits.cellFeedback ?? {}) }
        for (const f of i.frames as number[]) {
          if (i.note) fb[String(f)] = i.note
          else delete fb[String(f)]
        }
        return e.rerun(i.buildId, nodeId, { edits: { cellFeedback: fb }, cells: i.frames })
      }
      case 'override.set':
        await this.live(i.buildId)
        e.setOverride(i.buildId, i.moveId, i.frame, i.override, i.note)
        return { ok: true }
      case 'thumb.set':
        await this.live(i.buildId)
        e.setThumb(i.buildId, i.moveId, i.frame, i.value)
        return { ok: true }
      case 'export.get':
        return this.exportBundle(i.buildId)
      case 'estimate': {
        const out: Record<string, Estimate> = {}
        for (const id of i.configIds as string[])
          out[id] = estimateBuild(await this.config(id), this.providers, { moves: i.moves })
        return { estimates: out }
      }
      case 'experiment.create':
        return this.createExperiment(i)
      case 'experiment.get':
        return this.experiment(i.experimentId)
      case 'experiment.list':
        return { experiments: await this.listExperiments() }
      case 'config.save': {
        if (BUILTIN_CONFIGS.some((c) => c.id === i.config.id))
          throw new CommandError(409, `${i.config.id} is a built-in config: save under another id`)
        await this.d.storage.docs.put('configs', i.config.id, i.config)
        return { ok: true, id: i.config.id }
      }
      case 'meta.get':
        return this.meta()
      case 'client.hello':
        this.broker.hello(i.chrome)
        return { ok: true }
      case 'client.tasks':
        return { tasks: this.broker.list() as PendingTask[] }
      case 'client.result':
        return { ok: this.broker.finish(i.taskId, i.ok, i.result, i.error) }
    }
  }
}
