/// <reference lib="webworker" />
// The in-browser runner: the same engine, jobs and fake providers as the server, with memory storage.
// Nothing leaves the tab. Real providers are not loaded here at all.
import { parsePromptPath, promptRegistry } from '../core/prompts'
import { memoryStorage, realClock } from '../runtime/storage'
import { Studio } from '../runtime/studio'
import type { WorkerRequest } from './client'
import { createWorkerHost } from './workerHost'

const files = import.meta.glob('../../prompts/*/*.md', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>
const prompts = promptRegistry(
  Object.entries(files).flatMap(([path, text]) => {
    const p = parsePromptPath(path)
    return p ? [{ ...p, text }] : []
  }),
)
const studio = new Studio({
  storage: memoryStorage(),
  clock: realClock,
  prompts,
  mode: 'browser',
  remote: false,
  storageKind: 'memory (this tab)',
})
const scope = self as unknown as DedicatedWorkerGlobalScope
const host = createWorkerHost(studio, (m) => scope.postMessage(m))

self.onmessage = (m: MessageEvent<WorkerRequest>) => void host(m.data)
