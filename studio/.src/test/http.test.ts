// The HTTP API in process: commands, the event store, SSE replay with Last-Event-ID, the polling fallback, tools,
// and the two end-to-end runs (a whole fake build, an experiment across three fake configs).
import type { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { BuildEvent } from '../core/types'
import { reduceAll, type BuildView } from '../core/view'
import type { ExperimentResult, ExportBundle, Meta } from '../runtime/studio'
import { memoryStorage } from '../runtime/storage'
import { fsStorage } from '../server/fsStorage'
import { fastConfig, testStudio } from './helpers'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const post = (app: Hono, path: string, body: unknown) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const get = async <T>(app: Hono, path: string): Promise<T> => (await app.request(path)).json() as Promise<T>

type Sse = { id: number | null; event: string; data: BuildEvent }

/** Read server-sent events until `until` says stop, then close the stream. */
async function readSse(
  app: Hono,
  path: string,
  until: (e: Sse) => boolean,
  headers: Record<string, string> = {},
): Promise<Sse[]> {
  const res = await app.request(path, { headers })
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toMatch(/text\/event-stream/)
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  const out: Sse[] = []
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let cut: number
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, cut)
      buf = buf.slice(cut + 2)
      const field = (name: string) =>
        block
          .split('\n')
          .find((l) => l.startsWith(`${name}:`))
          ?.slice(name.length + 1)
          .trim()
      const data = field('data')
      if (!data || field('event') === 'ping') continue
      const e: Sse = {
        id: field('id') ? Number(field('id')) : null,
        event: field('event') ?? '',
        data: JSON.parse(data) as BuildEvent,
      }
      out.push(e)
      if (until(e)) {
        await reader.cancel()
        return out
      }
    }
  }
  return out
}
const finished = (e: Sse) => e.data.type === 'build.status' && e.data.status !== 'running'

async function startBuild(app: Hono, config = fastConfig({ moves: 2 })): Promise<string> {
  const res = await post(app, '/api/builds', { brief: { text: 'a tired lighthouse keeper' }, config })
  expect(res.status).toBe(202)
  return ((await res.json()) as { buildId: string }).buildId
}

