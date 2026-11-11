import { useEffect, useState, type FormEvent } from 'react'
import { InventoryError, reserveFilament, type SpoolStock } from '../lib/inventory'
import { fmt } from '../lib/format'

type Props = { spools: SpoolStock[]; onReserved: () => Promise<void>; disabled?: boolean }

export function ReserveForm({ spools, onReserved, disabled }: Props) {
  const [spoolId, setSpoolId] = useState('')
  const [grams, setGrams] = useState('')
  const [jobName, setJobName] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  // Default to the first spool once the list loads, and drop a selection that no longer exists.
  useEffect(() => {
    if (spools.length && !spools.some((s) => s.id === spoolId)) setSpoolId(spools[0].id)
  }, [spools, spoolId])

  const selected = spools.find((s) => s.id === spoolId)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const amount = Number(grams)
    if (!selected) {
      setMessage({ kind: 'error', text: 'Add a spool first.' })
      return
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setMessage({ kind: 'error', text: 'Grams to reserve must be greater than 0.' })
      return
    }
    if (!jobName.trim()) {
      setMessage({ kind: 'error', text: 'Give the print job a name.' })
      return
    }
    // No client-side "is there enough?" check on purpose: the database decides,
    // so the answer is correct even if another request reserved a moment ago.
    setBusy(true)
    setMessage(null)
    try {
      const r = await reserveFilament(selected.id, amount, jobName.trim())
      setMessage({
        kind: 'ok',
        text: `Reserved ${fmt(r.grams)} g of ${selected.brand} ${selected.color} for “${r.job_name}”.`,
      })
      setGrams('')
      setJobName('')
    } catch (err) {
      const text =
        err instanceof InventoryError && err.code === 'insufficient_filament' && err.missingGrams !== undefined
          ? `${err.message} ${otherColors(spools, selected.id, amount)}`
          : (err as Error).message
      setMessage({ kind: 'error', text })
    } finally {
      setBusy(false)
      await onReserved()
    }
  }

  return (
    <form onSubmit={submit} className="form">
      <label>
        Spool
        <select value={spoolId} onChange={(e) => setSpoolId(e.target.value)} disabled={!spools.length}>
          {!spools.length && <option value="">No spools yet</option>}
          {spools.map((s) => (
            <option key={s.id} value={s.id}>
              {s.brand} · {s.color} — {fmt(s.available_grams)} g available
            </option>
          ))}
        </select>
      </label>
      <label>
        Grams to reserve
        <input
          type="number"
          inputMode="decimal"
          min={0.01}
          step="0.01"
          value={grams}
          onChange={(e) => setGrams(e.target.value)}
          placeholder="e.g. 42.5"
        />
      </label>
      <label>
        Print job
        <input
          value={jobName}
          onChange={(e) => setJobName(e.target.value)}
          placeholder="3× black card stands"
          maxLength={120}
        />
      </label>
      <button type="submit" disabled={busy || disabled || !spools.length}>
        {busy ? 'Reserving…' : 'Reserve filament'}
      </button>
      {message && (
        <p className={`note ${message.kind}`} role="status">
          {message.text}
        </p>
      )}
    </form>
  )
}

function otherColors(spools: SpoolStock[], excludeId: string, needed: number) {
  const fits = spools.filter((s) => s.id !== excludeId && s.available_grams >= needed)
  if (!fits.length) return 'No other spool has enough either.'
  return `Spools with enough: ${fits.map((s) => `${s.brand} ${s.color} (${fmt(s.available_grams)} g)`).join(', ')}.`
}
