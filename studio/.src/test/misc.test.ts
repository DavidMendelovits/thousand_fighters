// Metrics, the moveset scorer, export, prompts, the CLI and the in-browser runner.
import { describe, expect, it } from 'vitest'
import { parseArgs, runExp } from '../cli/exp'
import { BUILTIN_CONFIGS, PROMPT_KEYS } from '../core/configs'
import { animationJson, exportMove } from '../core/export'
import {
  averageRuns,
  compare,
  estimateBuild,
  fmtMetric,
  fmtMs,
  fmtUsd,
  metricsOf,
  type RunMetrics,
} from '../core/metrics'
import { BANDS, repairMoveset, scoreMoveset } from '../core/moveset-score'
import { parsePromptPath, promptRegistry, renderPrompt } from '../core/prompts'
import { CANVAS, Moveset, artFrameAt, artPlan, declaredScale, phases } from '../core/schema'
import type { BuildEvent, NormalizeOut, QaOut, TraceOut } from '../core/types'
import { outputOf, reduceAll } from '../core/view'
import { extractJson, parseWith } from '../jobs/parse'
import { fakeMoveset } from '../providers/fake/text'
import { createRegistry } from '../providers/registry'
import { COMMANDS, toolList } from '../runtime/commands'
import { memoryStorage, realClock } from '../runtime/storage'
import { Studio } from '../runtime/studio'
import { ApiError, WorkerClient, type WorkerReply, type WorkerRequest } from '../web/client'
import { createWorkerHost } from '../web/workerHost'
import { fastConfig, movesOf, prompts, runBuild, testStudio } from './helpers'

const good = () => fakeMoveset({ plan: 'biped', moves: 8, seed: 1, referenceHeight: 110 })

describe('moveset scorer', () => {
  it('scores a sound moveset high and finds routes in it', () => {
    const s = scoreMoveset(good())
    expect(s.overall).toBeGreaterThan(0.75)
    expect(s.stats.routesFound).toBeGreaterThan(0)
    expect(s.stats.bestComboDamage).toBeGreaterThan(0)
    expect(s.findings.filter((f) => f.severity === 'error')).toEqual([])
    for (const v of Object.values(s.parts)) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })

  it('scores the lopsided fake moveset lower than the sound one', () => {
    const b = scoreMoveset(fakeMoveset({ plan: 'biped', moves: 8, seed: 1, referenceHeight: 110, flavor: 'b' }))
    expect(b.overall).toBeLessThan(scoreMoveset(good()).overall)
    expect(b.findings.length).toBeGreaterThan(0)
  })

  it('flags frame data outside the band for its role', () => {
    const ms = good()
    const jab = ms.moves.find((m) => m.role === 'starter')!
    jab.hit!.damage = 300
    const s = scoreMoveset(ms)
    const f = s.findings.find((x) => x.moveId === jab.id && x.area === 'bands')
    expect(f?.text).toMatch(/damage 300 is outside the starter band/)
    expect(s.parts.bands).toBeLessThan(scoreMoveset(good()).parts.bands)
    expect(BANDS.starter.damage[1]).toBeLessThan(300)
  })

  it('scores a moveset with no cancel routes low on routes', () => {
    const ms = good()
    ms.routes.edges = []
    for (const m of ms.moves) m.cancels = []
    const s = scoreMoveset(ms)
    expect(s.parts.routes).toBeLessThan(0.5)
    expect(s.findings.some((f) => f.area === 'routes')).toBe(true)
  })

  it('reports an attack with no hit data as an error', () => {
    const ms = good()
    const m = ms.moves.find((x) => x.role === 'ender') ?? ms.moves[1]
    m.hitboxes = []
    m.hit = undefined
    expect(scoreMoveset(ms).findings.some((f) => f.severity === 'error' && f.moveId === m.id)).toBe(true)
  })

  it('repairs what needs no model: duplicate ids, routes to missing moves, windows past the end', () => {
    const ms = good()
    ms.moves.push({ ...ms.moves[0] })
    ms.routes.edges.push({
      from: ms.moves[0].id,
      to: 'no-such-move',
      input: { button: 'light', direction: 'neutral' },
      window: [0, 5],
      on: 'hit',
    })
    ms.moves[1].hitboxes[0].to = 999
    const r = repairMoveset(ms)
    expect(r.moveset.moves.length).toBe(ms.moves.length - 1)
    expect(r.moveset.routes.edges.some((e) => e.to === 'no-such-move')).toBe(false)
    expect(r.moveset.moves[1].hitboxes[0].to).toBe(r.moveset.moves[1].frames - 1)
    expect(r.notes.length).toBe(2)
    expect(Moveset.safeParse(r.moveset).success).toBe(true)
  })
})

