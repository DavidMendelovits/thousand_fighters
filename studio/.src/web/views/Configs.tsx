// Configs and prompts: what each run config uses, which providers are ready, what things cost, the prompt files,
// the QA checks, the env vars and the tool list an agent sees.
import { useEffect, useState } from 'react'
import type { RunConfig } from '../../core/types'
import type { ToolInfo } from '../../runtime/commands'
import { chromeStatus, type ChromeStatus } from '../chromeClient'
import { useStudio } from '../store'
import { Err, Json } from '../ui'

const price = (p: unknown): string => {
  if (!p) return 'unknown'
  const x = p as { kind?: string; inPerMTok?: number; outPerMTok?: number; perImage?: number }
  if (x.kind === 'free') return 'free'
  if (x.perImage != null) return `$${x.perImage} per image`
  if (x.inPerMTok != null) return `$${x.inPerMTok} in / $${x.outPerMTok} out per million tokens`
  return JSON.stringify(p)
}

export function Configs() {
  const { client, meta, reloadMeta } = useStudio()
  const [tools, setTools] = useState<ToolInfo[]>([])
  const [chrome, setChrome] = useState<ChromeStatus | null>(null)
  const [openPrompt, setOpenPrompt] = useState<string | null>(null)
  const [openTool, setOpenTool] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  useEffect(() => {
    void client
      .tools()
      .then(setTools)
      .catch(() => undefined)
    void chromeStatus().then(setChrome)
  }, [client])

  const copy = (c: RunConfig) => {
    setDraft(JSON.stringify({ ...c, id: `${c.id}-copy`, label: `${c.label} (copy)` }, null, 2))
    setSaved(null)
    setError(null)
  }
  const save = async () => {
    setError(null)
    setSaved(null)
    try {
      const config = JSON.parse(draft) as RunConfig
      await client.call('config.save', { config })
      await reloadMeta()
      setSaved(`Saved ${config.id}.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="configs">
      <section className="panel">
        <h2>Run configs</h2>
        <p className="dim small">
          A run config names the model behind each port and the prompt version for each step. Builds on{' '}
          {meta.mode === 'browser'
            ? 'the in-browser runner use fake models only'
            : `this server ${meta.allowReal ? 'may call paid providers' : 'refuse paid providers until STUDIO_ALLOW_REAL=1 is set'}`}
          . Storage: {meta.storage}.
        </p>
        <table className="list">
          <thead>
            <tr>
              <th>Config</th>
              <th>Text</th>
              <th>Image</th>
              <th>Judge</th>
              <th>Review</th>
              <th>Prompts</th>
              <th>Moves</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {meta.configs.map((c) => (
              <tr key={c.id}>
                <td>
                  <b>{c.id}</b>
                  {c.fake ? <span className="tag">fake</span> : <span className="tag bad">real</span>}
                  <div className="dim small">{c.description}</div>
                </td>
                <td className="small">
                  {c.ports.text.provider}
                  <br />
                  {c.ports.text.model}
                </td>
                <td className="small">
                  {c.ports.image.provider}
                  <br />
                  {c.ports.image.model}
                </td>
                <td className="small">
                  {c.ports.vision ? (
                    <>
                      {c.ports.vision.provider}
                      <br />
                      {c.ports.vision.model}
                    </>
                  ) : (
                    'off'
                  )}
                </td>
                <td className="small">
                  {c.ports.review ? (
                    <>
                      {c.ports.review.provider}
                      <br />
                      {c.ports.review.model}
                    </>
                  ) : (
                    'rules only'
                  )}
                </td>
                <td className="small">
                  {Object.entries(c.prompts)
                    .map(([k, v]) => `${k} ${v}`)
                    .join(', ')}
                </td>
                <td className="mono">{c.params.moves}</td>
                <td>
                  <button className="link" onClick={() => copy(c)}>
                    copy to edit
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {draft && (
          <div>
            <h3>Custom config</h3>
            <textarea rows={16} className="mono" value={draft} onChange={(e) => setDraft(e.target.value)} />
            <div className="row">
              <button className="primary" onClick={save}>
                Save config
              </button>
              <button onClick={() => setDraft('')}>Close</button>
              {saved && <span className="good-text">{saved}</span>}
            </div>
            <Err>{error}</Err>
          </div>
        )}
      </section>

      <section className="panel">
        <h2>Providers</h2>
        <table className="list">
          <thead>
            <tr>
              <th>Provider</th>
              <th>Ready</th>
              <th>Ports</th>
              <th>At once</th>
              <th>Env vars</th>
              <th>Models and prices</th>
            </tr>
          </thead>
          <tbody>
            {meta.providers.map((p) => (
              <tr key={p.id}>
                <td>
                  <b>{p.label}</b>
                  <div className="dim small">
                    {p.id} · {p.kind}
                  </div>
                </td>
                <td className="small">
                  {p.available ? <span className="good-text">yes</span> : <span className="warn">no: {p.reason}</span>}
                  {p.id === 'chrome' && chrome && <div className="dim">This browser: {chrome.detail}</div>}
                </td>
                <td className="small">{p.ports.join(', ')}</td>
                <td className="mono">{p.concurrency}</td>
                <td className="small mono">{p.env.join(', ') || 'none'}</td>
                <td className="small">
                  {p.models.map((m) => (
                    <div key={`${m.port}${m.id}`}>
                      <b>{m.id}</b> ({m.port}
                      {m.maxRefs ? `, up to ${m.maxRefs} reference images` : ''}):{' '}
                      {m.price ? price(m.price) : <span className="warn">price unknown</span>}
                      {m.priceSource ? <span className="dim">, {m.priceSource}</span> : ''}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="dim small">
          A model with an unknown price is refused under a cap unless the config sets acceptUnknownCost. Its cost is
          then shown as unknown, never as $0. Prices can be set or corrected with the STUDIO_PRICES env var.
        </p>
      </section>

      <section className="panel">
        <h2>Prompts</h2>
        <p className="dim small">
          Each prompt is a file, prompts/&lt;key&gt;/&lt;version&gt;.md. A change is a new version file, so a cached
          result always names the exact text that made it.
        </p>
        <table className="list">
          <tbody>
            {meta.prompts.map((p) => {
              const id = `${p.key}/${p.version}`
              return (
                <tr key={id}>
                  <td style={{ width: 180 }}>
                    <b>{p.key}</b> {p.version}
                    <div className="dim small mono">{p.hash.slice(0, 10)}</div>
                    <button className="link" onClick={() => setOpenPrompt(openPrompt === id ? null : id)}>
                      {openPrompt === id ? 'hide' : 'show'}
                    </button>
                  </td>
                  <td>
                    {openPrompt === id ? (
                      <pre className="json">{p.text}</pre>
                    ) : (
                      <span className="dim small">{p.text.slice(0, 160)}...</span>
                    )}
                    <div className="dim small">
                      Used by:{' '}
                      {meta.configs
                        .filter((c) => c.prompts[p.key] === p.version)
                        .map((c) => c.id)
                        .join(', ') || 'no config'}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </section>

      <section className="panel">
        <h2>QA checks</h2>
        <table className="list">
          <thead>
            <tr>
              <th>Check</th>
              <th>Cost</th>
              <th>Passes at</th>
              <th>What it measures</th>
            </tr>
          </thead>
          <tbody>
            {meta.checks.map((c) => (
              <tr key={c.id}>
                <td>
                  <b>{c.label}</b>
                  <div className="dim small mono">{c.id}</div>
                </td>
                <td>{c.cost}</td>
                <td className="mono">{c.threshold}</td>
                <td className="small">{c.about}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="dim small">
          Free checks run on every frame. The paid judge only sees frames that passed all of them.
        </p>
      </section>

      <section className="panel">
        <h2>Environment</h2>
        <p className="dim small">
          Keys are read by the server from its environment. They are never sent to this page: it only learns whether
          each is set.
        </p>
        <table className="list tight">
          <tbody>
            {meta.env.map((e) => (
              <tr key={e.name}>
                <td className="mono">{e.name}</td>
                <td>{e.set ? <span className="good-text">set</span> : <span className="dim">not set</span>}</td>
                <td className="small">{e.used}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {meta.notes.map((n, i) => (
          <p key={i} className="dim small">
            {n}
          </p>
        ))}
      </section>

      <section className="panel">
        <h2>Tools for agents</h2>
        <p className="dim small">
          Every command is also a tool: GET /api/tools lists them with JSON schemas, POST /api/tools/&lt;name&gt; runs
          one. An agent drives a build with the same calls this page makes.
        </p>
        <table className="list tight">
          <tbody>
            {tools.map((t) => (
              <tr key={t.name}>
                <td className="mono" style={{ width: 170 }}>
                  {t.name}
                  <br />
                  <button className="link" onClick={() => setOpenTool(openTool === t.name ? null : t.name)}>
                    {openTool === t.name ? 'hide schema' : 'schema'}
                  </button>
                </td>
                <td className="small">
                  {t.description}
                  {openTool === t.name && <Json value={t.inputSchema} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  )
}
