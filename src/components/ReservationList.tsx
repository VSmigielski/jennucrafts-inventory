import type { Reservation, SpoolStock } from '../lib/inventory'
import { fmt } from '../lib/format'

type Props = { reservations: Reservation[]; spools: SpoolStock[] }

export function ReservationList({ reservations, spools }: Props) {
  if (!reservations.length) return <p className="muted">Nothing reserved yet.</p>
  const byId = new Map(spools.map((s) => [s.id, s]))

  return (
    <ul className="reservations">
      {reservations.map((r) => {
        const s = byId.get(r.spool_id)
        return (
          <li key={r.id}>
            <span className="job">{r.job_name}</span>
            <span className="muted">{s ? `${s.brand} ${s.color}` : 'Unknown spool'}</span>
            <span className="num strong">{fmt(r.grams)} g</span>
            <time className="muted" dateTime={r.created_at}>
              {new Date(r.created_at).toLocaleString()}
            </time>
          </li>
        )
      })}
    </ul>
  )
}
