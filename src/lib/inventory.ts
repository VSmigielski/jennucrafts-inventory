import type { PostgrestError } from '@supabase/supabase-js'
import { supabase } from './supabase'

export type SpoolStock = {
  id: string
  brand: string
  color: string
  remaining_grams: number
  reserved_grams: number
  available_grams: number
  created_at: string
  /** Weighted-average prices per kg; null when not set. */
  regular_price_per_kg: number | null
  paid_price_per_kg: number | null
}

export type Reservation = {
  id: string
  spool_id: string
  job_name: string
  grams: number
  status: 'reserved' | 'consumed' | 'released'
  product_id: string | null
  quantity: number | null
  part_id: string | null
  group_id: string | null
  cost_paid: number | null
  created_at: string
  closed_at: string | null
}

/** A build plate of a model: name and slicer print time. */
export type ModelPlate = {
  id: string
  product_id: string
  name: string
  print_minutes: number | null
  position: number
  created_at: string
}

/** One filament of a model: grams per print and the default filament. */
export type ModelPart = {
  id: string
  product_id: string
  plate_id: string
  label: string
  grams: number
  default_spool_id: string | null
  position: number
  created_at: string
}

/** Filament cost per print of a model using its default filaments. */
export type ModelCost = {
  product_id: string
  grams_per_unit: number
  parts: number
  parts_without_price: number
  cost_paid: number | null
  cost_regular: number | null
  parts_without_regular: number
}

export type Product = {
  id: string
  name: string
  grams_per_unit: number
  /** Slicer estimate per item, in minutes. */
  print_minutes: number | null
  notes: string | null
  created_at: string
}

export type PrintLog = {
  id: string
  reservation_id: string
  spool_id: string
  job_name: string
  outcome: 'printed' | 'failed'
  grams_used: number
  created_at: string
}

export type NewSpool = {
  brand: string
  color: string
  remaining_grams: number
  regular_price_per_kg?: number | null
  paid_price_per_kg?: number | null
}

// Postgres numeric comes back from PostgREST as a number or a string depending
// on size; normalise so the UI can do arithmetic safely.
const num = (v: unknown) => Number(v ?? 0)
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v))

export async function listStock(): Promise<SpoolStock[]> {
  const { data, error } = await supabase
    .from('spool_stock')
    .select('*')
    .order('created_at', { ascending: true })
  if (error) throw toFriendlyError(error)
  return (data ?? []).map((row) => ({
    ...row,
    remaining_grams: num(row.remaining_grams),
    reserved_grams: num(row.reserved_grams),
    available_grams: num(row.available_grams),
    regular_price_per_kg: numOrNull(row.regular_price_per_kg),
    paid_price_per_kg: numOrNull(row.paid_price_per_kg),
  }))
}

export async function listReservations(): Promise<Reservation[]> {
  const { data, error } = await supabase
    .from('reservations')
    .select('*')
    .eq('status', 'reserved')
    .order('created_at', { ascending: false })
  if (error) throw toFriendlyError(error)
  return (data ?? []).map((row) => ({ ...row, grams: num(row.grams), cost_paid: numOrNull(row.cost_paid) }))
}

export type AddStockResult = {
  id: string
  brand: string
  color: string
  remaining_grams: number
  /** true when the grams were added to an existing brand + color */
  merged: boolean
  regular_price_per_kg: number | null
  paid_price_per_kg: number | null
}

/** Adds grams to the brand + color total, creating it if it's new. */
export async function addSpool(spool: NewSpool): Promise<AddStockResult> {
  const { data, error } = await supabase
    .rpc('add_spool_stock', {
      p_brand: spool.brand,
      p_color: spool.color,
      p_grams: spool.remaining_grams,
      p_regular_price_per_kg: spool.regular_price_per_kg ?? null,
      p_paid_price_per_kg: spool.paid_price_per_kg ?? null,
    })
    .single()
  if (error) throw toFriendlyError(error)
  const row = data as AddStockResult
  return {
    ...row,
    remaining_grams: num(row.remaining_grams),
    regular_price_per_kg: numOrNull(row.regular_price_per_kg),
    paid_price_per_kg: numOrNull(row.paid_price_per_kg),
  }
}

