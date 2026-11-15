import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { AddSpoolForm } from './AddSpoolForm'
import { ReserveForm } from './ReserveForm'
import { SpoolTable } from './SpoolTable'
import { ReservationList } from './ReservationList'
import { RecentPrints } from './RecentPrints'
import { ProductsPanel } from './ProductsPanel'
import { AssistantPanel } from './AssistantPanel'
import {
  listModelCosts,
  listModelParts,
  listModelPlates,
  listProducts,
  listRecentPrints,
  listReservations,
  listStock,
  type ModelCost,
  type ModelPart,
  type ModelPlate,
  type PrintLog,
  type Product,
  type Reservation,
  type SpoolStock,
} from '../lib/inventory'
import { fmt } from '../lib/format'
import { isDemo } from '../lib/supabase'

type Props = { email: string; onSignOut: () => void }

const TABS = [
  { id: 'reservations', label: 'Reservations' },
  { id: 'spools', label: 'Spools' },
  { id: 'models', label: 'Models' },
] as const
type TabId = (typeof TABS)[number]['id']

// The tab lives in the URL (#spools etc.) so a refresh keeps you where you were.
const tabFromHash = (): TabId => {
  const h = window.location.hash.slice(1)
  return TABS.some((t) => t.id === h) ? (h as TabId) : 'reservations'
}

export function Inventory({ email, onSignOut }: Props) {
  const [spools, setSpools] = useState<SpoolStock[]>([])
  const [reservations, setReservations] = useState<Reservation[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [prints, setPrints] = useState<PrintLog[]>([])
  const [parts, setParts] = useState<ModelPart[]>([])
  const [plates, setPlates] = useState<ModelPlate[]>([])
  const [costs, setCosts] = useState<ModelCost[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [tab, setTab] = useState<TabId>(tabFromHash)
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const refresh = useCallback(async () => {
    try {
      const [stock, active, models, recent, modelParts, modelCosts, modelPlates] = await Promise.all([
        listStock(),
        listReservations(),
        listProducts(),
        listRecentPrints(),
        listModelParts(),
        listModelCosts(),
        listModelPlates(),
      ])
      setSpools(stock)
      setReservations(active)
      setProducts(models)
      setPrints(recent)
      setParts(modelParts)
      setCosts(modelCosts)
      setPlates(modelPlates)
      setLoadError(null)
    } catch (e) {
      setLoadError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const onHash = () => setTab(tabFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const selectTab = (id: TabId, focus = false) => {
    setTab(id)
    history.replaceState(null, '', `#${id}`)
    if (focus) tabRefs.current[id]?.focus()
  }

  // Arrow keys move between tabs (standard tablist behaviour).
  const onTabKey = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab)
    if (e.key === 'ArrowRight') selectTab(TABS[(i + 1) % TABS.length].id, true)
    else if (e.key === 'ArrowLeft') selectTab(TABS[(i - 1 + TABS.length) % TABS.length].id, true)
    else return
    e.preventDefault()
  }

  const totals = spools.reduce(
    (t, s) => ({
      remaining: t.remaining + s.remaining_grams,
      reserved: t.reserved + s.reserved_grams,
      available: t.available + s.available_grams,
    }),
    { remaining: 0, reserved: 0, available: 0 },
  )

  const counts: Record<TabId, number> = {
    reservations: reservations.length,
    spools: spools.length,
    models: products.length,
  }

  return (
    <div className="page">
      {isDemo ? (
        <div className="demo-banner" role="note">
          <strong>Demo with sample data.</strong> Try anything: changes stay in your browser and reset on refresh. The
          assistant is simulated here; the real app uses Claude with read-only tools.{' '}
          <a href="https://github.com/VSmigielski/jennucrafts-inventory" target="_blank" rel="noreferrer">
            Source on GitHub
          </a>
        </div>
      ) : (
        <div className="account-bar">
          <span className="muted small">{email}</span>
          <button type="button" className="ghost" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      )}

      <header className="masthead">
        <img src="/logo.svg" alt="JennuCrafts" className="logo" />
        <div>
          <h1>JennuCrafts Inventory</h1>
          <p className="tagline">PLA stock and filament reservations</p>
        </div>
        <dl className="totals" aria-label="Totals across all spools">
          <div>
            <dt>Remaining</dt>
            <dd>{fmt(totals.remaining)} g</dd>
          </div>
          <div>
            <dt>Reserved</dt>
            <dd>{fmt(totals.reserved)} g</dd>
          </div>
          <div>
            <dt>Available</dt>
            <dd className="accent">{fmt(totals.available)} g</dd>
          </div>
        </dl>
      </header>

      {loadError && (
        <div className="banner error" role="alert">
          {loadError}
        </div>
      )}

      <div className="tabs" role="tablist" aria-label="Inventory sections" onKeyDown={onTabKey}>
        {TABS.map((t) => (
          <button
            key={t.id}
            ref={(el) => {
              tabRefs.current[t.id] = el
            }}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            tabIndex={tab === t.id ? 0 : -1}
            className="tab"
            onClick={() => selectTab(t.id)}
          >
            {t.label}
            {!loading && <span className="count">{counts[t.id]}</span>}
          </button>
        ))}
        <button type="button" className="ghost refresh" onClick={() => void refresh()}>
          Refresh
        </button>
      </div>

      {tab === 'reservations' && (
        <main className="grid" role="tabpanel" id="panel-reservations" aria-labelledby="tab-reservations">
          <section className="panel wide assistant-panel">
            <h2>Assistant</h2>
            <AssistantPanel onReserved={refresh} />
          </section>
          <section className="panel">
            <h2>Reserve for a print</h2>
            <ReserveForm
              spools={spools}
              products={products}
              parts={parts}
              plates={plates}
              onReserved={refresh}
              onAddModel={() => selectTab('models')}
            />
          </section>
          <section className="panel">
            <h2>Active reservations</h2>
            <ReservationList reservations={reservations} spools={spools} onChanged={refresh} />
          </section>
          <section className="panel wide">
            <h2>Recent prints</h2>
            <RecentPrints prints={prints} spools={spools} />
          </section>
        </main>
      )}

      {tab === 'spools' && (
        <main className="grid" role="tabpanel" id="panel-spools" aria-labelledby="tab-spools">
          <section className="panel">
            <h2>Add a spool</h2>
            <AddSpoolForm onAdded={refresh} />
          </section>
          <section className="panel spool-help">
            <h2>How stock works</h2>
            <p className="muted small">
              Each brand + color is one total. Adding the same brand and color again adds to it.
              <br />
              <strong>Reserved</strong> is set aside for open print jobs; <strong>available</strong> is what’s left to
              promise. Grams are only deducted when you record a print as printed or failed.
              <br />
              <strong>Prices</strong> are per kg: the regular (list) price and what you actually paid. Restocking a color
              averages both by weight, and the paid price is what model COGS are based on.
            </p>
          </section>
          <section className="panel wide">
            <h2>Spools</h2>
            <SpoolTable spools={spools} loading={loading} onChanged={refresh} />
          </section>
        </main>
      )}

      {tab === 'models' && (
        <main className="grid" role="tabpanel" id="panel-models" aria-labelledby="tab-models">
          <section className="panel wide">
            <h2>Models</h2>
            <p className="muted small panel-intro">
              The things you print, with the grams per print from Elegoo Slicer. Pick one when reserving and the grams
              are worked out for you.
            </p>
            <ProductsPanel
              products={products}
              spools={spools}
              parts={parts}
              plates={plates}
              costs={costs}
              onChanged={refresh}
            />
          </section>
        </main>
      )}
    </div>
  )
}
