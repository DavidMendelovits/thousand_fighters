// Dev server + the whole "CMS". Fighters live in a store (storage.ts): Cloudflare R2 with STORAGE=r2, else the local
// folder ./cms-data. Every save is a new version; the game reads the store's index.json.
// Production: with VITE_ASSETS_URL (the bucket's public URL) the game reads index.json and sheets straight from R2 and
// the build ships no fighters. Without it, the build copies the store's current fighters into fighters.json and
// fighters/<id>.png as before.
import { defineConfig } from 'vite'
import { openStore, readIndex, saveVersion, retire } from './storage'

export default defineConfig(({ command }) => ({
  build: { rollupOptions: { input: { studio: new URL('./index.html', import.meta.url).pathname, roster: new URL('./roster.html', import.meta.url).pathname } } },
  server: { port: 5180, allowedHosts: ['.ts.net'], watch: { ignored: ['**/fighters/**', '**/cms-data/**'] } },
  plugins: [{
    name: 'fighters-api',
    async generateBundle() {
      if (command !== 'build' || process.env.VITE_ASSETS_URL) return
      const s = openStore(), idx = await readIndex(s)
      this.emitFile({ type: 'asset', fileName: 'fighters.json', source: JSON.stringify(idx.fighters) })
      for (const [id, key] of Object.entries(idx.sheets)) this.emitFile({ type: 'asset', fileName: `fighters/${id}.png`, source: (await s.get(key))! })
    },
    configureServer(server) {
      const s = openStore()
      server.config.logger.info(`fighters: ${s.where}`)
      // painted sheets at the same path the production build uses
      server.middlewares.use('/fighters', async (req, res, next) => {
        const id = /^\/([a-z0-9_]{1,40})\.png/.exec(req.url ?? '')?.[1], key = id && (await readIndex(s)).sheets[id]
        const png = key ? await s.get(key) : undefined
        if (!png) return next()
        res.setHeader('content-type', 'image/png'); res.setHeader('cache-control', 'no-cache'); res.end(png)
      })
      server.middlewares.use('/api', async (req, res) => {
        const [, kind, id] = (req.url ?? '').split('?')[0].split('/')
        const send = (code: number, body: unknown) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
        try {
          if (req.method === 'GET' && kind === 'fighters' && !id) return send(200, (await readIndex(s)).fighters)
          if (!/^[a-z0-9_]{1,40}$/.test(id ?? '') || (kind !== 'fighters' && kind !== 'atlas')) return send(400, { error: 'bad path' })
          if (req.method === 'DELETE') { await retire(s, id); return send(200, {}) }
          if (req.method !== 'PUT') return send(405, { error: 'method' })
          const chunks: Buffer[] = []; let size = 0
          for await (const c of req) { size += c.length; if (size > 40e6) return send(413, { error: 'too big' }); chunks.push(c) }
          const body = Buffer.concat(chunks)
          const v = kind === 'atlas' ? await saveVersion(s, id, { sheet: body }) : await saveVersion(s, id, { fighter: JSON.parse(body.toString()) })
          send(200, { ver: v.ver })
        } catch (e) { send(400, { error: String(e) }) }
      })
    },
  }],
}))
