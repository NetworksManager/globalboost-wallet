// Offline paper wallet generator (port of the BSTY Paper Wallet features).
// Everything here runs locally: no backend call, no network request. Keys come from
// the operating system's random number generator and are never stored.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Brain, Download, Eye, EyeOff, ImagePlus, KeyRound, Layers, Printer, Puzzle, RefreshCw, Search, Sparkles, Trash2, WifiOff } from 'lucide-react';
import { hexToBytes } from '@noble/hashes/utils';
import { useApp } from '../../lib/appstate';
import { saveText } from '../../lib/api';
import { downsizeImage } from '../../lib/image';
import { PARAMS } from '../../lib/bsty/params';
import { bip38Decrypt, bip38Encrypt } from '../../lib/bsty/bip38';
import { brainWalletKey, combineKeyParts, decodeWif, encodeWif, generateKeyPair, isValidSecret, passphraseBits, walletFromKey, type WalletKeys } from '../../lib/bsty/keys';
import { combine, formatShare, parseShare, split } from '../../lib/bsty/shamir';
import type { Network } from '../../lib/types';
import { Button, Callout, Chunked, CopyButton, Field, PageHead, Pill, QrCode, Segmented, TabPanel, Tabs } from '../../ui';

type Tab = 'single' | 'paper' | 'bulk' | 'brain' | 'vanity' | 'split' | 'details';
type ArtFit = 'cover' | 'contain';

function Secret({ label, value, qrLabel }: { label: string; value: string; qrLabel: string }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="stack" style={{ justifyItems: 'center', textAlign: 'center' }}>
      <h3 style={{ color: 'var(--danger)', margin: 0 }}>{label}</h3>
      {shown ? <QrCode value={value} size={200} label={qrLabel} /> : <div className="qr" style={{ width: 228, height: 228, display: 'grid', placeItems: 'center', color: '#333', lineHeight: 1.4 }}>Hidden<br />until you choose Show</div>}
      <div className="addr-box" style={{ width: '100%', maxWidth: '26rem' }}>{shown ? <Chunked value={value} /> : '•'.repeat(24)}</div>
      <div className="btn-row" style={{ justifyContent: 'center' }}>
        <Button icon={shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />} onClick={() => setShown(!shown)} aria-pressed={shown}>{shown ? 'Hide' : 'Show private key'}</Button>
        {shown && <CopyButton text={value} label="Copy key" />}
      </div>
    </div>
  );
}

function WalletView({ w, secretLabel = 'Private key (keep secret)', secretValue }: { w: WalletKeys; secretLabel?: string; secretValue?: string }) {
  return (
    <div className="grid grid-2">
      <div className="stack" style={{ justifyItems: 'center', textAlign: 'center' }}>
        <h3 style={{ color: 'var(--success)', margin: 0 }}>Address (share to receive)</h3>
        <QrCode value={w.address} size={200} label={`QR code for address ${w.address}`} />
        <div className="addr-box" style={{ width: '100%', maxWidth: '26rem' }}><Chunked value={w.address} /></div>
        <CopyButton text={w.address} label="Copy address" />
      </div>
      <Secret label={secretLabel} value={secretValue ?? w.wif} qrLabel="QR code for the private key" />
    </div>
  );
}

/** The picture in the middle of a printed wallet: the user's own art, or the GlobalBoost icon. */
function WalletArt({ src, fit }: { src: string | null; fit: ArtFit }) {
  return src ? <img className="art" src={src} style={{ objectFit: fit }} alt="" /> : <img src="/brand/globalboost-icon.png" alt="" />;
}

