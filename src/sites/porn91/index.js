// 91Porn SiteAdapter (view_video.php + strict player-only extraction to avoid preview ads).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {defineSiteAdapter} from '../types.js';
import {find91PornPlayer, extract91PornPlayerMarkup} from './player.js';

export {find91PornPlayer, extract91PornPlayerMarkup};

export function is91PornPage(value) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && /^(?:[^.]+\.)*91porn\.com$/i.test(url.hostname);
  } catch {
    return false;
  }
}

export function is91PornWatchPage(value) {
  try {
    const url = new URL(value);
    return is91PornPage(value) && /^\/view_video(?:_hd)?\.php$/i.test(url.pathname) && Boolean(url.searchParams.get('viewkey'));
  } catch {
    return false;
  }
}

export function parse91PornPage(value) {
  if (!is91PornWatchPage(value)) return null;
  const url = new URL(value);
  const viewkey = url.searchParams.get('viewkey');
  return {site: '91porn', id: viewkey, kind: 'video', pageUrl: url.href, key: `91porn.com:viewkey:${viewkey}`};
}

export const porn91Adapter = defineSiteAdapter({
  id: '91porn',
  label: '91Porn',
  tier: 'tube',
  skipLegacyInfo: true,
  hosts: ['91porn.com'],
  match: is91PornPage,
  parsePage: parse91PornPage,
  isWatchPage: is91PornWatchPage,
  videoKey: url => parse91PornPage(url)?.key || '',
  findPlayer: find91PornPlayer,
  extractPlayerMarkup: extract91PornPlayerMarkup
});

export default porn91Adapter;
