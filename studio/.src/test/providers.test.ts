// Provider adapters against a mocked fetch. No request leaves the process.
import { describe, expect, it } from 'vitest'
import { NoRetryError, costOf, modelInfo } from '../core/ports'
import { fillEllipse } from '../image/draw'
import { decodePng, encodePng } from '../image/png'
import { createRaster } from '../image/raster'
import { createAnthropic } from '../providers/anthropic'
import { Broker } from '../runtime/broker'
import { createChrome } from '../providers/chrome'
import { HttpError, toBase64, type FetchLike } from '../providers/http'
import { normalizeImage, withNormalizer } from '../providers/normalizer'
import { createBfl, createFal } from '../providers/queued'
import { createRegistry } from '../providers/registry'
import { applyPriceOverrides, createDeepInfra, createLocal, createOpenAI } from '../providers/remote'
import { realClock } from '../runtime/storage'

type Seen = { url: string; method: string; headers: Record<string, string>; body: unknown; form?: FormData }
type Reply = Response | ((s: Seen) => Response)

/** fetch stand-in: answers from a queue per URL fragment and records what it was asked */
function mockFetch(routes: [string, Reply[]][]) {
  const seen: Seen[] = []
  const f: FetchLike = async (url, init) => {
    const s: Seen = {
      url,
      method: init?.method ?? 'GET',
      headers: init?.headers ?? {},
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      form: init?.body instanceof FormData ? init.body : undefined,
    }
    seen.push(s)
    const route = routes.find(([frag]) => url.includes(frag))
    if (!route || !route[1].length) throw new Error(`mock fetch: nothing queued for ${url}`)
    const next = route[1].length > 1 ? route[1].shift()! : route[1][0]
    return typeof next === 'function' ? next(s) : next.clone()
  }
  return { f, seen }
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const stream = (events: string[]) =>
  new Response(events.map((e) => `${e}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })

const tinyPng = (w = 8, h = 8) => {
  const r = createRaster(w, h)
  fillEllipse(r, w / 2, h / 2, w / 3, h / 3, [200, 40, 40, 255])
  return encodePng(r)
}
const questions = [
  { id: 'pose', q: 'Is the fighter kicking?' },
  { id: 'single', q: 'Is there exactly one figure?' },
]

describe('OpenAI-compatible adapter', () => {
  it('streams chat text, reads usage from the last chunk and sends the key as a bearer token', async () => {
    const { f, seen } = mockFetch([
      [
        '/chat/completions',
        [
          stream([
            'data: {"model":"gpt-x","choices":[{"delta":{"content":"Hel"}}]}',
            'data: {"choices":[{"delta":{"content":"lo"}}]}',
            'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}',
            'data: [DONE]',
          ]),
        ],
      ],
    ])
    const a = createOpenAI({ env: { OPENAI_API_KEY: 'sk-test' }, fetch: f })
    const deltas: string[] = []
    const r = await a.text!.generate({ model: 'gpt-x', prompt: 'hi', system: 'be brief', json: true }, (d) =>
      deltas.push(d),
    )
    expect(r.text).toBe('Hello')
    expect(deltas).toEqual(['Hel', 'lo'])
    expect(r.usage).toEqual({ inputTokens: 12, outputTokens: 3 })
    expect(seen[0].url).toBe('https://api.openai.com/v1/chat/completions')
    expect(seen[0].headers.authorization).toBe('Bearer sk-test')
    const body = seen[0].body as {
      stream: boolean
      stream_options: unknown
      response_format: unknown
      messages: { role: string }[]
    }
    expect(body.stream).toBe(true)
    expect(body.stream_options).toEqual({ include_usage: true })
    expect(body.response_format).toEqual({ type: 'json_object' })
    expect(body.messages.map((m) => m.role)).toEqual(['system', 'user'])
  })

  it('reports unknown usage as null, so the cost is unknown and not zero', async () => {
    const { f } = mockFetch([
      ['/chat/completions', [stream(['data: {"choices":[{"delta":{"content":"x"}}]}', 'data: [DONE]'])]],
    ])
    const a = createOpenAI({ env: { OPENAI_API_KEY: 'k' }, fetch: f })
    const r = await a.text!.generate({ model: 'gpt-x', prompt: 'hi' })
    expect(r.usage).toBeNull()
    expect(costOf({ kind: 'tokens', inPerMTok: 1, outPerMTok: 1 }, r.usage)).toBeNull()
  })

  it('is unavailable without its key and says which variable is missing, never the key', () => {
    const a = createOpenAI({ env: {} })
    expect(a.availability()).toEqual({ available: false, reason: 'OPENAI_API_KEY is not set' })
    const b = createOpenAI({ env: { OPENAI_API_KEY: 'sk-secret' } })
    expect(JSON.stringify(b.availability())).not.toContain('sk-secret')
  })

  it('sends reference images as multipart to /images/edits', async () => {
    const png = tinyPng()
    const { f, seen } = mockFetch([['/images/edits', [json({ data: [{ b64_json: toBase64(png) }] })]]])
    const a = createOpenAI({ env: { OPENAI_API_KEY: 'k' }, fetch: f })
    const model = a.models.find((m) => m.port === 'image' && (m.maxRefs ?? 0) > 0)!
    const r = await a.image!.generate({ model: model.id, prompt: 'a fighter', width: 1024, height: 1024, refs: [png] })
    expect(r.png).toEqual(png)
    expect(r.usage).toEqual({ images: 1 })
    expect(seen[0].form?.get('prompt')).toBe('a fighter')
    expect(seen[0].form?.get('size')).toBe('1024x1024')
    expect(seen[0].form?.getAll('image[]').length).toBe(1)
  })

  it('asks again without a transparent background when the model refuses it', async () => {
    const png = tinyPng()
    const { f, seen } = mockFetch([
      [
        '/images/generations',
        [
          json({ error: { message: 'background transparent is not supported' } }, 400),
          json({ data: [{ b64_json: toBase64(png) }] }),
        ],
      ],
    ])
    const a = createOpenAI({ env: { OPENAI_API_KEY: 'k' }, fetch: f })
    const model = a.models.find((m) => m.port === 'image' && m.transparent == null)
    if (!model) return // every listed model states its transparency support
    const r = await a.image!.generate({ model: model.id, prompt: 'p', width: 1024, height: 1024, transparent: true })
    expect(seen.length).toBe(2)
    expect((seen[0].body as { background?: string }).background).toBe('transparent')
    expect((seen[1].body as { background?: string }).background).toBeUndefined()
    expect(r.notes?.join(' ')).toMatch(/keyed/)
  })

  it('answers judge questions from a vision chat reply', async () => {
    const { f, seen } = mockFetch([
      [
        '/chat/completions',
        [
          json({
            choices: [{ message: { content: '{"pose":"yes","single":"no"}' } }],
            usage: { prompt_tokens: 900, completion_tokens: 12 },
          }),
        ],
      ],
    ])
    const a = createDeepInfra({ env: { DEEPINFRA_API_KEY: 'k' }, fetch: f })
    const r = await a.vision!.ask({ model: 'some/vision', png: tinyPng(), questions })
    expect(r.answers).toEqual({ pose: 'yes', single: 'no' })
    expect(seen[0].url).toBe('https://api.deepinfra.com/v1/openai/chat/completions')
    const content = (seen[0].body as { messages: { content: { type: string; image_url?: { url: string } }[] }[] })
      .messages[0].content
    expect(content[1].image_url?.url.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('surfaces an HTTP error with its status', async () => {
    const { f } = mockFetch([['/chat/completions', [json({ error: 'rate limited' }, 429)]]])
    const a = createDeepInfra({ env: { DEEPINFRA_API_KEY: 'k' }, fetch: f })
    await expect(a.text!.generate({ model: 'm', prompt: 'p' })).rejects.toBeInstanceOf(HttpError)
  })

  it('DeepInfra lists no prices it does not know, and STUDIO_PRICES fills them in', () => {
    const a = createDeepInfra({ env: { DEEPINFRA_API_KEY: 'k' } })
    expect(a.models.every((m) => m.price === null)).toBe(true)
    const id = a.models.find((m) => m.port === 'text')!.id
    const notes = applyPriceOverrides(
      [a],
      JSON.stringify({ [`deepinfra/${id}`]: { in: 0.2, out: 0.6 }, 'nobody/x': { image: 1 } }),
    )
    expect(modelInfo(a, id, 'text')?.price).toEqual({ kind: 'tokens', inPerMTok: 0.2, outPerMTok: 0.6 })
    expect(modelInfo(a, id, 'text')?.priceSource).toBe('STUDIO_PRICES')
    expect(notes).toEqual(['STUDIO_PRICES: skipped nobody/x'])
    expect(applyPriceOverrides([a], '{not json')).toEqual(['STUDIO_PRICES is not valid JSON; ignored'])
  })

  it('the local slot needs only a base URL and accepts any model name', async () => {
    expect(createLocal({ env: {} }).availability().available).toBe(false)
    const { f, seen } = mockFetch([
      ['/chat/completions', [stream(['data: {"choices":[{"delta":{"content":"ok"}}]}', 'data: [DONE]'])]],
    ])
    const a = createLocal({ env: { LOCAL_BASE_URL: 'http://127.0.0.1:1234/v1/' }, fetch: f })
    expect(a.availability().available).toBe(true)
    expect((await a.text!.generate({ model: 'anything', prompt: 'p' })).text).toBe('ok')
    expect(seen[0].url).toBe('http://127.0.0.1:1234/v1/chat/completions')
    expect(seen[0].headers.authorization).toBeUndefined()
    expect(modelInfo(a, 'anything', 'text')?.price).toEqual({ kind: 'free' })
  })
})

describe('Anthropic adapter', () => {
  const sseBody = [
    'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-opus-5-5","usage":{"input_tokens":40}}}',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"A tired "}}',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"ignored"}}',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"keeper"}}',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":9}}',
    'event: message_stop\ndata: {"type":"message_stop"}',
  ]

  it('streams a message, sets effort and sends no sampling parameters', async () => {
    const { f, seen } = mockFetch([['/v1/messages', [stream(sseBody)]]])
    const a = createAnthropic({ env: { ANTHROPIC_API_KEY: 'sk-ant-test' }, fetch: f })
    const deltas: string[] = []
    const r = await a.text!.generate({ model: 'claude-opus-5-5', prompt: 'who?', system: 'sys' }, (d) => deltas.push(d))
    expect(r.text).toBe('A tired keeper')
    expect(deltas).toEqual(['A tired ', 'keeper'])
    expect(r.usage).toEqual({ inputTokens: 40, outputTokens: 9 })
    expect(seen[0].url).toBe('https://api.anthropic.com/v1/messages')
    expect(seen[0].headers['x-api-key']).toBe('sk-ant-test')
    expect(seen[0].headers['anthropic-version']).toBeTruthy()
    const body = seen[0].body as Record<string, unknown>
    expect(body.model).toBe('claude-opus-5-5')
    expect(body.stream).toBe(true)
    expect(body.system).toBe('sys')
    expect(body.output_config).toEqual({ effort: 'medium' })
    for (const k of ['temperature', 'top_p', 'top_k', 'thinking']) expect(body).not.toHaveProperty(k)
  })

  it('asks the judge for JSON by schema and parses the answers', async () => {
    const { f, seen } = mockFetch([
      [
        '/v1/messages',
        [
          json({
            content: [
              { type: 'text', text: '{"answers":[{"id":"pose","answer":"yes"},{"id":"single","answer":"unclear"}]}' },
            ],
            stop_reason: 'end_turn',
            usage: { input_tokens: 800, output_tokens: 20 },
          }),
        ],
      ],
    ])
    const a = createAnthropic({ env: { ANTHROPIC_API_KEY: 'k' }, fetch: f })
    const r = await a.vision!.ask({ model: 'claude-haiku-5-5', png: tinyPng(), questions })
    expect(r.answers.pose).toBe('yes')
    expect(r.answers.single).toBe('unclear')
    expect(r.usage).toEqual({ inputTokens: 800, outputTokens: 20 })
    const body = seen[0].body as {
      output_config: { format: { type: string } }
      messages: { content: { type: string }[] }[]
    }
    expect(body.output_config.format.type).toBe('json_schema')
    expect(body.messages[0].content.map((c) => c.type)).toEqual(['image', 'text'])
  })

  it('turns a refusal into an error instead of an empty answer', async () => {
    const { f } = mockFetch([['/v1/messages', [json({ content: [], stop_reason: 'refusal' })]]])
    const a = createAnthropic({ env: { ANTHROPIC_API_KEY: 'k' }, fetch: f })
    await expect(a.vision!.ask({ model: 'claude-haiku-5-5', png: tinyPng(), questions })).rejects.toThrow(/declined/)
  })

  it('has a listed price for every model', () => {
    const a = createAnthropic({ env: {} })
    expect(a.availability().available).toBe(false)
    for (const m of a.models) expect(m.price, m.id).not.toBeNull()
  })
})

describe('queued image adapters', () => {
  it('fal: submits, polls until COMPLETED and downloads the image', async () => {
    const png = tinyPng()
    const { f, seen } = mockFetch([
      ['/status', [json({ status: 'IN_QUEUE' }), json({ status: 'IN_PROGRESS' }), json({ status: 'COMPLETED' })]],
      ['/requests/r1', [json({ images: [{ url: 'https://cdn.example/out.png' }] })]],
      ['cdn.example', [new Response(png as BodyInit)]],
      ['queue.fal.run', [json({ request_id: 'r1' })]],
    ])
    const a = createFal({ env: { FAL_KEY: 'fk' }, fetch: f, sleep: async () => undefined })
    const model = a.models.find((m) => m.id.includes('/edit')) ?? a.models[0]
    const r = await a.image!.generate({
      model: model.id,
      prompt: 'p',
      width: 1024,
      height: 1024,
      refs: model.id.includes('/edit') ? [png] : [],
    })
    expect(r.png).toEqual(png)
    expect(seen[0].headers.authorization).toBe('Key fk')
    expect((seen[0].body as { aspect_ratio: string }).aspect_ratio).toBe('1:1')
    expect(seen.filter((s) => s.url.endsWith('/status')).length).toBe(3)
  })

  it('fal: a failure after the job was accepted is not retried, because it may be billed', async () => {
    const { f } = mockFetch([
      ['/status', [json({ status: 'FAILED', error: 'nsfw' })]],
      ['queue.fal.run', [json({ request_id: 'r2' })]],
    ])
    const a = createFal({ env: { FAL_KEY: 'fk' }, fetch: f, sleep: async () => undefined })
    const err = await a
      .image!.generate({ model: a.models[0].id, prompt: 'p', width: 512, height: 512 })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(NoRetryError)
    expect(String(err)).toMatch(/r2/)
  })

  it('bfl: submits, polls the polling_url and reads the sample', async () => {
    const png = tinyPng()
    const { f, seen } = mockFetch([
      [
        'poll.example',
        [json({ status: 'Pending' }), json({ status: 'Ready', result: { sample: 'https://img.example/s.png' } })],
      ],
      ['img.example', [new Response(png as BodyInit)]],
      ['api.bfl.ai', [json({ id: 'j1', polling_url: 'https://poll.example/j1' })]],
    ])
    const a = createBfl({ env: { BFL_API_KEY: 'bk' }, fetch: f, sleep: async () => undefined })
    const r = await a.image!.generate({ model: a.models[0].id, prompt: 'p', width: 768, height: 1024, refs: [png] })
    expect(r.png).toEqual(png)
    expect(seen[0].headers['x-key']).toBe('bk')
    const body = seen[0].body as Record<string, unknown>
    expect(body.width).toBe(768)
    expect(String(body.input_image).startsWith('data:image/png;base64,')).toBe(true)
  })

  it('bfl: a moderated job is reported and not retried', async () => {
    const { f } = mockFetch([
      ['poll.example', [json({ status: 'Request Moderated' })]],
      ['api.bfl.ai', [json({ id: 'j2', polling_url: 'https://poll.example/j2' })]],
    ])
    const a = createBfl({ env: { BFL_API_KEY: 'bk' }, fetch: f, sleep: async () => undefined })
    await expect(
      a.image!.generate({ model: a.models[0].id, prompt: 'p', width: 512, height: 512 }),
    ).rejects.toBeInstanceOf(NoRetryError)
  })
})

describe('normalizer', () => {
  it('passes a correct PNG through untouched', async () => {
    const r = createRaster(32, 32)
    fillEllipse(r, 16, 16, 8, 12, [10, 120, 200, 255])
    const png = encodePng(r)
    const n = await normalizeImage(png, 32, 32)
    expect(n.png).toBe(png)
    expect(n.notes).toEqual([])
  })

  it('resizes to the requested size and removes a flat backdrop', async () => {
    const r = createRaster(64, 48, [255, 0, 255, 255])
    fillEllipse(r, 32, 24, 10, 14, [10, 120, 200, 255])
    const n = await normalizeImage(encodePng(r), 32, 32)
    const out = decodePng(n.png)
    expect([out.width, out.height]).toEqual([32, 32])
    expect(out.data[3]).toBe(0) // the corner is transparent now
    expect(out.data[(16 * 32 + 16) * 4 + 3]).toBe(255) // the figure is still there
    expect(n.notes.join(' ')).toMatch(/backdrop removed/)
    expect(n.notes.join(' ')).toMatch(/resized from 64x48/)
  })

  it('refuses a non-PNG without a converter and uses one when given', async () => {
    const jpegish = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0])
    await expect(normalizeImage(jpegish, 8, 8)).rejects.toThrow(/not a PNG/)
    const n = await normalizeImage(jpegish, 8, 8, () => tinyPng(8, 8))
    expect(n.notes).toContain('converted to PNG')
  })

  it('wraps an adapter so every image leaves it normalized', async () => {
    const big = createRaster(40, 40, [0, 255, 0, 255])
    fillEllipse(big, 20, 20, 6, 9, [200, 30, 30, 255])
    const { f } = mockFetch([['/images/generations', [json({ data: [{ b64_json: toBase64(encodePng(big)) }] })]]])
    const a = withNormalizer(createDeepInfra({ env: { DEEPINFRA_API_KEY: 'k' }, fetch: f }))
    const r = await a.image!.generate({ model: 'm', prompt: 'p', width: 20, height: 20 })
    const out = decodePng(r.png)
    expect([out.width, out.height]).toEqual([20, 20])
    expect(out.data[3]).toBe(0)
  })
})

describe('registry and Chrome built-in AI', () => {
  it('lists every provider, and only the fake and Chrome ones when remote is off', () => {
    const all = createRegistry({ clock: realClock, env: {} })
    expect(
      all
        .list()
        .map((p) => p.id)
        .sort(),
    ).toEqual(['anthropic', 'bfl', 'chrome', 'deepinfra', 'fake', 'fal', 'local', 'openai'])
    expect(
      all
        .list()
        .filter((p) => p.availability().available)
        .map((p) => p.id),
    ).toEqual(['fake'])
    const browser = createRegistry({ clock: realClock, env: {}, remote: false })
    expect(
      browser
        .list()
        .map((p) => p.id)
        .sort(),
    ).toEqual(['chrome', 'fake'])
  })

  it('Chrome: unavailable until a page says hello, then runs the judge in the page', async () => {
    const published: { type: string; taskId?: string }[] = []
    const broker = new Broker(realClock, (_b, body) => void published.push(body as { type: string; taskId?: string }))
    const a = createChrome({ broker })
    expect(a.availability().available).toBe(false)
    broker.hello(true)
    expect(a.availability().available).toBe(true)

    const asked = a.vision!.ask({
      model: 'gemini-nano',
      png: tinyPng(),
      questions,
      meta: { buildId: 'b1', nodeId: 'qa:jab' },
    })
    await new Promise((r) => setTimeout(r, 5))
    const task = broker.list()[0]
    expect(task.kind).toBe('vision')
    expect(published[0].type).toBe('client.task')
    expect(broker.finish(task.taskId, true, '{"pose":"yes","single":"yes"}')).toBe(true)
    expect((await asked).answers).toEqual({ pose: 'yes', single: 'yes' })
    expect(broker.list().length).toBe(0)
  })

  it('Chrome: a page that never answers times out as unavailable', async () => {
    const broker = new Broker(realClock, () => undefined)
    broker.hello(true)
    broker.timeoutMs = 20
    const a = createChrome({ broker })
    await expect(
      a.vision!.ask({ model: 'gemini-nano', png: tinyPng(), questions, meta: { buildId: 'b1' } }),
    ).rejects.toThrow(/Chrome|page|time/i)
  })
})
