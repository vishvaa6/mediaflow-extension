// Rou.video SiteAdapter (/api/hls/<id> HLS endpoint).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {defineSiteAdapter} from '../types.js';
import {normalizeSiteHost} from '../catalog.js';

export function isRouPage(value) {
  return normalizeSiteHost(value) === 'rou.video';
}

export function parseRouPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol) || !isRouPage(url.hostname)) return null;
    const m = url.pathname.match(/^\/v\/([^/]+)\/?$/);
    if (!m) return null;
    return {site: 'rou', id: m[1], kind: 'video', pageUrl: url.href, key: `rou.video/v/${m[1]}`};
  } catch {
    return null;
  }
}

export function extractRouFromHtml(_html, pageUrl) {
  const parsed = parseRouPage(pageUrl);
  if (!parsed) return [];
  return [{videoUrl: new URL('/api/hls/' + encodeURIComponent(parsed.id), pageUrl).href, format: 'm3u8', quality: 0}];
}

export const rouAdapter = defineSiteAdapter({
  id: 'rou',
  label: 'RouVideo',
  tier: 'tube',
  hosts: ['rou.video'],
  match: isRouPage,
  parsePage: parseRouPage,
  videoKey: url => parseRouPage(url)?.key || '',
  extractFromHtml: extractRouFromHtml
});

export default rouAdapter;
