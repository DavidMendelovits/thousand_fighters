// The job graph on a toy pipeline: four small jobs and a stub provider that counts its calls.
//   a (brief, no model)  ->  b (concept, one call)  ->  c (bodyPlan, one call)
//   a                    ->  d (moveset, `fan` calls at once)
import { describe, expect, it } from 'vitest'
import { Budget } from '../core/budget'
import { Engine, type JobDef, type Pipeline } from '../core/engine'
import { Limiter } from '../core/limiter'
import { BudgetExceededError, UnknownCostError, type Price, type ProviderAdapter } from '../core/ports'
import { promptRegistry } from '../core/prompts'
import type { BuildEvent, JobKind, NodeSpec, RunConfig } from '../core/types'
import { reduceAll } from '../core/view'
import { registryOf } from '../providers/registry'
import { memoryStorage, realClock } from '../runtime/storage'

type Stub = ProviderAdapter & { calls: string[]; inFlight: number; peak: number; salt: string; delayMs: number }

function stubProvider(o: { price?: Price; concurrency?: number } = {}): Stub {
  const s: Stub = {
    id: 'stub',
    label: 'Stub',
    kind: 'fake',
    env: [],
    capabilities: { text: { streaming: false, json: false } },
    models: [{ id: 'm', port: 'text', price: o.price === undefined ? { kind: 'image', perImage: 1 } : o.price }],
    rateLimit: { concurrency: o.concurrency ?? 4 },
    availability: () => ({ available: true }),
    calls: [],
    inFlight: 0,
    peak: 0,
    salt: '',
    delayMs: 0,
    text: {
      async generate(req) {
        s.calls.push(req.prompt)
        s.inFlight++
        s.peak = Math.max(s.peak, s.inFlight)
        await new Promise((r) => setTimeout(r, s.delayMs))
        s.inFlight--
        return { text: `<${req.prompt}${s.salt}>`, usage: { inputTokens: 1, outputTokens: 1 } }
      },
    },
  }
  return s
}

const SPECS: NodeSpec[] = [
  { id: 'a', kind: 'brief', deps: [], label: 'A' },
  { id: 'b', kind: 'concept', deps: ['a'], label: 'B' },
  { id: 'c', kind: 'bodyPlan', deps: ['b'], label: 'C' },
  { id: 'd', kind: 'moveset', deps: ['a'], label: 'D' },
]

function toyPipeline(o: { fan?: number; sequential?: boolean } = {}): Pipeline {
  const fan = o.fan ?? 1
  const jobs: Partial<Record<JobKind, JobDef>> = {
    brief: {
      kind: 'brief',
      uses: [],
      key: (b) => ({ brief: b.build.brief }),
      run: async (ctx) => ctx.build.brief.text,
    },
    concept: {
      kind: 'concept',
      uses: [{ port: 'text' }],
      key: (b) => ({ a: b.hash('a') }),
      run: async (ctx) => (await ctx.text('text', { prompt: `b:${ctx.out<string>('a')}` }, { purpose: 'b' })).text,
    },
    bodyPlan: {
      kind: 'bodyPlan',
      uses: [{ port: 'text' }],
      key: (b) => ({ b: b.hash('b') }),
      run: async (ctx) => (await ctx.text('text', { prompt: `c:${ctx.out<string>('b')}` }, { purpose: 'c' })).text,
    },
    moveset: {
      kind: 'moveset',
      uses: [{ port: 'text' }],
      key: (b) => ({ a: b.hash('a'), fan }),
      run: async (ctx) => {
        const one = (i: number) => ctx.text('text', { prompt: `d${i}` }, { purpose: 'd' }).then((r) => r.text)
        if (!o.sequential) return Promise.all(Array.from({ length: fan }, (_, i) => one(i)))
        const out: string[] = []
        for (let i = 0; i < fan; i++) out.push(await one(i))
        return out
      },
    },
  }
  return { graph: () => SPECS, job: (k) => jobs[k]! }
}

const CONFIG: RunConfig = {
  id: 'toy',
  label: 'toy',
  description: '',
  fake: true,
  ports: {
    text: { provider: 'stub', model: 'm' },
    image: { provider: 'stub', model: 'm' },
    vision: null,
    review: null,
  },
  prompts: {},
  params: { imageSize: 64, moves: 1 },
}

