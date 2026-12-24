// "Buy": sign a purchase the Ordpool GlobalBoost marketplace prepared, without a console.
// Paste, check which inscription comes in and what goes out, sign, copy the result back.
// The backend (commands/market.rs) refuses anything that is not exactly such a purchase,
// and checks it all again before signing.
import { useMemo, useState } from 'react';
import { ArrowRight, PenLine } from 'lucide-react';
import { useApp, withUnlock } from '../../lib/appstate';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { useLoad } from '../../lib/useLoad';
import type { Purchase, Utxo } from '../../lib/types';
import { Button, Callout, Chunked, CopyButton, Field, Pill } from '../../ui';
import { PsbtDetails } from '../wallet/PsbtDetails';
import { SaleItems, useMarketUrl } from './Sell';

/** Coins the marketplace can use: confirmed, plain, on a gb1 address, and not frozen. */
const usable = (u: Utxo) => u.spendable && !u.frozen && u.confirmations > 0 && u.inscriptions.length === 0 && u.amount >= 546 && /\((P2WPKH|P2TR)\)/.test(u.address_kind ?? '');

/** Addresses holding the three separate coins a purchase needs, richest first. */
export function payingAddresses(utxos: Utxo[]): { address: string; total: number; coins: number }[] {
  const by = new Map<string, { address: string; total: number; coins: number }>();
  for (const u of utxos.filter(usable)) {
    if (!u.address) continue;
    const a = by.get(u.address) ?? { address: u.address, total: 0, coins: 0 };
    a.total += u.amount;
    a.coins += 1;
    by.set(u.address, a);
  }
  return [...by.values()].filter((a) => a.coins >= 3).sort((a, b) => b.total - a.total);
}

function Addresses() {
  const { unit, toast } = useApp();
  const utxos = useLoad(() => api.listUtxos(), []);
  const from = useMemo(() => payingAddresses(utxos.data ?? []), [utxos.data]);
  const [receive, setReceive] = useState<string | null>(null);
  return (
    <div className="grid grid-2">
      <div className="stack">
        <h3 style={{ margin: 0 }}>Pay from</h3>
        {utxos.data && (from.length > 0 ? from.slice(0, 3).map((a) => (
          <div key={a.address} className="small">
            <div className="addr-box"><Chunked value={a.address} /></div>
            <div className="row" style={{ marginTop: 6 }}><CopyButton size="sm" text={a.address} label="Copy paying address" /><span className="muted">{formatAmount(a.total, unit)} in {a.coins} coins</span></div>
          </div>
        )) : (
          <p className="small">No address of this wallet holds three separate plain coins yet, and the marketplace needs three: two only line the inscription up and come straight back, the rest pays. Send your paying address two small amounts first, for example 0.0001 BSTY each, and wait for a block.</p>
        ))}
      </div>
      <div className="stack">
        <h3 style={{ margin: 0 }}>Send the inscription to</h3>
        {receive ? (
          <div className="small"><div className="addr-box"><Chunked value={receive} /></div><div className="row" style={{ marginTop: 6 }}><CopyButton size="sm" text={receive} label="Copy receiving address" /></div></div>
        ) : (
          <div><Button size="sm" onClick={async () => {
            try { setReceive((await api.newAddress('Bought inscription', 'bech32m')).address); } catch (e) { toast('error', (e as { message: string }).message); }
          }}>Get a Taproot address of this wallet</Button></div>
        )}
      </div>
    </div>
  );
}

