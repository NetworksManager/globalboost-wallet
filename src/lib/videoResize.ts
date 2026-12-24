/**
 * Video resizer for inscriptions.
 *
 * Ordpool GlobalBoost shrinks videos with HandBrake on the user's computer
 * (`tools/video-resizer`). The planning is the same here (bitrate from the size limit, the
 * largest picture that bitrate can carry, then another try if the result is over), but the
 * encoding is done by the web view itself: the video plays onto a small canvas and the web
 * view records it. That needs nothing installed. HandBrake makes smaller files for the same
 * quality, so its command is still offered (`handbrakeCommand`).
 */
import { resizedName, type Size } from './imageResize';

type Codec = 'h264' | 'vp9' | 'vp8';
/** Bits per pixel per frame below which a picture starts to fall apart, by codec. */
const MIN_BPP: Record<Codec, number> = { h264: 0.055, vp9: 0.04, vp8: 0.06 };
const LADDER = [1920, 1280, 960, 854, 640, 480, 426, 320, 240, 160];
export const SOUND_KBPS = 32;

/** Video bitrate (kbit/s) that makes a file of `targetBytes`, after sound and the container's own bytes. */
export function planBitrate({ targetBytes, seconds, audioKbps = 0 }: { targetBytes: number; seconds: number; audioKbps?: number }): { videoKbps: number; feasible: boolean } {
  if (!(seconds > 0)) throw new Error('This video has no length.');
  const overhead = 3500 + targetBytes * 0.015;
  const videoKbps = Math.floor(((targetBytes - overhead) * 8) / seconds / 1000 - audioKbps);
  return { videoKbps, feasible: videoKbps >= 30 };
}

/** Largest picture the bitrate can carry without falling apart, never larger than the source. */
export function planGeometry(source: Size, videoKbps: number, fps: number, codec: Codec): Size {
  const fit = (longEdge: number): Size => {
    const scale = Math.min(1, longEdge / Math.max(source.width, source.height));
    const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
    return { width: even(source.width * scale), height: even(source.height * scale) };
  };
  for (const edge of [Infinity, ...LADDER]) {
    const g = fit(edge);
    if ((videoKbps * 1000) / (g.width * g.height * fps) >= MIN_BPP[codec]) return g;
  }
  return fit(LADDER[LADDER.length - 1]);
}

/**
 * What to change after a try that came out at `gotBytes`, or null when it fits. Recorders
 * follow the bitrate only roughly and will not go below a certain quality, so a result that
 * is far over, or still over on a later try, also gets a smaller picture. Busy footage gets
 * harder to compress as it shrinks, so later tries take bigger steps.
 */
export function nextTry({ attempt, size, videoKbps, gotBytes, targetBytes }: { attempt: number; size: Size; videoKbps: number; gotBytes: number; targetBytes: number }): { size: Size; videoKbps: number } | null {
  if (gotBytes <= targetBytes) return null;
  const ratio = (targetBytes / gotBytes) * 0.94;
  const shrink = attempt > 1 ? Math.min(0.85, ratio ** 0.8) : ratio < 0.85 ? Math.sqrt(ratio) : 1;
  const even = (n: number) => Math.max(2, Math.round((n * shrink) / 2) * 2);
  return { size: { width: even(size.width), height: even(size.height) }, videoKbps: Math.max(30, Math.floor(videoKbps * ratio)) };
}

export interface Recorder { mime: string; type: 'video/mp4' | 'video/webm'; codec: Codec }

/** What this web view can record. H.264 in MP4 first: an inscription is forever, and that plays everywhere. */
export function pickRecorder(sound: boolean, supported = (m: string) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)): Recorder | null {
  const options: [string, string, Recorder['type'], Codec][] = [
    ['video/mp4;codecs=avc1.42E01F', ',mp4a.40.2', 'video/mp4', 'h264'],
    ['video/mp4;codecs=avc1', ',mp4a.40.2', 'video/mp4', 'h264'],
    ['video/webm;codecs=vp9', ',opus', 'video/webm', 'vp9'],
    ['video/webm;codecs=vp8', ',opus', 'video/webm', 'vp8'],
  ];
  for (const [base, audio, type, codec] of options) {
    const mime = sound ? base + audio : base;
    if (supported(mime)) return { mime, type, codec };
  }
  return null;
}

