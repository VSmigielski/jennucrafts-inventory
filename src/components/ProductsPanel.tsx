import {
  Fragment,
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import {
  createModel,
  deleteProduct,
  updateProduct,
  type ModelCost,
  type ModelPart,
  type Product,
  type SpoolStock,
} from '../lib/inventory'
import { deleteModelFiles, listModelFiles, signedUrls, type ModelFile } from '../lib/modelFiles'
import { ModelFilesPanel } from './ModelFilesPanel'
import { ModelPartsPanel, SpoolSelect } from './ModelPartsPanel'
import { durationInput, eur, fmt, formatDuration, parseDuration } from '../lib/format'

type Props = {
  products: Product[]
  spools: SpoolStock[]
  parts: ModelPart[]
  costs: ModelCost[]
  onChanged: () => Promise<void>
}

const COLS = 6

/**
 * Models you print (stored as "products"), with grams per print from Elegoo Slicer.
 * Compact one-line rows; clicking a row expands it to show notes and files.
 */
export function ProductsPanel({ products, spools, parts, costs, onChanged }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [query, setQuery] = useState('')
  const [files, setFiles] = useState<ModelFile[]>([])
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [filesError, setFilesError] = useState<string | null>(null)

  // Files load only on this tab; photos get short-lived signed links (private bucket).
  const loadFiles = useCallback(async () => {
    try {
      const all = await listModelFiles()
      setFiles(all)
      setUrls(await signedUrls(all.filter((f) => f.kind === 'image').map((f) => f.storage_path)))
      setFilesError(null)
    } catch (err) {
      setFilesError(`Couldn’t load model files: ${(err as Error).message}`)
    }
  }, [])

  useEffect(() => {
    void loadFiles()
  }, [loadFiles, products])

  const filesFor = (id: string) => files.filter((f) => f.product_id === id)
  const partsFor = (id: string) => parts.filter((p) => p.product_id === id)
  const costFor = (id: string) => costs.find((c) => c.product_id === id)
  const toggle = (id: string) => setOpenId((cur) => (cur === id ? null : id))

  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = products.filter((p) => {
    const text = `${p.name} ${p.notes ?? ''}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })

  return (
    <>
      <div className="models-toolbar">
        {products.length > 0 && (
          <input
            type="search"
            aria-label="Search models"
            placeholder="Search models…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoComplete="off"
          />
        )}
        {words.length > 0 && (
          <span className="muted small">
            {shown.length} of {products.length}
          </span>
        )}
        <button
          type="button"
          className={adding ? 'ghost' : ''}
          onClick={() => setAdding((a) => !a)}
          aria-expanded={adding}
        >
          {adding ? 'Close' : '+ Add model'}
        </button>
      </div>

      {(adding || products.length === 0) && (
        <AddProductForm
          spools={spools}
          onAdded={async (id) => {
            await onChanged()
            setAdding(false)
            setQuery('')
            setOpenId(id) // open the new model so files can be added straight away
          }}
        />
      )}

      {filesError && (
        <p className="note error" role="alert">
          {filesError}
        </p>
      )}

      {products.length === 0 ? (
        <p className="muted">No models yet. Add the things you print and their Elegoo Slicer estimate.</p>
      ) : shown.length === 0 ? (
        <p className="muted">No models match “{query.trim()}”.</p>
      ) : (
        <div className="table-wrap">
          <table className="models">
            <thead>
              <tr>
                <th scope="col" className="lead-col">
                  <span className="sr-only">Expand</span>
                </th>
                <th scope="col">Model</th>
                <th scope="col" className="num">Grams per print</th>
                <th scope="col" className="num">Print time</th>
                <th scope="col" className="num">COGS</th>
                <th scope="col" className="actions">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const own = filesFor(p.id)
                const photo = own.find((f) => f.kind === 'image')
                const thumb = photo ? urls[photo.storage_path] : undefined
                const open = openId === p.id
                return (
                  <Fragment key={p.id}>
                    {p.id === editingId ? (
                      <EditProductRow
                        product={p}
                        thumb={thumb}
                        onOpenFilaments={() => {
                          setEditingId(null)
                          setOpenId(p.id)
                        }}
                        onCancel={() => setEditingId(null)}
                        onSaved={async () => {
                          setEditingId(null)
                          await onChanged()
                        }}
                      />
                    ) : (
                      <ProductRow
                        product={p}
                        thumb={thumb}
                        cost={costFor(p.id)}
                        partCount={partsFor(p.id).length}
                        files={own}
                        open={open}
                        onToggle={() => toggle(p.id)}
                        onEdit={() => setEditingId(p.id)}
                        onDeleted={onChanged}
                      />
                    )}
                    {open && (
                      <tr className="files-row" id={`model-${p.id}`}>
                        <td colSpan={COLS}>
                          {p.notes && <p className="model-notes">{p.notes}</p>}
                          <ModelPartsPanel
                            productId={p.id}
                            modelName={p.name}
                            printMinutes={p.print_minutes}
                            parts={partsFor(p.id)}
                            cost={costFor(p.id)}
                            spools={spools}
                            onChanged={onChanged}
                          />
                          <ModelFilesPanel
                            productId={p.id}
                            productName={p.name}
                            files={own}
                            urls={urls}
                            onChanged={loadFiles}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

function AddProductForm({ spools, onAdded }: { spools: SpoolStock[]; onAdded: (id: string) => Promise<void> }) {
  const [name, setName] = useState('')
  const [grams, setGrams] = useState('')
  const [time, setTime] = useState('')
  const [spoolId, setSpoolId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const g = Number(grams)
    if (!name.trim()) return setError('Give the model a name.')
    if (grams.trim() === '' || !Number.isFinite(g) || g <= 0) return setError('Grams per print must be greater than 0.')
    const minutes = parseDuration(time)
    if (minutes !== null && !(minutes > 0)) return setError('Print time looks off; try e.g. 1h25m, 1:25 or 85.')
    setBusy(true)
    setError(null)
    try {
      const id = await createModel({ name: name.trim(), grams: g, default_spool_id: spoolId || null })
      if (minutes !== null) await updateProduct(id, { print_minutes: minutes })
      setName('')
      setGrams('')
      setTime('')
      setSpoolId('')
      await onAdded(id)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="inline-form add-model" onSubmit={submit}>
      <label>
        Model
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Card stand"
          maxLength={120}
          autoFocus
        />
      </label>
      <label>
        Grams per print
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
        Print time
        <input value={time} onChange={(e) => setTime(e.target.value)} placeholder="e.g. 1h25m" />
      </label>
      <label>
        Default filament
        <SpoolSelect spools={spools} value={spoolId} onChange={setSpoolId} />
      </label>
      <button type="submit" disabled={busy}>
        {busy ? 'Adding…' : 'Add model'}
      </button>
      <p className="hint full">
        Uses more than one filament? Add the model, then add the other filaments in its expanded view.
      </p>
      {error && (
        <p className="note error full" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}

function Thumb({ url, name }: { url?: string; name: string }) {
  return url ? (
    <img className="thumb" src={url} alt={`${name} photo`} />
  ) : (
    <div className="thumb empty" aria-hidden="true" />
  )
}

function FileCounts({ files }: { files: ModelFile[] }) {
  const n = (k: ModelFile['kind']) => files.filter((f) => f.kind === k).length
  const parts = [
    [n('stl'), 'STL'],
    [n('3mf'), '3MF'],
    [n('image'), n('image') === 1 ? 'photo' : 'photos'],
  ].filter(([c]) => (c as number) > 0)
  if (!parts.length) return <span className="file-counts muted">no files</span>
  return <span className="file-counts">{parts.map(([c, l]) => `${c} ${l}`).join(' · ')}</span>
}

function ModelCogs({ cost, onSetUp }: { cost: ModelCost | undefined; onSetUp: () => void }) {
  if (!cost) return <span className="muted">—</span>
  if (cost.cost_paid === null)
    return (
      <button type="button" className="link cost-missing" onClick={onSetUp}>
        set up filaments
      </button>
    )
  return <span className="cost">{eur(cost.cost_paid)}</span>
}

function ProductRow({
  product: p,
  thumb,
  cost,
  partCount,
  files,
  open,
  onToggle,
  onEdit,
  onDeleted,
}: {
  product: Product
  thumb?: string
  cost: ModelCost | undefined
  partCount: number
  files: ModelFile[]
  open: boolean
  onToggle: () => void
  onEdit: () => void
  onDeleted: () => Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function remove() {
    setBusy(true)
    setError(null)
    try {
      // Remove the model's files from storage first; the database rows go with the model.
      await deleteModelFiles(files)
      await deleteProduct(p.id)
      await onDeleted()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  // Clicking anywhere on the row expands it, except on its buttons.
  const onRowClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, input, a')) return
    onToggle()
  }

  return (
    <>
      <tr className={`model-row ${open ? 'open' : ''}`} onClick={onRowClick}>
        <td className="lead-col">
          <div className="lead">
            <button
              type="button"
              className="chevron"
              onClick={onToggle}
              aria-expanded={open}
              aria-controls={`model-${p.id}`}
              aria-label={`${open ? 'Collapse' : 'Expand'} ${p.name}`}
            >
              {open ? '▾' : '▸'}
            </button>
            <Thumb url={thumb} name={p.name} />
          </div>
        </td>
        <td>
          <span className="strong">{p.name}</span>
          <FileCounts files={files} />
        </td>
        <td className="num">
          {fmt(p.grams_per_unit)} g
          {partCount > 1 && <span className="file-counts">{partCount} filaments</span>}
        </td>
        <td className="num">
          {p.print_minutes ? formatDuration(p.print_minutes) : <span className="muted">—</span>}
        </td>
        <td className="num">
          <ModelCogs cost={cost} onSetUp={() => !open && onToggle()} />
        </td>
        <td className="actions">
          {confirming ? (
            <div className="row-buttons">
              <span className="muted small">
                Delete{files.length ? ` with ${files.length} file${files.length > 1 ? 's' : ''}` : ''}?
              </span>
              <button type="button" className="danger" onClick={() => void remove()} disabled={busy}>
                {busy ? 'Deleting…' : 'Delete'}
              </button>
              <button type="button" className="ghost" onClick={() => setConfirming(false)} disabled={busy}>
                Keep
              </button>
            </div>
          ) : (
            <div className="row-buttons">
              <button type="button" className="ghost" onClick={onEdit} aria-label={`Edit ${p.name}`}>
                Edit
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => setConfirming(true)}
                aria-label={`Delete ${p.name}`}
              >
                Delete
              </button>
            </div>
          )}
        </td>
      </tr>
      {error && (
        <tr>
          <td colSpan={COLS}>
            <p className="note error" role="alert">
              {error}
            </p>
          </td>
        </tr>
      )}
    </>
  )
}

function EditProductRow({
  product: p,
  thumb,
  onOpenFilaments,
  onCancel,
  onSaved,
}: {
  product: Product
  thumb?: string
  onOpenFilaments: () => void
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const [name, setName] = useState(p.name)
  const [notes, setNotes] = useState(p.notes ?? '')
  const [time, setTime] = useState(durationInput(p.print_minutes))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const formId = `product-${p.id}`

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return setError('Give the model a name.')
    const minutes = parseDuration(time)
    if (minutes !== null && !(minutes > 0)) return setError('Print time looks off; try e.g. 1h25m, 1:25 or 85.')
    setBusy(true)
    setError(null)
    try {
      await updateProduct(p.id, { name: name.trim(), notes: notes.trim() || null, print_minutes: minutes })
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
        <td className="lead-col">
          <div className="lead">
            <span className="chevron placeholder" aria-hidden="true" />
            <Thumb url={thumb} name={p.name} />
          </div>
        </td>
        <td>
          <form id={formId} onSubmit={save} />
          <div className="edit-stack">
            <input
              form={formId}
              aria-label="Model name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
              autoFocus
            />
            <input
              form={formId}
              aria-label="Notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={500}
              placeholder="Notes (optional), e.g. 0.2 mm, 15% infill"
            />
          </div>
        </td>
        <td className="num muted small">
          {fmt(p.grams_per_unit)} g
          <button type="button" className="link small" onClick={onOpenFilaments}>
            Edit grams &amp; filaments
          </button>
        </td>
        <td className="num">
          <input
            form={formId}
            aria-label="Print time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            placeholder="1h25m"
            className="num-input price-input"
          />
        </td>
        <td />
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
          <td colSpan={COLS}>
            <p className="note error" role="alert">
              {error}
            </p>
          </td>
        </tr>
      )}
    </>
  )
}
