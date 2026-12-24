// Getting a picture or video small enough to inscribe. Large ones are resized the moment
// they are chosen; this shows what was done, lets the user change it or go back to the
// original, and explains the way out when this system cannot do it.
import { useEffect, useRef, useState } from 'react';
import { Film, ImageDown, X } from 'lucide-react';
import { formatBytes } from '../../lib/format';
import { canWriteWebp, FORMAT_LABEL, MAX_EDGE, prepareImage, resizeImage, DEFAULT_OPTIONS, TARGET_BYTES, type OutputFormat, type ResizeResult } from '../../lib/imageResize';
import { Cancelled, DEFAULT_VIDEO_OPTIONS, handbrakeCommand, probeVideo, resizeVideo, type VideoInfo, type VideoResult } from '../../lib/videoResize';
import { Button, Callout, CopyButton, Field } from '../../ui';

/** A file ready to inscribe, made from the one the user chose. */
export interface ReadyFile { name: string; type: string; blob: Blob }

export const isRaster = (type: string) => /^image\//.test(type) && type !== 'image/svg+xml';
export const isVideo = (type: string) => /^video\//.test(type);

/** Videos longer than this are not started by themselves: recording takes as long as the video. */
const AUTO_SECONDS = 60;

const dims = (s: { width: number; height: number }) => `${s.width}×${s.height}`;

interface Props {
  id: string;
  /** The file exactly as chosen. */
  original: File;
  type: string;
  /** Largest file one inscription holds. */
  limit: number;
  /** Use this file (the original, or a resized one). */
  onReady: (f: ReadyFile) => void;
  /** Work is under way: nothing should be prepared yet. */
  onBusy: (busy: boolean) => void;
}

export function MediaPrep(props: Props) {
  return isVideo(props.type) ? <VideoPrep {...props} /> : <ImagePrep {...props} />;
}

