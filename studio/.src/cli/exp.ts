// Experiment runner: the same thing the Experiments page does, from a terminal.
//   npm run exp -- --brief "a tired lighthouse keeper" --configs fake-fast,fake-flaky,fake-slow --cap 5
import { fmtMetric, fmtUsd } from '../core/metrics'
import { bootStudio } from '../server/boot'

export type ExpArgs = {
  brief: string
  configs: string[]
  cap: number | null
  repeats: number
  json: boolean
  save: boolean
  seed: number
  help: boolean
}

export function parseArgs(argv: string[]): ExpArgs {
  const a: ExpArgs = { brief: '', configs: [], cap: null, repeats: 1, json: false, save: false, seed: 1, help: false }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i],
      v = () => {
        const x = argv[++i]
        if (x === undefined) throw new Error(`${k} needs a value`)
        return x
      }
    if (k === '--brief') a.brief = v()
    else if (k === '--configs')
      a.configs = v()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    else if (k === '--cap') {
      a.cap = Number(v())
      if (!Number.isFinite(a.cap) || a.cap < 0) throw new Error('--cap needs a number of dollars')
    } else if (k === '--repeats') a.repeats = Math.max(1, Math.min(5, Number(v()) || 1))
    else if (k === '--seed') a.seed = Number(v()) || 1
    else if (k === '--json') a.json = true
    else if (k === '--save') a.save = true
    else if (k === '--help' || k === '-h') a.help = true
    else throw new Error(`unknown option ${k}`)
  }
  return a
}

const HELP = `Usage: npm run exp -- --brief "<text>" --configs a,b,c [--cap <usd>] [--repeats n] [--seed n] [--json] [--save]

  --brief    the fighter brief every config gets
  --configs  run config ids, comma separated (see the Configs page or studio/.src/core/configs.ts)
  --cap      hard cap in dollars per build. Calls that would cross it are not sent.
  --repeats  runs per config (default 1)
  --json     print the result as JSON instead of a table
  --save     keep the builds in studio/.data so the page can open them (default: memory only)

Configs that call paid providers need STUDIO_ALLOW_REAL=1 and the provider keys in the environment.`

const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length))

export async function runExp(argv: string[], out: (line: string) => void = console.log): Promise<number> {
  const a = parseArgs(argv)
  if (a.help || !a.brief || !a.configs.length) {
    out(HELP)
    return a.help ? 0 : 2
  }
  const { studio } = bootStudio({ storage: a.save ? 'fs' : 'memory', mode: 'cli' })
  const est = (await studio.call('estimate', { configIds: a.configs })) as {
    estimates: Record<
      string,
      { usd: number | null; images: number; unknown: string[]; unavailable: string[]; fake: boolean }
    >
  }
  if (!a.json) {
    out('Estimate per build (from the price table):')
    for (const id of a.configs) {
      const e = est.estimates[id]
      out(
        `  ${pad(id, 18)} ${pad(fmtUsd(e.usd), 9)} ${e.images} images${e.fake ? '  (fake prices)' : ''}${e.unknown.length ? `  unknown price: ${e.unknown.join(', ')}` : ''}${e.unavailable.length ? `  NOT AVAILABLE: ${e.unavailable.join('; ')}` : ''}`,
      )
    }
    out(a.cap != null ? `Cap: ${fmtUsd(a.cap)} per build.` : 'No cap set.')
  }
  const { experimentId } = await studio.createExperiment({
    brief: { text: a.brief, seed: a.seed },
    configIds: a.configs,
    repeats: a.repeats,
    capUsd: a.cap,
  })
  const res = await studio.experimentDone(experimentId)
  if (a.json) {
    out(JSON.stringify(res, null, 2))
    return res.columns.every((c) => c.runs.every((r) => r.status === 'done')) ? 0 : 1
  }
  const w = Math.max(14, ...a.configs.map((c) => c.length + 2))
  out('')
  out(`Experiment ${experimentId}: "${a.brief.slice(0, 60)}"`)
  out(pad('', 28) + res.columns.map((c) => pad(c.configId, w)).join(''))
  out(pad('Status', 28) + res.columns.map((c) => pad([...new Set(c.runs.map((r) => r.status))].join('/'), w)).join(''))
  for (const row of res.rows)
    out(
      pad(row.label, 28) +
        row.values.map((v, i) => pad(fmtMetric(row.unit, v) + (row.best.includes(i) ? ' *' : ''), w)).join(''),
    )
  out('')
  out('* best in its row. Cost shows "unknown" when any call had no listed price.')
  if (res.columns.some((c) => c.fake)) out('Fake configs: latency and prices are made up.')
  return res.columns.every((c) => c.runs.every((r) => r.status === 'done')) ? 0 : 1
}

if (process.argv[1] && /exp\.(ts|mjs|js)$/.test(process.argv[1])) {
  runExp(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(e instanceof Error ? e.message : e)
      process.exit(2)
    },
  )
}
