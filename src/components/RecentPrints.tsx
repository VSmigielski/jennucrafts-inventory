import type { PrintLog, SpoolStock } from '../lib/inventory'
import { fmt } from '../lib/format'

type Props = { prints: PrintLog[]; spools: SpoolStock[] }

export function RecentPrints({ prints, spools }: Props) {
  if (!prints.length) return <p className="muted">No prints recorded yet.</p>
  const byId = new Map(spools.map((s) => [s.id, s]))

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">Job</th>
            <th scope="col">Spool</th>
            <th scope="col">Result</th>
            <th scope="col" className="num">Used</th>
            <th scope="col" className="num">When</th>
          </tr>
        </thead>
        <tbody>
          {prints.map((p) => {
            const s = byId.get(p.spool_id)
            return (
              <tr key={p.id}>
                <td>{p.job_name}</td>
                <td className="muted">{s ? `${s.brand} ${s.color}` : '—'}</td>
                <td>
                  <span className={`tag ${p.outcome}`}>{p.outcome === 'printed' ? 'Printed' : 'Failed'}</span>
                </td>
                <td className="num">{fmt(p.grams_used)} g</td>
                <td className="num muted small">{new Date(p.created_at).toLocaleString()}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
