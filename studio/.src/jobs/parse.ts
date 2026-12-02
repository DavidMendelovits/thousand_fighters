// Getting JSON out of a model's reply, and asking once more when it cannot be used.
import type { z } from 'zod'
import type { CallOpts, JobCtx } from '../core/engine'
import type { RequestMeta } from '../core/ports'

/** The last fenced json block if there is one, else the outermost braces. */
export function extractJson(text: string): { json: string; before: string } | null {
  const fences = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)]
  const fenced = fences[fences.length - 1]
  if (fenced && fenced[1].trim().startsWith('{'))
    return { json: fenced[1].trim(), before: text.slice(0, fenced.index).trim() }
  const a = text.indexOf('{'),
    b = text.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  return { json: text.slice(a, b + 1), before: text.slice(0, a).trim() }
}

export function parseWith<T>(
  schema: z.ZodType<T>,
  text: string,
): { ok: true; value: T; before: string } | { ok: false; error: string } {
  const x = extractJson(text)
  if (!x) return { ok: false, error: 'no JSON object in the reply' }
  let raw: unknown
  try {
    raw = JSON.parse(x.json)
  } catch (e) {
    return { ok: false, error: `invalid JSON: ${e instanceof Error ? e.message : String(e)}` }
  }
  const r = schema.safeParse(raw)
  if (r.success) return { ok: true, value: r.data, before: x.before }
  return {
    ok: false,
    error: r.error.issues
      .slice(0, 6)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; '),
  }
}

/** Ask for JSON, streaming the text to the page. One more try with the error appended if the reply cannot be parsed. */
export async function askJson<T>(
  ctx: JobCtx,
  port: 'text' | 'review',
  schema: z.ZodType<T>,
  prompt: string,
  meta: RequestMeta,
  o: CallOpts & { stream?: boolean; json?: boolean },
): Promise<{ value: T; before: string; attempts: number }> {
  let ask = prompt,
    last = ''
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await ctx.text(
      port,
      { prompt: ask, json: o.json, meta },
      {
        ...o,
        purpose: attempt === 1 ? o.purpose : `${o.purpose} (JSON retry)`,
        onDelta: o.stream === false ? undefined : (d) => ctx.progress({ text: d }),
      },
    )
    const p = parseWith(schema, res.text)
    if (p.ok) return { value: p.value, before: p.before, attempts: attempt }
    last = p.error
    ctx.progress({ note: `reply could not be used (${p.error}); asking once more` })
    ask = `${prompt}\n\nYour last reply could not be used: ${p.error}\nReply again. The JSON must be valid and match the shape exactly.`
  }
  throw new Error(`the model's reply could not be parsed after one retry: ${last}`)
}
