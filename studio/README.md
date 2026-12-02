# Thousand Fighters studio

A tool for making a fighter from a one-line brief and seeing every step of how it was made.

- Separate from the game. Nothing here is imported by the game, and the game at the repo root is not changed.
- Runs on fake providers by default. No keys, no network, no cost.
- Real providers are wired but off until you turn them on (see "Real and stubbed").

## What it does

1. Takes a brief ("a tired lighthouse keeper").
2. Writes a concept, a body plan and a moveset. Scores the moveset against the game's rules.
3. Draws a reference sheet, then the frames of each move.
4. Normalizes every frame (scale, floor line, background) and traces hurt and hit boxes.
5. Checks every cell with free pixel checks, then a model judge on the cells that passed.
6. Retries a failed move once. If it still fails it is marked "needs a person".
7. Exports a fighter JSON plus sprite sheets.

Every step is a job with a cache key. Change one input and only the jobs downstream of it run again.

## Run it

```
cd studio
npm install
npm run dev        # API on :8787, page on :5173
```

Open http://localhost:5173. Pick `fake-fast` and press "Build fighter".

Other commands:

| Command              | What it does                                                                          |
| -------------------- | ------------------------------------------------------------------------------------- |
| `npm test`           | 110 tests, about 15 seconds, fake providers only                                      |
| `npm run typecheck`  | strict TypeScript over five projects                                                  |
| `npm run lint`       | ESLint (with layer boundaries) and Prettier check                                     |
| `npm run format`     | Prettier write                                                                        |
| `npm run build`      | page into `dist/`, server into `dist-server/`, Vercel function into `api/_studio.mjs` |
| `npm start`          | run the built server, which also serves the built page                                |
| `npm run exp -- ...` | run an experiment from the terminal                                                   |

Experiment from the terminal:

```
npm run exp -- --brief "a tired lighthouse keeper" --configs fake-fast,fake-flaky,fake-slow --cap 5
npm run exp -- --help
```

It prints one row per config: pass rate, retries, cost, time, failures by check.

## The page

- Start: brief, run config, cost estimate, past builds.
- Build: pipeline cards with streamed text, moves table, cost meter, Stop.
- Cell grid: every frame with its check results. Thumbs up or down, regenerate with a note.
- Gym: ruler, ghost reference, onion skin, box editing, tick timeline, a live mode you can play.
- Experiments: same brief across several configs, side by side.
- Configs: run configs, providers and prices, prompts, QA checks, which env vars are set.

The page talks to the API when one is running and keeps state on disk. With no API (or an API that keeps
nothing, like the Vercel function) it runs the same engine in a Web Worker in the tab, fakes only.

## Architecture

```
            web (React page)                    cli (exp)
              |         |                           |
     HTTP + SSE         Web Worker                  |
              |         |                           |
           server       |                           |
     (Hono, fs store,   |                           |
      sim validator)    |                           |
              \         |                          /
               +----- runtime ---------------------+
               (Studio, commands, memory store, client-task broker)
                   |                  |
                 jobs             providers
        (the pipeline graph)   (fake, deepinfra, anthropic, openai,
                   |             fal, bfl, local, chrome)
                   |                  |
                   +------ image -----+
            (png, normalize, trace, sheet, QA checks)
                          |
                        core
     (types, engine, budget, limiter, configs, prompts,
      moveset scorer, metrics, export, ports)
```

Rules, enforced by ESLint:

- `core` imports nothing else. `image` imports `core`. `jobs` and `providers` import `core` and `image`.
- `runtime` imports those four. `server` adds Node. `cli` uses `core`, `runtime`, `server`.
- `web` never imports `server` or `cli`.
- No `node:` imports outside `server`, `cli` and tests, so everything else also runs in a browser.

Where things are:

| Path                         | What                                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| `.src/core/engine.ts`        | job graph, content-hash cache keys, versions, pinning, budget, events                    |
| `.src/core/configs.ts`       | the run configs                                                                          |
| `.src/jobs/pipeline.ts`      | the fighter pipeline as jobs                                                             |
| `.src/image/checks/`         | the free QA checks                                                                       |
| `.src/providers/`            | one file per provider family, plus the fakes                                             |
| `.src/runtime/commands.ts`   | every command, with a zod schema. The HTTP routes and the tools endpoint both call these |
| `.src/server/app.ts`         | HTTP routes                                                                              |
| `.src/web/`                  | the page                                                                                 |
| `prompts/<key>/<version>.md` | prompt text                                                                              |

The source folder is `.src`, with a dot, so the game's root `tsc` does not pick the studio up. See "Decisions".

## API

- `POST /api/builds` starts a build and returns 202 with its id.
- `GET /api/builds/:id/events` is a server-sent event stream. Each event id is the build's revision. Send
  `Last-Event-ID` (or reconnect, the browser does it) and the stream replays from there.
- `GET /api/builds/:id?after=<rev>` is the polling form of the same thing.
- `GET /api/tools` lists every command with its JSON schema. `POST /api/tools/:name` calls one. This is the
  surface an agent would use.
- `GET /api/assets/:hash` serves an image by content hash.

## How to add things

