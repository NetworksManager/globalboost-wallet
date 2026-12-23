// The parts that need no canvas (jsdom has none). Drawing, formats and real photos are
// covered in a real browser by tools/e2e/image_resize.py.
import { describe, expect, it } from 'vitest';
import { dataUrlBytes, downsizeImage, fitSize, isStillPicture, MAX_SIDE } from './image';

// jsdom's Blob has no arrayBuffer().
Blob.prototype.arrayBuffer ??= function (this: Blob) {
  return new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result as ArrayBuffer); r.readAsArrayBuffer(this); });
};

const bytes = (...parts: (string | number[])[]) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));
const chunk = (type: string, length: number) => bytes([0, 0, 0, length], type, new Array(length + 4).fill(0));
const PNG = [137, 80, 78, 71, 13, 10, 26, 10];
const file = (b: Uint8Array) => new File([b as BlobPart], 'picture');

describe('picture sizes', () => {
  it('puts the longest side at 1800 pixels and keeps the shape', () => {
    expect(fitSize(4032, 3024, MAX_SIDE)).toEqual({ width: 1800, height: 1350 });
    expect(fitSize(3024, 4032, MAX_SIDE)).toEqual({ width: 1350, height: 1800 });
    expect(fitSize(12_000, 9_000, MAX_SIDE)).toEqual({ width: 1800, height: 1350 });
  });

  it('never enlarges a picture and never makes a side disappear', () => {
    expect(fitSize(24, 24, MAX_SIDE)).toEqual({ width: 24, height: 24 });
    expect(fitSize(1800, 1800, MAX_SIDE)).toEqual({ width: 1800, height: 1800 });
    expect(fitSize(20_000, 2, MAX_SIDE)).toEqual({ width: 1800, height: 1 });
  });

  it('counts the bytes behind a data URL', () => {
    for (const text of ['', 'a', 'ab', 'abc', 'abcd']) expect(dataUrlBytes(`data:image/png;base64,${btoa(text)}`)).toBe(text.length);
  });
});

describe('what may be resized', () => {
  it('refuses other files and web addresses', async () => {
    await expect(downsizeImage(new File(['hello'], 'a.txt', { type: 'text/plain' }))).rejects.toThrow(/not a picture/);
    await expect(downsizeImage('https://example.com/art.png')).rejects.toThrow(/not a picture/);
    await expect(downsizeImage('data:text/html,<p>')).rejects.toThrow(/not a picture/);
  });

  it('tells still pictures from animations and drawings', async () => {
    const still = (b: Uint8Array, type: string) => isStillPicture(file(b), type);
    expect(await still(bytes(PNG, [...chunk('IHDR', 13)], [...chunk('IDAT', 4)]), 'image/png')).toBe(true);
    expect(await still(bytes(PNG, [...chunk('IHDR', 13)], [...chunk('acTL', 8)], [...chunk('IDAT', 4)]), 'image/png')).toBe(false);
    expect(await still(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 ', new Array(12).fill(0)), 'image/webp')).toBe(true);
    expect(await still(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8X', [10, 0, 0, 0, 0x10, 0, 0, 0]), 'image/webp')).toBe(true);
    expect(await still(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8X', [10, 0, 0, 0, 0x12, 0, 0, 0]), 'image/webp')).toBe(false);
    expect(await still(bytes([0, 0, 0, 28], 'ftypavif', [0, 0, 0, 0], 'avifmif1miaf'), 'image/avif')).toBe(true);
    expect(await still(bytes([0, 0, 0, 28], 'ftypavis', [0, 0, 0, 0], 'avismsf1miaf'), 'image/avif')).toBe(false);
    expect(await still(bytes([255, 216, 255]), 'image/jpeg')).toBe(true);
    expect(await still(bytes('GIF89a'), 'image/gif')).toBe(false);
    expect(await still(bytes('<svg/>'), 'image/svg+xml')).toBe(false);
  });
});
