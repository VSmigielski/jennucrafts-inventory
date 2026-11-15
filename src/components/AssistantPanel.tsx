import { useEffect, useRef, useState, type FormEvent } from 'react'
import { approveProposal, askAssistant, type Proposal, type Turn } from '../lib/assistant'
import { eur, fmt, formatDuration } from '../lib/format'

type Props = { onReserved: () => Promise<void> }

type CardState = 'open' | 'approving' | 'approved' | 'dismissed'
type Entry =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string; proposals: Proposal[]; runId: string | null; cards: CardState[]; notes: (string | null)[] }
  | { kind: 'error'; text: string }

const EXAMPLES = ['Can I print three black card stands?', 'What could I print with my white filament?']

/** Ask in plain English; the assistant proposes, you approve. */
export function AssistantPanel({ onReserved }: Props) {
  const [entries, setEntries] = useState<Entry[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' })
  }, [entries, busy])

  // Text-only history for follow-ups like "make it 2".
  const history: Turn[] = entries.flatMap((e): Turn[] =>
    e.kind === 'user' ? [{ role: 'user', text: e.text }] : e.kind === 'assistant' ? [{ role: 'assistant', text: e.text }] : [],
  )

  async function ask(text: string) {
    const q = text.trim()
    if (!q || busy) return
    setInput('')
    setEntries((es) => [...es, { kind: 'user', text: q }])
    setBusy(true)
    try {
      const a = await askAssistant(q, history)
      setEntries((es) => [
        ...es,
        {
          kind: 'assistant',
          text: a.reply,
          proposals: a.proposals,
          runId: a.run_id,
          cards: a.proposals.map(() => 'open' as CardState),
          notes: a.proposals.map(() => null),
        },
      ])
    } catch (err) {
      setEntries((es) => [...es, { kind: 'error', text: (err as Error).message }])
    } finally {
      setBusy(false)
    }
  }

  function setCard(entryIdx: number, cardIdx: number, state: CardState, note: string | null = null) {
    setEntries((es) =>
      es.map((e, i) => {
        if (i !== entryIdx || e.kind !== 'assistant') return e
        const cards = [...e.cards]
        const notes = [...e.notes]
        cards[cardIdx] = state
        notes[cardIdx] = note
        return { ...e, cards, notes }
      }),
    )
  }

  async function approve(entryIdx: number, cardIdx: number, p: Proposal, runId: string | null) {
    setCard(entryIdx, cardIdx, 'approving')
    try {
      const r = await approveProposal(p, runId)
      setCard(
        entryIdx,
        cardIdx,
        'approved',
        `Reserved ${fmt(r.grams)} g for “${r.job_name}”${r.cost_paid !== null ? ` · filament cost ${eur(r.cost_paid)}` : ''}.`,
      )
      await onReserved()
    } catch (err) {
      // e.g. stock changed since the proposal: the database re-checks on approval.
      setCard(entryIdx, cardIdx, 'open', (err as Error).message)
      await onReserved()
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void ask(input)
  }

  return (
    <div className="assistant">
      {entries.length === 0 ? (
        <div className="assistant-empty">
          <p className="muted small">
            Ask in plain English. The assistant checks your models and spools and proposes a reservation; nothing is
            reserved until you approve it.
          </p>
          <div className="examples">
            {EXAMPLES.map((ex) => (
              <button key={ex} type="button" className="chip" onClick={() => void ask(ex)} disabled={busy}>
                {ex}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="chat" aria-live="polite">
          {entries.map((e, i) =>
            e.kind === 'user' ? (
              <p key={i} className="bubble user">
                {e.text}
              </p>
            ) : e.kind === 'error' ? (
              <p key={i} className="bubble error" role="alert">
                {e.text}
              </p>
            ) : (
              <div key={i} className="bubble assistant-msg">
                {e.text && <p>{e.text}</p>}
                {e.proposals.map((p, j) => (
                  <ProposalCard
                    key={`${p.model_id}-${j}`}
                    p={p}
                    state={e.cards[j]}
                    note={e.notes[j]}
                    onApprove={() => void approve(i, j, p, e.runId)}
                    onDismiss={() => setCard(i, j, 'dismissed')}
                  />
                ))}
              </div>
            ),
          )}
          {busy && <p className="bubble assistant-msg thinking">Checking models and stock…</p>}
          <div ref={endRef} />
        </div>
      )}

      <form className="ask" onSubmit={submit}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="e.g. Can I print three black card stands?"
          aria-label="Ask the assistant"
          maxLength={1000}
          disabled={busy}
        />
        <button type="submit" disabled={busy || !input.trim()}>
          {busy ? 'Thinking…' : 'Ask'}
        </button>
      </form>
    </div>
  )
}

function ProposalCard({
  p,
  state,
  note,
  onApprove,
  onDismiss,
}: {
  p: Proposal
  state: CardState
  note: string | null
  onApprove: () => void
  onDismiss: () => void
}) {
  if (state === 'dismissed') return <p className="muted small">Proposal dismissed.</p>
  const multi = p.parts.length > 1
  const multiPlate = p.plates.length > 1
  return (
    <div className={`proposal ${p.fits ? '' : 'short'} ${state === 'approved' ? 'done' : ''}`}>
      <div className="proposal-head">
        <strong>
          {p.quantity}× {p.model_name}
        </strong>
        {!multi && p.parts[0] && (
          <span className="muted">
            → {p.parts[0].brand} {p.parts[0].color}
          </span>
        )}
      </div>
      {p.parts.map((x) => (
        <div key={x.part_id} className="proposal-part">
          <p className="proposal-math">
            {multi && (
              <span className="calc-label">
                {multiPlate && x.plate ? `${x.plate} · ` : ''}
                {x.label} → {x.brand} {x.color}:{' '}
              </span>
            )}
            {p.quantity} × {fmt(x.grams_per_unit)} g = <strong>{fmt(x.grams_needed)} g</strong>
            <span className="muted">
              {' '}
              · {fmt(x.remaining_grams)} g remaining, {fmt(x.reserved_grams)} g reserved
            </span>
          </p>
          <p className={`proposal-result ${x.fits ? 'ok' : 'bad'}`}>
            {x.fits
              ? `${fmt(x.available_after)} g available after`
              : `Short by ${fmt(x.missing_grams)} g on this spool (${fmt(x.available_grams)} g available)`}
          </p>
        </div>
      ))}
      {p.print_minutes_total !== null && (
        <p className="proposal-cost">
          Print time <strong>{formatDuration(p.print_minutes_total)}</strong>
          {p.quantity > 1 && p.print_minutes_per_unit !== null && (
            <span className="muted"> · {formatDuration(p.print_minutes_per_unit)} each</span>
          )}
          {multiPlate && (
            <span className="muted">
              {' '}
              ({p.plates.map((pl) => `${pl.name} ${pl.print_minutes ? formatDuration(pl.print_minutes) : '?'}`).join(' + ')})
            </span>
          )}
        </p>
      )}
      <p className="proposal-cost">
        {p.cost_paid !== null ? (
          <>
            Filament cost (COGS) <strong>{eur(p.cost_paid)}</strong>
            {p.quantity > 1 && <span className="muted"> · {eur(p.cost_paid / p.quantity)} each</span>}
          </>
        ) : (
          <span className="muted">Filament cost unknown — add a paid price to the spool.</span>
        )}
      </p>
      {state === 'approved' ? (
        <p className="note ok">✓ {note}</p>
      ) : (
        <>
          {note && (
            <p className="note error" role="alert">
              {note}
            </p>
          )}
          {p.fits && (
            <div className="row-buttons start">
              <button type="button" onClick={onApprove} disabled={state === 'approving'}>
                {state === 'approving' ? 'Reserving…' : 'Approve'}
              </button>
              <button type="button" className="ghost" onClick={onDismiss} disabled={state === 'approving'}>
                Cancel
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
