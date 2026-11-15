// In-browser stand-in for the Supabase backend, used only by the public demo
// (built with VITE_DEMO=true). It answers the same REST / RPC / function calls
// the app makes, applies the same rules as the database functions (stock check,
// per-spool totals, COGS, plates, one row per brand + color), and keeps
// everything in memory so a refresh resets the demo. Nothing leaves the browser.

import { PARTS, PLATES, PRINT_LOGS, PRODUCTS, RESERVATIONS, SPOOLS } from './data'

type Row = Record<string, unknown>
type Db = Record<string, Row[]>

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x))
const uid = () => crypto.randomUUID()
const nowIso = () => new Date().toISOString()
const round2 = (n: number) => Math.round(n * 100) / 100

const db: Db = {
  spools: clone(SPOOLS),
  products: clone(PRODUCTS),
  model_plates: clone(PLATES),
  model_parts: clone(PARTS),
  reservations: clone(RESERVATIONS),
  print_logs: clone(PRINT_LOGS),
  stock_purchases: [],
  model_files: [],
  assistant_runs: [],
}

class DbError extends Error {
  code: string
  hint: string
  details: string | null
  constructor(message: string, hint: string, code = 'P0001', details: string | null = null) {
    super(message)
    this.code = code
    this.hint = hint
    this.details = details
  }
}

// ---------------------------------------------------------------------------
// Derived views
// ---------------------------------------------------------------------------

function reservedOn(spoolId: string) {
  return db.reservations
    .filter((r) => r.spool_id === spoolId && r.status === 'reserved')
    .reduce((t, r) => t + Number(r.grams), 0)
}

function spoolStock(): Row[] {
  return db.spools.map((s) => {
    const reserved = reservedOn(String(s.id))
    return {
      id: s.id,
      brand: s.brand,
      color: s.color,
      remaining_grams: s.remaining_grams,
      reserved_grams: reserved,
      available_grams: Number(s.remaining_grams) - reserved,
      created_at: s.created_at,
      regular_price_per_kg: s.regular_price_per_kg,
      paid_price_per_kg: s.paid_price_per_kg,
    }
  })
}

function productRows(): Row[] {
  return db.products.map((p) => {
    const parts = db.model_parts.filter((mp) => mp.product_id === p.id)
    const plates = db.model_plates.filter((pl) => pl.product_id === p.id)
    const minutes = plates.filter((pl) => pl.print_minutes != null)
    return {
      ...p,
      grams_per_unit: parts.reduce((t, mp) => t + Number(mp.grams), 0),
      print_minutes: minutes.length ? minutes.reduce((t, pl) => t + Number(pl.print_minutes), 0) : null,
    }
  })
}

function modelCosts(): Row[] {
  return db.products.map((p) => {
    const parts = db.model_parts.filter((mp) => mp.product_id === p.id)
    const spools = parts.map((mp) => db.spools.find((s) => s.id === mp.default_spool_id))
    const paidMissing = spools.filter((s) => s?.paid_price_per_kg == null).length
    const regMissing = spools.filter((s) => s?.regular_price_per_kg == null).length
    const sum = (key: string) =>
      round2(parts.reduce((t, mp, i) => t + (Number(mp.grams) * Number(spools[i]?.[key] ?? 0)) / 1000, 0))
    return {
      product_id: p.id,
      grams_per_unit: parts.reduce((t, mp) => t + Number(mp.grams), 0),
      parts: parts.length,
      parts_without_price: paidMissing,
      cost_paid: paidMissing ? null : sum('paid_price_per_kg'),
      cost_regular: regMissing ? null : sum('regular_price_per_kg'),
      parts_without_regular: regMissing,
    }
  })
}

function table(name: string): Row[] {
  if (name === 'spool_stock') return spoolStock()
  if (name === 'model_costs') return modelCosts()
  if (name === 'products') return productRows()
  if (!(name in db)) throw new DbError(`relation "${name}" does not exist`, '', '42P01')
  return db[name]
}

// ---------------------------------------------------------------------------
// Functions (same rules as the Postgres functions)
// ---------------------------------------------------------------------------

function requireSpool(id: unknown) {
  const s = db.spools.find((x) => x.id === id)
  if (!s) throw new DbError('Spool not found.', 'spool_not_found', 'P0002')
  return s
}

