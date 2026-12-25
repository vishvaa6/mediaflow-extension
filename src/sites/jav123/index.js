// 123AV SiteAdapter (123av.com + javplayer.cc embed /stream API).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {stripLocalePathPrefix} from '../../core/url.js';
import {decodeMediaText} from '../../core/media-types.js';
import {defineSiteAdapter} from '../types.js';
import {normalizeSiteHost} from '../catalog.js';

export function is123AvPage(value) {
  return normalizeSiteHost(value) === '123av.com';
}

export function parse123AvPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol) || !is123AvPage(url.hostname)) return null;
    const path = stripLocalePathPrefix(url.pathname);
    const m = path.match(/^\/(?:dm\d+\/)?v\/([^/]+)\/?$/i);
    if (!m) return null;
    return {site: '123av', id: m[1], kind: 'video', pageUrl: url.href, key: `123av.com${path.replace(/\/+$/, '')}`};
  } catch {
    return null;
  }
}

export async function fetch123AvMedia(pageUrl, fetchText, html = '') {
  if (typeof fetchText !== 'function') return [];
  let embed;
  const sources = [...String(html || '').matchAll(/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]);
  sources.push(...[...String(html || '').matchAll(/https?:\/\/javplayer\.cc\/e\/[^\s"'<>]+/gi)].map(match => match[0]));
  for (const value of sources) {
    try {
      const candidate = new URL(decodeMediaText(value), pageUrl);
      if (/^https?:$/.test(candidate.protocol) && /^\/e\/[\w]+\/?$/.test(candidate.pathname)) {
        embed = candidate;
        break;
      }
    } catch {}
  }
  if (!embed) return [];
  const api = new URL('/stream', embed);
  api.search = embed.search;
  api.searchParams.set('id', embed.pathname.match(/\/e\/(\w+)/)[1]);
  const text = await fetchText(api.href, {Origin: embed.origin, Referer: embed.href, Accept: 'application/json,*/*'});
  let stream;
  try {
    const result = JSON.parse(text);
    stream = result.media?.stream || result.stream;
  } catch {}
  stream ||= text.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/i)?.[0];
  if (typeof stream !== 'string') {
    throw Error('The 123av player returned no available stream. Open the video page and start playback, then retry.');
  }
  return [{
    videoUrl: new URL(decodeMediaText(stream), embed).href,
    format: 'm3u8',
    quality: 0,
    headers: {Origin: embed.origin, Referer: embed.origin + '/'}
  }];
}

export const jav123Adapter = defineSiteAdapter({
  id: '123av',
  label: '123AV',
  tier: 'tube',
  hosts: ['123av.com'],
  match: is123AvPage,
  parsePage: parse123AvPage,
  videoKey: url => parse123AvPage(url)?.key || '',
  fetchRemote: fetch123AvMedia
});

export default jav123Adapter;
