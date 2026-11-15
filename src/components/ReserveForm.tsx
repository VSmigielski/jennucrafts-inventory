import { useEffect, useState, type FormEvent } from 'react'
import {
  InventoryError,
  reserveFilament,
  reserveModel,
  type ModelPart,
  type ModelPlate,
  type Product,
  type SpoolStock,
} from '../lib/inventory'
import { eur, fmt, formatDuration, gramsCost } from '../lib/format'
import { SpoolSelect } from './ModelPartsPanel'

type Props = {
  spools: SpoolStock[]
  products: Product[]
  parts: ModelPart[]
  plates: ModelPlate[]
  onReserved: () => Promise<void>
  onAddModel: () => void
}

const CUSTOM = 'custom'

export function ReserveForm({ spools, products, parts, plates, onReserved, onAddModel }: Props) {
  const [spoolId, setSpoolId] = useState('')
  const [modelId, setModelId] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [grams, setGrams] = useState('')
  const [jobName, setJobName] = useState('')
  // Per-order filament swaps: part id -> spool id (parts not listed use their default).
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  useEffect(() => {
    if (spools.length && !spools.some((s) => s.id === spoolId)) setSpoolId(spools[0].id)
  }, [spools, spoolId])

  // Until you pick something, default to the first model (or custom grams if there are none).
  const chosenId =
    modelId === CUSTOM || products.some((p) => p.id === modelId) ? modelId : (products[0]?.id ?? CUSTOM)
  const model = products.find((p) => p.id === chosenId)
  const modelPlates = model ? plates.filter((p) => p.product_id === model.id) : []
  const multiPlate = modelPlates.length > 1
  const plateName = (id: string) => modelPlates.find((p) => p.id === id)?.name ?? ''
  // Parts in plate order, so the form reads plate by plate.
  const plateOrder = new Map(modelPlates.map((p, i) => [p.id, i]))
  const modelParts = model
    ? parts
        .filter((p) => p.product_id === model.id)
        .sort((a, b) => (plateOrder.get(a.plate_id) ?? 0) - (plateOrder.get(b.plate_id) ?? 0))
    : []
  const byId = new Map(spools.map((s) => [s.id, s]))

  const qty = Number(quantity)
  const qtyOk = Number.isInteger(qty) && qty >= 1

  // Preview only — the server repeats the calculation and the stock check under a lock.
  const plan = modelParts.map((p) => {
    const sid = overrides[p.id] ?? p.default_spool_id ?? ''
    const spool = byId.get(sid)
    const need = qtyOk ? p.grams * qty : NaN
    return { part: p, spoolId: sid, spool, need, cost: spool?.paid_price_per_kg != null ? gramsCost(need, spool.paid_price_per_kg) : null }
  })
  const perSpool = new Map<string, number>()
  for (const x of plan) if (x.spool) perSpool.set(x.spoolId, (perSpool.get(x.spoolId) ?? 0) + x.need)
  const missingFilament = plan.some((x) => !x.spool)
  const totalCost = plan.every((x) => x.cost !== null) ? plan.reduce((t, x) => t + (x.cost ?? 0), 0) : null

  const customSpool = byId.get(spoolId)
  const customGrams = Number(grams)
  const customAfter =
    customSpool && Number.isFinite(customGrams) && customGrams > 0 ? customSpool.available_grams - customGrams : NaN

  function selectModel(id: string) {
    setModelId(id)
    setOverrides({})
    setMessage(null)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setMessage(null)

    if (model) {
      if (!qtyOk) return setMessage({ kind: 'error', text: 'Quantity must be a whole number, 1 or more.' })
      if (missingFilament) return setMessage({ kind: 'error', text: 'Choose a filament for every part.' })
      setBusy(true)
      try {
        const map: Record<string, string> = {}
        for (const x of plan) map[x.part.id] = x.spoolId
        const r = await reserveModel(model.id, qty, map)
        setMessage({
          kind: 'ok',
          text: `Reserved ${fmt(r.grams)} g for “${r.job_name}”${r.cost_paid !== null ? ` · filament cost ${eur(r.cost_paid)}` : ''}.`,
        })
        setQuantity('1')
        setOverrides({})
      } catch (err) {
        setMessage({ kind: 'error', text: (err as Error).message })
      } finally {
        setBusy(false)
        await onReserved()
      }
      return
    }

    if (!customSpool) return setMessage({ kind: 'error', text: 'Add a spool first.' })
    if (grams.trim() === '' || !Number.isFinite(customGrams) || customGrams <= 0)
      return setMessage({ kind: 'error', text: 'Grams to reserve must be greater than 0.' })
    if (!jobName.trim()) return setMessage({ kind: 'error', text: 'Give the print job a name.' })
    setBusy(true)
    try {
      const r = await reserveFilament(customSpool.id, customGrams, jobName.trim())
      setMessage({
        kind: 'ok',
        text: `Reserved ${fmt(r.grams)} g of ${customSpool.brand} ${customSpool.color} for “${r.job_name}”.`,
      })
      setGrams('')
      setJobName('')
    } catch (err) {
      const text =
        err instanceof InventoryError && err.code === 'insufficient_filament'
          ? `${err.message} ${otherSpools(spools, customSpool.id, customGrams)}`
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
        <select value={chosenId} onChange={(e) => selectModel(e.target.value)}>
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
          and the grams and cost are worked out for you.
        </p>
      )}

      {model ? (
        <>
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

          {plan.map((x) => (
            <label key={x.part.id}>
              {plan.length > 1
                ? `${multiPlate ? `${plateName(x.part.plate_id)} · ` : ''}${x.part.label} (${fmt(x.part.grams)} g each)`
                : 'Filament'}
              <SpoolSelect
                spools={spools}
                value={x.spoolId}
                onChange={(id) => setOverrides((o) => ({ ...o, [x.part.id]: id }))}
                ariaLabel={`${x.part.label} filament`}
              />
            </label>
          ))}

          {qtyOk && plan.length > 0 && (
            <div className="calc-block">
              {plan.map((x) => {
                const after = x.spool ? x.spool.available_grams - (perSpool.get(x.spoolId) ?? 0) : NaN
                return (
                  <p key={x.part.id} className={`calc ${after < 0 ? 'short' : ''}`}>
                    {plan.length > 1 && (
                      <span className="calc-label">
                        {multiPlate ? `${plateName(x.part.plate_id)} · ` : ''}
                        {x.part.label}:{' '}
                      </span>
                    )}
                    {qty} × {fmt(x.part.grams)} g = <strong>{fmt(x.need)} g</strong>
                    {x.spool ? (
                      <>
                        {' '}
                        {x.spool.color}
                        {after >= 0 ? ` · ${fmt(after)} g left` : ` · short by ${fmt(-after)} g`}
                        {x.cost !== null && ` · ${eur(x.cost)}`}
                      </>
                    ) : (
                      ' · choose a filament'
                    )}
                  </p>
                )
              })}
              {model.print_minutes && (
                <p className="calc total">
                  Print time <strong>{formatDuration(model.print_minutes * qty)}</strong>
                  {(qty > 1 || multiPlate) && (
                    <span className="muted">
                      {' '}
                      · {formatDuration(model.print_minutes)} each
                      {multiPlate && ` (${modelPlates.length} plates)`}, one after another
                    </span>
                  )}
                </p>
              )}
              {totalCost !== null && (
                <p className="calc total">
                  Filament cost <strong>{eur(totalCost)}</strong>
                  {qty > 1 && <span className="muted"> · {eur(totalCost / qty)} each</span>}
                </p>
              )}
            </div>
          )}
        </>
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
          <label>
            Filament
            <SpoolSelect spools={spools} value={spoolId} onChange={setSpoolId} allowNone={false} />
          </label>
          {Number.isFinite(customAfter) && customSpool && (
            <p className={`calc ${customAfter < 0 ? 'short' : ''}`}>
              <strong>{fmt(customGrams)} g</strong>
              {customAfter >= 0 ? ` · ${fmt(customAfter)} g left` : ` · short by ${fmt(-customAfter)} g`}
              {customSpool.paid_price_per_kg !== null && ` · ${eur(gramsCost(customGrams, customSpool.paid_price_per_kg))}`}
            </p>
          )}
        </>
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
