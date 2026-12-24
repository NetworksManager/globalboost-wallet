/**
 * Picture resizer for inscriptions and paper wallets.
 *
 * Ported from the BSTY Paper Wallet's art loader (`ninja.art`) and the resizer Ordpool
 * GlobalBoost built on it (`frontend/src/lib/imageResize.ts`): never enlarge, keep the
 * longest side to 1800 px, draw with high-quality smoothing, then work the file down to a
 * size limit by lowering the quality first and the picture size second.
 *
 * Everything happens on this computer, with the web view's own canvas.
 */

export type OutputFormat = 'image/webp' | 'image/jpeg' | 'image/png';

export interface Size { width: number; height: number }

/** Longest side the paper wallet keeps. */
export const MAX_EDGE = 1800;
/** Size Ordpool's inscribe tool aims for; one standard reveal holds a little more. */
export const TARGET_BYTES = 380_000;

export interface ResizeOptions {
  maxEdge: number;
  /** null picks WebP where this system can write it, else PNG for transparency, else JPEG. */
  format: OutputFormat | null;
  /** 0.05 to 1 (PNG is lossless and ignores it). */
  quality: number;
  maxBytes: number | null;
}

export const DEFAULT_OPTIONS: ResizeOptions = { maxEdge: MAX_EDGE, format: null, quality: 0.82, maxBytes: TARGET_BYTES };

export const FORMAT_LABEL: Record<OutputFormat, string> = { 'image/webp': 'WebP', 'image/jpeg': 'JPEG', 'image/png': 'PNG' };
const EXTENSION: Record<OutputFormat, string> = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };

const px = (n: number) => Math.max(1, Math.round(n));

/** Size of the result: never enlarged, longest side capped. `scale` (at most 1) shrinks it further. */
export function plan(source: Size, maxEdge: number, scale = 1): Size {
  const s = Math.min(1, Math.max(1, maxEdge) / Math.max(source.width, source.height)) * scale;
  return { width: px(source.width * s), height: px(source.height * s) };
}

export interface BudgetResult<T> { result: T; scale: number; quality: number; fits: boolean; tries: number }

/**
 * Finds the best encoding within a byte budget: the asked quality first, then the highest
 * lower quality that fits, then a smaller picture. `encode` makes one encoding at a scale
 * and quality and reports its size.
 */
export async function fitBudget<T extends { size: number }>(
  encode: (scale: number, quality: number) => Promise<T>,
  opts: { quality: number; lossy: boolean; maxBytes: number | null; minQuality?: number; minScale?: number },
): Promise<BudgetResult<T>> {
  const minQuality = Math.min(opts.quality, opts.minQuality ?? 0.4);
  const minScale = opts.minScale ?? 0.08;
  let tries = 0;
  const run = (scale: number, quality: number) => { tries++; return encode(scale, quality); };
  let scale = 1;
  let smallest: { result: T; scale: number; quality: number } | null = null;
  for (;;) {
    const first = await run(scale, opts.quality);
    if (opts.maxBytes === null || first.size <= opts.maxBytes) return { result: first, scale, quality: opts.quality, fits: true, tries };
    let low = { result: first, quality: opts.quality };
    if (opts.lossy && minQuality < opts.quality) {
      const floor = await run(scale, minQuality);
      low = { result: floor, quality: minQuality };
      if (floor.size <= opts.maxBytes) {
        // The lowest quality fits: look for the highest one that still does.
        let best = low;
        let lo = minQuality;
        let hi = opts.quality;
        for (let i = 0; i < 5 && hi - lo > 0.03; i++) {
          const mid = (lo + hi) / 2;
          const r = await run(scale, mid);
          if (r.size <= opts.maxBytes) { best = { result: r, quality: mid }; lo = mid; } else hi = mid;
        }
        return { ...best, scale, fits: true, tries };
      }
    }
    if (!smallest || low.result.size < smallest.result.size) smallest = { ...low, scale };
    // Bytes follow the pixel count, so aim the next size at the budget with a margin.
    const next = scale * Math.min(0.9, Math.sqrt(opts.maxBytes / low.result.size) * 0.95);
    if (next < minScale || tries > 40) return { ...smallest, fits: false, tries };
    scale = next;
  }
}

/** "photo.final.PNG" resized to WebP is "photo.final.webp". */
export function resizedName(name: string, extension: string): string {
  const dot = name.lastIndexOf('.');
  return `${dot > 0 ? name.slice(0, dot) : name || 'file'}.${extension}`;
}

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

/** Whether a picture file holds several frames. A canvas keeps only the first one. */
export function isAnimated(b: Uint8Array): boolean {
  if (ascii(b, 0, 4) === 'GIF8') {
    // Walk the blocks and count images, so pixel data is never mistaken for one.
    let at = 13 + (b[10] & 0x80 ? 3 * 2 ** ((b[10] & 7) + 1) : 0);
    let frames = 0;
    while (at < b.length && b[at] !== 0x3b) {
      if (b[at] === 0x2c) {
        if (++frames > 1) return true;
        at += 10 + (b[at + 9] & 0x80 ? 3 * 2 ** ((b[at + 9] & 7) + 1) : 0) + 1;
      } else if (b[at] === 0x21) at += 2;
      else return false;
      while (at < b.length && b[at]) at += b[at] + 1;
      at++;
    }
    return false;
  }
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (ascii(b, 1, 3) === 'PNG') {
    for (let at = 8; at + 8 <= b.length; at += 12 + view.getUint32(at)) {
      const chunk = ascii(b, at + 4, 4);
      if (chunk === 'acTL') return true;
      if (chunk === 'IDAT') return false;
    }
    return false;
  }
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return ascii(b, 12, 4) === 'VP8X' && (b[20] & 2) !== 0;
  if (ascii(b, 4, 4) === 'ftyp') return ascii(b, 8, 4) === 'avis';
  return false;
}

