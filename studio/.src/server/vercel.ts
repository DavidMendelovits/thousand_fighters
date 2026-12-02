// Vercel entry: the same Hono app as one function. Storage is memory per instance, so nothing here outlives the
// instance and two requests may land on different instances. The page therefore defaults to its in-browser runner on
// such a deployment (health reports durable: false). See README "Deploying".
import { handle } from 'hono/vercel'
import { promptRegistry } from '../core/prompts'
import { createApp } from './app'
import { bootStudio } from './boot'

/** the prompt files, inlined by scripts/build-server.mjs because a function has no prompts/ folder beside it */
declare const __STUDIO_PROMPTS__: { key: string; version: string; text: string }[] | undefined

const prompts = typeof __STUDIO_PROMPTS__ !== 'undefined' ? promptRegistry(__STUDIO_PROMPTS__) : undefined
const { studio } = bootStudio({ storage: 'memory', sim: false, prompts })
export const app = createApp(studio, { durable: false })
// Named method exports only: Vercel's Node runtime treats a default export as the (req, res) signature and ignores the
// returned Response.
const handler = handle(app)
export const GET = handler
export const POST = handler
export const OPTIONS = handler
