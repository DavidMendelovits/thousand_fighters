// The real pipeline on fake providers: QA checks, retries, overrides, thumbs, export.
import { describe, expect, it } from 'vitest'
import type { FighterBuild } from '../core/export'
import type { MovesetScore } from '../core/moveset-score'
import type { FramesOut, QaOut } from '../core/types'
import { outputOf } from '../core/view'
import type { ExportOut } from '../jobs/pipeline'
import { failedCells, fastConfig, movesOf, runBuild, testStudio } from './helpers'

describe('QA checks', () => {
  it('pass on clean art, and the build exports as publishable', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig({ moves: 6 }))
    expect(v.status).toBe('done')
    expect(failedCells(v)).toEqual({})
    const cells = Object.values(v.qa).flatMap((m) => Object.values(m))
    expect(cells.length).toBe(movesOf(v).reduce((s, m) => s + m.artFrames, 0))
    expect(cells.every((c) => c.status === 'pass' && c.attempt === 1)).toBe(true)
    // every check ran on every cell
    const names = new Set(cells.flatMap((c) => Object.keys(c.checks)))
    expect([...names].sort()).toEqual([
      'anchor',
      'background',
      'boxfit',
      'consistency',
      'contour',
      'judge',
      'motion',
      'scale',
    ])
    expect(outputOf<ExportOut>(v, 'export')!.publishable).toBe(true)
    expect(v.ledger.every((r) => r.fake && r.status === 'ok')).toBe(true)
  })

  // each planted defect must be caught by the check written for it
  const cases: [string, string][] = [
    ['scaleDrift', 'scale'],
    ['floorDrift', 'anchor'],
    ['looseBlob', 'contour'],
    ['backgroundBox', 'background'],
    ['pop', 'motion'],
    ['offPalette', 'consistency'],
    ['wrongPose', 'boxfit'],
    ['judgeNo', 'judge'],
  ]
  it.each(cases)('a %s defect fails the %s check, on that cell only', async (defect, check) => {
    const { studio } = testStudio()
    // strong:2 is the active frame of a strike, where every check has something to measure
    const cell = defect === 'pop' ? 'jab:1' : 'strong:2'
    const v = await runBuild(studio, fastConfig({ defects: { [defect]: [cell], persistent: [cell] } }))
    const failed = failedCells(v)
    expect(Object.keys(failed)).toEqual([cell])
    expect(failed[cell]).toContain(check)
    const [m, f] = cell.split(':')
    const r = v.qa[m][f].checks[check]
    expect(r.pass).toBe(false)
    expect(r.score).toBeLessThan(r.threshold)
    expect(r.detail.length).toBeGreaterThan(5)
  })

  it('runs the paid judge only on cells that passed every free check', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig({ defects: { scaleDrift: ['jab:1'], persistent: ['jab:1'] } }))
    expect(v.qa.jab['1'].checks.judge.skipped).toBe(true)
    expect(v.qa.jab['0'].checks.judge.pass).toBe(true)
    const total = movesOf(v).reduce((s, m) => s + m.artFrames, 0)
    expect(v.ledger.filter((r) => r.port === 'vision').length).toBe(total - 1)
  })

  it('skips the judge, without failing cells, when its provider cannot be reached', async () => {
    const { studio } = testStudio()
    const cfg = fastConfig({
      patch: (c) => {
        c.ports.vision = { provider: 'chrome', model: 'gemini-nano' }
      },
    })
    const v = await runBuild(studio, cfg)
    expect(v.status).toBe('done')
    expect(failedCells(v)).toEqual({})
    const judge = v.qa.jab['0'].checks.judge
    expect(judge.skipped).toBe(true)
    expect(judge.detail).toMatch(/Chrome|not available|skipped/i)
  })
})