describe('commands over HTTP', () => {
  it('answers a create at once with an id, before any work is done', async () => {
    const { app } = testStudio()
    const t = Date.now()
    const id = await startBuild(app)
    expect(Date.now() - t).toBeLessThan(200)
    expect(id).toMatch(/^b_/)
    const v = await get<BuildView>(app, `/api/builds/${id}`)
    expect(v.id).toBe(id)
    expect(v.brief?.text).toBe('a tired lighthouse keeper')
  })

  it('rejects bad input with 400 and a list of what is wrong', async () => {
    const { app } = testStudio()
    const res = await post(app, '/api/builds', { brief: { text: '' }, configId: 'fake-fast' })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string; issues: unknown[] }
    expect(body.error).toBeTruthy()
    expect(Array.isArray(body.issues)).toBe(true)
    const notJson = await app.request('/api/builds', { method: 'POST', body: '{nope' })
    expect(notJson.status).toBe(400)
  })

  it('answers 404 for things that do not exist', async () => {
    const { app } = testStudio()
    expect((await app.request('/api/builds/b_missing')).status).toBe(404)
    expect((await app.request('/api/builds/b_missing/events')).status).toBe(404)
    expect((await app.request('/api/assets/nope')).status).toBe(404)
    expect((await app.request('/api/nothing-here')).status).toBe(404)
    expect((await post(app, '/api/builds', { brief: { text: 'x' }, configId: 'no-such-config' })).status).toBe(404)
    expect((await post(app, '/api/tools/no.such.tool', {})).status).toBe(404)
  })

  it('refuses configs that call paid providers unless the server allows them', async () => {
    const { app } = testStudio()
    const res = await post(app, '/api/builds', { brief: { text: 'x' }, configId: 'quality-v1' })
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: string }).error).toMatch(/STUDIO_ALLOW_REAL/)
    expect(
      (await post(app, '/api/experiments', { brief: { text: 'x' }, configIds: ['fake-fast', 'cheap-v1'] })).status,
    ).toBe(403)
    // allowed, but with no key the provider is not available: the build starts and its first model call fails cleanly
    const allowed = testStudio({ env: { STUDIO_ALLOW_REAL: '1' } })
    const ok = await post(allowed.app, '/api/builds', { brief: { text: 'x' }, configId: 'quality-v1' })
    expect(ok.status).toBe(202)
    const id = ((await ok.json()) as { buildId: string }).buildId
    await allowed.studio.engine.whenIdle(id)
    const v = await allowed.studio.view(id)
    expect(v.status).toBe('failed')
    expect(v.nodes.concept.error).toMatch(/ANTHROPIC_API_KEY is not set/)
    expect(v.capUsd).toBe(20)
    expect(v.ledger.length).toBe(0)
  })

  it('never puts a key in meta, only whether it is set', async () => {
    const secret = 'sk-ant-do-not-leak-0123456789'
    const { app } = testStudio({ env: { ANTHROPIC_API_KEY: secret, STUDIO_ALLOW_REAL: '1' } })
    const res = await app.request('/api/meta')
    const text = await res.text()
    expect(text).not.toContain(secret)
    const meta = JSON.parse(text) as Meta
    expect(meta.env.find((e) => e.name === 'ANTHROPIC_API_KEY')?.set).toBe(true)
    expect(meta.env.find((e) => e.name === 'OPENAI_API_KEY')?.set).toBe(false)
    expect(meta.providers.find((p) => p.id === 'anthropic')?.available).toBe(true)
    expect(meta.configs.map((c) => c.id)).toEqual(
      expect.arrayContaining(['fake-fast', 'cheap-v1', 'quality-v1', 'local-v1', 'chrome-qa']),
    )
    expect(meta.prompts.map((p) => `${p.key}/${p.version}`)).toEqual(
      expect.arrayContaining(['concept/v1', 'moveset/v1', 'frame/v1', 'judge/v1']),
    )
  })

  it('lists every command as a tool with a JSON schema, and runs them by name', async () => {
    const { app } = testStudio()
    const { tools } = await get<{
      tools: { name: string; description: string; inputSchema: { type: string; properties: object } }[]
    }>(app, '/api/tools')
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        'build.create',
        'build.get',
        'node.rerun',
        'node.pin',
        'cell.rerun',
        'override.set',
        'experiment.create',
        'export.get',
      ]),
    )
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(10)
      expect(t.inputSchema.type).toBe('object')
    }
    const made = await post(app, '/api/tools/build.create', {
      brief: { text: 'made by an agent' },
      config: fastConfig({ moves: 1 }),
    })
    const { result } = (await made.json()) as { result: { buildId: string } }
    const got = await post(app, '/api/tools/build.get', { buildId: result.buildId })
    expect(((await got.json()) as { result: BuildView }).result.brief?.text).toBe('made by an agent')
  })

  it('saves a custom run config and refuses to overwrite a built-in one', async () => {
    const { app } = testStudio()
    const mine = fastConfig({ id: 'my-config' })
    expect((await post(app, '/api/configs', { config: mine })).status).toBe(201)
    expect((await get<Meta>(app, '/api/meta')).configs.some((c) => c.id === 'my-config')).toBe(true)
    expect((await post(app, '/api/configs', { config: { ...mine, id: 'fake-fast' } })).status).toBe(409)
    const res = await post(app, '/api/builds', { brief: { text: 'x' }, configId: 'my-config' })
    expect(res.status).toBe(202)
  })
})

