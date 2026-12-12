import { useEffect, useMemo, useState } from 'react';
import { Gem, Pencil, Snowflake, Sun, ArrowUpRight } from 'lucide-react';
import { useApp } from '../../lib/appstate';
import { api } from '../../lib/api';
import { formatAmount, shortId } from '../../lib/format';
import { useLoad } from '../../lib/useLoad';
import type { Utxo } from '../../lib/types';
import { Amount, Button, Callout, Dialog, Empty, Field, PageHead, Segmented } from '../../ui';

function LabelDialog({ utxo, onClose, onSaved }: { utxo: Utxo; onClose: () => void; onSaved: () => void }) {
  const [label, setLabel] = useState(utxo.label ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title="Label this coin"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} onClick={async () => { setBusy(true); await api.setLabel('output', utxo.outpoint, label); onSaved(); onClose(); }}>Save label</Button>
        </>
      }
    >
      <p className="muted">Labels are stored on this computer and can be exported in the standard BIP-329 format.</p>
      <Field label="Label" htmlFor="coin-label" hint="Where the coin came from helps you keep sources separate when spending.">
        <input id="coin-label" className="input" autoFocus value={label} maxLength={255} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <dl className="kv small"><dt>Coin</dt><dd className="mono">{utxo.outpoint}</dd><dt>Address</dt><dd className="mono">{utxo.address}</dd></dl>
    </Dialog>
  );
}

