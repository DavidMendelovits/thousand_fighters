// The pipeline: which nodes a build has and what each job does. Jobs only talk to models through the context the
// engine hands them, so every call is metered, limited and written to the ledger.
import { z } from 'zod'
import type { BuildReader, FollowUp, JobCtx, JobDef, Pipeline } from '../core/engine'
import { animationJson, exportFighter, type AnimationJson, type ExportInput } from '../core/export'
import { repairMoveset, scoreMoveset, type MovesetScore, type SimResult } from '../core/moveset-score'
import { BudgetExceededError, CancelledError, NoRetryError, UnknownCostError, type VisionQuestion } from '../core/ports'
import {
  BODY_PLANS,
  BodyPlan,
  CANVAS,
  Concept,
  Moveset,
  artPlan,
  declaredScale,
  type Brief,
  type Move,
} from '../core/schema'
import type {
  ArtHints,
  CellStatus,
  CheckResult,
  FrameCell,
  FramesOut,
  JobKind,
  NodeSpec,
  NodeState,
  NormCell,
  NormalizeOut,
  QaCell,
  QaOut,
  ReferenceOut,
  TraceOut,
} from '../core/types'
import { hashOf, slug, utf8 } from '../core/util'
import { FREE_CHECKS, type CellCtx, type QaCheck } from '../image/checks'
import { keyBackground, normalizeMove, referenceStats } from '../image/normalize'
import { decodePng, encodePng } from '../image/png'
import { alphaMask, type Raster } from '../image/raster'
import { packRow } from '../image/sheet'
import { traceFrame } from '../image/trace'
import { askJson } from './parse'

export type ConceptOut = { concept: Concept; prose: string }
export type ExportOut = {
  fighterId: string
  /** blob hash of the build JSON (the file the game loads) */
  build: string
  publishable: boolean
  unaccepted: number
  moves: { id: string; sheet: string; animation: AnimationJson }[]
  boxSources: Record<string, number>
}

export type PipelineDeps = {
  /** extra QA checks, appended to the built-in free ones */
  checks?: QaCheck[]
  /** optional: run the root game's sim validator on the moveset */
  sim?: (x: { concept: Concept; body: BodyPlan; moveset: Moveset }) => Promise<SimResult>
}

export const JUDGE_CHECK = {
  id: 'judge',
  label: 'Judge',
  threshold: 0.5,
  about:
    'A vision model answers yes/no questions about the cell. Paid, so it only runs on cells that pass every free check.',
}

const fatal = (e: unknown) =>
  e instanceof BudgetExceededError || e instanceof UnknownCostError || e instanceof CancelledError
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const moveNode = (kind: string, id: string) => `${kind}:${id}`
const getMove = (b: { out<T>(id: string): T | undefined }, id: string): Move => {
  const m = b.out<Moveset>('moveset')?.moves.find((x) => x.id === id)
  if (!m) throw new Error(`no move ${id} in the moveset`)
  return m
}
const need = <T>(v: T | undefined | null, what: string): T => {
  if (v == null) throw new Error(`${what} is missing`)
  return v
}
async function loadPng(ctx: JobCtx, hash: string): Promise<Raster> {
  return decodePng(need(await ctx.blobs.get(hash), `image ${hash}`).bytes)
}

const Review = z.object({ score: z.number().min(0).max(1), notes: z.array(z.string()).max(12).default([]) })

