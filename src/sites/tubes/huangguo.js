// HuangguoAI SiteAdapter (multi-episode videoInitialData + /api/videos/{id}/play?ep=).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {mediaFormat} from '../../core/media-types.js';
import {defineSiteAdapter} from '../types.js';
import {normalizeSiteHost} from '../catalog.js';

export function isHuangguoPage(value) {
  return normalizeSiteHost(value) === 'huangguoai.com';
}

export function parseHuangguoPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol) || !isHuangguoPage(url.hostname)) return null;
    const m = url.pathname.match(/^\/(?:video|detail)\/(\d+)(?:\/ep-(\d+))?\/?$/);
    if (!m) return null;
    const id = m[1];
    const ep = m[2] || url.searchParams.get('ep') || '';
    const cleanPath = url.pathname.replace(/\/+$/, '');
    const key = `huangguoai.com${cleanPath}${url.searchParams.has('ep') ? `?ep=${url.searchParams.get('ep')}` : ''}`;
    return {site: 'huangguo', id, episode: ep, kind: 'video', pageUrl: url.href, key};
  } catch {
    return null;
  }
}

export async function fetchHuangguoMedia(pageUrl, fetchText, html = '') {
  const page = new URL(pageUrl);
  let initial;
  try {
    initial = JSON.parse(String(html || '').match(/<script\b[^>]*id=["']videoInitialData["'][^>]*>([\s\S]*?)<\/script>/i)?.[1] || '{}');
  } catch {
    return [];
  }
  const id = page.pathname.match(/^\/(?:video|detail)\/(\d+)/)?.[1];
  if (!id) return [];
  const episode = page.pathname.match(/\/ep-(\d+)/)?.[1] || page.searchParams.get('ep') || initial.ep || 1;
  let url = '';
  if (typeof fetchText === 'function') {
    try {
      const result = JSON.parse(await fetchText(new URL(`/api/videos/${id}/play?ep=${episode}`, pageUrl).href, {Referer: pageUrl}));
      if ((result.status === 1 || result.code === 200) && (result.data?.ep_num == null || Number(result.data.ep_num) === Number(episode))) {
        url = result.data?.video_url || '';
      }
    } catch {}
  }
  if (String(initial.id) === id) {
    url ||= initial.epPlaySrcs?.[String(episode)] || (Number(initial.ep || 1) === Number(episode) ? initial.videoSrc : '');
  }
  return typeof url === 'string' && /^https?:/.test(url) ? [{videoUrl: url, format: mediaFormat(url), quality: 0}] : [];
}

export const huangguoAdapter = defineSiteAdapter({
  id: 'huangguo',
  label: 'HuangguoAI',
  tier: 'tube',
  hosts: ['huangguoai.com'],
  match: isHuangguoPage,
  parsePage: parseHuangguoPage,
  videoKey: url => parseHuangguoPage(url)?.key || '',
  fetchRemote: fetchHuangguoMedia
});

export default huangguoAdapter;
