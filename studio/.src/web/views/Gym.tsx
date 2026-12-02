// The gym: one move at a time on the normalized canvas, with the tools to check it by eye.
// Ruler, ghost reference, measured against overridden boxes, box editing, onion skin, tick timeline, scale lineup
// and a small live mode.
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CANVAS,
  artFrameAt,
  artPlan,
  declaredScale,
  phases,
  type BodyPlan,
  type Move,
  type Moveset,
  type Rect,
} from '../../core/schema'
import type { BoxOverride, NormalizeOut, ReferenceOut, TraceOut } from '../../core/types'
import { outputOf, type BuildView } from '../../core/view'
import { useAsset, useStudio } from '../store'
import { Contour, Err, RectEl, Stage, X, Y, ago } from '../ui'

type Kind = 'hit' | 'hurt'
const KEYS: Record<string, string> = { j: 'light', k: 'heavy', u: 'special1', i: 'special2', l: 'grab' }

function Ruler() {
  const marks: React.ReactNode[] = []
  for (let x = -100; x <= 140; x += 10)
    marks.push(
      <g key={`x${x}`} className="ruler">
        <line x1={X(x)} y1={CANVAS.floorY} x2={X(x)} y2={CANVAS.floorY + (x % 50 === 0 ? 8 : 4)} />
        {x % 50 === 0 && (
          <text x={X(x) + 1} y={CANVAS.floorY + 16}>
            {x}
          </text>
        )}
      </g>,
    )
  for (let y = 0; y <= 220; y += 10)
    marks.push(
      <g key={`y${y}`} className="ruler">
        <line x1={0} y1={Y(y)} x2={y % 50 === 0 ? 8 : 4} y2={Y(y)} />
        {y % 50 === 0 && y > 0 && (
          <text x={10} y={Y(y) + 3}>
            {y}
          </text>
        )}
      </g>,
    )
  marks.push(<line key="anchor" className="ruler axis" x1={X(0)} y1={0} x2={X(0)} y2={CANVAS.height} />)
  return <>{marks}</>
}

/** The reference sheet, scaled so its figure stands at the reference height on the floor line. */
function GhostRef({ refOut, body, zoom }: { refOut: ReferenceOut; body: BodyPlan; zoom: number }) {
  const url = useAsset(refOut.hash)
  if (!url) return null
  const k = (body.referenceHeight / Math.max(1, refOut.stats.height)) * zoom
  const w = refOut.width * k,
    h = refOut.height * k
  return (
    <img
      className="layer ghost"
      src={url}
      alt=""
      style={{
        width: w,
        height: h,
        left: CANVAS.anchorX * zoom - w / 2,
        top: CANVAS.floorY * zoom - h + (refOut.height - refOut.stats.height) * k * 0.5,
        opacity: 0.3,
      }}
    />
  )
}

const sameRects = (a: Rect[] | undefined, b: Rect[] | undefined) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

