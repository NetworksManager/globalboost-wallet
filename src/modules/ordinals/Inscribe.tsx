// Inscribe from the wallet: write text, an image or any file (or point to another
// inscription) into a boost, publicly or as a private note, alone or in a batch, with an
// optional parent. Then review the commit and every reveal as transactions, sign with
// the wallet, and broadcast now or later.
import { useEffect, useMemo, useRef, useState } from 'react';
import { base64 } from '@scure/base';
import {
  ArrowRight, Clock, Download, Eye, EyeOff, FileUp, Gem, KeyRound, Lock, PenLine, Plus, Radio, RotateCcw, Trash2, Upload, Video, X,
} from 'lucide-react';
import { useApp, withUnlock, type InscribeHandoff } from '../../lib/appstate';
import { api, isTauri, pickFile, saveText } from '../../lib/api';
import { decodeAddress } from '../../lib/bsty/address';
import { PARAMS } from '../../lib/bsty/params';
import { dateTime, formatAmount, formatBytes, shortId } from '../../lib/format';
import { downsizeImage, imageSize, isStillPicture, MAX_SIDE } from '../../lib/image';
import { useLoad } from '../../lib/useLoad';
import type { InscribeDraft, InscribeItemRequest, InscribeRecord, InscriptionCard, Network } from '../../lib/types';
import { Button, Callout, Chunked, CopyButton, Dialog, Empty, Field, Pill, QrCode, Segmented } from '../../ui';
import { PsbtDetails } from '../wallet/PsbtDetails';
import { InscriptionContent, kindFor } from './Viewer';

/** Largest content one standard reveal holds (bsty_ordinals::inscribe::MAX_CONTENT_BYTES). */
export const MAX_CONTENT = 390_000;
/** Pictures are resized to this, so they also fit after they are padded and encrypted as a private note. */
const RESIZED_CONTENT = 370_000;
const TEXT_FORMATS = [
  { id: 'text/plain;charset=utf-8', label: 'Plain text' },
  { id: 'text/markdown;charset=utf-8', label: 'Markdown' },
  { id: 'application/json', label: 'JSON' },
  { id: 'text/html;charset=utf-8', label: 'HTML' },
  { id: 'image/svg+xml', label: 'SVG' },
] as const;
type TextFormat = (typeof TEXT_FORMATS)[number]['id'];

const EXT_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
  txt: 'text/plain;charset=utf-8', md: 'text/markdown;charset=utf-8', html: 'text/html;charset=utf-8', htm: 'text/html;charset=utf-8',
  json: 'application/json', pdf: 'application/pdf', mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm', glb: 'model/gltf-binary',
};

interface ItemFile { name: string; size: number; b64: string; url: string | null }

/** A picture that was too big and got a smaller copy. */
interface ResizedPicture {
  using: 'smaller' | 'original';
  smaller: { file: ItemFile; contentType: string };
  /** Null when the original is over the limit of one inscription. */
  original: { file: ItemFile; contentType: string } | null;
  from: { width: number; height: number; size: number };
  to: { width: number; height: number };
}

interface ItemState {
  key: number;
  kind: 'text' | 'file' | 'delegate';
  text: string;
  format: TextFormat;
  file: ItemFile | null;
  contentType: string;
  resized: ResizedPicture | null;
  delegate: string;
  destMode: 'mine' | 'other';
  destination: string;
  privacy: 'public' | 'private';
  recipients: string;
  includeSelf: boolean;
  usePassphrase: boolean;
  passphrase: string;
  passphrase2: string;
  pad: boolean;
  metadata: string;
  metaprotocol: string;
}

let nextKey = 1;
const newItem = (): ItemState => ({
  key: nextKey++, kind: 'text', text: '', format: 'text/plain;charset=utf-8', file: null, contentType: '', resized: null, delegate: '',
  destMode: 'mine', destination: '', privacy: 'public', recipients: '', includeSelf: true, usePassphrase: false, passphrase: '', passphrase2: '', pad: true,
  metadata: '', metaprotocol: '',
});

/** The form as another screen filled it in: a private note for the given messaging keys, sent to someone else. */
function itemFromHandoff(h: InscribeHandoff): ItemState {
  const base = newItem();
  const content: Partial<ItemState> = h.file
    ? { kind: 'file', file: { name: h.file.name, size: h.file.size, b64: h.file.b64, url: null }, contentType: h.file.contentType }
    : { kind: 'text', text: h.text ?? '' };
  return { ...base, ...content, privacy: 'private', recipients: h.recipients.join('\n'), includeSelf: true, destMode: h.keep ? 'mine' : 'other' };
}

const utf8 = (s: string) => new TextEncoder().encode(s);

function itemBytes(it: ItemState): number {
  if (it.kind === 'text') return utf8(it.text).length;
  if (it.kind === 'file') return it.file?.size ?? 0;
  return 0;
}

/** Problems shown next to the item before anything is sent to the wallet. */
function itemErrors(it: ItemState, network: Network): Record<string, string> {
  const e: Record<string, string> = {};
  if (it.kind === 'text' && !it.text.trim()) e.text = 'Write something to inscribe.';
  if (it.kind === 'text' && it.format === 'application/json' && it.text.trim()) {
    try { JSON.parse(it.text); } catch { e.text = 'This is not valid JSON.'; }
  }
  if (it.kind === 'file' && !it.file) e.file = 'Choose a file.';
  if (it.kind === 'file' && it.file && !/^[\x21-\x7e]+\/[\x20-\x7e]+$/.test(it.contentType.trim())) e.contentType = 'Choose a content type such as image/png.';
  if (it.kind === 'delegate' && !/^[0-9a-f]{64}i\d+$/.test(it.delegate.trim())) e.delegate = 'An inscription id looks like <64 hex characters>i0.';
  if (itemBytes(it) > MAX_CONTENT) e.size = `This is ${formatBytes(itemBytes(it))}; one inscription holds at most ${formatBytes(MAX_CONTENT)}.`;
  if (it.destMode === 'other') {
    if (!it.destination.trim()) e.destination = 'Paste the address that should receive it.';
    else { try { decodeAddress(it.destination.trim(), PARAMS[network]); } catch (x) { e.destination = (x as Error).message; } }
  }
  if (it.privacy === 'private') {
    if (it.kind === 'delegate') e.privacy = 'A delegate has no content of its own to keep private.';
    if (it.usePassphrase) {
      if (it.passphrase.length < 12) e.passphrase = 'Use at least 12 characters; a few random words work well.';
      else if (it.passphrase !== it.passphrase2) e.passphrase2 = 'The two passphrases differ.';
    } else {
      const bad = it.recipients.split(/\s+/).filter((r) => r && !/^gbmsg1[02-9ac-hj-np-z]{50,}$/.test(r));
      if (bad.length) e.recipients = `${shortId(bad[0], 10)} is not a messaging key (they start with gbmsg1).`;
      else if (!it.includeSelf && !it.recipients.trim()) e.recipients = 'Add at least one messaging key, or let yourself read it.';
    }
  }
  if (it.metadata.trim()) {
    try { JSON.parse(it.metadata); } catch { e.metadata = 'Metadata must be valid JSON, for example {"name": "My art"}.'; }
  }
  return e;
}

const toBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => { const data = String(reader.result); resolve(data.slice(data.indexOf(',') + 1)); };
  reader.onerror = () => reject(new Error('This file could not be read. Try again, or copy it somewhere else first.'));
  reader.readAsDataURL(blob);
});

/**
 * The chosen file, ready to inscribe. A photo that is over the limit of one inscription or
 * larger than MAX_SIDE gets a smaller copy, which is used unless the user picks the original.
 * Every other file is kept byte for byte.
 */
async function readItemFile(f: File): Promise<Pick<ItemState, 'file' | 'contentType' | 'resized'>> {
  const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
  const contentType = EXT_TYPES[ext] ?? (f.type || 'application/octet-stream');
  const original = async () => ({ file: { name: f.name, size: f.size, b64: await toBase64(f), url: contentType.startsWith('image/') ? URL.createObjectURL(f) : null }, contentType });
  try {
    const picture = new Blob([f], { type: contentType });
    const from = (await isStillPicture(f, contentType)) ? await imageSize(picture) : null;
    if (from && (f.size > MAX_CONTENT || Math.max(from.width, from.height) > MAX_SIDE)) {
      const small = await downsizeImage(picture, { maxBytes: RESIZED_CONTENT });
      if (small.bytes < f.size) {
        const smaller = { file: { name: f.name, size: small.bytes, b64: small.src.slice(small.src.indexOf(',') + 1), url: small.src }, contentType: small.type };
        const resized: ResizedPicture = {
          using: 'smaller', smaller, original: f.size <= MAX_CONTENT ? await original() : null,
          from: { ...from, size: f.size }, to: { width: small.width, height: small.height },
        };
        return { ...smaller, resized };
      }
    }
  } catch { /* This web view can't open the picture: keep the file as it is. */ }
  return { ...(await original()), resized: null };
}

function toRequest(it: ItemState): InscribeItemRequest {
  const body = it.kind === 'text' ? base64.encode(utf8(it.text)) : it.kind === 'file' ? it.file?.b64 ?? null : null;
  return {
    content_type: it.kind === 'text' ? it.format : it.kind === 'file' ? it.contentType.trim() : null,
    body_base64: body,
    destination: it.destMode === 'other' ? it.destination.trim() : null,
    metadata_json: it.metadata.trim() || null,
    metaprotocol: it.metaprotocol.trim() || null,
    delegate: it.kind === 'delegate' ? it.delegate.trim() : null,
    private: it.privacy === 'private'
      ? { recipients: it.recipients.split(/\s+/).filter(Boolean), include_self: it.includeSelf, passphrase: it.usePassphrase ? it.passphrase : null, pad: it.pad }
      : null,
  };
}

