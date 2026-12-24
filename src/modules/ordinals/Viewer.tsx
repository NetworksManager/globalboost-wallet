// Safe inscription viewer.
// Images and SVG are shown as <img> from bytes held in memory (SVG scripts never run in an
// image); the wallet window cannot load ordcontent:// images itself. HTML runs only in
// <iframe sandbox="allow-scripts"> served by the ordcontent:// scheme, whose policy
// blocks every network request except other inscriptions, repeats the sandbox as a CSP
// directive (so the document keeps an opaque origin even outside this iframe), and turns
// off camera, microphone, location and similar features. Pages that use pictures or video
// from other inscriptions get them the same way (src-tauri/src/htmlview.rs); lists show a
// still of the page with scripts off. Text is shown as text. PDFs are
// drawn by the wallet's own pdf.js page inside the same kind of frame, so an untrusted PDF
// is never parsed in the wallet window. Audio and video play from bytes held in memory.
//
// `path` shows content the wallet holds itself (a draft before inscribing, or a private
// note opened on this computer); `localText` / `localImage` show the user's own file
// before anything is prepared.
import { useEffect, useRef, useState } from 'react';
import { Download, FileQuestion, FileText, Lock } from 'lucide-react';
import { api, isMock, isTauri, pickSavePath, schemeUrl } from '../../lib/api';
import { mockContent } from '../../lib/mockContent';
import { formatBytes } from '../../lib/format';
import { SEALED_CONTENT_TYPE, type ContentBytes, type InscriptionKind } from '../../lib/types';
import { Button } from '../../ui';

/** Features the sandboxed frame may never use, in addition to the response's Permissions-Policy. */
const FRAME_ALLOW = "camera 'none'; microphone 'none'; geolocation 'none'; usb 'none'; serial 'none'; payment 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'";

/** Largest content shown in the wallet (the same cap as MAX_CONTENT_BYTES in Rust). */
export const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;

const decode = (c: ContentBytes) => Uint8Array.from(atob(c.body_base64), (x) => x.charCodeAt(0));

function useBytes(path: string, enabled: boolean) {
  const [state, setState] = useState<{ path: string; data?: ContentBytes; error?: string }>({ path });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api.ordContent(path).then(
      (data) => live && setState({ path, data }),
      (e) => live && setState({ path, error: (e as { message: string }).message }),
    );
    return () => { live = false; };
  }, [path, enabled]);
  // Never hand out the previous inscription's bytes while the next ones load.
  return state.path === path ? state : { path };
}

/** File extensions offered when saving. Anything that could run when opened is saved as text or .bin. */
const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf', 'application/json': 'json', 'text/plain': 'txt', 'text/markdown': 'md',
  'text/html': 'html.txt', 'image/svg+xml': 'svg.txt', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'video/mp4': 'mp4', 'video/webm': 'webm',
  'model/gltf-binary': 'glb', 'model/gltf+json': 'gltf', 'model/stl': 'stl',
};

export function saveName(id: string, contentType: string | null | undefined): string {
  const ct = (contentType ?? '').split(';')[0].trim().toLowerCase();
  return `inscription-${id.slice(0, 8)}.${EXTENSIONS[ct] ?? 'bin'}`;
}

/** What to show when content cannot be previewed: what it is, how big, and a way to keep it. */
function Fallback({ title, detail, id, path, contentType, size }: {
  title: string; detail?: string; id: string; path: string; contentType?: string | null; size?: number | null;
}) {
  const [note, setNote] = useState<string | null>(null);
  const save = async () => {
    if (!isTauri() && !isMock()) return;
    const name = saveName(id, contentType);
    const to = isMock() ? name : await pickSavePath(name, []);
    if (!to) return;
    setNote('Saving...');
    try {
      await api.ordSaveContent(path, to);
      setNote('Saved. Files from strangers can be harmful: open it only if you trust it.');
    } catch (e) {
      setNote((e as { message: string }).message);
    }
  };
  return (
    <div style={{ textAlign: 'center', padding: '1rem', display: 'grid', gap: '0.5rem', justifyItems: 'center' }} className="muted">
      <FileQuestion aria-hidden="true" />
      <div>{title}</div>
      <div className="small mono">{contentType ?? 'unknown type'}{size != null ? `, ${formatBytes(size)}` : ''}</div>
      {detail && <div className="small">{detail}</div>}
      <Button size="sm" icon={<Download aria-hidden="true" />} onClick={save}>Save a copy</Button>
      {note && <div className="small" role="status">{note}</div>}
    </div>
  );
}