function Live({ view, moves }: { view: BuildView; moves: Move[] }) {
  const st = useRef({
    x: -50,
    move: null as Move | null,
    tick: 0,
    held: new Set<string>(),
    hitFlash: 0,
    damage: 0,
    hits: 0,
    connected: false,
  })
  const [, redraw] = useState(0)
  const idle = moves.find((m) => !m.hit) ?? moves[0]
  const dummyX = 70
  useEffect(() => {
    const s = st.current
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA') return
      const k = e.key.toLowerCase()
      s.held.add(k)
      const button = KEYS[k]
      if (button && !s.move) {
        const dir = s.held.has('s')
          ? 'down'
          : s.held.has('w')
            ? 'up'
            : s.held.has('d')
              ? 'forward'
              : s.held.has('a')
                ? 'back'
                : 'neutral'
        const m =
          moves.find((x) => x.input.button === button && x.input.direction === dir) ??
          moves.find((x) => x.input.button === button && x.input.direction === 'neutral') ??
          moves.find((x) => x.input.button === button)
        if (m) {
          s.move = m
          s.tick = 0
          s.connected = false
          e.preventDefault()
        }
      }
    }
    const up = (e: KeyboardEvent) => {
      s.held.delete(e.key.toLowerCase())
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    const t = setInterval(() => {
      if (s.move) {
        const m = s.move
        for (const mo of m.motion) if (s.tick >= mo.from && s.tick <= mo.to) s.x += mo.dx
        const fi = artFrameAt(artPlan(m), s.tick)
        const tr = outputOf<TraceOut>(view, `trace:${m.id}`)?.frames[fi],
          ov = view.overrides[m.id]?.[String(fi)]
        const active = m.hitboxes.some((h) => s.tick >= h.from && s.tick <= h.to)
        const boxes = active ? (ov?.hit ?? tr?.hit ?? []) : []
        if (!s.connected && boxes.some((r) => s.x + r.x1 >= dummyX - 14 && s.x + r.x0 <= dummyX + 14 && r.y0 < 100)) {
          s.connected = true
          s.hitFlash = 12
          s.damage += m.hit?.damage ?? 0
          s.hits++
        }
        s.tick++
        if (s.tick >= m.frames) s.move = null
      } else {
        if (s.held.has('d')) s.x += 2
        if (s.held.has('a')) s.x -= 2
      }
      s.x = Math.max(-100, Math.min(dummyX - 20, s.x))
      if (s.hitFlash > 0) s.hitFlash--
      redraw((n) => n + 1)
    }, 1000 / 60)
    return () => {
      clearInterval(t)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [view, moves])
  const s = st.current
  const m = s.move ?? idle
  const fi = s.move ? artFrameAt(artPlan(m), s.tick) : 0
  const c = outputOf<NormalizeOut>(view, `normalize:${m.id}`)?.cells[fi]
  const tr = outputOf<TraceOut>(view, `trace:${m.id}`)?.frames[fi],
    ov = view.overrides[m.id]?.[String(fi)]
  const active = !!s.move && m.hitboxes.some((h) => s.tick >= h.from && s.tick <= h.to)
  return (
    <div className="panel">
      <div className="row">
        <b>Live mode</b>
        <span className="dim small">
          A and D walk. J light, K heavy, U and I specials, L grab. Hold W, S, A or D with a button for the directional
          version.
        </span>
      </div>
      <div className="row top">
        <Stage hash={c?.hash} effects={c?.effectsHash} zoom={1.75} floor dx={s.x}>
          {(ov?.hurt ?? tr?.hurt ?? []).map((r, i) => (
            <RectEl key={`h${i}`} r={r} kind="hurt" />
          ))}
          {active && (ov?.hit ?? tr?.hit ?? []).map((r, i) => <RectEl key={`x${i}`} r={r} kind="hit" />)}
          <g transform={`translate(${-s.x} 0)`}>
            <RectEl
              r={{ x0: dummyX - 14, y0: 0, x1: dummyX + 14, y1: 100 }}
              kind={s.hitFlash ? 'hit-ov' : 'intent'}
              label="dummy"
            />
          </g>
        </Stage>
        <div className="small">
          <div>
            {s.move ? (
              <>
                <b>{m.name}</b>, tick {s.tick + 1} of {m.frames}
              </>
            ) : (
              'Standing'
            )}
          </div>
          <div>
            Hits landed: {s.hits}. Damage dealt: {s.damage}.
          </div>
          <table className="list tight">
            <tbody>
              {moves.map((x) => (
                <tr key={x.id}>
                  <td>{x.name}</td>
                  <td className="mono">
                    {x.input.direction !== 'neutral'
                      ? `${({ forward: 'D', back: 'A', down: 'S', up: 'W' } as Record<string, string>)[x.input.direction]} + `
                      : ''}
                    {Object.entries(KEYS)
                      .find(([, b]) => b === x.input.button)?.[0]
                      .toUpperCase()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="dim">
            This is a preview of timing and reach, not the game's simulation. The sim validator on the Build tab runs
            the real one.
          </p>
        </div>
      </div>
    </div>
  )
}

export function Gym({ view }: { view: BuildView; version: number }) {
  const { client } = useStudio()
  const ms = outputOf<Moveset>(view, 'moveset'),
    body = outputOf<BodyPlan>(view, 'bodyPlan'),
    refOut = outputOf<ReferenceOut>(view, 'referenceSheet')
  const [moveId, setMoveId] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(0.25)
  const [zoom, setZoom] = useState(2)
  const [opt, setOpt] = useState({
    ruler: true,
    ghost: false,
    onion: false,
    contour: false,
    measured: true,
    overridden: true,
    intent: true,
  })
  const [edit, setEdit] = useState<Kind | null>(null)
  const [draft, setDraft] = useState<BoxOverride | null>(null)
  const [drag, setDrag] = useState<{ x: number; y: number; x1: number; y1: number } | null>(null)
  const [live, setLive] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const svg = useRef<HTMLDivElement>(null)

  const move = ms?.moves.find((m) => m.id === moveId) ?? ms?.moves[0]
  const plan = useMemo(() => (move ? artPlan(move) : []), [move])
  useEffect(() => {
    setTick(0)
    setDraft(null)
    setEdit(null)
  }, [move?.id])
  useEffect(() => {
    if (!playing || !move) return
    const t = setInterval(() => setTick((x) => (x + 1) % move.frames), 1000 / 60 / speed)
    return () => clearInterval(t)
  }, [playing, move, speed])
  if (!ms || !move || !body) return <p className="dim">The moveset is not written yet.</p>

  const fi = artFrameAt(plan, tick)
  const norm = outputOf<NormalizeOut>(view, `normalize:${move.id}`),
    trace = outputOf<TraceOut>(view, `trace:${move.id}`)
  const c = norm?.cells[fi],
    tr = trace?.frames[fi]
  const saved = view.overrides[move.id]?.[String(fi)]
  const ov = draft ?? saved
  const p = phases(move)
  const active = move.hitboxes.some((h) => tick >= h.from && tick <= h.to)
  const phaseOf = (t: number) =>
    !p.hasHit ? 'startup' : t < p.startup ? 'startup' : t < p.startup + p.active ? 'active' : 'recovery'
  const act = (fn: () => Promise<unknown>) => {
    setError(null)
    fn().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }
  const toggle = (k: keyof typeof opt, label: string) => (
    <label className="check" key={k}>
      <input type="checkbox" checked={opt[k]} onChange={(e) => setOpt({ ...opt, [k]: e.target.checked })} /> {label}
    </label>
  )

  const local = (e: React.MouseEvent) => {
    const r = svg.current!.getBoundingClientRect()
    return {
      x: Math.round((e.clientX - r.left) / zoom - CANVAS.anchorX),
      y: Math.round(CANVAS.floorY - (e.clientY - r.top) / zoom),
    }
  }
  const startDraft = (): BoxOverride =>
    draft ?? { hit: saved?.hit ?? tr?.hit ?? [], hurt: saved?.hurt ?? tr?.hurt ?? [] }
  const onDown = (e: React.MouseEvent) => {
    if (!edit) return
    const q = local(e)
    setDrag({ x: q.x, y: q.y, x1: q.x, y1: q.y })
    e.preventDefault()
  }
  const onMove = (e: React.MouseEvent) => {
    if (!drag) return
    const q = local(e)
    setDrag({ ...drag, x1: q.x, y1: q.y })
  }
  const onUp = () => {
    if (!drag || !edit) return
    const r: Rect = {
      x0: Math.min(drag.x, drag.x1),
      y0: Math.min(drag.y, drag.y1),
      x1: Math.max(drag.x, drag.x1),
      y1: Math.max(drag.y, drag.y1),
    }
    setDrag(null)
    if (r.x1 - r.x0 < 3 || r.y1 - r.y0 < 3) return
    const d = startDraft()
    setDraft({ ...d, [edit]: [...(d[edit] ?? []), r] })
  }
  const setRect = (kind: Kind, i: number, key: keyof Rect, value: number) => {
    const d = startDraft()
    setDraft({ ...d, [kind]: (d[kind] ?? []).map((r, j) => (j === i ? { ...r, [key]: Math.round(value) } : r)) })
  }
  const dropRect = (kind: Kind, i: number) => {
    const d = startDraft()
    setDraft({ ...d, [kind]: (d[kind] ?? []).filter((_, j) => j !== i) })
  }
  const save = () => {
    if (!draft) return
    // only the kinds that differ from the trace are stored, so an untouched kind keeps following the art
    const override: BoxOverride = {}
    if (!sameRects(draft.hit, tr?.hit)) override.hit = draft.hit ?? []
    if (!sameRects(draft.hurt, tr?.hurt)) override.hurt = draft.hurt ?? []
    act(async () => {
      await client.call('override.set', {
        buildId: view.id,
        moveId: move.id,
        frame: fi,
        override: override.hit || override.hurt ? override : null,
        note: note || undefined,
      })
      setDraft(null)
      setNote('')
    })
  }
  const log = view.overrideLog
    .filter((l) => l.moveId === move.id)
    .slice(-6)
    .reverse()
  const boxRows = (kind: Kind) => {
    const measured = tr?.[kind] ?? [],
      over = ov?.[kind]
    return (
      <div className="boxlist">
        <div>
          <b>{kind === 'hit' ? 'Hit boxes' : 'Hurt boxes'}</b>{' '}
          <span className={`tag ${over ? 'ov' : ''}`}>{over ? 'OVERRIDDEN' : 'MEASURED'}</span>
          {kind === 'hit' && !active && <span className="dim small"> not active on this tick</span>}
        </div>
        {(over ?? measured).map((r, i) => (
          <div className="row tight" key={i}>
            {(['x0', 'y0', 'x1', 'y1'] as const).map((k) => (
              <label key={k} className="num">
                {k}
                <input
                  type="number"
                  value={r[k]}
                  disabled={!edit}
                  onChange={(e) => setRect(kind, i, k, Number(e.target.value))}
                />
              </label>
            ))}
            {edit && (
              <button className="link" onClick={() => dropRect(kind, i)}>
                remove
              </button>
            )}
          </div>
        ))}
        {(over ?? measured).length === 0 && <div className="dim small">none</div>}
        {over && (
          <div className="dim small">
            Measured from the art:{' '}
            {measured.length ? measured.map((r) => `${r.x0},${r.y0} to ${r.x1},${r.y1}`).join('; ') : 'none'}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="gym">
      <div className="row toolbar">
        <label>
          Move{' '}
          <select value={move.id} onChange={(e) => setMoveId(e.target.value)}>
            {ms.moves.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Zoom{' '}
          <select value={zoom} onChange={(e) => setZoom(Number(e.target.value))}>
            {[1, 1.5, 2, 3].map((z) => (
              <option key={z} value={z}>
                {z}x
              </option>
            ))}
          </select>
        </label>
        <span className="toggles">
          {toggle('ruler', 'ruler')}
          {toggle('ghost', 'ghost reference')}
          {toggle('onion', 'onion skin')}
          {toggle('contour', 'contour')}
          {toggle('measured', 'measured boxes')}
          {toggle('overridden', 'overridden boxes')}
          {toggle('intent', 'intent')}
        </span>
        <button className={live ? 'on' : ''} onClick={() => setLive(!live)}>
          Live mode
        </button>
      </div>
      {live && <Live view={view} moves={ms.moves} />}
      <div className="row top">
        <div>
          <div
            ref={svg}
            className={edit ? 'editing' : ''}
            onMouseDown={onDown}
            onMouseMove={onMove}
            onMouseUp={onUp}
            onMouseLeave={onUp}
          >
            <Stage
              hash={c?.hash}
              effects={c?.effectsHash}
              zoom={zoom}
              floor
              referenceHeight={body.referenceHeight}
              ghosts={
                opt.onion && norm
                  ? [fi - 1, fi + 1]
                      .filter((i) => i >= 0 && i < norm.cells.length)
                      .map((i) => ({ hash: norm.cells[i].hash, opacity: 0.25 }))
                  : undefined
              }
            >
              {opt.ruler && <Ruler />}
              {opt.contour && tr && <Contour pts={tr.contour} />}
              {opt.measured &&
                tr?.hurt.map((r, i) => (
                  <RectEl
                    key={`mh${i}`}
                    r={r}
                    kind="hurt"
                    dashed={!!ov?.hurt}
                    label={ov?.hurt ? 'measured' : undefined}
                  />
                ))}
              {opt.measured &&
                active &&
                tr?.hit.map((r, i) => (
                  <RectEl key={`mx${i}`} r={r} kind="hit" dashed={!!ov?.hit} label={ov?.hit ? 'measured' : undefined} />
                ))}
              {opt.overridden &&
                ov?.hurt?.map((r, i) => <RectEl key={`oh${i}`} r={r} kind="hurt-ov" label="override" />)}
              {opt.overridden && ov?.hit?.map((r, i) => <RectEl key={`ox${i}`} r={r} kind="hit-ov" label="override" />)}
              {tr?.effects.map((r, i) => (
                <RectEl key={`e${i}`} r={r} kind="effect" dashed />
              ))}
              {opt.intent &&
                active &&
                move.hitboxes
                  .filter((h) => tick >= h.from && tick <= h.to)
                  .map((h, i) => <RectEl key={`i${i}`} r={h.rect} kind="intent" dashed label="intent" />)}
              {drag && (
                <RectEl
                  r={{
                    x0: Math.min(drag.x, drag.x1),
                    y0: Math.min(drag.y, drag.y1),
                    x1: Math.max(drag.x, drag.x1),
                    y1: Math.max(drag.y, drag.y1),
                  }}
                  kind={edit === 'hit' ? 'hit-ov' : 'hurt-ov'}
                />
              )}
            </Stage>
            {opt.ghost && refOut && (
              <div className="ghostwrap" style={{ width: CANVAS.width * zoom, height: CANVAS.height * zoom }}>
                <GhostRef refOut={refOut} body={body} zoom={zoom} />
              </div>
            )}
          </div>
          <div className="timeline" title="One cell per 60Hz tick. Click to jump.">
            {Array.from({ length: move.frames }, (_, t) => (
              <i
                key={t}
                className={`tk ph-${phaseOf(t)} ${t === tick ? 'now' : ''} ${plan.some((f) => f.tick === t) ? 'key' : ''}`}
                onClick={() => {
                  setTick(t)
                  setPlaying(false)
                }}
              />
            ))}
          </div>
          <div className="row">
            <button onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</button>
            <button
              onClick={() => {
                setPlaying(false)
                setTick((tick - 1 + move.frames) % move.frames)
              }}
            >
              Back one tick
            </button>
            <button
              onClick={() => {
                setPlaying(false)
                setTick((tick + 1) % move.frames)
              }}
            >
              Forward one tick
            </button>
            <label>
              Speed{' '}
              <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
                {[0.1, 0.25, 0.5, 1].map((s) => (
                  <option key={s} value={s}>
                    {s}x
                  </option>
                ))}
              </select>
            </label>
            <span className="small">
              tick {tick + 1} of {move.frames} · {phaseOf(tick)} · drawn frame {fi + 1} of {move.artFrames}
            </span>
          </div>
          <div className="dim small legendrow">
            <i className="tk ph-startup" /> startup {p.startup} <i className="tk ph-active" /> active {p.active}{' '}
            <i className="tk ph-recovery" /> recovery {p.recovery} <i className="tk key" /> a drawn frame starts here
          </div>
        </div>
        <div className="grow">
          <div className="panel">
            <div className="row">
              <b>Boxes on drawn frame {fi + 1}</b>
              {!edit ? (
                <button
                  onClick={() => {
                    setEdit('hit')
                    setPlaying(false)
                  }}
                >
                  Edit boxes
                </button>
              ) : (
                <>
                  <label className="check">
                    <input type="radio" checked={edit === 'hit'} onChange={() => setEdit('hit')} /> draw hit
                  </label>
                  <label className="check">
                    <input type="radio" checked={edit === 'hurt'} onChange={() => setEdit('hurt')} /> draw hurt
                  </label>
                </>
              )}
            </div>
            {edit && (
              <p className="dim small">
                Drag on the frame to add a box, or type numbers. Units are pixels from the feet anchor: x forward, y up.
              </p>
            )}
            {boxRows('hit')}
            {boxRows('hurt')}
            {edit && (
              <div className="row">
                <input
                  className="grow"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Why (kept in the override log)"
                />
                <button className="primary" disabled={!draft} onClick={save}>
                  Save override
                </button>
                <button
                  onClick={() => {
                    setDraft(null)
                    setEdit(null)
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
            {saved && !draft && (
              <button
                onClick={() =>
                  act(() =>
                    client.call('override.set', {
                      buildId: view.id,
                      moveId: move.id,
                      frame: fi,
                      override: null,
                      note: 'back to measured',
                    }),
                  )
                }
              >
                Clear the override, use measured boxes
              </button>
            )}
            <Err>{error}</Err>
            <p className="dim small">
              Measured boxes are traced from the art each time it changes. An override is stored apart from them and
              stays when the frame is regenerated.
            </p>
            {log.length > 0 && (
              <div className="small">
                <b>Override log</b>
                {log.map((l, i) => (
                  <div key={i} className="dim">
                    {ago(l.ts)}: frame {l.frame + 1} {l.action === 'set' ? 'overridden' : 'cleared'}
                    {l.note ? ` (${l.note})` : ''}
                  </div>
                ))}
              </div>
            )}
          </div>
          {c && (
            <div className="panel small">
              Normalizer: scaled {c.scale.toFixed(2)}x. Size is {(c.scaleRatio * 100).toFixed(0)}% of what the move
              declares ({declaredScale(move, fi).toFixed(2)}x of standing). Feet were{' '}
              {Math.abs(c.floorDrift).toFixed(1)}px off the floor line before the snap. {c.effects.length} loose piece
              {c.effects.length === 1 ? '' : 's'} kept as effect layers.
            </div>
          )}
        </div>
      </div>
      <h3>Scale lineup</h3>
      <p className="dim small">
        The reference pose of every move side by side on one floor line. The upper line is the standing height. A move
        that declares a size change is marked.
      </p>
      <div className="lineup">
        {ms.moves.map((m) => {
          const pl = artPlan(m),
            k = pl.find((f) => f.phase === 'active')?.index ?? 0
          const cell = outputOf<NormalizeOut>(view, `normalize:${m.id}`)?.cells[k]
          return (
            <div key={m.id} className={m.id === move.id ? 'sel' : ''} onClick={() => setMoveId(m.id)}>
              <Stage hash={cell?.hash} zoom={0.6} floor referenceHeight={body.referenceHeight} />
              <div className="small">
                {m.name}
                {m.size ? <span className="tag">{m.size.scale}x declared</span> : ''}
              </div>
              <div className="dim small">
                {cell ? `${(cell.scaleRatio * 100).toFixed(0)}% of declared` : 'no art yet'}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
