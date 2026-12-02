// Cell grid: moves down, frames across. Each cell shows its QA result and its overlays; click one for the detail.
import { useState } from 'react'
import { artPlan, type BodyPlan, type Moveset } from '../../core/schema'
import type { FramesOut, NormalizeOut, TraceOut } from '../../core/types'
import { outputOf, type BuildView, type CellView } from '../../core/view'
import { useStudio } from '../store'
import { AssetImg, Contour, Err, OverlayEl, RectEl, SHOW_DEFAULT, Stage, Status, type Show } from '../ui'

export function ShowToggles({ show, set }: { show: Show; set: (s: Show) => void }) {
  const t = (k: keyof Show, label: string) => (
    <label className="check" key={k}>
      <input type="checkbox" checked={show[k]} onChange={(e) => set({ ...show, [k]: e.target.checked })} /> {label}
    </label>
  )
  return (
    <span className="toggles">
      {t('boxes', 'boxes')}
      {t('contour', 'contour')}
      {t('floor', 'floor and height')}
      {t('intent', 'intent')}
      {t('effects', 'effects')}
    </span>
  )
}

export function CellOverlay({
  view,
  moveId,
  frame,
  show,
}: {
  view: BuildView
  moveId: string
  frame: number
  show: Show
}) {
  const tr = outputOf<TraceOut>(view, `trace:${moveId}`)?.frames[frame]
  const ov = view.overrides[moveId]?.[String(frame)]
  const move = outputOf<Moveset>(view, 'moveset')?.moves.find((m) => m.id === moveId)
  const active = move ? artPlan(move)[frame]?.phase === 'active' : false
  if (!tr) return null
  return (
    <>
      {show.contour && <Contour pts={tr.contour} />}
      {show.boxes &&
        (ov?.hurt ?? tr.hurt).map((r, i) => <RectEl key={`h${i}`} r={r} kind={ov?.hurt ? 'hurt-ov' : 'hurt'} />)}
      {show.boxes &&
        (ov?.hit ?? tr.hit).map((r, i) => <RectEl key={`x${i}`} r={r} kind={ov?.hit ? 'hit-ov' : 'hit'} />)}
      {show.effects && tr.effects.map((r, i) => <RectEl key={`e${i}`} r={r} kind="effect" dashed />)}
      {show.intent && active && move?.hitboxes[0] && (
        <RectEl r={move.hitboxes[0].rect} kind="intent" dashed label="intent" />
      )}
    </>
  )
}

