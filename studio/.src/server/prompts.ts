// Loads the prompt files from disk for tests and node entry points.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promptRegistry, type PromptRegistry } from '../core/prompts'

export function loadPromptsFrom(dir: string): PromptRegistry {
  const files: { key: string; version: string; text: string }[] = []
  for (const key of readdirSync(dir, { withFileTypes: true })) {
    if (!key.isDirectory()) continue
    for (const f of readdirSync(join(dir, key.name)))
      if (f.endsWith('.md'))
        files.push({ key: key.name, version: f.slice(0, -3), text: readFileSync(join(dir, key.name, f), 'utf8') })
  }
  return promptRegistry(files)
}

export const PROMPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'prompts')
export const loadPrompts = (): PromptRegistry => loadPromptsFrom(PROMPTS_DIR)
