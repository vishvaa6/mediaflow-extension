import {resolveImageMime} from './image-converter.js';
import {createStreamingZipWriter} from './zip-writer.js';

export const SUPPORTED_FRAME_RATES = Object.freeze([1, 2, 5, 10, 15, 24, 25, 30, 60]);
export const DEFAULT_MAX_FRAMES = 300;
export const FULL_VIDEO_MAX_FRAMES = 3600;

export function normalizeFrameRate(fps) {
  const num = Number(fps);
  if (!Number.isFinite(num) || num <= 0) return 24;
  return Math.max(0.5, Math.min(60, Math.round(num * 100) / 100));
}

function roundMs(value) {
  return Math.round(value * 1000) / 1000;
}

export function planFrameTimestamps({
  duration,
  mode = 'interval',
  intervalSec = 2,
  frameCount = 10,
  fps = 24,
  startSec = 0,
  endSec = 0,
  maxFrames
} = {}) {
  const dur = Number(duration);
  const defaultCap = mode === 'fps' ? FULL_VIDEO_MAX_FRAMES : DEFAULT_MAX_FRAMES;
  const cap = Math.max(1, Math.floor(Number(maxFrames) || defaultCap));
  if (!Number.isFinite(dur) || dur <= 0) {
    return mode === 'current' ? [0] : [];
  }

  const clamp = t => roundMs(Math.max(0, Math.min(dur, t)));
  const start = clamp(Number(startSec) || 0);
  const rawEnd = Number(endSec);
  const end = Number.isFinite(rawEnd) && rawEnd > start ? clamp(rawEnd) : clamp(dur);

  const unique = new Set();
  const add = value => {
    if (!Number.isFinite(value)) return;
    unique.add(clamp(value));
  };

  if (mode === 'current') {
    add(start);
  } else if (mode === 'fps') {
    const rate = normalizeFrameRate(fps);
    for (let i = 0; unique.size < cap; i++) {
      const t = start + i / rate;
      if (t > end + 1e-6) break;
      add(t);
    }
    if (!unique.size) add(start);
  } else if (mode === 'count') {
    const count = Math.max(1, Math.min(cap, Math.floor(Number(frameCount) || 10)));
    if (count === 1 || end <= start) {
      add(start);
    } else {
      for (let i = 0; i < count; i++) {
        add(start + ((end - start) * i) / (count - 1));
      }
    }
  } else {
    // 'interval' and 'range'
    const step = Math.max(0.1, Number(intervalSec) || 2);
    for (let t = start; t <= end + 1e-6 && unique.size < cap; t += step) {
      add(t);
    }
    if (!unique.size) add(start);
  }

  return [...unique].sort((a, b) => a - b).slice(0, cap);
}

function createCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function canvasToBlob(canvas, type, quality) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob(quality === undefined ? {type} : {type, quality});
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(Error(`Could not encode ${type}`))), type, quality);
  });
}

function normalizeFrameFormat(format) {
  const fmt = String(format || 'png').trim().toLowerCase().replace(/^\.+/, '');
  if (fmt === 'jpeg' || fmt === 'jpg') return 'jpg';
  if (fmt === 'webp') return 'webp';
  return 'png';
}

export async function captureCurrentFrame(videoEl, {format = 'png', quality = 0.92} = {}) {
  const width = videoEl?.videoWidth || videoEl?.width || 0;
  const height = videoEl?.videoHeight || videoEl?.height || 0;
  if (!width || !height) throw Error('Video frame dimensions are unavailable');

  const ext = normalizeFrameFormat(format);
  const mimeType = resolveImageMime(ext);
  const q = Math.max(0.6, Math.min(1, Number.isFinite(Number(quality)) ? Number(quality) : 0.92));

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('Could not initialize 2D canvas context');
  if (ext === 'jpg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(videoEl, 0, 0, width, height);

  const blob = await canvasToBlob(canvas, mimeType, ext === 'png' ? undefined : q);
  return {blob, ext, mimeType, width, height};
}

function sanitizeBaseName(value) {
  const cleaned = String(value || 'frame')
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f]+/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
  return cleaned || 'frame';
}

