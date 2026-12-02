// Prompts are versioned files (prompts/<key>/<version>.md). A change is a new version, never an edit in place,
// so a cache key that names a version always means the same text.
import { hashOf } from './util'

export type PromptFile = { key: string; version: string; text: string; hash: string }

export interface PromptRegistry {
  get(key: string, version: string): PromptFile | undefined
  list(): PromptFile[]
}

export function promptRegistry(files: { key: string; version: string; text: string }[]): PromptRegistry {
  const all = files
    .map((f) => ({ ...f, hash: hashOf(f.text) }))
    .sort((a, b) => (a.key + a.version).localeCompare(b.key + b.version))
  const byId = new Map(all.map((f) => [`${f.key}/${f.version}`, f]))
  return { get: (k, v) => byId.get(`${k}/${v}`), list: () => all }
}

/** 'prompts/concept/v1.md' -> { key: 'concept', version: 'v1' } */
export function parsePromptPath(path: string): { key: string; version: string } | null {
  const m = /([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_.-]+)\.md$/.exec(path.replace(/\\/g, '/'))
  return m ? { key: m[1], version: m[2] } : null
}

/** Fill {{name}} slots. Unknown slots are left as they are so a missing variable is visible in the prompt. */
export function renderPrompt(text: string, vars: Record<string, string | number | undefined>): string {
  return text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (all, name: string) =>
    vars[name] === undefined ? all : String(vars[name]),
  )
}