function reserveFilament(spoolId: string, grams: number, jobName: string): Row {
  if (!(grams > 0)) throw new DbError('Grams to reserve must be greater than 0.', 'invalid_grams', '22023')
  if (!jobName?.trim()) throw new DbError('Give the print job a name.', 'invalid_job_name', '22023')
  const s = requireSpool(spoolId)
  const available = Number(s.remaining_grams) - reservedOn(spoolId)
  if (grams > available) {
    const missing = round2(grams - available)
    throw new DbError(
      `Not enough filament: ${available.toFixed(2)} g available, ${grams} g requested, short by ${missing.toFixed(2)} g.`,
      'insufficient_filament',
      'P0001',
      JSON.stringify({ available_grams: available, requested_grams: grams, missing_grams: missing }),
    )
  }
  const row: Row = {
    id: uid(), spool_id: spoolId, job_name: jobName.trim(), grams, status: 'reserved',
    product_id: null, quantity: null, part_id: null, group_id: null, cost_paid: null,
    created_at: nowIso(), closed_at: null,
  }
  db.reservations.push(row)
  return row
}

function proposeModel(productId: string, quantity: number, overrides: Record<string, string> = {}): Row {
  if (!(quantity >= 1)) throw new DbError('Quantity must be at least 1.', 'invalid_quantity', '22023')
  const product = productRows().find((p) => p.id === productId)
  if (!product) throw new DbError('Model not found.', 'product_not_found', 'P0002')
  const plates = db.model_plates
    .filter((pl) => pl.product_id === productId)
    .sort((a, b) => Number(a.position) - Number(b.position))
  const plateOrder = new Map(plates.map((pl, i) => [pl.id, i]))
  const parts = db.model_parts
    .filter((mp) => mp.product_id === productId)
    .sort((a, b) => (plateOrder.get(a.plate_id) ?? 0) - (plateOrder.get(b.plate_id) ?? 0) || Number(a.position) - Number(b.position))

  const planned = parts.map((mp) => {
    const spoolId = overrides[String(mp.id)] ?? mp.default_spool_id
    if (!spoolId)
      throw new DbError(`Choose a filament for the "${mp.label}" part of ${product.name}.`, 'part_without_spool', '22023')
    return { mp, spoolId: String(spoolId), need: Number(mp.grams) * quantity }
  })
  const perSpool = new Map<string, number>()
  for (const x of planned) perSpool.set(x.spoolId, (perSpool.get(x.spoolId) ?? 0) + x.need)

  const stock = new Map(spoolStock().map((s) => [s.id, s]))
  const outParts = planned.map((x) => {
    const st = stock.get(x.spoolId)
    if (!st) throw new DbError('Spool not found.', 'spool_not_found', 'P0002')
    const spoolNeed = perSpool.get(x.spoolId) ?? 0
    const avail = Number(st.available_grams)
    const price = st.paid_price_per_kg as number | null
    return {
      part_id: x.mp.id, label: x.mp.label,
      plate: plates.find((pl) => pl.id === x.mp.plate_id)?.name ?? null,
      grams_per_unit: x.mp.grams, grams_needed: x.need,
      spool_id: st.id, brand: st.brand, color: st.color,
      remaining_grams: st.remaining_grams, reserved_grams: st.reserved_grams, available_grams: avail,
      spool_needed: spoolNeed, available_after: avail - spoolNeed,
      fits: spoolNeed <= avail, missing_grams: Math.max(spoolNeed - avail, 0),
      paid_price_per_kg: price, cost_paid: price == null ? null : round2((x.need * price) / 1000),
    }
  })
  const unpriced = outParts.filter((p) => p.paid_price_per_kg == null).length
  const minutes = product.print_minutes as number | null
  return {
    model_id: product.id, model_name: product.name, quantity,
    grams_per_unit: product.grams_per_unit, grams_needed: Number(product.grams_per_unit) * quantity,
    print_minutes_per_unit: minutes, print_minutes_total: minutes == null ? null : minutes * quantity,
    plates: plates.map((pl) => ({
      plate_id: pl.id, name: pl.name, print_minutes: pl.print_minutes,
      print_minutes_total: pl.print_minutes == null ? null : Number(pl.print_minutes) * quantity,
    })),
    parts: outParts,
    fits: outParts.every((p) => p.fits),
    cost_paid: unpriced ? null : round2(outParts.reduce((t, p) => t + (p.cost_paid ?? 0), 0)),
    parts_without_price: unpriced,
  }
}

