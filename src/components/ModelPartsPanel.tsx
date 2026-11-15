import { useState, type FormEvent } from 'react'
import {
  addModelPart,
  addModelPlate,
  deleteModelPart,
  deleteModelPlate,
  updateModelPart,
  updateModelPlate,
  type ModelCost,
  type ModelPart,
  type ModelPlate,
  type SpoolStock,
} from '../lib/inventory'
import { durationInput, eur, fmt, formatDuration, gramsCost, parseDuration } from '../lib/format'
import { ColorCostTable } from './ColorCostTable'

type Props = {
  productId: string
  modelName: string
  printMinutes: number | null
  plates: ModelPlate[]
  parts: ModelPart[]
  cost: ModelCost | undefined
  spools: SpoolStock[]
  onChanged: () => Promise<void>
}

/** A model's plates, each with its print time and filaments (grams, default filament, cost). */
export function ModelPartsPanel({ productId, modelName, printMinutes, plates, parts, cost, spools, onChanged }: Props) {
  const [addingPlate, setAddingPlate] = useState(false)
  const [showColors, setShowColors] = useState(false)
  const byId = new Map(spools.map((s) => [s.id, s]))
  const multi = plates.length > 1

  return (
    <div className="parts">
      <div className="parts-head">
        <h3>
          {multi ? `${plates.length} plates` : 'Plate & filaments'}
          {printMinutes ? <span className="muted"> · {formatDuration(printMinutes)} per item</span> : null}
        </h3>
        <CostSummary
          cost={cost}
          noFilament={parts.filter((p) => !p.default_spool_id).length}
          noPrice={
            parts.filter((p) => p.default_spool_id && byId.get(p.default_spool_id)?.paid_price_per_kg == null).length
          }
        />
      </div>

      {plates.map((plate) => (
        <PlateSection
          key={plate.id}
          productId={productId}
          plate={plate}
          parts={parts.filter((p) => p.plate_id === plate.id)}
          totalParts={parts.length}
          canRemove={multi}
          spools={spools}
          onChanged={onChanged}
        />
      ))}

      {addingPlate && (
        <PlateForm
          initial={{ name: `Plate ${plates.length + 1}`, print_minutes: null }}
          submitLabel="Add plate"
          onCancel={() => setAddingPlate(false)}
          onSubmit={async (v) => {
            await addModelPlate({ ...v, product_id: productId, position: plates.length })
            setAddingPlate(false)
            await onChanged()
          }}
        />
      )}

      <div className="parts-actions">
        {!addingPlate && (
          <button type="button" className="ghost" onClick={() => setAddingPlate(true)}>
            + Add plate
          </button>
        )}
        <button
          type="button"
          className={`ghost ${showColors ? 'pressed' : ''}`}
          onClick={() => setShowColors((v) => !v)}
          aria-expanded={showColors}
        >
          Cost by color
        </button>
      </div>
      {showColors && (
        <ColorCostTable
          modelName={modelName}
          parts={parts}
          plates={plates}
          spools={spools}
          printMinutes={printMinutes}
        />
      )}
    </div>
  )
}

