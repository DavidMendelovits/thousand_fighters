// Small shared pieces: formatting, status marks, asset images and the frame stage with its overlay.
import { type CSSProperties, type ReactNode } from 'react'
import { fmtMs, fmtUsd } from '../core/metrics'
import { CANVAS, type Rect } from '../core/schema'
import type { CostState, NodeStatus, Overlay } from '../core/types'
import { useAsset } from './store'

export { fmtMs, fmtUsd }
export const X = (x: number): number => CANVAS.anchorX + x
export const Y = (y: number): number => CANVAS.floorY - y

const STATUS_LABEL: Record<string, string> = {
  waiting: 'waiting',
  queued: 'queued',
  running: 'running',
  done: 'done',
  failed: 'failed',
  stale: 'out of date',
  skipped: 'skipped',
  cancelled: 'stopped',
  pass: 'pass',
  fail: 'fail',
  retrying: 'retrying',
  needs_user: 'needs a person',
  pending: 'not checked',
  stopped_budget: 'stopped at the cap',
}
export const statusLabel = (s: string): string => STATUS_LABEL[s] ?? s
export function Status({ s, text }: { s: NodeStatus | string; text?: boolean }) {
  return (
    <span className={`st st-${s}`} title={statusLabel(s)}>
      <i />
      {text !== false && <span>{statusLabel(s)}</span>}
    </span>
  )
}

export function Cost({ cost, fake }: { cost: CostState; fake?: boolean }) {
  const cap = cost.capUsd
  const used = cost.spentUsd + cost.reservedUsd
  return (
    <span className="cost" title={`${cost.calls} calls. Reserved for calls in flight: ${fmtUsd(cost.reservedUsd)}`}>
      <b>{fmtUsd(cost.spentUsd)}</b>
      {cap != null && (
        <>
          {' '}
          of {fmtUsd(cap)} cap{' '}
          <span className="bar">
            <i
              style={{ width: `${Math.min(100, (100 * used) / Math.max(cap, 1e-9))}%` }}
              className={used / Math.max(cap, 1e-9) > 0.85 ? 'hot' : ''}
            />
          </span>
        </>
      )}
      {cost.unknownCalls > 0 && <span className="warn"> + {cost.unknownCalls} calls of unknown cost</span>}
      {fake && <span className="tag">fake prices</span>}
    </span>
  )
}

export function AssetImg({
  hash,
  className,
  style,
  alt,
}: {
  hash: string | null | undefined
  className?: string
  style?: CSSProperties
  alt?: string
}) {
  const url = useAsset(hash)
  if (!url) return <span className={`img-wait ${className ?? ''}`} style={style} />
  return <img src={url} className={className} style={style} alt={alt ?? ''} draggable={false} />
}

export function AssetLink({ hash, name, children }: { hash: string; name: string; children: ReactNode }) {
  const url = useAsset(hash)
  return url ? (
    <a href={url} download={name} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <span className="dim">{children}</span>
  )
}

export type Show = { boxes: boolean; contour: boolean; floor: boolean; intent: boolean; effects: boolean }
export const SHOW_DEFAULT: Show = { boxes: true, contour: false, floor: true, intent: false, effects: true }

export function RectEl({ r, kind, label, dashed }: { r: Rect; kind: string; label?: string; dashed?: boolean }) {
  return (
    <g className={`box box-${kind}`}>
      <rect
        x={X(r.x0)}
        y={Y(r.y1)}
        width={Math.max(0, r.x1 - r.x0)}
        height={Math.max(0, r.y1 - r.y0)}
        strokeDasharray={dashed ? '3 2' : undefined}
      />
      {label && (
        <text x={X(r.x0) + 1} y={Y(r.y1) - 2}>
          {label}
        </text>
      )}
    </g>
  )
}