export function BuyTab({ text: given }: { text?: string }) {
  const { unit, requestUnlock } = useApp();
  const [text, setText] = useState(given ?? '');
  const [purchase, setPurchase] = useState<Purchase | null>(null);
  const [external, setExternal] = useState(false);
  const [signed, setSigned] = useState<string | null>(null);
  const [busy, setBusy] = useState<'review' | 'sign' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const market = useMarketUrl('/market');

  const reset = () => { setPurchase(null); setSigned(null); setExternal(false); setErr(null); };
  const run = async (what: 'review' | 'sign', fn: () => Promise<void>) => {
    setBusy(what);
    setErr(null);
    try { await fn(); } catch (e) { setErr((e as { message: string }).message); } finally { setBusy(null); }
  };
  const p = purchase;

  return (
    <div className="stack">
      <section className="card stack" aria-labelledby="buy-h">
        <h2 id="buy-h">Buy an inscription</h2>
        <ol className="how">
          <li><strong>Open the listing on the marketplace.</strong>
            <div className="row" style={{ marginTop: 6 }}><span className="mono small" style={{ wordBreak: 'break-all' }}>{market}</span><CopyButton size="sm" text={market} label="Copy marketplace link" /></div>
          </li>
          <li><strong>Enter two addresses of this wallet there</strong>, then choose <em>Prepare the purchase</em>.
            <details style={{ marginTop: 6 }}><summary>Which addresses do I enter?</summary><div style={{ marginTop: '0.75rem' }}><Addresses /></div></details>
          </li>
          <li><strong>Copy the command it shows</strong> under <em>Sign it in your wallet</em> (it starts with <span className="mono">walletprocesspsbt</span>) and paste it below. You do not need a console.</li>
          <li><strong>Review and sign here.</strong></li>
          <li><strong>Copy the signed purchase</strong>, paste it back into the marketplace under <em>Paste the signed result and send</em>, and choose <em>Broadcast</em>. That is when you pay.</li>
        </ol>
        <Field label="Purchase from the marketplace" htmlFor="buy-in" hint="The whole command, or only the PSBT (starts with cHNidP8).">
          <textarea id="buy-in" className="textarea mono" value={text} spellCheck={false} onChange={(e) => { setText(e.target.value); reset(); }} />
        </Field>
        <div className="btn-row">
          <Button variant="primary" icon={<ArrowRight aria-hidden="true" />} busy={busy === 'review'} disabled={!text.trim()} onClick={() => run('review', async () => { reset(); setPurchase(await api.marketReviewPurchase(text)); })}>Review purchase</Button>
        </div>
      </section>

      {err && <Callout kind="danger" role="alert"><p>{err}</p></Callout>}

      {p && (
        <section className="card stack" aria-labelledby="purchase-h">
          <h2 id="purchase-h">What you are buying</h2>
          <div className="grid grid-2">
            <SaleItems cards={p.inscriptions} />
            <dl className="kv">
              <dt>You pay in total</dt><dd><strong>{formatAmount(p.total, unit)}</strong></dd>
              <dt>Price</dt><dd>{formatAmount(p.price, unit)}, to the seller at <span className="small"><Chunked value={p.seller_address} /></span></dd>
              <dt>Network fee</dt><dd>{formatAmount(p.fee, unit)}</dd>
              <dt>Your coins come from</dt>
              <dd>{p.paid_from.map((f) => <div key={f.address}><Chunked value={f.address} /> <span className="small muted">{formatAmount(f.amount, unit)} in {f.coins} coin{f.coins === 1 ? '' : 's'}</span></div>)}</dd>
              <dt>Comes straight back</dt><dd>{formatAmount(p.returned, unit)}</dd>
              <dt>Inscription goes to</dt><dd><Chunked value={p.receive_address} /> {p.receive_mine ? <Pill kind="ok">This wallet</Pill> : <Pill kind="warn">Not this wallet</Pill>}</dd>
            </dl>
          </div>
          {p.own_listing && <Callout kind="caution" title="This is your own listing"><p>The inscription is already in this wallet. You would pay yourself and lose the network fee.</p></Callout>}
          {!p.receive_taproot && <Callout kind="caution"><p>The inscription goes to an address that is not Taproot (gb1p...). A wallet that does not know about inscriptions may spend it by accident.</p></Callout>}
          {p.view.warnings.filter((w) => w.level === 'caution').map((w, i) => <Callout key={i} kind="caution"><p>{w.message}</p></Callout>)}
          <details>
            <summary>Every input and output</summary>
            <div style={{ marginTop: '0.75rem' }}><PsbtDetails view={p.view} unit={unit} level={3} idPrefix="buy" summaryTitle="The whole transaction" /></div>
          </details>
          {!p.receive_mine && (
            <label className="check">
              <input type="checkbox" checked={external} onChange={(e) => setExternal(e.target.checked)} />
              <span><strong>The inscription goes to an address outside this wallet.</strong> I entered that address myself and want it sent there.</span>
            </label>
          )}
          {!signed && (
            <div className="btn-row">
              <Button variant="primary" size="lg" icon={<PenLine aria-hidden="true" />} busy={busy === 'sign'} disabled={!p.receive_mine && !external} onClick={() => run('sign', async () => {
                const r = await withUnlock({ requestUnlock }, () => api.marketSignPurchase(p.psbt, external));
                setSigned(r.psbt);
              })}>Sign purchase</Button>
            </div>
          )}
          {signed && (
            <>
              <Callout kind="success" title="Signed, not sent yet" role="status"><p>Copy this, paste it into <em>Paste the signed result and send</em> on the marketplace and choose <em>Broadcast</em>. Whoever has this text can complete the purchase, so paste it only there.</p></Callout>
              <Field label="Signed purchase (PSBT)" htmlFor="buy-out">
                <textarea id="buy-out" className="textarea mono" readOnly value={signed} />
              </Field>
              <div className="btn-row"><CopyButton text={signed} label="Copy signed purchase" /></div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
