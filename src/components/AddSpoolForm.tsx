import { useState, type FormEvent } from 'react'
import { addSpool } from '../lib/inventory'
import { fmt } from '../lib/format'

type Props = { onAdded: () => Promise<void>; disabled?: boolean }

export function AddSpoolForm({ onAdded, disabled }: Props) {
  const [brand, setBrand] = useState('')
  const [color, setColor] = useState('')
  const [grams, setGrams] = useState('1000')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const remaining = Number(grams)
    if (!brand.trim() || !color.trim()) {
      setMessage({ kind: 'error', text: 'Brand and color are required.' })
      return
    }
    if (!Number.isFinite(remaining) || remaining <= 0) {
      setMessage({ kind: 'error', text: 'Grams must be greater than 0.' })
      return
    }
    setBusy(true)
    setMessage(null)
    try {
      const r = await addSpool({ brand: brand.trim(), color: color.trim(), remaining_grams: remaining })
      setMessage({
        kind: 'ok',
        text: r.merged
          ? `Added ${fmt(remaining)} g to ${r.brand} ${r.color}. Total is now ${fmt(r.remaining_grams)} g.`
          : `Added ${r.brand} ${r.color} with ${fmt(r.remaining_grams)} g.`,
      })
      setColor('')
      await onAdded()
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="form">
      <label>
        Brand
        <input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Elegoo" maxLength={80} />
      </label>
      <label>
        Color
        <input value={color} onChange={(e) => setColor(e.target.value)} placeholder="Black" maxLength={80} />
      </label>
      <label>
        Grams
        <input
          type="number"
          inputMode="decimal"
          min={0.01}
          step="0.01"
          value={grams}
          onChange={(e) => setGrams(e.target.value)}
        />
      </label>
      <p className="hint">Same brand and color as an existing row? The grams are added to its total.</p>
      <button type="submit" disabled={busy || disabled}>
        {busy ? 'Adding…' : 'Add spool'}
      </button>
      {message && (
        <p className={`note ${message.kind}`} role="status">
          {message.text}
        </p>
      )}
    </form>
  )
}
