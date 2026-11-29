// Move fighters between the store (storage.ts: R2 with STORAGE=r2, else ./cms-data) and the local fighters/ folder,
// which is a working copy for paint.py, qa.py and cli.ts and is not committed.
//
//   npx tsx sync.ts pull                  write every current fighter to fighters/<id>.json (+ .png, .paint.json)
//   npx tsx sync.ts push [id ...]         save a new version of each changed fighter in fighters/ (default: all)
//   npx tsx sync.ts list                  every fighter with its current version and how many versions it has
//   npx tsx sync.ts history <id>          one fighter's versions, newest last
//   npx tsx sync.ts use <id> <ver>        make an earlier version current again (nothing is deleted)
//   npx tsx sync.ts retire <id>           take a fighter off the roster (its versions stay)
//   npx tsx sync.ts index                 rebuild index.json from the manifests
// With R2: DOPPLER_CONFIG_DIR=$(mktemp -d) doppler run -- env STORAGE=r2 npx tsx sync.ts ...
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { openStore, manifest, readIndex, rebuildIndex, retire, saveVersion, use } from './storage'

const dir = new URL('./fighters/', import.meta.url).pathname
const s = openStore(), [cmd, ...args] = process.argv.slice(2)
const local = (id: string, ext: string) => existsSync(dir + id + ext) ? readFileSync(dir + id + ext) : undefined
const same = (a?: Buffer, b?: Buffer) => !!a && !!b && a.equals(b)
console.error(`store: ${s.where}`)

if (cmd === 'pull') {
  mkdirSync(dir, { recursive: true })
  for (const f of (await readIndex(s)).fighters) {
    const m = (await manifest(s, f.id))!, v = m.versions.find(x => x.ver === m.current)!
    writeFileSync(dir + f.id + '.json', (await s.get(v.json))!)
    if (v.sheet) writeFileSync(dir + f.id + '.png', (await s.get(v.sheet))!)
    if (v.paint) writeFileSync(dir + f.id + '.paint.json', (await s.get(v.paint))!)
    console.log(`${f.id} ${v.ver}${v.sheet ? ' + sheet' : ''}`)
  }
} else if (cmd === 'push') {
  const ids = args.length ? args : readdirSync(dir).filter(f => f.endsWith('.json') && !f.endsWith('.paint.json')).map(f => f.slice(0, -5))
  for (const id of ids) {
    const json = local(id, '.json'), png = local(id, '.png'), paint = local(id, '.paint.json')
    if (!json) { console.log(`${id}: no fighters/${id}.json`); continue }
    const m = await manifest(s, id), v = m?.versions.find(x => x.ver === m.current)
    const fighter = JSON.parse(json.toString())
    const oldJson = v && await s.get(v.json), oldPng = v?.sheet ? await s.get(v.sheet) : undefined
    const jsonChanged = !oldJson || JSON.stringify(JSON.parse(oldJson.toString())) !== JSON.stringify(fighter)
    const pngChanged = !!png && !same(png, oldPng)
    if (!jsonChanged && !pngChanged) { console.log(`${id}: unchanged (${v!.ver})`); continue }
    const nv = await saveVersion(s, id, { fighter: jsonChanged ? fighter : undefined, raw: jsonChanged ? json : undefined, sheet: pngChanged ? png : undefined, paint: pngChanged ? paint : undefined })
    console.log(`${id}: new version ${nv.ver}${jsonChanged ? ' json' : ''}${pngChanged ? ' sheet' : ''}`)
  }
} else if (cmd === 'list') {
  for (const f of (await readIndex(s)).fighters) { const m = (await manifest(s, f.id))!; console.log(`${f.id}  ${m.current}  ${m.versions.length} version(s)`) }
} else if (cmd === 'history' && args[0]) {
  const m = await manifest(s, args[0]); if (!m) throw new Error(`no fighter ${args[0]}`)
  for (const v of m.versions) console.log(`${v.ver === m.current ? '*' : ' '} ${v.ver}  ${v.json.split('/').at(-2) === v.ver ? 'json' : '    '} ${v.sheet?.includes(v.ver) ? 'sheet' : ''}${v.note ? '  ' + v.note : ''}`)
} else if (cmd === 'use' && args[1]) { await use(s, args[0], args[1]); console.log(`${args[0]} now at ${args[1]}`) }
else if (cmd === 'retire' && args[0]) { await retire(s, args[0]); console.log(`${args[0]} retired`) }
else if (cmd === 'index') console.log(`${(await rebuildIndex(s)).fighters.length} fighters in index.json`)
else { console.log(readFileSync(new URL(import.meta.url).pathname, 'utf8').split('\n').filter(l => l.startsWith('//')).join('\n')); process.exit(1) }
