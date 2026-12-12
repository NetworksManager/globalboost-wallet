// Formatting helpers. Amounts are integer boosts; parsing never uses floating point.

export type Unit = 'BSTY' | 'boosts';
const COIN = 100_000_000;

export function formatAmount(boosts: number, unit: Unit = 'BSTY', opts: { sign?: boolean; minDecimals?: number; withUnit?: boolean } = {}): string {
  const { sign = false, minDecimals = 2, withUnit = true } = opts;
  const neg = boosts < 0;
  const abs = Math.abs(Math.round(boosts));
  let body: string;
  if (unit === 'boosts') {
    body = abs.toLocaleString('en-US');
  } else {
    const whole = Math.floor(abs / COIN);
    let frac = String(abs % COIN).padStart(8, '0');
    while (frac.length > minDecimals && frac.endsWith('0')) frac = frac.slice(0, -1);
    body = whole.toLocaleString('en-US') + (frac ? '.' + frac : '');
  }
  const s = (neg ? '−' : sign && boosts > 0 ? '+' : '') + body;
  return withUnit ? `${s} ${unit === 'boosts' ? 'boosts' : 'BSTY'}` : s;
}

/** Parse "1,234.5" BSTY (or whole boosts) into integer boosts. Returns an error message instead of throwing. */
export function parseAmount(input: string, unit: Unit = 'BSTY'): { boosts: number } | { error: string } {
  const t = input.replace(/[,_\s]/g, '');
  if (!t) return { error: 'Enter an amount.' };
  if (unit === 'boosts') {
    if (!/^\d+$/.test(t)) return { error: 'Use whole numbers for boosts.' };
    return { boosts: Number(t) };
  }
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || (m[1] === '' && (m[2] ?? '') === '')) return { error: 'Enter a number such as 12.5' };
  const frac = m[2] ?? '';
  if (frac.length > 8) return { error: 'BSTY has at most 8 decimal places.' };
  const boosts = Number(m[1] || '0') * COIN + Number(frac.padEnd(8, '0'));
  if (!Number.isSafeInteger(boosts) || boosts > 21_000_000 * COIN) return { error: 'That amount is too large.' };
  return { boosts };
}

export function shortId(id: string, n = 8): string {
  return id.length > n * 2 + 1 ? `${id.slice(0, n)}…${id.slice(-n)}` : id;
}

/** Split an address or id into groups of 4 characters for easier reading aloud and comparing. */
export function chunk(s: string, size = 4): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
  return out;
}

export function timeAgo(unix: number): string {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - unix));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 7200) return '1 hour ago';
  if (s < 86400) return `${Math.floor(s / 3600)} hours ago`;
  if (s < 86400 * 2) return '1 day ago';
  if (s < 86400 * 14) return `${Math.floor(s / 86400)} days ago`;
  return new Date(unix * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function dateTime(unix: number): string {
  return new Date(unix * 1000).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatHashrate(hps: number): string {
  if (!hps || hps <= 0) return '0 H/s';
  const units = ['H/s', 'kH/s', 'MH/s', 'GH/s', 'TH/s'];
  let v = hps;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(v < 10 ? 2 : 1)} ${units[i]}`;
}

export function formatDuration(secs: number): string {
  if (!isFinite(secs) || secs <= 0) return 'unknown';
  if (secs < 90) return `${Math.round(secs)} seconds`;
  if (secs < 5400) return `${Math.round(secs / 60)} minutes`;
  if (secs < 172800) return `${(secs / 3600).toFixed(1)} hours`;
  if (secs < 86400 * 60) return `${(secs / 86400).toFixed(1)} days`;
  return `${(secs / 86400 / 365).toFixed(1)} years`;
}

export function formatBytes(n: number | null | undefined): string {
  if (n == null) return 'unknown size';
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
