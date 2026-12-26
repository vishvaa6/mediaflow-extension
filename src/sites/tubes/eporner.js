// Eporner SiteAdapter (base36 hash XHR resolver).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {stripLocalePathPrefix} from '../../core/url.js';
import {decodeMediaText, mediaFormat, mediaHeight} from '../../core/media-types.js';
import {defineSiteAdapter} from '../types.js';
import {normalizeSiteHost} from '../catalog.js';

export function isEpornerPage(value) {
  return normalizeSiteHost(value) === 'eporner.com';
}

export function parseEpornerPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol) || !isEpornerPage(url.hostname)) return null;
    const path = stripLocalePathPrefix(url.pathname);
    const ep = path.match(/^\/(?:video-|hd-porn\/)([a-z0-9_-]+)(?:\/|$)/i);
    if (!ep) return null;
    return {site: 'eporner', id: ep[1], kind: 'video', pageUrl: url.href, key: `eporner.com:video:${ep[1]}`};
  } catch {
    return null;
  }
}

export async function fetchEpornerMedia(pageUrl, fetchText, html = '') {
  if (typeof fetchText !== 'function') return [];
  const page = new URL(pageUrl);
  const src = String(html || '');
  const vid = src.match(/(?:EP\.video\.player\.vid|["']?vid["']?)\s*[:=]\s*["']([a-z0-9_-]+)["']/i)?.[1] ||
    page.pathname.match(/\/(?:video-|hd-porn\/)([a-z0-9_-]+)/i)?.[1];
  const hash = src.match(/(?:EP\.video\.player\.hash|["']?hash["']?)\s*[:=]\s*["']([a-f0-9]{32})["']/i)?.[1];
  if (!vid || !hash) return [];

  let calc = '';
  for (let i = 0; i < 32; i += 8) {
    calc += BigInt('0x' + hash.slice(i, i + 8)).toString(36);
  }
  const apiUrl = new URL(
    `/xhr/video/${encodeURIComponent(vid)}?hash=${encodeURIComponent(calc)}&domain=${encodeURIComponent(page.hostname)}&fallback=false&embed=true&supportedFormats=mp4`,
    pageUrl
  ).href;

  try {
    const data = JSON.parse(await fetchText(apiUrl, {Referer: pageUrl}));
    const out = [];
    const pushSource = (entry, fallbackFormat, keyLabel = '') => {
      const raw = typeof entry === 'string' ? entry : (entry?.src || entry?.url || entry?.videoUrl);
      if (typeof raw !== 'string' || !raw.trim()) return;
      const videoUrl = new URL(decodeMediaText(raw), pageUrl).href;
      const format = mediaFormat(videoUrl, fallbackFormat);
      const quality = mediaHeight(entry?.labelShort || entry?.label || entry?.quality || keyLabel) || 0;
      out.push({videoUrl, format, quality});
    };
    for (const [fmtKey, fallbackFormat] of [['hls', 'm3u8'], ['mp4', 'mp4'], ['webm', 'webm']]) {
      const bucket = data?.sources?.[fmtKey];
      if (!bucket) continue;
      if (typeof bucket === 'string' || Array.isArray(bucket)) {
        for (const item of [].concat(bucket)) pushSource(item, fallbackFormat);
      } else if (typeof bucket === 'object') {
        for (const [key, item] of Object.entries(bucket)) pushSource(item, fallbackFormat, key);
      }
    }
    return out;
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return [];
  }
}

export const epornerAdapter = defineSiteAdapter({
  id: 'eporner',
  label: 'Eporner',
  tier: 'tube',
  hosts: ['eporner.com'],
  match: isEpornerPage,
  parsePage: parseEpornerPage,
  videoKey: url => parseEpornerPage(url)?.key || '',
  fetchRemote: fetchEpornerMedia
});

export default epornerAdapter;
