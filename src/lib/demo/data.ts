// Sample data for the public demo (/demo). Prices and models are made up.

const now = Date.now()
const ago = (hours: number) => new Date(now - hours * 3600_000).toISOString()

type Spool = {
  id: string
  brand: string
  color: string
  remaining_grams: number
  regular_price_per_kg: number | null
  paid_price_per_kg: number | null
  created_at: string
}

const spool = (n: number, color: string, grams: number, regular: number | null, paid: number | null): Spool => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  brand: 'Elegoo',
  color,
  remaining_grams: grams,
  regular_price_per_kg: regular,
  paid_price_per_kg: paid,
  created_at: ago(500 - n),
})

export const SPOOLS: Spool[] = [
  spool(1, 'Black', 9000, 19.99, 14.25),
  spool(2, 'White', 4000, 19.99, 15.99),
  spool(3, 'Pink', 3000, 19.99, 13.5),
  spool(4, 'Orange', 3000, 19.99, 13.5),
  spool(5, 'Sky Blue', 2000, 19.99, 12.99),
  spool(6, 'Purple', 2000, 19.99, 14),
  spool(7, 'Matte Mint Green', 1000, 21.99, 16.5),
  spool(8, 'Silk Blue Magenta', 1000, 24.99, 19.5),
  spool(9, 'Silk Black Purple', 1000, 24.99, 19.5),
  spool(10, 'Silk Red Green', 1000, 24.99, 19.5),
  spool(11, 'Neon Green', 1000, 19.99, 13.99),
  spool(12, 'Translucent Pink', 1000, 21.99, 17),
  spool(13, 'Sea Green', 1000, 19.99, 13.99),
  spool(14, 'Yellow', 1000, 19.99, 12.99),
  spool(15, 'Space Grey', 1000, 19.99, null),
]

const S = (n: number) => SPOOLS[n - 1].id

export const PRODUCTS = [
  { id: 'demo-p-card', name: 'Card stand', notes: '0.2 mm, 15% infill', created_at: ago(300) },
  { id: 'demo-p-swan', name: 'Swan ornament', notes: null, created_at: ago(280) },
  { id: 'demo-p-lamp', name: 'Lamp', notes: 'Base and shade print separately', created_at: ago(260) },
  { id: 'demo-p-key', name: 'Keychain J', notes: null, created_at: ago(240) },
  { id: 'demo-p-holder', name: 'Business card holder', notes: null, created_at: ago(220) },
]

export const PLATES = [
  { id: 'demo-pl-card', product_id: 'demo-p-card', name: 'Plate 1', print_minutes: 85, position: 0, created_at: ago(300) },
  { id: 'demo-pl-swan', product_id: 'demo-p-swan', name: 'Plate 1', print_minutes: 52, position: 0, created_at: ago(280) },
  { id: 'demo-pl-lamp1', product_id: 'demo-p-lamp', name: 'Base plate', print_minutes: 180, position: 0, created_at: ago(260) },
  { id: 'demo-pl-lamp2', product_id: 'demo-p-lamp', name: 'Shade plate', print_minutes: 300, position: 1, created_at: ago(259) },
  { id: 'demo-pl-key', product_id: 'demo-p-key', name: 'Plate 1', print_minutes: 14, position: 0, created_at: ago(240) },
  { id: 'demo-pl-holder', product_id: 'demo-p-holder', name: 'Plate 1', print_minutes: 95, position: 0, created_at: ago(220) },
]

export const PARTS = [
  { id: 'demo-mp-card-body', product_id: 'demo-p-card', plate_id: 'demo-pl-card', label: 'Body', grams: 32, default_spool_id: S(1), position: 0, created_at: ago(300) },
  { id: 'demo-mp-card-acc', product_id: 'demo-p-card', plate_id: 'demo-pl-card', label: 'Accent', grams: 8, default_spool_id: S(2), position: 1, created_at: ago(299) },
  { id: 'demo-mp-swan', product_id: 'demo-p-swan', plate_id: 'demo-pl-swan', label: 'Main', grams: 18.5, default_spool_id: S(2), position: 0, created_at: ago(280) },
  { id: 'demo-mp-lamp-base', product_id: 'demo-p-lamp', plate_id: 'demo-pl-lamp1', label: 'Base', grams: 80, default_spool_id: S(1), position: 0, created_at: ago(260) },
  { id: 'demo-mp-lamp-shade', product_id: 'demo-p-lamp', plate_id: 'demo-pl-lamp2', label: 'Shade', grams: 120, default_spool_id: S(12), position: 1, created_at: ago(259) },
  { id: 'demo-mp-key', product_id: 'demo-p-key', plate_id: 'demo-pl-key', label: 'Main', grams: 4.2, default_spool_id: S(3), position: 0, created_at: ago(240) },
  { id: 'demo-mp-holder', product_id: 'demo-p-holder', plate_id: 'demo-pl-holder', label: 'Main', grams: 41, default_spool_id: null, position: 0, created_at: ago(220) },
]

export const RESERVATIONS = [
  {
    id: 'demo-r-1', spool_id: S(5), job_name: '2× Swan ornament', grams: 37, status: 'reserved',
    product_id: 'demo-p-swan', quantity: 2, part_id: 'demo-mp-swan', group_id: 'demo-g-1', cost_paid: 0.48,
    created_at: ago(5), closed_at: null,
  },
  {
    id: 'demo-r-2', spool_id: S(11), job_name: 'Custom name tag', grams: 22, status: 'reserved',
    product_id: null, quantity: null, part_id: null, group_id: null, cost_paid: null,
    created_at: ago(3), closed_at: null,
  },
]

export const PRINT_LOGS = [
  { id: 'demo-l-1', reservation_id: 'demo-r-0', spool_id: S(1), job_name: '3× Card stand (Body)', outcome: 'printed', grams_used: 97, created_at: ago(30) },
  { id: 'demo-l-2', reservation_id: 'demo-r-0', spool_id: S(2), job_name: '3× Card stand (Accent)', outcome: 'printed', grams_used: 24, created_at: ago(30) },
  { id: 'demo-l-3', reservation_id: 'demo-r-x', spool_id: S(3), job_name: '10× Keychain J', outcome: 'failed', grams_used: 12, created_at: ago(20) },
]
