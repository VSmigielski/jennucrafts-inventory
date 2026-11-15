/** Format grams for display, e.g. 1234.5 -> "1,234.5". */
export const fmt = (g: number) => g.toLocaleString(undefined, { maximumFractionDigits: 2 })

const money = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EUR' })

/** Format euros, e.g. 1.5 -> "€1.50". */
export const eur = (v: number) => money.format(v)

/** Cost of grams at a price per kg. */
export const gramsCost = (grams: number, pricePerKg: number) => (grams * pricePerKg) / 1000