describe('retries', () => {
  it('sends a failed cell back once with the reason, regenerating only that cell', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig({ defects: { scaleDrift: ['jab:1'] } }))
    expect(v.status).toBe('done')
    expect(failedCells(v)).toEqual({})
    expect(v.qa.jab['1']).toMatchObject({ status: 'pass', attempt: 2 })
    const frames = v.nodes['frames:jab']
    expect(frames.versions.map((x) => x.reason)).toEqual(['initial', 'auto-retry'])
    const [v1, v2] = frames.versions.map((x) => x.output as FramesOut)
    expect(v2.cells[1].hash).not.toBe(v1.cells[1].hash)
    expect(v2.cells[1].feedback).toMatch(/scale/i)
    for (const i of [0, 2, 3]) expect(v2.cells[i].hash).toBe(v1.cells[i].hash)
    // one extra image call, for that cell
    const calls = v.ledger.filter((r) => r.port === 'image' && r.moveId === 'jab')
    expect(calls.filter((r) => r.frame === 1).length).toBe(2)
    expect(calls.length).toBe(v1.cells.length + 1)
    // moves that passed were not touched
    expect(v.nodes['frames:strong'].versions.length).toBe(1)
  })

  it('stops after one retry and waits for a person; a thumbs-up accepts the cell', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig({ defects: { scaleDrift: ['jab:1'], persistent: ['jab:1'] } }))
    expect(v.status).toBe('done')
    expect(v.qa.jab['1']).toMatchObject({ status: 'needs_user', attempt: 2 })
    expect(v.nodes['frames:jab'].versions.length).toBe(2)
    expect(v.ledger.filter((r) => r.port === 'image' && r.moveId === 'jab' && r.frame === 1).length).toBe(2)
    const out = outputOf<ExportOut>(v, 'export')!
    expect(out.publishable).toBe(false)
    expect(out.unaccepted).toBe(1)
    expect(outputOf<QaOut>(v, 'qa:jab')!.passRate).toBeCloseTo(0.75)

    await studio.call('thumb.set', { buildId: v.id, moveId: 'jab', frame: 1, value: 1 })
    await studio.engine.whenIdle(v.id)
    const after = await studio.view(v.id)
    expect(after.thumbs.jab['1']).toBe(1)
    expect(outputOf<ExportOut>(after, 'export')!.publishable).toBe(true)
    // accepting changed nothing upstream
    expect(after.nodes['frames:jab'].versions.length).toBe(2)
  })

  it('resends a call once when the provider fails, and records the failed attempt', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig({ defects: { failOnce: ['frame:jab:2'] } }))
    expect(v.status).toBe('done')
    const rows = v.ledger.filter((r) => r.port === 'image' && r.moveId === 'jab' && r.frame === 2)
    expect(rows.map((r) => r.status).sort()).toEqual(['error', 'ok'])
    expect(rows.find((r) => r.status === 'error')!.costUsd).toBeNull()
    expect(failedCells(v)).toEqual({})
  })
})

