import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useApp } from '../../lib/appstate';
import { api } from '../../lib/api';
import { parseAmount } from '../../lib/format';
import type { NewAddress } from '../../lib/types';
import { Button, Callout, Chunked, CopyButton, Empty, Field, PageHead, QrCode } from '../../ui';
import { MeetAction } from '../boostr/MeetParts';

const TYPES = [
  { id: 'bech32', label: 'Native SegWit', desc: 'Starts with gb1q. Lower fees. Recommended for everyday use.' },
  { id: 'bech32m', label: 'Taproot', desc: 'Starts with gb1p. Best privacy and needed for Ordinals.' },
  { id: 'legacy', label: 'Legacy', desc: 'Starts with Y or X. Works with very old wallets and exchanges.' },
  { id: 'p2sh-segwit', label: 'Wrapped SegWit', desc: 'Starts with y. For services that cannot send to gb1 addresses.' },
] as const;

export function Receive() {
  const { wallet, unit, navigate, toast } = useApp();
  const [kind, setKind] = useState<(typeof TYPES)[number]['id']>('bech32');
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [addr, setAddr] = useState<NewAddress | null>(null);
  const [busy, setBusy] = useState(false);

  if (!wallet) return <Empty icon={<RefreshCw size={32} />} title="Open a wallet first"><Button onClick={() => navigate('wallets')}>Wallets</Button></Empty>;

  const amt = amount ? parseAmount(amount, unit) : null;
  const amountError = amt && 'error' in amt ? amt.error : null;

  const generate = async () => {
    setBusy(true);
    try {
      setAddr(await api.newAddress(label, kind, amt && 'boosts' in amt ? amt.boosts : undefined));
    } catch (e) {
      toast('error', (e as { message: string }).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title="Receive" intro="Use a new address for every payment. It keeps your history private and makes payments easy to tell apart." helpTopic="receive" onHelp={(t) => navigate('help', { helpTopic: t })} />
      <div className="grid grid-2">
        <section className="card stack" aria-labelledby="rx-h">
          <h2 id="rx-h">New address</h2>
          <div role="radiogroup" aria-label="Address type" className="choice-grid">
            {TYPES.map((t) => (
              <button key={t.id} type="button" role="radio" aria-checked={kind === t.id} className="choice" onClick={() => setKind(t.id)}>
                <strong>{t.label}</strong>
                <span>{t.desc}</span>
              </button>
            ))}
          </div>
          <Field label="Label (only you see this)" htmlFor="rx-label" hint="Who is paying you or what it is for.">
            <input id="rx-label" className="input" value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <Field label={`Amount to request (${unit}, optional)`} htmlFor="rx-amount" error={amountError} hint="Included in the QR code so the payer does not have to type it.">
            <input id="rx-amount" className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <div>
            <Button variant="primary" size="lg" busy={busy} disabled={!!amountError} onClick={generate} icon={<RefreshCw aria-hidden="true" />}>
              {addr ? 'Get another new address' : 'Get a new address'}
            </Button>
          </div>
        </section>

        <section className="card stack" aria-labelledby="rx-show" aria-live="polite">
          <h2 id="rx-show">Share this with the payer</h2>
          {!addr ? (
            <p className="muted">Choose an address type and select <strong>Get a new address</strong>.</p>
          ) : (
            <>
              <div style={{ display: 'grid', justifyItems: 'center', gap: '1rem' }}>
                <QrCode value={addr.uri} size={260} label={`QR code for GlobalBoost address ${addr.address}`} />
                <div className="muted small">{addr.kind}</div>
              </div>
              <div className="addr-box"><Chunked value={addr.address} /></div>
              <div className="btn-row">
                <CopyButton text={addr.address} label="Copy address" />
                <CopyButton text={addr.uri} label="Copy payment link" />
              </div>
              <MeetAction
                room={addr.address}
                label="Meet on Boostr at this address"
                explain="Opens a video room on Boostr.live named after this address. The payer can open the same room from the address you share, so you can talk before they pay."
              />
              <Callout kind="info" title="Before you share it">
                <p>Read the first and last four characters to the payer and ask them to check. Malware can change copied addresses.</p>
              </Callout>
              {wallet.external_signer && (
                <Callout kind="caution" title="Hardware wallet">
                  <p>Confirm the address on your device screen too. Hardware wallets in Bitcoin mode show gb1 addresses as bc1 with the same letters after the prefix.</p>
                </Callout>
              )}
            </>
          )}
        </section>
      </div>
    </>
  );
}