function reserveModel(productId: string, quantity: number, overrides: Record<string, string> = {}): Row {
  const plan = proposeModel(productId, quantity, overrides)
  const parts = plan.parts as Row[]
  // All or nothing: check every part first (the real function holds row locks).
  for (const p of parts) {
    if (!p.fits) {
      reserveFilament(String(p.spool_id), Number(p.spool_needed), 'check') // throws the "short by" error
    }
  }
  const group = uid()
  const multi = parts.length > 1
  const ids: string[] = []
  for (const p of parts) {
    const r = reserveFilament(
      String(p.spool_id),
      Number(p.grams_needed),
      multi ? `${quantity}× ${plan.model_name} (${p.label})` : `${quantity}× ${plan.model_name}`,
    )
    Object.assign(r, { product_id: productId, quantity, part_id: p.part_id, group_id: group, cost_paid: p.cost_paid })
    ids.push(String(r.id))
  }
  return {
    group_id: group, reservation_ids: ids, job_name: `${quantity}× ${plan.model_name}`,
    grams: plan.grams_needed, cost_paid: plan.cost_paid,
  }
}

function addSpoolStock(a: Row): Row[] {
  const brand = String(a.p_brand ?? '').trim()
  const color = String(a.p_color ?? '').trim()
  const grams = Number(a.p_grams)
  const reg = a.p_regular_price_per_kg == null ? null : Number(a.p_regular_price_per_kg)
  const paid = a.p_paid_price_per_kg == null ? null : Number(a.p_paid_price_per_kg)
  if (!(grams > 0)) throw new DbError('Grams to add must be greater than 0.', 'invalid_grams', '22023')
  if (!brand || !color) throw new DbError('Brand and color are required.', 'invalid_spool', '22023')
  const existing = db.spools.find(
    (s) => String(s.brand).toLowerCase() === brand.toLowerCase() && String(s.color).toLowerCase() === color.toLowerCase(),
  )
  const avg = (old: unknown, add: number | null, onHand: number) =>
    add == null ? old : old == null || onHand === 0 ? add : round2((Number(old) * onHand + add * grams) / (onHand + grams))
  let s: Row
  if (existing) {
    const onHand = Number(existing.remaining_grams)
    existing.regular_price_per_kg = avg(existing.regular_price_per_kg, reg, onHand)
    existing.paid_price_per_kg = avg(existing.paid_price_per_kg, paid, onHand)
    existing.remaining_grams = onHand + grams
    s = existing
  } else {
    s = { id: uid(), brand, color, remaining_grams: grams, regular_price_per_kg: reg, paid_price_per_kg: paid, created_at: nowIso() }
    db.spools.push(s)
  }
  return [{ ...s, merged: Boolean(existing) }]
}

function updateSpool(a: Row): Row {
  const s = requireSpool(a.p_spool_id)
  const remaining = Number(a.p_remaining_grams)
  const reserved = reservedOn(String(s.id))
  if (remaining < reserved)
    throw new DbError(`Spool has ${reserved.toFixed(2)} g reserved; remaining grams cannot drop below that.`, 'below_reserved')
  const brand = String(a.p_brand).trim()
  const color = String(a.p_color).trim()
  const dup = db.spools.find(
    (x) => x.id !== s.id && String(x.brand).toLowerCase() === brand.toLowerCase() && String(x.color).toLowerCase() === color.toLowerCase(),
  )
  if (dup) throw new DbError(`There is already a ${brand} ${color} row. Add the grams there instead.`, 'duplicate_spool', '23505')
  Object.assign(s, {
    brand, color, remaining_grams: remaining,
    regular_price_per_kg: a.p_regular_price_per_kg, paid_price_per_kg: a.p_paid_price_per_kg,
  })
  return s
}

function recordPrint(a: Row): Row {
  const r = db.reservations.find((x) => x.id === a.p_reservation_id)
  if (!r) throw new DbError('Reservation not found.', 'reservation_not_found', 'P0002')
  if (r.status !== 'reserved') throw new DbError('This reservation is already closed.', 'reservation_closed')
  const s = requireSpool(r.spool_id)
  const used = Number(a.p_grams_used)
  const outcome = String(a.p_outcome)
  if (used > Number(s.remaining_grams))
    throw new DbError(`The spool only has ${s.remaining_grams} g left, so ${used} g can't have been used.`, 'more_than_remaining')
  const others = db.reservations
    .filter((x) => x.spool_id === s.id && x.status === 'reserved' && (outcome === 'failed' || x.id !== r.id))
    .reduce((t, x) => t + Number(x.grams), 0)
  if (Number(s.remaining_grams) - used < others)
    throw new DbError(`Recording ${used} g would leave less on the spool than is still reserved (${others} g).`, 'below_reserved')
  if (outcome === 'printed') Object.assign(r, { status: 'consumed', closed_at: nowIso() })
  s.remaining_grams = Number(s.remaining_grams) - used
  const log = { id: uid(), reservation_id: r.id, spool_id: s.id, job_name: r.job_name, outcome, grams_used: used, created_at: nowIso() }
  db.print_logs.push(log)
  return log
}

