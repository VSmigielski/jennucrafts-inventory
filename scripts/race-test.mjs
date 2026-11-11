// Fires several reservations at the same spool at the same time to prove the
// database won't overbook it.
//
//   npm run test:race
//
// Creates a 1000 g test spool, sends 5 parallel requests for 300 g each, and
// expects exactly 3 to succeed (900 g) and 2 to be rejected.
import { createClient } from '@supabase/supabase-js'

const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY
if (!url || !key) {
  console.error('Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.local first.')
  process.exit(1)
}
const supabase = createClient(url, key)

// The database only answers signed-in app users, so sign in first.
const email = process.env.JC_EMAIL
const password = process.env.JC_PASSWORD
if (!email || !password) {
  console.error('Set JC_EMAIL and JC_PASSWORD (your app login) first, e.g. in PowerShell:')
  console.error('  $env:JC_EMAIL="you@example.com"; $env:JC_PASSWORD="..."; npm run test:race')
  process.exit(1)
}
const { error: signInError } = await supabase.auth.signInWithPassword({ email, password })
if (signInError) throw signInError

const { data: spool, error: spoolError } = await supabase
  .rpc('add_spool_stock', { p_brand: 'Race test', p_color: `Grey ${new Date().toISOString()}`, p_grams: 1000 })
  .single()
if (spoolError) throw spoolError

const attempts = Array.from({ length: 5 }, (_, i) =>
  supabase.rpc('reserve_filament', { p_spool_id: spool.id, p_grams: 300, p_job_name: `race job ${i + 1}` }),
)
const results = await Promise.all(attempts)
const ok = results.filter((r) => !r.error).length
const rejected = results.filter((r) => r.error?.hint === 'insufficient_filament').length

const { data: stock } = await supabase.from('spool_stock').select('*').eq('id', spool.id).single()
console.log(`succeeded: ${ok}, rejected: ${rejected}`)
console.log(`remaining ${stock.remaining_grams} g, reserved ${stock.reserved_grams} g, available ${stock.available_grams} g`)

if (ok === 3 && rejected === 2 && Number(stock.available_grams) === 100) {
  console.log('PASS: no overbooking.')
} else {
  console.error('FAIL: unexpected result.')
  process.exit(1)
}
console.log('(The test spool is left in place, labelled "Race test", so you can see it in the app.)')
await supabase.auth.signOut()
