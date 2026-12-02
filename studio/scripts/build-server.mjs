// Bundles the API server and the Vercel function to plain JS, so production needs no TypeScript loader.
import { readFileSync, readdirSync } from 'node:fs'
import { build } from 'esbuild'

const prompts = readdirSync('prompts', { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .flatMap((d) =>
    readdirSync(`prompts/${d.name}`)
      .filter((f) => f.endsWith('.md'))
      .map((f) => ({ key: d.name, version: f.slice(0, -3), text: readFileSync(`prompts/${d.name}/${f}`, 'utf8') })),
  )

const common = { bundle: true, platform: 'node', format: 'esm', target: 'node20', sourcemap: true, logLevel: 'info' }
// the node server keeps its packages external (they are installed beside it)
await build({ ...common, entryPoints: ['.src/server/main.ts'], outfile: 'dist-server/main.mjs', packages: 'external' })
await build({ ...common, entryPoints: ['.src/cli/exp.ts'], outfile: 'dist-server/exp.mjs', packages: 'external' })
// the Vercel function is one file with everything inside
await build({
  ...common,
  entryPoints: ['.src/server/vercel.ts'],
  outfile: 'api/_studio.mjs',
  define: { __STUDIO_PROMPTS__: JSON.stringify(prompts) },
})
