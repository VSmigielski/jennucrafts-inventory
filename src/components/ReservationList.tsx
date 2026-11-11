import { useState, type FormEvent } from 'react'
import { cancelReservation, recordPrint, type Reservation, type SpoolStock } from '../lib/inventory'
import { fmt } from '../lib/format'

type Props = { reservations: Reservation[]; spools: SpoolStock[]; onChanged: () => Promise<void> }

export function ReservationList({ reservations, spools, onChanged }: Props) {
  if (!reservations.length) return <p className="muted">Nothing reserved right now.</p>
  const byId = new Map(spools.map((s) => [s.id, s]))

  return (
    <ul className="reservations">
      {reservations.map((r) => (
        <ReservationItem key={r.id} reservation={r} spool={byId.get(r.spool_id)} onChanged={onChanged} />
      ))}
    </ul>
  )
}

type Mode = 'idle' | 'printed' | 'failed' | 'cancel'

function ReservationItem({
  reservation: r,
  spool,
  onChanged,
}: {
  reservation: Reservation
  spool: SpoolStock | undefined
  onChanged: () => Promise<void>
}) {
  const [mode, setMode] = useState<Mode>('idle')
  const [grams, setGrams] = useState(String(r.grams))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function open(next: Mode) {
    setMode(next)
    setError(null)
    // Printed defaults to the reserved grams; a failed attempt usually used less.
    setGrams(next === 'printed' ? String(r.grams) : '')
  }

  async function submitUsage(e: FormEvent) {
    e.preventDefault()
    const used = Number(grams)
    if (grams.trim() === '' || !Number.isFinite(used) || used < 0) return setError('Enter the grams used (0 or more).')
    setBusy(true)
    setError(null)
    try {
      await recordPrint(r.id, used, mode === 'failed' ? 'failed' : 'printed')
      setMode('idle')
      await onChanged()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    setBusy(true)
    setError(null)
    try {
      await cancelReservation(r.id)
      await onChanged()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <li className={mode === 'idle' ? '' : 'active'}>
      <div className="res-main">
        <span className="job">{r.job_name}</span>
        <span className="muted">{spool ? `${spool.brand} ${spool.color}` : 'Unknown spool'}</span>
        <span className="num strong">{fmt(r.grams)} g</span>
        <time className="muted small" dateTime={r.created_at}>
          {new Date(r.created_at).toLocaleString()}
        </time>
        {mode === 'idle' && (
          <div className="row-buttons">
            <button type="button" className="ghost" onClick={() => open('printed')}>
              Printed
            </button>
            <button type="button" className="ghost" onClick={() => open('failed')}>
              Failed
            </button>
            <button type="button" className="ghost" onClick={() => open('cancel')}>
              Cancel
            </button>
          </div>
        )}
      </div>

      {(mode === 'printed' || mode === 'failed') && (
        <form className="res-action" onSubmit={submitUsage}>
          <label>
            {mode === 'printed' ? 'Grams actually used' : 'Grams used by the failed attempt'}
            <input
              type="number"
              inputMode="decimal"
              min={0}
              step="0.01"
              value={grams}
              onChange={(e) => setGrams(e.target.value)}
              autoFocus
            />
          </label>
          <p className="muted small">
            {mode === 'printed'
              ? 'Deducted from the spool; the reservation closes.'
              : 'Deducted from the spool; the reservation stays open for a reprint.'}
          </p>
          <div className="row-buttons">
            <button type="submit" disabled={busy}>
              {busy ? 'Saving…' : mode === 'printed' ? 'Record print' : 'Record failed attempt'}
            </button>
            <button type="button" className="ghost" onClick={() => setMode('idle')} disabled={busy}>
              Back
            </button>
          </div>
        </form>
      )}

      {mode === 'cancel' && (
        <div className="res-action">
          <p className="small">
            Cancel this reservation? {fmt(r.grams)} g becomes available again; nothing is deducted.
          </p>
          <div className="row-buttons">
            <button type="button" className="danger" onClick={() => void cancel()} disabled={busy}>
              {busy ? 'Cancelling…' : 'Cancel reservation'}
            </button>
            <button type="button" className="ghost" onClick={() => setMode('idle')} disabled={busy}>
              Keep it
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="note error" role="alert">
          {error}
        </p>
      )}
    </li>
  )
}