// ---- web view side ----

export interface Decoded extends Size { image: CanvasImageSource; release: () => void }

/** Decodes a picture file the way the paper wallet does. */
export function decodeImage(file: Blob): Promise<Decoded> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    // An SVG without a size of its own gets the paper wallet's default.
    img.onload = () => resolve({ image: img, width: img.naturalWidth || 1200, height: img.naturalHeight || 1200, release: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('This computer cannot open that picture. Save it as a PNG or JPG and try again.'));
    };
    img.src = url;
  });
}

function canvasOf(size: Size): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('There is not enough memory to resize this picture.');
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

/** Large reductions go down in halves, which keeps fine detail cleaner. */
function render(src: Decoded, size: Size, background: string | null): HTMLCanvasElement {
  let { image, width: w, height: h } = src as { image: CanvasImageSource } & Size;
  while (size.width < w / 2 && size.height < h / 2) {
    const half = canvasOf({ width: px(w / 2), height: px(h / 2) });
    half.ctx.drawImage(image, 0, 0, half.canvas.width, half.canvas.height);
    image = half.canvas;
    w = half.canvas.width;
    h = half.canvas.height;
  }
  const { canvas, ctx } = canvasOf(size);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, size.width, size.height);
  }
  ctx.drawImage(image, 0, 0, size.width, size.height);
  return canvas;
}

/** Any see-through pixel, looked for in a small copy. */
function hasTransparency(src: Decoded): boolean {
  const small = render(src, plan(src, 256), null);
  const data = small.getContext('2d')!.getImageData(0, 0, small.width, small.height).data;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return true;
  return false;
}

function toBlob(canvas: HTMLCanvasElement, type: OutputFormat, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => {
      // A web view that cannot write the format silently writes PNG instead.
      if (!b || b.type !== type) reject(new Error(`This system cannot save ${FORMAT_LABEL[type]} pictures. Choose another format.`));
      else resolve(b);
    }, type, quality);
  });
}

let webp: Promise<boolean> | null = null;
/** Windows can write WebP; the web views of macOS and Linux cannot. */
export function canWriteWebp(): Promise<boolean> {
  webp ??= toBlob(canvasOf({ width: 2, height: 2 }).canvas, 'image/webp', 0.8).then(() => true, () => false);
  return webp;
}

export interface ResizeResult extends Size {
  name: string;
  type: OutputFormat;
  blob: Blob;
  original: Size;
  originalBytes: number;
  quality: number;
  /** False when even the smallest attempt is over the limit. */
  fits: boolean;
}

export async function resizeImage(file: Blob, name: string, opts: ResizeOptions): Promise<ResizeResult> {
  const src = await decodeImage(file);
  try {
    const original = { width: src.width, height: src.height };
    const type = opts.format ?? ((await canWriteWebp()) ? 'image/webp' : hasTransparency(src) ? 'image/png' : 'image/jpeg');
    // JPEG has no transparency; white is what paper and most viewers show behind it.
    const background = type === 'image/jpeg' ? '#ffffff' : null;
    let drawn: { scale: number; canvas: HTMLCanvasElement } | null = null;
    const found = await fitBudget(
      async (scale, quality) => {
        if (drawn?.scale !== scale) drawn = { scale, canvas: render(src, plan(original, opts.maxEdge, scale), background) };
        const blob = await toBlob(drawn.canvas, type, quality);
        return { size: blob.size, blob, width: drawn.canvas.width, height: drawn.canvas.height };
      },
      { quality: opts.quality, lossy: type !== 'image/png', maxBytes: opts.maxBytes },
    );
    const { blob, width, height } = found.result;
    return { name: resizedName(name, EXTENSION[type]), type, blob, width, height, original, originalBytes: file.size, quality: found.quality, fits: found.fits };
  } finally {
    src.release();
  }
}

export type Prepared =
  | { kind: 'kept'; size: Size | null; why: 'small' | 'smaller' | 'vector' }
  /** Resizing would drop the movement, so it is left to the user. */
  | { kind: 'animated' }
  | { kind: 'resized'; result: ResizeResult };

/**
 * What happens to a picture the moment it is chosen. Pictures that already fit are left
 * exactly as they are; larger ones are resized, unless that would not make them smaller.
 */
export async function prepareImage(file: File, type: string, limits: { maxEdge: number; maxBytes: number; allowed: number }): Promise<Prepared> {
  if (type === 'image/svg+xml') return { kind: 'kept', size: null, why: 'vector' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const animated = isAnimated(bytes);
  if (animated) return file.size <= limits.allowed ? { kind: 'kept', size: null, why: 'small' } : { kind: 'animated' };
  const src = await decodeImage(file);
  const size = { width: src.width, height: src.height };
  src.release();
  if (Math.max(size.width, size.height) <= limits.maxEdge && file.size <= limits.allowed) return { kind: 'kept', size, why: 'small' };
  const result = await resizeImage(file, file.name, { ...DEFAULT_OPTIONS, maxEdge: limits.maxEdge, maxBytes: limits.maxBytes });
  if (file.size <= limits.allowed && result.blob.size >= file.size) return { kind: 'kept', size, why: 'smaller' };
  return { kind: 'resized', result };
}