describe('events', () => {
  it('streams a running build over SSE with the revision as the event id', async () => {
    const { app } = testStudio()
    const id = await startBuild(app)
    const events = await readSse(app, `/api/builds/${id}/events`, finished)
    expect(events[0].data.type).toBe('build.created')
    expect(events.map((e) => e.id)).toEqual(events.map((_, i) => i + 1))
    expect(events.every((e) => e.id === e.data.rev && e.event === e.data.type)).toBe(true)
    const types = new Set(events.map((e) => e.data.type))
    for (const t of [
      'graph.updated',
      'job.queued',
      'job.started',
      'job.progress',
      'job.artifact',
      'qa.check',
      'qa.cell',
      'job.done',
      'ledger.row',
      'cost.update',
    ])
      expect(types.has(t as BuildEvent['type']), t).toBe(true)
    // the page can rebuild the whole view from the stream alone
    const view = reduceAll(
      id,
      events.map((e) => e.data),
    )
    expect(view.status).toBe('done')
    expect(view).toEqual(await get<BuildView>(app, `/api/builds/${id}`))
  })

  it('replays only what a reconnecting client missed (Last-Event-ID)', async () => {
    const { app, studio } = testStudio()
    const id = await startBuild(app)
    await studio.engine.whenIdle(id)
    const all = await readSse(app, `/api/builds/${id}/events`, finished)
    const from = Math.floor(all.length / 2)
    const rest = await readSse(app, `/api/builds/${id}/events`, finished, { 'Last-Event-ID': String(from) })
    expect(rest[0].id).toBe(from + 1)
    expect(rest.map((e) => e.id)).toEqual(all.slice(from).map((e) => e.id))
    // a client that reconnects and keeps listening gets later events too, each exactly once
    const last = all.at(-1)!.id!
    const later = readSse(app, `/api/builds/${id}/events`, (e) => e.data.type === 'thumb.set', {
      'Last-Event-ID': String(last),
    })
    await new Promise((r) => setTimeout(r, 20))
    await post(app, `/api/builds/${id}/thumbs`, { moveId: 'jab', frame: 0, value: 1 })
    const got = await later
    expect(got[0].id).toBe(last + 1)
    expect(new Set(got.map((e) => e.id)).size).toBe(got.length)
  })

  it('serves the same events to a polling client with ?after=rev', async () => {
    const { app, studio } = testStudio()
    const id = await startBuild(app)
    // poll while it runs, the way the page does when SSE is not available
    const seen: BuildEvent[] = []
    let rev = 0
    for (let i = 0; i < 400; i++) {
      const page = await get<{ events: BuildEvent[]; rev: number }>(app, `/api/builds/${id}/events?after=${rev}`)
      seen.push(...page.events)
      rev = page.rev
      if (page.events.some((e) => e.type === 'build.status' && e.status !== 'running')) break
      await new Promise((r) => setTimeout(r, 10))
    }
    await studio.engine.whenIdle(id)
    expect(seen.map((e) => e.rev)).toEqual(seen.map((_, i) => i + 1))
    expect(reduceAll(id, seen).status).toBe('done')
    const none = await get<{ events: BuildEvent[]; rev: number }>(app, `/api/builds/${id}/events?after=${rev}`)
    expect(none.events.filter((e) => e.rev <= rev)).toEqual([])
    expect(none.rev).toBeGreaterThanOrEqual(rev)
  })
})