describe('editing a build', () => {
  it('regenerates one cell on request and keeps the others', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig())
    const before = outputOf<FramesOut>(v, 'frames:strong')!
    const images = v.ledger.filter((r) => r.port === 'image').length
    await studio.call('cell.rerun', { buildId: v.id, moveId: 'strong', frames: [1], note: 'raise the knee' })
    await studio.engine.whenIdle(v.id)
    const after = await studio.view(v.id)
    const cells = outputOf<FramesOut>(after, 'frames:strong')!.cells
    expect(cells[1].feedback).toBe('raise the knee')
    for (const i of [0, 2, 3]) expect(cells[i].hash).toBe(before.cells[i].hash)
    expect(after.ledger.filter((r) => r.port === 'image').length).toBe(images + 1)
    expect(after.nodes['frames:strong'].versions.at(-1)!.reason).toBe('rerun')
    expect(after.nodes['frames:jab'].versions.length).toBe(1)
    expect(after.nodes.concept.versions.length).toBe(1)
  })

  it('keeps box overrides apart from traced boxes, through a regeneration and into the export', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig())
    const hit = [{ x0: 10, y0: 40, x1: 70, y1: 80 }]
    await studio.call('override.set', {
      buildId: v.id,
      moveId: 'strong',
      frame: 2,
      override: { hit },
      note: 'reach felt short',
    })
    await studio.engine.whenIdle(v.id)
    let view = await studio.view(v.id)
    expect(view.overrides.strong['2']).toEqual({ hit })
    expect(view.overrideLog.at(-1)).toMatchObject({
      moveId: 'strong',
      frame: 2,
      action: 'set',
      note: 'reach felt short',
    })
    // the traced boxes are still there, untouched
    expect(view.nodes['trace:strong'].versions.length).toBe(1)
    const exp1 = (await studio.exportBundle(v.id)).fighter as FighterBuild
    const strong1 = exp1.moves.find((m) => m.id === 'strong')!
    expect(strong1.sources[2]).toEqual({ hit: 'override', hurt: 'traced' })
    expect(strong1.hitboxes.some((per) => per.some((r) => r.x1 === 70 && r.y1 === 80))).toBe(true)

    await studio.call('cell.rerun', { buildId: v.id, moveId: 'strong', frames: [2] })
    await studio.engine.whenIdle(v.id)
    view = await studio.view(v.id)
    expect(view.overrides.strong['2']).toEqual({ hit })
    expect(view.nodes['frames:strong'].versions.length).toBe(2)

    await studio.call('override.set', { buildId: v.id, moveId: 'strong', frame: 2, override: null })
    await studio.engine.whenIdle(v.id)
    view = await studio.view(v.id)
    expect(view.overrides.strong?.['2']).toBeUndefined()
    const exp2 = (await studio.exportBundle(v.id)).fighter as FighterBuild
    expect(exp2.moves.find((m) => m.id === 'strong')!.sources[2].hit).toBe('traced')
  })

  it('reruns a node with a different prompt note and only redoes what depends on it', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig({ moves: 2 }))
    await studio.call('node.rerun', { buildId: v.id, nodeId: 'referenceSheet', edits: { note: 'longer coat' } })
    await studio.engine.whenIdle(v.id)
    const after = await studio.view(v.id)
    expect(after.status).toBe('done')
    expect(after.nodes.referenceSheet.versions.length).toBe(2)
    expect(after.nodes.referenceSheet.versions[1].edits.note).toBe('longer coat')
    for (const id of ['brief', 'concept', 'bodyPlan', 'moveset', 'movesetScore'])
      expect(after.nodes[id].versions.length, id).toBe(1)
  })

  it('stops at the cap with real fake prices and never spends past it', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig({ moves: 6 }), { capUsd: 0.03 })
    expect(v.status).toBe('stopped_budget')
    expect(v.cost.spentUsd).toBeLessThanOrEqual(0.03)
    expect(v.cost.spentUsd).toBeGreaterThan(0)
    expect(v.statusDetail ?? Object.values(v.nodes).find((n) => n.failReason === 'budget')?.error).toMatch(/cap/)
  })

  it('shows unknown cost as unknown: counted calls, no dollars', async () => {
    const { studio } = testStudio()
    const cfg = fastConfig({
      vision: false,
      patch: (c) => {
        c.ports.image = { provider: 'fake', model: 'fake-image-unpriced' }
        c.params.acceptUnknownCost = true
      },
    })
    const v = await runBuild(studio, cfg, { capUsd: 1 })
    expect(v.status).toBe('done')
    const images = v.ledger.filter((r) => r.port === 'image')
    expect(images.length).toBeGreaterThan(0)
    expect(images.every((r) => r.costUsd === null && r.estUsd === null)).toBe(true)
    expect(v.cost.unknownCalls).toBe(images.length)
    // and without the opt-in the calls are refused before they are sent
    const strict = fastConfig({
      id: 'strict',
      vision: false,
      patch: (c) => {
        c.ports.image = { provider: 'fake', model: 'fake-image-unpriced' }
      },
    })
    const v2 = await runBuild(studio, strict, { capUsd: 1, useCache: false })
    expect(v2.ledger.filter((r) => r.port === 'image').length).toBe(0)
    expect(v2.nodes.referenceSheet.failReason).toBe('unknown_cost')
  })
})

describe('moveset and export', () => {
  it('scores the moveset and attaches the sim validator result when one is wired in', async () => {
    const { studio } = testStudio({ sim: async () => ({ status: 'ok', detail: '23 checks passed' }) })
    const v = await runBuild(studio, fastConfig({ moves: 6 }))
    const s = outputOf<MovesetScore>(v, 'movesetScore')!
    expect(s.overall).toBeGreaterThan(0.5)
    expect(s.sim).toEqual({ status: 'ok', detail: '23 checks passed' })
    expect(s.review).toBeDefined()
    expect(s.stats.routesFound).toBeGreaterThan(0)
  })

  it('exports per-tick tables the game can load', async () => {
    const { studio } = testStudio()
    const v = await runBuild(studio, fastConfig())
    const bundle = await studio.exportBundle(v.id)
    expect(bundle.ready).toBe(true)
    const f = bundle.fighter as FighterBuild
    expect(f.moves.length).toBe(3)
    for (const m of f.moves) {
      const src = movesOf(v).find((x) => x.id === m.id)!
      expect(m.ticks).toBe(src.frames)
      expect(m.frame.length).toBe(src.frames)
      expect(m.hurt.length).toBe(src.frames)
      expect(m.hitboxes.length).toBe(src.frames)
      expect(Math.max(...m.frame)).toBe(src.artFrames - 1)
      if (src.hit) {
        const activeTicks = m.hitboxes.map((per, t) => (per.length ? t : -1)).filter((t) => t >= 0)
        expect(activeTicks.length).toBeGreaterThan(0)
        for (const t of activeTicks) expect(src.hitboxes.some((h) => t >= h.from && t <= h.to)).toBe(true)
      }
      expect((await studio.asset(bundle.export!.moves.find((x) => x.id === m.id)!.sheet))!.mime).toBe('image/png')
    }
    expect(f.publishable).toBe(true)
  })
})
