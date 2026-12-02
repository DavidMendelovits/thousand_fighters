// Start a build: brief, run config, cap. Recent builds below.
import { useState } from 'react'
import type { Estimate } from '../../core/metrics'
import type { BuildSummary } from '../../runtime/studio'
import { usePolled, useStudio } from '../store'
import { Err, Status, ago, fmtUsd } from '../ui'

export function ConfigHint({ id, est }: { id: string; est?: Estimate }) {
  const { meta } = useStudio()
  const c = meta.configs.find((x) => x.id === id)
  if (!c) return null
  const needsReal = !c.fake
  return (
    <div className="hint">
      <div>{c.description}</div>
      {est && (
        <div>
          Estimate: <b>{fmtUsd(est.usd)}</b> for about {est.images} images{c.fake ? ' (fake prices)' : ''}.
          {est.unknown.length > 0 && <span className="warn"> No listed price for {est.unknown.join(', ')}.</span>}
        </div>
      )}
      {est && est.unavailable.length > 0 && <div className="warn">Not available: {est.unavailable.join('; ')}</div>}
      {needsReal && meta.mode === 'browser' && (
        <div className="warn">This config calls real providers. The in-browser runner only runs fake configs.</div>
      )}
      {needsReal && meta.mode !== 'browser' && !meta.allowReal && (
        <div className="warn">
          This config calls paid providers. The server refuses it until STUDIO_ALLOW_REAL=1 is set.
        </div>
      )}
    </div>
  )
}

export function Home() {
  const { client, meta, go } = useStudio()
  const [text, setText] = useState(meta.sampleBriefs[0])
  const [archetype, setArchetype] = useState('')
  const [configId, setConfigId] = useState(meta.configs[0]?.id ?? 'fake-fast')
  const [cap, setCap] = useState('')
  const [seed, setSeed] = useState(1)
  const [useCache, setUseCache] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const builds = usePolled(() => client.call<{ builds: BuildSummary[] }>('build.list', {}), [client], 4000)
  const est = usePolled(
    () =>
      client.call<{ estimates: Record<string, Estimate> }>('estimate', { configIds: meta.configs.map((c) => c.id) }),
    [client, meta],
    null,
  )
  const config = meta.configs.find((c) => c.id === configId)

  const start = async () => {
    setBusy(true)
    setError(null)
    try {
      const capUsd = cap.trim() === '' ? undefined : Number(cap)
      if (capUsd !== undefined && !(capUsd >= 0)) throw new Error('The cap must be a number of dollars.')
      const r = await client.call<{ buildId: string }>('build.create', {
        brief: { text, seed, archetype: archetype || undefined },
        configId,
        capUsd,
        useCache,
      })
      go(`#/build/${r.buildId}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="cols">
      <section className="panel grow">
        <h2>New fighter</h2>
        <label>
          Brief
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            placeholder="Who is this fighter?"
          />
        </label>
        <div className="chips">
          {meta.sampleBriefs.map((b) => (
            <button key={b} className="chip" onClick={() => setText(b)}>
              {b.slice(0, 44)}...
            </button>
          ))}
        </div>
        <div className="row">
          <label>
            Archetype
            <select value={archetype} onChange={(e) => setArchetype(e.target.value)}>
              <option value="">none</option>
              {meta.archetypes.map((a) => (
                <option key={a.id} value={a.brief}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Run config
            <select value={configId} onChange={(e) => setConfigId(e.target.value)}>
              {meta.configs.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                  {c.fake ? '' : ' (real)'}
                </option>
              ))}
            </select>
          </label>
          <label>
            Cap, USD
            <input
              value={cap}
              onChange={(e) => setCap(e.target.value)}
              placeholder={config?.fake ? 'none' : '20'}
              inputMode="decimal"
              size={6}
            />
          </label>
          <label>
            Seed
            <input
              type="number"
              value={seed}
              onChange={(e) => setSeed(Number(e.target.value) || 1)}
              style={{ width: 70 }}
            />
          </label>
          <label className="check">
            <input type="checkbox" checked={useCache} onChange={(e) => setUseCache(e.target.checked)} /> reuse cached
            results
          </label>
        </div>
        <ConfigHint id={configId} est={est.data?.estimates[configId]} />
        <Err>{error}</Err>
        <button className="primary" disabled={busy || !text.trim()} onClick={start}>
          {busy ? 'Starting...' : 'Build fighter'}
        </button>
        <p className="dim small">
          A build is a graph of small jobs. Each streams its progress. A call that would cross the cap is never sent.
        </p>
      </section>
      <section className="panel grow">
        <h2>Recent builds</h2>
        <Err>{builds.error}</Err>
        {builds.data && !builds.data.builds.length && <p className="dim">No builds yet.</p>}
        <table className="list">
          <tbody>
            {builds.data?.builds
              .filter((b) => !b.experimentId)
              .slice(0, 30)
              .map((b) => (
                <tr key={b.id} onClick={() => go(`#/build/${b.id}`)}>
                  <td>
                    <Status s={b.status} />
                  </td>
                  <td>
                    <b>{b.name ?? 'unnamed'}</b>
                    <div className="dim small">{b.brief}</div>
                  </td>
                  <td>{b.configId}</td>
                  <td>
                    {fmtUsd(b.spentUsd)}
                    {b.unknownCalls ? ' + unknown' : ''}
                  </td>
                  <td className="dim">{ago(b.createdAt)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </section>
    </div>
  )
}
