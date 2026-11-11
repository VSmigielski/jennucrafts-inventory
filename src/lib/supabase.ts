import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

export const supabaseConfigured = Boolean(url && key)

// The placeholder values only keep createClient from throwing so the page can
// render a "missing .env.local" message instead of a blank screen.
export const supabase = createClient(
  url ?? 'http://localhost:54321',
  key ?? 'missing-key',
)
