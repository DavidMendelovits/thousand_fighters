// Builds the Studio for a node process from environment variables. Keys are read here and nowhere else; they are
// never written to events, logs or responses.
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PromptRegistry } from '../core/prompts'
import { memoryStorage, realClock } from '../runtime/storage'
import { Studio } from '../runtime/studio'
import { fsStorage } from './fsStorage'
import { loadPromptsFrom } from './prompts'
import { createRootSim } from './sim'

/** studio/ whether this file runs from .src/server (tsx) or from dist-server (bundle) */
export function studioRoot(): string {
  let d = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(d, 'prompts')) && existsSync(join(d, 'package.json'))) return d
    d = dirname(d)
  }
  return process.cwd()
}

export function bootStudio(
  o: {
    env?: Record<string, string | undefined>
    storage?: 'memory' | 'fs'
    mode?: 'server' | 'cli'
    prompts?: PromptRegistry
    sim?: boolean
  } = {},
): { studio: Studio; root: string; storage: string } {
  const env = o.env ?? process.env
  const root = studioRoot()
  const kind =
    o.storage ??
    (env.STUDIO_STORAGE === 'memory' || env.STUDIO_STORAGE === 'fs' ? env.STUDIO_STORAGE : env.VERCEL ? 'memory' : 'fs')
  const dataDir = resolve(env.STUDIO_DATA_DIR ?? join(root, '.data'))
  const storage = kind === 'fs' ? fsStorage(dataDir) : memoryStorage()
  const gameRoot = resolve(root, '..')
  const sim =
    (o.sim ?? env.STUDIO_SIM !== '0') && existsSync(join(gameRoot, 'validate.ts')) ? createRootSim(gameRoot) : undefined
  const studio = new Studio({
    storage,
    clock: realClock,
    prompts: o.prompts ?? loadPromptsFrom(join(root, 'prompts')),
    env,
    mode: o.mode ?? 'server',
    sim,
    storageKind: kind === 'fs' ? `fs (${dataDir})` : 'memory',
  })
  return { studio, root, storage: kind }
}
