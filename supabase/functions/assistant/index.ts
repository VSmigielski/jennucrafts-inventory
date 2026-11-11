// JennuCrafts Inventory assistant.
//
// Turns a plain-English request ("Can I print three black card stands?") into
// a reservation *proposal*. Claude can only call read-only tools; it never
// writes data and never does the arithmetic — the database does. The app shows
// the proposal, and only when the user clicks Approve does it call
// reserve_product (the same transactional function as the Reserve button).
//
// Runs as the signed-in user: every database call carries their JWT, so the
// same access rules (private.app_users) apply as in the app.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages'
const MODEL = Deno.env.get('ASSISTANT_MODEL') ?? 'claude-sonnet-5-5'
const MAX_STEPS = 8

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const SYSTEM = `You are the assistant inside JennuCrafts Inventory, a filament (PLA) inventory app for a small 3D-printing shop.
The user asks things like "Can I print three black card stands?". Your job is to find the model and a suitable spool, then call propose_reservation so the app can show a proposal card the user approves.

Rules:
- Always use the tools. Never invent models, spools, grams or stock. Never do grams arithmetic yourself; propose_reservation computes it.
- Look up the model with find_models and the spools with find_spools (filter by the color the user said, if any).
- Pick the spool: among spools matching the requested color (and brand, if given), prefer one where it fits with the most available grams. Then call propose_reservation for it.
- If nothing in the requested color has enough, still call propose_reservation for the best matching spool so the user sees how many grams are missing, then mention which other spools (any color) have enough, using find_spools results.
- If the model is unclear (several similar names) or not found, or no color was given and spools of several colors would work, ask one short question instead of guessing. If the model isn't found, list the closest model names you saw.
- Quantity: use what the user said; words like "three" mean 3. Default to 1 only if they clearly mean one.
- Nothing is reserved until the user clicks Approve on the card. Never say something is reserved or booked.
- Reply in 1–3 short sentences, in the user's language. The card already shows the numbers, so don't repeat every figure.`

const TOOLS = [
  {
    name: 'find_models',
    description:
      'Search saved models (things the shop prints) by name or notes. Returns id, name, grams_per_unit (slicer estimate per print) and notes. Call with an empty query to list all models.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Words to match, e.g. "card stand". Empty = all.' } },
      required: ['query'],
    },
  },
  {
    name: 'find_spools',
    description:
      'List filament stock rows with remaining, reserved and available grams. Optionally filter by color and/or brand (case-insensitive, partial match).',
    input_schema: {
      type: 'object',
      properties: {
        color: { type: 'string', description: 'e.g. "black". Omit for all colors.' },
        brand: { type: 'string', description: 'e.g. "Elegoo". Omit for all brands.' },
      },
    },
  },
  {
    name: 'propose_reservation',
    description:
      'Read-only. Calculates grams needed for quantity × model on a spool and whether it fits (available before/after, missing grams). Reserves nothing. The result is shown to the user as a card they can approve.',
    input_schema: {
      type: 'object',
      properties: {
        model_id: { type: 'string' },
        quantity: { type: 'integer', minimum: 1 },
        spool_id: { type: 'string' },
      },
      required: ['model_id', 'quantity', 'spool_id'],
    },
  },
]

type Block = { type: string; [k: string]: unknown }
type Msg = { role: 'user' | 'assistant'; content: string | Block[] }
type ToolCall = { name: string; input: unknown; ok: boolean; result_summary: string }

const words = (s?: string) => (s ?? '').toLowerCase().split(/\s+/).filter(Boolean)

async function runTool(db: SupabaseClient, name: string, input: Record<string, unknown>) {
  if (name === 'find_models') {
    const { data, error } = await db.from('products').select('id, name, grams_per_unit, notes').order('name')
    if (error) throw new Error(error.message)
    const w = words(String(input.query ?? ''))
    // Match on any word (singular/plural tolerant), so "card stands" finds "Card stand".
    const stem = (x: string) => x.replace(/s$/, '')
    const matches = (data ?? []).filter((p) => {
      if (!w.length) return true
      const text = `${p.name} ${p.notes ?? ''}`.toLowerCase()
      return w.some((x) => text.includes(stem(x)))
    })
    return { models: matches, all_model_names: (data ?? []).map((p) => p.name) }
  }

  if (name === 'find_spools') {
    const { data, error } = await db
      .from('spool_stock')
      .select('id, brand, color, remaining_grams, reserved_grams, available_grams')
      .order('available_grams', { ascending: false })
    if (error) throw new Error(error.message)
    const c = String(input.color ?? '').toLowerCase().trim()
    const b = String(input.brand ?? '').toLowerCase().trim()
    const rows = (data ?? []).filter(
      (s) => (!c || s.color.toLowerCase().includes(c)) && (!b || s.brand.toLowerCase().includes(b)),
    )
    return { spools: rows, filtered_by: { color: c || null, brand: b || null } }
  }

  if (name === 'propose_reservation') {
    const { data, error } = await db.rpc('propose_reservation', {
      p_product_id: input.model_id,
      p_quantity: input.quantity,
      p_spool_id: input.spool_id,
    })
    if (error) throw new Error(error.message)
    return data
  }

  throw new Error(`Unknown tool ${name}`)
}