/** Choose or paste a picture. It is made smaller before it is kept, and never leaves this computer. */
function ArtPicker({ src, fit, onSrc, onFit }: { src: string | null; fit: ArtFit; onSrc: (src: string | null) => void; onFit: (fit: ArtFit) => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const latest = useRef(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const use = async (file: File) => {
    const mine = ++latest.current;
    setBusy(true);
    setErr(null);
    try {
      const art = await downsizeImage(file);
      if (mine === latest.current) onSrc(art.src);
    } catch (e) {
      if (mine === latest.current) setErr((e as Error).message);
    } finally {
      if (mine === latest.current) setBusy(false);
    }
  };
  const pasted = useRef(use);
  pasted.current = use;

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (!file) return;
      e.preventDefault();
      pasted.current(file);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  return (
    <div className="field" role="group" aria-labelledby="pw-art-label">
      <span className="label" id="pw-art-label">Art on the wallet (optional)</span>
      <div className="row">
        <input ref={fileInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) use(f); }} />
        <Button id="pw-art" icon={<ImagePlus aria-hidden="true" />} busy={busy} aria-describedby="pw-art-hint" onClick={() => fileInput.current?.click()}>{src ? 'Change art' : 'Add art'}</Button>
        {src && (
          <>
            <Button icon={<Trash2 aria-hidden="true" />} disabled={busy} onClick={() => { onSrc(null); setErr(null); document.getElementById('pw-art')?.focus(); }}>Remove art</Button>
            <Segmented<ArtFit> label="How the art fits" value={fit} onChange={onFit} options={[{ id: 'cover', label: 'Fill the frame' }, { id: 'contain', label: 'Show it all' }]} />
          </>
        )}
        <span aria-live="polite">{busy ? 'Preparing the picture...' : ''}</span>
      </div>
      {err
        ? <div className="error" role="alert"><AlertTriangle size={18} aria-hidden="true" /> {err}</div>
        : <div className="hint" id="pw-art-hint">Choose a picture, or paste one, to print it in place of the GlobalBoost logo. Large photos are made smaller. The picture stays on this computer and is forgotten when you leave this screen.</div>}
    </div>
  );
}

function PrintableWallet({ w, secret, bip38, art }: { w: WalletKeys; secret: string; bip38: boolean; art: ReactNode }) {
  return (
    <div className="paper">
      <div className="side">
        <div className="label">Load and verify</div>
        <QrCode value={w.address} size={150} label={`Address ${w.address}`} />
        <div className="val">{w.address}</div>
      </div>
      <div className="mid">
        {art}
        <div style={{ fontWeight: 700 }}>GlobalBoost (BSTY)</div>
        <div className="warn">{bip38 ? 'BIP38 encrypted: you need the passphrase to spend.' : 'Anyone with the private key can spend. Keep it secret.'}</div>
      </div>
      <div className="side">
        <div className="label">{bip38 ? 'Encrypted private key' : 'Private key: spend'}</div>
        <QrCode value={secret} size={150} label="Private key" />
        <div className="val">{secret}</div>
      </div>
    </div>
  );
}