export function OverlayEl({ o }: { o: Overlay }) {
  return (
    <g>
      {o.boxes?.map((b, i) => (
        <RectEl key={i} r={b.rect} kind={b.kind} label={b.label} dashed={b.kind === 'intent' || b.kind === 'bbox'} />
      ))}
      {o.lines?.map((l, i) => (
        <g key={i} className={`line line-${l.kind}`}>
          <line x1={X(l.x0)} y1={Y(l.y0)} x2={X(l.x1)} y2={Y(l.y1)} />
          {l.label && (
            <text x={X(l.x0)} y={Y(l.y0) - 2}>
              {l.label}
            </text>
          )}
        </g>
      ))}
      {o.points?.map((p, i) => (
        <circle key={i} className="pt" cx={X(p.x)} cy={Y(p.y)} r={2} />
      ))}
    </g>
  )
}

/** A frame on the normalized canvas with an SVG layer in the same pixel space. Children draw in canvas pixels. */
export function Stage({
  hash,
  effects,
  ghosts,
  zoom = 1,
  floor,
  referenceHeight,
  children,
  className,
  onClick,
  dx = 0,
}: {
  hash?: string | null
  effects?: string | null
  ghosts?: { hash: string; opacity: number }[]
  zoom?: number
  floor?: boolean
  referenceHeight?: number
  children?: ReactNode
  className?: string
  onClick?: () => void
  dx?: number
}) {
  const w = CANVAS.width * zoom,
    h = CANVAS.height * zoom
  const layer: CSSProperties = { width: w, height: h, transform: dx ? `translateX(${dx * zoom}px)` : undefined }
  return (
    <div className={`stage ${className ?? ''}`} style={{ width: w, height: h }} onClick={onClick}>
      {ghosts?.map((g, i) => (
        <AssetImg key={i} hash={g.hash} style={{ ...layer, opacity: g.opacity }} className="layer ghost" />
      ))}
      {hash && <AssetImg hash={hash} style={layer} className="layer" />}
      {effects && <AssetImg hash={effects} style={layer} className="layer" />}
      <svg viewBox={`0 0 ${CANVAS.width} ${CANVAS.height}`} width={w} height={h} className="layer">
        {floor && <line className="floor" x1={0} y1={CANVAS.floorY} x2={CANVAS.width} y2={CANVAS.floorY} />}
        {floor && referenceHeight && (
          <line
            className="refh"
            x1={0}
            y1={CANVAS.floorY - referenceHeight}
            x2={CANVAS.width}
            y2={CANVAS.floorY - referenceHeight}
          />
        )}
        <g transform={dx ? `translate(${dx} 0)` : undefined}>{children}</g>
      </svg>
    </div>
  )
}

export function Contour({ pts }: { pts: number[] }) {
  const d: string[] = []
  for (let i = 0; i < pts.length; i += 2) d.push(`${X(pts[i])},${Y(pts[i + 1])}`)
  return <polygon className="contour" points={d.join(' ')} />
}

export function Json({ value, max = 6000 }: { value: unknown; max?: number }) {
  const s = JSON.stringify(value, null, 2) ?? 'null'
  return <pre className="json">{s.length > max ? `${s.slice(0, max)}\n... ${s.length - max} more characters` : s}</pre>
}

export function Err({ children }: { children: ReactNode }) {
  return children ? <div className="err">{children}</div> : null
}

export function Bar({ v, label }: { v: number; label: string }) {
  return (
    <div className="score">
      <span>{label}</span>
      <span className="bar">
        <i style={{ width: `${Math.round(v * 100)}%` }} className={v < 0.5 ? 'hot' : ''} />
      </span>
      <b>{v.toFixed(2)}</b>
    </div>
  )
}

export const ago = (ts: number): string => {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  return s < 60
    ? `${s}s ago`
    : s < 3600
      ? `${Math.round(s / 60)}m ago`
      : s < 86400
        ? `${Math.round(s / 3600)}h ago`
        : `${Math.round(s / 86400)}d ago`
}