/**
 * Recorders write WebM without its length, so players show no time and cannot seek. Adds the
 * missing Duration to the Info element. Anything unexpected is returned unchanged.
 */
export function addWebmDuration(b: Uint8Array, seconds: number): Uint8Array {
  const id = (at: number) => { const n = Math.clz32(b[at]) - 23; return { n, v: Array.from(b.subarray(at, at + n)).reduce((a, x) => a * 256 + x, 0) }; };
  const size = (at: number) => {
    const n = Math.clz32(b[at]) - 23;
    let v = b[at] & (0xff >> n);
    let open = v === 0xff >> n;
    for (let i = 1; i < n; i++) { v = v * 256 + b[at + i]; open &&= b[at + i] === 0xff; }
    return { n, v: open ? null : v };
  };
  try {
    let at = 0;
    const head = id(at); at += head.n;
    const headSize = size(at); at += headSize.n + (headSize.v ?? NaN);
    const segment = id(at); at += segment.n;
    const segmentSize = size(at);
    // A finished file has a known size and its own index; only live recordings are touched.
    if (head.v !== 0x1a45dfa3 || segment.v !== 0x18538067 || segmentSize.v !== null) return b;
    at += segmentSize.n;
    const info = id(at); at += info.n;
    const infoSize = size(at);
    if (info.v !== 0x1549a966 || infoSize.v === null) return b;
    const start = at + infoSize.n;
    const end = start + infoSize.v;
    let scale = 1_000_000;
    for (let p = start; p < end;) {
      const e = id(p); const s = size(p + e.n); const data = p + e.n + s.n;
      if (e.v === 0x4489 || s.v === null) return b;
      if (e.v === 0x2ad7b1) scale = b.subarray(data, data + s.v).reduce((a, x) => a * 256 + x, 0);
      p = data + s.v;
    }
    const duration = new Uint8Array(11);
    duration.set([0x44, 0x89, 0x88]);
    new DataView(duration.buffer).setFloat64(3, (seconds * 1e9) / scale);
    const grown = infoSize.v + duration.length;
    const sized = new Uint8Array(8);
    new DataView(sized.buffer).setUint32(4, grown);
    sized[0] = 0x01; // an 8-byte length
    const out = new Uint8Array(at + 8 + grown + (b.length - end));
    out.set(b.subarray(0, at));
    out.set(sized, at);
    out.set(b.subarray(start, end), at + 8);
    out.set(duration, at + 8 + infoSize.v);
    out.set(b.subarray(end), at + 8 + grown);
    return out;
  } catch {
    return b;
  }
}

/**
 * Repairs the MP4 recordings of Linux web views. They write the first and the last header
 * twice, which shifts everything after it and breaks the end of the video in other players,
 * and they leave the length at 0. Recordings without these faults are returned unchanged.
 */
export function repairMp4(b: Uint8Array, seconds: number): Uint8Array {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const type = (at: number) => String.fromCharCode(...b.subarray(at + 4, at + 8));
  /** Offsets of the boxes between two positions, or null when it is not made of boxes. */
  const boxes = (from: number, to: number): [number, number][] | null => {
    const list: [number, number][] = [];
    for (let at = from; at < to;) {
      const size = at + 8 <= to ? view.getUint32(at) : 0;
      if (size < 8 || at + size > to) return null;
      list.push([at, size]);
      at += size;
    }
    return list;
  };
  const top = boxes(0, b.length);
  if (!top) return b;
  const same = ([a, n]: [number, number], [c, m]: [number, number]) => n === m && b.subarray(a, a + n).every((x, i) => x === b[c + i]);
  const kept = top.filter((box, i) => !(i > 0 && /ftyp|moof/.test(type(box[0])) && same(box, top[i - 1])));
  const out = new Uint8Array(kept.reduce((n, [, size]) => n + size, 0));
  let to = 0;
  for (const [at, size] of kept) {
    out.set(b.subarray(at, at + size), to);
    if (type(at) === 'moov') {
      const inner = boxes(at + 8, at + size) ?? [];
      const header = inner.find(([x]) => type(x) === 'mvhd');
      const extends_ = inner.find(([x]) => type(x) === 'mvex');
      const length = extends_ && boxes(extends_[0] + 8, extends_[0] + extends_[1])?.find(([x]) => type(x) === 'mehd');
      if (header && length) {
        const ticks = Math.round(seconds * view.getUint32(header[0] + (b[header[0] + 8] ? 28 : 20)));
        const wide = b[length[0] + 8] === 1;
        const empty = wide ? view.getBigUint64(length[0] + 12) === 0n : view.getUint32(length[0] + 12) === 0;
        const place = new DataView(out.buffer, to + length[0] - at + 12);
        if (empty && wide) place.setBigUint64(0, BigInt(ticks));
        else if (empty) place.setUint32(0, ticks);
      }
    }
    to += size;
  }
  return out;
}

