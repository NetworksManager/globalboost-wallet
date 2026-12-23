// Makes pictures small enough to use. A phone photo is often 12 megapixels or more, which
// is slow to print and far too big to inscribe. Ported from the BSTY Paper Wallet
// (ninja.art.use), and used wherever this app takes a picture. It only draws on a canvas
// on this computer: nothing is fetched or sent.

/** Longest side of a resized picture in pixels, the same as in the BSTY Paper Wallet. */
export const MAX_SIDE = 1800;
/** Pictures up to this size stay PNG, because JPEG smears small icons and pixel art. */
const KEEP_SHARP = 256;

export interface ResizedImage {
  /** data: URL of the result. */
  src: string;
  type: 'image/jpeg' | 'image/png';
  bytes: number;
  width: number;
  height: number;
}

/** The size that keeps the shape and puts the longest side at `maxSide` or less. Never enlarges. */
export function fitSize(width: number, height: number, maxSide: number): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Bytes behind a base64 data: URL. */
export function dataUrlBytes(url: string): number {
  const b64 = url.slice(url.indexOf(',') + 1);
  return Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
}

async function loadImage(input: Blob | string): Promise<HTMLImageElement> {
  // Only pictures that are already on this computer. A web address would be a network request.
  if (typeof input === 'string' ? !input.startsWith('data:image/') : input.type && !input.type.startsWith('image/')) {
    throw new Error('That file is not a picture. PNG, JPG, WebP, GIF and SVG files work.');
  }
  const url = typeof input === 'string' ? input : URL.createObjectURL(input);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('This picture could not be opened. Save it as a PNG or JPG and try again.'));
      img.src = url;
    });
  } finally {
    if (typeof input !== 'string') URL.revokeObjectURL(url);
  }
}

// Some SVG files have no size of their own.
const sizeOf = (img: HTMLImageElement) => ({ width: img.naturalWidth || 1200, height: img.naturalHeight || 1200 });

/** Width and height of a picture in pixels, the way it is shown (camera rotation applied). */
export async function imageSize(input: Blob | string): Promise<{ width: number; height: number }> {
  return sizeOf(await loadImage(input));
}

function draw(img: HTMLImageElement, size: { width: number; height: number }) {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This picture could not be resized.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, size.width, size.height);
  return { canvas, ctx };
}

function hasTransparency(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  const { data } = ctx.getImageData(0, 0, width, height);
  // Not 255: WebKit's high quality scaling leaves 254 in pictures that are fully opaque.
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return true;
  return false;
}

/**
 * A copy of the picture whose longest side is at most `maxSide` pixels: JPEG, or PNG when it
 * has transparent parts or is tiny. With `maxBytes` it is made smaller still until it fits.
 * The copy has no hidden camera data, such as the place where a photo was taken.
 */
export async function downsizeImage(input: Blob | string, { maxSide = MAX_SIDE, maxBytes = Infinity } = {}): Promise<ResizedImage> {
  const img = await loadImage(input);
  const from = sizeOf(img);
  for (let side = maxSide; ; ) {
    const size = fitSize(from.width, from.height, side);
    const { canvas, ctx } = draw(img, size);
    const png = Math.max(size.width, size.height) <= KEEP_SHARP || hasTransparency(ctx, size.width, size.height);
    const type = png ? 'image/png' : 'image/jpeg';
    let src = canvas.toDataURL(type, 0.92);
    if (!png && dataUrlBytes(src) > maxBytes) src = canvas.toDataURL(type, 0.82);
    // A canvas that is too big for the web view comes back empty.
    if (!src.startsWith(`data:${type}`)) throw new Error('This picture could not be resized.');
    const bytes = dataUrlBytes(src);
    if (bytes <= maxBytes || side <= 64) return { src, type, bytes, ...size };
    side = Math.floor(Math.max(size.width, size.height) * Math.min(0.9, Math.max(0.5, Math.sqrt(maxBytes / bytes))));
  }
}

const tag = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));

/**
 * True for a PNG, JPEG, WebP or AVIF with a single frame. Animations, GIF and SVG are not:
 * redrawing them on a canvas would stop the animation or turn lines into dots.
 */
export async function isStillPicture(blob: Blob, type: string): Promise<boolean> {
  if (type === 'image/jpeg') return true;
  if (!['image/png', 'image/webp', 'image/avif'].includes(type)) return false;
  const b = new Uint8Array(await blob.arrayBuffer());
  if (type === 'image/webp') return !(tag(b, 12) === 'VP8X' && (b[20] & 2) !== 0);
  if (type === 'image/avif') return !Array.from({ length: 12 }, (_, i) => tag(b, 8 + i * 4)).includes('avis');
  // PNG: an animation announces itself (acTL) before the picture data (IDAT).
  const view = new DataView(b.buffer);
  for (let at = 8; at + 8 <= b.length; at += view.getUint32(at) + 12) {
    if (tag(b, at + 4) === 'acTL') return false;
    if (tag(b, at + 4) === 'IDAT') break;
  }
  return true;
}