/** Edits a spool. The database refuses grams below what's reserved and duplicate brand + color rows. */
export async function updateSpool(
  spoolId: string,
  changes: {
    brand: string
    color: string
    remaining_grams: number
    regular_price_per_kg: number | null
    paid_price_per_kg: number | null
  },
): Promise<void> {
  const { error } = await supabase.rpc('update_spool', {
    p_spool_id: spoolId,
    p_brand: changes.brand,
    p_color: changes.color,
    p_remaining_grams: changes.remaining_grams,
    p_regular_price_per_kg: changes.regular_price_per_kg,
    p_paid_price_per_kg: changes.paid_price_per_kg,
  })
  if (error) throw toFriendlyError(error)
}

// ---------------------------------------------------------------------------
// Products (slicer estimates)
// ---------------------------------------------------------------------------

export async function listProducts(): Promise<Product[]> {
  const { data, error } = await supabase.from('products').select('*').order('name')
  if (error) throw toFriendlyError(error)
  return (data ?? []).map((row) => ({ ...row, grams_per_unit: num(row.grams_per_unit) }))
}

/** Creates a model with its first filament part. Returns the new model's id. */
export async function createModel(p: {
  name: string
  grams: number
  default_spool_id: string | null
}): Promise<string> {
  const { data, error } = await supabase.rpc('create_model', {
    p_name: p.name,
    p_grams: p.grams,
    p_default_spool_id: p.default_spool_id,
  })
  if (error) throw toFriendlyError(error, p.name)
  return data as string
}

/** Name, notes and print time; grams come from the model's filament parts. */
export async function updateProduct(
  id: string,
  p: { name?: string; notes?: string | null; print_minutes?: number | null },
): Promise<void> {
  const { error } = await supabase.from('products').update(p).eq('id', id)
  if (error) throw toFriendlyError(error, p.name)
}

export async function deleteProduct(id: string): Promise<void> {
  const { error } = await supabase.from('products').delete().eq('id', id)
  if (error) throw toFriendlyError(error)
}

// ---------------------------------------------------------------------------
// Model filament parts and COGS
// ---------------------------------------------------------------------------

export async function listModelParts(): Promise<ModelPart[]> {
  const { data, error } = await supabase
    .from('model_parts')
    .select('*')
    .order('position')
    .order('created_at')
  if (error) throw toFriendlyError(error)
  return (data ?? []).map((row) => ({ ...row, grams: num(row.grams) }))
}

export async function listModelCosts(): Promise<ModelCost[]> {
  const { data, error } = await supabase.from('model_costs').select('*')
  if (error) throw toFriendlyError(error)
  return (data ?? []).map((row) => ({
    ...row,
    grams_per_unit: num(row.grams_per_unit),
    parts: num(row.parts),
    parts_without_price: num(row.parts_without_price),
    parts_without_regular: num(row.parts_without_regular),
    cost_paid: numOrNull(row.cost_paid),
    cost_regular: numOrNull(row.cost_regular),
  }))
}

export async function listModelPlates(): Promise<ModelPlate[]> {
  const { data, error } = await supabase.from('model_plates').select('*').order('position').order('created_at')
  if (error) throw toFriendlyError(error)
  return data ?? []
}

export async function addModelPlate(p: {
  product_id: string
  name: string
  print_minutes: number | null
  position: number
}): Promise<void> {
  const { error } = await supabase.from('model_plates').insert(p)
  if (error) throw toFriendlyError(error)
}

export async function updateModelPlate(id: string, p: { name: string; print_minutes: number | null }): Promise<void> {
  const { error } = await supabase.from('model_plates').update(p).eq('id', id)
  if (error) throw toFriendlyError(error)
}

/** Removes a plate and the filaments on it. */
export async function deleteModelPlate(id: string): Promise<void> {
  const { error } = await supabase.from('model_plates').delete().eq('id', id)
  if (error) throw toFriendlyError(error)
}

/** Sets the print time of a new (single-plate) model. */
export async function setFirstPlateMinutes(productId: string, minutes: number): Promise<void> {
  const { error } = await supabase.from('model_plates').update({ print_minutes: minutes }).eq('product_id', productId)
  if (error) throw toFriendlyError(error)
}

export async function addModelPart(p: {
  product_id: string
  plate_id: string
  label: string
  grams: number
  default_spool_id: string | null
  position: number
}): Promise<void> {
  const { error } = await supabase.from('model_parts').insert(p)
  if (error) throw toFriendlyError(error)
}

export async function updateModelPart(
  id: string,
  p: { label: string; grams: number; default_spool_id: string | null },
): Promise<void> {
  const { error } = await supabase.from('model_parts').update(p).eq('id', id)
  if (error) throw toFriendlyError(error)
}

