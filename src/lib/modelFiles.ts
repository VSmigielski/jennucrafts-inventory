import { supabase } from './supabase'

/** Photos, 3MF and STL files attached to a model. Bytes live in the private "model-files" bucket. */
export type ModelFile = {
  id: string
  product_id: string
  kind: FileKind
  file_name: string
  storage_path: string
  size_bytes: number
  created_at: string
}

export type FileKind = 'image' | '3mf' | 'stl'

const BUCKET = 'model-files'
export const MAX_FILE_BYTES = 50 * 1024 * 1024 // matches the bucket's limit
export const ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.stl,.3mf'

const EXT_KIND: Record<string, FileKind> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  gif: 'image',
  stl: 'stl',
  '3mf': '3mf',
}

export const extensionOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '')
export const kindOf = (name: string): FileKind | null => EXT_KIND[extensionOf(name)] ?? null

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export async function listModelFiles(): Promise<ModelFile[]> {
  const { data, error } = await supabase.from('model_files').select('*').order('created_at')
  if (error) throw new Error(error.message)
  return (data ?? []).map((f) => ({ ...f, size_bytes: Number(f.size_bytes) }))
}

/** Checks a file before upload; returns a message if it can't be uploaded. */
export function checkFile(file: File): string | null {
  if (!kindOf(file.name)) return `${file.name}: only photos (PNG, JPG, WEBP, GIF), 3MF and STL files can be added.`
  if (file.size > MAX_FILE_BYTES)
    return `${file.name} is ${formatBytes(file.size)}; the limit is ${formatBytes(MAX_FILE_BYTES)} per file.`
  return null
}

export async function uploadModelFile(productId: string, file: File): Promise<void> {
  const problem = checkFile(file)
  if (problem) throw new Error(problem)
  const kind = kindOf(file.name)!
  const id = crypto.randomUUID()
  const path = `${productId}/${id}.${extensionOf(file.name)}`

  const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, file, {
    contentType: file.type || 'application/octet-stream',
    upsert: false,
  })
  if (upErr) throw new Error(`${file.name}: ${upErr.message}`)

  const { error: rowErr } = await supabase.from('model_files').insert({
    id,
    product_id: productId,
    kind,
    file_name: file.name,
    storage_path: path,
    size_bytes: file.size,
  })
  if (rowErr) {
    // Don't leave an orphaned file in storage if the record couldn't be saved.
    await supabase.storage.from(BUCKET).remove([path])
    throw new Error(`${file.name}: ${rowErr.message}`)
  }
}

export async function deleteModelFiles(files: ModelFile[]): Promise<void> {
  if (!files.length) return
  const { error: stErr } = await supabase.storage.from(BUCKET).remove(files.map((f) => f.storage_path))
  if (stErr) throw new Error(stErr.message)
  const { error } = await supabase
    .from('model_files')
    .delete()
    .in(
      'id',
      files.map((f) => f.id),
    )
  if (error) throw new Error(error.message)
}

/** Short-lived links for showing photos (the bucket is private). */
export async function signedUrls(paths: string[], seconds = 3600): Promise<Record<string, string>> {
  if (!paths.length) return {}
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(paths, seconds)
  if (error) throw new Error(error.message)
  const out: Record<string, string> = {}
  for (const d of data ?? []) if (d.path && d.signedUrl) out[d.path] = d.signedUrl
  return out
}

/** Starts a download with the file's original name. */
export async function downloadModelFile(f: ModelFile): Promise<void> {
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(f.storage_path, 60, { download: f.file_name })
  if (error || !data) throw new Error(error?.message ?? 'Could not create a download link.')
  const a = document.createElement('a')
  a.href = data.signedUrl
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}