describe('frame plan', () => {
  it('derives startup, active and recovery from the hitbox window', () => {
    expect(
      phases({ frames: 20, hitboxes: [{ from: 5, to: 7, region: 'forward', rect: { x0: 0, y0: 0, x1: 1, y1: 1 } }] }),
    ).toEqual({ startup: 5, active: 3, recovery: 12, hasHit: true })
    expect(phases({ frames: 20, hitboxes: [] })).toEqual({ startup: 20, active: 0, recovery: 0, hasHit: false })
  })

  it('always draws the active window and maps every tick to a drawn frame', () => {
    for (const m of good().moves) {
      const plan = artPlan(m)
      expect(plan.length).toBe(m.artFrames)
      expect(plan[0].tick).toBe(0)
      if (m.hit) expect(plan.some((f) => f.phase === 'active')).toBe(true)
      for (let i = 1; i < plan.length; i++) expect(plan[i].tick).toBeGreaterThanOrEqual(plan[i - 1].tick)
      for (let t = 0; t < m.frames; t++) expect(artFrameAt(plan, t)).toBeLessThan(m.artFrames)
      expect(artFrameAt(plan, m.frames - 1)).toBe(m.artFrames - 1)
    }
    expect(declaredScale({ artFrames: 4 }, 2)).toBe(1)
    expect(declaredScale({ artFrames: 5, size: { scale: 1.5, ramp: true } }, 4)).toBe(1.5)
    expect(declaredScale({ artFrames: 5, size: { scale: 1.5, ramp: true } }, 0)).toBe(1)
    expect(declaredScale({ artFrames: 5, size: { scale: 2, ramp: false } }, 0)).toBe(2)
  })
})

