import { useEffect, useMemo, useState } from 'react';
import { Gem, Plus, Snowflake, Trash2, ArrowRight } from 'lucide-react';
import { useApp } from '../../lib/appstate';
import { api } from '../../lib/api';
import { decodeAddress, KIND_LABEL } from '../../lib/bsty/address';
import { PARAMS } from '../../lib/bsty/params';
import { formatAmount, parseAmount } from '../../lib/format';
import { useLoad } from '../../lib/useLoad';
import type { Network, Utxo } from '../../lib/types';
import { Amount, Button, Callout, Chunked, Empty, Field, PageHead, Segmented } from '../../ui';
import { MeetAction } from '../boostr/MeetParts';

/** `payjoin`: the PayJoin endpoint from a pasted payment link, kept while the address is unchanged. */
interface Row { id: number; address: string; amount: string; sendAll: boolean; label: string; payjoin?: { endpoint: string; address: string } }

function useAddressCheck(address: string, network: Network) {
  return useMemo(() => {
    if (!address.trim()) return { error: null as string | null, kind: null as string | null };
    // BIP-352 silent payment ("stealth") addresses: recognized, not yet payable.
    if (/^t?sp1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{100,}$/i.test(address.trim())) {
      return { error: 'This is a silent payment (stealth) address. GlobalBoost Wallet cannot pay those yet: it needs GlobalBoost Core support so your keys never have to leave the node. Ask the receiver for a regular address.', kind: null };
    }
    try {
      const raw = address.trim().replace(/^globalboost:/i, '').split('?')[0];
      const d = decodeAddress(raw, PARAMS[network]);
      return { error: null, kind: KIND_LABEL[d.kind] };
    } catch (e) {
      return { error: (e as Error).message, kind: null };
    }
  }, [address, network]);
}

function RecipientRow({ row, index, onChange, onRemove, network, unit, canRemove }: {
  row: Row; index: number; onChange: (r: Row) => void; onRemove: () => void; network: Network; unit: 'BSTY' | 'boosts'; canRemove: boolean;
}) {
  const check = useAddressCheck(row.address, network);
  const amt = row.sendAll || !row.amount ? null : parseAmount(row.amount, unit);
  const amountError = amt && 'error' in amt ? amt.error : amt && 'boosts' in amt && amt.boosts < 546 ? 'The smallest amount you can send is 546 boosts (0.00000546 BSTY).' : null;
  const n = index + 1;
  return (
    <fieldset className="stack">
      <legend>Recipient {n}</legend>
      <Field
        label="Pay to address"
        htmlFor={`addr-${row.id}`}
        error={check.error}
        ok={check.kind ? `Valid GlobalBoost address: ${check.kind}` : null}
        hint={`Paste an address that starts with ${network === 'mainnet' ? 'Y, X, y or gb1' : PARAMS[network].hrp + '1'}, or a globalboost: payment link. Check the first and last characters with the person you are paying.`}
      >
        <input
          id={`addr-${row.id}`}
          className="input mono"
          value={row.address}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={!!check.error}
          aria-describedby={check.error ? `addr-${row.id}-error` : `addr-${row.id}-hint`}
          onChange={(e) => {
            const v = e.target.value;
            // Accept payment links: fill in the amount and label too.
            const m = /^globalboost:([^?]+)\??(.*)$/i.exec(v.trim());
            if (m) {
              const q = new URLSearchParams(m[2]);
              const pj = q.get('pj');
              onChange({ ...row, address: m[1], amount: q.get('amount') ?? row.amount, label: q.get('label') ?? row.label, payjoin: pj ? { endpoint: pj, address: m[1] } : undefined });
            } else onChange({ ...row, address: v, payjoin: row.payjoin && row.payjoin.address === v.trim() ? row.payjoin : undefined });
          }}
        />
      </Field>
      {row.address && !check.error && (
        <>
          <div className="addr-box" aria-label="Address you entered, in groups of four">
            <Chunked value={row.address.trim()} />
          </div>
          {row.payjoin && (
            <p className="small" style={{ margin: 0 }}>
              <strong>PayJoin offered</strong> by the receiver ({(() => { try { return new URL(row.payjoin!.endpoint).host; } catch { return 'unknown server'; } })()}): their coin joins your payment, so outsiders cannot tell which inputs are yours. You can turn this off in Settings &gt; Privacy and Tor.
            </p>
          )}
          <MeetAction
            room={row.address.trim()}
            size="sm"
            label="Call this address on Boostr"
            explain="Talk to the person on video before you pay, for example to read the address back to each other. You see what is shared before the room opens."
          />
        </>
      )}
      <div className="grid grid-2">
        <Field label={`Amount (${unit})`} htmlFor={`amt-${row.id}`} error={amountError}>
          <div className="input-group">
            <input
              id={`amt-${row.id}`}
              className="input num"
              inputMode="decimal"
              value={row.sendAll ? '' : row.amount}
              placeholder={row.sendAll ? 'Everything selected, minus the fee' : '0.00'}
              disabled={row.sendAll}
              aria-invalid={!!amountError}
              onChange={(e) => onChange({ ...row, amount: e.target.value })}
            />
            <span className="input-suffix">{unit}</span>
          </div>
        </Field>
        <Field label="Label (only you see this)" htmlFor={`lbl-${row.id}`} hint="For example: Rent, or the person's name.">
          <input id={`lbl-${row.id}`} className="input" value={row.label} maxLength={120} onChange={(e) => onChange({ ...row, label: e.target.value })} />
        </Field>
      </div>
      <div className="row">
        <label className="check">
          <input type="checkbox" checked={row.sendAll} onChange={(e) => onChange({ ...row, sendAll: e.target.checked })} />
          <span><strong>Send everything</strong> (the fee is taken from this amount)</span>
        </label>
        <span className="spacer" />
        {canRemove && <Button variant="danger" size="sm" icon={<Trash2 aria-hidden="true" />} onClick={onRemove}>Remove recipient {n}</Button>}
      </div>
    </fieldset>
  );
}

