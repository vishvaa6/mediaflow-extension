// MissAV viewport entry collector (pure DOM-injected helper; zero chrome.*).
import {missavVideoPage, parseMissavPage} from './index.js';
import {computeVisibleArea} from '../_engines/social-viewport-base.js';

export function visibleMissavEntries(doc = globalThis.document, pageUrl = globalThis.location?.href || '', view = globalThis.window) {
  if (!doc) return [];
  const entries = new Map();
  const current = missavVideoPage(pageUrl);
  if (current) {
    const player = [...doc.querySelectorAll('video')].find(video => !video.classList.contains('preview') && !video.id.startsWith('preview-'));
    if (player && computeVisibleArea(player, view)) {
      const key = parseMissavPage(current)?.key || current;
      entries.set(key, {
        element: player,
        pageUrl: current,
        main: true,
        title: doc.querySelector('h1')?.textContent?.trim() || doc.title
      });
    }
  }
  for (const card of doc.querySelectorAll('.thumbnail')) {
    if (!computeVisibleArea(card, view)) continue;
    const link = [...card.querySelectorAll('a[href]')].find(el => missavVideoPage(el.getAttribute('href'), pageUrl));
    if (!link) continue;
    const source = missavVideoPage(link.getAttribute('href'), pageUrl);
    const key = parseMissavPage(source)?.key || source;
    if (entries.has(key)) continue;
    const image = card.querySelector('img');
    const raw = image?.getAttribute('data-src') || image?.getAttribute('src');
    let thumbnail = '';
    try {
      const url = new URL(raw, pageUrl);
      if (/^https?:$/.test(url.protocol)) thumbnail = url.href;
    } catch {}
    const title = [...card.querySelectorAll('a[href]')]
      .map(el => el.textContent?.trim())
      .find(text => text && !/^[\d:]+$/.test(text)) ||
      image?.getAttribute('alt') ||
      link.getAttribute('alt') ||
      'MissAV video';
    entries.set(key, {element: card, pageUrl: source, main: false, title, thumbnail});
  }
  return [...entries.values()].slice(0, 12);
}
