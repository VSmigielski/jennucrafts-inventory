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

function toFriendlyError(error: PostgrestError): InventoryError {
  if (error.hint === 'insufficient_filament') {
    let missing: number | undefined
    try {
      missing = num(JSON.parse(error.details ?? '{}').missing_grams)
    } catch {
      missing = undefined
    }
    return new InventoryError(error.message, error.hint, missing)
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