// ---- web view side ----

export interface VideoInfo extends Size { seconds: number }

const once = (el: HTMLMediaElement, event: string, ms: number) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => { clearTimeout(timer); el.removeEventListener(event, ok); el.removeEventListener('error', bad); };
    const ok = () => { stop(); resolve(); };
    const bad = () => { stop(); reject(new Error('This computer cannot play that video.')); };
    const timer = setTimeout(bad, ms);
    el.addEventListener(event, ok);
    el.addEventListener('error', bad);
  });

interface Opened { video: HTMLVideoElement; info: VideoInfo; close: () => void }

/** Opening is tried a few times: Linux web views now and then fail at random on larger files. */
async function open(file: Blob): Promise<Opened> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await openOnce(file, 20_000);
    } catch (e) {
      if (attempt >= 4) throw e;
    }
  }
}

async function openOnce(file: Blob, patience: number): Promise<Opened> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  const close = () => { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); };
  try {
    video.muted = true;
    video.playsInline = true;
    // Asking for all of it at once makes WebKitGTK fail on files of a few megabytes.
    video.preload = 'metadata';
    video.src = url;
    await once(video, 'loadedmetadata', patience);
    if (!Number.isFinite(video.duration)) {
      // Recordings without a stored length report it after a seek past the end.
      const known = once(video, 'durationchange', 10_000);
      video.currentTime = 1e7;
      await known;
    }
    if (!video.videoWidth || !Number.isFinite(video.duration)) throw new Error('There is no picture in this video.');
    return { video, info: { width: video.videoWidth, height: video.videoHeight, seconds: video.duration }, close };
  } catch (e) {
    close();
    throw e;
  }
}

export async function probeVideo(file: Blob): Promise<VideoInfo> {
  const v = await open(file);
  v.close();
  return v.info;
}

export interface VideoOptions {
  maxBytes: number;
  fps: number;
  sound: boolean;
  /** Seconds into the video, and how many to keep (null: to the end). */
  start: number;
  duration: number | null;
}

export const DEFAULT_VIDEO_OPTIONS: Omit<VideoOptions, 'maxBytes'> = { fps: 24, sound: false, start: 0, duration: null };

export interface VideoResult extends Size {
  name: string;
  type: Recorder['type'];
  blob: Blob;
  original: VideoInfo;
  originalBytes: number;
  seconds: number;
  sound: boolean;
  fits: boolean;
}

export class Cancelled extends Error {}