function rpc(fn: string, a: Row): unknown {
  switch (fn) {
    case 'current_user_has_access':
      return true
    case 'add_spool_stock':
      return addSpoolStock(a)
    case 'update_spool':
      return updateSpool(a)
    case 'reserve_filament':
      return reserveFilament(String(a.p_spool_id), Number(a.p_grams), String(a.p_job_name ?? ''))
    case 'propose_model':
      return proposeModel(String(a.p_product_id), Number(a.p_quantity), (a.p_spools as Record<string, string>) ?? {})
    case 'reserve_model':
      return reserveModel(String(a.p_product_id), Number(a.p_quantity), (a.p_spools as Record<string, string>) ?? {})
    case 'record_print':
      return recordPrint(a)
    case 'cancel_reservation': {
      const r = db.reservations.find((x) => x.id === a.p_reservation_id && x.status === 'reserved')
      if (!r) throw new DbError('This reservation is already closed.', 'reservation_closed')
      Object.assign(r, { status: 'released', closed_at: nowIso() })
      return r
    }
    case 'create_model': {
      const name = String(a.p_name ?? '').trim()
      if (db.products.some((p) => String(p.name).toLowerCase() === name.toLowerCase()))
        throw new DbError('duplicate key value violates unique constraint "products_unique_name"', '', '23505')
      const id = uid()
      const plateId = uid()
      db.products.push({ id, name, notes: null, created_at: nowIso() })
      db.model_plates.push({ id: plateId, product_id: id, name: 'Plate 1', print_minutes: null, position: 0, created_at: nowIso() })
      db.model_parts.push({
        id: uid(), product_id: id, plate_id: plateId, label: String(a.p_label ?? 'Main'), grams: Number(a.p_grams),
        default_spool_id: a.p_default_spool_id ?? null, position: 0, created_at: nowIso(),
      })
      return id
    }
    default:
      throw new DbError(`Function ${fn} is not available in the demo.`, '', 'PGRST202')
  }
}

// ---------------------------------------------------------------------------
// Minimal PostgREST query handling (the filters this app uses)
// ---------------------------------------------------------------------------

function matches(row: Row, params: URLSearchParams) {
  for (const [k, v] of params) {
    if (['select', 'order', 'limit', 'columns'].includes(k)) continue
    if (v.startsWith('eq.')) {
      if (String(row[k]) !== v.slice(3)) return false
    } else if (v.startsWith('in.(')) {
      const list = v.slice(4, -1).split(',').map((x) => x.replace(/^"|"$/g, ''))
      if (!list.includes(String(row[k]))) return false
    }
  }
  return true
}

function sortRows(rows: Row[], order: string | null) {
  if (!order) return rows
  const keys = order.split(',').map((o) => {
    const [col, dir] = o.split('.')
    return { col, desc: dir === 'desc' }
  })
  return [...rows].sort((a, b) => {
    for (const { col, desc } of keys) {
      const x = a[col] as string | number
      const y = b[col] as string | number
      if (x === y) continue
      const c = x == null ? 1 : y == null ? -1 : x < y ? -1 : 1
      return desc ? -c : c
    }
    return 0
  })
}

