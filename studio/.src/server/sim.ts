// Optional adapter to the game's own sim validator at the repo root (validate.ts). Read-only: it imports the root
// modules and never writes there. The generated moveset is mapped onto the root kit's move shape as well as the
// two formats allow, then the root validator runs its checks. Anything that goes wrong reports "unavailable".
import { phases, type BodyPlan, type Concept, type Move, type Moveset } from '../core/schema'
import type { SimResult } from '../core/moveset-score'

// what the root kit calls things; kept loose on purpose so this file does not typecheck the game's sources
type RootMove = Record<string, unknown>
type RootDef = { id: string; name: string; bio: string; strings: string[][]; moves: RootMove[]; [k: string]: unknown }
type RootApi = {
  design: (text: string, seed?: number) => RootDef
  validate: (def: RootDef) => { ok: boolean; checks: { name: string; ok: boolean; detail: string }[] }
}

const BTN: Record<string, string> = { light: 'lp', heavy: 'hp', special1: 'lk', special2: 'hk', grab: 'hp' }
// the root kit has its own universal normals on every button and direction, so each generated move goes in as a
// motion special: same frame data, an input that cannot clash
const MOTIONS = [
  ['d', 'f'],
  ['d', 'b'],
  ['b', 'f'],
  ['f', 'd', 'f'],
  ['b', 'd', 'b'],
]
const POSE: Record<string, string> = { light: 'lp', heavy: 'hp', special1: 'lk', special2: 'hk', grab: 'hp' }

export function toRootMove(m: Move, motion: string[] = MOTIONS[0]): RootMove | null {
  if (!m.hit || !m.hitboxes.length) return null
  const p = phases(m)
  const leg = m.input.button === 'heavy' || m.input.button === 'special2'
  return {
    id: `g_${m.id.replace(/-/g, '_')}`,
    name: m.name,
    btn: BTN[m.input.button],
    special: true,
    motion,
    su: Math.max(2, p.startup),
    ac: Math.max(1, p.active),
    rc: Math.max(1, p.recovery),
    dmg: Math.round(m.hit.damage),
    hs: Math.max(1, m.hit.advHit + p.recovery + p.active),
    bs: Math.max(1, m.hit.advBlock + p.recovery + p.active),
    lvl: m.hit.level === 'overhead' ? 'oh' : m.hit.level === 'low' ? 'low' : 'mid',
    limb: leg ? 'legF' : 'armF',
    r: 11,
    kb: Math.round(m.hit.pushback.defender),
    stop: m.hit.hitstop,
    ...(m.hit.launch ? { launch: [m.hit.launch.x, m.hit.launch.y] } : {}),
    ...(m.hit.level === 'unblockable' ? { unblockable: true } : {}),
    pose: POSE[m.input.button],
    base: 'idle0',
    cancel: m.cancels.length > 0,
  }
}

export function createRootSim(
  rootDir: string,
): (x: { concept: Concept; body: BodyPlan; moveset: Moveset }) => Promise<SimResult> {
  let api: Promise<RootApi> | null = null
  const load = (): Promise<RootApi> => {
    api ??= (async () => {
      // computed specifiers: bundlers leave these alone and the game's sources stay out of the studio's typecheck
      const a = `${rootDir}/design.ts`,
        b = `${rootDir}/validate.ts`
      const [d, v] = await Promise.all([import(/* @vite-ignore */ a), import(/* @vite-ignore */ b)])
      return { design: (d as RootApi).design, validate: (v as RootApi).validate }
    })()
    return api
  }
  return async ({ concept, moveset }) => {
    let root: RootApi
    try {
      root = await load()
    } catch (e) {
      return {
        status: 'unavailable',
        detail: `could not load the game's validator: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`,
      }
    }
    try {
      const def = root.design(concept.name, 7)
      const perButton: Record<string, number> = {},
        moves: RootMove[] = []
      let skipped = 0
      for (const m of moveset.moves) {
        const n = perButton[m.input.button] ?? 0
        const r = n < MOTIONS.length ? toRootMove(m, MOTIONS[n]) : null
        if (!r) {
          if (m.hit) skipped++
          continue
        }
        perButton[m.input.button] = n + 1
        moves.push(r)
      }
      void skipped
      const res = root.validate({ ...def, id: 'studio_candidate', name: concept.name, bio: concept.bio, moves })
      const bad = res.checks.filter((c) => !c.ok)
      return {
        status: res.ok ? 'ok' : 'failed',
        detail: res.ok
          ? `the game's sim validator passed ${res.checks.length} checks on ${moves.length} mapped moves`
          : `the game's sim validator failed ${bad.length} of ${res.checks.length} checks: ${bad
              .slice(0, 3)
              .map((c) => c.name)
              .join('; ')}`,
        checks: res.checks.map((c) => ({ name: c.name, ok: c.ok, detail: c.detail })),
      }
    } catch (e) {
      return {
        status: 'unavailable',
        detail: `the game's validator could not run on the mapped moveset: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`,
      }
    }
  }
}
