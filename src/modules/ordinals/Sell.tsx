// "List for sale": sign an Ordpool GlobalBoost marketplace offer without a console.
// Paste, check what is being sold and for how much, sign, copy the result back. All the
// checks that matter are made again by the backend (commands/market.rs) before signing.
import { useState } from 'react';
import { ArrowRight, PenLine } from 'lucide-react';
import { useApp, withUnlock } from '../../lib/appstate';
import { api } from '../../lib/api';
import { formatAmount, shortId } from '../../lib/format';
import { SEALED_CONTENT_TYPE, type InscriptionCard, type SellOffer } from '../../lib/types';
import { Button, Callout, Chunked, CopyButton, Field, Pill } from '../../ui';
import { InscriptionContent } from './Viewer';

export function useMarketUrl(path: string): string {
  const { settings } = useApp();
  return (settings?.ordinals.server_url ?? 'https://ordpool.globalboost.ai').replace(/\/+$/, '') + path;
}

/** Inscriptions the way both sides of a sale show them: picture, number, type and full id. */
export function SaleItems({ cards }: { cards: InscriptionCard[] }) {
  return (
    <div className="stack">
      {cards.map((c) => (
        <div key={c.id} className="row" style={{ alignItems: 'start', flexWrap: 'nowrap' }}>
          <div className="ins-thumb" style={{ width: 120, flex: 'none', borderRadius: 12, border: '1px solid var(--border)' }}>
            <InscriptionContent id={c.id} kind={c.kind} number={c.number} contentType={c.contentType} contentLength={c.contentLength} compact />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <strong>{c.local ? 'New inscription' : `Inscription #${c.number.toLocaleString()}`}</strong>
            <div className="small muted">{c.contentType}</div>
            <div className="mono small" style={{ wordBreak: 'break-all' }}>{c.id}</div>
          </div>
        </div>
      ))}
      {cards.length > 1 && <Callout kind="caution"><p>This coin holds {cards.length} inscriptions. All of them are sold together.</p></Callout>}
    </div>
  );
}

export function SellTab({ inscriptionId, text: given, mine = [] }: { inscriptionId?: string; text?: string; mine?: InscriptionCard[] }) {
  const { unit, requestUnlock } = useApp();
  const [picked, setPicked] = useState(inscriptionId ?? '');
  const [text, setText] = useState(given ?? '');
  const [offer, setOffer] = useState<SellOffer | null>(null);
  const [external, setExternal] = useState(false);
  const [signed, setSigned] = useState<string | null>(null);
  const [busy, setBusy] = useState<'review' | 'sign' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const sellPage = useMarketUrl(`/market/sell${picked ? `?inscription=${picked}` : ''}`);
  // Private notes are for their recipients, so they are not offered here.
  const sellable = mine.filter((c) => c.location && c.contentType !== SEALED_CONTENT_TYPE);
  const card = mine.find((c) => c.id === picked);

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
        {(sellable.length > 0 || card) && (
          <Field label="Inscription to sell" htmlFor="sell-pick">
            <select id="sell-pick" className="input" value={picked} onChange={(e) => { setPicked(e.target.value); reset(); }}>
              <option value="">Choose one</option>
              {sellable.map((c) => <option key={c.id} value={c.id}>{c.local ? 'New' : `#${c.number.toLocaleString()}`} {c.contentType ?? c.kind} ({shortId(c.id, 6)})</option>)}
            </select>
          </Field>
        )}
        {card && <SaleItems cards={[card]} />}
        {card?.local && <Callout kind="caution"><p>The marketplace does not know this inscription yet. Wait until it has been mined and has a number, then list it.</p></Callout>}
        <ol className="how">
          <li><strong>Open the marketplace's sell page.</strong> {picked ? 'This link already has your inscription filled in.' : 'Enter your inscription there.'} Type your price and the address to be paid at, then choose <em>Prepare the offer</em>.
            <div className="row" style={{ marginTop: 6 }}><span className="mono small" style={{ wordBreak: 'break-all' }}>{sellPage}</span><CopyButton size="sm" text={sellPage} label="Copy sell page link" /></div>
          </li>
          <li><strong>Copy the command it shows</strong> (it starts with <span className="mono">walletprocesspsbt</span>) and paste it below. You do not need a console.</li>
          <li><strong>Review and sign here.</strong></li>
          <li><strong>Copy the signed offer</strong> and paste it back into the marketplace under <em>Paste the signed offer</em>, then choose <em>List it</em>.</li>
        </ol>
        <Field label="Offer from the marketplace" htmlFor="sell-in" hint="The whole command, or only the PSBT (starts with cHNidP8).">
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
          {picked && !offer.inscriptions.some((c) => c.id === picked) && (
            <Callout kind="danger" title="Not the inscription you picked"><p>This offer sells a different one of your inscriptions. Check it below, or prepare the offer again.</p></Callout>
          )}
          <div className="grid grid-2">
            <SaleItems cards={offer.inscriptions} />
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
              <Callout kind="success" title="Signed" role="status"><p>Copy this, paste it into <em>Paste the signed offer</em> on the marketplace and choose <em>List it</em>. Nothing has been broadcast.</p></Callout>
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
