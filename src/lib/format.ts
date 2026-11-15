/** Format grams for display, e.g. 1234.5 -> "1,234.5". */
export const fmt = (g: number) => g.toLocaleString(undefined, { maximumFractionDigits: 2 })

const money = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EUR' })

/** Format euros, e.g. 1.5 -> "€1.50". */
export const eur = (v: number) => money.format(v)

/** Cost of grams at a price per kg. */
export const gramsCost = (grams: number, pricePerKg: number) => (grams * pricePerKg) / 1000

/**
 * Parse a slicer-style print time into minutes.
 * Accepts "1h25m", "1h 25m", "1:25", "25m", "2h", "85" (minutes) and "1d2h".
 * Returns null for an empty value and NaN when it can't be read.
 */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, '')
  if (!s) return null
  if (/^\d+$/.test(s)) return Number(s)
  const colon = s.match(/^(\d+):([0-5]?\d)$/)
  if (colon) return Number(colon[1]) * 60 + Number(colon[2])
  const m = s.match(/^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m(?:in)?)?(?:(\d+)s)?$/)
  if (!m || !(m[1] || m[2] || m[3] || m[4])) return NaN
  const total = Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) + Math.round(Number(m[4] ?? 0) / 60)
  return total
}

/** 85 -> "1 h 25 min", 1500 -> "1 d 1 h". */
export function formatDuration(minutes: number): string {
  const d = Math.floor(minutes / 1440)
  const h = Math.floor((minutes % 1440) / 60)
  const m = Math.round(minutes % 60)
  const parts = [d && `${d} d`, h && `${h} h`, m && `${m} min`].filter(Boolean)
  return parts.length ? parts.join(' ') : '0 min'
}

/** Minutes back to a short editable form, e.g. 85 -> "1h25m". */
export const durationInput = (minutes: number | null) =>
  minutes == null ? '' : `${Math.floor(minutes / 60) ? `${Math.floor(minutes / 60)}h` : ''}${minutes % 60 ? `${minutes % 60}m` : ''}`
