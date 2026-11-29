// Fighter storage for the CMS (dev server and scripts, Node only). Ported from v1's cms/storage (R2CmsStorage,
// FileCmsStorage on branch DM/cms-admin-platform): one object-store interface, a local folder or a Cloudflare R2 bucket.
//
// Key layout, the same in both:
//   fighters/<id>/versions/<ver>/fighter.json   every save is a new version; versions are never rewritten
//   fighters/<id>/versions/<ver>/sheet.png      only in versions that changed the painted sheet
//   fighters/<id>/versions/<ver>/paint.json     paint.py's run log for that sheet, when there is one
//   fighters/<id>/manifest.json                 { id, current, versions: [{ ver, at, json, sheet }] }
//   index.json                                  { fighters: FighterDef[], sheets: { id: key } }, current versions only
// The game reads index.json (one fetch) and loads sheets by key, so production needs only the bucket's public URL.
//
// Env: STORAGE=r2 with R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY (and R2_PUBLIC_BASE_URL for
// links). Anything else uses the local folder STORAGE_DIR (default ./cms-data, not committed).
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'

export interface Store {
  get(key: string): Promise<Buffer | undefined>
  put(key: string, body: Buffer, type: string): Promise<void>
  list(prefix: string): Promise<string[]>
  del(key: string): Promise<void>
  where: string
}

export function safeKey(key: string) {
  const k = posix.normalize(key.replaceAll('\\', '/')).replace(/^\/+/, '')
  if (!k || k === '.' || k.startsWith('../') || k.includes('/../') || k === '..') throw new Error(`unsafe key: ${key}`)
  return k
}

export function fileStore(root: string): Store {
  return {
    where: root,
    async get(key) { const p = join(root, safeKey(key)); return existsSync(p) ? readFileSync(p) : undefined },
    async put(key, body) { const p = join(root, safeKey(key)); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, body) },
    async del(key) { rmSync(join(root, safeKey(key)), { force: true }) },
    async list(prefix) {
      const out: string[] = [], walk = (d: string, rel: string) => {
        if (!existsSync(d)) return
        for (const f of readdirSync(d)) statSync(join(d, f)).isDirectory() ? walk(join(d, f), rel + f + '/') : out.push(rel + f)
      }
      walk(root, ''); return out.filter(k => k.startsWith(prefix)).sort()
    },
  }
}

const need = (name: string) => { const v = process.env[name]?.trim(); if (!v) throw new Error(`${name} is required for STORAGE=r2`); return v }
const missing = (e: any) => e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404

export function r2Store(): Store {
  const account = need('R2_ACCOUNT_ID'), Bucket = need('R2_BUCKET')
  const s3 = new S3Client({
    region: 'auto', endpoint: process.env.R2_ENDPOINT ?? `https://${account}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: need('R2_ACCESS_KEY_ID'), secretAccessKey: need('R2_SECRET_ACCESS_KEY') },
  })
  return {
    where: `r2://${Bucket}`,
    async get(key) {
      try { const r = await s3.send(new GetObjectCommand({ Bucket, Key: safeKey(key) })); return Buffer.from(await r.Body!.transformToByteArray()) }
      catch (e) { if (missing(e)) return undefined; throw e }
    },
    async put(key, Body, ContentType) {
      // index.json and manifests change on every save, so they must not be cached long; versions never change
      const CacheControl = /\/versions\//.test(key) ? 'public, max-age=31536000, immutable' : 'no-cache'
      await s3.send(new PutObjectCommand({ Bucket, Key: safeKey(key), Body, ContentType, CacheControl }))
    },
    async del(key) { await s3.send(new DeleteObjectCommand({ Bucket, Key: safeKey(key) })) },
    async list(prefix) {
      const out: string[] = []; let ContinuationToken: string | undefined
      do {
        const r = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: prefix || undefined, ContinuationToken }))
        for (const o of r.Contents ?? []) if (o.Key) out.push(o.Key)
        ContinuationToken = r.NextContinuationToken
      } while (ContinuationToken)
      return out.sort()
    },
  }
}

export const openStore = (): Store => process.env.STORAGE === 'r2' ? r2Store() : fileStore(process.env.STORAGE_DIR ?? join(process.cwd(), 'cms-data'))

