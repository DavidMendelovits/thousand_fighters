// The page's views rendered to HTML from a finished fake build. No browser: this catches a view that throws or
// shows nothing, not layout.
import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { BuildView } from '../core/view'
import type { Meta } from '../runtime/studio'
import type { StudioClient } from '../web/client'
import { StudioContext } from '../web/store'
import { CellGrid } from '../web/views/CellGrid'
import { Configs } from '../web/views/Configs'
import { Experiments } from '../web/views/Experiments'
import { Gym } from '../web/views/Gym'
import { Home } from '../web/views/Home'
import { NodeDetail } from '../web/views/NodeDetail'
import { fastConfig, runBuild, testStudio } from './helpers'

async function setup() {
  const { studio } = testStudio()
  const view = await runBuild(studio, fastConfig({ defects: { scaleDrift: ['jab:1'], persistent: ['jab:1'] } }))
  await studio.call('override.set', {
    buildId: view.id,
    moveId: 'strong',
    frame: 2,
    override: { hit: [{ x0: 10, y0: 40, x1: 70, y1: 80 }] },
    note: 'reach',
  })
  await studio.engine.whenIdle(view.id)
  const meta: Meta = await studio.meta()
  const client: StudioClient = {
    runner: 'server',
    call: (name, input) => studio.call(name, input) as never,
    meta: () => studio.meta(),
    tools: async () => studio.tools(),
    follow: () => () => undefined,
    assetUrl: async (hash) => `/api/assets/${hash}`,
  }
  const html = (node: ReactNode) =>
    renderToString(
      <StudioContext.Provider
        value={{ client, meta, reason: 'test', go: () => undefined, reloadMeta: async () => undefined }}
      >
        {node}
      </StudioContext.Provider>,
    )
  return { view: (await studio.view(view.id)) as BuildView, html }
}

describe('views', () => {
  it('render a finished build', async () => {
    const { view, html } = await setup()

    const grid = html(<CellGrid view={view} version={1} onOpen={() => undefined} />)
    expect(grid).toContain('Jab')
    expect(grid).toContain('needs a person')
    expect(grid).toContain('scale')
    expect((grid.match(/class="cell /g) ?? []).length).toBe(
      Object.values(view.qa).reduce((s, m) => s + Object.keys(m).length, 0),
    )
    expect(grid).toContain('box-hurt')

    const gym = html(<Gym view={view} version={1} />)
    expect(gym).toContain('MEASURED')
    expect(gym).toContain('Scale lineup')
    expect(gym).toContain('ruler')
    expect((gym.match(/class="tk /g) ?? []).length).toBeGreaterThan(10)

    const node = html(<NodeDetail view={view} nodeId="frames:jab" onClose={() => undefined} />)
    expect(node).toContain('History')
    expect(node).toContain('auto-retry')
    expect(node).toContain('Rerun with these settings')
    expect(node).toContain('fake-image-fast')
    const noModel = html(<NodeDetail view={view} nodeId="trace:jab" onClose={() => undefined} />)
    expect(noModel).toContain('This job calls no model')
  })

  it('render the start, experiments and configs pages', async () => {
    const { html } = await setup()
    const home = html(<Home />)
    expect(home).toContain('Build fighter')
    expect(home).toContain('fake-fast')
    const exp = html(<Experiments />)
    expect(exp).toContain('Run experiment')
    expect(exp).toContain('needs STUDIO_ALLOW_REAL=1')
    const cfg = html(<Configs />)
    for (const s of [
      'quality-v1',
      'cheap-v1',
      'local-v1',
      'chrome-qa',
      'ANTHROPIC_API_KEY',
      'DEEPINFRA_API_KEY',
      'price unknown',
      'per million tokens',
      'concept',
      'Passes at',
    ])
      expect(cfg, s).toContain(s)
    expect(cfg).not.toContain('undefined')
  })
})
