// Chrome built-in AI (Gemini Nano through the Prompt API). The model lives in the user's browser, so the engine-side
// adapter does not call anything itself: it hands the request to a broker, the page runs it (chromeClient.ts) and
// posts the answer back. No page connected, or no answer in time, means "unavailable" and the check is skipped.
import { ProviderUnavailableError, type ProviderAdapter } from '../core/ports'
import { judgeInstruction, parseJudge, toBase64 } from './http'

export type ClientTask = {
  buildId?: string
  nodeId?: string
  provider: string
  kind: 'text' | 'vision'
  payload: unknown
}
export interface ClientBroker {
  /** Resolves with the page's answer, rejects with ProviderUnavailableError on timeout. */
  run(task: ClientTask): Promise<unknown>
  /** false when it is known that no page can answer (CLI runs) */
  connected(): boolean
}

export type ChromeVisionPayload = { instruction: string; pngBase64: string }
export type ChromeTextPayload = { system?: string; prompt: string }

export function createChrome(d: { broker?: ClientBroker }): ProviderAdapter {
  const need = (): ClientBroker => {
    if (!d.broker || !d.broker.connected())
      throw new ProviderUnavailableError(
        'Chrome built-in AI needs an open studio page in Chrome with the Prompt API enabled',
      )
    return d.broker
  }
  return {
    id: 'chrome',
    label: 'Chrome built-in AI',
    kind: 'browser',
    env: [],
    capabilities: { text: { streaming: false, json: false }, vision: { multiQuestion: true } },
    models: [
      {
        id: 'gemini-nano',
        port: 'text',
        label: 'Gemini Nano (on device)',
        price: { kind: 'free' },
        priceSource: "runs on the user's machine",
      },
      {
        id: 'gemini-nano',
        port: 'vision',
        label: 'Gemini Nano (on device)',
        price: { kind: 'free' },
        priceSource: "runs on the user's machine",
      },
    ],
    rateLimit: { concurrency: 1 },
    availability: () =>
      d.broker?.connected()
        ? { available: true }
        : { available: false, reason: 'no studio page with the Prompt API is connected' },
    text: {
      async generate(req, onDelta) {
        const payload: ChromeTextPayload = { system: req.system, prompt: req.prompt }
        const text = String(
          await need().run({
            buildId: req.meta?.buildId,
            nodeId: req.meta?.nodeId,
            provider: 'chrome',
            kind: 'text',
            payload,
          }),
        )
        onDelta?.(text)
        return { text, usage: null }
      },
    },
    vision: {
      async ask(req) {
        const payload: ChromeVisionPayload = {
          instruction: judgeInstruction(req.questions),
          pngBase64: toBase64(req.png),
        }
        const text = String(
          await need().run({
            buildId: req.meta?.buildId,
            nodeId: req.meta?.nodeId,
            provider: 'chrome',
            kind: 'vision',
            payload,
          }),
        )
        return { answers: parseJudge(text, req.questions), usage: null }
      },
    },
  }
}
