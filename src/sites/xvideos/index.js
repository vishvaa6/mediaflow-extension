// XVideos & XNXX SiteAdapter (html5player extraction + MAIN probe).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {stripLocalePathPrefix} from '../../core/url.js';
import {decodeMediaText} from '../../core/media-types.js';
import {defineSiteAdapter} from '../types.js';
import {normalizeSiteHost} from '../catalog.js';

export function isXVideosOrXnxxPage(value) {
  const host = normalizeSiteHost(value);
  return host === 'xvideos.com' || host === 'xnxx.com';
}

export function parseXVideosPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol)) return null;
    const host = normalizeSiteHost(url.hostname);
    if (host !== 'xvideos.com' && host !== 'xnxx.com') return null;
    const path = stripLocalePathPrefix(url.pathname);
    const keyHost = host === 'xnxx.com' ? 'xnxx' : 'xvideos';
    const m = path.match(/^\/(?:video\.([a-z0-9_-]+)|video(\d+))(?:\/|$)/i) ||
      (keyHost === 'xnxx' ? path.match(/^\/video-([a-z0-9_-]+)(?:\/|$)/i) : null);
    if (!m) return null;
    const id = m[1] || m[2];
    return {site: keyHost, id, kind: 'video', pageUrl: url.href, key: `${keyHost}:video:${id}`};
  } catch {
    return null;
  }
}

export function extractXVideosFromHtml(html) {
  const src = String(html || '');
  const out = [];
  for (const [method, format, quality] of [
    ['setVideoHLS', 'm3u8', 0],
    ['setVideoUrlHigh', 'mp4', 720],
    ['setVideoUrlLow', 'mp4', 480]
  ]) {
    const match = src.match(new RegExp(`html5player\\.${method}\\(["']([^"']+)["']\\)`));
    if (match?.[1]) {
      const url = decodeMediaText(match[1]).trim();
      if (url && /^https?:\/\//i.test(url)) out.push({videoUrl: url, quality, format});
    }
  }
  return out;
}

export const xvideosAdapter = defineSiteAdapter({
  id: 'xvideos',
  label: 'XVideos',
  tier: 'tube',
  forceMainProbe: true,
  hosts: ['xvideos.com', 'xvv1deos.com', 'xnxx.com', 'xnxx.es'],
  match: isXVideosOrXnxxPage,
  parsePage: parseXVideosPage,
  videoKey: url => parseXVideosPage(url)?.key || '',
  extractFromHtml: extractXVideosFromHtml,
  probeScript: {
    id: 'probe-xvideos',
    entry: 'xvideos/main-probe.js',
    outFile: 'probes/xvideos.js'
  }
});

export default xvideosAdapter;