describe('metrics', () => {
  const run = (o: Partial<RunMetrics> & { wall: number; pass: number; cost: number | null }): RunMetrics => ({
    buildId: 'b',
    configId: 'c',
    status: 'done',
    fake: true,
    wallMs: o.wall,
    firstArtifactMs: o.wall / 4,
    stages: [],
    costUsd: o.cost ?? 0,
    unknownCostCalls: o.cost == null ? 2 : 0,
    calls: 10,
    costKnownUsd: o.cost,
    costPerAcceptedFrame: o.cost == null ? null : o.cost / 10,
    images: 10,
    latency: { imageP50: 100, imageP95: 200, textP50: 50, queueP50: 1 },
    qa: {
      cells: 10,
      pass: Math.round(o.pass * 10),
      passFirstTry: Math.round(o.pass * 10),
      retried: 0,
      needsUser: 0,
      passRate: o.pass,
      firstTryRate: o.pass,
      byCheck: {},
    },
    moveset: null,
    thumbs: { up: 0, down: 0 },
    errors: 0,
    ...o,
  })

  it('marks the best column per row, in the right direction, and shares ties', () => {
    const rows = compare([
      [run({ wall: 900, pass: 0.9, cost: 0.5 })],
      [run({ wall: 300, pass: 0.9, cost: 0.8 })],
      [run({ wall: 600, pass: 0.5, cost: 0.2 })],
    ])
    const row = (id: string) => rows.find((r) => r.id === id)!
    expect(row('wall').best).toEqual([1])
    expect(row('cost').best).toEqual([2])
    expect(row('qaPass').best).toEqual([0, 1])
    // a row where every column is equal has no winner
    expect(row('imgP50').best).toEqual([])
    expect(row('moveset').values).toEqual([null, null, null])
  })

  it('keeps unknown cost unknown: never averaged in as zero, never best', () => {
    const rows = compare([
      [run({ wall: 1, pass: 1, cost: null })],
      [run({ wall: 1, pass: 1, cost: 0.4 })],
      [run({ wall: 1, pass: 1, cost: 0.6 })],
    ])
    const cost = rows.find((r) => r.id === 'cost')!
    expect(cost.values).toEqual([null, 0.4, 0.6])
    expect(cost.best).toEqual([1])
    expect(cost.note).toMatch(/unknown/)
    expect(averageRuns([run({ wall: 1, pass: 1, cost: null }), run({ wall: 1, pass: 1, cost: 1 })])('cost')).toBeNull()
    expect(averageRuns([run({ wall: 100, pass: 1, cost: 1 }), run({ wall: 300, pass: 1, cost: 3 })])('wall')).toBe(200)
    expect(fmtMetric('usd', null)).toBe('unknown')
    expect(fmtUsd(null)).toBe('unknown')
    expect(fmtUsd(0.004)).toBe('$0.0040')
    expect(fmtUsd(1.5)).toBe('$1.50')
    expect(fmtMs(1500)).toBe('1.50 s')
    expect(fmtMetric('pct', 0.875)).toBe('88%')
  })

  it('reads the metrics of a real fake build off its events', async () => {
    const { studio } = testStudio()
    const v = await runBuild(
      studio,
      fastConfig({ defects: { scaleDrift: ['jab:1'], pop: ['strong:2'], persistent: ['strong:2'] } }),
    )
    const m = metricsOf(v)
    const cells = movesOf(v).reduce((s, x) => s + x.artFrames, 0)
    expect(m.status).toBe('done')
    expect(m.qa.cells).toBe(cells)
    expect(m.qa.needsUser).toBe(1)
    expect(m.qa.retried).toBe(2)
    expect(m.qa.passFirstTry).toBe(cells - 2)
    expect(m.qa.passRate).toBeCloseTo((cells - 1) / cells)
    // failures are counted on the final state: the retried scale defect is fixed, the persistent pop is not
    expect(m.qa.byCheck.scale.fails).toBe(0)
    expect(Object.values(m.qa.byCheck).reduce((s, c) => s + c.fails, 0)).toBeGreaterThan(0)
    expect(m.images).toBe(cells + 2 + 1) // every cell, two retries, the reference sheet
    expect(m.costKnownUsd).toBeCloseTo(v.cost.spentUsd)
    expect(m.costPerAcceptedFrame!).toBeCloseTo(v.cost.spentUsd / (cells - 1))
    expect(m.wallMs!).toBeGreaterThan(0)
    expect(m.firstArtifactMs!).toBeLessThanOrEqual(m.wallMs!)
    expect(m.latency.imageP95!).toBeGreaterThanOrEqual(m.latency.imageP50!)
    expect(m.moveset!.overall).toBeGreaterThan(0)
    expect(m.stages.map((s) => s.kind)).toEqual(
      expect.arrayContaining(['concept', 'moveset', 'frames', 'qa', 'export']),
    )
    // the same numbers come out of the stored events
    await studio.engine.flushed(v.id)
    expect(metricsOf(reduceAll(v.id, await studio.events(v.id)))).toEqual(m)
  })

  it('estimates a build from the price table, and says when it cannot', () => {
    const providers = createRegistry({ clock: realClock, env: {} })
    const by = (id: string) => BUILTIN_CONFIGS.find((c) => c.id === id)!
    const fast = estimateBuild(by('fake-fast'), providers)
    const slow = estimateBuild(by('fake-slow'), providers)
    expect(fast.usd!).toBeGreaterThan(0)
    expect(slow.usd!).toBeGreaterThan(fast.usd!)
    expect(fast.fake).toBe(true)
    expect(fast.unavailable).toEqual([])
    expect(estimateBuild(by('fake-fast'), providers, { moves: 12 }).usd!).toBeGreaterThan(fast.usd!)
    const unpriced = estimateBuild(by('fake-unpriced'), providers)
    expect(unpriced.usd).toBeNull()
    expect(unpriced.unknown.join(' ')).toMatch(/fake-image-unpriced/)
    const real = estimateBuild(by('quality-v1'), providers)
    expect(real.fake).toBe(false)
    expect(real.unavailable.join(' ')).toMatch(/ANTHROPIC_API_KEY/)
    expect(estimateBuild(by('cheap-v1'), providers).usd).toBeNull()
  })
})

