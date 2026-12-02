// The Build view: the job graph filling in live. Concept text streams token by token, moves appear, frames land
// one by one, QA marks each cell. Click any node for its detail.
import { useEffect, useMemo, useState } from 'react'
import type { MovesetScore } from '../../core/moveset-score'
import { phases, type BodyPlan, type Moveset } from '../../core/schema'
import type { FramesOut, NormalizeOut, ReferenceOut } from '../../core/types'
import { outputOf, type BuildView, type NodeView } from '../../core/view'
import type { ConceptOut, ExportOut } from '../../jobs/pipeline'
import { serveClientTasks } from '../chromeClient'
import { useBuild, useStudio } from '../store'
import { AssetImg, AssetLink, Bar, Cost, Err, Status, fmtMs, fmtUsd } from '../ui'
import { CellGrid } from './CellGrid'
import { Gym } from './Gym'
import { NodeDetail } from './NodeDetail'

const TABS: [string, string][] = [
  ['build', 'Build'],
  ['cells', 'Cell grid'],
  ['gym', 'Gym'],
  ['ledger', 'Ledger'],
]

function NodeCard({
  n,
  onOpen,
  children,
  wide,
}: {
  n: NodeView | undefined
  onOpen: (id: string) => void
  children?: React.ReactNode
  wide?: boolean
}) {
  if (!n) return null
  const v = n.versions.find((x) => x.n === (n.pinned ?? n.current))
  return (
    <div className={`node node-${n.status} ${wide ? 'wide' : ''}`} onClick={() => onOpen(n.id)}>
      <div className="node-head">
        <Status s={n.status} text={false} />
        <b>{n.label}</b>
        {n.pinned != null && <span className="tag">pinned v{n.pinned}</span>}
        {v?.cached && <span className="tag">cached</span>}
        <span className="dim small right">
          {n.model ?? v?.model ?? ''}
          {v
            ? ` · ${fmtMs(v.durationMs)}${v.costUsd == null ? ' · cost unknown' : v.costUsd ? ` · ${fmtUsd(v.costUsd)}` : ''}`
            : ''}
        </span>
      </div>
      {n.status === 'failed' && <div className="err small">{n.error}</div>}
      {n.note && n.status === 'running' && <div className="dim small">{n.note}</div>}
      {children}
    </div>
  )
}

function ScoreCard({ s }: { s: MovesetScore }) {
  return (
    <div className="scorecard">
      <Bar v={s.overall} label="overall" />
      <Bar v={s.parts.bands} label="frame bands" />
      <Bar v={s.parts.routes} label="routes" />
      <Bar v={s.parts.coverage} label="coverage" />
      <Bar v={s.parts.balance} label="balance" />
      <div className="small dim">
        {s.stats.routesFound} routes, best does {s.stats.bestComboDamage} damage, fastest startup{' '}
        {s.stats.fastestStartup}f
      </div>
      {s.sim && (
        <div className={`small ${s.sim.status === 'failed' ? 'warn' : 'dim'}`}>
          Sim validator: {s.sim.status}. {s.sim.detail}
        </div>
      )}
      {s.findings
        .filter((f) => f.severity !== 'info')
        .slice(0, 6)
        .map((f, i) => (
          <div key={i} className={`small ${f.severity === 'error' ? 'err-text' : 'warn'}`}>
            {f.moveId ? `${f.moveId}: ` : ''}
            {f.text}
          </div>
        ))}
      {s.findings
        .filter((f) => f.area === 'review')
        .slice(0, 3)
        .map((f, i) => (
          <div key={`r${i}`} className="small dim">
            Review: {f.text}
          </div>
        ))}
    </div>
  )
}