export function PaperWallet() {
  const { settings, navigate, toast } = useApp();
  const network = (settings?.node.network ?? 'mainnet') as Network;
  const p = PARAMS[network];
  const [tab, setTab] = useState<Tab>('single');

  // Single
  const [single, setSingle] = useState<WalletKeys>(() => walletFromKey(generateKeyPair(true), p));

  // Paper
  const [count, setCount] = useState(3);
  const [useBip38, setUseBip38] = useState(false);
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [sheet, setSheet] = useState<{ w: WalletKeys; secret: string }[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [artSrc, setArtSrc] = useState<string | null>(null);
  const [artFit, setArtFit] = useState<ArtFit>('cover');

  // Bulk
  const [bulkN, setBulkN] = useState(10);
  const [bulk, setBulk] = useState<WalletKeys[]>([]);

  // Brain
  const [phrase, setPhrase] = useState('');
  const [phrase2, setPhrase2] = useState('');
  const [brain, setBrain] = useState<WalletKeys | null>(null);

  // Vanity
  const [part1, setPart1] = useState('');
  const [part2, setPart2] = useState('');
  const [vanityMode, setVanityMode] = useState<'add' | 'multiply'>('add');
  const [vanity, setVanity] = useState<WalletKeys | null>(null);
  const [vanityErr, setVanityErr] = useState<string | null>(null);

  // Split
  const [splitKey, setSplitKey] = useState('');
  const [needed, setNeeded] = useState(2);
  const [total, setTotal] = useState(3);
  const [shares, setShares] = useState<string[]>([]);
  const [joinText, setJoinText] = useState('');
  const [joined, setJoined] = useState<WalletKeys | null>(null);
  const [splitErr, setSplitErr] = useState<string | null>(null);

  // Details
  const [detailIn, setDetailIn] = useState('');
  const [detailPass, setDetailPass] = useState('');
  const [detail, setDetail] = useState<{ w: WalletKeys; legacy: boolean; legacyForms: string[] } | null>(null);
  const [detailErr, setDetailErr] = useState<string | null>(null);

  const bits = useMemo(() => passphraseBits(phrase), [phrase]);

  const makeSheet = async () => {
    if (useBip38 && (pass.length < 8 || pass !== pass2)) return toast('error', 'Enter the same passphrase twice (at least 8 characters).');
    setProgress(0);
    const out: { w: WalletKeys; secret: string }[] = [];
    for (let i = 0; i < count; i++) {
      const k = generateKeyPair(true);
      const w = walletFromKey(k, p);
      const secret = useBip38 ? await bip38Encrypt(k, pass, p, (x) => setProgress((i + x) / count)) : w.wif;
      out.push({ w, secret });
      setProgress((i + 1) / count);
    }
    setSheet(out);
    setProgress(null);
  };

  return (
    <>
      <PageHead
        title="Paper wallet"
        intro="Create GlobalBoost wallets on paper for gifts, savings or cold storage. Everything happens on this computer, with no connection to anything."
        helpTopic="paper-wallet"
        onHelp={(t) => navigate('help', { helpTopic: t })}
        actions={<Pill kind="ok" icon={<WifiOff aria-hidden="true" />} tip="This screen never uses the network. For large amounts, disconnect from the internet before generating.">Offline</Pill>}
      />
      <div className="no-print" style={{ marginBottom: '1rem' }}>
        <Callout kind="caution" title="Private keys control the coins">
          <p>Anyone who sees a private key can take the coins. Generate keys with nobody watching, print on a printer you trust, and never photograph or email them. For large amounts, unplug the network cable first.</p>
        </Callout>
      </div>
      <Tabs<Tab>
        label="Paper wallet tools"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'single', label: 'Single wallet', icon: <KeyRound aria-hidden="true" /> },
          { id: 'paper', label: 'Print wallets', icon: <Printer aria-hidden="true" /> },
          { id: 'bulk', label: 'Bulk', icon: <Layers aria-hidden="true" /> },
          { id: 'brain', label: 'Brain wallet', icon: <Brain aria-hidden="true" /> },
          { id: 'vanity', label: 'Vanity', icon: <Sparkles aria-hidden="true" /> },
          { id: 'split', label: 'Split key', icon: <Puzzle aria-hidden="true" /> },
          { id: 'details', label: 'Check a key', icon: <Search aria-hidden="true" /> },
        ]}
      />

      {tab === 'single' && (
        <TabPanel id="single">
          <section className="card stack">
            <div className="row"><p className="muted" style={{ margin: 0 }}>A legacy address (starts with Y or X) and its private key in the format GlobalBoost Core 25 imports.</p><span className="spacer" /><Button icon={<RefreshCw aria-hidden="true" />} onClick={() => setSingle(walletFromKey(generateKeyPair(true), p))}>New wallet</Button></div>
            <WalletView w={single} />
          </section>
        </TabPanel>
      )}

      {tab === 'paper' && (
        <TabPanel id="paper">
          <section className="card stack no-print">
            <div className="grid grid-2">
              <Field label="How many wallets" htmlFor="pw-n" hint="Three fit on one page."><input id="pw-n" className="input num" type="number" min={1} max={30} value={count} onChange={(e) => setCount(Math.max(1, Math.min(30, Number(e.target.value) || 1)))} /></Field>
              <div className="field">
                <label className="check"><input type="checkbox" checked={useBip38} onChange={(e) => setUseBip38(e.target.checked)} /><span><strong>Protect with a passphrase (BIP38)</strong><br /><span className="muted">The printed key is useless without the passphrase. Do not forget it.</span></span></label>
              </div>
            </div>
            {useBip38 && (
              <div className="grid grid-2">
                <Field label="Passphrase" htmlFor="pw-p"><input id="pw-p" type="password" className="input" value={pass} onChange={(e) => setPass(e.target.value)} /></Field>
                <Field label="Passphrase again" htmlFor="pw-p2" error={pass2 && pass !== pass2 ? 'Passphrases differ.' : null}><input id="pw-p2" type="password" className="input" value={pass2} onChange={(e) => setPass2(e.target.value)} /></Field>
              </div>
            )}
            <ArtPicker src={artSrc} fit={artFit} onSrc={setArtSrc} onFit={setArtFit} />
            <div className="btn-row">
              <Button variant="primary" icon={<Sparkles aria-hidden="true" />} busy={progress !== null} onClick={makeSheet}>Generate</Button>
              {sheet.length > 0 && <Button icon={<Printer aria-hidden="true" />} onClick={() => window.print()}>Print</Button>}
              {progress !== null && <span aria-live="polite">Encrypting... {Math.round(progress * 100)}%</span>}
            </div>
          </section>
          {sheet.length > 0 && (
            <div className="stack no-print" style={{ marginTop: '1rem' }}>
              <h2>Preview</h2>
              {sheet.slice(0, 3).map((s) => (
                <div key={s.w.address} className="paper-preview">
                  <div className="side"><div className="label">Address</div><QrCode value={s.w.address} size={130} label={`Address ${s.w.address}`} /><div className="val">{s.w.address}</div></div>
                  <div className="mid"><WalletArt src={artSrc} fit={artFit} /><strong>GlobalBoost (BSTY)</strong></div>
                  <div className="side"><div className="label">{useBip38 ? 'Encrypted key' : 'Private key'}</div><div className="qr" style={{ width: 158, height: 158, display: 'grid', placeItems: 'center', color: '#333', lineHeight: 1.4 }}>Shown when printed</div><div className="val">{'•'.repeat(20)}</div></div>
                </div>
              ))}
              {sheet.length > 3 && <p className="muted">and {sheet.length - 3} more on the printout.</p>}
            </div>
          )}
          <div className="print-only print-sheet">
            {sheet.map((s) => <PrintableWallet key={s.w.address} w={s.w} secret={s.secret} bip38={useBip38} art={<WalletArt src={artSrc} fit={artFit} />} />)}
          </div>
        </TabPanel>
      )}

      {tab === 'bulk' && (
        <TabPanel id="bulk">
          <section className="card stack">
            <p className="muted">Many addresses at once, for example to give each customer or gift a different address. Saved as a CSV file (index, address, private key).</p>
            <div className="row">
              <Field label="Number of wallets" htmlFor="bulk-n"><input id="bulk-n" className="input num" type="number" min={1} max={1000} value={bulkN} onChange={(e) => setBulkN(Math.max(1, Math.min(1000, Number(e.target.value) || 1)))} /></Field>
              <Button variant="primary" onClick={() => setBulk(Array.from({ length: bulkN }, () => walletFromKey(generateKeyPair(true), p)))}>Generate</Button>
              {bulk.length > 0 && <Button icon={<Download aria-hidden="true" />} onClick={() => saveText('bsty-bulk-wallets.csv', 'index,address,private_key\n' + bulk.map((w, i) => `${i + 1},${w.address},${w.wif}`).join('\n') + '\n', [{ name: 'CSV', extensions: ['csv'] }])}>Save CSV</Button>}
            </div>
            {bulk.length > 0 && <p><strong>{bulk.length}</strong> wallets ready. The file contains private keys: store it encrypted or offline, and delete it when done.</p>}
          </section>
        </TabPanel>
      )}

      {tab === 'brain' && (
        <TabPanel id="brain">
          <section className="card stack">
            <Callout kind="danger" title="Brain wallets are risky">
              <p>Attackers try billions of phrases every second, including quotes, song lines and anything people tend to pick. Only use a long phrase of random words that you did not choose yourself. A normal paper wallet is safer.</p>
            </Callout>
            <Field label="Passphrase" htmlFor="br-p" hint={`Estimated strength: ${bits} bits. Aim for at least 128.`} error={phrase && bits < 80 ? 'Far too weak: it would be guessed quickly.' : null}>
              <input id="br-p" type="password" className="input" value={phrase} onChange={(e) => { setPhrase(e.target.value); setBrain(null); }} />
            </Field>
            <Field label="Passphrase again" htmlFor="br-p2" error={phrase2 && phrase !== phrase2 ? 'Passphrases differ.' : null}><input id="br-p2" type="password" className="input" value={phrase2} onChange={(e) => setPhrase2(e.target.value)} /></Field>
            <div><Button variant="primary" disabled={!phrase || phrase !== phrase2 || bits < 80} onClick={() => setBrain(walletFromKey(brainWalletKey(phrase), p))}>Make brain wallet</Button></div>
            {brain && <WalletView w={brain} />}
          </section>
        </TabPanel>
      )}

      {tab === 'vanity' && (
        <TabPanel id="vanity">
          <section className="card stack">
            <p className="muted">For split-key vanity addresses: you keep one private key part, a vanity search service finds the other. Combine them here, offline, to get the final key.</p>
            <Field label="Your private key part (WIF or 64 hex characters)" htmlFor="v1"><input id="v1" type="password" className="input mono" value={part1} onChange={(e) => setPart1(e.target.value)} /></Field>
            <Field label="Solved private key part from the vanity service" htmlFor="v2"><input id="v2" type="password" className="input mono" value={part2} onChange={(e) => setPart2(e.target.value)} /></Field>
            <div className="row">
              <label className="check"><input type="radio" name="vm" checked={vanityMode === 'add'} onChange={() => setVanityMode('add')} /><span>Add (most services)</span></label>
              <label className="check"><input type="radio" name="vm" checked={vanityMode === 'multiply'} onChange={() => setVanityMode('multiply')} /><span>Multiply</span></label>
            </div>
            <div><Button variant="primary" onClick={() => {
              setVanityErr(null);
              try {
                const read = (s: string) => /^[0-9a-f]{64}$/i.test(s.trim()) ? hexToBytes(s.trim()) : decodeWif(s, p).secret;
                const secret = combineKeyParts(read(part1), read(part2), vanityMode);
                setVanity(walletFromKey({ secret, compressed: true }, p));
              } catch (e) { setVanityErr((e as Error).message); setVanity(null); }
            }}>Combine</Button></div>
            {vanityErr && <Callout kind="danger" role="alert"><p>{vanityErr}</p></Callout>}
            {vanity && <WalletView w={vanity} />}
          </section>
        </TabPanel>
      )}

      {tab === 'split' && (
        <TabPanel id="split">
          <div className="grid grid-2">
            <section className="card stack" aria-labelledby="sp-h">
              <h2 id="sp-h">Split a key into shares</h2>
              <p className="muted">Give shares to people or places you trust. Any {needed} of the {total} shares rebuild the key; fewer reveal nothing.</p>
              <Field label="Private key to split (leave empty to make a new one)" htmlFor="sp-k"><input id="sp-k" type="password" className="input mono" value={splitKey} onChange={(e) => setSplitKey(e.target.value)} /></Field>
              <div className="grid grid-2">
                <Field label="Shares needed" htmlFor="sp-m"><input id="sp-m" className="input num" type="number" min={2} max={total} value={needed} onChange={(e) => setNeeded(Math.max(2, Math.min(total, Number(e.target.value) || 2)))} /></Field>
                <Field label="Total shares" htmlFor="sp-n"><input id="sp-n" className="input num" type="number" min={2} max={16} value={total} onChange={(e) => { const t = Math.max(2, Math.min(16, Number(e.target.value) || 2)); setTotal(t); setNeeded(Math.min(needed, t)); }} /></Field>
              </div>
              <div><Button variant="primary" onClick={() => {
                setSplitErr(null);
                try {
                  const k = splitKey.trim() ? decodeWif(splitKey, p) : generateKeyPair(true);
                  setShares(split(k.secret, needed, total).map(formatShare));
                  if (!splitKey.trim()) toast('info', `New key created. Its address is ${walletFromKey(k, p).address}`);
                } catch (e) { setSplitErr((e as Error).message); }
              }}>Split</Button></div>
              {splitErr && <Callout kind="danger" role="alert"><p>{splitErr}</p></Callout>}
              {shares.length > 0 && (
                <ol className="stack" style={{ paddingLeft: '1.25rem' }}>
                  {shares.map((s) => <li key={s}><div className="addr-box mono small" style={{ wordBreak: 'break-all' }}>{s}</div></li>)}
                </ol>
              )}
            </section>
            <section className="card stack" aria-labelledby="jn-h">
              <h2 id="jn-h">Rebuild a key from shares</h2>
              <Field label="Shares, one per line" htmlFor="jn-t"><textarea id="jn-t" className="textarea mono" value={joinText} onChange={(e) => setJoinText(e.target.value)} /></Field>
              <div><Button variant="primary" onClick={() => {
                setSplitErr(null);
                try {
                  const secret = combine(joinText.split(/\s+/).filter(Boolean).map(parseShare));
                  if (!isValidSecret(secret)) throw new Error('The shares do not form a valid key.');
                  setJoined(walletFromKey({ secret, compressed: true }, p));
                } catch (e) { setSplitErr((e as Error).message); setJoined(null); }
              }}>Rebuild key</Button></div>
              {joined && <WalletView w={joined} />}
            </section>
          </div>
        </TabPanel>
      )}

      {tab === 'details' && (
        <TabPanel id="details">
          <section className="card stack">
            <p className="muted">Check a private key from any GlobalBoost paper wallet, including keys printed for GlobalBoost-Y 0.16 or 0.17 (they start with 7, 8 or X) and BIP38 encrypted keys (6P...). The key is shown in today's format for import.</p>
            <Field label="Private key" htmlFor="dt-k" error={detailErr}><input id="dt-k" type="password" className="input mono" value={detailIn} onChange={(e) => setDetailIn(e.target.value)} /></Field>
            {detailIn.trim().startsWith('6P') && <Field label="BIP38 passphrase" htmlFor="dt-p"><input id="dt-p" type="password" className="input" value={detailPass} onChange={(e) => setDetailPass(e.target.value)} /></Field>}
            <div><Button variant="primary" onClick={async () => {
              setDetailErr(null); setDetail(null);
              try {
                const t = detailIn.trim();
                const k = t.startsWith('6P') ? { ...(await bip38Decrypt(t, detailPass, p)), legacy: false } : decodeWif(t, p);
                const legacyForms = p.legacyWif.map((v) => encodeWif(k, p, v));
                setDetail({ w: walletFromKey(k, p), legacy: 'legacy' in k && !!k.legacy, legacyForms });
              } catch (e) { setDetailErr((e as Error).message); }
            }}>Show details</Button></div>
            {detail && (
              <>
                {detail.legacy && <Callout kind="info" title="Older key format"><p>This key was written by GlobalBoost-Y 0.16/0.17. Below it is shown in the format GlobalBoost Core 25 imports. Both control the same address.</p></Callout>}
                <WalletView w={detail.w} secretLabel="Private key (current format)" />
                <details><summary>Other formats</summary>
                  <dl className="kv small">
                    <dt>Hex</dt><dd className="mono">{detail.w.hex}</dd>
                    <dt>Public key</dt><dd className="mono">{detail.w.publicKey}</dd>
                    {detail.legacyForms.map((f, i) => <div key={f} style={{ display: 'contents' }}><dt>{i === 0 ? 'GlobalBoost-Y 0.17' : 'GlobalBoost-Y 0.16'}</dt><dd className="mono">{f}</dd></div>)}
                  </dl>
                </details>
                <p className="small muted">To spend: open Wallets &gt; Import a paper wallet, paste the key, then send the coins to a new address.</p>
              </>
            )}
          </section>
        </TabPanel>
      )}
      <p className="small faint no-print" style={{ marginTop: '1.5rem' }}>Same key formats as the BSTY Paper Wallet (paperwallet.globalboost.ai). Split shares use this wallet's own format (bstyss1).</p>
    </>
  );
}