function ItemEditor({ it, n, total, network, onChange, onRemove, showErrors }: {
  it: ItemState; n: number; total: number; network: Network; onChange: (p: Partial<ItemState>) => void; onRemove: () => void; showErrors: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const errs = showErrors ? itemErrors(it, network) : {};
  const p = `item${it.key}`;
  let notTaproot = false;
  if (it.destMode === 'other' && it.destination.trim()) {
    try { notTaproot = decodeAddress(it.destination.trim(), PARAMS[network]).kind !== 'p2tr'; } catch { /* shown as error */ }
  }
  const latest = useRef(0);
  const [reading, setReading] = useState(false);
  const [readErr, setReadErr] = useState<string | null>(null);
  const readFile = async (f: File) => {
    const mine = ++latest.current;
    for (const old of [it.file, it.resized?.original?.file]) if (old?.url) URL.revokeObjectURL(old.url);
    onChange({ file: null, contentType: '', resized: null });
    setReading(true);
    setReadErr(null);
    try {
      const read = await readItemFile(f);
      if (mine === latest.current) onChange(read);
    } catch (e) {
      if (mine === latest.current) setReadErr((e as Error).message);
    } finally {
      if (mine === latest.current) setReading(false);
    }
  };
  const bytes = itemBytes(it);
  const kind = it.kind === 'text' ? kindFor(it.format) : kindFor(it.contentType);
  return (
    <section className="card stack" aria-labelledby={`${p}-h`}>
      <div className="card-head">
        <h3 id={`${p}-h`}>{total > 1 ? `Inscription ${n + 1}` : 'What to inscribe'}</h3>
        {total > 1 && <Button size="sm" variant="ghost" icon={<X aria-hidden="true" />} onClick={onRemove}>Remove inscription {n + 1}</Button>}
      </div>
      <Segmented
        label={`Kind of content for inscription ${n + 1}`}
        value={it.kind}
        onChange={(kind) => onChange({ kind })}
        options={[
          { id: 'text', label: 'Text' },
          { id: 'file', label: 'Image or file' },
          { id: 'delegate', label: 'Point to another', tip: 'A delegate shows the content of an existing inscription without uploading it again, so it costs much less.' },
        ]}
      />
      {it.kind === 'text' && (
        <>
          <Field label="Format" htmlFor={`${p}-fmt`}>
            <select id={`${p}-fmt`} className="input" value={it.format} onChange={(e) => onChange({ format: e.target.value as TextFormat })}>
              {TEXT_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </Field>
          <Field label="Text" htmlFor={`${p}-text`} error={errs.text ?? errs.size} hint={`${formatBytes(bytes)}. Every byte is stored on chain and paid for.`}>
            <textarea id={`${p}-text`} className="textarea" rows={6} value={it.text} onChange={(e) => onChange({ text: e.target.value })} spellCheck={it.format.startsWith('text/plain') || it.format.startsWith('text/markdown')} />
          </Field>
        </>
      )}
      {it.kind === 'file' && (
        <>
          <div className="row">
            <input ref={fileInput} id={`${p}-file`} type="file" className="sr-only" aria-label="File to inscribe" onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f); e.target.value = ''; }} />
            <Button icon={<FileUp aria-hidden="true" />} busy={reading} onClick={() => fileInput.current?.click()}>{it.file ? 'Choose another file' : 'Choose a file'}</Button>
            {it.file ? <span><strong>{it.file.name}</strong> <span className="muted">({formatBytes(it.file.size)})</span></span> : <span className="muted">Images (PNG, JPG, WebP, GIF, SVG), text, HTML, JSON, PDF, audio, video or 3D models. Large photos are made smaller to fit; animations and SVG files are kept as they are.</span>}
            <span aria-live="polite">{reading ? 'Reading the file...' : ''}</span>
          </div>
          {it.resized && (
            <Callout kind="info" title={it.resized.using === 'smaller' ? 'This picture was made smaller' : 'The original will be inscribed'}>
              <p>
                The original is {it.resized.from.width} × {it.resized.from.height} pixels ({formatBytes(it.resized.from.size)}). The smaller copy is {it.resized.to.width} × {it.resized.to.height} pixels ({formatBytes(it.resized.smaller.file.size)}).{' '}
                {it.resized.original
                  ? 'The smaller copy costs less to inscribe. It also leaves out hidden camera data, such as where a photo was taken. The original keeps it.'
                  : `The original does not fit: one inscription holds at most ${formatBytes(MAX_CONTENT)}. The copy leaves out hidden camera data, such as where a photo was taken.`}
              </p>
              {it.resized.original && (
                <Segmented
                  label={`Version of the picture to inscribe${total > 1 ? ` as inscription ${n + 1}` : ''}`}
                  value={it.resized.using}
                  onChange={(using) => { const r = it.resized!; const v = using === 'original' ? r.original! : r.smaller; onChange({ ...v, resized: { ...r, using } }); }}
                  options={[{ id: 'smaller', label: 'Smaller copy' }, { id: 'original', label: 'Original' }]}
                />
              )}
            </Callout>
          )}
          {readErr && <div className="field"><div className="error" role="alert">{readErr}</div></div>}
          {(errs.file || errs.size) && <div className="field"><div className="error" role="alert">{errs.file ?? errs.size}</div></div>}
          {it.file && (
            <Field label="Content type" htmlFor={`${p}-ct`} error={errs.contentType} hint="How viewers show it. Detected from the file name; change it only if you know it is wrong.">
              <input id={`${p}-ct`} className="input mono" value={it.contentType} onChange={(e) => onChange({ contentType: e.target.value })} />
            </Field>
          )}
          {it.file?.url && (
            <div className="ins-thumb" style={{ maxWidth: 220, borderRadius: 12, border: '1px solid var(--border)' }}>
              <InscriptionContent id="preview" kind={kind} number={0} localImage={it.file.url} label={`Preview of ${it.file.name}`} compact />
            </div>
          )}
          {bytes > 100_000 && bytes <= MAX_CONTENT && <Callout kind="caution"><p>Large files cost more to inscribe. Consider compressing the image or using a delegate.</p></Callout>}
        </>
      )}
      {it.kind === 'delegate' && (
        <Field label="Inscription to show" htmlFor={`${p}-del`} error={errs.delegate} hint="Its id, such as 6fb9...2799i0. Viewers show that inscription's content for this one.">
          <input id={`${p}-del`} className="input mono" value={it.delegate} onChange={(e) => onChange({ delegate: e.target.value })} />
        </Field>
      )}

      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="label">Who receives it</legend>
        <Segmented label={`Receiver of inscription ${n + 1}`} value={it.destMode} onChange={(destMode) => onChange({ destMode })} options={[{ id: 'mine', label: 'This wallet' }, { id: 'other', label: 'Another address' }]} />
        {it.destMode === 'mine' && <p className="small muted">A new Taproot address of this wallet. The coin holding it is frozen so it is never spent by accident.</p>}
        {it.destMode === 'other' && (
          <Field label="Receiving address" htmlFor={`${p}-dest`} error={errs.destination} hint="Use the recipient's Ordinals (Taproot, gb1p...) address.">
            <input id={`${p}-dest`} className="input mono" value={it.destination} onChange={(e) => onChange({ destination: e.target.value })} />
          </Field>
        )}
        {notTaproot && <Callout kind="caution"><p>This is not a Taproot address. Make sure the recipient's wallet understands inscriptions, or it may spend this one by accident.</p></Callout>}
      </fieldset>

      {it.kind !== 'delegate' && (
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="label">Public or private</legend>
          <Segmented label={`Visibility of inscription ${n + 1}`} value={it.privacy} onChange={(privacy) => onChange({ privacy })} options={[{ id: 'public', label: 'Public' }, { id: 'private', label: 'Private note' }]} />
          {it.privacy === 'public' ? (
            <p className="small muted"><Eye size={16} aria-hidden="true" /> Anyone can read a public inscription, forever. Do not inscribe anything you may want to take back.</p>
          ) : (
            <>
              <Callout kind="info" title="What a private note hides">
                <p>The content, its real type and its metadata are encrypted on this computer before anything is sent. The chain shows only that a private note exists, roughly how big it is, how many keys can open it, and where it was sent.</p>
              </Callout>
              <label className="check"><input type="checkbox" checked={it.usePassphrase} onChange={(e) => onChange({ usePassphrase: e.target.checked })} /><span>Lock it with a passphrase instead of messaging keys</span></label>
              {it.usePassphrase ? (
                <div className="grid grid-2">
                  <Field label="Passphrase" htmlFor={`${p}-pw`} error={errs.passphrase} hint="Share it privately with whoever should read the note. It cannot be recovered.">
                    <input id={`${p}-pw`} type="password" className="input" autoComplete="new-password" value={it.passphrase} onChange={(e) => onChange({ passphrase: e.target.value })} />
                  </Field>
                  <Field label="Passphrase again" htmlFor={`${p}-pw2`} error={errs.passphrase2}>
                    <input id={`${p}-pw2`} type="password" className="input" autoComplete="new-password" value={it.passphrase2} onChange={(e) => onChange({ passphrase2: e.target.value })} />
                  </Field>
                </div>
              ) : (
                <>
                  <Field label="Recipients' messaging keys" htmlFor={`${p}-rcpt`} error={errs.recipients} hint="One per line. Each starts with gbmsg1. Recipients find theirs under Ordinals > Created by me > My messaging key.">
                    <textarea id={`${p}-rcpt`} className="textarea mono" rows={3} value={it.recipients} onChange={(e) => onChange({ recipients: e.target.value })} spellCheck={false} />
                  </Field>
                  <label className="check"><input type="checkbox" checked={it.includeSelf} onChange={(e) => onChange({ includeSelf: e.target.checked })} /><span>Let me read it too (adds this wallet's messaging key; asks for your wallet password)</span></label>
                </>
              )}
              <label className="check"><input type="checkbox" checked={it.pad} onChange={(e) => onChange({ pad: e.target.checked })} /><span>Hide the exact size (rounds it up; costs a little more)</span></label>
              {errs.privacy && <div className="field"><div className="error" role="alert">{errs.privacy}</div></div>}
            </>
          )}
        </fieldset>
      )}

      <details>
        <summary>More options: metadata and metaprotocol</summary>
        <div className="stack" style={{ marginTop: '0.75rem' }}>
          <Field label="Metadata (JSON)" htmlFor={`${p}-md`} error={errs.metadata} hint={it.privacy === 'private' ? 'Encrypted together with the note.' : 'Public. Stored as CBOR. Keep it under 520 bytes, or ord-globalboost numbers the inscription as cursed until the jubilee.'}>
            <textarea id={`${p}-md`} className="textarea mono" rows={3} value={it.metadata} onChange={(e) => onChange({ metadata: e.target.value })} spellCheck={false} placeholder='{"name": "My art", "collection": "Liberty"}' />
          </Field>
          <Field label="Metaprotocol" htmlFor={`${p}-mp`} hint="Optional and public: the name of a protocol that gives this inscription a meaning (for example a token standard).">
            <input id={`${p}-mp`} className="input mono" value={it.metaprotocol} onChange={(e) => onChange({ metaprotocol: e.target.value })} />
          </Field>
        </div>
      </details>
    </section>
  );
}

function Composer({ mine, onPrepared }: { mine: InscriptionCard[]; onPrepared: (d: InscribeDraft, previews: Record<number, { text?: string; image?: string }>) => void }) {
  const { settings, requestUnlock, takeInscribeHandoff, inscribeHandoffPending } = useApp();
  const network = (settings?.node.network ?? 'mainnet') as Network;
  const [items, setItems] = useState<ItemState[]>(() => [newItem()]);
  const [handed, setHanded] = useState<{ title: string; keep: boolean } | null>(null);
  // Content handed over by another screen replaces the empty form, once.
  useEffect(() => {
    if (!inscribeHandoffPending) return;
    const h = takeInscribeHandoff();
    if (!h) return;
    setItems([itemFromHandoff(h)]);
    setHanded({ title: h.title, keep: !!h.keep });
  }, [inscribeHandoffPending, takeInscribeHandoff]);
  const [parent, setParent] = useState('');
  const [reinscribe, setReinscribe] = useState('');
  const [rate, setRate] = useState('');
  const [postage, setPostage] = useState(String(settings?.ordinals.default_postage ?? 10_000));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const fees = useLoad(() => api.estimateFees(), []);
  useEffect(() => { if (!rate && fees.data) setRate(String(fees.data.normal)); }, [fees.data, rate]);

  const owned = mine.filter((c) => c.location);
  const allErrors = items.map((it) => itemErrors(it, network));
  const hasErrors = allErrors.some((e) => Object.keys(e).length > 0);
  // Until the user types a rate, use the node's "normal" estimate.
  const rateNum = rate.trim() ? Number(rate) : fees.data?.normal ?? NaN;
  const postageNum = Math.floor(Number(postage));
  const batchErr = !(rateNum > 0 && rateNum < 10_000) ? 'Enter a fee rate above 0 boost/vB.' : !(postageNum >= 546) ? 'Postage must be at least 546 boosts.' : null;

  const prepare = async () => {
    setShowErrors(true);
    setErr(null);
    if (hasErrors || batchErr) {
      setErr(batchErr ?? 'Fix the highlighted fields first.');
      return;
    }
    setBusy(true);
    try {
      const d = await withUnlock({ requestUnlock }, () =>
        api.ordInscribePrepare({ items: items.map(toRequest), parent: parent || null, reinscribe: reinscribe || null, fee_rate: rateNum, postage: postageNum }),
      );
      const previews: Record<number, { text?: string; image?: string }> = {};
      items.forEach((it, k) => { previews[k] = it.kind === 'text' ? { text: it.text } : it.kind === 'file' && it.file?.url ? { image: it.file.url } : {}; });
      onPrepared(d, previews);
    } catch (e) {
      setErr((e as { message: string }).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {handed && (
        <Callout kind="success" title={`Filled in for you: ${handed.title}`}>
          {handed.keep
            ? <p>It is set to be a private note that stays in this wallet and that only this wallet can open. Review, sign and broadcast as usual. Nothing has been sent yet.</p>
            : <p>It is set to be a private note that only the messaging keys below (and you) can open. Paste the Ordinals (Taproot, gb1p...) address of the person it is for under <em>Receiving address</em>, then review, sign and broadcast as usual. Nothing has been sent yet.</p>}
        </Callout>
      )}
      <Callout kind="info" title="How inscribing works">
        <p>Two kinds of transaction write your content into a boost. The <strong>commit</strong> is paid and signed by your wallet, like any payment. Each <strong>reveal</strong> then puts one inscription on chain. Your keys stay in GlobalBoost Core; a one-time key signs each reveal and is erased straight after. If a reveal never confirms, <em>Recover</em> returns the funds with your wallet's own key.</p>
      </Callout>
      {items.map((it, k) => (
        <ItemEditor
          key={it.key}
          it={it}
          n={k}
          total={items.length}
          network={network}
          showErrors={showErrors}
          onChange={(p) => setItems((list) => list.map((x) => (x.key === it.key ? { ...x, ...p } : x)))}
          onRemove={() => setItems((list) => list.filter((x) => x.key !== it.key))}
        />
      ))}
      <div>
        <Button icon={<Plus aria-hidden="true" />} disabled={items.length >= 25 || !!reinscribe} onClick={() => setItems((l) => [...l, newItem()])} tip="Several inscriptions share one commit. Each still gets its own reveal, so each is numbered normally.">Add another inscription</Button>
      </div>

      <section className="card stack" aria-labelledby="batch-h">
        <h3 id="batch-h">Fees and provenance</h3>
        <div className="grid grid-2">
          <Field label="Fee rate" htmlFor="ins-rate" hint={fees.data ? `${fees.data.source}: fast ${fees.data.fast}, normal ${fees.data.normal}, slow ${fees.data.slow} boost/vB.` : 'boost/vB'}>
            <div className="input-group" style={{ maxWidth: '14rem' }}><input id="ins-rate" className="input num" inputMode="decimal" value={rate} placeholder={fees.data ? String(fees.data.normal) : ''} onChange={(e) => setRate(e.target.value)} /><span className="input-suffix">boost/vB</span></div>
          </Field>
          <Field label="Parent inscription (optional)" htmlFor="ins-parent" hint="Children prove they were made by whoever owns the parent. The parent stays in this wallet.">
            <select id="ins-parent" className="input" value={parent} disabled={!!reinscribe} onChange={(e) => setParent(e.target.value)}>
              <option value="">No parent</option>
              {owned.map((c) => <option key={c.id} value={c.id}>{c.local ? 'New' : `#${c.number}`} {c.contentType ?? c.kind} ({shortId(c.id, 6)})</option>)}
            </select>
          </Field>
        </div>
        <details>
          <summary>Advanced: postage and reinscribing</summary>
          <div className="stack" style={{ marginTop: '0.75rem' }}>
            <Field label="Postage" htmlFor="ins-postage" hint="Boosts that travel with each inscription (at least 546). They stay with whoever holds it.">
              <div className="input-group" style={{ maxWidth: '14rem' }}><input id="ins-postage" className="input num" inputMode="numeric" value={postage} onChange={(e) => setPostage(e.target.value)} /><span className="input-suffix">boosts</span></div>
            </Field>
            <Field label="Reinscribe a boost this wallet holds" htmlFor="ins-reinscribe" hint="Puts the new inscription on the same boost as an existing one. Only for one inscription without a parent.">
              <select id="ins-reinscribe" className="input" value={reinscribe} disabled={items.length > 1 || !!parent} onChange={(e) => setReinscribe(e.target.value)}>
                <option value="">No, use a fresh boost</option>
                {owned.map((c) => <option key={c.id} value={c.id}>{c.local ? 'New' : `#${c.number}`} {c.contentType ?? c.kind} ({shortId(c.id, 6)})</option>)}
              </select>
            </Field>
            {reinscribe && (
              <Callout kind="caution" title="Reinscribing">
                <p>Both inscriptions will live on the same boost and always move together. ord-globalboost numbers a reinscription as cursed (negative) until the jubilee, and some marketplaces treat it differently.</p>
              </Callout>
            )}
          </div>
        </details>
      </section>

      {err && <Callout kind="danger" role="alert"><p>{err}</p></Callout>}
      <div className="btn-row">
        <Button variant="primary" size="lg" busy={busy} icon={<ArrowRight aria-hidden="true" />} onClick={prepare} tip="Builds the transactions and shows them for review. Nothing is signed or sent.">
          Prepare and review
        </Button>
      </div>
    </div>
  );
}

function PrivacyBox({ privacy }: { privacy: InscribeDraft['privacy'] }) {
  return (
    <Callout kind={privacy.can_broadcast ? (privacy.node_relays_privately ? 'success' : 'caution') : 'danger'} title={privacy.node_relays_privately ? 'Broadcast over Tor' : 'Broadcast without Tor'}>
      <p>{privacy.message}</p>
    </Callout>
  );
}

function Review({ draft, previews, onChange, onDone, onDiscard }: {
  draft: InscribeDraft; previews: Record<number, { text?: string; image?: string }>; onChange: (d: InscribeDraft) => void; onDone: () => void; onDiscard: () => void;
}) {
  const { unit, toast, requestUnlock, refreshWallet, bumpData } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'now' | 'later' | null>(null);
  const [delay, setDelay] = useState('60');
  const signed = draft.stage === 'signed';
  const danger = [draft.commit, ...draft.reveals].some((v) => v.warnings.some((w) => w.level === 'danger'));

  const run = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    try { await fn(); } catch (e) { toast('error', (e as { message: string }).message); } finally { setBusy(null); }
  };
  const sign = () => run('sign', async () => {
    const d = await withUnlock({ requestUnlock }, () => api.ordInscribeSign(draft.id));
    onChange(d);
    toast('success', 'Signed. The one-time keys were erased. Check everything once more, then broadcast.');
  });
  const broadcast = (later: boolean) => run('broadcast', async () => {
    const r = await api.ordInscribeBroadcast(draft.id, later ? Number(delay) : undefined);
    setConfirm(null);
    toast('success', later ? `Scheduled. It will be broadcast around ${dateTime(r.broadcast_at ?? 0)} while the app is open.` : `Broadcast. ${r.signed.inscription_ids.length === 1 ? 'Your inscription' : 'Your inscriptions'} will appear once mined.`);
    refreshWallet();
    bumpData();
    onDone();
  });

  return (
    <div className="stack">
      <section className="card" aria-labelledby="rev-h">
        <div className="card-head">
          <h2 id="rev-h">{draft.items.length === 1 ? 'Your inscription' : `Your ${draft.items.length} inscriptions`}</h2>
          <Pill kind={signed ? 'ok' : 'warn'}>{signed ? 'Signed, not sent yet' : 'Not signed yet'}</Pill>
        </div>
        <div className="stack">
          {draft.items.map((it, k) => {
            const ct = it.private ? it.inner_content_type : it.content_type;
            const kind = kindFor(ct);
            const prev = previews[k] ?? {};
            return (
              <article key={k} className="grid grid-2" aria-label={`Inscription ${k + 1}`}>
                <div className="ins-thumb" style={{ borderRadius: 12, border: '1px solid var(--border)', maxHeight: 300 }}>
                  {it.delegate && !ct ? <span className="muted" style={{ padding: '1rem' }}>Shows inscription {shortId(it.delegate, 8)}</span>
                    : <InscriptionContent id={`draft-${k}`} kind={kind} number={0} path={it.preview_path ?? undefined} localText={prev.text} localImage={prev.image} label={`Preview of inscription ${k + 1}${it.private ? ' (only you see this preview)' : ''}`} />}
                </div>
                <div className="stack">
                  <div className="row" style={{ gap: '0.5rem' }}>
                    {it.private ? <Pill kind="info" icon={<Lock aria-hidden="true" />}>Private note</Pill> : <Pill kind="warn" icon={<Eye aria-hidden="true" />}>Public</Pill>}
                    <Pill kind={it.destination_mine ? 'ok' : 'warn'}>{it.destination_mine ? 'To this wallet' : 'To another wallet'}</Pill>
                    {it.parent && <Pill kind="info">Child</Pill>}
                    {it.reinscribes && <Pill kind="warn">Reinscription</Pill>}
                  </div>
                  <dl className="kv">
                    <dt>Type</dt><dd>{ct ?? 'Delegate'}{it.private ? ` (sealed as ${it.content_type})` : ''}</dd>
                    <dt>Size on chain</dt><dd>{formatBytes(it.size)}</dd>
                    <dt>Receiver</dt><dd><Chunked value={it.destination} /></dd>
                    <dt>Reveal fee</dt><dd>{formatAmount(it.reveal_fee, unit)} ({it.reveal_vsize} vB)</dd>
                    {it.inscription_id && <><dt>Inscription id</dt><dd className="mono small" style={{ wordBreak: 'break-all' }}>{it.inscription_id} <CopyButton size="sm" text={it.inscription_id} label="Copy id" /></dd></>}
                  </dl>
                  <div>
                    <h4 style={{ margin: '0.25rem 0' }}><Eye size={16} aria-hidden="true" /> Anyone will be able to see</h4>
                    <ul className="small" style={{ overflowWrap: 'anywhere' }}>{it.public.map((x, i) => <li key={i}>{x}</li>)}</ul>
                    {it.hidden.length > 0 && <><h4 style={{ margin: '0.25rem 0' }}><EyeOff size={16} aria-hidden="true" /> Only the recipients can see</h4><ul className="small" style={{ overflowWrap: 'anywhere' }}>{it.hidden.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
                  </div>
                  {it.curse_risks.map((r, i) => <Callout key={i} kind="caution" title="Numbering"><p>{r}</p></Callout>)}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="card" aria-labelledby="cost-h">
        <h2 id="cost-h">Cost</h2>
        <div className="grid grid-3">
          <div className="stat"><span className="stat-label">Network fees</span><span className="stat-value">{formatAmount(draft.costs.fees, unit)}</span><span className="small muted">Commit {formatAmount(draft.costs.commit_fee, unit)}, reveals {formatAmount(draft.costs.reveal_fees, unit)}</span></div>
          <div className="stat"><span className="stat-label">Postage</span><span className="stat-value">{formatAmount(draft.costs.postage, unit)}</span><span className="small muted">Travels with the inscriptions</span></div>
          <div className="stat"><span className="stat-label">Leaves this wallet</span><span className="stat-value">{formatAmount(draft.costs.total_spent, unit)}</span><span className="small muted">Fees, plus postage sent to others</span></div>
        </div>
      </section>

      <PrivacyBox privacy={draft.privacy} />
      {draft.warnings.map((w, i) => <Callout key={i} kind={w.level === 'info' ? 'info' : w.level}><p>{w.message}</p></Callout>)}

      <section className="card stack" aria-labelledby="txs-h">
        <h2 id="txs-h">The transactions</h2>
        <p className="muted">The same checks as the transaction editor: every input, every output, the fee, and where each inscription lands.</p>
        <details open={danger}>
          <summary><strong>Commit</strong>: paid by your wallet, {draft.commit.inputs.length} input{draft.commit.inputs.length === 1 ? '' : 's'}, fee {formatAmount(draft.commit.fee ?? 0, unit)}</summary>
          <div style={{ marginTop: '1rem' }}><PsbtDetails view={draft.commit} unit={unit} level={3} idPrefix="commit" summaryTitle="Commit transaction" /></div>
        </details>
        {draft.reveals.map((r, k) => (
          <details key={k} open={danger}>
            <summary><strong>Reveal {k + 1}</strong>: puts inscription {k + 1} on chain, fee {formatAmount(r.fee ?? 0, unit)}</summary>
            <div style={{ marginTop: '1rem' }}><PsbtDetails view={r} unit={unit} level={3} idPrefix={`reveal${k}`} summaryTitle={`Reveal ${k + 1}`} /></div>
          </details>
        ))}
      </section>

      <section className="card stack" aria-labelledby="next-h">
        <h2 id="next-h">Next step</h2>
        {!signed ? (
          <>
            <p>Signing asks GlobalBoost Core to sign the commit with your wallet (you may be asked for your wallet password), then signs each reveal with its one-time key. Nothing is sent yet.{draft.expires_in_secs > 0 && ` This draft is kept for ${Math.ceil(draft.expires_in_secs / 60)} more minutes.`}</p>
            <div className="btn-row">
              <Button variant="primary" size="lg" icon={<PenLine aria-hidden="true" />} busy={busy === 'sign'} disabled={danger} onClick={sign}>Sign</Button>
              <Button variant="ghost" icon={<Trash2 aria-hidden="true" />} onClick={async () => { await api.ordInscribeDiscard(draft.id).catch(() => undefined); onDiscard(); }}>Discard</Button>
            </div>
          </>
        ) : (
          <>
            <p>Broadcasting sends the commit and then the reveals. The node tests them together first and refuses if anything would be rejected.</p>
            {!draft.privacy.can_broadcast && <Callout kind="danger" role="alert"><p>{draft.privacy.message}</p></Callout>}
            <div className="btn-row">
              <Button variant="primary" size="lg" icon={<Radio aria-hidden="true" />} disabled={!draft.privacy.can_broadcast || danger} onClick={() => setConfirm('now')}>Broadcast now</Button>
              <Button icon={<Clock aria-hidden="true" />} disabled={!draft.privacy.can_broadcast || danger} onClick={() => setConfirm('later')}>Broadcast later</Button>
              <Button variant="ghost" icon={<Trash2 aria-hidden="true" />} onClick={async () => { try { await api.ordInscribeDiscard(draft.id); onDiscard(); } catch (e) { toast('error', (e as { message: string }).message); } }}>Discard</Button>
            </div>
          </>
        )}
      </section>

      {confirm && (
        <Dialog
          title={confirm === 'now' ? 'Broadcast now?' : 'Broadcast later'}
          onClose={() => setConfirm(null)}
          footer={<><Button onClick={() => setConfirm(null)}>Go back</Button><Button variant="primary" busy={busy === 'broadcast'} icon={confirm === 'now' ? <Radio aria-hidden="true" /> : <Clock aria-hidden="true" />} onClick={() => broadcast(confirm === 'later')}>{confirm === 'now' ? 'Yes, broadcast now' : 'Schedule'}</Button></>}
        >
          <Callout kind="caution" title="This cannot be undone">
            <p>{draft.items.some((i) => !i.private) ? 'Public inscriptions can be read by anyone, forever. ' : ''}Once mined, nobody can change or remove them.</p>
          </Callout>
          {confirm === 'later' && (
            <Field label="Broadcast after" htmlFor="ins-delay" hint="A random extra delay of up to 10% makes the exact time harder to guess. The app must be open at that time; if it is closed, the broadcast happens next time you open this wallet's Ordinals screen.">
              <select id="ins-delay" className="input" value={delay} onChange={(e) => setDelay(e.target.value)}>
                <option value="10">10 minutes</option>
                <option value="60">1 hour</option>
                <option value="360">6 hours</option>
                <option value="1440">24 hours</option>
              </select>
            </Field>
          )}
          <p>Network fees: <strong>{formatAmount(draft.costs.fees, unit)}</strong></p>
          <PrivacyBox privacy={draft.privacy} />
        </Dialog>
      )}
    </div>
  );
}

/** The Inscribe tab: compose, then review, sign and broadcast. */
export function InscribeTab({ mine, onDone }: { mine: InscriptionCard[]; onDone: () => void }) {
  const [draft, setDraft] = useState<InscribeDraft | null>(null);
  const [previews, setPreviews] = useState<Record<number, { text?: string; image?: string }>>({});
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { top.current?.focus(); }, [draft?.id, draft?.stage]);
  return (
    <div ref={top} tabIndex={-1} style={{ outline: 'none' }}>
      {draft ? (
        <Review draft={draft} previews={previews} onChange={setDraft} onDiscard={() => setDraft(null)} onDone={() => { setDraft(null); onDone(); }} />
      ) : (
        <Composer mine={mine} onPrepared={(d, p) => { setPreviews(p); setDraft(d); }} />
      )}
    </div>
  );
}

function statusPill(r: InscribeRecord) {
  switch (r.status) {
    case 'broadcast': {
      const c = r.chain.reveal_confirmations.length ? Math.min(...r.chain.reveal_confirmations.map((x) => x ?? 0)) : 0;
      return <Pill kind={c > 0 ? 'ok' : 'info'}>{c > 0 ? `Confirmed (${c})` : 'Waiting to be mined'}</Pill>;
    }
    case 'scheduled': return <Pill kind="info" icon={<Clock aria-hidden="true" />}>Scheduled</Pill>;
    case 'failed': return <Pill kind="bad">Not sent</Pill>;
    case 'recovered': return <Pill kind="info">Recovered</Pill>;
    default: return <Pill kind="warn">Signed, not sent</Pill>;
  }
}

function MessagingKey() {
  const { requestUnlock, toast } = useApp();
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <section className="card stack" aria-labelledby="mk-h">
      <h3 id="mk-h"><KeyRound size={18} aria-hidden="true" /> My messaging key</h3>
      <p className="muted">Give this key to people who want to send you private notes. It is made from your wallet by GlobalBoost Core, so restoring the wallet brings it back; it can only open notes, never spend coins.</p>
      {key ? (
        <div className="grid grid-2">
          <div className="addr-box"><Chunked value={key} /></div>
          <div className="stack" style={{ alignItems: 'start' }}>
            <QrCode value={key} size={180} label="Messaging key as a QR code" />
            <CopyButton text={key} label="Copy key" />
          </div>
        </div>
      ) : (
        <div><Button icon={<KeyRound aria-hidden="true" />} busy={busy} onClick={async () => {
          setBusy(true);
          try { setKey((await withUnlock({ requestUnlock }, () => api.ordMessagingKey())).key); } catch (e) { toast('error', (e as { message: string }).message); } finally { setBusy(false); }
        }}>Show my messaging key</Button></div>
      )}
    </section>
  );
}

/** Inscriptions this wallet created, with broadcast, schedule, recovery and export. */
export function CreatedTab() {
  const { unit, toast, openEditor, requestUnlock } = useApp();
  const recs = useLoad(() => api.ordInscribeRecords(), []);
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try { await fn(); if (ok) toast('success', ok); recs.reload(); } catch (e) { toast('error', (e as { message: string }).message); } finally { setBusy(null); }
  };
  const list = recs.data ?? [];
  const exportRecords = async () => {
    const text = await api.ordInscribeExport();
    const saved = await saveText('globalboost-inscriptions.json', text, [{ name: 'JSON', extensions: ['json'] }]);
    if (saved) toast('success', 'Saved. The file holds no keys, but it does list your inscriptions and the coins that paid for them.');
  };
  const importRecords = async () => {
    const path = await pickFile([{ name: 'JSON', extensions: ['json'] }]);
    if (!path) { if (!isTauri()) toast('info', 'File dialogs work in the desktop app.'); return; }
    await act('import', async () => { const n = await api.ordInscribeImport(await api.readTextFile(path)); toast('success', `Imported ${n} record${n === 1 ? '' : 's'}.`); });
  };
  return (
    <div className="stack">
      <div className="row">
        <span className="muted">Inscriptions this wallet created on this computer. The list holds no keys.</span>
        <span className="spacer" />
        <Button size="sm" icon={<Download aria-hidden="true" />} onClick={exportRecords}>Export</Button>
        <Button size="sm" icon={<Upload aria-hidden="true" />} busy={busy === 'import'} onClick={importRecords}>Import</Button>
      </div>
      {recs.error && <Callout kind="caution"><p>{recs.error.message}</p></Callout>}
      {recs.data && list.length === 0 && <Empty icon={<Gem size={32} />} title="Nothing created yet">Use the Inscribe tab to write text, an image or a file into a boost.</Empty>}
      {list.map((r) => (
        <section key={r.id} className="card stack" aria-labelledby={`rec-${r.id}`}>
          <div className="card-head">
            <h3 id={`rec-${r.id}`}>{r.items.length === 1 ? (r.items[0].private ? 'Private note' : r.items[0].content_type ?? 'Delegate') : `${r.items.length} inscriptions`} <span className="muted small">{dateTime(r.created_at)}</span></h3>
            {statusPill(r)}
          </div>
          <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {r.items.map((it, k) => (
              <li key={k} className="small">
                {it.private ? <Lock size={14} aria-hidden="true" /> : null} {it.private ? `Private note (${it.inner_content_type ?? 'content'})` : it.content_type ?? 'Delegate'}, {formatBytes(it.size)}, to {it.destination_mine ? 'this wallet' : <span className="mono">{shortId(it.destination, 8)}</span>}
                {it.inscription_id && <> · <span className="mono">{shortId(it.inscription_id, 8)}</span> <CopyButton size="sm" text={it.inscription_id} label={`Copy id of inscription ${k + 1}`} /></>}
              </li>
            ))}
          </ul>
          <p className="small muted">Fees {formatAmount(r.total_fees, unit)}. {r.status === 'scheduled' && r.broadcast_at ? `Broadcast around ${dateTime(r.broadcast_at)}.` : ''} {r.chain.commit_confirmations != null ? `Commit: ${r.chain.commit_confirmations} confirmation${r.chain.commit_confirmations === 1 ? '' : 's'}.` : ''}</p>
          {r.error && <Callout kind="danger"><p>{r.error}</p></Callout>}
          {r.chain.recoverable && <Callout kind="caution" title="Funds waiting"><p>The commit is on chain but its reveal is not. Recover sends those funds back to your wallet, signed by your wallet alone.</p></Callout>}
          <div className="btn-row">
            {(r.status === 'signed' || r.status === 'failed') && !r.chain.recoverable && (
              <Button variant="primary" size="sm" icon={<Radio aria-hidden="true" />} busy={busy === 'send' + r.id} onClick={() => act('send' + r.id, () => api.ordInscribeBroadcast(r.id), 'Broadcast.')}>Broadcast now</Button>
            )}
            {r.status === 'scheduled' && <Button size="sm" icon={<X aria-hidden="true" />} busy={busy === 'cancel' + r.id} onClick={() => act('cancel' + r.id, () => api.ordInscribeCancel(r.id), 'Schedule cancelled. It stays signed until you send or discard it.')}>Cancel schedule</Button>}
            {r.chain.recoverable && (
              <Button size="sm" icon={<RotateCcw aria-hidden="true" />} busy={busy === 'rec' + r.id} onClick={() => act('rec' + r.id, async () => {
                const fees = await api.estimateFees();
                const v = await withUnlock({ requestUnlock }, () => api.ordInscribeRecover(r.id, fees.normal));
                openEditor(v);
              })}>Recover funds</Button>
            )}
            {(r.status === 'signed' || r.status === 'failed') && !r.chain.recoverable && r.chain.commit_confirmations == null && (
              <Button size="sm" variant="ghost" icon={<Trash2 aria-hidden="true" />} busy={busy === 'del' + r.id} onClick={() => act('del' + r.id, () => api.ordInscribeDiscard(r.id), 'Discarded. Nothing was sent.')}>Discard</Button>
            )}
          </div>
        </section>
      ))}
      <MessagingKey />
    </div>
  );
}

/** Content type of a video room invitation (bsty_rooms::invite::CONTENT_TYPE). */
export const ROOM_INVITE_TYPE = 'application/x-globalboost-room-invite+json';

/** An opened private note that is a room invitation: shown as one, not as its raw content. */
function RoomInviteNote({ id }: { id: string }) {
  const { addRoomInvites, navigate, requestUnlock } = useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const show = async () => {
    setBusy(true);
    setErr(null);
    try {
      addRoomInvites([await withUnlock({ requestUnlock }, () => api.roomsInviteOpenNote(id))]);
      navigate('meet');
    } catch (e) {
      setErr((e as { message: string }).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="stack" aria-label="Room invitation">
      <Callout kind="success" title="This private note is an invitation to a video room">
        <p>It was sealed for your wallet. Open it under Meet on Boostr to see who it says it is from and to join.</p>
      </Callout>
      <div className="btn-row">
        <Button variant="primary" icon={<Video aria-hidden="true" />} busy={busy} onClick={show}>Show the invitation</Button>
      </div>
      {err && <Callout kind="danger" role="alert"><p>{err}</p></Callout>}
    </section>
  );
}

/** Open a private note with this wallet's messaging key or a passphrase. */
export function UnsealPanel({ id }: { id: string }) {
  const { requestUnlock } = useApp();
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [opened, setOpened] = useState<Awaited<ReturnType<typeof api.ordUnseal>> | null>(null);
  useEffect(() => () => { api.ordUnsealClose().catch(() => undefined); }, []);
  const open = async (withPass: boolean) => {
    setBusy(withPass ? 'pass' : 'key');
    setErr(null);
    try {
      setOpened(await (withPass ? api.ordUnseal(id, pass) : withUnlock({ requestUnlock }, () => api.ordUnseal(id))));
    } catch (e) {
      setErr((e as { message: string }).message);
    } finally {
      setBusy(null);
    }
  };
  const md = useMemo(() => (opened?.metadata ? JSON.stringify(opened.metadata, null, 2) : null), [opened]);
  if (opened && opened.content_type === ROOM_INVITE_TYPE) return <RoomInviteNote id={id} />;
  if (opened) {
    return (
      <section className="stack" aria-label="Opened private note">
        <Callout kind="success" title="Opened on this computer"><p>Only you see this. It is kept in memory and cleared when you close this window.</p></Callout>
        <div style={{ border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', background: 'var(--code-bg)', minHeight: 120, display: 'grid', placeItems: 'center' }}>
          <InscriptionContent id={id} kind={opened.kind} number={0} path={opened.path} localText={opened.text ?? undefined} contentType={opened.content_type} label="Private note content" />
        </div>
        <p className="small muted">{opened.content_type}, {formatBytes(opened.size)}</p>
        {md && <details><summary>Metadata</summary><pre className="ins-text">{md}</pre></details>}
      </section>
    );
  }
  return (
    <section className="stack" aria-label="Private note">
      <Callout kind="info" title="Private note">
        <p>The content is encrypted. Open it with this wallet's messaging key (asks for your wallet password) or with the passphrase it was sealed with.</p>
      </Callout>
      <div className="btn-row">
        <Button variant="primary" icon={<KeyRound aria-hidden="true" />} busy={busy === 'key'} onClick={() => open(false)}>Open with my wallet</Button>
      </div>
      <div className="row" style={{ alignItems: 'end' }}>
        <Field label="Or the passphrase" htmlFor="unseal-pass">
          <input id="unseal-pass" type="password" className="input" autoComplete="off" value={pass} onChange={(e) => setPass(e.target.value)} />
        </Field>
        <Button disabled={!pass} busy={busy === 'pass'} icon={<Lock aria-hidden="true" />} onClick={() => open(true)}>Open with passphrase</Button>
      </div>
      {err && <Callout kind="danger" role="alert"><p>{err}</p></Callout>}
    </section>
  );
}