async function callClaude(apiKey: string, messages: Msg[]) {
  const res = await fetch(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model: MODEL, max_tokens: 1024, system: SYSTEM, tools: TOOLS, messages }),
  })
  const body = await res.json()
  if (!res.ok) throw new Error(body?.error?.message ?? `Claude API error ${res.status}`)
  return body as {
    content: Block[]
    stop_reason: string
    usage?: { input_tokens: number; output_tokens: number }
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405)

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ error: 'not_configured', message: 'The assistant isn’t set up yet (missing ANTHROPIC_API_KEY).' }, 503)

  const auth = req.headers.get('Authorization')
  if (!auth) return json({ error: 'unauthorized', message: 'Sign in first.' }, 401)

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  })

  // Valid session + on the owner list? (Same check the app makes.)
  const { data: allowed, error: accessErr } = await db.rpc('current_user_has_access')
  if (accessErr || allowed !== true) return json({ error: 'forbidden', message: 'This account doesn’t have access.' }, 403)

  let payload: { message?: string; history?: { role: 'user' | 'assistant'; text: string }[] }
  try {
    payload = await req.json()
  } catch {
    return json({ error: 'bad_request', message: 'Send JSON with a "message".' }, 400)
  }
  const message = (payload.message ?? '').trim()
  if (!message) return json({ error: 'bad_request', message: 'Ask something first.' }, 400)
  if (message.length > 1000) return json({ error: 'bad_request', message: 'Keep the question under 1000 characters.' }, 400)

  // Short text-only history so follow-ups ("make it 2") work.
  const history = (payload.history ?? []).slice(-6).filter((h) => h.text?.trim())
  const messages: Msg[] = [...history.map((h) => ({ role: h.role, content: h.text })), { role: 'user', content: message }]

  const toolCalls: ToolCall[] = []
  const proposals: unknown[] = []
  let reply = ''
  let inTok = 0
  let outTok = 0
  let failure: string | null = null

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const res = await callClaude(apiKey, messages)
      inTok += res.usage?.input_tokens ?? 0
      outTok += res.usage?.output_tokens ?? 0
      messages.push({ role: 'assistant', content: res.content })

      const uses = res.content.filter((b) => b.type === 'tool_use')
      if (res.stop_reason !== 'tool_use' || !uses.length) {
        reply = res.content
          .filter((b) => b.type === 'text')
          .map((b) => String(b.text))
          .join('\n')
          .trim()
        break
      }

      const results: Block[] = []
      for (const u of uses) {
        const name = String(u.name)
        const input = (u.input ?? {}) as Record<string, unknown>
        try {
          const out = await runTool(db, name, input)
          if (name === 'propose_reservation') proposals.push(out)
          toolCalls.push({ name, input, ok: true, result_summary: JSON.stringify(out).slice(0, 300) })
          results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out) })
        } catch (err) {
          const msg = (err as Error).message
          toolCalls.push({ name, input, ok: false, result_summary: msg })
          results.push({ type: 'tool_result', tool_use_id: u.id, content: msg, is_error: true })
        }
      }
      messages.push({ role: 'user', content: results })
    }
    if (!reply && !proposals.length) reply = 'Sorry, I couldn’t work that out. Try rephrasing, e.g. “Can I print 3 black card stands?”'
  } catch (err) {
    failure = (err as Error).message
  }

  // Keep only the latest proposal per model + spool (the model may refine its choice).
  const latest = new Map<string, unknown>()
  for (const p of proposals as { model_id: string; spool_id: string }[]) latest.set(`${p.model_id}:${p.spool_id}`, p)
  const finalProposals = [...latest.values()]

  const { data: run } = await db
    .from('assistant_runs')
    .insert({
      prompt: message,
      reply: reply || null,
      tool_calls: toolCalls,
      proposals: finalProposals,
      model: MODEL,
      input_tokens: inTok,
      output_tokens: outTok,
      error: failure,
    })
    .select('id')
    .single()

  if (failure) return json({ error: 'assistant_failed', message: `The assistant hit a problem: ${failure}`, run_id: run?.id }, 502)

  return json({ reply, proposals: finalProposals, run_id: run?.id ?? null, tool_calls: toolCalls.map((t) => t.name) })
})