function rest(method: string, name: string, params: URLSearchParams, body: unknown): unknown {
  if (method === 'GET') {
    let rows = table(name).filter((r) => matches(r, params))
    rows = sortRows(rows, params.get('order'))
    const limit = params.get('limit')
    return clone(limit ? rows.slice(0, Number(limit)) : rows)
  }
  if (name === 'spool_stock' || name === 'model_costs') throw new DbError('This view is read-only.', '', '42501')
  const target = db[name]
  if (!target) throw new DbError(`relation "${name}" does not exist`, '', '42P01')

  if (method === 'POST') {
    const items = (Array.isArray(body) ? body : [body]) as Row[]
    const created = items.map((it) => {
      if (name === 'products' && db.products.some((p) => String(p.name).toLowerCase() === String(it.name).toLowerCase()))
        throw new DbError('duplicate key value violates unique constraint "products_unique_name"', '', '23505')
      const row: Row = { id: uid(), created_at: nowIso(), ...it }
      if (name === 'model_parts' && !row.plate_id) {
        row.plate_id = db.model_plates.find((pl) => pl.product_id === row.product_id)?.id
      }
      target.push(row)
      return row
    })
    return clone(created)
  }
  if (method === 'PATCH') {
    const rows = target.filter((r) => matches(r, params))
    rows.forEach((r) => Object.assign(r, body as Row))
    return clone(rows)
  }
  if (method === 'DELETE') {
    const doomed = target.filter((r) => matches(r, params))
    if (name === 'model_parts') {
      for (const d of doomed) {
        if (db.model_parts.filter((mp) => mp.product_id === d.product_id && !doomed.includes(mp)).length === 0)
          throw new DbError('A model needs at least one filament part.', 'last_part')
      }
    }
    if (name === 'model_plates') {
      for (const d of doomed) {
        if (db.model_plates.filter((pl) => pl.product_id === d.product_id && !doomed.includes(pl)).length === 0)
          throw new DbError('A model needs at least one plate.', 'last_plate')
        const left = db.model_parts.filter((mp) => mp.product_id === d.product_id && mp.plate_id !== d.id)
        if (!left.length) throw new DbError('A model needs at least one filament part.', 'last_part')
        db.model_parts = db.model_parts.filter((mp) => mp.plate_id !== d.id)
      }
    }
    if (name === 'products') {
      const ids = doomed.map((d) => d.id)
      db.model_parts = db.model_parts.filter((mp) => !ids.includes(mp.product_id))
      db.model_plates = db.model_plates.filter((pl) => !ids.includes(pl.product_id))
    }
    db[name] = target.filter((r) => !doomed.includes(r))
    return clone(doomed)
  }
  throw new DbError(`Unsupported ${method}`, '', '405')
}

// ---------------------------------------------------------------------------
// Simulated assistant: simple matching, same propose → Approve flow
// ---------------------------------------------------------------------------

const NUMBER_WORDS: Record<string, number> = {
  one: 1, a: 1, an: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, dozen: 12, twenty: 20,
}

const fmtMin = (m: number) => {
  const h = Math.floor(m / 60)
  const r = m % 60
  return [h && `${h} h`, r && `${r} min`].filter(Boolean).join(' ') || '0 min'
}