function setup(o: { price?: Price; concurrency?: number; fan?: number; sequential?: boolean } = {}) {
  const stub = stubProvider(o)
  const storage = memoryStorage()
  const limiter = new Limiter()
  const engine = new Engine({
    storage,
    pipeline: toyPipeline(o),
    providers: registryOf([stub]),
    prompts: promptRegistry([]),
    clock: realClock,
    limiter,
  })
  const run = async (x: { text?: string; capUsd?: number | null; useCache?: boolean; config?: RunConfig } = {}) => {
    const b = await engine.createBuild({
      brief: { text: x.text ?? 'x', seed: 1 },
      config: x.config ?? CONFIG,
      capUsd: x.capUsd,
      useCache: x.useCache,
    })
    await engine.whenIdle(b.id)
    return b
  }
  const view = async (id: string) => {
    await engine.flushed(id)
    return reduceAll(id, await storage.events.after<BuildEvent>(id, 0))
  }
  return { stub, storage, limiter, engine, run, view }
}

const versions = (b: { nodes: Record<string, { versions: unknown[] }> }) =>
  Object.fromEntries(Object.entries(b.nodes).map(([id, n]) => [id, n.versions.length]))

describe('job graph', () => {
  it('runs every node once and numbers its events without gaps', async () => {
    const t = setup()
    const b = await t.run()
    expect(b.status).toBe('done')
    expect(versions(b)).toEqual({ a: 1, b: 1, c: 1, d: 1 })
    expect(b.nodes.c.versions[0].output).toBe('<c:<b:x>>')
    expect(t.stub.calls.sort()).toEqual(['b:x', 'c:<b:x>', 'd0'])
    await t.engine.flushed(b.id)
    const events = await t.storage.events.after<BuildEvent>(b.id, 0)
    expect(events.map((e) => e.rev)).toEqual(events.map((_, i) => i + 1))
    expect(events[0].type).toBe('build.created')
  })

  it('answers a second identical build from the cache without calling the provider', async () => {
    const t = setup()
    await t.run()
    const before = t.stub.calls.length
    const b2 = await t.run()
    expect(t.stub.calls.length).toBe(before)
    expect(b2.status).toBe('done')
    for (const id of ['b', 'c', 'd']) expect(b2.nodes[id].versions[0].cached).toBe(true)
    expect(b2.cost.spentUsd).toBe(0)
    // a different input misses the cache
    await t.run({ text: 'y' })
    expect(t.stub.calls.length).toBe(before + 3)
    // and useCache: false always calls
    await t.run({ useCache: false })
    expect(t.stub.calls.length).toBe(before + 6)
  })

  it('reruns only the edited node and what depends on it', async () => {
    const t = setup()
    const b = await t.run()
    t.stub.calls.length = 0
    t.stub.salt = '!'
    t.engine.rerun(b.id, 'b', { force: true })
    await t.engine.whenIdle(b.id)
    expect(versions(b)).toEqual({ a: 1, b: 2, c: 2, d: 1 })
    expect(t.stub.calls).toEqual(['b:x', 'c:<b:x!>'])
    expect(b.nodes.c.versions[1].reason).toBe('upstream')
    expect(b.nodes.b.versions[1].reason).toBe('rerun')
  })

  it('leaves downstream alone when a rerun produces the same output', async () => {
    const t = setup()
    const b = await t.run()
    t.stub.calls.length = 0
    t.engine.rerun(b.id, 'b', { force: true })
    await t.engine.whenIdle(b.id)
    expect(b.nodes.b.versions.length).toBe(2)
    expect(b.nodes.c.versions.length).toBe(1)
    expect(t.stub.calls).toEqual(['b:x'])
  })

  it('keeps history, and a pin decides what downstream reads', async () => {
    const t = setup()
    const b = await t.run()
    t.stub.salt = '!'
    t.engine.rerun(b.id, 'b', { force: true })
    await t.engine.whenIdle(b.id)
    expect(b.nodes.b.versions.map((v) => v.output)).toEqual(['<b:x>', '<b:x!>'])
    expect(b.nodes.c.versions.at(-1)!.output).toBe('<c:<b:x!>!>')

    t.stub.calls.length = 0
    t.engine.pin(b.id, 'b', 1)
    await t.engine.whenIdle(b.id)
    expect(b.nodes.b.pinned).toBe(1)
    const c = b.nodes.c
    expect(c.versions.find((v) => v.n === c.current)!.output).toBe('<c:<b:x>>')
    expect(t.stub.calls).toEqual([]) // c went back to a result it already had

    const v = await t.view(b.id)
    expect(v.nodes.b.pinned).toBe(1)
    expect(v.nodes.b.versions.length).toBe(2)
    expect(() => t.engine.pin(b.id, 'b', 9)).toThrow(/no version 9/)

    // rerunning a pinned node unpins it
    t.engine.rerun(b.id, 'b', { force: true })
    await t.engine.whenIdle(b.id)
    expect(b.nodes.b.pinned).toBe(null)
    expect(b.nodes.b.versions.length).toBe(3)
  })

  it('never runs more calls at once than the provider allows', async () => {
    const t = setup({ fan: 12, concurrency: 3 })
    t.stub.delayMs = 5
    const b = await t.run()
    expect(b.status).toBe('done')
    expect(t.stub.peak).toBe(3)
    expect(t.limiter.peak.get('stub')).toBe(3)
    // a config can lower it
    const t2 = setup({ fan: 6, concurrency: 3 })
    t2.stub.delayMs = 5
    await t2.run({ config: { ...CONFIG, params: { ...CONFIG.params, concurrency: { stub: 1 } } } })
    expect(t2.stub.peak).toBe(1)
  })

  it('cancels a running build', async () => {
    const t = setup({ fan: 4 })
    t.stub.delayMs = 50
    const b = await t.engine.createBuild({ brief: { text: 'x', seed: 1 }, config: CONFIG })
    await new Promise((r) => setTimeout(r, 10))
    t.engine.cancel(b.id)
    await t.engine.whenIdle(b.id)
    expect(b.status).toBe('cancelled')
  })
})