export async function deleteModelPart(id: string): Promise<void> {
  const { error } = await supabase.from('model_parts').delete().eq('id', id)
  if (error) throw toFriendlyError(error)
}

/** Reserves quantity × every part of a model in one transaction. spools: part id → spool id overrides. */
export async function reserveModel(
  productId: string,
  quantity: number,
  spools: Record<string, string>,
): Promise<{ job_name: string; grams: number; cost_paid: number | null; first_reservation_id: string | null }> {
  const { data, error } = await supabase.rpc('reserve_model', {
    p_product_id: productId,
    p_quantity: quantity,
    p_spools: spools,
  })
  if (error) throw toFriendlyError(error)
  const d = data as { job_name: string; grams: unknown; cost_paid: unknown; reservation_ids?: string[] }
  return {
    job_name: d.job_name,
    grams: num(d.grams),
    cost_paid: numOrNull(d.cost_paid),
    first_reservation_id: d.reservation_ids?.[0] ?? null,
  }
}

/** The server computes the grams (quantity × grams per print) and reserves them. */
export async function reserveProduct(productId: string, quantity: number, spoolId: string): Promise<Reservation> {
  const { data, error } = await supabase.rpc('reserve_product', {
    p_product_id: productId,
    p_quantity: quantity,
    p_spool_id: spoolId,
  })
  if (error) throw toFriendlyError(error)
  return { ...(data as Reservation), grams: num((data as Reservation).grams) }
}

// ---------------------------------------------------------------------------
// After printing
// ---------------------------------------------------------------------------

/** printed: deduct and close. failed: deduct, keep the reservation open for a reprint. */
export async function recordPrint(
  reservationId: string,
  gramsUsed: number,
  outcome: 'printed' | 'failed',
): Promise<void> {
  const { error } = await supabase.rpc('record_print', {
    p_reservation_id: reservationId,
    p_grams_used: gramsUsed,
    p_outcome: outcome,
  })
  if (error) throw toFriendlyError(error)
}

export async function cancelReservation(reservationId: string): Promise<void> {
  const { error } = await supabase.rpc('cancel_reservation', { p_reservation_id: reservationId })
  if (error) throw toFriendlyError(error)
}

export async function listRecentPrints(limit = 10): Promise<PrintLog[]> {
  const { data, error } = await supabase
    .from('print_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw toFriendlyError(error)
  return (data ?? []).map((row) => ({ ...row, grams_used: num(row.grams_used) }))
}

/** Calls the database function that checks stock and reserves in one transaction. */
export async function reserveFilament(
  spoolId: string,
  grams: number,
  jobName: string,
): Promise<Reservation> {
  const { data, error } = await supabase.rpc('reserve_filament', {
    p_spool_id: spoolId,
    p_grams: grams,
    p_job_name: jobName,
  })
  if (error) throw toFriendlyError(error)
  return { ...(data as Reservation), grams: num((data as Reservation).grams) }
}

export class InventoryError extends Error {
  readonly code: string | undefined
  readonly missingGrams: number | undefined

  constructor(message: string, code?: string, missingGrams?: number) {
    super(message)
    this.code = code
    this.missingGrams = missingGrams
  }
}

function toFriendlyError(error: PostgrestError, name?: string): InventoryError {
  if (error.hint === 'insufficient_filament') {
    let missing: number | undefined
    try {
      missing = num(JSON.parse(error.details ?? '{}').missing_grams)
    } catch {
      missing = undefined
    }
    return new InventoryError(error.message, error.hint, missing)
  }
  if (error.code === '23505' && error.message.includes('products_unique_name')) {
    return new InventoryError(`You already have a model called “${name ?? 'that'}”.`, error.code)
  }
  if (error.hint === 'last_plate') {
    return new InventoryError('A model needs at least one plate. Delete the model instead.', error.hint)
  }
  if (error.hint === 'last_part') {
    return new InventoryError('A model needs at least one filament. Delete the model instead.', error.hint)
  }
  if (error.code === '23514') {
    return new InventoryError('That value is not allowed (check grams and text fields).', error.code)
  }
  if (error.code === '42501' && error.hint !== 'not_allowed') {
    return new InventoryError('Your session has expired. Sign out and sign in again.', error.code)
  }
  if (error.code === 'PGRST205' || error.code === '42P01') {
    return new InventoryError(
      'The database tables are missing. Run the migration in supabase/migrations first.',
      error.code,
    )
  }
  return new InventoryError(error.message, error.hint || error.code)
}
