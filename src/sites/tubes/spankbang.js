// SpankBang SiteAdapter (inline stream_data + /api/videos/stream fallback).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {stripLocalePathPrefix} from '../../core/url.js';
import {decodeMediaText, mediaFormat, mediaHeight, urlHeightHint} from '../../core/media-types.js';
import {parseJsObjectLiteral} from '../../core/js-literal-parser.js';
import {defineSiteAdapter} from '../types.js';
import {normalizeSiteHost} from '../catalog.js';

export function isSpankbangPage(value) {
  return normalizeSiteHost(value) === 'spankbang.com';
}

export function parseSpankbangPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol) || !isSpankbangPage(url.hostname)) return null;
    const path = stripLocalePathPrefix(url.pathname);
    const sb = path.match(/^\/([a-z0-9]+)\/video(?:\/|$)/i) || path.match(/^\/video\/([a-z0-9_-]+)(?:\/|$)/i);
    if (!sb) return null;
    const id = sb[1].toLowerCase();
    return {site: 'spankbang', id, kind: 'video', pageUrl: url.href, key: `spankbang.com:video:${id}`};
  } catch {
    return null;
  }
}

export function extractSpankbangStreams(streamData) {
  if (!streamData || typeof streamData !== 'object') return [];
  const root = streamData.stream_data && typeof streamData.stream_data === 'object' ? streamData.stream_data : streamData;
  const found = [];
  for (const [key, value] of Object.entries(root)) {
    if (/cover|thumb|poster|preview|sprite|image/i.test(key)) continue;
    const urls = Array.isArray(value) ? value : [value];
    for (const entry of urls) {
      if (typeof entry !== 'string') continue;
      const url = decodeMediaText(entry).trim();
      if (!url || !/^(?:https?:)?\/\//i.test(url)) continue;
      if (/preview|sprite|\.(?:jpe?g|png|webp|avif|gif|vtt)(?:[?#]|$)/i.test(url)) continue;
      const quality = mediaHeight(key) || urlHeightHint(url) || 0;
      const format = mediaFormat(url, /m3u8|hls/i.test(key) ? 'm3u8' : '');
      found.push({videoUrl: url.startsWith('//') ? `https:${url}` : url, quality, format});
    }
  }
  return found;
}

export function extractSpankbangFromHtml(html) {
  const src = String(html || '');
  const out = [];
  for (const match of src.matchAll(/(?:(?:var|let|const)\s+|window\.)?stream_data\s*=\s*/gi)) {
    const obj = parseJsObjectLiteral(src, match.index + match[0].length);
    for (const def of extractSpankbangStreams(obj)) out.push(def);
  }
  return out;
}

export async function fetchSpankbangMedia(pageUrl, fetchText, html = '') {
  const src = String(html || '');
  const hasInlineStreamData = /\bstream_data\s*=\s*\{[^}]*(?:https?:|\/\/)/i.test(src) ||
    /\bstream_url_[a-z0-9]+\s*[:=]\s*["'][^"']*(?:https?:|\/\/)/i.test(src);
  if (hasInlineStreamData || typeof fetchText !== 'function') return [];
  const streamKey = src.match(/data-streamkey\s*=\s*["']([^"']+)["']/i)?.[1] ||
    src.match(/["']streamkey["']\s*:\s*["']([^"']+)["']/i)?.[1];
  if (!streamKey) return [];

  try {
    const apiUrl = new URL(`/api/videos/stream?id=${encodeURIComponent(streamKey)}`, pageUrl).href;
    const data = JSON.parse(await fetchText(apiUrl, {Referer: pageUrl}));
    return extractSpankbangStreams(data);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return [];
  }
}

export const spankbangAdapter = defineSiteAdapter({
  id: 'spankbang',
  label: 'SpankBang',
  tier: 'tube',
  hosts: ['spankbang.com'],
  match: isSpankbangPage,
  parsePage: parseSpankbangPage,
  videoKey: url => parseSpankbangPage(url)?.key || '',
  extractFromHtml: extractSpankbangFromHtml,
  fetchRemote: fetchSpankbangMedia
});

export default spankbangAdapter;
