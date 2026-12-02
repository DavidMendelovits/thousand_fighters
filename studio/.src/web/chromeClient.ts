// Page side of the Chrome built-in AI provider: says hello while the Prompt API is usable, and runs the tasks the
// engine hands over. Feature-detected: on browsers without it this does nothing and the judge check is skipped.
import type { BuildView } from '../core/view'
import type { ChromeTextPayload, ChromeVisionPayload } from '../providers/chrome'
import type { StudioClient } from './client'

type Session = { prompt(input: unknown): Promise<string>; destroy?: () => void }
type LanguageModelApi = { availability(o?: unknown): Promise<string>; create(o?: unknown): Promise<Session> }
const api = (): LanguageModelApi | null => (globalThis as { LanguageModel?: LanguageModelApi }).LanguageModel ?? null

export type ChromeStatus = { state: 'missing' | 'downloadable' | 'ready' | 'error'; detail: string }

export async function chromeStatus(): Promise<ChromeStatus> {
  const lm = api()
  if (!lm)
    return {
      state: 'missing',
      detail:
        'This browser has no Prompt API (window.LanguageModel). The judge check is skipped on configs that use it.',
    }
  try {
    const a = await lm.availability({ expectedInputs: [{ type: 'image' }] })
    if (a === 'available') return { state: 'ready', detail: 'Chrome built-in AI is ready.' }
    if (a === 'unavailable')
      return { state: 'missing', detail: 'Chrome reports the on-device model as unavailable on this machine.' }
    return { state: 'downloadable', detail: `Chrome can download the on-device model (${a}). It starts on first use.` }
  } catch (e) {
    return { state: 'error', detail: e instanceof Error ? e.message : String(e) }
  }
}

const fromBase64 = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))

async function runTask(kind: 'text' | 'vision', payload: unknown): Promise<string> {
  const lm = api()
  if (!lm) throw new Error('no Prompt API in this browser')
  if (kind === 'vision') {
    const p = payload as ChromeVisionPayload
    const session = await lm.create({ expectedInputs: [{ type: 'image' }] })
    try {
      const image = new Blob([fromBase64(p.pngBase64) as BlobPart], { type: 'image/png' })
      return await session.prompt([
        {
          role: 'user',
          content: [
            { type: 'text', value: p.instruction },
            { type: 'image', value: image },
          ],
        },
      ])
    } finally {
      session.destroy?.()
    }
  }
  const p = payload as ChromeTextPayload
  const session = await lm.create(p.system ? { initialPrompts: [{ role: 'system', content: p.system }] } : undefined)
  try {
    return await session.prompt(p.prompt)
  } finally {
    session.destroy?.()
  }
}

const started = new Set<string>()
/** Run any client task of this build that nobody has picked up yet. */
export function serveClientTasks(client: StudioClient, view: BuildView): void {
  for (const [taskId, t] of Object.entries(view.clientTasks)) {
    if (t.done || started.has(taskId)) continue
    started.add(taskId)
    runTask(t.kind, t.payload)
      .then(
        (result) => client.call('client.result', { taskId, ok: true, result }),
        (e: unknown) =>
          client.call('client.result', { taskId, ok: false, error: e instanceof Error ? e.message : String(e) }),
      )
      .catch(() => undefined)
  }
}

/** Tell the runner every 20 seconds whether this page can run the model. */
export function startHello(client: StudioClient): () => void {
  let live = true
  const beat = async () => {
    const s = await chromeStatus()
    if (live)
      void client
        .call('client.hello', { chrome: s.state === 'ready' || s.state === 'downloadable' })
        .catch(() => undefined)
  }
  void beat()
  const t = setInterval(beat, 20000)
  return () => {
    live = false
    clearInterval(t)
  }
}