function BuildTab({ view, onOpen, go }: { view: BuildView; onOpen: (id: string) => void; go: (tab: string) => void }) {
  const n = view.nodes
  const concept = outputOf<ConceptOut>(view, 'concept'),
    body = outputOf<BodyPlan>(view, 'bodyPlan'),
    ms = outputOf<Moveset>(view, 'moveset')
  const score = outputOf<MovesetScore>(view, 'movesetScore'),
    ref = outputOf<ReferenceOut>(view, 'referenceSheet'),
    exp = outputOf<ExportOut>(view, 'export')
  const liveRef = n.referenceSheet?.artifacts['0']?.hash
  return (
    <div className="build">
      <div className="grid-top">
        <NodeCard n={n.concept} onOpen={onOpen} wide>
          {concept ? (
            <div>
              <h3>
                {concept.concept.name}{' '}
                <span className="swatches">
                  {Object.values(concept.concept.palette).map((c) => (
                    <i key={c} style={{ background: c }} />
                  ))}
                </span>
              </h3>
              <p className="prose">{concept.prose || concept.concept.bio}</p>
            </div>
          ) : (
            <p className="prose stream">
              {n.concept?.text}
              <span className="caret" />
            </p>
          )}
        </NodeCard>
        <NodeCard n={n.referenceSheet} onOpen={onOpen}>
          <div className="refimg">
            <AssetImg hash={ref?.hash ?? liveRef} />
          </div>
        </NodeCard>
        <NodeCard n={n.bodyPlan} onOpen={onOpen}>
          {body ? (
            <div className="small">
              {body.plan}, {body.bones.length} bones, stands {body.referenceHeight}px. Bulk {body.proportions.bulk},
              reach {body.proportions.reach}.
            </div>
          ) : (
            <pre className="stream small">{n.bodyPlan?.text.slice(-300)}</pre>
          )}
        </NodeCard>
        <NodeCard n={n.movesetScore} onOpen={onOpen}>
          {score && <ScoreCard s={score} />}
        </NodeCard>
      </div>
      <NodeCard n={n.moveset} onOpen={onOpen} wide>
        {!ms && n.moveset?.text && <pre className="stream small">{n.moveset.text.slice(-500)}</pre>}
      </NodeCard>
      {ms && (
        <table className="moves">
          <thead>
            <tr>
              <th>Move</th>
              <th>Input</th>
              <th title="startup / active / recovery, in 60Hz ticks">Frames</th>
              <th>Dmg</th>
              <th title="advantage on hit / on block">Adv</th>
              <th>Jobs</th>
              <th>Art</th>
            </tr>
          </thead>
          <tbody>
            {ms.moves.map((m) => {
              const p = phases(m)
              const fr = n[`frames:${m.id}`],
                nm = n[`normalize:${m.id}`]
              const frames = outputOf<FramesOut>(view, `frames:${m.id}`),
                norm = outputOf<NormalizeOut>(view, `normalize:${m.id}`)
              return (
                <tr key={m.id}>
                  <td>
                    <b>{m.name}</b>
                    <div className="dim small">
                      {m.role}
                      {m.size ? `, grows to ${m.size.scale}x` : ''}
                    </div>
                  </td>
                  <td className="small">
                    {m.input.direction !== 'neutral' ? `${m.input.direction} + ` : ''}
                    {m.input.button}
                  </td>
                  <td className="mono">{p.hasHit ? `${p.startup}/${p.active}/${p.recovery}` : `${m.frames}`}</td>
                  <td className="mono">{m.hit?.damage ?? ''}</td>
                  <td className="mono">
                    {m.hit
                      ? `${m.hit.advHit > 0 ? '+' : ''}${m.hit.advHit}/${m.hit.advBlock > 0 ? '+' : ''}${m.hit.advBlock}`
                      : ''}
                  </td>
                  <td className="chain">
                    {(['frames', 'normalize', 'trace', 'qa'] as const).map((k) => {
                      const x = n[`${k}:${m.id}`]
                      return x ? (
                        <button
                          key={k}
                          className={`pill pill-${x.status}`}
                          onClick={() => onOpen(x.id)}
                          title={`${x.label}: ${x.status}${x.error ? `. ${x.error}` : ''}`}
                        >
                          {k}
                          {x.versions.length > 1 ? ` v${x.versions.length}` : ''}
                        </button>
                      ) : null
                    })}
                  </td>
                  <td>
                    <div className="strip" onClick={() => go('cells')}>
                      {Array.from({ length: m.artFrames }, (_, i) => {
                        const q = view.qa[m.id]?.[String(i)]
                        const hash =
                          norm?.cells[i]?.hash ??
                          nm?.artifacts[String(i)]?.hash ??
                          frames?.cells[i]?.hash ??
                          fr?.artifacts[String(i)]?.hash
                        return (
                          <span
                            key={i}
                            className={`thumb q-${q?.status ?? 'pending'}`}
                            title={
                              q ? `${q.status}${q.failed.length ? `: ${q.failed.join(', ')}` : ''}` : 'not checked yet'
                            }
                          >
                            {hash ? <AssetImg hash={hash} /> : <i className="spin" />}
                          </span>
                        )
                      })}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <NodeCard n={n.export} onOpen={onOpen} wide>
        {exp && (
          <div className="small">
            <div>
              {exp.publishable ? (
                'Every cell is accepted. Ready to publish.'
              ) : (
                <span className="warn">
                  {exp.unaccepted} cells are not accepted yet (failed QA and no thumbs-up). The export marks them.
                </span>
              )}
            </div>
            <div className="links">
              <AssetLink hash={exp.build} name={`${exp.fighterId}.build.json`}>
                Build JSON
              </AssetLink>
              {exp.moves.map((m) => (
                <AssetLink key={m.id} hash={m.sheet} name={`${exp.fighterId}.${m.id}.png`}>
                  {m.id}.png
                </AssetLink>
              ))}
            </div>
            <div className="dim">
              Boxes:{' '}
              {Object.entries(exp.boxSources)
                .map(([k, v]) => `${v} ${k.replace(':', ' ')}`)
                .join(', ')}
            </div>
          </div>
        )}
      </NodeCard>
    </div>
  )
}

function Ledger({ view }: { view: BuildView }) {
  const rows = [...view.ledger].reverse()
  return (
    <div className="panel">
      <p className="dim small">
        One row per provider call, written before the call is sent and settled after. Unknown cost is shown as unknown,
        never as $0.
      </p>
      <table className="list tight">
        <thead>
          <tr>
            <th>Call</th>
            <th>Provider / model</th>
            <th>Prompt</th>
            <th>Status</th>
            <th>Queue</th>
            <th>First byte</th>
            <th>Total</th>
            <th>Units</th>
            <th>Estimate</th>
            <th>Cost</th>
            <th>QA</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 400).map((r) => (
            <tr key={r.id} className={r.status === 'error' ? 'bad' : ''}>
              <td>
                {r.purpose}
                {r.moveId ? ` · ${r.moveId}${r.frame != null ? `:${r.frame}` : ''}` : ''}
              </td>
              <td className="small">
                {r.provider}/{r.model}
                {r.fake && <span className="tag">fake</span>}
              </td>
              <td>{r.promptVersion ?? ''}</td>
              <td title={r.error}>{r.status === 'intent' ? 'in flight' : r.status}</td>
              <td className="mono">{r.startedAt != null ? fmtMs(r.startedAt - r.queuedAt) : ''}</td>
              <td className="mono">
                {r.firstByteAt != null && r.startedAt != null ? fmtMs(r.firstByteAt - r.startedAt) : ''}
              </td>
              <td className="mono">{r.doneAt != null && r.startedAt != null ? fmtMs(r.doneAt - r.startedAt) : ''}</td>
              <td className="mono small">
                {r.units
                  ? r.units.images
                    ? `${r.units.images} img`
                    : `${r.units.inputTokens ?? '?'} in / ${r.units.outputTokens ?? '?'} out`
                  : ''}
              </td>
              <td className="mono">{fmtUsd(r.estUsd)}</td>
              <td className="mono">{r.status === 'ok' ? fmtUsd(r.costUsd) : ''}</td>
              <td className="mono">{r.qaScore != null ? r.qaScore.toFixed(2) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function BuildPage({ id, tab }: { id: string; tab: string }) {
  const { client, go } = useStudio()
  const { view, version, transport } = useBuild(id)
  const [open, setOpen] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    serveClientTasks(client, view)
  }, [client, view, version])
  useEffect(() => {
    if (view.status !== 'running') return
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [view.status])
  const counts = useMemo(() => {
    const cells = Object.values(view.qa).flatMap((m) => Object.values(m))
    return {
      pass: cells.filter((c) => c.status === 'pass').length,
      needs: cells.filter((c) => c.status === 'needs_user').length,
      retry: cells.filter((c) => c.status === 'retrying').length,
      all: cells.length,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the view object is mutated in place; version is what changes
  }, [view, version])
  if (!view.rev) return <div className="boot">Loading build {id}...</div>
  const name = outputOf<ConceptOut>(view, 'concept')?.concept.name
  const elapsed = (view.doneAt ?? now) - view.createdAt
  const act = (fn: () => Promise<unknown>) => {
    setError(null)
    fn().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }
  const setTab = (t: string) => go(`#/build/${id}/${t}`)
  const pendingTasks = Object.values(view.clientTasks).filter((t) => !t.done).length

  return (
    <div>
      <div className="buildbar">
        <div>
          <h1>
            {name ?? 'New fighter'} <Status s={view.status} />
          </h1>
          <div className="dim small">
            {view.config?.label} · {view.brief?.text.slice(0, 90)} · seed {view.brief?.seed}
            {view.experimentId && (
              <>
                {' '}
                · <a href={`#/experiments/${view.experimentId}`}>part of an experiment</a>
              </>
            )}
          </div>
          {view.statusDetail && view.status !== 'done' && <div className="warn small">{view.statusDetail}</div>}
        </div>
        <div className="right meters">
          <Cost cost={view.cost} fake={view.config?.fake} />
          <span title="elapsed">{fmtMs(elapsed)}</span>
          {counts.all > 0 && (
            <span title="QA cells">
              {counts.pass}/{counts.all} cells pass{counts.retry ? `, ${counts.retry} retrying` : ''}
              {counts.needs ? <b className="warn">, {counts.needs} need a person</b> : ''}
            </span>
          )}
          <span className="dim small" title="how events reach this page">
            {transport === 'sse'
              ? 'live (SSE)'
              : transport === 'polling'
                ? 'live (polling)'
                : transport === 'worker'
                  ? 'live (in tab)'
                  : 'connecting'}{' '}
            · rev {view.rev}
          </span>
          {view.status === 'running' && (
            <button onClick={() => act(() => client.call('build.cancel', { buildId: id }))}>Stop</button>
          )}
        </div>
      </div>
      {pendingTasks > 0 && (
        <div className="note">
          {pendingTasks} judge call{pendingTasks > 1 ? 's' : ''} waiting on Chrome built-in AI in this page.
        </div>
      )}
      <Err>{error}</Err>
      <div className="tabs">
        {TABS.map(([t, label]) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {label}
          </button>
        ))}
      </div>
      <div className={open ? 'with-drawer' : ''}>
        <div className="content">
          {tab === 'cells' ? (
            <CellGrid view={view} version={version} onOpen={setOpen} />
          ) : tab === 'gym' ? (
            <Gym view={view} version={version} />
          ) : tab === 'ledger' ? (
            <Ledger view={view} />
          ) : (
            <BuildTab view={view} onOpen={setOpen} go={setTab} />
          )}
        </div>
        {open && view.nodes[open] && <NodeDetail view={view} nodeId={open} onClose={() => setOpen(null)} />}
      </div>
    </div>
  )
}
