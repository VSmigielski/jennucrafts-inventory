import { createClient } from '@supabase/supabase-js'

/** The public demo build (VITE_DEMO=true) runs on in-browser sample data. */
export const isDemo = import.meta.env.VITE_DEMO === 'true'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

export const supabaseConfigured = isDemo || Boolean(url && key)

// The placeholder values only keep createClient from throwing so the page can
// render a "missing .env.local" message instead of a blank screen.
// In the demo, every request is answered in the browser by src/lib/demo/backend.ts
// (loaded only in the demo build), so no real project is ever contacted.
export const supabase = isDemo
  ? createClient('https://demo.jennucrafts.invalid', 'demo', {
      global: {
        fetch: (input, init) => import('./demo/backend').then((m) => m.demoFetch(input, init)),
      },
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : createClient(url ?? 'http://localhost:54321', key ?? 'missing-key')
