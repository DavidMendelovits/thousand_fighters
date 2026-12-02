// Node detail: what a job produced, every version it has had, and the controls to change it and rerun.
// A rerun only touches this node and what depends on it.
import { useState } from 'react'
import type { NodeVersion } from '../../core/types'
import type { BuildView } from '../../core/view'
import { useStudio } from '../store'
import { AssetImg, Err, Json, Status, ago, fmtMs, fmtUsd } from '../ui'

const PORT_OF: Record<string, 'text' | 'image' | 'vision' | null> = {
  concept: 'text',
  bodyPlan: 'text',
  moveset: 'text',
  movesetScore: 'text',
  referenceSheet: 'image',
  frames: 'image',
  qa: 'vision',
}
const PROMPT_OF: Record<string, string> = {
  concept: 'concept',
  bodyPlan: 'bodyPlan',
  moveset: 'moveset',
  movesetScore: 'review',
  referenceSheet: 'reference',
  frames: 'frame',
  qa: 'judge',
}

/** Image hashes found in an output, so two versions can be compared by eye. */
function hashesOf(output: unknown): string[] {
  const o = output as {
    hash?: string
    cells?: { hash?: string }[]
    build?: string
    moves?: { sheet?: string }[]
  } | null
  if (!o || typeof o !== 'object') return []
  if (Array.isArray(o.cells)) return o.cells.map((c) => c.hash).filter((h): h is string => !!h)
  if (Array.isArray(o.moves)) return o.moves.map((m) => m.sheet).filter((h): h is string => !!h)
  return typeof o.hash === 'string' && 'width' in o ? [o.hash] : []
}

/** Top-level fields that differ between two outputs. */
function diffKeys(a: unknown, b: unknown): string[] {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return a === b ? [] : ['value']
  const ao = a as Record<string, unknown>,
    bo = b as Record<string, unknown>
  return [...new Set([...Object.keys(ao), ...Object.keys(bo)])].filter(
    (k) => JSON.stringify(ao[k]) !== JSON.stringify(bo[k]),
  )
}

function VersionBody({ v }: { v: NodeVersion }) {
  const imgs = hashesOf(v.output)
  return (
    <div>
      <div className="dim small">
        v{v.n} · {v.reason}
        {v.cached ? ' · from cache' : ''} · {v.provider ? `${v.provider}/${v.model}` : 'no model'}
        {v.promptVersion ? ` · prompt ${v.promptVersion}` : ''} · {fmtMs(v.durationMs)} ·{' '}
        {v.costUsd == null ? 'cost unknown' : fmtUsd(v.costUsd)} · {ago(v.createdAt)}
      </div>
      {v.edits.note && <div className="small">Note: {v.edits.note}</div>}
      {imgs.length > 0 && (
        <div className="vimgs">
          {imgs.map((h, i) => (
            <AssetImg key={`${h}${i}`} hash={h} />
          ))}
        </div>
      )}
      <Json value={v.output} max={imgs.length ? 1500 : 5000} />
    </div>
  )
}

