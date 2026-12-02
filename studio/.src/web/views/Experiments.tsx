// Experiments: the same brief through several run configs side by side, with the numbers in one table.
import { useState } from 'react'
import { fmtMetric, type Estimate } from '../../core/metrics'
import type { Moveset } from '../../core/schema'
import type { BuildView } from '../../core/view'
import type { BuildSummary, Experiment, ExperimentResult } from '../../runtime/studio'
import { usePolled, useStudio } from '../store'
import { Err, Status, ago, fmtMs, fmtUsd } from '../ui'

export function Experiments() {
  const { client, meta, go } = useStudio()
  const [text, setText] = useState(meta.sampleBriefs[1] ?? meta.sampleBriefs[0])
  const [picked, setPicked] = useState<string[]>(
    meta.configs
      .filter((c) => c.fake)
      .slice(0, 3)
      .map((c) => c.id),
  )
  const [repeats, setRepeats] = useState(1)
  const [cap, setCap] = useState('')
  const [baseId, setBaseId] = useState('')
  const [moveIds, setMoveIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const list = usePolled(() => client.call<{ experiments: Experiment[] }>('experiment.list', {}), [client], 5000)
  const builds = usePolled(() => client.call<{ builds: BuildSummary[] }>('build.list', {}), [client], null)
  const est = usePolled(
    () =>
      client.call<{ estimates: Record<string, Estimate> }>('estimate', { configIds: meta.configs.map((c) => c.id) }),
    [client, meta],
    null,
  )
  const base = usePolled<BuildView | null>(
    () => (baseId ? client.call<BuildView>('build.get', { buildId: baseId }) : Promise.resolve(null)),
    [client, baseId],
    null,
  )
  const baseMoves =
    (
      base.data?.nodes.moveset?.versions.find(
        (v) => v.n === (base.data?.nodes.moveset.pinned ?? base.data?.nodes.moveset.current),
      )?.output as Moveset | undefined
    )?.moves ?? []

  const ests = picked.map((id) => est.data?.estimates[id])
  const share = baseId && moveIds.length && baseMoves.length ? moveIds.length / baseMoves.length : 1
  const total = ests.every((e) => e && e.usd != null)
    ? ests.reduce((s, e) => s + (e?.usd ?? 0), 0) * repeats * share
    : null
  const toggle = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])
  const start = async () => {
    setBusy(true)
    setError(null)
    try {
      const capUsd = cap.trim() === '' ? undefined : Number(cap)
      const r = await client.call<{ experimentId: string }>(
        'experiment.create',
        baseId
          ? { configIds: picked, repeats, capUsd, baseBuildId: baseId, moveIds: moveIds.length ? moveIds : undefined }
          : { brief: { text, seed: 1 }, configIds: picked, repeats, capUsd },
      )
      go(`#/experiments/${r.experimentId}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="cols">
      <section className="panel grow">
        <h2>New experiment</h2>
        <label>
          Start from
          <select
            value={baseId}
            onChange={(e) => {
              setBaseId(e.target.value)
              setMoveIds([])
            }}
          >
            <option value="">a brief (each config writes its own fighter)</option>
            {builds.data?.builds
              .filter((b) => !b.experimentId)
              .map((b) => (
                <option key={b.id} value={b.id}>
                  an existing build: {b.name ?? b.brief.slice(0, 40)} ({b.configId})
                </option>
              ))}
          </select>
        </label>
        {!baseId && (
          <label>
            Brief
            <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
        )}
        {baseId && (
          <div>
            <p className="dim small">
              Every config gets the same concept, body plan and moveset from that build, so only the art and QA differ.
              Pick moves to rerun a part of it.
            </p>
            <div className="chips">
              {baseMoves.map((m) => (
                <label key={m.id} className="check chip">
                  <input
                    type="checkbox"
                    checked={moveIds.includes(m.id)}
                    onChange={() =>
                      setMoveIds(moveIds.includes(m.id) ? moveIds.filter((x) => x !== m.id) : [...moveIds, m.id])
                    }
                  />{' '}
                  {m.name}
                </label>
              ))}
            </div>
            <div className="dim small">
              {moveIds.length ? `${moveIds.length} of ${baseMoves.length} moves` : 'All moves'}
            </div>
          </div>
        )}
        <h3>Run configs</h3>
        <table className="list tight">
          <thead>
            <tr>
              <th />
              <th>Config</th>
              <th>Models</th>
              <th>Estimate per run</th>
              <th>Ready</th>
            </tr>
          </thead>
          <tbody>
            {meta.configs.map((c) => {
              const e = est.data?.estimates[c.id]
              const blocked = !c.fake && (meta.mode === 'browser' || !meta.allowReal)
              return (
                <tr key={c.id} className={blocked ? 'dimrow' : ''}>
                  <td>
                    <input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
                  </td>
                  <td>
                    <b>{c.label}</b>
                    <div className="dim small">{c.description}</div>
                  </td>
                  <td className="small">
                    {c.ports.text.model}
                    <br />
                    {c.ports.image.model}
                    {c.ports.vision ? (
                      <>
                        <br />
                        judge: {c.ports.vision.model}
                      </>
                    ) : (
                      ''
                    )}
                  </td>
                  <td className="mono">
                    {e ? fmtUsd(e.usd) : ''}
                    {c.fake && <span className="tag">fake</span>}
                    {e && e.unknown.length > 0 && <div className="warn small">no price: {e.unknown.join(', ')}</div>}
                  </td>
                  <td className="small">
                    {blocked ? (
                      <span className="warn">
                        {meta.mode === 'browser' ? 'needs the API server' : 'needs STUDIO_ALLOW_REAL=1'}
                      </span>
                    ) : e && e.unavailable.length ? (
                      <span className="warn">{e.unavailable.join('; ')}</span>
                    ) : (
                      'yes'
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="row">
          <label>
            Runs per config{' '}
            <input
              type="number"
              min={1}
              max={5}
              value={repeats}
              onChange={(e) => setRepeats(Math.max(1, Math.min(5, Number(e.target.value) || 1)))}
              style={{ width: 60 }}
            />
          </label>
          <label>
            Cap per build, USD{' '}
            <input value={cap} onChange={(e) => setCap(e.target.value)} placeholder="default" size={7} />
          </label>
          <span>
            Estimated total: <b>{fmtUsd(total)}</b> for {picked.length * repeats} build
            {picked.length * repeats === 1 ? '' : 's'}
          </span>
        </div>
        <Err>{error}</Err>
        <button className="primary" disabled={busy || picked.length === 0 || (!baseId && !text.trim())} onClick={start}>
          {busy ? 'Starting...' : 'Run experiment'}
        </button>
        <p className="dim small">
          Experiments never reuse cached results, so the timings are real. The same thing from a terminal: npm run exp
          -- --brief "..." --configs a,b,c
        </p>
      </section>
      <section className="panel grow">
        <h2>Experiments</h2>
        <Err>{list.error}</Err>
        <table className="list">
          <tbody>
            {list.data?.experiments.map((x) => (
              <tr key={x.id} onClick={() => go(`#/experiments/${x.id}`)} className="click">
                <td>
                  <b>{x.name}</b>
                  <div className="dim small">{x.brief.text.slice(0, 70)}</div>
                </td>
                <td className="small">
                  {x.configIds.join(', ')}
                  {x.repeats > 1 ? ` x${x.repeats}` : ''}
                  {x.moveIds ? `, ${x.moveIds.length} moves` : ''}
                </td>
                <td className="small dim">{ago(x.createdAt)}</td>
              </tr>
            ))}
            {list.data && list.data.experiments.length === 0 && (
              <tr>
                <td className="dim">None yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </div>
  )
}

