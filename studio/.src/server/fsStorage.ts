// Filesystem storage for local development: everything under one directory (studio/.data by default, gitignored).
//   blobs/<hash>            content-addressed bytes, plus <hash>.mime
//   docs/<collection>/<id>.json
//   events/<stream>.jsonl   append-only, one event per line
// The same three interfaces map onto R2 (blobs) and Postgres (docs, events) for a deployed run: see durable.ts.
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { StoragePort } from '../core/ports'

const safe = (s: string) => encodeURIComponent(s).replace(/\*/g, '%2A')

export function fsStorage(root: string): StoragePort {
  const made = new Set<string>()
  const dir = async (...parts: string[]) => {
    const d = join(root, ...parts)
    if (!made.has(d)) {
      await mkdir(d, { recursive: true })
      made.add(d)
    }
    return d
  }
  const read = async (path: string): Promise<Buffer | null> =>
    readFile(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null
      throw e
    })
  // event streams are kept in memory once read: this process is the only writer
  const streams = new Map<string, Promise<{ rev: number }[]>>()
  const stream = (name: string) => {
    let s = streams.get(name)
    if (!s) {
      s = dir('events')
        .then((d) => read(join(d, `${safe(name)}.jsonl`)))
        .then((buf) =>
          buf
            ? buf
                .toString('utf8')
                .split('\n')
                .filter(Boolean)
                .map((l) => JSON.parse(l) as { rev: number })
            : [],
        )
      streams.set(name, s)
    }
    return s
  }
  let tail: Promise<unknown> = Promise.resolve()
  return {
    blobs: {
      async put(bytes, mime) {
        const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 40)
        const d = await dir('blobs')
        if (!(await read(join(d, `${hash}.mime`)))) {
          await writeFile(join(d, hash), bytes)
          await writeFile(join(d, `${hash}.mime`), mime)
        }
        return hash
      },
      async get(hash) {
        if (!/^[a-f0-9]{8,64}$/.test(hash)) return null
        const d = await dir('blobs')
        const [bytes, mime] = await Promise.all([read(join(d, hash)), read(join(d, `${hash}.mime`))])
        return bytes
          ? { bytes: new Uint8Array(bytes), mime: mime?.toString('utf8') ?? 'application/octet-stream' }
          : null
      },
    },
    docs: {
      async get<T>(c: string, id: string) {
        const buf = await read(join(await dir('docs', safe(c)), `${safe(id)}.json`))
        return buf ? (JSON.parse(buf.toString('utf8')) as T) : null
      },
      async put<T>(c: string, id: string, value: T) {
        await writeFile(join(await dir('docs', safe(c)), `${safe(id)}.json`), JSON.stringify(value))
      },
      async list<T>(c: string) {
        const d = await dir('docs', safe(c))
        const out: T[] = []
        for (const f of await readdir(d))
          if (f.endsWith('.json')) {
            const buf = await read(join(d, f))
            if (buf) out.push(JSON.parse(buf.toString('utf8')) as T)
          }
        return out
      },
    },
    events: {
      async append(name, es) {
        const list = await stream(name)
        list.push(...es)
        const d = await dir('events')
        tail = tail.then(() =>
          appendFile(join(d, `${safe(name)}.jsonl`), es.map((e) => JSON.stringify(e)).join('\n') + '\n'),
        )
        await tail
      },
      async after<E extends { rev: number }>(name: string, rev: number) {
        return ((await stream(name)) as E[]).filter((e) => e.rev > rev)
      },
    },
  }
}
