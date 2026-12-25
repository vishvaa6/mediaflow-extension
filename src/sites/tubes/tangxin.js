// TangxinVlog SiteAdapter (og:image cover.jpg -> index.m3u8 prefix derivation).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {decodeMediaText} from '../../core/media-types.js';
import {defineSiteAdapter} from '../types.js';
import {normalizeSiteHost} from '../catalog.js';

export function isTangxinPage(value) {
  return normalizeSiteHost(value) === 'tangxinvlog.app';
}

export function parseTangxinPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol) || !isTangxinPage(url.hostname)) return null;
    const m = url.pathname.match(/^\/v\/([^/]+)\/?$/);
    if (!m) return null;
    return {site: 'tangxin', id: m[1], kind: 'video', pageUrl: url.href, key: `tangxinvlog.app/v/${m[1]}`};
  } catch {
    return null;
  }
}

export function extractTangxinFromHtml(html) {
  const image = String(html || '').match(/<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i)?.[1];
  const prefix = decodeMediaText(image).match(/^(https?:\/\/[^/]+\/videos\/\d+)\/cover\.jpg/i)?.[1];
  return prefix ? [{videoUrl: prefix + '/index.m3u8', format: 'm3u8', quality: 0}] : [];
}

export const tangxinAdapter = defineSiteAdapter({
  id: 'tangxin',
  label: 'TangxinVlog',
  tier: 'tube',
  hosts: ['tangxinvlog.app'],
  match: isTangxinPage,
  parsePage: parseTangxinPage,
  videoKey: url => parseTangxinPage(url)?.key || '',
  extractFromHtml: extractTangxinFromHtml
});

export default tangxinAdapter;
