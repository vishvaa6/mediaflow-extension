// Pure ES module image format utilities, 24-bit BMP encoder, and format converter.

export const IMAGE_FORMATS = Object.freeze(['original', 'jpg', 'png', 'webp', 'avif', 'bmp']);
export const ALL_IMAGE_EXTS = Object.freeze(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'bmp', 'svg']);

const IMAGE_MIME_MAP = Object.freeze({
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml'
});

const MIME_EXT_MAP = Object.freeze({
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'image/svg+xml': 'svg'
});

function cleanExt(value) {
  return String(value || '').trim().toLowerCase().replace(/^\.+/, '');
}

export function isAnyImageFormat(fmt) {
  return ALL_IMAGE_EXTS.includes(cleanExt(fmt));
}

export function normalizeImageTarget(fmt) {
  const ext = cleanExt(fmt);
  const mapped = ext === 'jpeg' ? 'jpg' : ext;
  return IMAGE_FORMATS.includes(mapped) ? mapped : 'original';
}

export function resolveImageMime(ext) {
  return IMAGE_MIME_MAP[cleanExt(ext)] || 'application/octet-stream';
}

function inferExtFromMime(mimeType) {
  const norm = String(mimeType || '').trim().toLowerCase().split(';')[0].trim();
  return MIME_EXT_MAP[norm] || '';
}

export function encodeBmp24(width, height, rgbaBytes) {
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(height));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw RangeError('Invalid BMP dimensions');
  }
  const rgba = rgbaBytes instanceof Uint8Array
    ? rgbaBytes
    : new Uint8Array(rgbaBytes?.buffer || rgbaBytes || 0, rgbaBytes?.byteOffset || 0, rgbaBytes?.byteLength || 0);
  if (rgba.length < w * h * 4) {
    throw RangeError('RGBA buffer is smaller than width * height * 4');
  }
  const rowStride = (w * 3 + 3) & ~3;
  const pixelDataSize = rowStride * h;
  const fileSize = 54 + pixelDataSize;
  const out = new Uint8Array(fileSize);
  const view = new DataView(out.buffer);

  // BITMAPFILEHEADER (14 bytes)
  out[0] = 0x42; // 'B'
  out[1] = 0x4d; // 'M'
  view.setUint32(2, fileSize, true);
  view.setUint32(6, 0, true);
  view.setUint32(10, 54, true);

  // BITMAPINFOHEADER (40 bytes)
  view.setUint32(14, 40, true);
  view.setInt32(18, w, true);
  view.setInt32(22, h, true); // positive = bottom-up rows
  view.setUint16(26, 1, true); // planes
  view.setUint16(28, 24, true); // bits per pixel
  view.setUint32(30, 0, true); // BI_RGB uncompressed
  view.setUint32(34, pixelDataSize, true);
  view.setInt32(38, 2835, true); // ~72 DPI X
  view.setInt32(42, 2835, true); // ~72 DPI Y
  view.setUint32(46, 0, true);
  view.setUint32(50, 0, true);

  for (let y = 0; y < h; y++) {
    const srcRow = (h - 1 - y) * w * 4;
    const dstRow = 54 + y * rowStride;
    for (let x = 0; x < w; x++) {
      const si = srcRow + x * 4;
      const di = dstRow + x * 3;
      out[di] = rgba[si + 2];     // B
      out[di + 1] = rgba[si + 1]; // G
      out[di + 2] = rgba[si];     // R
    }
  }
  return out;
}

function createCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw Error('No canvas implementation available');
}

async function canvasToBlob(canvas, type, quality) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob(quality === undefined ? {type} : {type, quality});
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(Error(`Could not encode ${type}`))), type, quality);
  });
}

export async function convertImageBlob(blob, {targetFormat = 'original', quality = 0.92, sourceExt = ''} = {}) {
  const target = normalizeImageTarget(targetFormat);
  const rawSrc = cleanExt(sourceExt);
  const normalizedSrc = (rawSrc === 'jpeg' ? 'jpg' : rawSrc) || inferExtFromMime(blob?.type) || 'jpg';
  const origMime = resolveImageMime(normalizedSrc) !== 'application/octet-stream'
    ? resolveImageMime(normalizedSrc)
    : (blob?.type || 'application/octet-stream');

  if (
    target === 'original' ||
    ((normalizedSrc === 'svg' || normalizedSrc === 'gif') && (target === normalizedSrc || target === 'gif'))
  ) {
    return {blob, ext: normalizedSrc, mimeType: origMime, converted: false, fallbackUsed: false};
  }

  const q = Math.max(0.6, Math.min(1, Number.isFinite(Number(quality)) ? Number(quality) : 0.92));
  const bitmap = await createImageBitmap(blob);
  try {
    const width = bitmap.width;
    const height = bitmap.height;
    if (!width || !height) throw Error('Decoded image has invalid dimensions');
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error('Could not initialize 2D canvas context');
    if (target === 'jpg' || target === 'bmp') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(bitmap, 0, 0, width, height);

    if (target === 'bmp') {
      const imageData = ctx.getImageData(0, 0, width, height);
      const bmpBytes = encodeBmp24(width, height, imageData.data);
      return {
        blob: new Blob([bmpBytes], {type: 'image/bmp'}),
        ext: 'bmp',
        mimeType: 'image/bmp',
        converted: true,
        fallbackUsed: false
      };
    }

    if (target === 'avif') {
      try {
        const avifBlob = await canvasToBlob(canvas, 'image/avif', q);
        if (avifBlob && avifBlob.size > 0 && String(avifBlob.type).toLowerCase() === 'image/avif') {
          return {
            blob: avifBlob,
            ext: 'avif',
            mimeType: 'image/avif',
            converted: true,
            fallbackUsed: false
          };
        }
      } catch {}
      const webpBlob = await canvasToBlob(canvas, 'image/webp', q);
      return {
        blob: webpBlob,
        ext: 'webp',
        mimeType: 'image/webp',
        converted: true,
        fallbackUsed: true
      };
    }

    const mimeType = resolveImageMime(target);
    const outBlob = await canvasToBlob(canvas, mimeType, target === 'png' ? undefined : q);
    return {
      blob: outBlob,
      ext: target,
      mimeType,
      converted: true,
      fallbackUsed: false
    };
  } finally {
    bitmap.close?.();
  }
}