export function ExperimentPage({ id }: { id: string }) {
  const { client } = useStudio()
  const [done, setDone] = useState(false)
  const r = usePolled(
    async () => {
      const x = await client.call<ExperimentResult>('experiment.get', { experimentId: id })
      if (x.status === 'done') setDone(true)
      return x
    },
    [client, id],
    done ? null : 700,
  )
  const x = r.data
  if (!x) return <div className="boot">{r.error ?? 'Loading experiment...'}</div>
  const e = x.experiment
  const checks = [...new Set(x.columns.flatMap((c) => c.runs.flatMap((m) => Object.keys(m.qa.byCheck))))].sort()
  const stages = [...new Set(x.columns.flatMap((c) => c.runs.flatMap((m) => m.stages.map((s) => s.kind))))]
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
  return (
    <div>
      <div className="buildbar">
        <div>
          <h1>
            {e.name} <Status s={x.status} />
          </h1>
          <div className="dim small">
            {e.brief.text.slice(0, 120)} · {e.repeats} run{e.repeats > 1 ? 's' : ''} per config
            {e.baseBuildId && (
              <>
                {' '}
                · shares the fighter of <a href={`#/build/${e.baseBuildId}`}>this build</a>
                {e.moveIds ? `, moves ${e.moveIds.join(', ')}` : ''}
              </>
            )}{' '}
            · {ago(e.createdAt)}
          </div>
        </div>
      </div>
      <table className="list compare-table">
        <thead>
          <tr>
            <th>Metric</th>
            {x.columns.map((c) => (
              <th key={c.configId}>
                {c.label}
                {c.fake && <span className="tag">fake</span>}
                <div className="small">
                  {c.buildIds.map((b, i) => (
                    <a key={b} href={`#/build/${b}`}>
                      run {i + 1}{' '}
                    </a>
                  ))}
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Status</td>
            {x.columns.map((c) => (
              <td key={c.configId}>
                {c.runs.map((m, i) => (
                  <Status key={i} s={m.status} />
                ))}
              </td>
            ))}
          </tr>
          <tr>
            <td>Estimate before the run</td>
            {x.columns.map((c) => (
              <td key={c.configId} className="mono">
                {fmtUsd(c.estimate.usd)}
              </td>
            ))}
          </tr>
          {x.rows.map((row) => (
            <tr key={row.id} title={row.note}>
              <td>
                {row.label}
                <span className="dim small">
                  {' '}
                  {row.better === 'lower' ? 'lower is better' : row.better === 'higher' ? 'higher is better' : ''}
                </span>
              </td>
              {row.values.map((v, i) => (
                <td key={i} className={`mono ${row.best.includes(i) ? 'best' : ''}`}>
                  {fmtMetric(row.unit, v)}
                  {row.best.includes(i) && <span className="tag good">best</span>}
                </td>
              ))}
            </tr>
          ))}
          <tr className="sep">
            <td colSpan={x.columns.length + 1}>Time per stage</td>
          </tr>
          {stages.map((k) => (
            <tr key={k}>
              <td>{k}</td>
              {x.columns.map((c) => (
                <td key={c.configId} className="mono">
                  {fmtMs(avg(c.runs.flatMap((m) => m.stages.filter((s) => s.kind === k).map((s) => s.wallMs))))}
                </td>
              ))}
            </tr>
          ))}
          <tr className="sep">
            <td colSpan={x.columns.length + 1}>QA failures by check (failed of run)</td>
          </tr>
          {checks.map((k) => (
            <tr key={k}>
              <td>{k}</td>
              {x.columns.map((c) => {
                const f = c.runs.reduce((s, m) => s + (m.qa.byCheck[k]?.fails ?? 0), 0),
                  n = c.runs.reduce((s, m) => s + (m.qa.byCheck[k]?.runs ?? 0), 0)
                return (
                  <td key={c.configId} className={`mono ${f ? 'warn' : ''}`}>
                    {f} of {n}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="dim small">
        Cost reads "unknown" when any call in the run had no listed price. Thumbs come from the cell grid of each run.
        Open a run to see its frames.
      </p>
    </div>
  )
}