describe('export', () => {
  it('compiles a move to per-tick tables, with overrides winning over traced boxes', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig())
    const move = movesOf(v).find((m) => m.id === 'strong')!
    const per = {
      normalize: outputOf<NormalizeOut>(v, 'normalize:strong')!,
      trace: outputOf<TraceOut>(v, 'trace:strong')!,
      qa: outputOf<QaOut>(v, 'qa:strong')!,
    }
    const plain = exportMove(move, per)
    const p = phases(move)
    expect(plain.move.ticks).toBe(move.frames)
    expect([plain.move.startup, plain.move.active, plain.move.recovery]).toEqual([p.startup, p.active, p.recovery])
    expect(plain.move.frame).toEqual(Array.from({ length: move.frames }, (_, t) => artFrameAt(artPlan(move), t)))
    expect(plain.move.hitboxes.filter((x) => x.length).length).toBe(p.active)
    expect(plain.move.hurt.every((x) => x.length > 0)).toBe(true)
    expect(plain.move.root.length).toBe(move.frames)
    expect(plain.move.cancel.length).toBe(move.frames)
    expect(plain.move.sources.every((s) => s.hurt === 'traced')).toBe(true)
    expect(plain.unaccepted).toEqual([])

    const hurt = [{ x0: -5, y0: 0, x1: 5, y1: 50 }]
    const ov = exportMove(move, per, { '0': { hurt } })
    expect(ov.move.hurt[0]).toEqual(hurt)
    expect(ov.move.sources[0].hurt).toBe('override')
    expect(ov.move.sources[1].hurt).toBe('traced')
    // the traced data itself is untouched
    expect(per.trace.frames[0].hurt).not.toEqual(hurt)
  })

  it('lists cells that failed QA as unaccepted until a thumbs-up', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig({ defects: { scaleDrift: ['jab:1'], persistent: ['jab:1'] } }))
    const move = movesOf(v).find((m) => m.id === 'jab')!
    const per = {
      normalize: outputOf<NormalizeOut>(v, 'normalize:jab')!,
      trace: outputOf<TraceOut>(v, 'trace:jab')!,
      qa: outputOf<QaOut>(v, 'qa:jab')!,
    }
    expect(exportMove(move, per).unaccepted).toEqual([{ moveId: 'jab', frame: 1, status: 'needs_user' }])
    expect(exportMove(move, per, {}, { '1': 1 }).unaccepted).toEqual([])
    expect(exportMove(move, per, {}, { '0': -1 }).unaccepted.map((u) => u.frame)).toEqual([0, 1])
    const anim = animationJson(move, 'sheet-hash', { w: CANVAS.width, h: CANVAS.height }, CANVAS)
    expect(anim.frames.length).toBe(move.artFrames)
  })
})

describe('prompts and parsing', () => {
  it('has a v1 file for every prompt key and every config names versions that exist', () => {
    for (const k of PROMPT_KEYS) expect(prompts.get(k, 'v1')?.text.length, k).toBeGreaterThan(40)
    for (const c of BUILTIN_CONFIGS)
      for (const [k, v] of Object.entries(c.prompts)) expect(prompts.get(k, v), `${c.id} ${k}/${v}`).toBeDefined()
  })

  it('names a prompt by key and version, hashes its text and fills its slots', () => {
    expect(parsePromptPath('prompts/concept/v2.md')).toEqual({ key: 'concept', version: 'v2' })
    expect(parsePromptPath('C:\\x\\prompts\\frame\\v1.md')).toEqual({ key: 'frame', version: 'v1' })
    expect(parsePromptPath('prompts/readme.txt')).toBeNull()
    const reg = promptRegistry([
      { key: 'a', version: 'v1', text: 'one' },
      { key: 'a', version: 'v2', text: 'two' },
    ])
    expect(reg.get('a', 'v1')!.hash).not.toBe(reg.get('a', 'v2')!.hash)
    expect(reg.get('a', 'v3')).toBeUndefined()
    expect(reg.list().map((p) => p.version)).toEqual(['v1', 'v2'])
    expect(renderPrompt('Hi {{name}}, {{ n }} moves, {{missing}}', { name: 'Ada', n: 3 })).toBe(
      'Hi Ada, 3 moves, {{missing}}',
    )
  })

  it('pulls JSON out of a model reply with prose and code fences around it', () => {
    const r = extractJson('Here is the fighter.\n```json\n{"a": {"b": "}"}}\n```\nDone.')
    expect(JSON.parse(r!.json)).toEqual({ a: { b: '}' } })
    expect(r!.before).toMatch(/Here is the fighter/)
    expect(extractJson('no json here')).toBeNull()
    const bad = parseWith(Moveset, '{"moves": []}')
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toMatch(/moves/)
  })

  it('validates command input and describes every command for agents', () => {
    expect(COMMANDS['build.create'].input.safeParse({ brief: { text: 'x' } }).success).toBe(true)
    expect(COMMANDS['build.create'].input.safeParse({ brief: {} }).success).toBe(false)
    expect(COMMANDS['thumb.set'].input.safeParse({ buildId: 'b', moveId: 'm', frame: 0, value: 2 }).success).toBe(false)
    expect(COMMANDS['experiment.create'].input.safeParse({ configIds: [] }).success).toBe(false)
    const tools = toolList()
    expect(tools.length).toBe(Object.keys(COMMANDS).length)
    expect(JSON.stringify(tools)).toContain('"buildId"')
  })
})

