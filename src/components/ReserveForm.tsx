import { useEffect, useState, type FormEvent } from 'react'
import {
  InventoryError,
  reserveFilament,
  reserveProduct,
  type Product,
  type SpoolStock,
} from '../lib/inventory'
import { fmt } from '../lib/format'

type Props = {
  spools: SpoolStock[]
  products: Product[]
  onReserved: () => Promise<void>
  onAddModel: () => void
}

const CUSTOM = 'custom'

export function ReserveForm({ spools, products, onReserved, onAddModel }: Props) {
  const [spoolId, setSpoolId] = useState('')
  const [modelId, setModelId] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [grams, setGrams] = useState('')
  const [jobName, setJobName] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  // Default to the first spool / model once lists load, and drop selections that no longer exist.
  useEffect(() => {
    if (spools.length && !spools.some((s) => s.id === spoolId)) setSpoolId(spools[0].id)
  }, [spools, spoolId])

  // Until you pick something, default to the first model (or custom grams if there are none).
  const chosenId =
    modelId === CUSTOM || products.some((p) => p.id === modelId) ? modelId : (products[0]?.id ?? CUSTOM)

  const spool = spools.find((s) => s.id === spoolId)
  const model = products.find((p) => p.id === chosenId)
  const qty = Number(quantity)
  const qtyOk = Number.isInteger(qty) && qty >= 1
  // Preview only — the server does the real calculation and stock check.
  const needed = model ? (qtyOk ? model.grams_per_unit * qty : NaN) : Number(grams)
  const afterwards = spool && Number.isFinite(needed) && needed > 0 ? spool.available_grams - needed : NaN

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!spool) return setMessage({ kind: 'error', text: 'Add a spool first.' })
    setMessage(null)

    if (model) {
      if (!qtyOk) return setMessage({ kind: 'error', text: 'Quantity must be a whole number, 1 or more.' })
    } else {
      const amount = Number(grams)
      if (grams.trim() === '' || !Number.isFinite(amount) || amount <= 0)
        return setMessage({ kind: 'error', text: 'Grams to reserve must be greater than 0.' })
      if (!jobName.trim()) return setMessage({ kind: 'error', text: 'Give the print job a name.' })
    }

    setBusy(true)
    try {
      const r = model
        ? await reserveProduct(model.id, qty, spool.id)
        : await reserveFilament(spool.id, Number(grams), jobName.trim())
      setMessage({
        kind: 'ok',
        text: `Reserved ${fmt(r.grams)} g of ${spool.brand} ${spool.color} for “${r.job_name}”.`,
      })
      setGrams('')
      setJobName('')
      setQuantity('1')
    } catch (err) {
      const text =
        err instanceof InventoryError && err.code === 'insufficient_filament'
          ? `${err.message} ${otherSpools(spools, spool.id, needed)}`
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
        What are you printing?
        <select value={chosenId} onChange={(e) => setModelId(e.target.value)}>
          {products.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} — {fmt(p.grams_per_unit)} g per print
            </option>
          ))}
          <option value={CUSTOM}>Something else (enter grams)</option>
        </select>
      </label>
      {products.length === 0 && (
        <p className="hint">
          Tip: save the things you print in{' '}
          <button type="button" className="link" onClick={onAddModel}>
            Models
          </button>{' '}
          and the grams are worked out for you.
        </p>
      )}

      {model ? (
        <label>
          Quantity
          <input
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
          />
        </label>
      ) : (
        <>
          <label>
            Grams to reserve
            <input
              type="number"
              inputMode="decimal"
              min={0.01}
              step="0.01"
              value={grams}
              onChange={(e) => setGrams(e.target.value)}
              placeholder="from Elegoo Slicer"
            />
          </label>
          <label>
            Print job
            <input
              value={jobName}
              onChange={(e) => setJobName(e.target.value)}
              placeholder="e.g. Keychain for Sam"
              maxLength={120}
            />
          </label>
        </>
      )}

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

      {Number.isFinite(needed) && needed > 0 && spool && (
        <p className={`calc ${afterwards < 0 ? 'short' : ''}`}>
          {model && qtyOk ? `${qty} × ${fmt(model.grams_per_unit)} g = ` : ''}
          <strong>{fmt(needed)} g</strong>
          {afterwards >= 0
            ? ` · ${fmt(afterwards)} g available afterwards`
            : ` · short by ${fmt(-afterwards)} g on this spool`}
        </p>
      )}

      <button type="submit" disabled={busy || !spools.length}>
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

function otherSpools(spools: SpoolStock[], excludeId: string, needed: number) {
  if (!Number.isFinite(needed)) return ''
  const fits = spools.filter((s) => s.id !== excludeId && s.available_grams >= needed)
  if (!fits.length) return 'No other spool has enough either.'
  return `Spools with enough: ${fits.map((s) => `${s.brand} ${s.color} (${fmt(s.available_grams)} g)`).join(', ')}.`
}
