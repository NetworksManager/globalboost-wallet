import { useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Download, Plus, Trash2, Users } from 'lucide-react';
import { useApp } from '../../lib/appstate';
import { api, saveText } from '../../lib/api';
import type { Cosigner, MultisigPreview, MultisigSpec } from '../../lib/types';
import { Button, Callout, Chunked, Field, HelpTip, PageHead, Segmented } from '../../ui';

const STEPS = ['Policy', 'Cosigners', 'Check', 'Create'];
const blank = (i: number): Cosigner => ({ label: `Key ${i + 1}`, fingerprint: '', path: "m/48'/0'/0'/2'", xpub: '' });

export function Multisig() {
  const { navigate, toast, refreshWallet, node } = useApp();
  const [step, setStep] = useState(0);
  const [spec, setSpec] = useState<MultisigSpec>({ name: 'Family vault', threshold: 2, script: 'wsh', cosigners: [blank(0), blank(1), blank(2)] });
  const [preview, setPreview] = useState<MultisigPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rescan, setRescan] = useState(false);
  const [created, setCreated] = useState(false);

  const n = spec.cosigners.length;
  const setN = (count: number) => {
    const c = [...spec.cosigners];
    while (c.length < count) c.push(blank(c.length));
    c.length = count;
    setSpec({ ...spec, cosigners: c, threshold: Math.min(spec.threshold, count) });
  };
  const updateCosigner = (i: number, patch: Partial<Cosigner>) => setSpec({ ...spec, cosigners: spec.cosigners.map((c, k) => (k === i ? { ...c, ...patch } : c)) });

  const check = async () => {
    setErr(null);
    setBusy(true);
    try {
      setPreview(await api.multisigPreview(spec));
      setStep(2);
    } catch (e) {
      setErr((e as { message: string }).message);
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.createMultisigWallet(spec, rescan);
      setCreated(true);
      refreshWallet();
      toast('success', `Multisig wallet "${spec.name}" created.`);
    } catch (e) {
      setErr((e as { message: string }).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead
        title="Multisig wallet"
        intro="A multisig wallet needs several keys to spend, for example any 2 of 3. Losing one key does not lose the coins, and one stolen key cannot spend them."
        helpTopic="multisig"
        onHelp={(t) => navigate('help', { helpTopic: t })}
      />
      {!node?.connected && <Callout kind="caution" title="Connect to your node first"><p>Multisig wallets are created and watched by your GlobalBoost node.</p></Callout>}
      <ol className="steps" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} aria-current={i === step ? 'step' : undefined} className={i < step ? 'done' : ''}>
            <span className="n">{i < step ? <Check size={16} aria-hidden="true" /> : i + 1}</span>{s}
          </li>
        ))}
      </ol>

      {step === 0 && (
        <section className="card stack" aria-labelledby="ms-policy">
          <h2 id="ms-policy">Name and policy</h2>
          <Field label="Wallet name" htmlFor="ms-name"><input id="ms-name" className="input" value={spec.name} onChange={(e) => setSpec({ ...spec, name: e.target.value })} /></Field>
          <div className="grid grid-2">
            <Field label="Total number of keys" htmlFor="ms-n" hint="2 to 15. Three keys kept in different places is a common choice.">
              <input id="ms-n" className="input num" type="number" min={2} max={15} value={n} onChange={(e) => setN(Math.max(2, Math.min(15, Number(e.target.value) || 2)))} />
            </Field>
            <Field label="Signatures needed to spend" htmlFor="ms-m" hint={`Any ${spec.threshold} of the ${n} keys can spend.`}>
              <input id="ms-m" className="input num" type="number" min={1} max={n} value={spec.threshold} onChange={(e) => setSpec({ ...spec, threshold: Math.max(1, Math.min(n, Number(e.target.value) || 1)) })} />
            </Field>
          </div>
          <div className="field">
            <div className="row" style={{ gap: '0.5rem' }}><span className="label">Address type</span><HelpTip text="All cosigners must support the type you choose. Native SegWit is supported almost everywhere." /></div>
            <Segmented
              label="Address type"
              value={spec.script}
              onChange={(script) => setSpec({ ...spec, script, cosigners: spec.cosigners.map((c) => ({ ...c, path: script === 'sh_wsh' ? "m/48'/0'/0'/1'" : "m/48'/0'/0'/2'" })) })}
              options={[
                { id: 'wsh', label: 'Native SegWit (recommended)' },
                { id: 'sh_wsh', label: 'Wrapped SegWit' },
                { id: 'tr', label: 'Taproot (advanced)', tip: 'Only some hardware wallets can sign Taproot multisig today.' },
              ]}
            />
          </div>
          {spec.script === 'tr' && (
            <p className="small muted" style={{ margin: 0 }}>
              Taproot multisig here uses a script that shows every cosigner key when spent. MuSig2, where the group signs as one key and spends look like any single-key payment, is planned: it needs a GlobalBoost Core release with MuSig2 signing, so keys can stay in the node and on hardware wallets.
            </p>
          )}
          {spec.threshold === 1 && <Callout kind="caution"><p>With 1 signature needed, any single key can spend everything. Usually you want at least 2.</p></Callout>}
          {spec.threshold === n && <Callout kind="caution"><p>Needing every key means losing any one key locks the coins forever. Consider {n - 1} of {n}.</p></Callout>}
          <div className="btn-row"><Button variant="primary" icon={<ArrowRight aria-hidden="true" />} onClick={() => setStep(1)}>Next: add the keys</Button></div>
        </section>
      )}

      {step === 1 && (
        <section className="stack" aria-labelledby="ms-keys">
          <h2 id="ms-keys">Add each key</h2>
          <Callout kind="info" title="Where to find these">
            <p>On each hardware wallet or wallet app, export the multisig key (sometimes called "multisig xpub" or "cosigner export"). It contains a fingerprint, a derivation path and an xpub. Zpub and Ypub are accepted too.</p>
          </Callout>
          {spec.cosigners.map((c, i) => (
            <fieldset key={i} className="stack">
              <legend>Key {i + 1} of {n}</legend>
              <div className="grid grid-3">
                <Field label="Name" htmlFor={`c-l-${i}`} hint="Where this key is kept, e.g. Home Coldcard"><input id={`c-l-${i}`} className="input" value={c.label} onChange={(e) => updateCosigner(i, { label: e.target.value })} /></Field>
                <Field label="Fingerprint" htmlFor={`c-f-${i}`} hint="8 characters, e.g. 73c5da0a"><input id={`c-f-${i}`} className="input mono" maxLength={8} value={c.fingerprint} onChange={(e) => updateCosigner(i, { fingerprint: e.target.value.trim() })} /></Field>
                <Field label="Derivation path" htmlFor={`c-p-${i}`}><input id={`c-p-${i}`} className="input mono" value={c.path} onChange={(e) => updateCosigner(i, { path: e.target.value })} /></Field>
              </div>
              <Field label="Extended public key (xpub)" htmlFor={`c-x-${i}`} hint="Never paste an xprv (private key) here.">
                <textarea id={`c-x-${i}`} className="textarea mono" style={{ minHeight: '4.5rem' }} value={c.xpub} spellCheck={false} onChange={(e) => updateCosigner(i, { xpub: e.target.value.trim() })} />
              </Field>
            </fieldset>
          ))}
          <div className="btn-row">
            <Button icon={<Plus aria-hidden="true" />} disabled={n >= 15} onClick={() => setN(n + 1)}>Add a key</Button>
            <Button icon={<Trash2 aria-hidden="true" />} disabled={n <= 2} onClick={() => setN(n - 1)}>Remove last key</Button>
          </div>
          {err && <Callout kind="danger" title="Please check" role="alert"><p>{err}</p></Callout>}
          <div className="btn-row">
            <Button icon={<ArrowLeft aria-hidden="true" />} onClick={() => setStep(0)}>Back</Button>
            <Button variant="primary" icon={<ArrowRight aria-hidden="true" />} busy={busy} onClick={check}>Next: check addresses</Button>
          </div>
        </section>
      )}

      {step === 2 && preview && (
        <section className="card stack" aria-labelledby="ms-check">
          <h2 id="ms-check">Check the first addresses on every device</h2>
          <p>Register this wallet on each hardware wallet (import the set-up file below), then confirm that each device shows the same first receive address. This proves every key was entered correctly.</p>
          <ol>
            {preview.first_addresses.map((a, i) => <li key={a} style={{ marginBottom: '0.5rem' }}><span className="addr-box" style={{ display: 'inline-block' }}><Chunked value={a} /></span>{i === 0 && <strong> (check this one)</strong>}</li>)}
          </ol>
          <Callout kind="caution" title="Back up the set-up file with every key">
            <p>To spend, you need {spec.threshold} keys <strong>and</strong> this set-up file (or the descriptor). Keep a copy with each key backup.</p>
          </Callout>
          <div className="btn-row">
            <Button icon={<Download aria-hidden="true" />} onClick={() => saveText(`${spec.name.replace(/[^\w-]+/g, '_')}-multisig.txt`, preview.config_file, [{ name: 'Multisig set-up', extensions: ['txt'] }])}>Save set-up file</Button>
            <Button icon={<Download aria-hidden="true" />} onClick={() => saveText(`${spec.name.replace(/[^\w-]+/g, '_')}-descriptor.txt`, `${preview.receive_descriptor}\n${preview.change_descriptor}\n`, [{ name: 'Descriptor', extensions: ['txt'] }])}>Save descriptors</Button>
          </div>
          <details><summary>Descriptors (advanced)</summary><pre className="log">{preview.receive_descriptor}{'\n'}{preview.change_descriptor}</pre></details>
          <div className="btn-row">
            <Button icon={<ArrowLeft aria-hidden="true" />} onClick={() => setStep(1)}>Back</Button>
            <Button variant="primary" icon={<ArrowRight aria-hidden="true" />} onClick={() => setStep(3)}>The addresses match</Button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="card stack" aria-labelledby="ms-create">
          <h2 id="ms-create">Create the wallet</h2>
          <p>A watch-only wallet named <strong>{spec.name}</strong> will be added to your node. It can receive and build transactions; the {spec.threshold} signatures come from your keys.</p>
          <label className="check">
            <input type="checkbox" checked={rescan} onChange={(e) => setRescan(e.target.checked)} />
            <span><strong>Search the whole blockchain for past payments.</strong> Only needed if this multisig was used before. This can take a long time.</span>
          </label>
          {err && <Callout kind="danger" title="Could not create the wallet" role="alert"><p>{err}</p></Callout>}
          {created ? (
            <Callout kind="success" title="Done">
              <p>The multisig wallet is open. Get a receive address and send a small test amount first.</p>
              <div className="btn-row"><Button variant="primary" onClick={() => navigate('receive')}>Receive</Button><Button onClick={() => navigate('dashboard')}>Overview</Button></div>
            </Callout>
          ) : (
            <div className="btn-row">
              <Button icon={<ArrowLeft aria-hidden="true" />} onClick={() => setStep(2)}>Back</Button>
              <Button variant="primary" size="lg" icon={<Users aria-hidden="true" />} busy={busy} onClick={create}>Create multisig wallet</Button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
