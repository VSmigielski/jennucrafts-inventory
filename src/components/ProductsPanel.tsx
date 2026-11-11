import { Fragment, useCallback, useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { addProduct, deleteProduct, updateProduct, type Product } from '../lib/inventory'
import { deleteModelFiles, listModelFiles, signedUrls, type ModelFile } from '../lib/modelFiles'
import { ModelFilesPanel } from './ModelFilesPanel'
import { fmt } from '../lib/format'

type Props = { products: Product[]; onChanged: () => Promise<void> }

/** Models you print (stored as "products"), with the grams per print from Elegoo Slicer. */
export function ProductsPanel({ products, onChanged }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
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

  return (
    <>
      <AddProductForm onAdded={onChanged} />
      {filesError && (
        <p className="note error" role="alert">
          {filesError}
        </p>
      )}
      {products.length === 0 ? (
        <p className="muted">No models yet. Add the things you print and their Elegoo Slicer estimate.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col" className="thumb-col">
                  <span className="sr-only">Photo</span>
                </th>
                <th scope="col">Model</th>
                <th scope="col" className="num">Grams per print</th>
                <th scope="col">Notes</th>
                <th scope="col" className="actions">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {products.map((p) => {
                const own = filesFor(p.id)
                const photo = own.find((f) => f.kind === 'image')
                const thumb = photo ? urls[photo.storage_path] : undefined
                return (
                  <Fragment key={p.id}>
                    {p.id === editingId ? (
                      <EditProductRow
                        product={p}
                        thumb={thumb}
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
                        files={own}
                        filesOpen={openId === p.id}
                        onToggleFiles={() => setOpenId(openId === p.id ? null : p.id)}
                        onEdit={() => setEditingId(p.id)}
                        onDeleted={onChanged}
                      />
                    )}
                    {openId === p.id && (
                      <tr className="files-row">
                        <td colSpan={5}>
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

function AddProductForm({ onAdded }: { onAdded: () => Promise<void> }) {
  const [name, setName] = useState('')
  const [grams, setGrams] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const g = Number(grams)
    if (!name.trim()) return setMessage({ kind: 'error', text: 'Give the model a name.' })
    if (grams.trim() === '' || !Number.isFinite(g) || g <= 0)
      return setMessage({ kind: 'error', text: 'Grams per print must be greater than 0.' })
    setBusy(true)
    setMessage(null)
    try {
      await addProduct({ name: name.trim(), grams_per_unit: g })
      setMessage({ kind: 'ok', text: `Added ${name.trim()} (${fmt(g)} g per print).` })
      setName('')
      setGrams('')
      await onAdded()
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="inline-form" onSubmit={submit}>
      <label>
        Model
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Card stand" maxLength={120} />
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
      <button type="submit" disabled={busy}>
        {busy ? 'Adding…' : 'Add model'}
      </button>
      {message && (
        <p className={`note ${message.kind} full`} role="status">
          {message.text}
        </p>
      )}
    </form>
  )
}

function Thumb({ url, name }: { url?: string; name: string }) {
  return url ? <img className="thumb" src={url} alt={`${name} photo`} /> : <div className="thumb empty" aria-hidden="true" />
}

function ProductRow({
  product: p,
  thumb,
  files,
  filesOpen,
  onToggleFiles,
  onEdit,
  onDeleted,
}: {
  product: Product
  thumb?: string
  files: ModelFile[]
  filesOpen: boolean
  onToggleFiles: () => void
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

  return (
    <>
      <tr>
        <td className="thumb-col">
          <Thumb url={thumb} name={p.name} />
        </td>
        <td className="strong">{p.name}</td>
        <td className="num">{fmt(p.grams_per_unit)} g</td>
        <td className="muted">{p.notes}</td>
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
              <button
                type="button"
                className={`ghost ${filesOpen ? 'pressed' : ''}`}
                onClick={onToggleFiles}
                aria-expanded={filesOpen}
                aria-label={`Files for ${p.name}`}
              >
                Files{files.length ? ` (${files.length})` : ''}
              </button>
              <button type="button" className="ghost" onClick={onEdit} aria-label={`Edit ${p.name}`}>
                Edit
              </button>
              <button type="button" className="ghost" onClick={() => setConfirming(true)} aria-label={`Delete ${p.name}`}>
                Delete
              </button>
            </div>
          )}
        </td>
      </tr>
      {error && (
        <tr>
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

function EditProductRow({
  product: p,
  thumb,
  onCancel,
  onSaved,
}: {
  product: Product
  thumb?: string
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const [name, setName] = useState(p.name)
  const [grams, setGrams] = useState(String(p.grams_per_unit))
  const [notes, setNotes] = useState(p.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const formId = `product-${p.id}`

  async function save(e: FormEvent) {
    e.preventDefault()
    const g = Number(grams)
    if (!name.trim()) return setError('Give the model a name.')
    if (grams.trim() === '' || !Number.isFinite(g) || g <= 0) return setError('Grams per print must be greater than 0.')
    setBusy(true)
    setError(null)
    try {
      await updateProduct(p.id, { name: name.trim(), grams_per_unit: g, notes: notes.trim() || null })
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
        <td className="thumb-col">
          <Thumb url={thumb} name={p.name} />
        </td>
        <td>
          <form id={formId} onSubmit={save} />
          <input form={formId} aria-label="Model name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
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
            className="num-input"
          />
        </td>
        <td>
          <input form={formId} aria-label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="optional" />
        </td>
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
