// Txxx SiteAdapter (Cyrillic-substituted base64 URL decoder + /api/videofile.php).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {stripLocalePathPrefix} from '../../core/url.js';
import {decodeMediaText, mediaFormat, mediaHeight} from '../../core/media-types.js';
import {defineSiteAdapter} from '../types.js';
import {normalizeSiteHost} from '../catalog.js';

const TXXX_CHAR_MAP = {
  '\u0410': 'A', '\u0412': 'B', '\u0421': 'C', '\u0415': 'E', '\u041d': 'H',
  '\u0406': 'I', '\u041a': 'K', '\u041c': 'M', '\u041e': 'O', '\u0420': 'P',
  '\u0422': 'T', '\u0425': 'X',
  '\u0430': 'a', '\u0441': 'c', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p',
  '\u0443': 'y', '\u0445': 'x',
  '.': '+', ',': '/', '~': '=', '-': '+', '_': '/'
};

export function isTxxxPage(value) {
  return normalizeSiteHost(value) === 'txxx.com';
}

export function parseTxxxPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol) || !isTxxxPage(url.hostname)) return null;
    const path = stripLocalePathPrefix(url.pathname);
    const m = path.match(/^\/videos?\/(\d+)(?:\/|$)/i);
    if (!m) return null;
    return {site: 'txxx', id: m[1], kind: 'video', pageUrl: url.href, key: `txxx.com:video:${m[1]}`};
  } catch {
    return null;
  }
}

export function decodeTxxxVideoUrl(value) {
  const raw = decodeMediaText(value).trim();
  if (!raw) return '';
  if (/^(?:https?:)?\/\//i.test(raw) || raw.startsWith('/')) return raw;
  const normalized = raw.replace(/./g, ch => TXXX_CHAR_MAP[ch] ?? ch).replace(/\s+/g, '');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  try {
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

export async function fetchTxxxMedia(pageUrl, fetchText, html = '') {
  if (typeof fetchText !== 'function') return [];
  const page = new URL(pageUrl);
  const id = page.pathname.match(/\/videos?\/(\d+)(?:\/|$)/i)?.[1] ||
    String(html || '').match(/\b(?:video_id|videoId)\s*[:=]\s*["']?(\d+)["']?/i)?.[1];
  if (!id) return [];

  try {
    const apiUrl = new URL(`/api/videofile.php?video_id=${encodeURIComponent(id)}&lifetime=8640000`, pageUrl).href;
    const payload = JSON.parse(await fetchText(apiUrl, {Referer: pageUrl}));
    const entries = Array.isArray(payload) ? payload : [payload];
    const out = [];
    for (const entry of entries) {
      if (!entry || typeof entry.video_url !== 'string') continue;
      const decoded = decodeTxxxVideoUrl(entry.video_url);
      if (!decoded || /_preview\.(?:mp4|webm|m3u8)/i.test(decoded)) continue;
      const videoUrl = new URL(decoded, pageUrl).href;
      const urlQ = decoded.match(/(?:^|[/_.-])(\d{3,4}p|4k|2k|uhd|qhd)(?:[/_.-]|$)/i)?.[1];
      const quality = mediaHeight(entry.format || entry.quality || entry.label) || mediaHeight(urlQ) || 0;
      const format = mediaFormat(videoUrl, entry.format || '');
      out.push({videoUrl, format, quality});
    }
    return out;
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return [];
  }
}

export const txxxAdapter = defineSiteAdapter({
  id: 'txxx',
  label: 'Txxx',
  tier: 'tube',
  hosts: ['txxx.com', 'txxx.tube'],
  match: isTxxxPage,
  parsePage: parseTxxxPage,
  videoKey: url => parseTxxxPage(url)?.key || '',
  fetchRemote: fetchTxxxMedia
});

export default txxxAdapter;