type ByteProps = { id: string; path: string; alt: string; contentType?: string | null; size?: number | null };

function PdfView({ id, path, alt, contentType, size }: ByteProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const { data, error } = useBytes(path, true);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const sent = useRef(false);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      // Only our own frame is heard; other sandboxed content cannot speak for it.
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const type = (e.data as { type?: unknown } | null)?.type;
      if (type === 'pdf-ready') setReady(true);
      if (type === 'pdf-error') setFailed('The PDF could not be shown.');
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  useEffect(() => {
    if (!ready || !data || sent.current) return;
    sent.current = true;
    const buffer = decode(data).buffer;
    frame.current?.contentWindow?.postMessage({ type: 'pdf-data', data: buffer }, '*', [buffer]);
  }, [ready, data]);
  if (error || failed) return <Fallback title="No preview" detail={error ?? failed ?? undefined} id={id} path={path} contentType={contentType ?? 'application/pdf'} size={size} />;
  return (
    <iframe
      ref={frame}
      className="ins-frame tall"
      title={alt}
      sandbox="allow-scripts"
      allow={FRAME_ALLOW}
      referrerPolicy="no-referrer"
      {...(isMock() ? { srcDoc: '<p>PDF pages are drawn in the desktop app.</p>' } : { src: schemeUrl('ordcontent', '/viewer/pdf') })}
    />
  );
}

/** Images as data: URLs: the content keeps an opaque origin and the frame headers stay strict. */
function ImageView({ id, path, alt, contentType, size, compact }: ByteProps & { compact?: boolean }) {
  const { data, error } = useBytes(path, true);
  const [failed, setFailed] = useState<string | null>(null);
  const type = data?.content_type.split(';')[0].trim().toLowerCase() ?? '';
  const src = data ? `data:${type.startsWith('image/') ? type : 'application/octet-stream'};base64,${data.body_base64}` : null;
  if (error || (src && failed === src)) {
    return compact ? <span className="muted">Image</span> : <Fallback title="This image cannot be shown" detail={error} id={id} path={path} contentType={contentType} size={size} />;
  }
  if (!src) return <span className="muted">Loading...</span>;
  return <img src={src} alt={alt} style={imageStyle} onError={() => setFailed(src)} />;
}

const imageStyle = { width: '100%', height: '100%', objectFit: 'contain', imageRendering: 'pixelated' } as const;