describe('budget', () => {
  it('reserves before a call and refuses one that would cross the cap', () => {
    const b = new Budget(1, false)
    const r1 = b.reserve('p', 0.6)
    expect(b.state.reservedUsd).toBeCloseTo(0.6)
    expect(() => b.reserve('p', 0.6)).toThrow(BudgetExceededError)
    b.settle(r1, 0.5)
    expect(b.state.spentUsd).toBeCloseTo(0.5)
    expect(b.state.reservedUsd).toBe(0)
    const r2 = b.reserve('p', 0.5)
    b.release(r2)
    expect(b.remainingUsd).toBeCloseTo(0.5)
  })

  it('treats an unknown price as unknown, never as zero', () => {
    expect(() => new Budget(5, false).reserve('p', null)).toThrow(UnknownCostError)
    const b = new Budget(5, true)
    b.settle(b.reserve('p', null), null)
    expect(b.state.unknownCalls).toBe(1)
    expect(b.state.spentUsd).toBe(0)
    // no cap: unknown prices run, and are still counted as unknown
    const free = new Budget(null, false)
    free.settle(free.reserve('p', null), null)
    expect(free.state.unknownCalls).toBe(1)
  })

  it('stops a build hard at the cap: the call that would cross it is never sent', async () => {
    // b and c cost $1 each, then d wants 4 more calls one after another
    const t = setup({ fan: 4, sequential: true })
    const b = await t.run({ capUsd: 3.5 })
    expect(b.status).toBe('stopped_budget')
    expect(t.stub.calls.length).toBe(3)
    expect(b.cost.spentUsd).toBe(3)
    expect(b.cost.spentUsd).toBeLessThanOrEqual(3.5)
    const v = await t.view(b.id)
    expect(v.ledger.filter((r) => r.status === 'ok').length).toBe(3)
    expect(Object.values(v.nodes).some((n) => n.failReason === 'budget')).toBe(true)
  })

  it('counts calls in flight against the cap', async () => {
    // d fires 6 calls at once with $2.50 left after nothing else has settled
    const t = setup({ fan: 6, concurrency: 6 })
    t.stub.delayMs = 10
    const b = await t.run({ capUsd: 2.5 })
    expect(b.status).toBe('stopped_budget')
    expect(t.stub.calls.length).toBeLessThanOrEqual(2)
    expect(b.cost.spentUsd).toBeLessThanOrEqual(2.5)
  })

  it('refuses a model with no listed price under a cap, unless the config accepts unknown cost', async () => {
    const t = setup({ price: null })
    const b = await t.run({ capUsd: 5 })
    expect(t.stub.calls.length).toBe(0)
    expect(b.nodes.b.status).toBe('failed')
    expect((await t.view(b.id)).nodes.b.failReason).toBe('unknown_cost')

    const t2 = setup({ price: null })
    const b2 = await t2.run({ capUsd: 5, config: { ...CONFIG, params: { ...CONFIG.params, acceptUnknownCost: true } } })
    expect(b2.status).toBe('done')
    expect(b2.cost.unknownCalls).toBe(3)
    expect(b2.cost.spentUsd).toBe(0)
    const v2 = await t2.view(b2.id)
    expect(v2.ledger.every((r) => r.costUsd === null)).toBe(true)
  })
})
