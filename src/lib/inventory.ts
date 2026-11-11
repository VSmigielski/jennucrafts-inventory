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
}

export type Reservation = {
  id: string
  spool_id: string
  job_name: string
  grams: number
  status: 'reserved' | 'consumed' | 'released'
  product_id: string | null
  quantity: number | null
  created_at: string
  closed_at: string | null
}

export type Product = {
  id: string
  name: string
  grams_per_unit: number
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

export type NewSpool = { brand: string; color: string; remaining_grams: number }

// Postgres numeric comes back from PostgREST as a number or a string depending
// on size; normalise so the UI can do arithmetic safely.
const num = (v: unknown) => Number(v ?? 0)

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
  }))
}

export async function listReservations(): Promise<Reservation[]> {
  const { data, error } = await supabase
    .from('reservations')
    .select('*')
    .eq('status', 'reserved')
    .order('created_at', { ascending: false })
  if (error) throw toFriendlyError(error)
  return (data ?? []).map((row) => ({ ...row, grams: num(row.grams) }))
}

export type AddStockResult = {
  id: string
  brand: string
  color: string
  remaining_grams: number
  /** true when the grams were added to an existing brand + color */
  merged: boolean
}

/** Adds grams to the brand + color total, creating it if it's new. */
export async function addSpool(spool: NewSpool): Promise<AddStockResult> {
  const { data, error } = await supabase
    .rpc('add_spool_stock', {
      p_brand: spool.brand,
      p_color: spool.color,
      p_grams: spool.remaining_grams,
    })
    .single()
  if (error) throw toFriendlyError(error)
  const row = data as AddStockResult
  return { ...row, remaining_grams: num(row.remaining_grams) }
}

/** Edits a spool. The database refuses grams below what's reserved and duplicate brand + color rows. */
export async function updateSpool(
  spoolId: string,
  changes: { brand: string; color: string; remaining_grams: number },
): Promise<void> {
  const { error } = await supabase.rpc('update_spool', {
    p_spool_id: spoolId,
    p_brand: changes.brand,
    p_color: changes.color,
    p_remaining_grams: changes.remaining_grams,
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

/** Returns the new model's id. */
export async function addProduct(p: { name: string; grams_per_unit: number; notes?: string | null }): Promise<string> {
  const { data, error } = await supabase.from('products').insert(p).select('id').single()
  if (error) throw toFriendlyError(error, p.name)
  return data.id as string
}

export async function updateProduct(
  id: string,
  p: { name: string; grams_per_unit: number; notes?: string | null },
): Promise<void> {
  const { error } = await supabase.from('products').update(p).eq('id', id)
  if (error) throw toFriendlyError(error, p.name)
}

export async function deleteProduct(id: string): Promise<void> {
  const { error } = await supabase.from('products').delete().eq('id', id)
  if (error) throw toFriendlyError(error)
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