A provider:

1. Write an adapter in `.src/providers/` that returns a `ProviderAdapter` (see `ports.ts` in core). Most
   HTTP providers fit `openaiCompat.ts` or `queued.ts`.
2. Add it to the list in `createRegistry` in `.src/providers/registry.ts`.
3. Add its env vars to `ENV_VARS` in the same file and to the table below.
4. Add a test with a mocked `fetch` in `.src/test/providers.test.ts`.

A QA check:

1. Write a `QaCheck` in `.src/image/checks/` (copy `scale.ts`).
2. Add it to `FREE_CHECKS` in `.src/image/checks/index.ts`.
3. It shows up in the cell grid, the Configs page and the experiment table on its own.

A prompt version:

1. Add `prompts/<key>/v2.md`. Never edit an existing version, cache keys name the version.
2. Point a run config at it (`prompts: { concept: 'v2' }`) or pick it per node in the page.

A run config:

1. Add an entry to `BUILTIN_CONFIGS` in `.src/core/configs.ts`, or
2. On the Configs page press "Copy to edit", change it and save. Saved configs live in the store.

## Environment variables

All are read by the server only. None is sent to the page and none belongs in the repo. Use Doppler or your
shell.

| Name                 | Used for                                                                        |
| -------------------- | ------------------------------------------------------------------------------- |
| `DEEPINFRA_API_KEY`  | DeepInfra text, vision, image and embeddings                                    |
| `DEEPINFRA_BASE_URL` | override for the DeepInfra endpoint                                             |
| `ANTHROPIC_API_KEY`  | Anthropic text and vision                                                       |
| `ANTHROPIC_BASE_URL` | override for the Anthropic endpoint                                             |
| `ANTHROPIC_EFFORT`   | effort level for Anthropic text calls (default medium)                          |
| `OPENAI_API_KEY`     | OpenAI text, vision and image                                                   |
| `OPENAI_BASE_URL`    | override for the OpenAI endpoint                                                |
| `FAL_KEY`            | fal.ai image models                                                             |
| `FAL_QUEUE_BASE_URL` | override for the fal queue endpoint                                             |
| `BFL_API_KEY`        | Black Forest Labs image models                                                  |
| `BFL_API_BASE_URL`   | override for the BFL endpoint                                                   |
| `LOCAL_BASE_URL`     | OpenAI-compatible server on your machine. Setting it enables the local provider |
| `LOCAL_API_KEY`      | key for the local server, if it wants one                                       |
| `STUDIO_PRICES`      | JSON price overrides, for example `{"deepinfra/<model>":{"in":0.2,"out":0.6}}`  |
| `STUDIO_ALLOW_REAL`  | set to `1` to let the server run configs that call paid providers               |
| `STUDIO_DATA_DIR`    | where the filesystem store writes (default `studio/.data`)                      |
| `STUDIO_STORAGE`     | `memory` or `fs` (default `fs` locally, `memory` on Vercel)                     |
| `PORT`               | API port (default 8787)                                                         |

## Real and stubbed

Works today, on fakes:

- The whole pipeline, caching, reruns, pinning, history, budget cap, Stop.
- All QA checks, auto-retry, thumbs, cell regenerate, box overrides.
- Experiments in the page and from the terminal.
- SSE with replay, polling, the tools endpoint.
- Memory store and filesystem store. Builds survive a server restart with the filesystem store.
- The in-browser runner.
- Export, validated against the game's own simulator on the server.

Written but never run against the real service:

- Adapters for DeepInfra, Anthropic, OpenAI, fal, BFL and a local OpenAI-compatible server. They are tested
  with a mocked `fetch` only. Expect small fixes on first contact.
- Chrome built-in AI as a judge. Needs a Chrome with the Prompt API. Without it the judge check is skipped
  and the cell says so.
- DeepInfra prices are not in the table. Set `STUDIO_PRICES`, or the build stops at the first unpriced call
  unless the config accepts unknown cost.

Stubbed:

- Durable hosted storage (`.src/server/durable.ts`). The plan in that file is R2 for images and Postgres for
  docs and events.
- Image formats other than PNG. A provider that returns JPEG or WebP needs a decoder passed to the
  normalizer.

To run a real config:

```
STUDIO_ALLOW_REAL=1 ANTHROPIC_API_KEY=... OPENAI_API_KEY=... npm run dev
```

Real configs have a default cap of $20 per build. A call that would cross the cap is not sent.

## Deploying

`vercel.json` builds the page and one function (`api/index.js`).

- Not yet tried on Vercel itself. The function bundle was run locally only.
- The function keeps nothing between invocations, so the page falls back to the in-browser runner there.
- Real runs on Vercel need the durable store first.

## Decisions

- `.src` instead of `src`: the root `tsconfig.json` type-checks every `.ts` file in the repo and the task
  was to not touch root files. To undo: add `studio` to the root tsconfig `exclude`, rename `.src` to `src`
  and replace `.src` in the studio configs.
- Thumbs down on a passing cell keeps it out of the export. Thumbs up on a failed cell lets it in.
- A QA rerun does not pay the judge again for a cell whose pixels did not change.