describe('CLI', () => {
  it('parses its options', () => {
    expect(
      parseArgs([
        '--brief',
        'a tired lighthouse keeper',
        '--configs',
        'fake-fast, fake-slow',
        '--cap',
        '5',
        '--repeats',
        '2',
        '--json',
      ]),
    ).toEqual({
      brief: 'a tired lighthouse keeper',
      configs: ['fake-fast', 'fake-slow'],
      cap: 5,
      repeats: 2,
      json: true,
      save: false,
      seed: 1,
      help: false,
    })
    expect(() => parseArgs(['--cap', 'lots'])).toThrow(/number of dollars/)
    expect(() => parseArgs(['--brief'])).toThrow(/needs a value/)
    expect(() => parseArgs(['--frobnicate'])).toThrow(/unknown option/)
  })

  it('prints usage without the required options, and refuses paid configs', async () => {
    const lines: string[] = []
    expect(await runExp([], (l) => lines.push(l))).toBe(2)
    expect(lines.join('\n')).toMatch(/Usage: npm run exp/)
    expect(await runExp(['--help'], () => undefined)).toBe(0)
    await expect(runExp(['--brief', 'x', '--configs', 'fake-fast,quality-v1'], () => undefined)).rejects.toThrow(
      /STUDIO_ALLOW_REAL/,
    )
  })

  it('runs an experiment and prints the comparison table', async () => {
    const lines: string[] = []
    const code = await runExp(
      ['--brief', 'a tired lighthouse keeper', '--configs', 'fake-unpriced,chrome-qa', '--cap', '5'],
      (l) => lines.push(l),
    )
    const text = lines.join('\n')
    expect(code).toBe(0)
    expect(text).toMatch(/Estimate per build/)
    expect(text).toMatch(/Cap: \$5\.00 per build/)
    expect(text).toMatch(/Total time/)
    expect(text).toMatch(/QA pass rate/)
    expect(text).toMatch(/Cost\s+unknown/)
    expect(text).toMatch(/\*/)
  }, 30000)
})

describe('in-browser runner', () => {
  /** the page's WorkerClient talking to the worker's handler, with messages copied the way postMessage copies them */
  function browserClient() {
    const studio = new Studio({ storage: memoryStorage(), clock: realClock, prompts, mode: 'browser', remote: false })
    const fake = {
      onmessage: null as ((m: MessageEvent<WorkerReply>) => void) | null,
      postMessage: (m: WorkerRequest) => void host(structuredClone(m)),
    }
    const host = createWorkerHost(studio, (m) =>
      queueMicrotask(() => fake.onmessage?.({ data: structuredClone(m) } as MessageEvent<WorkerReply>)),
    )
    return { client: new WorkerClient(fake as unknown as Worker), studio }
  }

  it('runs a whole fake build behind the same client interface as the API', async () => {
    const { client } = browserClient()
    expect(client.runner).toBe('browser')
    const meta = await client.meta()
    expect(meta.mode).toBe('browser')
    expect(meta.providers.map((p) => p.id).sort()).toEqual(['chrome', 'fake'])
    expect((await client.tools()).length).toBeGreaterThan(10)

    const { buildId } = await client.call<{ buildId: string }>('build.create', {
      brief: { text: 'a tired lighthouse keeper' },
      config: fastConfig({ moves: 2 }),
    })
    const events: BuildEvent[] = []
    let transport = ''
    await new Promise<void>((done) => {
      const stop = client.follow(
        buildId,
        0,
        (batch) => {
          events.push(...batch)
          if (batch.some((e) => e.type === 'build.status' && e.status !== 'running')) {
            stop()
            done()
          }
        },
        (t) => {
          transport = t
        },
      )
    })
    expect(transport).toBe('worker')
    expect(events.map((e) => e.rev)).toEqual(events.map((_, i) => i + 1))
    const view = reduceAll(buildId, events)
    expect(view.status).toBe('done')
    expect(view).toEqual(await client.call('build.get', { buildId }))
    expect(
      Object.values(view.qa)
        .flatMap((m) => Object.values(m))
        .every((c) => c.status === 'pass'),
    ).toBe(true)
  })

  it('refuses real configs and reports errors with their status', async () => {
    const { client } = browserClient()
    const err = await client
      .call('build.create', { brief: { text: 'x' }, configId: 'quality-v1' })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(403)
    expect((err as ApiError).message).toMatch(/in-browser runner only runs fake configs/)
    expect(((await client.call('build.get', { buildId: 'nope' }).catch((e: unknown) => e)) as ApiError).status).toBe(
      404,
    )
  })
})
