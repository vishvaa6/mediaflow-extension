// Beeg SiteAdapter (store.externulls.com facts API).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {stripLocalePathPrefix} from '../../core/url.js';
import {decodeMediaText, mediaHeight} from '../../core/media-types.js';
import {defineSiteAdapter} from '../types.js';
import {normalizeSiteHost} from '../catalog.js';

export function isBeegPage(value) {
  return normalizeSiteHost(value) === 'beeg.com';
}

export function parseBeegPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol) || !isBeegPage(url.hostname)) return null;
    const path = stripLocalePathPrefix(url.pathname);
    const bg = path.match(/^\/(?:-?(\d{6,})|video\/([a-z0-9_-]+))\/?$/i);
    if (!bg) return null;
    const id = bg[1] || bg[2];
    return {site: 'beeg', id, kind: 'video', pageUrl: url.href, key: `beeg.com:video:${id}`};
  } catch {
    return null;
  }
}

export async function fetchBeegMedia(pageUrl, fetchText) {
  if (typeof fetchText !== 'function') return [];
  const page = new URL(pageUrl);
  const id = page.pathname.match(/\/-?(\d{6,})(?:\/|$)/)?.[1] ||
    page.pathname.match(/\/video\/(\d{6,})(?:\/|$)/i)?.[1];
  if (!id) return [];

  try {
    const facts = JSON.parse(await fetchText(`https://store.externulls.com/facts/file/${id}`, {Referer: pageUrl}));
    const hlsResources = facts?.file?.hls_resources || facts?.hls_resources || facts?.data?.hls_resources || {};
    const out = [];
    for (const [key, uri] of Object.entries(hlsResources)) {
      if (typeof uri !== 'string' || !uri.trim()) continue;
      const cleanUri = decodeMediaText(uri).trim().replace('{DATA_MARKERS}', 'data=pc');
      const videoUrl = /^https?:\/\//i.test(cleanUri)
        ? cleanUri
        : `https://video.beeg.com/${cleanUri.replace(/^\/+/, '')}`;
      out.push({videoUrl, format: 'm3u8', quality: mediaHeight(key) || 0});
    }
    return out;
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return [];
  }
}

export const beegAdapter = defineSiteAdapter({
  id: 'beeg',
  label: 'Beeg',
  tier: 'tube',
  hosts: ['beeg.com'],
  match: isBeegPage,
  parsePage: parseBeegPage,
  videoKey: url => parseBeegPage(url)?.key || '',
  fetchRemote: fetchBeegMedia
});

export default beegAdapter;
