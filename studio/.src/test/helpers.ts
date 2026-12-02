// Shared test setup: a Studio on memory storage with the real prompt files and the fake provider, no latency.
import { configById } from '../core/configs'
import type { Moveset } from '../core/schema'
import type { RunConfig } from '../core/types'
import { outputOf, type BuildView } from '../core/view'
import { memoryStorage, realClock } from '../runtime/storage'
import { Studio, type StudioDeps } from '../runtime/studio'
import { createApp } from '../server/app'
import { loadPrompts } from '../server/prompts'

export const prompts = loadPrompts()

export function testStudio(o: Partial<StudioDeps> = {}) {
  const storage = memoryStorage()
  const studio = new Studio({ storage, clock: realClock, prompts, mode: 'server', env: {}, ...o })
  return { studio, storage, app: createApp(studio) }
}

type Defects = NonNullable<NonNullable<RunConfig['params']['fake']>['defects']>

/** fake-fast with no latency, fewer moves and only the defects a test asks for */
export function fastConfig(
  o: { id?: string; moves?: number; defects?: Defects; vision?: boolean; patch?: (c: RunConfig) => void } = {},
): RunConfig {
  const base = structuredClone(configById('fake-fast')!)
  base.id = o.id ?? 'test-fast'
  base.label = base.id
  base.params.moves = o.moves ?? 3
  base.params.fake = { latencyMs: 0, jitter: 0, defects: o.defects ?? {} }
  if (o.vision === false) base.ports.vision = null
  o.patch?.(base)
  return base
}

export async function runBuild(
  studio: Studio,
  config: RunConfig,
  o: { capUsd?: number | null; useCache?: boolean; text?: string } = {},
): Promise<BuildView> {
  const { buildId } = await studio.createBuild({
    brief: { text: o.text ?? 'a tired lighthouse keeper', seed: 1 },
    config,
    capUsd: o.capUsd,
    useCache: o.useCache,
  })
  await studio.engine.whenIdle(buildId)
  return studio.view(buildId)
}

export const movesOf = (v: BuildView) => outputOf<Moveset>(v, 'moveset')!.moves
export const failedCells = (v: BuildView): Record<string, string[]> => {
  const out: Record<string, string[]> = {}
  for (const [m, cells] of Object.entries(v.qa))
    for (const [f, c] of Object.entries(cells)) if (c.failed.length) out[`${m}:${f}`] = c.failed
  return out
}
