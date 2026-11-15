import { useState, type FormEvent } from 'react'
import { addSpool } from '../lib/inventory'
import { eur, fmt } from '../lib/format'

type Props = { onAdded: () => Promise<void>; disabled?: boolean }

/** '' -> null (not given); otherwise a number, or NaN if invalid. */
const priceInput = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')))

export function AddSpoolForm({ onAdded, disabled }: Props) {
  const [brand, setBrand] = useState('')
  const [color, setColor] = useState('')
  const [grams, setGrams] = useState('1000')
  const [regular, setRegular] = useState('')
  const [paid, setPaid] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const remaining = Number(grams)
    const reg = priceInput(regular)
    const pd = priceInput(paid)
    if (!brand.trim() || !color.trim()) return setMessage({ kind: 'error', text: 'Brand and color are required.' })
    if (!Number.isFinite(remaining) || remaining <= 0)
      return setMessage({ kind: 'error', text: 'Grams must be greater than 0.' })
    if ((reg !== null && !(reg >= 0)) || (pd !== null && !(pd >= 0)))
      return setMessage({ kind: 'error', text: 'Prices must be 0 or more (or left empty).' })

    setBusy(true)
    setMessage(null)
    try {
      const r = await addSpool({
        brand: brand.trim(),
        color: color.trim(),
        remaining_grams: remaining,
        regular_price_per_kg: reg,
        paid_price_per_kg: pd,
      })
      const priceNote =
        r.merged && pd !== null && r.paid_price_per_kg !== null ? ` Average paid price is now ${eur(r.paid_price_per_kg)}/kg.` : ''
      setMessage({
        kind: 'ok',
        text: r.merged
          ? `Added ${fmt(remaining)} g to ${r.brand} ${r.color}. Total is now ${fmt(r.remaining_grams)} g.${priceNote}`
          : `Added ${r.brand} ${r.color} with ${fmt(r.remaining_grams)} g.`,
      })
      setColor('')
      setRegular('')
      setPaid('')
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
      <div className="two-col">
        <label>
          Regular price per kg (€)
          <input
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={regular}
            onChange={(e) => setRegular(e.target.value)}
            placeholder="e.g. 19.99"
          />
        </label>
        <label>
          Paid per kg (€)
          <input
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={paid}
            onChange={(e) => setPaid(e.target.value)}
            placeholder="e.g. 13.50"
          />
        </label>
      </div>
      <p className="hint">
        Same brand and color as an existing row? The grams are added to its total and the prices are averaged by
        weight. Prices are optional.
      </p>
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