export function NodeDetail({ view, nodeId, onClose }: { view: BuildView; nodeId: string; onClose: () => void }) {
  const { client, meta } = useStudio()
  const n = view.nodes[nodeId]
  const port = PORT_OF[n.kind] ?? null,
    promptKey = PROMPT_OF[n.kind]
  const cfgRef =
    port && view.config ? (n.kind === 'movesetScore' ? view.config.ports.review : view.config.ports[port]) : null
  const [provider, setProvider] = useState(n.edits.provider ?? '')
  const [model, setModel] = useState(n.edits.model ?? '')
  const [promptVersion, setPromptVersion] = useState(n.edits.promptVersion ?? '')
  const [override, setOverride] = useState(n.edits.promptOverride ?? '')
  const [note, setNote] = useState(n.edits.note ?? '')
  const [showPrompt, setShowPrompt] = useState(false)
  const [a, setA] = useState<number | null>(null)
  const [b, setB] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const act = (fn: () => Promise<unknown>) => {
    setError(null)
    fn().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }

  const versions = [...n.versions].sort((x, y) => y.n - x.n)
  const shown = n.pinned ?? n.current
  const va = versions.find((v) => v.n === (a ?? shown)),
    vb = b != null ? versions.find((v) => v.n === b) : undefined
  const providers = meta.providers.filter((p) => port && p.ports.includes(port))
  const models =
    meta.providers.find((p) => p.id === (provider || cfgRef?.provider))?.models.filter((m) => m.port === port) ?? []
  const prompts = meta.prompts.filter((p) => p.key === promptKey)
  const promptText = prompts.find((p) => p.version === (promptVersion || view.config?.prompts[promptKey]))?.text ?? ''
  const rerun = (force: boolean) =>
    act(() =>
      client.call('node.rerun', {
        buildId: view.id,
        nodeId,
        force,
        edits: {
          provider: provider || undefined,
          model: model || undefined,
          promptVersion: promptVersion || undefined,
          promptOverride: override || undefined,
          note: note || undefined,
        },
      }),
    )

  return (
    <aside className="drawer">
      <div className="row">
        <h2>{n.label}</h2>
        <Status s={n.status} />
        <button className="right" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="dim small">
        {n.kind} · depends on {n.deps.length ? n.deps.join(', ') : 'nothing'}
      </div>
      {n.error && <div className="err small">{n.error}</div>}
      {n.status === 'running' && n.text && <pre className="stream small">{n.text.slice(-800)}</pre>}

      {port && (
        <section>
          <h3>Change and rerun</h3>
          <div className="row">
            <label>
              Provider
              <select
                value={provider}
                onChange={(e) => {
                  setProvider(e.target.value)
                  setModel('')
                }}
              >
                <option value="">{cfgRef ? `${cfgRef.provider} (config)` : 'none'}</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id} disabled={!p.available}>
                    {p.label}
                    {p.available ? '' : ' (not available)'}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Model
              <select value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">{provider ? 'pick one' : cfgRef ? `${cfgRef.model} (config)` : 'none'}</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label ?? m.id}
                  </option>
                ))}
              </select>
            </label>
            {prompts.length > 0 && (
              <label>
                Prompt version
                <select value={promptVersion} onChange={(e) => setPromptVersion(e.target.value)}>
                  <option value="">{view.config?.prompts[promptKey] ?? 'v1'} (config)</option>
                  {prompts.map((p) => (
                    <option key={p.version} value={p.version}>
                      {p.version}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <label>
            Note for the model
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Appended to the prompt, for example: make the cloak longer"
            />
          </label>
          {prompts.length > 0 && (
            <div>
              <button
                className="link"
                onClick={() => {
                  setShowPrompt(!showPrompt)
                  if (!override) setOverride(promptText)
                }}
              >
                {showPrompt ? 'Hide prompt text' : 'Edit the prompt text for this node only'}
              </button>
              {showPrompt && <textarea rows={10} value={override} onChange={(e) => setOverride(e.target.value)} />}
              {showPrompt && (
                <div className="row">
                  <button className="link" onClick={() => setOverride('')}>
                    Back to the file's text
                  </button>
                  <span className="dim small">A lasting change belongs in a new file under prompts/{promptKey}/.</span>
                </div>
              )}
            </div>
          )}
          <div className="row">
            <button className="primary" disabled={n.pinned != null} onClick={() => rerun(false)}>
              Rerun with these settings
            </button>
            <button disabled={n.pinned != null} onClick={() => rerun(true)} title="Same inputs, new sample">
              Rerun for a new sample
            </button>
          </div>
          {n.pinned != null && <div className="dim small">Pinned to v{n.pinned}. Unpin to rerun.</div>}
        </section>
      )}
      {!port && n.kind !== 'brief' && (
        <div className="row">
          <button onClick={() => act(() => client.call('node.rerun', { buildId: view.id, nodeId, force: true }))}>
            Rerun
          </button>
          <span className="dim small">This job calls no model. It is free to rerun.</span>
        </div>
      )}
      <Err>{error}</Err>

      <section>
        <h3>History</h3>
        {versions.length === 0 && <p className="dim small">No finished version yet.</p>}
        <table className="list tight">
          <tbody>
            {versions.map((v) => (
              <tr key={v.n} className={v.n === shown ? 'sel' : ''}>
                <td>
                  <b>v{v.n}</b>
                  {v.n === n.current && <span className="tag">current</span>}
                  {v.n === n.pinned && <span className="tag">pinned</span>}
                </td>
                <td className="small">
                  {v.reason}
                  {v.cached ? ', cached' : ''}
                  <div className="dim">
                    {v.model ?? ''} {v.costUsd == null ? 'cost unknown' : fmtUsd(v.costUsd)}
                  </div>
                </td>
                <td className="small dim">{ago(v.createdAt)}</td>
                <td className="actions">
                  <button className="link" onClick={() => setA(v.n)}>
                    view
                  </button>
                  <button className="link" onClick={() => setB(b === v.n ? null : v.n)}>
                    {b === v.n ? 'stop comparing' : 'compare'}
                  </button>
                  {n.pinned === v.n ? (
                    <button
                      className="link"
                      onClick={() => act(() => client.call('node.pin', { buildId: view.id, nodeId, version: null }))}
                    >
                      unpin
                    </button>
                  ) : (
                    <button
                      className="link"
                      onClick={() => act(() => client.call('node.pin', { buildId: view.id, nodeId, version: v.n }))}
                    >
                      pin
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {va && vb && va.n !== vb.n ? (
        <section>
          <h3>
            v{va.n} against v{vb.n}
          </h3>
          <div className="small">
            Fields that differ: {diffKeys(va.output, vb.output).join(', ') || 'none, the outputs are identical'}
          </div>
          <div className="compare">
            <VersionBody v={va} />
            <VersionBody v={vb} />
          </div>
        </section>
      ) : va ? (
        <section>
          <h3>Output</h3>
          <VersionBody v={va} />
        </section>
      ) : null}
    </aside>
  )
}
