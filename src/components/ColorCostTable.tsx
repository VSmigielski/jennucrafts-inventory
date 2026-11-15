import { useState } from 'react'
import type { ModelPart, ModelPlate, SpoolStock } from '../lib/inventory'
import { eur, fmt, formatDuration, gramsCost } from '../lib/format'

type Props = {
  modelName: string
  parts: ModelPart[]
  plates: ModelPlate[]
  spools: SpoolStock[]
  printMinutes: number | null
}

type Row = {
  spool: SpoolStock
  cost: number | null
  costRegular: number | null
  canPrint: number
}

/**
 * Filament cost per item for every color you stock, e.g. for Etsy color
 * variations. One part changes color; the other parts keep their default
 * filament. Worked out from current stock and paid prices (nothing is saved).
 */
export function ColorCostTable({ modelName, parts, plates, spools, printMinutes }: Props) {
  const plateName = (id: string) => (plates.length > 1 ? `${plates.find((pl) => pl.id === id)?.name ?? ''} · ` : '')
  // Default to the heaviest part: usually the one that defines the item's color.
  const heaviest = [...parts].sort((a, b) => b.grams - a.grams)[0]
  const [varyId, setVaryId] = useState(heaviest?.id ?? '')
  const [inStockOnly, setInStockOnly] = useState(true)
  const [copied, setCopied] = useState(false)

  const vary = parts.find((p) => p.id === varyId) ?? heaviest
  if (!vary) return null
  const fixed = parts.filter((p) => p.id !== vary.id)
  const byId = new Map(spools.map((s) => [s.id, s]))

  // Cost of the parts that keep their default filament (same for every row).
  const fixedMissing = fixed.filter((p) => {
    const s = p.default_spool_id ? byId.get(p.default_spool_id) : undefined
    return !s || s.paid_price_per_kg === null
  })
  const fixedCost = fixed.reduce((t, p) => {
    const s = p.default_spool_id ? byId.get(p.default_spool_id) : undefined
    return t + (s?.paid_price_per_kg != null ? gramsCost(p.grams, s.paid_price_per_kg) : 0)
  }, 0)
  const fixedRegular = fixed.reduce((t, p) => {
    const s = p.default_spool_id ? byId.get(p.default_spool_id) : undefined
    return s?.regular_price_per_kg != null ? t + gramsCost(p.grams, s.regular_price_per_kg) : NaN
  }, 0)

  const rows: Row[] = spools
    .map((spool) => {
      // Grams per item on each spool (the varying part may share a spool with a fixed part).
      const perSpool = new Map<string, number>()
      perSpool.set(spool.id, vary.grams)
      for (const p of fixed)
        if (p.default_spool_id) perSpool.set(p.default_spool_id, (perSpool.get(p.default_spool_id) ?? 0) + p.grams)
      let canPrint = Infinity
      for (const [sid, g] of perSpool) {
        const avail = byId.get(sid)?.available_grams ?? 0
        canPrint = Math.min(canPrint, Math.floor(Math.max(avail, 0) / g))
      }
      const cost =
        spool.paid_price_per_kg !== null && !fixedMissing.length
          ? gramsCost(vary.grams, spool.paid_price_per_kg) + fixedCost
          : null
      const costRegular =
        spool.regular_price_per_kg !== null && Number.isFinite(fixedRegular)
          ? gramsCost(vary.grams, spool.regular_price_per_kg) + fixedRegular
          : null
      return { spool, cost, costRegular, canPrint: Number.isFinite(canPrint) ? canPrint : 0 }
    })
    .filter((r) => !inStockOnly || r.canPrint > 0)
    .sort((a, b) => (a.cost ?? Infinity) - (b.cost ?? Infinity) || a.spool.color.localeCompare(b.spool.color))

  const unpriced = rows.filter((r) => r.cost === null).length

  async function copy() {
    const lines = [
      `${modelName}${printMinutes ? ` (${formatDuration(printMinutes)} per item)` : ''}\tFilament cost per item\tCan print now`,
      ...rows.map((r) => `${r.spool.brand} ${r.spool.color}\t${r.cost !== null ? eur(r.cost) : 'no price'}\t${r.canPrint}`),
    ]
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="color-costs">
      <div className="color-costs-controls">
        {parts.length > 1 && (
          <label className="inline-label">
            Color changes on
            <select value={vary.id} onChange={(e) => setVaryId(e.target.value)}>
              {parts.map((p) => (
                <option key={p.id} value={p.id}>
                  {plateName(p.plate_id)}
                  {p.label} ({fmt(p.grams)} g)
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} />
          Only colors I can print now
        </label>
        <button type="button" className="ghost" onClick={() => void copy()} disabled={!rows.length}>
          {copied ? 'Copied ✓' : 'Copy table'}
        </button>
      </div>

      {fixed.length > 0 && (
        <p className="muted small">
          Other parts stay on their default filament:{' '}
          {fixed
            .map((p) => {
              const s = p.default_spool_id ? byId.get(p.default_spool_id) : undefined
              return `${plateName(p.plate_id)}${p.label} ${fmt(p.grams)} g ${s ? `${s.color}` : '(no filament chosen)'}`
            })
            .join(', ')}
          .{fixedMissing.length > 0 && ' Give those a default filament with a paid price to see costs.'}
        </p>
      )}

      {rows.length === 0 ? (
        <p className="muted">No colors with enough stock for one item.</p>
      ) : (
        <table className="parts-table">
          <thead>
            <tr>
              <th scope="col">Color</th>
              <th scope="col" className="num">Paid /kg</th>
              <th scope="col" className="num">Filament cost per item</th>
              <th scope="col" className="num">At regular price</th>
              <th scope="col" className="num">Can print now</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.spool.id}>
                <td>
                  {r.spool.brand} <span className="strong">{r.spool.color}</span>
                </td>
                <td className="num">
                  {r.spool.paid_price_per_kg !== null ? eur(r.spool.paid_price_per_kg) : <span className="muted">—</span>}
                </td>
                <td className="num strong">
                  {r.cost !== null ? eur(r.cost) : <span className="cost-missing">add paid price</span>}
                </td>
                <td className="num muted">{r.costRegular !== null ? eur(r.costRegular) : '—'}</td>
                <td className={`num ${r.canPrint === 0 ? 'empty' : ''}`}>{r.canPrint}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small">
        {printMinutes ? `Print time ${formatDuration(printMinutes)} per item (any color). ` : ''}
        Costs are filament only, from current stock and paid prices (no Etsy fees, packaging or machine time).
        {unpriced > 0 && ` ${unpriced} color${unpriced > 1 ? 's have' : ' has'} no paid price yet (Spools → Edit).`}
      </p>
    </div>
  )
}
