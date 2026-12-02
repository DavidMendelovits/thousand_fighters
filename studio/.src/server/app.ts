// The HTTP API. Reads are GETs. Every write is a POST that returns ids at once; what happens next arrives as events.
// Each write is also a named tool (GET /api/tools, POST /api/tools/:name) with the same validation.
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { streamSSE } from 'hono/streaming'
import { CommandError } from '../runtime/commands'
import type { Studio } from '../runtime/studio'

export function createApp(studio: Studio, o: { durable?: boolean } = {}): Hono {
  const app = new Hono()
  app.use('/api/*', cors())
  app.onError((err, c) => {
    if (err instanceof CommandError) return c.json({ error: err.message, issues: err.issues }, err.status)
    if (err instanceof SyntaxError) return c.json({ error: 'the request body is not valid JSON' }, 400)
    console.error(err)
    return c.json({ error: 'internal error' }, 500)
  })
  const body = async (c: Context): Promise<Record<string, unknown>> => {
    const text = await c.req.text()
    return text ? (JSON.parse(text) as Record<string, unknown>) : {}
  }
  const call = (name: string, input: unknown) => studio.call(name, input)

  app.get('/api/health', (c) => c.json({ ok: true, mode: 'server', durable: o.durable ?? true }))
  app.get('/api/meta', async (c) => c.json(await studio.meta()))

  // ---- tools: the same commands, for an agent
  app.get('/api/tools', (c) => c.json({ tools: studio.tools() }))
  app.post('/api/tools/:name', async (c) => c.json({ result: await call(c.req.param('name'), await body(c)) }))

  // ---- builds
  app.post('/api/builds', async (c) => c.json(await call('build.create', await body(c)), 202))
  app.get('/api/builds', async (c) => c.json(await call('build.list', {})))
  app.get('/api/builds/:id', async (c) => c.json(await call('build.get', { buildId: c.req.param('id') })))
  app.post('/api/builds/:id/cancel', async (c) =>
    c.json(await call('build.cancel', { buildId: c.req.param('id') }), 202),
  )
  app.post('/api/builds/:id/nodes/:nodeId/rerun', async (c) =>
    c.json(
      await call('node.rerun', { ...(await body(c)), buildId: c.req.param('id'), nodeId: c.req.param('nodeId') }),
      202,
    ),
  )
  app.post('/api/builds/:id/nodes/:nodeId/pin', async (c) =>
    c.json(
      await call('node.pin', { ...(await body(c)), buildId: c.req.param('id'), nodeId: c.req.param('nodeId') }),
      202,
    ),
  )
  app.post('/api/builds/:id/cells/rerun', async (c) =>
    c.json(await call('cell.rerun', { ...(await body(c)), buildId: c.req.param('id') }), 202),
  )
  app.post('/api/builds/:id/overrides', async (c) =>
    c.json(await call('override.set', { ...(await body(c)), buildId: c.req.param('id') }), 202),
  )
  app.post('/api/builds/:id/thumbs', async (c) =>
    c.json(await call('thumb.set', { ...(await body(c)), buildId: c.req.param('id') }), 202),
  )
  app.get('/api/builds/:id/export', async (c) => c.json(await call('export.get', { buildId: c.req.param('id') })))

  // ---- events: server-sent events with the revision as the event id, or JSON polling with ?after=rev
  app.get('/api/builds/:id/events', async (c) => {
    const id = c.req.param('id')
    const after = c.req.query('after')
    if (after !== undefined) return c.json(await call('build.events', { buildId: id, after: Number(after) || 0 }))
    const last = Number(c.req.header('last-event-id') ?? c.req.query('lastEventId') ?? 0) || 0
    await studio.view(id) // 404 before the stream opens
    c.header('x-accel-buffering', 'no')
    return streamSSE(c, async (stream) => {
      let open = true
      const queue: { rev: number; type: string; data: string }[] = []
      let wake: (() => void) | null = null
      const off = await studio.follow(id, last, (e) => {
        queue.push({ rev: e.rev, type: e.type, data: JSON.stringify(e) })
        wake?.()
      })
      stream.onAbort(() => {
        open = false
        off()
        wake?.()
      })
      while (open) {
        while (queue.length && open) {
          const e = queue.shift()!
          await stream.writeSSE({ id: String(e.rev), event: e.type, data: e.data })
        }
        if (!open) break
        const timer = new Promise<'tick'>((r) => setTimeout(() => r('tick'), 15000))
        const woke = new Promise<'event'>((r) => {
          wake = () => r('event')
        })
        if ((await Promise.race([timer, woke])) === 'tick' && open) await stream.writeSSE({ event: 'ping', data: '{}' })
        wake = null
      }
      off()
    })
  })

  // ---- experiments
  app.post('/api/experiments', async (c) => c.json(await call('experiment.create', await body(c)), 202))
  app.get('/api/experiments', async (c) => c.json(await call('experiment.list', {})))
  app.get('/api/experiments/:id', async (c) =>
    c.json(await call('experiment.get', { experimentId: c.req.param('id') })),
  )
  app.post('/api/estimate', async (c) => c.json(await call('estimate', await body(c))))
  app.post('/api/configs', async (c) => c.json(await call('config.save', await body(c)), 201))

  // ---- client tasks (Chrome built-in AI runs in the page)
  app.post('/api/client/hello', async (c) => c.json(await call('client.hello', await body(c))))
  app.get('/api/client-tasks', async (c) => c.json(await call('client.tasks', {})))
  app.post('/api/client-tasks/:id', async (c) =>
    c.json(await call('client.result', { ...(await body(c)), taskId: c.req.param('id') })),
  )

  // ---- assets: content-addressed, so they can be cached forever
  app.get('/api/assets/:hash', async (c) => {
    const blob = await studio.asset(c.req.param('hash'))
    if (!blob) return c.json({ error: 'no such asset' }, 404)
    return new Response(blob.bytes as BodyInit, {
      headers: { 'content-type': blob.mime, 'cache-control': 'public, max-age=31536000, immutable' },
    })
  })

  app.all('/api/*', (c) => c.json({ error: `no route ${c.req.method} ${new URL(c.req.url).pathname}` }, 404))
  return app
}
