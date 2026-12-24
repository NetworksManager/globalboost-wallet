// The planning behind the picture and video resizers. Drawing and recording need a real web
// view: see "Resizing" in docs/TESTING.md.
import { describe, expect, it } from 'vitest';
import { fitBudget, isAnimated, plan, resizedName } from './imageResize';
import { addWebmDuration, handbrakeCommand, nextTry, pickRecorder, planBitrate, planGeometry, repairMp4 } from './videoResize';

const bytes = (...parts: (string | number[])[]) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));

describe('picture size', () => {
  it('caps the longest side, keeps the shape and never enlarges', () => {
    expect(plan({ width: 4000, height: 3000 }, 1800)).toEqual({ width: 1800, height: 1350 });
    expect(plan({ width: 3000, height: 4000 }, 1800)).toEqual({ width: 1350, height: 1800 });
    expect(plan({ width: 600, height: 900 }, 1800)).toEqual({ width: 600, height: 900 });
    expect(plan({ width: 4000, height: 3000 }, 1800, 0.5)).toEqual({ width: 900, height: 675 });
    expect(plan({ width: 5, height: 5000 }, 100)).toEqual({ width: 1, height: 100 });
  });

  it('lowers the quality first and the size second to meet a limit', async () => {
    const encode = async (scale: number, quality: number) => ({ size: Math.round(1_000_000 * scale * scale * quality) });
    const quality = await fitBudget(encode, { quality: 0.8, lossy: true, maxBytes: 500_000 });
    expect(quality).toMatchObject({ fits: true, scale: 1 });
    expect(quality.quality).toBeGreaterThan(0.44);
    const smaller = await fitBudget(encode, { quality: 0.8, lossy: true, maxBytes: 100_000 });
    expect(smaller.fits).toBe(true);
    expect(smaller.scale).toBeLessThan(0.6);
    expect(smaller.result.size).toBeLessThanOrEqual(100_000);
    const lossless = await fitBudget(encode, { quality: 1, lossy: false, maxBytes: 250_000 });
    expect(lossless).toMatchObject({ fits: true, quality: 1 });
    expect((await fitBudget(async () => ({ size: 10 }), { quality: 1, lossy: true, maxBytes: 1 })).fits).toBe(false);
  });

  it('tells animations from still pictures', () => {
    const image = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 1, 0];
    const gif = bytes('GIF89a', [1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255]);
    expect(isAnimated(bytes([...gif], [0x21, 0xf9, 4, 0, 0, 0, 0, 0], image, [0x3b]))).toBe(false);
    expect(isAnimated(bytes([...gif], [0x21, 0xf9, 4, 0, 0, 0, 0, 0], image, [0x21, 0xf9, 4, 0, 0, 0, 0, 0], image, [0x3b]))).toBe(true);
    const png = bytes([0x89], 'PNG', [13, 10, 26, 10], [0, 0, 0, 0], 'IHDR', [0, 0, 0, 0]);
    expect(isAnimated(bytes([...png], [0, 0, 0, 0], 'IDAT', [0, 0, 0, 0]))).toBe(false);
    expect(isAnimated(bytes([...png], [0, 0, 0, 0], 'acTL', [0, 0, 0, 0]))).toBe(true);
    expect(isAnimated(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8X', [10, 0, 0, 0, 2, 0, 0, 0]))).toBe(true);
    expect(isAnimated(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 ', [10, 0, 0, 0, 2, 0, 0, 0]))).toBe(false);
    expect(isAnimated(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);
  });

  it('names the result', () => {
    expect(resizedName('photo.final.PNG', 'webp')).toBe('photo.final.webp');
    expect(resizedName('photo', 'jpg')).toBe('photo.jpg');
  });
});

describe('video plan', () => {
  it('works out the bitrate and a picture it can carry', () => {
    const ten = planBitrate({ targetBytes: 380_000, seconds: 10 });
    expect(ten.feasible).toBe(true);
    expect(ten.videoKbps).toBeGreaterThan(280);
    expect(ten.videoKbps).toBeLessThan(304);
    expect(planBitrate({ targetBytes: 380_000, seconds: 10, audioKbps: 32 }).videoKbps).toBe(ten.videoKbps - 32);
    expect(planBitrate({ targetBytes: 380_000, seconds: 600 }).feasible).toBe(false);
    const g = planGeometry({ width: 1920, height: 1080 }, ten.videoKbps, 24, 'h264');
    expect(g).toEqual({ width: 480, height: 270 });
    expect(planGeometry({ width: 1080, height: 1920 }, ten.videoKbps, 24, 'h264')).toEqual({ width: 270, height: 480 });
    expect(planGeometry({ width: 200, height: 100 }, 5000, 24, 'h264')).toEqual({ width: 200, height: 100 });
  });

  it('lowers the bitrate when the result is over, and the picture too when it is far over', () => {
    const size = { width: 960, height: 540 };
    expect(nextTry({ attempt: 1, size, videoKbps: 300, gotBytes: 300_000, targetBytes: 380_000 })).toBeNull();
    expect(nextTry({ attempt: 1, size, videoKbps: 300, gotBytes: 400_000, targetBytes: 380_000 })).toEqual({ size, videoKbps: 267 });
    expect(nextTry({ attempt: 1, size, videoKbps: 700, gotBytes: 1_300_000, targetBytes: 380_000 })).toEqual({ size: { width: 504, height: 284 }, videoKbps: 192 });
    expect(nextTry({ attempt: 2, size, videoKbps: 300, gotBytes: 390_000, targetBytes: 380_000 })!.size).toEqual({ width: 816, height: 460 });
  });

  it('prefers the format that plays everywhere', () => {
    expect(pickRecorder(false, () => true)).toMatchObject({ type: 'video/mp4', codec: 'h264' });
    expect(pickRecorder(true, (m) => m.startsWith('video/webm'))).toEqual({ mime: 'video/webm;codecs=vp9,opus', type: 'video/webm', codec: 'vp9' });
    expect(pickRecorder(false, () => false)).toBeNull();
  });

  it('writes the length into a recording that has none', () => {
    const live = (info: number[]) => bytes([0x1a, 0x45, 0xdf, 0xa3, 0x82, 1, 2], [0x18, 0x53, 0x80, 0x67, 0x01, 255, 255, 255, 255, 255, 255, 255], [0x15, 0x49, 0xa9, 0x66, 0x80 + info.length], info, [0x16, 0x54]);
    const fixed = addWebmDuration(live([0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40]), 12.5);
    const at = fixed.findIndex((b, i) => b === 0x44 && fixed[i + 1] === 0x89 && fixed[i + 2] === 0x88);
    expect(new DataView(fixed.buffer).getFloat64(at + 3)).toBe(12_500);
    expect([...fixed.slice(-2)]).toEqual([0x16, 0x54]);
    // Already there, not a live recording, or not WebM at all: untouched.
    const has = live([0x44, 0x89, 0x84, 0, 0, 0, 0]);
    expect(addWebmDuration(has, 1)).toBe(has);
    const other = bytes('not a video');
    expect(addWebmDuration(other, 1)).toBe(other);
  });

  it('repairs the doubled headers and the missing length of Linux recordings', () => {
    const box = (type: string, ...inner: number[][]) => {
      const body = inner.flat();
      return [0, 0, (body.length + 8) >> 8, (body.length + 8) & 255, ...[...type].map((c) => c.charCodeAt(0)), ...body];
    };
    const zeros = (n: number) => new Array<number>(n).fill(0);
    const ftyp = box('ftyp', [105, 115, 111, 109]);
    const moov = (ticks: number[]) => box('moov', box('mvhd', zeros(12), [0, 0, 0x03, 0xe8], zeros(4)), box('mvex', box('mehd', [1, 0, 0, 0], ticks)));
    const moof = box('moof', [1, 2, 3]);
    const mdat = box('mdat', [9, 9]);
    const fixed = repairMp4(new Uint8Array([...ftyp, ...ftyp, ...moov(zeros(8)), ...moof, ...mdat, ...moof, ...moof, ...mdat]), 6);
    expect([...fixed]).toEqual([...ftyp, ...moov([0, 0, 0, 0, 0, 0, 0x17, 0x70]), ...moof, ...mdat, ...moof, ...mdat]);
    expect([...repairMp4(fixed, 9)]).toEqual([...fixed]);
    const other = bytes('not a video at all');
    expect(repairMp4(other, 1)).toBe(other);
  });

  it('quotes file names in the HandBrake command', () => {
    expect(handbrakeCommand('clip.mov', 380_000)).toBe('node tools/video-resizer/resize-video.mjs clip.mov --target-size 380k');
    expect(handbrakeCommand("my dog's $(clip).mov", 1234)).toContain(`'my dog'\\''s $(clip).mov' --target-size 1234`);
  });
});
