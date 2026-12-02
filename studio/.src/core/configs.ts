// Run configs: named, versioned choices of provider, model, prompt version and parameters per pipeline stage.
// A config is data. Add one here (or post one to the API) and it shows up on the configs page, in the experiment
// picker and in the CLI.
import type { RunConfig } from './types'

export const PROMPT_KEYS = ['concept', 'bodyPlan', 'moveset', 'review', 'reference', 'frame', 'judge'] as const
export type PromptKey = (typeof PROMPT_KEYS)[number]
const V1: Record<string, string> = Object.fromEntries(PROMPT_KEYS.map((k) => [k, 'v1']))

const fake = (model: string) => ({ provider: 'fake', model })

export const BUILTIN_CONFIGS: RunConfig[] = [
  {
    id: 'fake-fast',
    label: 'Fake, fast',
    fake: true,
    description:
      'Offline fake models with a few planted art defects, so QA, the automatic retry and the needs-a-person state all show up.',
    ports: {
      text: fake('fake-text-a'),
      image: fake('fake-image-fast'),
      vision: fake('fake-vision'),
      review: fake('fake-text-a'),
    },
    prompts: V1,
    params: {
      imageSize: 256,
      moves: 6,
      fake: {
        latencyMs: 25,
        jitter: 0.4,
        defects: {
          scaleDrift: ['strong:1'],
          backgroundBox: ['low-poke:2'],
          floorDrift: ['closer:1'],
          pop: ['riser:3'],
          persistent: ['riser:3'],
        },
      },
    },
  },
  {
    id: 'fake-flaky',
    label: 'Fake, cheap and flaky',
    fake: true,
    description:
      'Cheaper fake text model that writes lopsided movesets, and an image model with many defects. Exists to lose experiments.',
    ports: {
      text: fake('fake-text-b'),
      image: fake('fake-image-fast'),
      vision: fake('fake-vision'),
      review: fake('fake-text-b'),
    },
    prompts: V1,
    params: {
      imageSize: 256,
      moves: 6,
      fake: {
        latencyMs: 15,
        jitter: 0.6,
        defects: {
          scaleDrift: ['*:1'],
          pop: ['jab:2', 'riser:3'],
          offPalette: ['strong:2'],
          wrongPose: ['closer:2'],
          looseBlob: ['burst:0'],
          persistent: ['jab:2', 'strong:2', 'closer:2'],
          failOnce: ['frame:low-poke:0'],
        },
      },
    },
  },
  {
    id: 'fake-slow',
    label: 'Fake, slow and clean',
    fake: true,
    description:
      'Slower, pricier fake image model with no defects. Exists to win on quality and lose on time and cost.',
    ports: {
      text: fake('fake-text-a'),
      image: fake('fake-image-slow'),
      vision: fake('fake-vision'),
      review: fake('fake-text-a'),
    },
    prompts: V1,
    params: { imageSize: 256, moves: 6, fake: { latencyMs: 40, jitter: 0.2, defects: {} } },
  },
  {
    id: 'fake-unpriced',
    label: 'Fake, price unknown',
    fake: true,
    description:
      'Fake image model with no listed price. Under a cap the build refuses it unless unknown prices are accepted; the cost shows as unknown, never as zero.',
    ports: { text: fake('fake-text-a'), image: fake('fake-image-unpriced'), vision: null, review: null },
    prompts: V1,
    params: { imageSize: 256, moves: 3, acceptUnknownCost: true, fake: { latencyMs: 15, defects: {} } },
  },
  {
    id: 'cheap-v1',
    label: 'Cheap v1 (DeepInfra)',
    fake: false,
    description:
      'Open-weights models on DeepInfra for every stage. Needs DEEPINFRA_API_KEY. Prices are not in the table: set STUDIO_PRICES or accept unknown cost.',
    ports: {
      text: { provider: 'deepinfra', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
      image: { provider: 'deepinfra', model: 'black-forest-labs/FLUX-1-schnell' },
      vision: { provider: 'deepinfra', model: 'meta-llama/Llama-3.2-11B-Vision-Instruct' },
      review: null,
    },
    prompts: V1,
    params: { imageSize: 1024, moves: 10 },
  },
  {
    id: 'quality-v1',
    label: 'Quality v1 (Anthropic + OpenAI)',
    fake: false,
    description:
      'Claude Opus 5.5 writes the fighter, GPT Image 2.5 Sunburst draws it with reference images, Claude Haiku 5.5 judges cells. Needs ANTHROPIC_API_KEY and OPENAI_API_KEY.',
    ports: {
      text: { provider: 'anthropic', model: 'claude-opus-5-5' },
      image: { provider: 'openai', model: 'gpt-image-2.5-sunburst' },
      vision: { provider: 'anthropic', model: 'claude-haiku-5-5' },
      review: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
    },
    prompts: V1,
    params: { imageSize: 1024, moves: 12 },
  },
  {
    id: 'quality-fal-v1',
    label: 'Quality v1, fal image',
    fake: false,
    description:
      'Same text and judge models as quality-v1 with Nano Banana 2 on fal.ai for the art. Needs ANTHROPIC_API_KEY and FAL_KEY.',
    ports: {
      text: { provider: 'anthropic', model: 'claude-opus-5-5' },
      image: { provider: 'fal', model: 'fal-ai/nano-banana-2/edit' },
      vision: { provider: 'anthropic', model: 'claude-haiku-5-5' },
      review: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
    },
    prompts: V1,
    params: { imageSize: 1024, moves: 12 },
  },
  {
    id: 'local-v1',
    label: 'Local v1',
    fake: false,
    description:
      'Everything on an OpenAI-compatible server you run (LOCAL_BASE_URL). Model names are whatever that server serves: edit them per node or copy this config.',
    ports: {
      text: { provider: 'local', model: 'llama3.3' },
      image: { provider: 'local', model: 'flux-schnell' },
      vision: { provider: 'local', model: 'llava' },
      review: null,
    },
    prompts: V1,
    params: { imageSize: 512, moves: 8 },
  },
  {
    id: 'chrome-qa',
    label: 'Chrome QA',
    fake: true,
    description:
      'Fake text and art, with the judge check answered by Chrome built-in AI in your own browser. Where the Prompt API is missing the judge check is skipped and says so.',
    ports: {
      text: fake('fake-text-a'),
      image: fake('fake-image-fast'),
      vision: { provider: 'chrome', model: 'gemini-nano' },
      review: null,
    },
    prompts: V1,
    params: {
      imageSize: 256,
      moves: 4,
      clientTaskTimeoutMs: 20000,
      fake: { latencyMs: 25, defects: { wrongPose: ['jab:1'] } },
    },
  },
]

export const configById = (id: string, extra: RunConfig[] = []): RunConfig | undefined =>
  [...extra, ...BUILTIN_CONFIGS].find((c) => c.id === id)

export const ARCHETYPES: { id: string; label: string; brief: string }[] = [
  {
    id: 'rushdown',
    label: 'Rushdown',
    brief: 'Fast, short reach, wins up close with quick strings and a low/overhead mix.',
  },
  { id: 'zoner', label: 'Zoner', brief: 'Keeps the opponent out with projectiles and long pokes, weak when cornered.' },
  { id: 'grappler', label: 'Grappler', brief: 'Slow and heavy, big damage from one touch, armored approach.' },
  { id: 'trickster', label: 'Trickster', brief: 'Odd movement, traps and a size-changing stance.' },
]

export const SAMPLE_BRIEFS = [
  'A tired lighthouse keeper who fights with the lamp. Tall, slow, long reach.',
  'A blob of living ink that splits tentacles in an X and grows when it is angry.',
  'Two small raccoons in one long coat pretending to be a boxer.',
]