export function createPipeline(d: PipelineDeps = {}): Pipeline {
  const checks = [...FREE_CHECKS, ...(d.checks ?? [])]

  const brief: JobDef<Brief> = {
    kind: 'brief',
    uses: [],
    key: (b) => b.build.brief,
    run: async (ctx) => ctx.build.brief,
  }

  const concept: JobDef<ConceptOut> = {
    kind: 'concept',
    uses: [{ port: 'text', promptKey: 'concept' }],
    key: (b) => ({ brief: b.hash('brief') }),
    async run(ctx) {
      const br = ctx.out<Brief>('brief')
      const p = ctx.prompt('concept', {
        brief: br.text,
        archetype: br.archetype ?? 'none given',
        plans: BODY_PLANS.join(', '),
      })
      const r = await askJson(
        ctx,
        'text',
        Concept,
        p.text,
        { task: 'concept', hints: { brief: br.text, fake: ctx.build.config.params.fake } },
        { purpose: 'concept', guess: { inputTokens: 600, outputTokens: 700 } },
      )
      return { concept: r.value, prose: r.before }
    },
  }

  const bodyPlan: JobDef<BodyPlan> = {
    kind: 'bodyPlan',
    uses: [{ port: 'text', promptKey: 'bodyPlan' }],
    key: (b) => ({ concept: b.hash('concept') }),
    async run(ctx) {
      const c = ctx.out<ConceptOut>('concept').concept
      const p = ctx.prompt('bodyPlan', {
        name: c.name,
        bio: c.bio,
        plan: c.bodyPlanHint,
        plans: BODY_PLANS.join(', '),
        referenceHeight: CANVAS.referenceHeight,
      })
      const r = await askJson(
        ctx,
        'text',
        BodyPlan,
        p.text,
        { task: 'bodyPlan', hints: { plan: c.bodyPlanHint, fake: ctx.build.config.params.fake } },
        { purpose: 'body plan', json: true, guess: { inputTokens: 700, outputTokens: 600 } },
      )
      // the canvas is fixed, so the standing height is too: tall enough to read, short enough that 1.5x still fits
      return { ...r.value, referenceHeight: Math.max(80, Math.min(130, r.value.referenceHeight)) }
    },
  }

  const moveset: JobDef<Moveset> = {
    kind: 'moveset',
    uses: [{ port: 'text', promptKey: 'moveset' }],
    key: (b) => ({ concept: b.hash('concept'), body: b.hash('bodyPlan') }),
    async run(ctx) {
      const c = ctx.out<ConceptOut>('concept').concept,
        body = ctx.out<BodyPlan>('bodyPlan')
      const n = ctx.build.config.params.moves
      const p = ctx.prompt('moveset', {
        name: c.name,
        bio: c.bio,
        plan: body.plan,
        moves: n,
        referenceHeight: body.referenceHeight,
        archetype: ctx.build.brief.archetype ?? 'none given',
      })
      const r = await askJson(
        ctx,
        'text',
        Moveset,
        p.text,
        {
          task: 'moveset',
          hints: {
            plan: body.plan,
            moves: n,
            referenceHeight: body.referenceHeight,
            fake: ctx.build.config.params.fake,
          },
        },
        { purpose: 'moveset', json: true, guess: { inputTokens: 1500, outputTokens: 400 * n } },
      )
      const fixed = repairMoveset(r.value)
      if (fixed.notes.length) ctx.progress({ note: fixed.notes.join('; ') })
      return fixed.moveset
    },
  }

  const movesetScore: JobDef<MovesetScore> = {
    kind: 'movesetScore',
    uses: [{ port: 'review', promptKey: 'review' }],
    key: (b) => ({ moveset: b.hash('moveset') }),
    async run(ctx) {
      const ms = ctx.out<Moveset>('moveset'),
        c = ctx.out<ConceptOut>('concept').concept
      const score = scoreMoveset(ms)
      const ref = ctx.model('review')
      if (ref) {
        try {
          const p = ctx.prompt('review', { name: c.name, bio: c.bio, moveset: JSON.stringify(ms) })
          const r = await askJson(
            ctx,
            'review',
            Review,
            p.text,
            { task: 'review', hints: { moveset: ms, fake: ctx.build.config.params.fake } },
            { purpose: 'moveset review', json: true, stream: false, guess: { inputTokens: 4000, outputTokens: 400 } },
          )
          score.review = { score: r.value.score, notes: r.value.notes, source: `${ref.provider}/${ref.model}` }
          for (const t of r.value.notes) score.findings.push({ severity: 'info', area: 'review', text: t })
        } catch (e) {
          if (fatal(e)) throw e
          score.review = null
          score.findings.push({ severity: 'info', area: 'review', text: `model review skipped: ${msg(e)}` })
        }
      }
      if (d.sim) {
        try {
          score.sim = await d.sim({ concept: c, body: ctx.out<BodyPlan>('bodyPlan'), moveset: ms })
        } catch (e) {
          score.sim = { status: 'unavailable', detail: msg(e) }
        }
        if (score.sim.status === 'failed')
          score.findings.push({ severity: 'warn', area: 'sim', text: score.sim.detail })
      } else score.sim = { status: 'unavailable', detail: 'no sim validator attached in this runtime' }
      return score
    },
  }

  const artDirection = (c: Concept) => ({
    name: c.name,
    artDirection: c.artDirection || 'clean 2D fighting game sprite',
    main: c.palette.main,
    alt: c.palette.alt,
    trim: c.palette.trim,
    skin: c.palette.skin,
  })

  const referenceSheet: JobDef<ReferenceOut> = {
    kind: 'referenceSheet',
    uses: [{ port: 'image', promptKey: 'reference' }],
    key: (b) => ({ concept: b.hash('concept'), body: b.hash('bodyPlan') }),
    async run(ctx) {
      const c = ctx.out<ConceptOut>('concept').concept,
        body = ctx.out<BodyPlan>('bodyPlan')
      const size = ctx.build.config.params.imageSize
      const p = ctx.prompt('reference', { ...artDirection(c), bio: c.bio, plan: body.plan })
      const hints: ArtHints = {
        kind: 'reference',
        plan: body.plan,
        palette: c.palette,
        fake: ctx.build.config.params.fake,
      }
      const res = await ctx.image(
        {
          prompt: p.text,
          width: size,
          height: size,
          transparent: true,
          params: ctx.edits.params,
          meta: { task: 'reference', hints },
        },
        { purpose: 'reference sheet' },
      )
      const keyed = keyBackground(decodePng(res.png))
      const png = keyed.info.keyed ? encodePng(keyed.raster) : res.png
      const hash = await ctx.blobs.put(png, 'image/png')
      ctx.artifact({ role: 'reference', hash, width: keyed.raster.width, height: keyed.raster.height })
      const stats = referenceStats(keyed.raster)
      if (!stats.area) throw new Error('the reference image is empty')
      return { hash, width: keyed.raster.width, height: keyed.raster.height, stats }
    },
  }

  const frames: JobDef<FramesOut> = {
    kind: 'frames',
    uses: [{ port: 'image', promptKey: 'frame' }],
    key: (b, node) => ({
      move: hashOf(getMove(b, node.moveId!)),
      ref: b.out<ReferenceOut>('referenceSheet')?.hash,
      concept: b.hash('concept'),
      plan: b.out<BodyPlan>('bodyPlan')?.plan,
    }),
    async run(ctx) {
      const move = getMove(ctx, ctx.node.moveId!),
        c = ctx.out<ConceptOut>('concept').concept,
        body = ctx.out<BodyPlan>('bodyPlan')
      const ref = ctx.out<ReferenceOut>('referenceSheet')
      const refPng = need(await ctx.blobs.get(ref.hash), 'reference image').bytes
      const size = ctx.build.config.params.imageSize,
        plan = artPlan(move),
        model = ctx.model('image')
      const prev = (ctx.previous?.output as FramesOut | undefined)?.cells ?? []
      let done = 0
      ctx.progress({ note: `${plan.length} frames`, done, total: plan.length })
      const one = async (f: (typeof plan)[number]): Promise<FrameCell> => {
        const feedback = ctx.edits.cellFeedback?.[String(f.index)]
        const p = ctx.prompt('frame', {
          ...artDirection(c),
          plan: body.plan,
          move: move.name,
          description: move.description || move.name,
          phase: f.phase,
          frame: f.index + 1,
          frames: plan.length,
          scale: declaredScale(move, f.index).toFixed(2),
          feedback: feedback
            ? `The last attempt at this frame failed these checks: ${feedback}. Fix exactly that.`
            : '',
        })
        const hints: ArtHints = {
          kind: 'frame',
          plan: body.plan,
          palette: c.palette,
          moveId: move.id,
          button: move.input.button,
          frame: f.index,
          phase: f.phase,
          u: f.u,
          hasHit: move.hitboxes.length > 0,
          region: move.hitboxes[0]?.region,
          scale: declaredScale(move, f.index),
          effect: move.events.some((e) => e.type === 'spawn'),
          feedback,
          fake: ctx.build.config.params.fake,
        }
        const key = hashOf({
          model,
          prompt: p.text,
          hints,
          ref: ref.hash,
          size,
          params: ctx.edits.params ?? null,
          nonce: [ctx.edits.nonce ?? 0, ctx.edits.cellNonce?.[String(f.index)] ?? 0],
        })
        const old = prev.find((x) => x.index === f.index)
        let cell: FrameCell | undefined = old?.key === key ? old : undefined
        cell ??= await ctx.cache
          .get<FrameCell>(`cell:${key}`)
          .then((hit) => (hit ? { ...hit, ledgerId: null } : undefined))
        if (!cell) {
          const call = () =>
            ctx.image(
              {
                prompt: p.text,
                width: size,
                height: size,
                refs: [refPng],
                transparent: true,
                params: ctx.edits.params,
                meta: { task: 'frame', hints },
              },
              { purpose: feedback ? 'frame (retry with feedback)' : 'frame', frame: f.index },
            )
          let res: Awaited<ReturnType<typeof call>>
          try {
            res = await call()
          } catch (e) {
            // one automatic resend for a transient failure; never for a job the provider may already have billed
            if (fatal(e) || e instanceof NoRetryError || ctx.signal.aborted) throw e
            ctx.progress({ note: `frame ${f.index + 1} failed (${msg(e)}); trying once more` })
            res = await call()
          }
          const hash = await ctx.blobs.put(res.png, 'image/png')
          cell = { index: f.index, hash, key, attempt: (old?.attempt ?? 0) + 1, ledgerId: res.ledgerId, feedback }
          await ctx.cache.set(`cell:${key}`, cell)
        }
        ctx.artifact({ role: 'frame', index: f.index, hash: cell.hash })
        ctx.progress({ note: `${++done} of ${plan.length} frames`, done, total: plan.length })
        return cell
      }
      const cells = await Promise.all(plan.map(one))
      return { moveId: move.id, width: size, height: size, cells }
    },
  }

  const airborne = (m: Move, tick: number) =>
    m.input.context === 'air' || m.motion.some((x) => x.dy !== 0 && tick >= x.from && tick <= x.to)

  const normalize: JobDef<NormalizeOut> = {
    kind: 'normalize',
    uses: [],
    key: (b, node) => {
      const m = getMove(b, node.moveId!)
      return {
        frames: b.hash(moveNode('frames', m.id)),
        ref: b.out<ReferenceOut>('referenceSheet')?.stats,
        height: b.out<BodyPlan>('bodyPlan')?.referenceHeight,
        size: m.size ?? null,
        motion: m.motion,
        n: m.artFrames,
        hit: m.hitboxes.map((h) => [h.from, h.to]),
      }
    },
    async run(ctx) {
      const move = getMove(ctx, ctx.node.moveId!),
        plan = artPlan(move)
      const fr = ctx.out<FramesOut>(moveNode('frames', move.id)),
        ref = ctx.out<ReferenceOut>('referenceSheet'),
        body = ctx.out<BodyPlan>('bodyPlan')
      const raws = await Promise.all(fr.cells.map(async (c) => keyBackground(await loadPng(ctx, c.hash)).raster))
      const res = normalizeMove({
        frames: raws,
        declared: plan.map((f) => declaredScale(move, f.index)),
        airborne: plan.map((f) => airborne(move, f.tick)),
        reference: ref.stats,
        referenceHeight: body.referenceHeight,
        canvas: CANVAS,
      })
      const cells: NormCell[] = []
      for (const [i, f] of res.frames.entries()) {
        const hash = await ctx.blobs.put(encodePng(f.body), 'image/png')
        const effectsHash = f.effects ? await ctx.blobs.put(encodePng(f.effects), 'image/png') : undefined
        ctx.artifact({ role: 'normalized', index: i, hash, width: CANVAS.width, height: CANVAS.height })
        cells.push({ index: i, hash, rawHash: fr.cells[i].hash, ...f.cell, ...(effectsHash ? { effectsHash } : {}) })
      }
      return { moveId: move.id, moveScale: res.moveScale, cells }
    },
  }

  const trace: JobDef<TraceOut> = {
    kind: 'trace',
    uses: [],
    key: (b, node) => {
      const m = getMove(b, node.moveId!)
      return {
        normalize: b.hash(moveNode('normalize', m.id)),
        hit: m.hitboxes.map((h) => [h.from, h.to, h.region, h.rect]),
        n: m.artFrames,
        frames: m.frames,
      }
    },
    async run(ctx) {
      const move = getMove(ctx, ctx.node.moveId!),
        plan = artPlan(move)
      const norm = ctx.out<NormalizeOut>(moveNode('normalize', move.id))
      const out: TraceOut = { moveId: move.id, frames: [] }
      for (const c of norm.cells) {
        const body = alphaMask(await loadPng(ctx, c.hash))
        const strike = plan[c.index]?.phase === 'active' ? (move.hitboxes[0]?.region ?? null) : null
        out.frames.push({
          index: c.index,
          ...traceFrame({
            body,
            canvas: CANVAS,
            strike,
            intent: strike ? (move.hitboxes[0]?.rect ?? null) : null,
            effects: c.effects.map((e) => e.rect),
          }),
        })
      }
      return out
    },
  }

  const questions = (move: Move, phase: string): VisionQuestion[] => [
    {
      id: 'pose',
      q: `Is the character in the ${phase} part of this move: "${move.description || move.name}"?`,
      expect: true,
    },
    { id: 'single', q: 'Is there exactly one character, whole and not cut off?', expect: true },
    { id: 'clean', q: 'Is the image free of text, borders and background scenery?', expect: true },
  ]

  const qa: JobDef<QaOut> = {
    kind: 'qa',
    uses: [{ port: 'vision', promptKey: 'judge' }],
    key: (b, node) => {
      const m = getMove(b, node.moveId!)
      return {
        move: hashOf(m),
        frames: b.hash(moveNode('frames', m.id)),
        normalize: b.hash(moveNode('normalize', m.id)),
        trace: b.hash(moveNode('trace', m.id)),
        ref: b.out<ReferenceOut>('referenceSheet')?.stats,
        checks: checks.map((c) => `${c.id}@${c.threshold}`),
      }
    },
    async run(ctx) {
      const move = getMove(ctx, ctx.node.moveId!),
        plan = artPlan(move),
        body = ctx.out<BodyPlan>('bodyPlan')
      const fr = ctx.out<FramesOut>(moveNode('frames', move.id)),
        norm = ctx.out<NormalizeOut>(moveNode('normalize', move.id)),
        tr = ctx.out<TraceOut>(moveNode('trace', move.id))
      const ref = ctx.out<ReferenceOut>('referenceSheet')
      const raws = await Promise.all(fr.cells.map(async (c) => keyBackground(await loadPng(ctx, c.hash)).raster))
      const normalized = await Promise.all(norm.cells.map((c) => loadPng(ctx, c.hash)))
      const masks = normalized.map((r) => alphaMask(r))
      const judge = ctx.model('vision')
      let judgeDown: string | null = null
      // judge answers from this node's last run, reused for cells whose image did not change (a retry redraws one cell)
      const judged = new Map(
        (ctx.previous?.output as QaOut | undefined)?.cells
          .filter((c) => c.normHash)
          .map((c) => [c.normHash!, c.checks.find((r) => r.check === JUDGE_CHECK.id)]) ?? [],
      )
      const cells: QaCell[] = []
      ctx.progress({ note: 'checking', done: 0, total: plan.length })
      for (const f of plan) {
        const i = f.index
        const cc: CellCtx = {
          move,
          index: i,
          plan: f,
          canvas: CANVAS,
          referenceHeight: body.referenceHeight,
          raw: raws[i],
          normalized: normalized[i],
          body: masks[i],
          norm: norm.cells[i],
          siblings: masks,
          trace: tr.frames[i],
          reference: ref.stats,
        }
        const results: CheckResult[] = []
        for (const c of checks) {
          let r: CheckResult
          try {
            r = await c.run(cc)
          } catch (e) {
            r = {
              check: c.id,
              score: 0,
              threshold: c.threshold,
              pass: false,
              detail: `check crashed: ${msg(e)}`,
              cost: c.cost,
            }
          }
          results.push(r)
          ctx.check(move.id, i, r)
        }
        const freeOk = results.every((r) => r.pass)
        if (judge) {
          let r: CheckResult
          const base = {
            check: JUDGE_CHECK.id,
            threshold: JUDGE_CHECK.threshold,
            cost: 'paid' as const,
            source: `${judge.provider}/${judge.model}`,
          }
          if (!freeOk)
            r = { ...base, score: 1, pass: true, skipped: true, detail: 'not run: a free check already failed' }
          else if (
            judged.get(norm.cells[i].hash)?.skipped === false &&
            judged.get(norm.cells[i].hash)?.source === base.source
          )
            r = { ...judged.get(norm.cells[i].hash)!, reused: true }
          else if (judgeDown) r = { ...base, score: 1, pass: true, skipped: true, detail: `skipped: ${judgeDown}` }
          else {
            try {
              const qs = questions(move, f.phase)
              const p = ctx.prompt('judge', { move: move.name, phase: f.phase })
              const a = await ctx.vision(
                {
                  png: encodePng(normalized[i]),
                  questions: qs.map((q) => ({ ...q, q: `${q.q}` })),
                  meta: {
                    task: 'judge',
                    hints: { moveId: move.id, frame: i, fake: ctx.build.config.params.fake, instruction: p.text },
                  },
                },
                { purpose: 'judge', frame: i },
              )
              const no = qs.filter((q) => a.answers[q.id] === 'no'),
                unclear = qs.filter((q) => a.answers[q.id] === 'unclear')
              const score = 1 - (no.length + 0.25 * unclear.length) / qs.length
              r = {
                ...base,
                score,
                pass: no.length === 0,
                skipped: false,
                detail: no.length
                  ? `judge said no to: ${no.map((q) => q.id).join(', ')}`
                  : unclear.length
                    ? `unclear on: ${unclear.map((q) => q.id).join(', ')}`
                    : 'judge agreed on every question',
              }
            } catch (e) {
              if (fatal(e)) throw e
              // a judge that is not there (no key, no browser model, timeout) is skipped and says so; it never fails the cell
              judgeDown = msg(e)
              r = { ...base, score: 1, pass: true, skipped: true, detail: `skipped: ${judgeDown}` }
            }
          }
          results.push(r)
          ctx.check(move.id, i, r)
        }
        const failed = results.filter((r) => !r.pass).map((r) => r.check)
        const score = Math.min(...results.filter((r) => !r.skipped).map((r) => r.score), 1)
        const attempt = fr.cells[i].attempt
        const status: CellStatus = !failed.length ? 'pass' : attempt < 2 ? 'retrying' : 'needs_user'
        cells.push({
          index: i,
          hash: fr.cells[i].hash,
          normHash: norm.cells[i].hash,
          status,
          score,
          checks: results,
          attempt,
        })
        ctx.cell(move.id, i, { status, failed, score, attempt })
        if (fr.cells[i].ledgerId) ctx.scoreLedger(fr.cells[i].ledgerId!, score)
        ctx.progress({ note: 'checking', done: i + 1, total: plan.length })
      }
      return {
        moveId: move.id,
        cells,
        passRate: cells.filter((c) => c.status === 'pass').length / Math.max(1, cells.length),
      }
    },
    /** one automatic retry per failed cell, with the failed checks fed back into the prompt (audit 7.4) */
    after(out: QaOut, _b: BuildReader, _n: NodeState): FollowUp[] {
      const retry = out.cells.filter((c) => c.status === 'retrying')
      if (!retry.length) return []
      return [
        {
          nodeId: moveNode('frames', out.moveId),
          reason: 'auto-retry',
          edits: (prev) => ({
            ...prev,
            cellFeedback: {
              ...(prev.cellFeedback ?? {}),
              ...Object.fromEntries(
                retry.map((c) => [
                  String(c.index),
                  c.checks
                    .filter((r) => !r.pass)
                    .map((r) => `${r.check} (${r.detail})`)
                    .join('; '),
                ]),
              ),
            },
            autoRetried: [...new Set([...(prev.autoRetried ?? []), ...retry.map((c) => c.index)])],
          }),
        },
      ]
    },
  }

  const inScope = (b: BuildReader, id: string) => !b.build.scope?.moveIds || b.build.scope.moveIds.includes(id)

  const exportJob: JobDef<ExportOut> = {
    kind: 'export',
    uses: [],
    key: (b) => ({
      concept: b.hash('concept'),
      body: b.hash('bodyPlan'),
      moveset: b.hash('moveset'),
      ref: b.hash('referenceSheet'),
      moves: (b.out<Moveset>('moveset')?.moves ?? [])
        .filter((m) => inScope(b, m.id))
        .map((m) => [
          m.id,
          b.hash(moveNode('normalize', m.id)),
          b.hash(moveNode('trace', m.id)),
          b.hash(moveNode('qa', m.id)),
        ]),
      overrides: b.build.overrides,
      thumbs: b.build.thumbs,
    }),
    async run(ctx) {
      const c = ctx.out<ConceptOut>('concept').concept,
        ms = ctx.out<Moveset>('moveset')
      const perMove: ExportInput['perMove'] = {}
      for (const m of ms.moves) {
        if (ctx.build.scope?.moveIds && !ctx.build.scope.moveIds.includes(m.id)) continue
        perMove[m.id] = {
          normalize: ctx.out(moveNode('normalize', m.id)),
          trace: ctx.out(moveNode('trace', m.id)),
          qa: ctx.out(moveNode('qa', m.id)),
        }
      }
      const fighter = exportFighter({
        id: slug(c.name) || 'fighter',
        concept: c,
        body: ctx.out('bodyPlan'),
        moveset: ms,
        canvas: { ...CANVAS },
        referenceSheet: ctx.out<ReferenceOut>('referenceSheet').hash,
        perMove,
        overrides: ctx.build.overrides,
        thumbs: ctx.build.thumbs,
      })
      const build = await ctx.blobs.put(utf8(JSON.stringify(fighter)), 'application/json')
      ctx.artifact({ role: 'build', hash: build, mime: 'application/json', index: 0 })
      const moves: ExportOut['moves'] = []
      for (const [i, m] of ms.moves.entries()) {
        const x = perMove[m.id]
        if (!x) continue
        const { sheet, layout } = packRow(await Promise.all(x.normalize.cells.map((cell) => loadPng(ctx, cell.hash))))
        const hash = await ctx.blobs.put(encodePng(sheet), 'image/png')
        ctx.artifact({ role: 'sheet', index: i + 1, hash, width: layout.width, height: layout.height })
        moves.push({ id: m.id, sheet: hash, animation: animationJson(m, hash, layout.cell, CANVAS) })
      }
      const boxSources: Record<string, number> = {}
      for (const m of fighter.moves)
        for (const s of m.sources) {
          boxSources[`hit:${s.hit}`] = (boxSources[`hit:${s.hit}`] ?? 0) + 1
          boxSources[`hurt:${s.hurt}`] = (boxSources[`hurt:${s.hurt}`] ?? 0) + 1
        }
      return {
        fighterId: fighter.id,
        build,
        publishable: fighter.publishable,
        unaccepted: fighter.unaccepted.length,
        moves,
        boxSources,
      }
    },
  }

  const jobs: Record<JobKind, JobDef> = {
    brief,
    concept,
    bodyPlan,
    moveset,
    movesetScore,
    referenceSheet,
    frames,
    normalize,
    trace,
    qa,
    export: exportJob,
  } as unknown as Record<JobKind, JobDef>

  return {
    job: (kind) => jobs[kind],
    graph(b) {
      const nodes: NodeSpec[] = [
        { id: 'brief', kind: 'brief', deps: [], label: 'Brief' },
        { id: 'concept', kind: 'concept', deps: ['brief'], label: 'Concept' },
        { id: 'bodyPlan', kind: 'bodyPlan', deps: ['concept'], label: 'Body plan' },
        { id: 'moveset', kind: 'moveset', deps: ['concept', 'bodyPlan'], label: 'Moveset' },
        { id: 'movesetScore', kind: 'movesetScore', deps: ['moveset', 'concept', 'bodyPlan'], label: 'Moveset score' },
        { id: 'referenceSheet', kind: 'referenceSheet', deps: ['concept', 'bodyPlan'], label: 'Reference sheet' },
      ]
      const ms = b.out<Moveset>('moveset')
      if (!ms) return nodes
      const exportDeps = ['concept', 'bodyPlan', 'moveset', 'referenceSheet']
      for (const m of ms.moves) {
        const f = moveNode('frames', m.id),
          n = moveNode('normalize', m.id),
          t = moveNode('trace', m.id),
          q = moveNode('qa', m.id)
        nodes.push(
          {
            id: f,
            kind: 'frames',
            moveId: m.id,
            deps: ['moveset', 'movesetScore', 'referenceSheet', 'concept', 'bodyPlan'],
            label: `${m.name}: frames`,
          },
          {
            id: n,
            kind: 'normalize',
            moveId: m.id,
            deps: [f, 'referenceSheet', 'moveset', 'bodyPlan'],
            label: `${m.name}: normalize`,
          },
          { id: t, kind: 'trace', moveId: m.id, deps: [n, 'moveset'], label: `${m.name}: trace boxes` },
          {
            id: q,
            kind: 'qa',
            moveId: m.id,
            deps: [f, n, t, 'referenceSheet', 'moveset', 'bodyPlan'],
            label: `${m.name}: QA`,
          },
        )
        if (inScope(b, m.id)) exportDeps.push(n, t, q)
      }
      nodes.push({ id: 'export', kind: 'export', deps: exportDeps, label: 'Export' })
      return nodes
    },
  }
}

export const CHECK_INFO = (extra: QaCheck[] = []) => [
  ...[...FREE_CHECKS, ...extra].map((c) => ({
    id: c.id,
    label: c.label,
    cost: c.cost,
    threshold: c.threshold,
    about: c.about,
  })),
  { ...JUDGE_CHECK, cost: 'paid' as const },
]
