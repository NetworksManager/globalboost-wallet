// Safe inscription viewer.
// Images and SVG load as <img> (SVG scripts never run in an image). HTML runs only in
// <iframe sandbox="allow-scripts"> served by the ordcontent:// scheme, whose policy
// blocks every network request except other inscriptions, repeats the sandbox as a CSP
// directive (so the document keeps an opaque origin even outside this iframe), and turns
// off camera, microphone, location and similar features. Text is shown as text.
//
// `path` shows content the wallet holds itself (a draft before inscribing, or a private
// note opened on this computer); `localText` / `localImage` show the user's own file
// before anything is prepared.
import { useEffect, useState } from 'react';
import { FileQuestion, Lock } from 'lucide-react';
import { isMock, schemeUrl } from '../../lib/api';
import { mockContent } from '../../lib/mockContent';
import { formatBytes } from '../../lib/format';
import { SEALED_CONTENT_TYPE, type InscriptionKind } from '../../lib/types';

/** Features the sandboxed frame may never use, in addition to the response's Permissions-Policy. */
const FRAME_ALLOW = "camera 'none'; microphone 'none'; geolocation 'none'; usb 'none'; serial 'none'; payment 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'";

function useText(src: string, mockBody: string | null, enabled: boolean, given?: string) {
  const [text, setText] = useState<string | null>(given ?? null);
  useEffect(() => {
    if (given !== undefined) {
      setText(given);
      return;
    }
    if (!enabled) return;
    let live = true;
    if (isMock()) {
      setText(mockBody ?? '');
      return;
    }
    fetch(src)
      .then((r) => r.text())
      .then((t) => live && setText(t.slice(0, 200_000)))
      .catch(() => live && setText('(could not load this text)'));
    return () => {
      live = false;
    };
  }, [src, enabled, given, mockBody]);
  return text;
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
  const mock = isMock() && !path ? mockContent(id) : null;
  const src = localImage ?? (mock ? `data:${mock.type};charset=utf-8,${encodeURIComponent(mock.body)}` : schemeUrl('ordcontent', path ?? `/content/${id}`));
  const text = useText(src, mock?.body ?? null, isText, localText);
  const alt = label ?? (number ? `Inscription number ${number}` : 'Inscription');

  if (contentType === SEALED_CONTENT_TYPE) {
    return (
      <div style={{ textAlign: 'center', padding: '1rem' }} className="muted">
        <Lock aria-hidden="true" />
        <div>Private note</div>
        {!compact && <div className="small">Encrypted. Only its recipients can open it.</div>}
      </div>
    );
  }
  if (kind === 'image' || kind === 'svg') {
    return <img src={src} alt={alt} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'contain', imageRendering: 'pixelated' }} />;
  }
  if (isText) {
    let body = text ?? '';
    if (kind === 'json') {
      try { body = JSON.stringify(JSON.parse(body), null, 2); } catch { /* show as is */ }
    }
    return compact ? <pre aria-label={alt}>{body.slice(0, 400)}</pre> : <pre className="ins-text" aria-label={alt} tabIndex={0}>{body}</pre>;
  }
  if (kind === 'html') {
    if (compact) return <span className="muted" style={{ padding: '1rem', textAlign: 'center' }}>Interactive HTML<br /><small>Open to view safely</small></span>;
    const mockDoc = mock ? mock.body : isMock() && localText !== undefined ? localText : null;
    return (
      <iframe
        className="ins-frame"
        title={alt}
        sandbox="allow-scripts"
        allow={FRAME_ALLOW}
        referrerPolicy="no-referrer"
        loading="lazy"
        {...(mockDoc !== null ? { srcDoc: mockDoc } : { src })}
      />
    );
  }
  if (kind === 'audio') return compact ? <span className="muted">Audio</span> : <audio controls src={src} style={{ width: '100%' }} aria-label={alt} />;
  if (kind === 'video') return compact ? <span className="muted">Video</span> : <video controls src={src} style={{ width: '100%' }} aria-label={alt} />;
  return (
    <div style={{ textAlign: 'center', padding: '1rem' }} className="muted">
      <FileQuestion aria-hidden="true" />
      <div>{kind.toUpperCase()} content is not previewed</div>
      <div className="small">{formatBytes(contentLength)}</div>
    </div>
  );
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