function waitForEvent(target, eventName, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = fn => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      target.removeEventListener(eventName, onOk);
      target.removeEventListener('error', onErr);
      fn();
    };
    const onOk = () => done(resolve);
    const onErr = () => {
      const code = target?.error?.code;
      const detail = code === 2 ? ' (network error)' : code === 3 ? ' (decode error)' : code === 4 ? ' (unsupported video format)' : '';
      done(() => reject(Error(`Unable to load video for frame extraction${detail}`)));
    };
    const timer = setTimeout(() => done(() => reject(Error(`Timed out waiting for video ${eventName}`))), timeoutMs);
    target.addEventListener(eventName, onOk, {once: true});
    target.addEventListener('error', onErr, {once: true});
  });
}

async function waitForDecodedFrame(video, timeoutMs = 15000) {
  if (video.readyState >= 2 && (video.videoWidth || 0) > 0 && (video.videoHeight || 0) > 0) return;
  if (video.readyState < 2) {
    await waitForEvent(video, 'loadeddata', timeoutMs);
  }
  if ((video.videoWidth || 0) > 0 && (video.videoHeight || 0) > 0) return;
  if (typeof video.requestVideoFrameCallback === 'function') {
    await new Promise(resolve => {
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; resolve(); } }, 500);
      try {
        video.requestVideoFrameCallback(() => {
          if (!done) { done = true; clearTimeout(timer); resolve(); }
        });
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }
}

async function seekOnce(video, clamped, timeoutMs = 15000) {
  if (Math.abs((Number(video.currentTime) || 0) - clamped) < 0.002) {
    await waitForDecodedFrame(video, timeoutMs);
    return;
  }
  const waitSeek = waitForEvent(video, 'seeked', timeoutMs);
  video.currentTime = clamped;
  await waitSeek;
  await waitForDecodedFrame(video, timeoutMs);
}

async function seekVideo(video, targetTime) {
  const duration = Number(video.duration);
  const hasFiniteDuration = Number.isFinite(duration) && duration > 0;
  // Keep a small safety margin before container EOF because audio tracks often outlast the final video sample.
  const maxSafe = hasFiniteDuration
    ? (duration > 0.25 ? Math.max(0, duration - 0.1) : (duration > 0.05 ? Math.max(0, duration - 0.02) : duration))
    : Math.max(0, Number(targetTime) || 0);
  const clamped = Math.max(0, Math.min(maxSafe, Number(targetTime) || 0));
  try {
    await seekOnce(video, clamped, 15000);
  } catch (err) {
    // If a timestamp right near EOF timed out waiting for a decoded video frame, step back slightly and retry once.
    if (hasFiniteDuration && clamped > 0.2 && duration - clamped < 0.5) {
      await seekOnce(video, Math.max(0, clamped - 0.25), 10000);
      return;
    }
    throw err;
  }
}

