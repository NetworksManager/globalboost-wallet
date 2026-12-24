// "List for sale": sign an Ordpool GlobalBoost marketplace offer without a console.
// Paste, check what is being sold and for how much, sign, copy the result back. All the
// checks that matter are made again by the backend (commands/market.rs) before signing.
import { useState } from 'react';
import { ArrowRight, PenLine } from 'lucide-react';
import { useApp, withUnlock } from '../../lib/appstate';
import { api } from '../../lib/api';
import { formatAmount, shortId } from '../../lib/format';
import type { SellOffer } from '../../lib/types';
import { Button, Callout, Chunked, CopyButton, Field, Pill } from '../../ui';
import { InscriptionContent } from './Viewer';

export function SellTab({ inscriptionId }: { inscriptionId?: string }) {
  const { settings, unit, requestUnlock } = useApp();
  const [text, setText] = useState('');
  const [offer, setOffer] = useState<SellOffer | null>(null);
  const [external, setExternal] = useState(false);
  const [signed, setSigned] = useState<string | null>(null);
  const [busy, setBusy] = useState<'review' | 'sign' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const server = (settings?.ordinals.server_url ?? 'https://ordpool.globalboost.ai').replace(/\/+$/, '');
  const sellPage = `${server}/market/sell${inscriptionId ? `?inscription=${inscriptionId}` : ''}`;

  const reset = () => { setOffer(null); setSigned(null); setExternal(false); setErr(null); };
  const run = async (what: 'review' | 'sign', fn: () => Promise<void>) => {
    setBusy(what);
    setErr(null);
    try { await fn(); } catch (e) { setErr((e as { message: string }).message); } finally { setBusy(null); }
  };

  return (
    <div className="stack">
      <section className="card stack" aria-labelledby="sell-h">
        <h2 id="sell-h">List an inscription for sale</h2>
        <ol>
          <li>Open the marketplace's sell page, enter the inscription, your price and the address to be paid at.</li>
          <li>Paste what it gives you below: the PSBT, or the whole <span className="mono">walletprocesspsbt</span> command.</li>
          <li>Check it, sign it, and paste the signed offer back into the marketplace.</li>
        </ol>
        <div className="row"><span className="mono small" style={{ wordBreak: 'break-all' }}>{sellPage}</span><CopyButton size="sm" text={sellPage} label="Copy sell page link" /></div>
        <Field label="Offer from the marketplace" htmlFor="sell-in">
          <textarea id="sell-in" className="textarea mono" value={text} spellCheck={false} onChange={(e) => { setText(e.target.value); reset(); }} />
        </Field>
        <div className="btn-row">
          <Button variant="primary" icon={<ArrowRight aria-hidden="true" />} busy={busy === 'review'} disabled={!text.trim()} onClick={() => run('review', async () => { reset(); setOffer(await api.marketReviewOffer(text)); })}>Review offer</Button>
        </div>
      </section>

      {err && <Callout kind="danger" role="alert"><p>{err}</p></Callout>}

      {offer && (
        <section className="card stack" aria-labelledby="offer-h">
          <h2 id="offer-h">What you are selling</h2>
          <div className="grid grid-2">
            <div className="stack">
              {offer.inscriptions.map((c) => (
                <div key={c.id} className="row" style={{ alignItems: 'start' }}>
                  <div className="ins-thumb" style={{ width: 120, borderRadius: 12, border: '1px solid var(--border)' }}>
                    <InscriptionContent id={c.id} kind={c.kind} number={c.number} contentType={c.contentType} contentLength={c.contentLength} compact />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong>{c.local ? 'New inscription' : `Inscription #${c.number.toLocaleString()}`}</strong>
                    <div className="small muted">{c.contentType}</div>
                    <div className="mono small" style={{ wordBreak: 'break-all' }}>{c.id}</div>
                  </div>
                </div>
              ))}
              {offer.inscriptions.length > 1 && <Callout kind="caution"><p>This coin holds {offer.inscriptions.length} inscriptions. All of them are sold together.</p></Callout>}
            </div>
            <dl className="kv">
              <dt>You are paid</dt><dd><strong>{formatAmount(offer.price, unit)}</strong></dd>
              <dt>Receive address</dt><dd><Chunked value={offer.payout_address} /> {offer.payout_mine ? <Pill kind="ok">This wallet</Pill> : <Pill kind="warn">Not this wallet</Pill>}</dd>
              <dt>Goes to the buyer too</dt><dd>{formatAmount(offer.coin_value, unit)} on the same coin</dd>
              <dt>Coin</dt><dd className="mono small">{shortId(offer.outpoint.split(':')[0], 8)}:{offer.outpoint.split(':')[1]}</dd>
              <dt>Signature</dt><dd className="mono small">SINGLE|ANYONECANPAY</dd>
            </dl>
          </div>
          <Callout kind="caution" title="A signed offer stays valid">
            <p>Anyone who has it can buy at this price until you move the inscription to another output. Delisting it on the website does not cancel it.</p>
          </Callout>
          {!offer.payout_mine && (
            <label className="check">
              <input type="checkbox" checked={external} onChange={(e) => setExternal(e.target.checked)} />
              <span><strong>The payment goes to an address outside this wallet.</strong> I entered that address myself and want to be paid there.</span>
            </label>
          )}
          {!signed && (
            <div className="btn-row">
              <Button variant="primary" size="lg" icon={<PenLine aria-hidden="true" />} busy={busy === 'sign'} disabled={!offer.payout_mine && !external} onClick={() => run('sign', async () => {
                const r = await withUnlock({ requestUnlock }, () => api.marketSignOffer(offer.psbt, external));
                setSigned(r.psbt);
              })}>Sign offer</Button>
            </div>
          )}
          {signed && (
            <>
              <Callout kind="success" title="Signed" role="status"><p>Copy this and paste it into "Paste the signed offer" on the marketplace. Nothing has been broadcast.</p></Callout>
              <Field label="Signed offer (PSBT)" htmlFor="sell-out">
                <textarea id="sell-out" className="textarea mono" readOnly value={signed} />
              </Field>
              <div className="btn-row"><CopyButton text={signed} label="Copy signed offer" /></div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
