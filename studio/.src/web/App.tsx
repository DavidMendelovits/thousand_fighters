import { useCallback, useEffect, useState } from 'react'
import type { Meta } from '../runtime/studio'
import { startHello } from './chromeClient'
import { pickClient, runnerChoice, setRunnerChoice, type RunnerChoice, type StudioClient } from './client'
import { StudioContext } from './store'
import { BuildPage } from './views/BuildPage'
import { Configs } from './views/Configs'
import { ExperimentPage, Experiments } from './views/Experiments'
import { Home } from './views/Home'

const route = () => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent)

export function App() {
  const [boot, setBoot] = useState<{ client: StudioClient; meta: Meta; reason: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [path, setPath] = useState(route)

  useEffect(() => {
    const on = () => setPath(route())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  useEffect(() => {
    let stop: (() => void) | undefined
    pickClient()
      .then(async ({ client, reason }) => {
        const meta = await client.meta()
        setBoot({ client, meta, reason })
        stop = startHello(client)
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
    return () => stop?.()
  }, [])
  const go = useCallback((hash: string) => {
    window.location.hash = hash
  }, [])
  const reloadMeta = useCallback(async () => {
    if (boot) setBoot({ ...boot, meta: await boot.client.meta() })
  }, [boot])

  if (error) return <div className="boot err">The studio could not start: {error}</div>
  if (!boot) return <div className="boot">Starting the studio...</div>
  const [page, a, b] = path
  const choose = (c: RunnerChoice) => {
    setRunnerChoice(c)
    window.location.reload()
  }
  const tab = (id: string, label: string, href: string) => (
    <a className={page === id || (!page && id === 'build') ? 'on' : ''} href={href}>
      {label}
    </a>
  )

  return (
    <StudioContext.Provider value={{ ...boot, go, reloadMeta }}>
      <header className="top">
        <a className="brand" href="#/">
          Thousand Fighters <span>studio</span>
        </a>
        <nav>
          {tab('build', 'Build', '#/')}
          {tab('experiments', 'Experiments', '#/experiments')}
          {tab('configs', 'Configs and prompts', '#/configs')}
        </nav>
        <div className="runner" title={boot.reason}>
          <span className={`dot ${boot.client.runner}`} />
          {boot.client.runner === 'server' ? 'API server' : 'In-browser runner (fake models, nothing saved)'}
          <select
            value={runnerChoice()}
            onChange={(e) => choose(e.target.value as RunnerChoice)}
            aria-label="Where builds run"
          >
            <option value="auto">auto</option>
            <option value="server">API server</option>
            <option value="browser">in browser</option>
          </select>
        </div>
      </header>
      <main>
        {page === 'build' && a ? (
          <BuildPage key={a} id={a} tab={b ?? 'build'} />
        ) : page === 'experiments' && a ? (
          <ExperimentPage key={a} id={a} />
        ) : page === 'experiments' ? (
          <Experiments />
        ) : page === 'configs' ? (
          <Configs />
        ) : (
          <Home />
        )}
      </main>
    </StudioContext.Provider>
  )
}