function assistant(message: string): Row {
  const text = message.toLowerCase()
  const products = productRows()
  const stem = (w: string) => w.replace(/s$/, '')
  const words = text.split(/[^a-z0-9]+/).filter(Boolean).map(stem)

  // Color: longest spool color mentioned in the message.
  const spools = spoolStock().sort((a, b) => String(b.color).length - String(a.color).length)
  const colorSpool = spools.find((s) => text.includes(String(s.color).toLowerCase()))

  // Model: most name words matched.
  const scored = products
    .map((p) => {
      const nameWords = String(p.name).toLowerCase().split(/\s+/).map(stem)
      return { p, score: nameWords.filter((w) => words.includes(w)).length / nameWords.length }
    })
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score)
  const model = scored[0]?.p

  const qtyMatch = text.match(/\b(\d+)\b/)
  const qty = qtyMatch ? Number(qtyMatch[1]) : (words.map((w) => NUMBER_WORDS[w]).find(Boolean) ?? 1)

  if (!model && colorSpool) {
    // "What could I print with my white filament?"
    const lines = products
      .map((p) => {
        const parts = db.model_parts.filter((mp) => mp.product_id === p.id)
        const main = [...parts].sort((a, b) => Number(b.grams) - Number(a.grams))[0]
        if (!main) return null
        try {
          // How many fit, counting every filament that comes off the same spool.
          const plan = proposeModel(String(p.id), 1, { [String(main.id)]: String(colorSpool.id) })
          const n = Math.min(
            ...(plan.parts as Row[]).map((x) =>
              Math.floor(Math.max(Number(x.available_grams), 0) / Number(x.spool_needed)),
            ),
          )
          return n > 0 ? `${p.name} (up to ${n})` : null
        } catch {
          return null
        }
      })
      .filter(Boolean)
    return {
      reply: lines.length
        ? `With ${colorSpool.brand} ${colorSpool.color} (${Number(colorSpool.available_grams).toLocaleString()} g free) you could print: ${lines.join(', ')}. Ask e.g. “Can I print 3 ${String(colorSpool.color).toLowerCase()} ${String(products[0].name).toLowerCase()}s?” for a proposal.`
        : `There isn't enough ${colorSpool.color} for any saved model right now.`,
      proposals: [],
    }
  }

  if (!model) {
    return {
      reply: `I couldn't tell which model you mean. Your models are: ${products.map((p) => p.name).join(', ')}.`,
      proposals: [],
    }
  }

  const parts = db.model_parts.filter((mp) => mp.product_id === model.id)
  const overrides: Record<string, string> = {}
  if (colorSpool) {
    const main = [...parts].sort((a, b) => Number(b.grams) - Number(a.grams))[0]
    overrides[String(main.id)] = String(colorSpool.id)
  }
  let plan: Row
  try {
    plan = proposeModel(String(model.id), qty, overrides)
  } catch (err) {
    return { reply: (err as Error).message, proposals: [] }
  }

  const name = qty === 1 ? String(model.name).toLowerCase() : `${String(model.name).toLowerCase()}s`
  const bits: string[] = []
  if (plan.fits) {
    bits.push(`Yes — ${qty} ${name} need ${Number(plan.grams_needed).toLocaleString()} g and there's enough filament.`)
  } else {
    const short = (plan.parts as Row[]).filter((p) => !p.fits)
    bits.push(
      `Not quite — ${short.map((p) => `${p.color} is short by ${Number(p.missing_grams).toLocaleString()} g`).join(', ')}.`,
    )
    // Suggest colors that would cover the short part.
    const need = Math.max(...short.map((p) => Number(p.spool_needed)))
    const enough = spoolStock()
      .filter((st) => Number(st.available_grams) >= need && !short.some((p) => p.spool_id === st.id))
      .sort((a, b) => Number(b.available_grams) - Number(a.available_grams))
      .slice(0, 3)
      .map((st) => `${st.color} (${Number(st.available_grams).toLocaleString()} g)`)
    if (enough.length) bits.push(`Colors with enough: ${enough.join(', ')}.`)
  }
  if (/cost|price|cogs|how much/.test(text) && plan.cost_paid != null)
    bits.push(`Filament cost is €${Number(plan.cost_paid).toFixed(2)} (filament only).`)
  if (/long|time|hour/.test(text) && plan.print_minutes_total != null)
    bits.push(`About ${fmtMin(Number(plan.print_minutes_total))} if printed one after another.`)
  if (plan.fits) bits.push('Approve below to reserve it.')
  return { reply: bits.join(' '), proposals: [plan] }
}

// ---------------------------------------------------------------------------
// fetch() replacement handed to the Supabase client
// ---------------------------------------------------------------------------

const json = (body: unknown, status = 200) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

export async function demoFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : new Request(String(input), init)
  const url = new URL(req.url)
  const method = (init?.method ?? req.method ?? 'GET').toUpperCase()
  const rawBody = init?.body ?? (method === 'GET' || method === 'HEAD' ? null : await req.text())
  const body = typeof rawBody === 'string' && rawBody ? JSON.parse(rawBody) : rawBody
  const headers = new Headers(init?.headers ?? req.headers)
  const wantsObject = (headers.get('Accept') ?? '').includes('vnd.pgrst.object')

  // Small delay so loading states look real.
  await new Promise((r) => setTimeout(r, 80))

  try {
    if (url.pathname.startsWith('/functions/v1/assistant')) {
      await new Promise((r) => setTimeout(r, 700))
      const out = assistant(String((body as Row)?.message ?? ''))
      return json({ ...out, run_id: null, tool_calls: [] })
    }
    if (url.pathname.startsWith('/storage/v1/')) {
      if (url.pathname.includes('/object/sign/')) return json([])
      return json({ statusCode: '403', error: 'Demo', message: 'File uploads are turned off in the demo.' }, 400)
    }
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const out = rpc(url.pathname.split('/').pop()!, (body as Row) ?? {})
      return json(clone(wantsObject && Array.isArray(out) ? out[0] : out))
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      const name = url.pathname.split('/').pop()!
      const out = rest(method, name, url.searchParams, body) as Row[]
      const prefer = headers.get('Prefer') ?? ''
      if (method !== 'GET' && !prefer.includes('return=representation')) return new Response(null, { status: 204 })
      return json(wantsObject ? out[0] : out)
    }
    if (url.pathname.startsWith('/auth/v1/')) return json({})
    return json({ message: 'Not available in the demo.' }, 404)
  } catch (err) {
    const e = err as DbError
    return json({ code: e.code ?? 'P0001', message: e.message, hint: e.hint ?? null, details: e.details ?? null }, 400)
  }
}
