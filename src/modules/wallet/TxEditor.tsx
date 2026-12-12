import { useEffect, useState } from 'react';
import { base64 } from '@scure/base';
import {
  ArrowRight, Download, FileUp, Merge, Pause, PenLine, Play, QrCode as QrIcon, Radio, RefreshCw, SkipForward, Trash2,
} from 'lucide-react';
import { useApp, withUnlock } from '../../lib/appstate';
import { api, isTauri, pickFile, pickSavePath, saveText } from '../../lib/api';
import { bbqrParts } from '../../lib/bsty/bbqr';
import { formatAmount, shortId } from '../../lib/format';
import type { BroadcastPrivacy, PsbtView } from '../../lib/types';
import { Button, Callout, Chunked, CopyButton, Dialog, Field, PageHead, QrCode } from '../../ui';
import { PsbtDetails } from './PsbtDetails';

function AnimatedQr({ psbt }: { psbt: string }) {
  const parts = (() => {
    try {
      return bbqrParts(base64.decode(psbt), 900);
    } catch {
      return [];
    }
  })();
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(true);
  useEffect(() => {
    if (!playing || parts.length < 2) return;
    const t = setInterval(() => setI((x) => (x + 1) % parts.length), 700);
    return () => clearInterval(t);
  }, [playing, parts.length]);
  if (!parts.length) return <Callout kind="danger">Could not encode this PSBT.</Callout>;
  return (
    <div style={{ display: 'grid', justifyItems: 'center', gap: '1rem' }}>
      <QrCode value={parts[i]} size={340} label={`PSBT as QR code, part ${i + 1} of ${parts.length}`} />
      <div aria-live="polite"><strong>Part {i + 1} of {parts.length}</strong> (BBQr format)</div>
      {parts.length > 1 && (
        <div className="btn-row">
          <Button icon={playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />} onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</Button>
          <Button icon={<SkipForward aria-hidden="true" />} onClick={() => { setPlaying(false); setI((i + 1) % parts.length); }}>Next part</Button>
        </div>
      )}
      <p className="muted small">Scan with a device that reads BBQr (for example Coldcard Q, Passport, Keystone). If it shows the parts slowly, pause and step through them.</p>
    </div>
  );
}

