// Accessible building blocks. Every interactive element has a visible label, a
// 48px target, a visible focus ring and, where useful, a tooltip that also shows on focus.
import {
  cloneElement, isValidElement, useEffect, useId, useRef, useState,
  type ButtonHTMLAttributes, type ReactElement, type ReactNode,
} from 'react';
import QRCode from 'qrcode';
import { AlertTriangle, CheckCircle2, Copy, Info, OctagonAlert, X } from 'lucide-react';
import { chunk, formatAmount, type Unit } from '../lib/format';

type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  variant = 'secondary', size, icon, tip, busy, children, className = '', ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: 'sm' | 'lg'; icon?: ReactNode; tip?: string; busy?: boolean }) {
  const btn = (
    <button
      type="button"
      className={`btn btn-${variant} ${size ? 'btn-' + size : ''} ${children ? '' : 'icon-btn'} ${className}`}
      aria-busy={busy || undefined}
      {...rest}
      disabled={rest.disabled || busy}
    >
      {busy ? <span className="spinner" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
  return tip ? <Tip text={tip}>{btn}</Tip> : btn;
}

/**
 * Tooltip shown on hover and on keyboard focus, linked with aria-describedby.
 * Rendered in a fixed layer so it is never clipped by scrolling panels.
 */
export function Tip({ text, children, below }: { text: string; children: ReactElement; below?: boolean }) {
  const id = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; place: 'above' | 'below' | 'right' } | null>(null);
  const show = () => {
    const el = wrap.current?.firstElementChild as HTMLElement | null;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const inSidebar = !!el.closest('.sidebar');
    if (inSidebar) setPos({ left: r.right + 12, top: r.top + r.height / 2, place: 'right' });
    else if (below || r.top < 90) setPos({ left: r.left + r.width / 2, top: r.bottom + 10, place: 'below' });
    else setPos({ left: r.left + r.width / 2, top: r.top - 10, place: 'above' });
  };
  const hide = () => setPos(null);
  useEffect(() => {
    if (!pos) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && hide();
    window.addEventListener('scroll', hide, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [pos]);
  const child = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, { 'aria-describedby': id })
    : children;
  const style: React.CSSProperties | undefined = pos
    ? pos.place === 'right'
      ? { left: pos.left, top: pos.top, transform: 'translateY(-50%)' }
      : pos.place === 'below'
        ? { left: Math.max(8, Math.min(window.innerWidth - 8, pos.left)), top: pos.top, transform: 'translateX(-50%)' }
        : { left: Math.max(8, Math.min(window.innerWidth - 8, pos.left)), top: pos.top, transform: 'translate(-50%, -100%)' }
    : undefined;
  return (
    <span className="tip-wrap" ref={wrap} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {child}
      {/* Always in the DOM (hidden) so aria-describedby resolves; shown in a fixed layer when active. */}
      <span role="tooltip" id={id} className={`tip ${pos ? 'open' : ''}`} style={style}>{text}</span>
    </span>
  );
}

/** A small "?" button that explains a term. */
export function HelpTip({ text, label = 'More information' }: { text: string; label?: string }) {
  return (
    <Tip text={text}>
      <button type="button" className="help-dot" aria-label={label}>?</button>
    </Tip>
  );
}

export function Field({
  label, hint, error, ok, children, htmlFor, help,
}: { label: ReactNode; hint?: ReactNode; error?: string | null; ok?: string | null; children: ReactNode; htmlFor: string; help?: string }) {
  return (
    <div className="field">
      <div className="row" style={{ gap: '0.5rem' }}>
        <label htmlFor={htmlFor}>{label}</label>
        {help && <HelpTip text={help} />}
      </div>
      {children}
      {hint && !error && <div className="hint" id={`${htmlFor}-hint`}>{hint}</div>}
      {error && (
        <div className="error" id={`${htmlFor}-error`} role="alert">
          <AlertTriangle size={18} aria-hidden="true" /> {error}
        </div>
      )}
      {ok && !error && (
        <div className="ok-msg"><CheckCircle2 size={18} aria-hidden="true" /> {ok}</div>
      )}
    </div>
  );
}

const CALLOUT_ICON = { info: Info, success: CheckCircle2, caution: AlertTriangle, danger: OctagonAlert };

export function Callout({ kind = 'info', title, children, role }: { kind?: 'info' | 'success' | 'caution' | 'danger'; title?: string; children?: ReactNode; role?: 'alert' | 'status' }) {
  const Icon = CALLOUT_ICON[kind];
  return (
    <div className={`callout ${kind}`} role={role}>
      <Icon aria-hidden="true" />
      <div>
        {title && <div className="callout-title">{title}</div>}
        {children}
      </div>
    </div>
  );
}

export function Pill({ kind, icon, children, tip }: { kind?: 'ok' | 'warn' | 'bad' | 'info'; icon?: ReactNode; children: ReactNode; tip?: string }) {
  const p = <span className={`pill ${kind ?? ''}`} tabIndex={tip ? 0 : undefined}>{icon}{children}</span>;
  return tip ? <Tip text={tip} below>{p}</Tip> : p;
}

export function Amount({ boosts, unit, sign, className = '' }: { boosts: number; unit: Unit; sign?: boolean; className?: string }) {
  const cls = sign ? (boosts > 0 ? 'pos' : boosts < 0 ? 'neg' : '') : '';
  return <span className={`amount num ${cls} ${className}`}>{formatAmount(boosts, unit, { sign })}</span>;
}

/** Address or id in groups of four, easier to compare and read aloud. Screen readers get the plain text. */
export function Chunked({ value, className = '' }: { value: string; className?: string }) {
  return (
    <span className={`chunked ${className}`}>
      <span className="sr-only">{value}</span>
      <span aria-hidden="true">
        {chunk(value).map((c, i) => <span key={i}>{c}</span>)}
      </span>
    </span>
  );
}

export function CopyButton({ text, label = 'Copy', size }: { text: string; label?: string; size?: 'sm' }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size={size}
      icon={done ? <CheckCircle2 aria-hidden="true" /> : <Copy aria-hidden="true" />}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 2000);
        } catch {
          /* clipboard unavailable */
        }
      }}
      tip="Copies to the clipboard. Paste it only where you mean to."
    >
      <span aria-live="polite">{done ? 'Copied' : label}</span>
    </Button>
  );
}