export function CoinsView() {
  const { wallet, unit, navigate, toast, refreshWallet, dataVersion, bumpData } = useApp();
  const { data, loading, error, reload } = useLoad(() => (wallet ? api.listUtxos() : Promise.resolve([] as Utxo[])), [wallet?.name, dataVersion]);
  // Coins only know their inscriptions once the wallet has looked them up (the Ordinals
  // screen may not have been opened yet). Look them up in the background once per visit,
  // so the list shows at once even when the Ordinals server is slow (Tor), then refresh it.
  useEffect(() => {
    if (!wallet) return;
    let live = true;
    api.ordWalletInscriptions().then(() => { if (live) reload(); }).catch(() => undefined);
    return () => { live = false; };
  }, [wallet?.name]);
  const [filter, setFilter] = useState<'all' | 'spendable' | 'frozen' | 'inscribed'>('all');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Utxo | null>(null);

  const rows = useMemo(() => {
    const all = data ?? [];
    switch (filter) {
      case 'spendable': return all.filter((u) => !u.frozen && u.inscriptions.length === 0);
      case 'frozen': return all.filter((u) => u.frozen);
      case 'inscribed': return all.filter((u) => u.inscriptions.length > 0);
      default: return all;
    }
  }, [data, filter]);

  if (!wallet) return <Empty icon={<Snowflake size={32} />} title="Open a wallet first"><Button onClick={() => navigate('wallets')}>Wallets</Button></Empty>;

  const selectedRows = (data ?? []).filter((u) => sel.has(u.outpoint));
  const selTotal = selectedRows.reduce((a, u) => a + u.amount, 0);

  const freeze = async (frozen: boolean) => {
    const targets = selectedRows.map((u) => u.outpoint);
    if (!frozen && selectedRows.some((u) => u.inscriptions.length)) {
      if (!window.confirm('Some selected coins hold inscriptions. Unfreezing lets normal sends spend them and give the inscriptions away. Unfreeze anyway?')) return;
    }
    try {
      await api.setUtxoFrozen(targets, frozen);
      toast('success', frozen ? `Froze ${targets.length} coin(s). They will not be spent.` : `Unfroze ${targets.length} coin(s).`);
      setSel(new Set());
      reload();
      refreshWallet();
      bumpData();
    } catch (e) {
      toast('error', (e as { message: string }).message);
    }
  };

  return (
    <>
      <PageHead
        title="Coins"
        intro="Each coin (UTXO) is a separate piece of your balance with its own history. Label them, freeze the ones you want to keep apart, and pick exactly which to spend."
        helpTopic="coin-control"
        onHelp={(t) => navigate('help', { helpTopic: t })}
      />
      <div className="row" style={{ marginBottom: '1rem' }}>
        <Segmented
          label="Show coins"
          value={filter}
          onChange={setFilter}
          options={[
            { id: 'all', label: `All (${data?.length ?? 0})` },
            { id: 'spendable', label: 'Spendable' },
            { id: 'frozen', label: 'Frozen', tip: 'Frozen coins are never chosen automatically.' },
            { id: 'inscribed', label: 'With inscriptions' },
          ]}
        />
        <span className="spacer" />
        <div className="btn-row" role="toolbar" aria-label="Actions for selected coins">
          <Button icon={<Snowflake aria-hidden="true" />} disabled={!sel.size} onClick={() => freeze(true)} tip="Keep these coins out of automatic coin selection">Freeze</Button>
          <Button icon={<Sun aria-hidden="true" />} disabled={!sel.size} onClick={() => freeze(false)} tip="Allow these coins to be spent again">Unfreeze</Button>
          <Button variant="primary" icon={<ArrowUpRight aria-hidden="true" />} disabled={!sel.size || selectedRows.some((u) => u.frozen)} onClick={() => navigate('send')} tip="Go to Send; turn on 'Choose coins myself' to use exactly these">Spend selected</Button>
        </div>
      </div>
      {error && <Callout kind="danger" title="Could not load coins"><p>{error.message}</p></Callout>}
      {loading && !data && <div className="skeleton" style={{ height: '12rem' }} />}
      {data && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Coins in this wallet</caption>
            <thead>
              <tr>
                <th scope="col"><span className="sr-only">Select</span></th>
                <th scope="col">Label</th>
                <th scope="col">Coin</th>
                <th scope="col">Type</th>
                <th scope="col">Status</th>
                <th scope="col" className="amount">Amount</th>
                <th scope="col"><span className="sr-only">Edit</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.outpoint} aria-selected={sel.has(u.outpoint)}>
                  <td>
                    <input
                      type="checkbox"
                      style={{ width: '1.4rem', height: '1.4rem' }}
                      checked={sel.has(u.outpoint)}
                      aria-label={`Select coin ${u.label ?? shortId(u.outpoint)} of ${formatAmount(u.amount, unit)}`}
                      onChange={(e) => { const s = new Set(sel); if (e.target.checked) s.add(u.outpoint); else s.delete(u.outpoint); setSel(s); }}
                    />
                  </td>
                  <td>
                    <div style={{ fontWeight: 700 }}>{u.label ?? <span className="faint" style={{ fontWeight: 400 }}>No label</span>}</div>
                    {u.address_label && <div className="small muted">Address: {u.address_label}</div>}
                  </td>
                  <td className="mono small">{shortId(u.txid, 6)}:{u.vout}</td>
                  <td className="small">{u.address_kind}</td>
                  <td className="small">
                    {u.inscriptions.length > 0 && <div style={{ color: 'var(--accent)', fontWeight: 700 }}><Gem size={15} aria-hidden="true" /> {u.inscriptions.length} inscription{u.inscriptions.length > 1 ? 's' : ''}</div>}
                    {u.frozen && <div><Snowflake size={15} aria-hidden="true" /> Frozen</div>}
                    {u.confirmations === 0 ? <div style={{ color: 'var(--warning)' }}>Unconfirmed</div> : <div className="muted">{u.confirmations.toLocaleString()} confirmations</div>}
                  </td>
                  <td className="amount"><Amount boosts={u.amount} unit={unit} /></td>
                  <td><Button size="sm" variant="ghost" icon={<Pencil aria-hidden="true" />} aria-label={`Edit label of coin ${shortId(u.outpoint)}`} onClick={() => setEditing(u)} /></td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={7} className="muted">No coins match this filter.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <p className="row" aria-live="polite" style={{ marginTop: '1rem' }}>
        <strong>{sel.size} selected</strong>
        {sel.size > 0 && <span>Total: <Amount boosts={selTotal} unit={unit} /></span>}
      </p>
      {editing && <LabelDialog utxo={editing} onClose={() => setEditing(null)} onSaved={() => { reload(); toast('success', 'Label saved.'); }} />}
    </>
  );
}