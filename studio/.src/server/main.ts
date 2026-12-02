// Local API server: `npm run dev` (with vite in front) or `npm start` (serves the built page too).
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from './app'
import { bootStudio } from './boot'

const { studio, root, storage } = bootStudio()
const app = createApp(studio)

const dist = join(root, 'dist')
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.md': 'text/markdown',
}
app.get('*', (c) => {
  if (!existsSync(dist))
    return c.text('The page is not built. Run `npm run dev` for development or `npm run build` first.', 404)
  const rel = normalize(new URL(c.req.url).pathname).replace(/^(\.\.[/\\])+/, '')
  let file = join(dist, rel)
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html')
  return new Response(readFileSync(file) as BodyInit, {
    headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' },
  })
})

const port = Number(process.env.PORT ?? 8787)
serve({ fetch: app.fetch, port }, () => {
  console.log(
    `studio API on http://localhost:${port}  (storage: ${storage}, real providers ${studio.allowReal ? 'allowed' : 'off'})`,
  )
})