export function Send() {
  const { wallet, unit, settings, navigate, openEditor, toast, dataVersion, takeSendHandoff, sendHandoffPending } = useApp();
  const network = (settings?.node.network ?? 'mainnet') as Network;
  const [rows, setRows] = useState<Row[]>([{ id: 1, address: '', amount: '', sendAll: false, label: '' }]);
  const [handed, setHanded] = useState<string | null>(null);
  // A recipient handed over by another screen (a tip from a video room) replaces the empty form, once.
  useEffect(() => {
    if (!sendHandoffPending) return;
    const h = takeSendHandoff();
    if (!h) return;
    setRows([{ id: 1, address: h.address, amount: h.amount ? formatAmount(h.amount, unit, { withUnit: false }) : '', sendAll: false, label: h.label ?? '' }]);
    setHanded(h.title);
  }, [sendHandoffPending, takeSendHandoff, unit]);
  const [feeMode, setFeeMode] = useState<'slow' | 'normal' | 'fast' | 'custom'>('normal');
  const [customFee, setCustomFee] = useState('2');
  const [coinControl, setCoinControl] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fees = useLoad(() => api.estimateFees(), []);
  const utxos = useLoad(() => (wallet ? api.listUtxos() : Promise.resolve([] as Utxo[])), [wallet?.name, dataVersion]);

  useEffect(() => setSelected(new Set()), [wallet?.name]);

  if (!wallet) return <Empty icon={<ArrowRight size={32} />} title="Open a wallet first"><Button onClick={() => navigate('wallets')}>Wallets</Button></Empty>;

  const feeRate = feeMode === 'custom' ? Number(customFee) : fees.data ? fees.data[feeMode] : null;
  const selectable = (utxos.data ?? []).filter((u) => !u.frozen && u.inscriptions.length === 0);
  const selectedTotal = (utxos.data ?? []).filter((u) => selected.has(u.outpoint)).reduce((a, u) => a + u.amount, 0);
  const sendTotal = rows.reduce((a, r) => {
    const p = parseAmount(r.amount, unit);
    return a + (!r.sendAll && 'boosts' in p ? p.boosts : 0);
  }, 0);

  const review = async () => {
    setErr(null);
    for (const [i, r] of rows.entries()) {
      try {
        decodeAddress(r.address.trim(), PARAMS[network]);
      } catch (e) {
        setErr(`Recipient ${i + 1}: ${(e as Error).message}`);
        return;
      }
      if (!r.sendAll) {
        const p = parseAmount(r.amount, unit);
        if ('error' in p) {
          setErr(`Recipient ${i + 1}: ${p.error}`);
          return;
        }
      }
    }
    if (rows.filter((r) => r.sendAll).length > 1) {
      setErr('Only one recipient can use "Send everything".');
      return;
    }
    if (coinControl && selected.size === 0) {
      setErr('Choose at least one coin, or turn off "Choose coins".');
      return;
    }
    if (feeMode === 'custom' && !(Number(customFee) >= 1)) {
      setErr('The fee rate must be at least 1 boost/vB.');
      return;
    }
    const sendAllTotal = coinControl ? selectedTotal : wallet.spendable;
    setBusy(true);
    try {
      const view = await api.createPsbt({
        recipients: rows.map((r) => {
          const p = parseAmount(r.amount, unit);
          const others = rows.filter((x) => x !== r).reduce((a, x) => { const q = parseAmount(x.amount, unit); return a + ('boosts' in q ? q.boosts : 0); }, 0);
          return { address: r.address.trim(), amount_boosts: r.sendAll ? sendAllTotal - others : 'boosts' in p ? p.boosts : 0, subtract_fee: r.sendAll, label: r.label || undefined };
        }),
        inputs: coinControl ? [...selected] : [],
        fee_rate: feeRate,
        conf_target: null,
        allow_inscribed_inputs: false,
        replaceable: true,
        payjoin: (() => {
          const i = rows.findIndex((r) => r.payjoin && r.payjoin.address === r.address.trim());
          return i >= 0 && settings?.privacy.payjoin ? { endpoint: rows[i].payjoin!.endpoint, recipient: i } : null;
        })(),
      });
      toast('info', 'Transaction prepared. Review it before signing.');
      openEditor(view);
    } catch (e) {
      setErr((e as { message: string }).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead
        title="Send"
        intro="Fill in who to pay. Nothing is sent until you review and confirm the transaction on the next screen."
        helpTopic="coin-control"
        onHelp={(t) => navigate('help', { helpTopic: t })}
      />
      {handed && (
        <Callout kind="success" title={`Filled in for you: ${handed}`}>
          <p>The address came inside your room invitation and was made for it alone, so the room server never saw it and it is not shared with anyone else's payment. Check the amount, then review and confirm as usual. Nothing has been sent. To decide which coins pay, turn on <em>Choose coins</em>.</p>
        </Callout>
      )}
      {wallet.watch_only && (
        <Callout kind="info" title="This is a watch-only wallet">
          <p>You can prepare the transaction here. Signing happens on your hardware wallet or with your multisig cosigners.</p>
        </Callout>
      )}
      <div className="stack" style={{ marginTop: '1rem' }}>
        {rows.map((r, i) => (
          <RecipientRow
            key={r.id}
            row={r}
            index={i}
            network={network}
            unit={unit}
            canRemove={rows.length > 1}
            onChange={(nr) => setRows(rows.map((x) => (x.id === r.id ? nr : x)))}
            onRemove={() => setRows(rows.filter((x) => x.id !== r.id))}
          />
        ))}
        <div>
          <Button icon={<Plus aria-hidden="true" />} onClick={() => setRows([...rows, { id: Date.now(), address: '', amount: '', sendAll: false, label: '' }])} tip="Pay several people in one transaction. This saves fees.">
            Add another recipient
          </Button>
        </div>

        <section className="card" aria-labelledby="fee-h">
          <div className="card-head">
            <h2 id="fee-h">Network fee</h2>
            <span className="muted small">{fees.data ? `Source: ${fees.data.source}` : ''}</span>
          </div>
          <p className="muted">A higher fee confirms sooner. GlobalBoost blocks come about every 10 minutes.</p>
          <div className="row">
            <Segmented
              label="Fee speed"
              value={feeMode}
              onChange={setFeeMode}
              options={[
                { id: 'slow', label: `Slow${fees.data ? ` (${fees.data.slow} boost/vB)` : ''}`, tip: 'Cheapest. May take a few hours when blocks are full.' },
                { id: 'normal', label: `Normal${fees.data ? ` (${fees.data.normal} boost/vB)` : ''}`, tip: 'Usually confirms within about an hour.' },
                { id: 'fast', label: `Fast${fees.data ? ` (${fees.data.fast} boost/vB)` : ''}`, tip: 'Aims for the next block or two.' },
                { id: 'custom', label: 'Custom', tip: 'Set the fee rate yourself, in boosts per virtual byte.' },
              ]}
            />
            {feeMode === 'custom' && (
              <Field label="Fee rate" htmlFor="custom-fee">
                <div className="input-group" style={{ maxWidth: '14rem' }}>
                  <input id="custom-fee" className="input num" inputMode="decimal" value={customFee} onChange={(e) => setCustomFee(e.target.value)} />
                  <span className="input-suffix">boost/vB</span>
                </div>
              </Field>
            )}
          </div>
        </section>

        <section className="card" aria-labelledby="cc-h">
          <div className="card-head">
            <h2 id="cc-h">Which coins to spend</h2>
            <label className="check">
              <input type="checkbox" checked={coinControl} onChange={(e) => setCoinControl(e.target.checked)} />
              <span><strong>Choose coins myself</strong> (coin control)</span>
            </label>
          </div>
          {!coinControl ? (
            <p className="muted" style={{ margin: 0 }}>The wallet picks coins automatically. Frozen coins and coins holding inscriptions are never used.</p>
          ) : (
            <>
              <p className="muted">Spending coins together shows they belong to the same person. Pick coins with the same source when privacy matters.</p>
              <div className="table-wrap">
                <table className="table">
                  <caption className="sr-only">Coins you can spend. Select the ones to use.</caption>
                  <thead><tr><th scope="col">Use</th><th scope="col">Label</th><th scope="col">Address type</th><th scope="col">Confirmations</th><th scope="col" className="amount">Amount</th></tr></thead>
                  <tbody>
                    {(utxos.data ?? []).map((u) => {
                      const blocked = u.frozen || u.inscriptions.length > 0;
                      const on = selected.has(u.outpoint);
                      return (
                        <tr key={u.outpoint} aria-selected={on}>
                          <td>
                            <input
                              type="checkbox"
                              style={{ width: '1.4rem', height: '1.4rem' }}
                              checked={on}
                              disabled={blocked}
                              aria-label={`Use coin ${u.label ?? u.outpoint} of ${formatAmount(u.amount, unit)}`}
                              onChange={(e) => {
                                const s = new Set(selected);
                                if (e.target.checked) s.add(u.outpoint); else s.delete(u.outpoint);
                                setSelected(s);
                              }}
                            />
                          </td>
                          <td>
                            {u.label ?? <span className="faint">No label</span>}
                            {u.inscriptions.length > 0 && <div className="small" style={{ color: 'var(--accent)' }}><Gem size={14} aria-hidden="true" /> Holds an inscription (send it from Ordinals)</div>}
                            {u.frozen && u.inscriptions.length === 0 && <div className="small muted"><Snowflake size={14} aria-hidden="true" /> Frozen</div>}
                          </td>
                          <td className="small">{u.address_kind ?? ''}</td>
                          <td className="num">{u.confirmations === 0 ? 'Unconfirmed' : u.confirmations.toLocaleString()}</td>
                          <td className="amount"><Amount boosts={u.amount} unit={unit} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="row" style={{ marginTop: '0.75rem' }} aria-live="polite">
                <strong>{selected.size} of {selectable.length} coins selected</strong>
                <span className="spacer" />
                <span>Selected: <Amount boosts={selectedTotal} unit={unit} /></span>
                {sendTotal > 0 && selectedTotal < sendTotal && <span style={{ color: 'var(--danger)', fontWeight: 700 }}>Not enough to cover the amount</span>}
              </div>
            </>
          )}
        </section>

        {err && <Callout kind="danger" title="Please check" role="alert"><p>{err}</p></Callout>}
        <div className="btn-row">
          <Button variant="primary" size="lg" icon={<ArrowRight aria-hidden="true" />} busy={busy} onClick={review}>Review transaction</Button>
          <span className="muted">You will see every input, output and the exact fee before anything is signed.</span>
        </div>
      </div>
    </>
  );
}