describe('event store', () => {
  const stores: [
    string,
    () => { s: ReturnType<typeof memoryStorage> | ReturnType<typeof fsStorage>; done: () => void },
  ][] = [
    ['memory', () => ({ s: memoryStorage(), done: () => undefined })],
    [
      'filesystem',
      () => {
        const dir = mkdtempSync(join(tmpdir(), 'studio-test-'))
        return { s: fsStorage(dir), done: () => rmSync(dir, { recursive: true, force: true }) }
      },
    ],
  ]
  it.each(stores)('%s: appends in order, reads after a revision, stores blobs by content', async (_name, make) => {
    const { s, done } = make()
    try {
      const ev = (rev: number) =>
        ({ rev, ts: rev, buildId: 'b1', type: 'node.status', nodeId: 'a', status: 'done' }) as BuildEvent
      await s.events.append('b1', [ev(1), ev(2)])
      await s.events.append('b1', [ev(3)])
      await s.events.append('b2', [ev(1)])
      expect((await s.events.after<BuildEvent>('b1', 0)).map((e) => e.rev)).toEqual([1, 2, 3])
      expect((await s.events.after<BuildEvent>('b1', 2)).map((e) => e.rev)).toEqual([3])
      expect(await s.events.after<BuildEvent>('b1', 3)).toEqual([])
      expect(await s.events.after<BuildEvent>('nobody', 0)).toEqual([])

      const bytes = new Uint8Array([1, 2, 3, 4])
      const h1 = await s.blobs.put(bytes, 'image/png')
      const h2 = await s.blobs.put(new Uint8Array([1, 2, 3, 4]), 'image/png')
      expect(h1).toBe(h2)
      expect(Array.from((await s.blobs.get(h1))!.bytes)).toEqual([1, 2, 3, 4])
      expect((await s.blobs.get(h1))!.mime).toBe('image/png')
      expect(await s.blobs.get('missing')).toBeFalsy()

      await s.docs.put('things', 'x', { n: 1 })
      await s.docs.put('things', 'y', { n: 2 })
      expect(await s.docs.get('things', 'x')).toEqual({ n: 1 })
      expect((await s.docs.list<{ n: number }>('things')).map((d) => d.n).sort()).toEqual([1, 2])
      expect(await s.docs.get('things', 'z')).toBeFalsy()
    } finally {
      done()
    }
  })

  it('a build stored on disk can be opened and changed by a new process', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-test-'))
    try {
      const first = testStudio({ storage: fsStorage(dir) })
      const id = await startBuild(first.app)
      await first.studio.engine.whenIdle(id)
      const before = await first.studio.view(id)

      const second = testStudio({ storage: fsStorage(dir) })
      const again = await get<BuildView>(second.app, `/api/builds/${id}`)
      expect(again).toEqual(before)
      expect((await get<{ builds: { id: string }[] }>(second.app, '/api/builds')).builds.map((b) => b.id)).toContain(id)
      // and it is live again: a command works and continues the revision count
      expect((await post(second.app, `/api/builds/${id}/thumbs`, { moveId: 'jab', frame: 0, value: -1 })).status).toBe(
        202,
      )
      await second.studio.engine.whenIdle(id)
      const after = await second.studio.view(id)
      expect(after.thumbs.jab['0']).toBe(-1)
      expect(after.rev).toBeGreaterThan(before.rev)
      expect(after.nodes.concept.versions.length).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('end to end', () => {
  it('builds a whole fighter on fake models through the API and exports it', async () => {
    const { app } = testStudio()
    const res = await post(app, '/api/builds', {
      brief: { text: 'a tired lighthouse keeper', seed: 3 },
      config: fastConfig({
        moves: 4,
        defects: { scaleDrift: ['strong:1'], pop: ['riser:3'], persistent: ['riser:3'] },
      }),
    })
    const { buildId } = (await res.json()) as { buildId: string }
    const events = await readSse(app, `/api/builds/${buildId}/events`, finished)
    const view = reduceAll(
      buildId,
      events.map((e) => e.data),
    )
    expect(view.status).toBe('done')
    for (const id of ['brief', 'concept', 'bodyPlan', 'moveset', 'movesetScore', 'referenceSheet', 'export'])
      expect(view.nodes[id].status, id).toBe('done')
    expect(Object.keys(view.nodes).filter((k) => k.startsWith('frames:')).length).toBe(4)
    // concept text streamed in pieces before the node finished
    const conceptText = events.filter(
      (e) => e.data.type === 'job.progress' && e.data.nodeId === 'concept' && e.data.text,
    )
    expect(conceptText.length).toBeGreaterThan(3)
    // one defect was fixed by the automatic retry, the other waits for a person
    expect(view.qa.strong['1']).toMatchObject({ status: 'pass', attempt: 2 })
    expect(view.qa.riser['3'].status).toBe('needs_user')
    expect(view.cost.spentUsd).toBeGreaterThan(0)
    expect(view.cost.reservedUsd).toBeLessThan(1e-9)

    const bundle = await get<ExportBundle>(app, `/api/builds/${buildId}/export`)
    expect(bundle.ready).toBe(true)
    expect(bundle.export!.publishable).toBe(false)
    expect(bundle.export!.moves.length).toBe(4)
    const sheet = await app.request(`/api/assets/${bundle.export!.moves[0].sheet}`)
    expect(sheet.status).toBe(200)
    expect(sheet.headers.get('content-type')).toBe('image/png')
    expect(sheet.headers.get('cache-control')).toMatch(/immutable/)
    expect(new Uint8Array(await sheet.arrayBuffer()).slice(1, 4)).toEqual(new Uint8Array([0x50, 0x4e, 0x47]))
    const file = await app.request(`/api/assets/${bundle.export!.build}`)
    expect(((await file.json()) as { format: string }).format).toBe('thousand-fighters.build')
  })

  it('runs an experiment across three fake configs and marks the best per metric', async () => {
    const { app, studio } = testStudio()
    // three configs that differ the way the built-in fake ones do, kept small so the test is quick
    const a = fastConfig({ id: 'exp-clean', moves: 2 })
    const b = fastConfig({
      id: 'exp-defects',
      moves: 2,
      defects: { scaleDrift: ['*:1'], pop: ['jab:2'], persistent: ['jab:2'] },
    })
    const c = fastConfig({
      id: 'exp-pricey',
      moves: 2,
      patch: (x) => {
        x.ports.image = { provider: 'fake', model: 'fake-image-slow' }
        x.ports.text = { provider: 'fake', model: 'fake-text-b' }
      },
    })
    for (const config of [a, b, c]) expect((await post(app, '/api/configs', { config })).status).toBe(201)

    const est = await post(app, '/api/estimate', { configIds: ['exp-clean', 'exp-pricey'], moves: 2 })
    const { estimates } = (await est.json()) as { estimates: Record<string, { usd: number | null; fake: boolean }> }
    expect(estimates['exp-pricey'].usd!).toBeGreaterThan(estimates['exp-clean'].usd!)

    const made = await post(app, '/api/experiments', {
      name: 'three fakes',
      brief: { text: 'a tired lighthouse keeper' },
      configIds: ['exp-clean', 'exp-defects', 'exp-pricey'],
    })
    expect(made.status).toBe(202)
    const { experimentId, buildIds } = (await made.json()) as { experimentId: string; buildIds: string[] }
    expect(buildIds.length).toBe(3)
    const running = await get<ExperimentResult>(app, `/api/experiments/${experimentId}`)
    expect(['running', 'done']).toContain(running.status)
    await studio.experimentDone(experimentId)

    const r = await get<ExperimentResult>(app, `/api/experiments/${experimentId}`)
    expect(r.status).toBe('done')
    expect(r.columns.map((x) => x.configId)).toEqual(['exp-clean', 'exp-defects', 'exp-pricey'])
    expect(r.columns.every((x) => x.runs.length === 1 && x.runs[0].status === 'done')).toBe(true)
    const row = (id: string) => r.rows.find((x) => x.id === id)!
    // the clean configs pass everything on the first try; the one with defects does not
    expect(row('qaFirst').values[0]).toBe(1)
    expect(row('qaFirst').values[1]!).toBeLessThan(1)
    expect(row('qaFirst').best).toEqual([0, 2])
    expect(row('needsUser').values).toEqual([0, 1, 0])
    expect(row('needsUser').best).toEqual([0, 2])
    // the pricey image model costs the most per run
    expect(row('cost').values[2]!).toBeGreaterThan(row('cost').values[0]!)
    expect(row('cost').best).not.toContain(2)
    for (const id of ['wall', 'first', 'imgP50', 'costFrame', 'qaPass', 'moveset'])
      expect(
        row(id).values.every((v) => typeof v === 'number'),
        id,
      ).toBe(true)
    // each run is an ordinary build that can be opened
    const one = await get<BuildView>(app, `/api/builds/${buildIds[1]}`)
    expect(one.experimentId).toBe(experimentId)
    expect((await get<{ experiments: { id: string }[] }>(app, '/api/experiments')).experiments[0].id).toBe(experimentId)
  })

  it('reruns part of a build across configs: same fighter, chosen moves only', async () => {
    const { app, studio } = testStudio()
    for (const config of [
      fastConfig({ id: 'scope-a' }),
      fastConfig({
        id: 'scope-b',
        patch: (x) => {
          x.ports.image = { provider: 'fake', model: 'fake-image-slow' }
        },
      }),
    ])
      await post(app, '/api/configs', { config })
    const base = await startBuild(app, fastConfig({ moves: 3 }))
    await studio.engine.whenIdle(base)
    const made = await post(app, '/api/experiments', {
      configIds: ['scope-a', 'scope-b'],
      baseBuildId: base,
      moveIds: ['strong'],
    })
    const { experimentId, buildIds } = (await made.json()) as { experimentId: string; buildIds: string[] }
    await studio.experimentDone(experimentId)
    const baseView = await studio.view(base)
    for (const id of buildIds) {
      const v = await studio.view(id)
      expect(v.status).toBe('done')
      // the fighter is shared, not written again
      expect(v.nodes.concept.versions[0].reason).toBe('imported')
      expect(v.nodes.moveset.versions[0].hash).toBe(baseView.nodes.moveset.versions[0].hash)
      expect(v.ledger.some((r) => r.port === 'text')).toBe(false)
      // only the chosen move was drawn
      const drawn = Object.values(v.nodes).filter((n) => n.kind === 'frames' && n.versions.length > 0)
      expect(drawn.map((n) => n.id)).toEqual(['frames:strong'])
      expect(new Set(v.ledger.filter((r) => r.port === 'image' && r.moveId).map((r) => r.moveId))).toEqual(
        new Set(['strong']),
      )
      expect(v.nodes.export?.versions.length ?? 0).toBe(0)
    }
  })
})