// ---- fighters on top of a store -----------------------------------------------------------------------------
export type Version = { ver: string; at: string; json: string; sheet: string | null; paint?: string; note?: string }
export type Manifest = { id: string; current: string; versions: Version[] }
export type Index = { fighters: { id: string; [k: string]: unknown }[]; sheets: Record<string, string> }
type Fighter = Index['fighters'][number]

const ID = /^[a-z0-9_]{1,40}$/
const json = (v: unknown) => Buffer.from(JSON.stringify(v, null, 2) + '\n')
const read = async <T>(s: Store, key: string) => { const b = await s.get(key); return b ? JSON.parse(b.toString()) as T : undefined }
// sortable, unique enough for one editor, and safe in a key: 2026-11-29T23-04-05-123Z
const stamp = (d = new Date()) => d.toISOString().replace(/[:.]/g, '-')

export const manifest = (s: Store, id: string) => read<Manifest>(s, `fighters/${id}/manifest.json`)
export async function readIndex(s: Store): Promise<Index> { return await read<Index>(s, 'index.json') ?? { fighters: [], sheets: {} } }

/** Save a new version. Pass the fighter JSON, a new sheet, or both; whatever is left out carries over from the current version. */
export async function saveVersion(s: Store, id: string, change: { fighter?: Fighter; raw?: Buffer; sheet?: Buffer; paint?: Buffer; note?: string }, at = new Date()): Promise<Version> {
  if (!ID.test(id)) throw new Error('bad id')
  if (change.fighter && change.fighter.id !== id) throw new Error('id mismatch')
  if (change.sheet && change.sheet.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  const m = await manifest(s, id), cur = m?.versions.find(v => v.ver === m.current)
  if (!change.fighter && !cur) throw new Error(`no fighter ${id} to attach a sheet to`)
  let ver = stamp(at); while (m?.versions.some(v => v.ver === ver)) ver = stamp(at = new Date(at.getTime() + 1))
  const base = `fighters/${id}/versions/${ver}/`
  const v: Version = { ver, at: at.toISOString(), json: change.fighter ? base + 'fighter.json' : cur!.json, sheet: change.sheet ? base + 'sheet.png' : cur?.sheet ?? null }
  if (change.paint) v.paint = base + 'paint.json'; else if (!change.sheet && cur?.paint) v.paint = cur.paint
  if (change.note) v.note = change.note
  if (change.fighter) await s.put(v.json, change.raw ?? json(change.fighter), 'application/json') // raw keeps a hand-formatted file as written
  if (change.sheet) await s.put(v.sheet!, change.sheet, 'image/png')
  if (change.paint) await s.put(v.paint!, change.paint, 'application/json')
  await s.put(`fighters/${id}/manifest.json`, json({ id, current: ver, versions: [...(m?.versions ?? []), v] }), 'application/json')
  await rebuildIndex(s)
  return v
}

/** Point a fighter back at an earlier version. Nothing is deleted; the next save builds on that version. */
export async function use(s: Store, id: string, ver: string) {
  const m = await manifest(s, id)
  if (!m?.versions.some(v => v.ver === ver)) throw new Error(`${id} has no version ${ver}`)
  await s.put(`fighters/${id}/manifest.json`, json({ ...m, current: ver }), 'application/json')
  await rebuildIndex(s)
}

/** Retire a fighter from the roster. Its versions stay in the bucket; only the manifest's current pointer goes. */
export async function retire(s: Store, id: string) {
  if (!ID.test(id)) throw new Error('bad id')
  const m = await manifest(s, id)
  if (m) await s.put(`fighters/${id}/manifest.json`, json({ ...m, current: '' }), 'application/json')
  await rebuildIndex(s)
}

/** index.json: every fighter's current version, in one file the game fetches. */
export async function rebuildIndex(s: Store) {
  const ids = [...new Set((await s.list('fighters/')).filter(k => k.endsWith('/manifest.json')).map(k => k.split('/')[1]))]
  const idx: Index = { fighters: [], sheets: {} }
  for (const id of ids) {
    const m = await manifest(s, id), v = m?.versions.find(x => x.ver === m.current)
    if (!v) continue
    const f = await read<Fighter>(s, v.json)
    if (!f) throw new Error(`${id}: ${v.json} is missing`)
    idx.fighters.push(f); if (v.sheet) idx.sheets[id] = v.sheet
  }
  idx.fighters.sort((a, b) => a.id.localeCompare(b.id))
  await s.put('index.json', json(idx), 'application/json')
  return idx
}
