// Where the roster comes from. The dev server reads the fighter store live through /api (and can save).
// Production reads the store's index.json from the bucket's public URL (VITE_ASSETS_URL), or, in a build without
// one, the static fighters.json the build copied.
import type { FighterDef } from './kit'

const ASSETS = (import.meta.env.VITE_ASSETS_URL as string | undefined)?.replace(/\/$/, '')
const remote = !import.meta.env.DEV && !!ASSETS
let sheets: Record<string, string> = {}

export async function loadFighters(): Promise<FighterDef[]> {
  const url = import.meta.env.DEV ? '/api/fighters' : remote ? `${ASSETS}/index.json` : '/fighters.json'
  const r = await fetch(url, { cache: 'no-cache' })
  if (!r.ok) throw new Error(`GET ${url}: ${r.status}`)
  const body = await r.json()
  if (Array.isArray(body)) return body
  sheets = body.sheets ?? {}
  return body.fighters
}

/** Painted sprite sheet for a fighter with `atlas: true`: the current version's sheet in the bucket, or /fighters/<id>.png. */
export const sheetUrl = (id: string) => remote && sheets[id] ? `${ASSETS}/${sheets[id]}` : `/fighters/${id}.png`