function PlateSection({
  productId,
  plate,
  parts,
  totalParts,
  canRemove,
  spools,
  onChanged,
}: {
  productId: string
  plate: ModelPlate
  parts: ModelPart[]
  totalParts: number
  canRemove: boolean
  spools: SpoolStock[]
  onChanged: () => Promise<void>
}) {
  const [editingPlate, setEditingPlate] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const byId = new Map(spools.map((s) => [s.id, s]))
  const grams = parts.reduce((t, p) => t + p.grams, 0)

  async function removePlate() {
    try {
      await deleteModelPlate(plate.id)
      await onChanged()
    } catch (err) {
      setError((err as Error).message)
      setConfirmRemove(false)
    }
  }

  return (
    <section className="plate">
      {editingPlate ? (
        <PlateForm
          initial={plate}
          submitLabel="Save"
          onCancel={() => setEditingPlate(false)}
          onSubmit={async (v) => {
            await updateModelPlate(plate.id, v)
            setEditingPlate(false)
            await onChanged()
          }}
        />
      ) : (
        <div className="plate-head">
          <strong>{plate.name}</strong>
          <span className="muted small">
            {plate.print_minutes ? formatDuration(plate.print_minutes) : 'no print time'} · {fmt(grams)} g
          </span>
          {confirmRemove ? (
            <div className="row-buttons">
              <span className="muted small">
                Remove plate{parts.length ? ` and its ${parts.length} filament${parts.length > 1 ? 's' : ''}` : ''}?
              </span>
              <button type="button" className="danger" onClick={() => void removePlate()}>
                Remove
              </button>
              <button type="button" className="ghost" onClick={() => setConfirmRemove(false)}>
                Keep
              </button>
            </div>
          ) : (
            <div className="row-buttons">
              <button type="button" className="ghost" onClick={() => setEditingPlate(true)} aria-label={`Edit ${plate.name}`}>
                Edit plate
              </button>
              {canRemove && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => setConfirmRemove(true)}
                  aria-label={`Remove ${plate.name}`}
                >
                  Remove
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {error && <p className="note error">{error}</p>}

      <table className="parts-table">
        <thead>
          <tr>
            <th scope="col">Filament</th>
            <th scope="col" className="num">Grams</th>
            <th scope="col">Default filament</th>
            <th scope="col" className="num">Cost (paid)</th>
            <th scope="col" className="actions">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {parts.length === 0 && !adding && (
            <tr>
              <td colSpan={5} className="muted small">
                No filaments on this plate yet.
              </td>
            </tr>
          )}
          {parts.map((p) =>
            p.id === editingId ? (
              <PartForm
                key={p.id}
                spools={spools}
                initial={p}
                submitLabel="Save"
                onCancel={() => setEditingId(null)}
                onSubmit={async (v) => {
                  await updateModelPart(p.id, v)
                  setEditingId(null)
                  await onChanged()
                }}
              />
            ) : (
              <PartRow
                key={p.id}
                part={p}
                spool={p.default_spool_id ? byId.get(p.default_spool_id) : undefined}
                canDelete={totalParts > 1}
                onEdit={() => setEditingId(p.id)}
                onDeleted={onChanged}
              />
            ),
          )}
          {adding && (
            <PartForm
              spools={spools}
              initial={{ label: '', grams: 0, default_spool_id: null }}
              submitLabel="Add"
              onCancel={() => setAdding(false)}
              onSubmit={async (v) => {
                await addModelPart({ ...v, product_id: productId, plate_id: plate.id, position: totalParts })
                setAdding(false)
                await onChanged()
              }}
            />
          )}
        </tbody>
      </table>
      {!adding && (
        <button type="button" className="ghost add-filament" onClick={() => setAdding(true)}>
          + Add filament to {plate.name}
        </button>
      )}
    </section>
  )
}

function PlateForm({
  initial,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  initial: { name: string; print_minutes: number | null }
  submitLabel: string
  onCancel: () => void
  onSubmit: (v: { name: string; print_minutes: number | null }) => Promise<void>
}) {
  const [name, setName] = useState(initial.name)
  const [time, setTime] = useState(durationInput(initial.print_minutes))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return setError('Name the plate, e.g. Base or Plate 2.')
    const minutes = parseDuration(time)
    if (minutes !== null && !(minutes > 0)) return setError('Print time looks off; try e.g. 1h25m, 1:25 or 85.')
    setBusy(true)
    setError(null)
    try {
      await onSubmit({ name: name.trim(), print_minutes: minutes })
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form className="plate-form" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && !busy && onCancel()}>
      <label>
        Plate name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoFocus />
      </label>
      <label>
        Print time
        <input value={time} onChange={(e) => setTime(e.target.value)} placeholder="e.g. 1h25m" />
      </label>
      <div className="row-buttons start">
        <button type="submit" disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </button>
        <button type="button" className="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
      {error && (
        <p className="note error full" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}

function CostSummary({ cost, noFilament, noPrice }: { cost: ModelCost | undefined; noFilament: number; noPrice: number }) {
  if (!cost) return null
  if (cost.cost_paid === null) {
    const todo = [
      noFilament && `choose a default filament (Edit on the part below)`,
      noPrice && `add a paid price to ${noPrice > 1 ? 'those filaments' : 'that filament'} in the Spools tab`,
    ].filter(Boolean)
    return <span className="cost-missing">For COGS: {todo.join(', then ')}.</span>
  }
  return (
    <span className="cost">
      Filament COGS <strong>{eur(cost.cost_paid)}</strong> per print
      {cost.cost_regular !== null && <span className="muted"> · {eur(cost.cost_regular)} at regular price</span>}
    </span>
  )
}

function PartRow({
  part: p,
  spool,
  canDelete,
  onEdit,
  onDeleted,
}: {
  part: ModelPart
  spool: SpoolStock | undefined
  canDelete: boolean
  onEdit: () => void
  onDeleted: () => Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const price = spool?.paid_price_per_kg ?? null

  async function remove() {
    try {
      await deleteModelPart(p.id)
      await onDeleted()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <>
      <tr>
        <td className="strong">{p.label}</td>
        <td className="num">{fmt(p.grams)} g</td>
        <td>
          {spool ? (
            `${spool.brand} ${spool.color}`
          ) : (
            <span className="cost-missing">choose a filament</span>
          )}
        </td>
        <td className="num cost">
          {price !== null ? eur(gramsCost(p.grams, price)) : <span className="muted">—</span>}
        </td>
        <td className="actions">
          {confirming ? (
            <div className="row-buttons">
              <button type="button" className="danger" onClick={() => void remove()}>
                Remove
              </button>
              <button type="button" className="ghost" onClick={() => setConfirming(false)}>
                Keep
              </button>
            </div>
          ) : (
            <div className="row-buttons">
              <button type="button" className="ghost" onClick={onEdit} aria-label={`Edit part ${p.label}`}>
                Edit
              </button>
              {canDelete && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => setConfirming(true)}
                  aria-label={`Remove part ${p.label}`}
                >
                  Remove
                </button>
              )}
            </div>
          )}
        </td>
      </tr>
      {error && (
        <tr>
          <td colSpan={5}>
            <p className="note error">{error}</p>
          </td>
        </tr>
      )}
    </>
  )
}

function PartForm({
  spools,
  initial,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  spools: SpoolStock[]
  initial: { label: string; grams: number; default_spool_id: string | null }
  submitLabel: string
  onCancel: () => void
  onSubmit: (v: { label: string; grams: number; default_spool_id: string | null }) => Promise<void>
}) {
  const [label, setLabel] = useState(initial.label)
  const [grams, setGrams] = useState(initial.grams ? String(initial.grams) : '')
  const [spoolId, setSpoolId] = useState(initial.default_spool_id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [formId] = useState(() => `part-${crypto.randomUUID()}`)
  const spool = spools.find((s) => s.id === spoolId)
  const g = Number(grams)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!label.trim()) return setError('Name the part, e.g. Body or Accent.')
    if (grams.trim() === '' || !Number.isFinite(g) || g <= 0) return setError('Grams must be greater than 0.')
    setBusy(true)
    setError(null)
    try {
      await onSubmit({ label: label.trim(), grams: g, default_spool_id: spoolId || null })
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <>
      <tr className="editing" onKeyDown={(e) => e.key === 'Escape' && !busy && onCancel()}>
        <td>
          <form id={formId} onSubmit={submit} />
          <input
            form={formId}
            aria-label="Part name"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g. Accent"
            maxLength={60}
            autoFocus
          />
        </td>
        <td className="num">
          <input
            form={formId}
            aria-label="Grams per print"
            type="number"
            inputMode="decimal"
            min={0.01}
            step="0.01"
            value={grams}
            onChange={(e) => setGrams(e.target.value)}
            className="num-input price-input"
          />
        </td>
        <td>
          <SpoolSelect form={formId} spools={spools} value={spoolId} onChange={setSpoolId} />
        </td>
        <td className="num cost">
          {spool?.paid_price_per_kg != null && g > 0 ? eur(gramsCost(g, spool.paid_price_per_kg)) : '—'}
        </td>
        <td className="actions">
          <div className="row-buttons">
            <button type="submit" form={formId} disabled={busy}>
              {busy ? 'Saving…' : submitLabel}
            </button>
            <button type="button" className="ghost" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
          </div>
        </td>
      </tr>
      {error && (
        <tr className="editing">
          <td colSpan={5}>
            <p className="note error" role="alert">
              {error}
            </p>
          </td>
        </tr>
      )}
    </>
  )
}

/** Filament picker showing each row's paid price per kg. */
export function SpoolSelect({
  spools,
  value,
  onChange,
  form,
  allowNone = true,
  ariaLabel = 'Filament',
}: {
  spools: SpoolStock[]
  value: string
  onChange: (id: string) => void
  form?: string
  allowNone?: boolean
  ariaLabel?: string
}) {
  return (
    <select form={form} aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)}>
      {allowNone && <option value="">— choose filament —</option>}
      {spools.map((s) => (
        <option key={s.id} value={s.id}>
          {s.brand} {s.color}
          {s.paid_price_per_kg !== null ? ` — ${eur(s.paid_price_per_kg)}/kg` : ''} · {fmt(s.available_grams)} g free
        </option>
      ))}
    </select>
  )
}
