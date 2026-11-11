/** Format grams for display, e.g. 1234.5 -> "1,234.5". */
export const fmt = (g: number) => g.toLocaleString(undefined, { maximumFractionDigits: 2 })
