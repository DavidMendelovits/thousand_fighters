// Commands are the write API. Each one is a named tool with a zod input schema: the HTTP routes, the tool
// endpoints an agent can call, the in-browser runner and the CLI all go through the same table.
import { z } from 'zod'
import { Brief, Rect } from '../core/schema'

const ModelRef = z.object({ provider: z.string().min(1), model: z.string().min(1) })
const Defects = z.record(z.string(), z.array(z.string())).optional()
export const RunConfigSchema = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .max(40),
  label: z.string().min(1).max(80),
  description: z.string().max(400).default(''),
  fake: z.boolean(),
  ports: z.object({ text: ModelRef, image: ModelRef, vision: ModelRef.nullable(), review: ModelRef.nullable() }),
  prompts: z.record(z.string(), z.string()),
  params: z.object({
    imageSize: z.number().int().min(64).max(2048),
    moves: z.number().int().min(1).max(40),
    concurrency: z.record(z.string(), z.number().int().min(1).max(32)).optional(),
    acceptUnknownCost: z.boolean().optional(),
    fake: z
      .object({
        latencyMs: z.number().min(0).max(60000).optional(),
        jitter: z.number().min(0).max(1).optional(),
        defects: Defects,
        priceScale: z.number().optional(),
      })
      .optional(),
    clientTaskTimeoutMs: z.number().int().min(100).max(120000).optional(),
  }),
})

const buildId = z.string().min(1)
const Edits = z.object({
  provider: z.string().optional(),
  model: z.string().optional(),
  promptVersion: z.string().optional(),
  promptOverride: z.string().max(20000).optional(),
  note: z.string().max(2000).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
})

export const COMMANDS = {
  'build.create': {
    description:
      'Start a build from a brief with a run config. Returns the build id at once; progress arrives as events.',
    input: z.object({
      brief: Brief,
      configId: z.string().optional(),
      config: RunConfigSchema.optional(),
      capUsd: z.number().min(0).max(1000).nullable().optional(),
      useCache: z.boolean().optional(),
    }),
  },
  'build.cancel': { description: 'Stop a build. Jobs in flight are aborted.', input: z.object({ buildId }) },
  'build.get': {
    description: 'Snapshot of a build: nodes, versions, cost, ledger, QA cells, overrides.',
    input: z.object({ buildId }),
  },
  'build.list': { description: 'Recent builds, newest first.', input: z.object({}) },
  'build.events': {
    description: 'Events of a build after a revision (the polling fallback).',
    input: z.object({ buildId, after: z.number().int().min(0).default(0) }),
  },
  'node.rerun': {
    description:
      'Rerun one node, optionally with a different provider, model, prompt version, prompt text, note or params. Only this node and what depends on it rerun.',
    input: z.object({ buildId, nodeId: z.string(), edits: Edits.optional(), force: z.boolean().optional() }),
  },
  'node.pin': {
    description: 'Pin a node to one of its versions (null unpins). A pinned node never reruns.',
    input: z.object({ buildId, nodeId: z.string(), version: z.number().int().min(1).nullable() }),
  },
  'cell.rerun': {
    description: 'Regenerate single frames of a move. Other cells are kept.',
    input: z.object({
      buildId,
      moveId: z.string(),
      frames: z.array(z.number().int().min(0)).min(1),
      note: z.string().max(2000).optional(),
    }),
  },
  'override.set': {
    description:
      'Hand-set the hit or hurt boxes of one frame (null clears). Overrides are kept apart from traced boxes and survive regeneration.',
    input: z.object({
      buildId,
      moveId: z.string(),
      frame: z.number().int().min(0),
      override: z.object({ hit: z.array(Rect).optional(), hurt: z.array(Rect).optional() }).nullable(),
      note: z.string().max(400).optional(),
    }),
  },
  'thumb.set': {
    description:
      'Thumbs up (1), down (-1) or clear (0) on one cell. A thumbs-up accepts a cell that failed QA; a thumbs-down rejects one that passed.',
    input: z.object({
      buildId,
      moveId: z.string(),
      frame: z.number().int().min(0),
      value: z.union([z.literal(1), z.literal(-1), z.literal(0)]),
    }),
  },
  'export.get': {
    description: 'The exported fighter of a finished build: build JSON, sprite sheets, animation JSON.',
    input: z.object({ buildId }),
  },
  estimate: {
    description: 'Estimated cost of one build per run config, from the price table. Unknown prices come back as null.',
    input: z.object({ configIds: z.array(z.string()).min(1), moves: z.number().int().min(1).max(40).optional() }),
  },
  'experiment.create': {
    description:
      "Run the same brief through several run configs side by side. With baseBuildId and moveIds it reruns only those moves, sharing the base build's concept and moveset.",
    input: z.object({
      name: z.string().max(80).optional(),
      brief: Brief.optional(),
      configIds: z.array(z.string()).min(1).max(8),
      repeats: z.number().int().min(1).max(5).default(1),
      capUsd: z.number().min(0).max(1000).nullable().optional(),
      baseBuildId: z.string().optional(),
      moveIds: z.array(z.string()).optional(),
    }),
  },
  'experiment.get': {
    description: 'An experiment with its metrics table. Best value per row is marked.',
    input: z.object({ experimentId: z.string() }),
  },
  'experiment.list': { description: 'Experiments, newest first.', input: z.object({}) },
  'config.save': { description: 'Save a custom run config.', input: z.object({ config: RunConfigSchema }) },
  'meta.get': {
    description: 'Run configs, providers and their availability, models and prices, prompt versions, QA checks.',
    input: z.object({}),
  },
  'client.hello': {
    description: 'A page reports whether it can run Chrome built-in AI.',
    input: z.object({ chrome: z.boolean() }),
  },
  'client.tasks': { description: 'Tasks waiting for a page to run them.', input: z.object({}) },
  'client.result': {
    description: 'A page returns the result of a client task.',
    input: z.object({
      taskId: z.string(),
      ok: z.boolean(),
      result: z.unknown().optional(),
      error: z.string().max(2000).optional(),
    }),
  },
} as const

export type CommandName = keyof typeof COMMANDS
export type CommandInput<N extends CommandName> = z.input<(typeof COMMANDS)[N]['input']>
export const COMMAND_NAMES = Object.keys(COMMANDS) as CommandName[]

export type ToolInfo = { name: string; description: string; inputSchema: unknown }
export const toolList = (): ToolInfo[] =>
  COMMAND_NAMES.map((name) => ({
    name,
    description: COMMANDS[name].description,
    inputSchema: z.toJSONSchema(COMMANDS[name].input, { unrepresentable: 'any', io: 'input' }),
  }))

export class CommandError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
    readonly issues?: unknown,
  ) {
    super(message)
    this.name = 'CommandError'
  }
}
