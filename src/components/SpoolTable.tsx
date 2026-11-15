import { useState, type FormEvent, type KeyboardEvent } from 'react'
import { updateSpool, type SpoolStock } from '../lib/inventory'
import { eur, fmt, gramsCost } from '../lib/format'

type Props = { spools: SpoolStock[]; loading: boolean; onChanged: () => Promise<void> }

export function SpoolTable({ spools, loading, onChanged }: Props) {
  const [query, setQuery] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)

  if (loading) return <p className="muted">Loading spools…</p>
  if (!spools.length) return <p className="muted">No spools yet. Add your first one above.</p>

  // Every word must appear in the brand or color, e.g. "elegoo bl" finds Elegoo Black.
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = spools.filter((s) => {
    const text = `${s.brand} ${s.color}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })

  return (
    <>
      <div className="search">
        <label className="sr-only" htmlFor="spool-search">
          Search spools
        </label>
        <input
          id="spool-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search brand or color…"
          autoComplete="off"
        />
        {words.length > 0 && (
          <span className="muted small">
            {shown.length} of {spools.length}
          </span>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="muted">No spools match “{query.trim()}”.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Brand</th>
                <th scope="col">Color</th>
                <th scope="col" className="num">Remaining</th>
                <th scope="col" className="num">Reserved</th>
                <th scope="col" className="num">Available</th>
                <th scope="col" className="num">Regular /kg</th>
                <th scope="col" className="num">Paid /kg</th>
                <th scope="col" className="bar-col">
                  <span className="sr-only">Usage</span>
                </th>
                <th scope="col" className="actions">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((s) =>
                s.id === editingId ? (
                  <EditRow
                    key={s.id}
                    spool={s}
                    onCancel={() => setEditingId(null)}
                    onSaved={async () => {
                      setEditingId(null)
                      await onChanged()
                    }}
                  />
                ) : (
                  <ViewRow key={s.id} spool={s} onEdit={() => setEditingId(s.id)} />
                ),
              )}
            </tbody>
            <StockValueFooter spools={shown} />
          </table>
        </div>
      )}
    </>
  )
}

/** Value of the stock on hand at paid and regular prices (rows without a price are left out). */
function StockValueFooter({ spools }: { spools: SpoolStock[] }) {
  const paid = spools.filter((s) => s.paid_price_per_kg !== null)
  const regular = spools.filter((s) => s.regular_price_per_kg !== null)
  if (!paid.length && !regular.length) return null
  const paidValue = paid.reduce((t, s) => t + gramsCost(s.remaining_grams, s.paid_price_per_kg!), 0)
  const regularValue = regular.reduce((t, s) => t + gramsCost(s.remaining_grams, s.regular_price_per_kg!), 0)
  const unpriced = spools.length - paid.length
  return (
    <tfoot>
      <tr>
        <td colSpan={5} className="muted small">
          Stock value{unpriced ? ` (${unpriced} row${unpriced > 1 ? 's' : ''} without a paid price not counted)` : ''}
        </td>
        <td className="num strong">{regular.length ? eur(regularValue) : '—'}</td>
        <td className="num strong">{paid.length ? eur(paidValue) : '—'}</td>
        <td colSpan={2} />
      </tr>
    </tfoot>
  )
}

/** Paid price with how much below the regular price it is. */
function PaidPrice({ s }: { s: SpoolStock }) {
  if (s.paid_price_per_kg === null) return <span className="muted">—</span>
  const saving =
    s.regular_price_per_kg && s.regular_price_per_kg > 0
      ? Math.round((1 - s.paid_price_per_kg / s.regular_price_per_kg) * 100)
      : null
  return (
    <>
      {eur(s.paid_price_per_kg)}
      {saving !== null && saving > 0 && <span className="saving">−{saving}%</span>}
    </>
  )
}

function ViewRow({ spool: s, onEdit }: { spool: SpoolStock; onEdit: () => void }) {
  const reservedPct = s.remaining_grams > 0 ? (s.reserved_grams / s.remaining_grams) * 100 : 0
  return (
    <tr>
      <td>{s.brand}</td>
      <td>{s.color}</td>
      <td className="num">{fmt(s.remaining_grams)} g</td>
      <td className="num">{fmt(s.reserved_grams)} g</td>
      <td className={`num strong ${s.available_grams <= 0 ? 'empty' : ''}`}>{fmt(s.available_grams)} g</td>
      <td className="num">{s.regular_price_per_kg === null ? <span className="muted">—</span> : eur(s.regular_price_per_kg)}</td>
      <td className="num">
        <PaidPrice s={s} />
      </td>
      <td className="bar-col">
        <div className="bar" role="img" aria-label={`${Math.round(reservedPct)}% of remaining filament is reserved`}>
          <div className="bar-reserved" style={{ width: `${Math.min(reservedPct, 100)}%` }} />
        </div>
      </td>
      <td className="actions">
        <button type="button" className="ghost" onClick={onEdit} aria-label={`Edit ${s.brand} ${s.color}`}>
          Edit
        </button>
      </td>
    </tr>
  )
}

type EditRowProps = { spool: SpoolStock; onCancel: () => void; onSaved: () => Promise<void> }

function EditRow({ spool: s, onCancel, onSaved }: EditRowProps) {
  const [brand, setBrand] = useState(s.brand)
  const [color, setColor] = useState(s.color)
  const [grams, setGrams] = useState(String(s.remaining_grams))
  const [regular, setRegular] = useState(s.regular_price_per_kg === null ? '' : String(s.regular_price_per_kg))
  const [paid, setPaid] = useState(s.paid_price_per_kg === null ? '' : String(s.paid_price_per_kg))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const formId = `edit-${s.id}`

  const remaining = Number(grams)
  const preview = grams.trim() !== '' && Number.isFinite(remaining) ? remaining - s.reserved_grams : NaN

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!brand.trim() || !color.trim()) return setError('Brand and color are required.')
    if (grams.trim() === '' || !Number.isFinite(remaining) || remaining < 0)
      return setError('Remaining grams must be 0 or more.')
    if (remaining < s.reserved_grams)
      return setError(`${fmt(s.reserved_grams)} g is reserved, so remaining can't go below that.`)
    const reg = regular.trim() === '' ? null : Number(regular)
    const pd = paid.trim() === '' ? null : Number(paid)
    if ((reg !== null && !(reg >= 0)) || (pd !== null && !(pd >= 0)))
      return setError('Prices must be 0 or more (or left empty).')
    setBusy(true)
    setError(null)
    try {
      await updateSpool(s.id, {
        brand: brand.trim(),
        color: color.trim(),
        remaining_grams: remaining,
        regular_price_per_kg: reg,
        paid_price_per_kg: pd,
      })
      await onSaved()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !busy) onCancel()
  }

  return (
    <>
      <tr className="editing" onKeyDown={onKeyDown}>
        <td>
          <form id={formId} onSubmit={save} />
          <input
            form={formId}
            aria-label="Brand"
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            maxLength={80}
            autoFocus
          />
        </td>
        <td>
          <input form={formId} aria-label="Color" value={color} onChange={(e) => setColor(e.target.value)} maxLength={80} />
        </td>
        <td className="num">
          <input
            form={formId}
            aria-label="Remaining grams"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={grams}
            onChange={(e) => setGrams(e.target.value)}
            className="num-input"
          />
        </td>
        <td className="num">{fmt(s.reserved_grams)} g</td>
        <td className={`num strong ${preview < 0 ? 'empty' : ''}`}>
          {Number.isFinite(preview) ? `${fmt(preview)} g` : '—'}
        </td>
        <td className="num">
          <input
            form={formId}
            aria-label="Regular price per kg"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={regular}
            onChange={(e) => setRegular(e.target.value)}
            className="num-input price-input"
            placeholder="€"
          />
        </td>
        <td className="num">
          <input
            form={formId}
            aria-label="Paid price per kg"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={paid}
            onChange={(e) => setPaid(e.target.value)}
            className="num-input price-input"
            placeholder="€"
          />
        </td>
        <td className="bar-col" />
        <td className="actions">
          <div className="row-buttons">
            <button type="submit" form={formId} disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className="ghost" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
          </div>
        </td>
      </tr>
      {error && (
        <tr className="editing">
          <td colSpan={9}>
            <p className="note error" role="alert">
              {error}
            </p>
          </td>
        </tr>
      )}
    </>
  )
}
