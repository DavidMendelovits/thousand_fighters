// Checks a fighter spec two ways, with no browser: the data (frames, inputs, cancels, layout coverage) and the sim
// (every named combo is played against a dummy and has to connect as a combo). The page runs these live, and the same
// code runs headless in CI. This is the "can you still make the combos?" answer for a generated fighter.
import { Base, total } from './base'
import { Match } from './match'
import type { MoveInfo } from './types'

export type Check = { name: string; ok: boolean; detail: string }
type Str = { name: string; input: string; route: string[] }

/** The standard layout, as inputs. A generated fighter is expected to fill all of it. */
export const STANDARD: { group: string; inputs: string[] }[] = [
  { group: 'Movement', inputs: ['6 / 4', '44', '8', 'hold 4'] },
  { group: 'Light, 5 directions', inputs: ['5L', '6L', '4L', '8L', '2L'] },
  { group: 'Heavy, 5 directions', inputs: ['5H', '6H', '4H', '8H', '2H'] },
  { group: 'Charged heavy', inputs: ['[5H] hold'] },
  { group: 'Aerials', inputs: ['j.L', 'j.H'] },
  { group: 'Grabs fwd / back / up', inputs: ['L+H', '4 L+H', '8 L+H'] },
  { group: 'Special 1, 5 directions', inputs: ['5S1', '6S1', '4S1', '8S1', '2S1'] },
  { group: 'Special 2, 5 directions', inputs: ['5S2', '6S2', '4S2', '8S2', '2S2'] },
  { group: 'Super', inputs: ['236236 S1+S2'] },
]

export function staticChecks(f: Base, strings: Str[], full: boolean): Check[] {
  const out: Check[] = [], ms = f.moves as MoveInfo[], ids = new Set(ms.map(m => m.id))
  const bad = ms.filter(m => !m.loop && (total(m) <= 0 || m.su < 0 || m.ac < 0 || m.rc < 0)).map(m => m.id)
  out.push({ name: 'Frame data', ok: !bad.length, detail: bad.length ? `bad frames: ${bad.join(', ')}` : `${ms.length} moves, all with startup / active / recovery` })
  const inputs = ms.map(m => m.input).filter(Boolean), dup = inputs.filter((x, i) => inputs.indexOf(x) !== i)
  out.push({ name: 'Inputs unique', ok: !dup.length, detail: dup.length ? `used twice: ${dup.join(', ')}` : `${inputs.length} inputs` })
  const dangling = ms.flatMap(m => (m.next ?? []).filter(n => !ids.has(n)).map(n => `${m.id}>${n}`))
  const routeBad = strings.flatMap(s => s.route.filter(r => !r.startsWith('wait:') && !ids.has(r)).map(r => `${s.name}: ${r}`))
  out.push({ name: 'References', ok: !dangling.length && !routeBad.length, detail: [...dangling, ...routeBad].join(', ') || 'every follow-up and combo step is a real move' })
  if (full) {
    const have = new Set(inputs), missing = STANDARD.flatMap(g => g.inputs.filter(i => !have.has(i)).map(i => `${g.group}: ${i}`))
    const filled = STANDARD.reduce((n, g) => n + g.inputs.filter(i => have.has(i)).length, 0), all = STANDARD.reduce((n, g) => n + g.inputs.length, 0)
    out.push({ name: 'Standard layout', ok: !missing.length, detail: missing.length ? `missing ${missing.join(', ')}` : `${filled} / ${all} slots filled` })
  }
  return out
}

/** Play one combo against a dummy standing in reach. Passes when every step came out and the hits chained. */
export function simString(make: () => Base, dummy: () => Base, s: Str, gap = 90): Check & { best: number; hits: number } {
  const a = make(), d = dummy(), M = new Match(a, d)
  d.x = a.x + gap; d.homeX = d.x
  for (let i = 0; i < 10; i++) M.step()
  M.play(a, s.route)
  let n = 0
  while (n++ < 900) { M.step(); if (M.run?.done && !a.busy() && d.canAct() && !d.held && !d.inAir()) break }
  const run = M.run!, failed = run.log.find(l => l.includes('never came out'))
  const hits = M.log.filter(e => e.by === a.name && !e.blocked).length, best = M.best.get(d) ?? 0
  const moves = s.route.filter(r => !r.startsWith('wait:') && r !== 'jump').length
  const ok = !failed && best >= Math.min(moves, hits) && best >= 2
  const detail = failed ? failed : `${best}-hit combo, ${1000 - d.hp} damage`
  return { name: `Combo: ${s.name}`, ok, detail, best, hits }
}

export function allChecks(make: () => Base, dummy: () => Base, strings: Str[], full: boolean, gap?: number): Check[] {
  return [...staticChecks(make(), strings, full), ...strings.map(s => simString(make, dummy, s, gap))]
}