export async function extractVideoFrames({
  blobUrl,
  url,
  mode = 'interval',
  intervalSec = 2,
  frameCount = 10,
  fps = 24,
  startSec = 0,
  endSec = 0,
  format = 'png',
  quality = 0.92,
  maxFrames,
  packageAsZip = true,
  zipOpfsFileName = '',
  baseName = 'frame',
  onProgress
} = {}) {
  const src = blobUrl || url;
  if (!src) throw Error('A video URL or blobUrl is required');

  const video = document.createElement('video');
  if (!/^blob:/i.test(src)) {
    video.crossOrigin = 'anonymous';
  }
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.style.position = 'fixed';
  video.style.width = '1px';
  video.style.height = '1px';
  video.style.opacity = '0';
  video.style.pointerEvents = 'none';
  video.style.left = '-9999px';
  video.src = src;
  document.body?.appendChild?.(video);
  try { video.load?.(); } catch {}

  let opfsRoot = null;
  let opfsHandle = null;
  let opfsWriter = null;
  let opfsSuccess = false;

  try {
    if (video.readyState < 1) {
      await waitForEvent(video, 'loadedmetadata', 20000);
    }
    if (video.readyState < 2) {
      await waitForDecodedFrame(video, 20000);
    }
    const effectiveMaxFrames = maxFrames ?? (mode === 'fps' ? FULL_VIDEO_MAX_FRAMES : DEFAULT_MAX_FRAMES);
    const rawDuration = Number(video.duration);
    const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0;
    const timestamps = planFrameTimestamps({
      duration,
      mode,
      intervalSec,
      frameCount,
      fps,
      startSec,
      endSec,
      maxFrames: effectiveMaxFrames
    });
    if (!timestamps.length) {
      throw Error(duration <= 0 ? 'Video duration is unavailable for frame extraction' : 'No frame timestamps could be planned for this video');
    }

    onProgress?.({index: 0, total: timestamps.length, timestamp: timestamps[0], phase: 'extracting'});

    const safeBase = sanitizeBaseName(baseName);
    const padWidth = Math.max(2, String(timestamps.length).length);

    if (packageAsZip) {
      let zipParts = null;
      if (zipOpfsFileName && typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function') {
        opfsRoot = await navigator.storage.getDirectory();
        opfsHandle = await opfsRoot.getFileHandle(zipOpfsFileName, {create: true});
        opfsWriter = await opfsHandle.createWritable();
      } else {
        zipParts = [];
      }

      const zipWriter = createStreamingZipWriter(async chunk => {
        if (opfsWriter) {
          await opfsWriter.write(chunk);
        } else {
          zipParts.push(chunk);
        }
      });

      let count = 0;
      for (let i = 0; i < timestamps.length; i++) {
        const timestamp = timestamps[i];
        await seekVideo(video, timestamp);
        const frame = await captureCurrentFrame(video, {format, quality});
        const indexLabel = String(i + 1).padStart(padWidth, '0');
        const name = `${safeBase}-${indexLabel}.${frame.ext}`;
        const frameBytes = new Uint8Array(await frame.blob.arrayBuffer());
        await zipWriter.addEntry({name, data: frameBytes});
        count++;
        onProgress?.({index: i + 1, total: timestamps.length, timestamp, name, phase: 'extracting'});
      }

      onProgress?.({index: count, total: timestamps.length, phase: 'saving'});
      await zipWriter.finish();

      if (opfsWriter && opfsHandle) {
        await opfsWriter.close();
        opfsWriter = null;
        opfsSuccess = true;
        const zipFile = await opfsHandle.getFile();
        return {
          zipBlob: zipFile,
          zipOpfsFileName,
          ext: 'zip',
          mimeType: 'application/zip',
          name: `${safeBase}-frames.zip`,
          count
        };
      }

      const zipBlob = new Blob(zipParts, {type: 'application/zip'});
      return {
        zipBlob,
        ext: 'zip',
        mimeType: 'application/zip',
        name: `${safeBase}-frames.zip`,
        count
      };
    }

    const files = [];
    for (let i = 0; i < timestamps.length; i++) {
      const timestamp = timestamps[i];
      await seekVideo(video, timestamp);
      const frame = await captureCurrentFrame(video, {format, quality});
      const indexLabel = String(i + 1).padStart(padWidth, '0');
      const name = `${safeBase}-${indexLabel}.${frame.ext}`;
      files.push({
        name,
        blob: frame.blob,
        ext: frame.ext,
        mimeType: frame.mimeType,
        bytes: frame.blob.size,
        width: frame.width,
        height: frame.height,
        timestamp
      });
      onProgress?.({index: i + 1, total: timestamps.length, timestamp, name, phase: 'extracting'});
    }

    return {files, count: files.length};
  } finally {
    if (opfsWriter) {
      try { await opfsWriter.abort(); } catch {}
    }
    if (!opfsSuccess && opfsRoot && zipOpfsFileName) {
      try { await opfsRoot.removeEntry(zipOpfsFileName); } catch {}
    }
    try { video.pause(); } catch {}
    try { video.removeAttribute('src'); } catch {}
    try { video.load?.(); } catch {}
    try { video.remove?.(); } catch {}
  }
}
