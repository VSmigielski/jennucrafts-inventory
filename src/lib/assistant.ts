import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { reserveProduct, type Reservation } from './inventory'

/** A reservation the assistant suggests. All numbers come from the database (propose_reservation). */
export type Proposal = {
  model_id: string
  model_name: string
  quantity: number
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
}

export type AssistantAnswer = {
  reply: string
  proposals: Proposal[]
  run_id: string | null
}

export type Turn = { role: 'user' | 'assistant'; text: string }

const toNumbers = (p: Proposal): Proposal => ({
  ...p,
  quantity: Number(p.quantity),
  grams_per_unit: Number(p.grams_per_unit),
  grams_needed: Number(p.grams_needed),
  remaining_grams: Number(p.remaining_grams),
  reserved_grams: Number(p.reserved_grams),
  available_grams: Number(p.available_grams),
  available_after: Number(p.available_after),
  missing_grams: Number(p.missing_grams),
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
export async function approveProposal(p: Proposal, runId: string | null): Promise<Reservation> {
  const r = await reserveProduct(p.model_id, p.quantity, p.spool_id)
  if (runId) {
    await supabase.from('assistant_runs').update({ approved_reservation_id: r.id }).eq('id', runId)
  }
  return r
}
