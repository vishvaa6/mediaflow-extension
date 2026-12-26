// KVS (Kernel Video Sharing) license-code token unscrambling and flashvars extractor.
// Shared across ~25+ KVS-powered video sites in catalog.js (zero chrome.* or DOM globals).
import {decodeMediaText, mediaFormat, mediaHeight, urlHeightHint} from '../../core/media-types.js';
import {parseJsObjectLiteral} from '../../core/js-literal-parser.js';

export function computeKvsLicenseToken(licenseCode) {
  const digits = String(licenseCode || '').replace(/\D/g, '');
  if (digits.length < 4) return '';
  const modLicense = digits.replace(/0/g, '1');
  const center = Math.floor(modLicense.length / 2);
  if (!center) return '';
  const frontHalf = BigInt(modLicense.slice(0, center + 1));
  const backHalf = BigInt(modLicense.slice(center));
  const diff = frontHalf >= backHalf ? frontHalf - backHalf : backHalf - frontHalf;
  const scaled = (4n * diff).toString().slice(0, center + 1);
  let token = '';
  for (let o = 0; o < scaled.length; o++) {
    const modDigit = Number(scaled[o]);
    for (let i = 0; i < 4; i++) {
      token += String((Number(digits[(o + i) % digits.length]) + modDigit) % 10);
    }
  }
  return token;
}

export function decodeKvsUrl(videoUrl, licenseCode) {
  const raw = decodeMediaText(videoUrl).trim();
  if (!raw) return '';
  if (!raw.startsWith('function/0/')) return raw;
  const target = raw.slice('function/0/'.length);
  if (!licenseCode) return '';
  const token = computeKvsLicenseToken(licenseCode);
  if (token.length < 32) return '';

  const isRelative = target.startsWith('/') && !target.startsWith('//');
  const normalizedTarget = target.startsWith('//') ? `https:${target}` : target;
  let parsed;
  try {
    parsed = isRelative ? new URL(normalizedTarget, 'https://kvs.invalid') : new URL(normalizedTarget);
  } catch {
    return '';
  }

  const parts = parsed.pathname.split('/');
  const hashIndex = (parts[3] && /^[a-f0-9]{32,}$/i.test(parts[3]))
    ? 3
    : parts.findIndex(part => /^[a-f0-9]{32,}$/i.test(part));
  const effectiveIndex = hashIndex !== -1 ? hashIndex : (parts[3] && parts[3].length >= 32 ? 3 : -1);
  if (effectiveIndex === -1) return isRelative ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.href;

  const segment = parts[effectiveIndex];
  const HASH_LENGTH = 32;
  const hash = segment.slice(0, HASH_LENGTH);
  const tail = segment.slice(HASH_LENGTH);
  const indices = Array.from({length: HASH_LENGTH}, (_, idx) => idx);
  let j = 0;
  for (let k = HASH_LENGTH - 1; k >= 0; k--) {
    j += Number(token[k]);
    const swap = (k + j) % HASH_LENGTH;
    [indices[k], indices[swap]] = [indices[swap], indices[k]];
  }
  parts[effectiveIndex] = indices.map(idx => hash[idx]).join('') + tail;
  parsed.pathname = parts.join('/');
  return isRelative ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.href;
}

function isPreviewOrNonVideo(url) {
  return /(?:_preview\.(?:mp4|webm|m3u8)|\/preview(?:s|_|\/|-)|\/thumbs?\/|sprite)/i.test(url) ||
    /^(?:blob:|data:|javascript:)/i.test(url);
}

export function extractKvsFlashvars(html) {
  const text = String(html || '');
  const merged = {};
  let foundAny = false;
  for (const match of text.matchAll(/(?:(?:var|let|const)\s+|window\.)?flashvars(?:_\d+)?\s*=\s*/gi)) {
    const obj = parseJsObjectLiteral(text, match.index + match[0].length);
    if (obj && typeof obj === 'object') {
      Object.assign(merged, obj);
      foundAny = true;
    }
  }
  for (const match of text.matchAll(/\bflashvars(?:_\d+)?(?:\.([a-z0-9_]+)|\[['"]([a-z0-9_]+)['"]\])\s*=\s*(['"])((?:\\.|(?!\3)[^\\\r\n])*?)\3/gi)) {
    const key = match[1] || match[2];
    if (key) {
      merged[key] = match[4];
      foundAny = true;
    }
  }
  return foundAny ? merged : null;
}

export function extractKvsDefinitions(html) {
  const vars = extractKvsFlashvars(html);
  if (!vars) return [];
  const licenseCode = typeof vars.license_code === 'string' ? vars.license_code : '';
  const definitions = [];
  const add = (rawUrl, qualityHint = '', hint = '') => {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return;
    const decoded = decodeKvsUrl(rawUrl, licenseCode);
    if (!decoded || isPreviewOrNonVideo(decoded)) return;
    const normalized = decoded.startsWith('//') ? `https:${decoded}` : decoded;
    if (!/^(?:https?:\/\/|\/)/i.test(normalized) || /^\/?\.?[a-z0-9]{1,5}$/i.test(normalized)) return;
    const quality = mediaHeight(qualityHint) || urlHeightHint(normalized) || 0;
    const format = mediaFormat(normalized, hint);
    if (!definitions.some(def => def.videoUrl === normalized && def.quality === quality)) {
      definitions.push({videoUrl: normalized, quality, format});
    }
  };

  if (typeof vars.video_url === 'string') {
    add(vars.video_url, vars.video_url_text || vars.video_url_quality || '', '');
  }
  for (const [key, value] of Object.entries(vars)) {
    if (typeof value !== 'string') continue;
    if (/^video_alt_url\d*$/i.test(key)) {
      add(value, vars[`${key}_text`] || vars[`${key}_quality`] || '', '');
    } else if (/^video_(?:hd|sd|mobile)_url$/i.test(key)) {
      const fallbackQ = /hd/i.test(key) ? 720 : 480;
      add(value, vars[`${key}_text`] || fallbackQ, '');
    } else if (/^(?:video_hls|hls_url|hls|video_url_hls|m3u8)$/i.test(key)) {
      add(value, vars[`${key}_text`] || '', 'm3u8');
    } else if (/^video_.*url/i.test(key) && !/preview|thumb|poster|timeline|sprite|vast|adv|redirect/i.test(key) && key !== 'video_url') {
      add(value, vars[`${key}_text`] || '', '');
    }
  }
  return definitions;
}