export function QrCode({ value, size = 240, label }: { value: string; size?: number; label: string }) {
  const [src, setSrc] = useState<string>('');
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(value, { errorCorrectionLevel: 'M', margin: 1, width: size, color: { dark: '#000000', light: '#ffffff' } })
      .then((u) => live && setSrc(u))
      .catch(() => live && setSrc(''));
    return () => {
      live = false;
    };
  }, [value, size]);
  return (
    <div className="qr" style={{ width: size + 28, height: size + 28 }}>
      {src ? <img src={src} width={size} height={size} alt={label} /> : <div className="skeleton" style={{ width: size, height: size }} />}
    </div>
  );
}

export function Progress({ value, label }: { value: number; label: string }) {
  const pct = Math.max(0, Math.min(100, value * 100));
  return (
    <div className="progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
      <div style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Tabs<K extends string>({ tabs, value, onChange, label }: { tabs: { id: K; label: string; icon?: ReactNode }[]; value: K; onChange: (k: K) => void; label: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: React.KeyboardEvent, i: number) => {
    let n = i;
    if (e.key === 'ArrowRight') n = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = tabs.length - 1;
    else return;
    e.preventDefault();
    onChange(tabs[n].id);
    refs.current[n]?.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((t, i) => (
        <button
          key={t.id}
          ref={(el) => { refs.current[i] = el; }}
          role="tab"
          id={`tab-${t.id}`}
          aria-selected={value === t.id}
          aria-controls={`panel-${t.id}`}
          tabIndex={value === t.id ? 0 : -1}
          className="tab"
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.icon}
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} tabIndex={0}>
      {children}
    </div>
  );
}

export function Segmented<K extends string>({ options, value, onChange, label }: { options: { id: K; label: string; tip?: string }[]; value: K; onChange: (k: K) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => {
        const b = (
          <button key={o.id} type="button" role="radio" aria-checked={value === o.id} onClick={() => onChange(o.id)}>
            {o.label}
          </button>
        );
        return o.tip ? <Tip key={o.id} text={o.tip}>{b}</Tip> : b;
      })}
    </div>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Modal dialog with focus trap, Escape to close and focus restored afterwards. */
export function Dialog({ title, onClose, children, footer, wide, describedBy }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; describedBy?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    // Focus order: an explicitly marked field, else the first form field in the body,
    // else the first focusable control. (React's autoFocus does not render an attribute.)
    const root = ref.current;
    const first =
      root?.querySelector<HTMLElement>('[data-autofocus]') ??
      root?.querySelector<HTMLElement>('.dialog-body input:not([type=hidden]):not([disabled]), .dialog-body textarea, .dialog-body select') ??
      root?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
      if (e.key === 'Tab' && ref.current) {
        const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (!items.length) return;
        const [a, b] = [items[0], items[items.length - 1]];
        if (e.shiftKey && document.activeElement === a) {
          e.preventDefault();
          b.focus();
        } else if (!e.shiftKey && document.activeElement === b) {
          e.preventDefault();
          a.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      prev?.focus();
    };
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={describedBy}>
        <div className="dialog-head">
          <h2 id={titleId}>{title}</h2>
          <Button variant="ghost" icon={<X aria-hidden="true" />} aria-label="Close" onClick={onClose} />
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function PageHead({ title, intro, actions, helpTopic, onHelp }: { title: string; intro?: ReactNode; actions?: ReactNode; helpTopic?: string; onHelp?: (t: string) => void }) {
  return (
    <div className="page-head">
      <div>
        <h1 id="page-title" tabIndex={-1}>{title}</h1>
        {intro && <p>{intro}</p>}
      </div>
      <div className="btn-row">
        {actions}
        {helpTopic && onHelp && (
          <Button variant="ghost" icon={<Info aria-hidden="true" />} onClick={() => onHelp(helpTopic)} tip="Open the guide for this screen">
            Guide
          </Button>
        )}
      </div>
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="card" style={{ textAlign: 'center', padding: '3rem 2rem' }}>
      <div style={{ display: 'inline-grid', placeItems: 'center', width: '4rem', height: '4rem', borderRadius: '50%', background: 'var(--surface-3)', marginBottom: '1rem' }} aria-hidden="true">{icon}</div>
      <h2>{title}</h2>
      <div className="muted" style={{ maxWidth: '36rem', margin: '0 auto' }}>{children}</div>
    </div>
  );
}