function Loader({ onLoaded }: { onLoaded: (v: PsbtView) => void }) {
  const { toast } = useApp();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = async (t: string) => {
    setBusy(true);
    setErr(null);
    try {
      onLoaded(await api.analyzePsbt(t));
    } catch (e) {
      setErr((e as { message: string }).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack" aria-labelledby="load-h">
      <h2 id="load-h">Open a transaction</h2>
      <p className="muted">Paste a PSBT (partially signed transaction) from another wallet, a cosigner or a hardware wallet, or open a .psbt file from an SD card.</p>
      <Field label="PSBT text" htmlFor="psbt-in" error={err} hint="Base64 (starts with cHNidP8) or hex (starts with 70736274ff).">
        <textarea id="psbt-in" className="textarea mono" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      </Field>
      <div className="btn-row">
        <Button variant="primary" busy={busy} disabled={!text.trim()} icon={<ArrowRight aria-hidden="true" />} onClick={() => load(text)}>Inspect</Button>
        <Button icon={<FileUp aria-hidden="true" />} onClick={async () => {
          const p = await pickFile([{ name: 'PSBT', extensions: ['psbt', 'txt'] }]);
          if (!p) { if (!isTauri()) toast('info', 'File dialogs work in the desktop app.'); return; }
          load(await api.readTextFile(p));
        }}>Open .psbt file</Button>
      </div>
    </section>
  );
}

export function TxEditor() {
  const { editorPsbt, openEditor, unit, toast, navigate, requestUnlock, refreshWallet, bumpData, settings } = useApp();
  const [view, setView] = useState<PsbtView | null>(editorPsbt);
  const [busy, setBusy] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [torOnly, setTorOnly] = useState(false);
  const [privacy, setPrivacy] = useState<BroadcastPrivacy | null>(null);
  // How the broadcast would leave this computer, refreshed when the dialog opens or the choice changes.
  useEffect(() => {
    if (!confirm) return;
    let live = true;
    api.broadcastPrivacy(torOnly).then((p) => live && setPrivacy(p)).catch(() => live && setPrivacy(null));
    return () => { live = false; };
  }, [confirm, torOnly]);
  const [combine, setCombine] = useState(false);
  const [other, setOther] = useState('');
  const [memo, setMemo] = useState('');
  useEffect(() => setView(editorPsbt), [editorPsbt]);

  const run = async (name: string, fn: () => Promise<PsbtView>) => {
    setBusy(name);
    try {
      const v = await withUnlock({ requestUnlock }, fn);
      setView(v);
      return v;
    } catch (e) {
      toast('error', (e as { message: string }).message);
      return null;
    } finally {
      setBusy(null);
    }
  };

  if (!view) {
    return (
      <>
        <PageHead title="Transaction editor" intro="Inspect any transaction before it is signed or sent: every input, every output, the fee, and where inscriptions go." helpTopic="psbt" onHelp={(t) => navigate('help', { helpTopic: t })} />
        <Loader onLoaded={(v) => { setView(v); openEditor(v); }} />
      </>
    );
  }

  const danger = view.warnings.filter((w) => w.level === 'danger');
  const torBlocked = !!privacy && !privacy.can_broadcast;
  const recipients = view.outputs.filter((o) => !o.mine);

  const broadcast = async () => {
    setBusy('broadcast');
    try {
      if (view.payjoin) {
        const o = await api.payjoinSend(view.psbt, memo || undefined, torOnly);
        if (o.payjoined) toast('success', `Sent with PayJoin: the receiver added ${o.receiver_inputs} coin${o.receiver_inputs === 1 ? '' : 's'}. Transaction ${shortId(o.txid)} is on its way.`);
        else toast('info', `PayJoin did not work (${o.fallback_reason}), so the payment was sent normally. Transaction ${shortId(o.txid)} is on its way.`);
      } else {
        const r = await api.broadcastPsbt(view.psbt, memo || undefined, torOnly);
        toast('success', `Sent. Transaction ${shortId(r.txid)} is on its way.`);
      }
      setConfirm(false);
      openEditor(null);
      setView(null);
      refreshWallet();
      bumpData();
      navigate('history');
    } catch (e) {
      toast('error', (e as { message: string }).message);
    } finally {
      setBusy(null);
    }
  };

  const savePsbt = async () => {
    if (!isTauri()) {
      await saveText('transaction.psbt.txt', view.psbt, []);
      return;
    }
    const path = await pickSavePath('transaction.psbt', [{ name: 'PSBT (binary, for SD cards)', extensions: ['psbt'] }]);
    if (path) {
      await api.writeTextFile(path, view.psbt, true);
      toast('success', 'PSBT saved. Copy it to your signing device.');
    }
  };

  return (
    <>
      <PageHead
        title="Review transaction"
        intro="Check the recipients and the fee. Nothing leaves your computer until you select Broadcast."
        helpTopic="psbt"
        onHelp={(t) => navigate('help', { helpTopic: t })}
        actions={<Button variant="ghost" icon={<Trash2 aria-hidden="true" />} onClick={() => { openEditor(null); setView(null); }}>Discard</Button>}
      />

      <PsbtDetails view={view} unit={unit} />

      <section className="card" style={{ marginTop: '1.25rem' }} aria-labelledby="act-h">
        <h2 id="act-h">Next steps</h2>
        <div className="btn-row">
          {!view.complete && (
            <Button variant="primary" size="lg" icon={<PenLine aria-hidden="true" />} busy={busy === 'sign'} onClick={() => run('sign', () => api.signPsbt(view.psbt))} tip="Sign with this wallet's keys or its hardware wallet. Asks for your password if the wallet is locked.">
              Sign
            </Button>
          )}
          {view.complete && (
            <Button variant="primary" size="lg" icon={<Radio aria-hidden="true" />} disabled={danger.length > 0} onClick={() => setConfirm(true)} tip="Send the signed transaction to the GlobalBoost network">
              Broadcast
            </Button>
          )}
          <Button icon={<Download aria-hidden="true" />} onClick={savePsbt} tip="Save a .psbt file, for example to an SD card for an air-gapped signer">Save PSBT file</Button>
          <Button icon={<QrIcon aria-hidden="true" />} onClick={() => setShowQr(true)} tip="Show as animated QR codes for a camera-based signer">Show as QR</Button>
          <CopyButton text={view.psbt} label="Copy PSBT" />
          <Button icon={<Merge aria-hidden="true" />} onClick={() => setCombine(true)} tip="Add signatures from a cosigner's copy of this PSBT">Combine signatures</Button>
          <Button variant="ghost" icon={<RefreshCw aria-hidden="true" />} busy={busy === 'update'} onClick={() => run('update', () => api.updatePsbt(view.psbt))} tip="Add this wallet's coin details without signing (helps hardware wallets verify amounts)">Add wallet details</Button>
        </div>
        {settings?.appearance.advanced_mode && (
          <details style={{ marginTop: '1rem' }}>
            <summary>Raw PSBT (advanced)</summary>
            <pre className="log" style={{ marginTop: '0.5rem' }}>{view.psbt}</pre>
            <p className="small muted">Transaction id (changes until fully signed for legacy inputs): <span className="mono">{view.txid}</span></p>
          </details>
        )}
      </section>

      {showQr && (
        <Dialog title="Transaction as QR codes" onClose={() => setShowQr(false)} wide>
          <AnimatedQr psbt={view.psbt} />
        </Dialog>
      )}
      {combine && (
        <Dialog
          title="Combine signatures"
          onClose={() => setCombine(false)}
          footer={<><Button onClick={() => setCombine(false)}>Cancel</Button><Button variant="primary" busy={busy === 'combine'} onClick={async () => { const v = await run('combine', () => api.combinePsbts([view.psbt, other])); if (v) { setCombine(false); setOther(''); toast('success', 'Signatures combined.'); } }}>Combine</Button></>}
        >
          <Field label="The other signed copy of this PSBT" htmlFor="other-psbt" hint="Paste the PSBT your cosigner or hardware wallet returned.">
            <textarea id="other-psbt" className="textarea mono" value={other} onChange={(e) => setOther(e.target.value)} />
          </Field>
        </Dialog>
      )}
      {confirm && (
        <Dialog
          title="Send this transaction?"
          onClose={() => setConfirm(false)}
          footer={<><Button onClick={() => setConfirm(false)}>Go back</Button><Button variant="primary" busy={busy === 'broadcast'} disabled={torBlocked} icon={<Radio aria-hidden="true" />} onClick={broadcast}>Yes, broadcast now</Button></>}
        >
          <Callout kind="caution" title="This cannot be undone">
            <p>Once broadcast, the payment cannot be cancelled. Check the addresses one more time.</p>
          </Callout>
          <ul>
            {recipients.map((o) => (
              <li key={o.index} style={{ marginBottom: '0.75rem' }}>
                <strong>{formatAmount(o.amount, unit)}</strong> to<br />
                <span className="addr-box" style={{ display: 'inline-block', marginTop: 4 }}><Chunked value={o.address ?? o.script_type} /></span>
              </li>
            ))}
          </ul>
          <p>Network fee: <strong>{view.fee != null ? formatAmount(view.fee, unit) : 'unknown'}</strong></p>
          <Field label="Label for your history (optional)" htmlFor="memo"><input id="memo" className="input" value={memo} onChange={(e) => setMemo(e.target.value)} /></Field>
          <label className="check">
            <input type="checkbox" checked={torOnly || !!settings?.privacy.broadcast_tor_only} disabled={!!settings?.privacy.broadcast_tor_only} onChange={(e) => setTorOnly(e.target.checked)} />
            <span><strong>Only broadcast over Tor</strong><br /><span className="muted">{settings?.privacy.broadcast_tor_only ? 'On for every transaction (Settings > Privacy and Tor).' : 'For a sensitive payment: send only if peers cannot see your IP address.'}</span></span>
          </label>
          {privacy && <Callout kind={torBlocked ? 'caution' : privacy.node_relays_privately ? 'success' : 'info'} role="status"><p>{privacy.message}</p></Callout>}
          {view.payjoin && (
            <Callout kind="info" title="PayJoin">
              <p>The receiver ({view.payjoin.host}) adds a coin of its own before this goes out{view.payjoin.onion ? ', over Tor' : ''}. Your wallet checks that you still pay exactly the amounts above, plus at most the small fee for the receiver's coin, then signs again. {settings?.privacy.payjoin_fallback ? 'If anything is wrong, the payment is sent normally instead.' : 'If anything is wrong, nothing is sent.'}</p>
            </Callout>
          )}
        </Dialog>
      )}
    </>
  );
}