/** One pass: play the wanted part onto a canvas of `size` and record it, in real time. */
async function record(file: Blob, o: VideoOptions, seconds: number, size: Size, videoKbps: number, rec: Recorder, onTime: (t: number) => void, signal: AbortSignal): Promise<Blob> {
  const { video, close } = await open(file);
  let audio: AudioContext | null = null;
  let raf = 0;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    const draw = () => ctx.drawImage(video, 0, 0, size.width, size.height);
    if (video.readyState < 2) {
      // Apple's web view loads no picture before the video has been started once.
      const picture = once(video, 'loadeddata', 20_000);
      video.preload = 'auto';
      await video.play();
      await picture;
      video.pause();
    }
    if (Math.abs(video.currentTime - o.start) > 0.01) {
      const there = once(video, 'seeked', 20_000);
      video.currentTime = o.start;
      await there;
    }
    draw();
    const stream = canvas.captureStream(o.fps);
    if (o.sound) {
      // Through Web Audio the sound goes to the recording and not to the speakers.
      audio = new AudioContext();
      await audio.resume();
      const out = audio.createMediaStreamDestination();
      out.channelCount = 1;
      audio.createMediaElementSource(video).connect(out);
      out.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
      video.muted = false;
    }
    const recorder = new MediaRecorder(stream, { mimeType: rec.mime, videoBitsPerSecond: videoKbps * 1000, ...(o.sound ? { audioBitsPerSecond: SOUND_KBPS * 1000 } : {}) });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const finished = new Promise<void>((resolve, reject) => {
      recorder.onstop = () => resolve();
      recorder.onerror = () => reject(new Error('The video could not be recorded on this system.'));
    });
    recorder.start();
    await video.play();
    await new Promise<void>((resolve, reject) => {
      let last = performance.now();
      let lastTime = -1;
      const step = () => {
        if (signal.aborted) return reject(new Cancelled());
        draw();
        const t = video.currentTime - o.start;
        if (t !== lastTime) { lastTime = t; last = performance.now(); }
        onTime(Math.min(t, seconds));
        if (video.ended || t >= seconds) return resolve();
        if (performance.now() - last > 15_000) return reject(new Error('The video stopped playing. Keep this window in view while it is being resized.'));
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    });
    recorder.stop();
    await finished;
    stream.getTracks().forEach((t) => t.stop());
    const blob = new Blob(chunks, { type: rec.type });
    if (!blob.size) throw new Error('The video could not be recorded on this system.');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return new Blob([(rec.type === 'video/webm' ? addWebmDuration(bytes, seconds) : repairMp4(bytes, seconds)) as BlobPart], { type: rec.type });
  } finally {
    cancelAnimationFrame(raf);
    void audio?.close();
    close();
  }
}

export async function resizeVideo(file: File, o: VideoOptions, onProgress: (p: { attempt: number; part: number }) => void, signal: AbortSignal): Promise<VideoResult> {
  const rec = pickRecorder(o.sound);
  if (!rec) throw new Error('This system cannot record video in the wallet.');
  const original = await probeVideo(file);
  if (o.start >= original.seconds) throw new Error(`The video is only ${Math.round(original.seconds)} seconds long. Start earlier.`);
  const seconds = Math.min(o.duration ?? Infinity, original.seconds - o.start);
  const budget = planBitrate({ targetBytes: o.maxBytes, seconds, audioKbps: o.sound ? SOUND_KBPS : 0 });
  if (!budget.feasible) throw new Error(`${Math.round(seconds)} seconds is too long for one inscription${o.sound ? ' with sound' : ''}. Keep a shorter part.`);
  let size = planGeometry(original, budget.videoKbps, o.fps, rec.codec);
  let videoKbps = budget.videoKbps;
  let best: { blob: Blob; size: Size } | null = null;
  // An inscription cannot be corrected later, so a recording has to open again to count.
  const check = async (blob: Blob) => {
    const back = await probeVideo(blob).catch(() => null);
    if (back?.width !== size.width) {
      throw new Error(o.sound
        ? 'This system could not record the picture together with the sound. Leave the sound out, or use HandBrake (below).'
        : 'The recording could not be played back, so it was thrown away. Use HandBrake instead (below).');
    }
  };
  for (let attempt = 1; attempt <= 6; attempt++) {
    const blob = await record(file, o, seconds, size, videoKbps, rec, (t) => onProgress({ attempt, part: t / seconds }), signal);
    await check(blob);
    if (!best || blob.size < best.blob.size) best = { blob, size };
    const next = nextTry({ attempt, size, videoKbps, gotBytes: blob.size, targetBytes: o.maxBytes });
    if (!next) break;
    ({ size, videoKbps } = next);
  }
  return { name: resizedName(file.name, rec.type === 'video/mp4' ? 'mp4' : 'webm'), type: rec.type, blob: best!.blob, ...best!.size, original, originalBytes: file.size, seconds, sound: o.sound, fits: best!.blob.size <= o.maxBytes };
}

/** The command for Ordpool GlobalBoost's HandBrake resizer, for a better result on the user's own computer. */
export function handbrakeCommand(fileName: string, maxBytes: number): string {
  const name = /^[A-Za-z0-9_./:-]+$/.test(fileName) ? fileName : `'${fileName.replace(/'/g, `'\\''`)}'`;
  return `node tools/video-resizer/resize-video.mjs ${name} --target-size ${maxBytes % 1000 === 0 ? `${maxBytes / 1000}k` : maxBytes}`;
}