/** Audio and video from memory: web views cannot reliably stream from a custom scheme. */
function MediaView({ id, path, alt, contentType, size, video }: ByteProps & { video: boolean }) {
  const { data, error } = useBytes(path, true);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    if (!data) { setUrl(null); return; }
    // Only ever an audio/ or video/ type, so the URL cannot be opened as a page.
    const type = /^(audio|video)\//.test(data.content_type) ? data.content_type : video ? 'video/mp4' : 'audio/mpeg';
    const next = URL.createObjectURL(new Blob([decode(data)], { type }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [data, video]);
  if (error || failed) return <Fallback title={`This ${video ? 'video' : 'audio'} cannot be played here`} detail={error} id={id} path={path} contentType={contentType} size={size} />;
  if (!url) return <span className="muted">Loading...</span>;
  // Linux web views often fail on larger files when asked to load all of it at once.
  const props = { controls: true, preload: 'metadata', src: url, style: { width: '100%' }, 'aria-label': alt, onError: () => setFailed(true) };
  return video ? <video {...props} /> : <audio {...props} />;
}

export function InscriptionContent({
  id, kind, number, contentLength, compact, path, contentType, localText, localImage, label,
}: {
  id: string;
  kind: InscriptionKind;
  number: number;
  contentLength?: number | null;
  compact?: boolean;
  /** ordcontent:// path to load instead of /content/<id>. */
  path?: string;
  contentType?: string | null;
  localText?: string;
  localImage?: string;
  label?: string;
}) {
  const isText = kind === 'text' || kind === 'json';
  const sealed = contentType === SEALED_CONTENT_TYPE;
  const at = path ?? `/content/${id}`;
  const tooLarge = (contentLength ?? 0) > MAX_PREVIEW_BYTES;
  const mock = isMock() && !path ? mockContent(id) : null;
  const src = localImage ?? (mock ? `data:${mock.type};charset=utf-8,${encodeURIComponent(mock.body)}` : schemeUrl('ordcontent', at));
  const bytes = useBytes(at, isText && !sealed && !tooLarge && localText === undefined);
  const alt = label ?? (number ? `Inscription number ${number}` : 'Inscription');
  const file = { id, path: at, alt, contentType, size: contentLength };

  if (sealed) {
    return (
      <div style={{ textAlign: 'center', padding: '1rem' }} className="muted">
        <Lock aria-hidden="true" />
        <div>Private note</div>
        {!compact && <div className="small">Encrypted. Only its recipients can open it.</div>}
      </div>
    );
  }
  if (tooLarge) {
    return compact ? <span className="muted">Large file</span> : <Fallback title="Too large to preview" {...file} />;
  }
  if (kind === 'image' || kind === 'svg') {
    if (localImage || isMock()) return <img src={src} alt={alt} loading="lazy" style={imageStyle} />;
    return <ImageView key={at} {...file} compact={compact} />;
  }
  if (isText) {
    if (bytes.error && !compact) return <Fallback title="Could not load this text" detail={bytes.error} {...file} />;
    let body = localText ?? (bytes.data ? new TextDecoder().decode(decode(bytes.data)) : bytes.error ? '(could not load this text)' : '');
    const cut = body.length > 200_000;
    body = body.slice(0, 200_000);
    if (kind === 'json') {
      try { body = JSON.stringify(JSON.parse(body), null, 2); } catch { /* show as is */ }
    }
    if (compact) return <pre aria-label={alt}>{body.slice(0, 400)}</pre>;
    return (
      <div style={{ width: '100%' }}>
        <pre className="ins-text" aria-label={alt} tabIndex={0}>{body}</pre>
        {cut && <Fallback title="Only the beginning is shown" {...file} />}
      </div>
    );
  }
  if (kind === 'html') {
    const mockDoc = mock ? mock.body : isMock() && localText !== undefined ? localText : null;
    if (compact) {
      // A still picture of the page: no scripts, nothing to click or focus.
      return (
        <span className="ins-still">
          <iframe title={alt} sandbox="" tabIndex={-1} aria-hidden="true" allow={FRAME_ALLOW} referrerPolicy="no-referrer" loading="lazy" scrolling="no" {...(mockDoc !== null ? { srcDoc: mockDoc } : { src })} />
        </span>
      );
    }
    return (
      <iframe
        className="ins-frame tall page"
        title={alt}
        sandbox="allow-scripts"
        allow={FRAME_ALLOW}
        referrerPolicy="no-referrer"
        {...(mockDoc !== null ? { srcDoc: mockDoc } : { src })}
      />
    );
  }
  if (kind === 'pdf') {
    if (compact) return <span className="muted" style={{ padding: '1rem', textAlign: 'center' }}><FileText aria-hidden="true" /><br />PDF document<br /><small>Open to read</small></span>;
    return <PdfView key={at} {...file} />;
  }
  if (kind === 'audio') return compact ? <span className="muted">Audio</span> : <MediaView {...file} video={false} />;
  if (kind === 'video') return compact ? <span className="muted">Video</span> : <MediaView {...file} video />;
  if (compact) {
    return (
      <span className="muted" style={{ padding: '1rem', textAlign: 'center' }}>
        <FileQuestion aria-hidden="true" /><br />{kind === 'model' ? '3D model' : 'File'}<br /><small>{contentType ?? ''}</small>
      </span>
    );
  }
  return <Fallback title={kind === 'model' ? '3D models are not previewed' : 'This type is not previewed'} {...file} />;
}

/** Ordpool's content categories, computed from a content type (same as the Rust side). */
export function kindFor(contentType: string | null | undefined): InscriptionKind {
  const ct = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (ct === 'image/svg+xml') return 'svg';
  if (ct === 'text/html') return 'html';
  if (ct === 'application/json') return 'json';
  if (ct === 'application/pdf') return 'pdf';
  if (ct.startsWith('image/')) return 'image';
  if (ct.startsWith('text/')) return 'text';
  if (ct.startsWith('audio/')) return 'audio';
  if (ct.startsWith('video/')) return 'video';
  if (ct.startsWith('model/')) return 'model';
  return 'other';
}
