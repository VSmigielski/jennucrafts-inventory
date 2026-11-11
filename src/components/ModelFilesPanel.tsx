import { useRef, useState, type DragEvent } from 'react'
import {
  ACCEPT,
  checkFile,
  deleteModelFiles,
  downloadModelFile,
  formatBytes,
  uploadModelFile,
  type ModelFile,
} from '../lib/modelFiles'

type Props = {
  productId: string
  productName: string
  files: ModelFile[]
  urls: Record<string, string>
  onChanged: () => Promise<void>
}

const KIND_LABEL = { image: 'Photo', '3mf': '3MF', stl: 'STL' } as const

/** Photo, 3MF and STL files for one model: preview, upload, download, delete. */
export function ModelFilesPanel({ productId, productName, files, urls, onChanged }: Props) {
  const [uploading, setUploading] = useState<string[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [dragOver, setDragOver] = useState(false)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const images = files.filter((f) => f.kind === 'image')
  const others = files.filter((f) => f.kind !== 'image')
  const hero = images[0]

  async function addFiles(list: FileList | File[]) {
    const chosen = Array.from(list)
    if (!chosen.length) return
    const problems = chosen.map(checkFile).filter((m): m is string => Boolean(m))
    const ok = chosen.filter((f) => !checkFile(f))
    setErrors(problems)
    setUploading(ok.map((f) => f.name))
    // One at a time keeps it simple and gives a clear error per file.
    for (const f of ok) {
      try {
        await uploadModelFile(productId, f)
      } catch (err) {
        setErrors((e) => [...e, (err as Error).message])
      } finally {
        setUploading((u) => u.filter((n) => n !== f.name))
      }
    }
    if (inputRef.current) inputRef.current.value = ''
    await onChanged()
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    setDragOver(false)
    void addFiles(e.dataTransfer.files)
  }

  async function remove(f: ModelFile) {
    setBusyId(f.id)
    try {
      await deleteModelFiles([f])
      setConfirmId(null)
      await onChanged()
    } catch (err) {
      setErrors([(err as Error).message])
    } finally {
      setBusyId(null)
    }
  }

  async function download(f: ModelFile) {
    try {
      await downloadModelFile(f)
    } catch (err) {
      setErrors([(err as Error).message])
    }
  }

  return (
    <div className="files-panel">
      <div className="files-preview">
        {hero && urls[hero.storage_path] ? (
          <img src={urls[hero.storage_path]} alt={`${productName} photo`} />
        ) : (
          <div className="no-photo">No photo yet</div>
        )}
        {images.length > 1 && (
          <div className="thumb-strip">
            {images.slice(1).map((img) =>
              urls[img.storage_path] ? (
                <img key={img.id} src={urls[img.storage_path]} alt={img.file_name} />
              ) : null,
            )}
          </div>
        )}
      </div>

      <div className="files-side">
        {files.length > 0 ? (
          <ul className="file-list">
            {[...others, ...images].map((f) => (
              <li key={f.id}>
                <span className={`tag kind-${f.kind}`}>{KIND_LABEL[f.kind]}</span>
                <span className="file-name" title={f.file_name}>
                  {f.file_name}
                </span>
                <span className="muted small">{formatBytes(f.size_bytes)}</span>
                {confirmId === f.id ? (
                  <div className="row-buttons">
                    <button type="button" className="danger" onClick={() => void remove(f)} disabled={busyId === f.id}>
                      {busyId === f.id ? 'Deleting…' : 'Delete'}
                    </button>
                    <button type="button" className="ghost" onClick={() => setConfirmId(null)}>
                      Keep
                    </button>
                  </div>
                ) : (
                  <div className="row-buttons">
                    <button type="button" className="ghost" onClick={() => void download(f)}>
                      Download
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => setConfirmId(f.id)}
                      aria-label={`Delete ${f.file_name}`}
                    >
                      Delete
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">No files yet.</p>
        )}

        <div
          className={`drop-zone ${dragOver ? 'over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
        >
          <p>
            Drop a photo, 3MF or STL files here, or{' '}
            <button type="button" className="link" onClick={() => inputRef.current?.click()}>
              choose files
            </button>
          </p>
          <p className="muted small">PNG, JPG, WEBP, GIF, 3MF, STL · up to 50 MB each</p>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT}
            multiple
            hidden
            onChange={(e) => e.target.files && void addFiles(e.target.files)}
          />
        </div>

        {uploading.length > 0 && (
          <p className="note small" role="status">
            Uploading {uploading.join(', ')}…
          </p>
        )}
        {errors.map((m) => (
          <p key={m} className="note error small" role="alert">
            {m}
          </p>
        ))}
      </div>
    </div>
  )
}
