import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { reserveModel } from './inventory'

/** One filament of a proposal. */
export type ProposalPart = {
  part_id: string
  label: string
  plate: string | null
  grams_per_unit: number
  grams_needed: number
  spool_id: string
  brand: string
  color: string
  remaining_grams: number
  reserved_grams: number
  available_grams: number
  available_after: number
  fits: boolean
  missing_grams: number
  paid_price_per_kg: number | null
  cost_paid: number | null
}

/** A reservation the assistant suggests. All numbers come from the database (propose_model). */
export type Proposal = {
  model_id: string
  model_name: string
  quantity: number
  grams_per_unit: number
  grams_needed: number
  print_minutes_per_unit: number | null
  print_minutes_total: number | null
  plates: { plate_id: string; name: string; print_minutes: number | null; print_minutes_total: number | null }[]
  parts: ProposalPart[]
  fits: boolean
  cost_paid: number | null
}

export type AssistantAnswer = {
  reply: string
  proposals: Proposal[]
  run_id: string | null
}

export type Turn = { role: 'user' | 'assistant'; text: string }

const n = (v: unknown) => Number(v ?? 0)
const nOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v))

const toNumbers = (p: Proposal): Proposal => ({
  ...p,
  quantity: n(p.quantity),
  grams_per_unit: n(p.grams_per_unit),
  grams_needed: n(p.grams_needed),
  cost_paid: nOrNull(p.cost_paid),
  print_minutes_per_unit: nOrNull(p.print_minutes_per_unit),
  print_minutes_total: nOrNull(p.print_minutes_total),
  plates: (p.plates ?? []).map((pl) => ({
    ...pl,
    print_minutes: nOrNull(pl.print_minutes),
    print_minutes_total: nOrNull(pl.print_minutes_total),
  })),
  parts: (p.parts ?? []).map((x) => ({
    ...x,
    grams_per_unit: n(x.grams_per_unit),
    grams_needed: n(x.grams_needed),
    remaining_grams: n(x.remaining_grams),
    reserved_grams: n(x.reserved_grams),
    available_grams: n(x.available_grams),
    available_after: n(x.available_after),
    missing_grams: n(x.missing_grams),
    paid_price_per_kg: nOrNull(x.paid_price_per_kg),
    cost_paid: nOrNull(x.cost_paid),
  })),
})

export async function askAssistant(message: string, history: Turn[]): Promise<AssistantAnswer> {
  const { data, error } = await supabase.functions.invoke('assistant', {
    body: { message, history: history.slice(-6) },
  })
  if (error) {
    // The function returns { message } on errors; show that instead of a generic HTTP error.
    if (error instanceof FunctionsHttpError) {
      try {
        const body = await error.context.json()
        throw new Error(body?.message ?? error.message)
      } catch (e) {
        if (e instanceof Error && e.message) throw e
      }
    }
    throw new Error(error.message)
  }
  const answer = data as AssistantAnswer
  return { ...answer, proposals: (answer.proposals ?? []).map(toNumbers) }
}

/**
 * Approving runs the same transactional reservation as the Reserve button,
 * so stock is re-checked under a row lock; then the run is marked approved.
 */
export async function approveProposal(p: Proposal, runId: string | null) {
  const spools: Record<string, string> = {}
  for (const part of p.parts) spools[part.part_id] = part.spool_id
  const r = await reserveModel(p.model_id, p.quantity, spools)
  if (runId && r.first_reservation_id) {
    await supabase.from('assistant_runs').update({ approved_reservation_id: r.first_reservation_id }).eq('id', runId)
  }
  return r
}