function ImagePrep({ id, original, type, limit, onReady, onBusy }: Props) {
  const [result, setResult] = useState<ResizeResult | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [animated, setAnimated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [usingOriginal, setUsingOriginal] = useState(false);
  const [edge, setEdge] = useState(String(MAX_EDGE));
  const [kb, setKb] = useState(String(TARGET_BYTES / 1000));
  const [format, setFormat] = useState<OutputFormat | ''>('');
  const [webp, setWebp] = useState(false);
  const latest = useRef({ onReady, onBusy });
  latest.current = { onReady, onBusy };
  useEffect(() => { void canWriteWebp().then(setWebp, () => undefined); }, []);

  const work = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    latest.current.onBusy(true);
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); latest.current.onBusy(false); }
  };
  const use = (r: ResizeResult) => { setResult(r); setUsingOriginal(false); setAnimated(false); latest.current.onReady({ name: r.name, type: r.type, blob: r.blob }); };

  // Once per chosen file (the parent gives each file its own key).
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void work(async () => {
      const p = await prepareImage(original, type, { maxEdge: MAX_EDGE, maxBytes: TARGET_BYTES, allowed: limit });
      if (p.kind === 'resized') use(p.result);
      else if (p.kind === 'animated') setAnimated(true);
      else if (p.why === 'smaller' && p.size) setNote(`Kept as it is (${dims(p.size)}): resizing it would not make the file smaller.`);
      else if (p.size) setNote(`Kept as it is: ${dims(p.size)} already fits.`);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const edgeNum = Number(edge);
  const kbNum = Number(kb);
  const bad = !(edgeNum >= 16 && edgeNum <= 8192) ? 'Between 16 and 8192.' : null;
  const badKb = !(kbNum >= 1 && kbNum * 1000 <= limit) ? `At most ${Math.floor(limit / 1000)}.` : null;
  const again = () => work(async () => use(await resizeImage(original, original.name, { ...DEFAULT_OPTIONS, maxEdge: Math.round(edgeNum), maxBytes: Math.round(kbNum * 1000), format: format || null })));

  if (busy && !result) return <p className="muted" role="status"><ImageDown size={16} aria-hidden="true" /> Checking the size of the picture...</p>;
  return (
    <div className="stack" role="group" aria-label="Picture size">
      {err && <Callout kind="caution" role="status"><p>{err}</p></Callout>}
      {animated && (
        <Callout kind="caution" title="This animation is too large">
          <p>It is {formatBytes(original.size)} and one inscription holds {formatBytes(limit)}. Resizing here keeps only its first frame. To keep the movement, make the animation smaller in another program, or inscribe it as a short video.</p>
          <div className="btn-row"><Button size="sm" icon={<ImageDown aria-hidden="true" />} busy={busy} onClick={again}>Make a still picture</Button></div>
        </Callout>
      )}
      {note && !result && <p className="small muted" style={{ margin: 0 }}>{note}</p>}
      {result && (
        <Callout kind={!usingOriginal && !result.fits ? 'caution' : 'success'} title={usingOriginal ? 'Using the original picture' : result.fits ? 'Resized to fit' : 'Still too large'} role="status">
          <p>
            {dims(result.original)}, {formatBytes(result.originalBytes)}
            {usingOriginal ? '.' : <> to <strong>{dims(result)} {FORMAT_LABEL[result.type]}, {formatBytes(result.blob.size)}</strong>. Camera and location details stored in the file were removed.</>}
          </p>
          {!result.fits && !usingOriginal && <p>Choose a smaller longest side below.</p>}
          <div className="btn-row">
            {usingOriginal
              ? <Button size="sm" onClick={() => use(result)}>Use the resized picture</Button>
              : result.originalBytes <= limit && <Button size="sm" onClick={() => { setUsingOriginal(true); latest.current.onReady({ name: original.name, type, blob: original }); }}>Use the original</Button>}
          </div>
        </Callout>
      )}
      {!animated && (
        <details>
          <summary>Change the size</summary>
          <div className="stack" style={{ marginTop: '0.75rem' }}>
            <div className="grid grid-3">
              <Field label="Longest side" htmlFor={`${id}-edge`} error={bad} hint="The picture is never enlarged."><div className="input-group"><input id={`${id}-edge`} className="input num" inputMode="numeric" value={edge} onChange={(e) => setEdge(e.target.value)} /><span className="input-suffix">px</span></div></Field>
              <Field label="Largest file" htmlFor={`${id}-kb`} error={badKb} hint="Smaller files cost less to inscribe."><div className="input-group"><input id={`${id}-kb`} className="input num" inputMode="numeric" value={kb} onChange={(e) => setKb(e.target.value)} /><span className="input-suffix">kB</span></div></Field>
              <Field label="Format" htmlFor={`${id}-fmt`}>
                <select id={`${id}-fmt`} className="input" value={format} onChange={(e) => setFormat(e.target.value as OutputFormat | '')}>
                  <option value="">Automatic</option>
                  {webp && <option value="image/webp">WebP</option>}
                  <option value="image/jpeg">JPEG</option>
                  <option value="image/png">PNG (lossless)</option>
                </select>
              </Field>
            </div>
            <div><Button size="sm" icon={<ImageDown aria-hidden="true" />} busy={busy} disabled={!!bad || !!badKb} onClick={again}>Resize again</Button></div>
          </div>
        </details>
      )}
    </div>
  );
}

function VideoPrep({ id, original, type, limit, onReady, onBusy }: Props) {
  const [info, setInfo] = useState<VideoInfo | null>(null);
  const [result, setResult] = useState<VideoResult | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ attempt: number; part: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sound, setSound] = useState(false);
  const [start, setStart] = useState('0');
  const [keep, setKeep] = useState('');
  const job = useRef<AbortController | null>(null);
  const latest = useRef({ onReady, onBusy });
  latest.current = { onReady, onBusy };
  const small = original.size <= limit;

  useEffect(() => {
    if (!result) { setPreview(null); return; }
    const url = URL.createObjectURL(result.blob);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [result]);

  const go = async (o: { sound: boolean; start: number; duration: number | null }) => {
    const mine = new AbortController();
    job.current?.abort();
    job.current = mine;
    setErr(null);
    setProgress({ attempt: 1, part: 0 });
    latest.current.onBusy(true);
    try {
      const r = await resizeVideo(original, { ...DEFAULT_VIDEO_OPTIONS, ...o, maxBytes: Math.min(limit, TARGET_BYTES) }, setProgress, mine.signal);
      setResult(r);
      latest.current.onReady({ name: r.name, type: r.type, blob: r.blob });
    } catch (e) {
      if (!(e instanceof Cancelled)) setErr((e as Error).message);
    } finally {
      if (job.current === mine) { job.current = null; setProgress(null); latest.current.onBusy(false); }
    }
  };

  const started = useRef(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    if (!started.current) {
      started.current = true;
      void probeVideo(original).then((i) => {
        if (!here.current) return;
        setInfo(i);
        if (!small && i.seconds <= AUTO_SECONDS) void go({ sound: false, start: 0, duration: null });
      }, (e) => setErr((e as Error).message));
    }
    // Leaving the screen, or choosing another file, stops the recording.
    return () => { here.current = false; job.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startNum = Number(start || 0);
  const keepNum = keep.trim() ? Number(keep) : null;
  const badStart = !(startNum >= 0) || (info && startNum >= info.seconds) ? 'Inside the video, in seconds.' : null;
  const badKeep = keepNum !== null && !(keepNum > 0) ? 'More than 0 seconds.' : null;
  const about = info ? Math.round(Math.min(keepNum ?? Infinity, info.seconds - startNum)) : null;

  if (!info && !err) return <p className="muted" role="status"><Film size={16} aria-hidden="true" /> Reading the video...</p>;
  return (
    <div className="stack" role="group" aria-label="Video size">
      {progress && (
        <div className="stack" role="status">
          <p style={{ margin: 0 }}><Film size={16} aria-hidden="true" /> Resizing the video{progress.attempt > 1 ? `, try ${progress.attempt}` : ''}: {Math.round(progress.part * 100)}%. This takes as long as the video plays. Keep this window in view.</p>
          <div className="progress" aria-hidden="true"><div style={{ width: `${progress.part * 100}%` }} /></div>
          <div><Button size="sm" icon={<X aria-hidden="true" />} onClick={() => job.current?.abort()}>Stop</Button></div>
        </div>
      )}
      {err && <Callout kind="caution" title="The video was not resized" role="status"><p>{err}</p></Callout>}
      {small && !result && !progress && <p className="small muted" style={{ margin: 0 }}>Kept as it is{info ? `: ${dims(info)}, ${Math.round(info.seconds)} seconds` : ''}. It already fits.</p>}
      {!small && !result && !progress && !err && info && info.seconds > AUTO_SECONDS && (
        <Callout kind="caution" title="This video is too long to resize by itself"><p>It is {Math.round(info.seconds)} seconds long and one inscription holds {formatBytes(limit)}. Clips of 5 to 15 seconds look best. Choose the part to keep below.</p></Callout>
      )}
      {result && !progress && (
        <Callout kind={result.fits ? 'success' : 'caution'} title={result.fits ? 'Resized to fit' : 'Still too large'} role="status">
          <p>{dims(result.original)}, {Math.round(result.original.seconds)} s, {formatBytes(result.originalBytes)} to <strong>{dims(result)} {result.type === 'video/mp4' ? 'MP4' : 'WebM'}, {result.seconds.toFixed(1)} s, {formatBytes(result.blob.size)}</strong>{result.sound ? ', with sound.' : '. The sound was left out to save space.'}</p>
          {!result.fits && <p>Keep a shorter part below.</p>}
        </Callout>
      )}
      {preview && !progress && <video controls loop preload="metadata" src={preview} aria-label="Resized video" style={{ width: '100%', maxWidth: 360, borderRadius: 12 }} />}
      {!progress && (!small || result) && (
        <details open={!result}>
          <summary>{result ? 'Change the video' : 'Resize this video'}</summary>
          <div className="stack" style={{ marginTop: '0.75rem' }}>
            <div className="grid grid-2">
              <Field label="Start at" htmlFor={`${id}-vs`} error={badStart}><div className="input-group" style={{ maxWidth: '14rem' }}><input id={`${id}-vs`} className="input num" inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} /><span className="input-suffix">seconds</span></div></Field>
              <Field label="Keep" htmlFor={`${id}-vk`} error={badKeep} hint="Empty keeps everything to the end. A shorter clip looks sharper."><div className="input-group" style={{ maxWidth: '14rem' }}><input id={`${id}-vk`} className="input num" inputMode="decimal" value={keep} placeholder={info ? String(Math.round(info.seconds)) : ''} onChange={(e) => setKeep(e.target.value)} /><span className="input-suffix">seconds</span></div></Field>
            </div>
            <label className="check"><input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} /><span>Keep the sound (leaves less room for the picture)</span></label>
            <div><Button size="sm" icon={<Film aria-hidden="true" />} disabled={!info || !!badStart || !!badKeep} onClick={() => go({ sound, start: startNum, duration: keepNum })}>{result ? 'Resize again' : 'Resize'}{about ? ` (about ${about} s)` : ''}</Button></div>
          </div>
        </details>
      )}
      {(!small || err) && !progress && (
        <details>
          <summary>A sharper result with HandBrake</summary>
          <div className="stack small" style={{ marginTop: '0.75rem' }}>
            <p style={{ margin: 0 }}>Ordpool GlobalBoost has a video resizer for your own computer that makes better use of the space. It needs Node.js and HandBrake CLI. In a copy of its source (github.com/NetworksManager/ordpool-globalboost), run this next to your video, then choose the <span className="mono">.inscribe.mp4</span> file it writes:</p>
            <pre className="log">{handbrakeCommand(original.name, TARGET_BYTES)}</pre>
            <div><CopyButton size="sm" text={handbrakeCommand(original.name, TARGET_BYTES)} label="Copy command" /></div>
          </div>
        </details>
      )}
      {type === 'video/quicktime' && small && <p className="small muted" style={{ margin: 0 }}>QuickTime videos do not play in every browser. MP4 is safer.</p>}
    </div>
  );
}