function CellDetail({
  view,
  moveId,
  frame,
  show,
  onClose,
}: {
  view: BuildView
  moveId: string
  frame: number
  show: Show
  onClose: () => void
}) {
  const { client } = useStudio()
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const q: CellView | undefined = view.qa[moveId]?.[String(frame)]
  const norm = outputOf<NormalizeOut>(view, `normalize:${moveId}`)?.cells[frame],
    raw = outputOf<FramesOut>(view, `frames:${moveId}`)?.cells[frame]
  const body = outputOf<BodyPlan>(view, 'bodyPlan')
  const thumb = view.thumbs[moveId]?.[String(frame)] ?? 0
  const act = (fn: () => Promise<unknown>) => {
    setError(null)
    fn().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }
  const checks = q ? Object.values(q.checks) : []
  const hovered = checks.find((c) => c.check === hover)
  return (
    <div className="panel celldetail">
      <div className="row">
        <h3>
          {moveId}, frame {frame + 1}
        </h3>
        {q && <Status s={q.status} />}
        <span className="dim small">attempt {raw?.attempt ?? q?.attempt ?? 1}</span>
        <button className="right" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="row top">
        <div>
          <div className="dim small">As generated</div>
          <div className="rawbox">
            <AssetImg hash={raw?.hash} />
          </div>
        </div>
        <div>
          <div className="dim small">
            Normalized
            {norm
              ? `, scaled ${norm.scale.toFixed(2)}x, feet were ${Math.abs(norm.floorDrift).toFixed(1)}px ${norm.floorDrift > 0 ? 'below' : 'above'} the floor line`
              : ''}
          </div>
          <Stage
            hash={norm?.hash}
            effects={show.effects ? norm?.effectsHash : null}
            zoom={1.5}
            floor={show.floor}
            referenceHeight={body?.referenceHeight}
          >
            <CellOverlay view={view} moveId={moveId} frame={frame} show={show} />
            {hovered?.overlay && <OverlayEl o={hovered.overlay} />}
          </Stage>
        </div>
        <div className="grow">
          <table className="list tight">
            <thead>
              <tr>
                <th>Check</th>
                <th>Score</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {checks.map((c) => (
                <tr
                  key={c.check}
                  className={c.pass ? '' : 'bad'}
                  onMouseEnter={() => setHover(c.check)}
                  onMouseLeave={() => setHover(null)}
                >
                  <td>
                    {c.check}
                    {c.cost === 'paid' && <span className="tag">paid</span>}
                  </td>
                  <td className="mono">{c.skipped ? 'skipped' : `${c.score.toFixed(2)} / ${c.threshold}`}</td>
                  <td className="small">
                    {c.detail}
                    {c.source ? ` (${c.source})` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="dim small">Hover a check to see what it measured on the frame.</p>
          {raw?.feedback && <p className="small">Sent back with the retry: {raw.feedback}</p>}
          <div className="row">
            <button
              className={thumb === 1 ? 'on' : ''}
              onClick={() =>
                act(() => client.call('thumb.set', { buildId: view.id, moveId, frame, value: thumb === 1 ? 0 : 1 }))
              }
            >
              Thumbs up{q && q.status !== 'pass' ? ' (accept)' : ''}
            </button>
            <button
              className={thumb === -1 ? 'on' : ''}
              onClick={() =>
                act(() => client.call('thumb.set', { buildId: view.id, moveId, frame, value: thumb === -1 ? 0 : -1 }))
              }
            >
              Thumbs down
            </button>
          </div>
          <div className="row">
            <input
              className="grow"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What to fix (optional, goes into the prompt)"
            />
            <button
              onClick={() =>
                act(() =>
                  client.call('cell.rerun', { buildId: view.id, moveId, frames: [frame], note: note || undefined }),
                )
              }
            >
              Regenerate this frame
            </button>
          </div>
          <Err>{error}</Err>
        </div>
      </div>
    </div>
  )
}

export function CellGrid({ view, onOpen }: { view: BuildView; version: number; onOpen: (nodeId: string) => void }) {
  const [show, setShow] = useState<Show>(SHOW_DEFAULT)
  const [filter, setFilter] = useState<'all' | 'problems'>('all')
  const [sel, setSel] = useState<{ moveId: string; frame: number } | null>(null)
  const ms = outputOf<Moveset>(view, 'moveset'),
    body = outputOf<BodyPlan>(view, 'bodyPlan')
  if (!ms) return <p className="dim">The moveset is not written yet.</p>
  return (
    <div>
      <div className="row toolbar">
        <ShowToggles show={show} set={setShow} />
        <label className="check">
          <input
            type="checkbox"
            checked={filter === 'problems'}
            onChange={(e) => setFilter(e.target.checked ? 'problems' : 'all')}
          />{' '}
          only moves with problems
        </label>
        <span className="legend">
          <i className="lg hurt" /> hurt <i className="lg hit" /> hit <i className="lg ov" /> overridden{' '}
          <i className="lg effect" /> effect
        </span>
      </div>
      {sel && <CellDetail view={view} moveId={sel.moveId} frame={sel.frame} show={show} onClose={() => setSel(null)} />}
      <div className="cellgrid">
        {ms.moves.map((m) => {
          const norm = outputOf<NormalizeOut>(view, `normalize:${m.id}`)
          const cells = view.qa[m.id] ?? {}
          const problem = Object.values(cells).some((c) => c.status !== 'pass' && c.status !== 'pending')
          if (filter === 'problems' && !problem) return null
          const fr = view.nodes[`frames:${m.id}`]
          return (
            <div className="cellrow" key={m.id}>
              <div className="rowhead">
                <b>{m.name}</b>
                <div className="dim small">
                  {m.role} · {m.frames} ticks
                </div>
                <button className="link" onClick={() => onOpen(`frames:${m.id}`)}>
                  frames node
                </button>
                <button className="link" onClick={() => onOpen(`qa:${m.id}`)}>
                  QA node
                </button>
                {fr && fr.status !== 'done' && <Status s={fr.status} />}
              </div>
              {Array.from({ length: m.artFrames }, (_, i) => {
                const q = cells[String(i)],
                  c = norm?.cells[i]
                const thumb = view.thumbs[m.id]?.[String(i)]
                return (
                  <div
                    key={i}
                    className={`cell q-${q?.status ?? 'pending'} ${sel?.moveId === m.id && sel.frame === i ? 'sel' : ''}`}
                    onClick={() => setSel({ moveId: m.id, frame: i })}
                  >
                    <Stage
                      hash={c?.hash ?? null}
                      effects={show.effects ? c?.effectsHash : null}
                      zoom={0.75}
                      floor={show.floor}
                      referenceHeight={body?.referenceHeight}
                    >
                      <CellOverlay view={view} moveId={m.id} frame={i} show={show} />
                    </Stage>
                    <div className="cellfoot">
                      <span>{artPlan(m)[i]?.phase}</span>
                      {q ? <Status s={q.status} /> : <span className="dim">waiting</span>}
                      {q && q.attempt > 1 && <span className="tag">try {q.attempt}</span>}
                      {thumb === 1 && <span className="tag good">accepted</span>}
                      {thumb === -1 && <span className="tag bad">thumbs down</span>}
                    </div>
                    {q && q.failed.length > 0 && <div className="cellfail small">{q.failed.join(', ')}</div>}
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
    </div>
  )
}
