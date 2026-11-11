import { useCallback, useEffect, useState } from 'react'
import { AddSpoolForm } from './AddSpoolForm'
import { ReserveForm } from './ReserveForm'
import { SpoolTable } from './SpoolTable'
import { ReservationList } from './ReservationList'
import { listReservations, listStock, type Reservation, type SpoolStock } from '../lib/inventory'
import { fmt } from '../lib/format'

type Props = { email: string; onSignOut: () => void }

export function Inventory({ email, onSignOut }: Props) {
  const [spools, setSpools] = useState<SpoolStock[]>([])
  const [reservations, setReservations] = useState<Reservation[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const [stock, active] = await Promise.all([listStock(), listReservations()])
      setSpools(stock)
      setReservations(active)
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

  const totals = spools.reduce(
    (t, s) => ({
      remaining: t.remaining + s.remaining_grams,
      reserved: t.reserved + s.reserved_grams,
      available: t.available + s.available_grams,
    }),
    { remaining: 0, reserved: 0, available: 0 },
  )

  return (
    <div className="page">
      <div className="account-bar">
        <span className="muted small">{email}</span>
        <button type="button" className="ghost" onClick={onSignOut}>
          Sign out
        </button>
      </div>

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

      <main className="grid">
        <section className="panel">
          <h2>Add a spool</h2>
          <AddSpoolForm onAdded={refresh} />
        </section>

        <section className="panel">
          <h2>Reserve for a print</h2>
          <ReserveForm spools={spools} onReserved={refresh} />
        </section>

        <section className="panel wide">
          <div className="panel-head">
            <h2>Spools</h2>
            <button type="button" className="ghost" onClick={() => void refresh()}>
              Refresh
            </button>
          </div>
          <SpoolTable spools={spools} loading={loading} onChanged={refresh} />
        </section>

        <section className="panel wide">
          <h2>Active reservations</h2>
          <ReservationList reservations={reservations} spools={spools} />
        </section>
      </main>
    </div>
  )
}
