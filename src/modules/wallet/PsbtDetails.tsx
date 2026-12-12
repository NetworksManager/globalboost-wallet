// What a transaction does, in plain language: amounts, fee, warnings, where existing
// inscriptions go, inscriptions it creates, and every input and output. Shared by the
// transaction editor and the Inscribe review (commit and reveals), so every transaction
// the wallet signs is explained the same way.
import { Gem, Lock, Sparkles } from 'lucide-react';
import { formatAmount, formatBytes, shortId, type Unit } from '../../lib/format';
import type { PsbtView } from '../../lib/types';
import { Amount, Callout, Chunked, Pill } from '../../ui';

type H = 'h2' | 'h3';

export function psbtStatus(view: PsbtView): string {
  return view.complete ? 'Ready to broadcast' : view.signed_inputs > 0 ? `Partly signed (${view.signed_inputs} of ${view.inputs.length} inputs)` : 'Not signed yet';
}

export function PsbtDetails({ view, unit, level = 2, idPrefix = 'tx', summaryTitle = 'Summary' }: { view: PsbtView; unit: Unit; level?: 2 | 3; idPrefix?: string; summaryTitle?: string }) {
  const Heading: H = level === 2 ? 'h2' : 'h3';
  const recipients = view.outputs.filter((o) => !o.mine);
  const id = (s: string) => `${idPrefix}-${s}`;
  return (
    <>
      <section className="card" aria-labelledby={id('sum-h')}>
        <div className="card-head">
          <Heading id={id('sum-h')}>{summaryTitle}</Heading>
          <Pill kind={view.complete ? 'ok' : 'warn'}>{psbtStatus(view)}</Pill>
        </div>
        <div className="grid grid-3">
          <div className="stat"><span className="stat-label">Sending</span><span className="stat-value">{formatAmount(view.sending_total, unit)}</span></div>
          <div className="stat"><span className="stat-label">Network fee</span><span className="stat-value">{view.fee != null ? formatAmount(view.fee, unit) : 'unknown'}</span><span className="small muted">{view.fee_rate ? `${view.fee_rate.toFixed(2)} boost/vB, ${view.vsize} vB` : ''}</span></div>
          <div className="stat"><span className="stat-label">Recipients</span><span className="stat-value">{recipients.length}</span><span className="small muted">{view.replaceable ? 'Fee can be raised later (RBF)' : 'Final, fee cannot be raised'}</span></div>
        </div>
      </section>

      {view.warnings.length > 0 && (
        <div className="stack" style={{ marginTop: '1.25rem' }} role="region" aria-label={`${summaryTitle}: warnings`}>
          {view.warnings.map((w, i) => (
            <Callout key={i} kind={w.level === 'info' ? 'info' : w.level} title={w.level === 'danger' ? 'Stop and check' : w.level === 'caution' ? 'Please check' : undefined}>
              <p>{w.message}</p>
            </Callout>
          ))}
        </div>
      )}

      {(view.new_inscriptions ?? []).length > 0 && (
        <section className="card" style={{ marginTop: '1.25rem' }} aria-labelledby={id('new-h')}>
          <Heading id={id('new-h')}><Sparkles aria-hidden="true" style={{ verticalAlign: '-4px', marginRight: 8 }} />Inscriptions this creates</Heading>
          <ul>
            {view.new_inscriptions.map((n, k) => (
              <li key={k}>
                {n.sealed ? <><Lock size={16} aria-hidden="true" /> A private note</> : <>{n.content_type ?? 'A delegate'}</>}{n.size ? `, ${formatBytes(n.size)}` : ''}, from input #{n.input}{' '}
                {n.to === 'fee' ? <strong style={{ color: 'var(--danger)' }}>is paid to the miner and lost</strong>
                  : n.to === 'unknown' ? <strong>cannot be traced (an input value is missing)</strong>
                  : <>goes to output #{n.output_index} {n.to_own_wallet ? '(this wallet)' : <strong>(another wallet)</strong>}</>}
                {n.parents.length > 0 && <>; child of <span className="mono">{shortId(n.parents[0], 6)}</span></>}
                {n.delegate && <>; shows <span className="mono">{shortId(n.delegate, 6)}</span></>}
                {!n.revealed && <span className="muted"> (revealed when signed)</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {view.inscription_flows.length > 0 && (
        <section className="card" style={{ marginTop: '1.25rem' }} aria-labelledby={id('flow-h')}>
          <Heading id={id('flow-h')}><Gem aria-hidden="true" style={{ verticalAlign: '-4px', marginRight: 8 }} />Where inscriptions go</Heading>
          <ul>
            {view.inscription_flows.map((f) => (
              <li key={f.inscription_id}>
                Inscription <span className="mono">{shortId(f.inscription_id, 6)}</span> from input #{f.from_input}{' '}
                {f.to === 'fee' ? <strong style={{ color: 'var(--danger)' }}>is paid to the miner and lost</strong> : <>goes to output #{f.output_index} {f.to_own_wallet ? '(stays in this wallet)' : <strong>(the recipient)</strong>}</>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid grid-2" style={{ marginTop: '1.25rem' }}>
        <section className="card" aria-labelledby={id('in-h')}>
          <Heading id={id('in-h')}>From: {view.inputs.length} input{view.inputs.length === 1 ? '' : 's'}</Heading>
          <ol className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {view.inputs.map((i, k) => (
              <li key={i.outpoint} className="card" style={{ padding: '1rem', boxShadow: 'none' }}>
                <div className="row">
                  <strong>#{k} {i.label ?? (i.mine ? 'Your coin' : 'Not from this wallet')}</strong>
                  <span className="spacer" />
                  {i.amount != null ? <Amount boosts={i.amount} unit={unit} /> : <span className="muted">value unknown</span>}
                </div>
                {i.address && <div className="small" style={{ marginTop: 4 }}><Chunked value={i.address} /></div>}
                <div className="row small" style={{ marginTop: 6, gap: '0.5rem' }}>
                  {i.signed ? <Pill kind="ok">Signed</Pill> : <Pill kind="warn">Needs signature</Pill>}
                  {i.inscriptions.length > 0 && <Pill kind="info" icon={<Gem aria-hidden="true" />}>Inscription</Pill>}
                </div>
              </li>
            ))}
          </ol>
        </section>
        <section className="card" aria-labelledby={id('out-h')}>
          <Heading id={id('out-h')}>To: {view.outputs.length} output{view.outputs.length === 1 ? '' : 's'}</Heading>
          <ol className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {view.outputs.map((o) => (
              <li key={o.index} className="card" style={{ padding: '1rem', boxShadow: 'none', borderColor: o.mine ? 'var(--border)' : 'var(--accent)' }}>
                <div className="row">
                  <strong>#{o.index} {o.change ? 'Change back to you' : o.mine ? 'To this wallet' : o.label ?? 'Recipient'}</strong>
                  <span className="spacer" />
                  <Amount boosts={o.amount} unit={unit} />
                </div>
                {o.address ? <div className="addr-box" style={{ marginTop: 6, fontSize: '1rem' }}><Chunked value={o.address} /></div> : <div className="small muted">{o.script_type}</div>}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}
