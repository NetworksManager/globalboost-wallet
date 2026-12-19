import { useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Download, Pencil, Pickaxe, Repeat, Rocket, Upload } from 'lucide-react';
import { useApp } from '../../lib/appstate';
import { api, pickFile, saveText } from '../../lib/api';
import { dateTime, shortId } from '../../lib/format';
import { useLoad } from '../../lib/useLoad';
import type { Tx } from '../../lib/types';
import { Amount, Button, Dialog, Empty, Field, PageHead } from '../../ui';
import { MeetButton } from '../boostr/MeetParts';

const CAT: Record<string, { label: string; icon: React.ReactNode }> = {
  receive: { label: 'Received', icon: <ArrowDownLeft color="var(--success)" aria-hidden="true" /> },
  send: { label: 'Sent', icon: <ArrowUpRight aria-hidden="true" /> },
  self: { label: 'To yourself', icon: <Repeat aria-hidden="true" /> },
  generate: { label: 'Mined', icon: <Pickaxe aria-hidden="true" /> },
  immature: { label: 'Mined (maturing)', icon: <Pickaxe aria-hidden="true" /> },
};

export function HistoryView() {
  const { wallet, unit, navigate, toast, openEditor, dataVersion } = useApp();
  const { data, reload } = useLoad(() => (wallet ? api.listTransactions(500) : Promise.resolve([] as Tx[])), [wallet?.name, dataVersion]);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Tx | null>(null);
  const [label, setLabel] = useState('');

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data ?? []).filter((t) => !s || (t.label ?? '').toLowerCase().includes(s) || t.txid.includes(s) || (t.address ?? '').toLowerCase().includes(s));
  }, [data, q]);

  if (!wallet) return <Empty icon={<Repeat size={32} />} title="Open a wallet first"><Button onClick={() => navigate('wallets')}>Wallets</Button></Empty>;

  const exportLabels = async () => {
    const text = await api.exportLabels();
    if (await saveText(`${wallet.name}-labels.jsonl`, text, [{ name: 'BIP-329 labels', extensions: ['jsonl'] }])) toast('success', 'Labels exported.');
  };
  const importLabels = async () => {
    const path = await pickFile([{ name: 'BIP-329 labels', extensions: ['jsonl', 'json', 'txt'] }]);
    if (!path) return;
    const r = await api.importLabels(await api.readTextFile(path));
    toast('success', `Imported ${r.imported} labels${r.skipped ? `, skipped ${r.skipped} unreadable lines` : ''}.`);
    reload();
  };

  return (
    <>
      <PageHead
        title="History"
        intro="Every transaction in this wallet. Labels help you remember who and what each payment was."
        actions={
          <>
            <Button icon={<Upload aria-hidden="true" />} onClick={importLabels} tip="Import labels from Sparrow or another wallet (BIP-329 format)">Import labels</Button>
            <Button icon={<Download aria-hidden="true" />} onClick={exportLabels} tip="Save all labels in the BIP-329 format that other wallets read">Export labels</Button>
          </>
        }
      />
      <div style={{ maxWidth: '28rem', marginBottom: '1rem' }}>
        <Field label="Search" htmlFor="hist-q" hint="Search labels, addresses or transaction ids.">
          <input id="hist-q" type="search" className="input" value={q} onChange={(e) => setQ(e.target.value)} />
        </Field>
      </div>
      <div className="table-wrap">
        <table className="table">
          <caption className="sr-only">Transactions, newest first</caption>
          <thead><tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col">Label</th><th scope="col">Status</th><th scope="col" className="amount">Amount</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {rows.map((t) => {
              const c = CAT[t.category] ?? CAT.receive;
              return (
                <tr key={t.txid}>
                  <td className="nowrap">{dateTime(t.time)}</td>
                  <td><span className="row" style={{ gap: '0.5rem' }}>{c.icon}{c.label}</span></td>
                  <td>
                    <div style={{ fontWeight: 700 }}>{t.label ?? <span className="faint" style={{ fontWeight: 400 }}>No label</span>}</div>
                    <div className="small mono muted">{shortId(t.txid, 10)}</div>
                    {t.address && <div className="small mono muted nowrap">{t.category === 'send' ? 'To ' : 'Address '}{shortId(t.address, 6)}</div>}
                  </td>
                  <td className="small">{t.confirmations === 0 ? <span style={{ color: 'var(--warning)', fontWeight: 700 }}>Waiting to confirm</span> : `${t.confirmations.toLocaleString()} confirmations`}</td>
                  <td className="amount"><Amount boosts={t.amount} unit={unit} sign /></td>
                  <td>
                    <div className="btn-row" style={{ flexWrap: 'nowrap' }}>
                    <Button size="sm" variant="ghost" icon={<Pencil aria-hidden="true" />} aria-label={`Edit label for transaction ${shortId(t.txid)}`} onClick={() => { setEdit(t); setLabel(t.label ?? ''); }} />
                    {t.address && (
                      <MeetButton
                        iconOnly
                        size="sm"
                        room={t.address}
                        label={`Meet on Boostr at address ${shortId(t.address, 6)}`}
                        tip="Open a video room named after this transaction's address. You see what is shared before it opens."
                      />
                    )}
                    {t.confirmations === 0 && t.replaceable && t.amount < 0 && (
                      <Button size="sm" icon={<Rocket aria-hidden="true" />} tip="Replace with a higher fee so it confirms sooner (RBF)" onClick={async () => {
                        const rate = Number(window.prompt('New fee rate in boost/vB (must be higher than before):', '5'));
                        if (!rate) return;
                        try { openEditor(await api.bumpFee(t.txid, rate)); } catch (e) { toast('error', (e as { message: string }).message); }
                      }}>Speed up</Button>
                    )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={6} className="muted">No transactions found.</td></tr>}
          </tbody>
        </table>
      </div>
      {edit && (
        <Dialog
          title="Transaction label"
          onClose={() => setEdit(null)}
          footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" onClick={async () => { await api.setLabel('tx', edit.txid, label); setEdit(null); reload(); toast('success', 'Label saved.'); }}>Save</Button></>}
        >
          <Field label="Label" htmlFor="tx-label"><input id="tx-label" autoFocus className="input" value={label} maxLength={255} onChange={(e) => setLabel(e.target.value)} /></Field>
          <p className="small muted mono">{edit.txid}</p>
        </Dialog>
      )}
    </>
  );
}
