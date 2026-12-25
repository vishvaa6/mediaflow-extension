// Clean unminified MAIN-world observer for Huangdou Short Drama (Flutter GPPlayer).
// Replaces legacy minified src/pages/injectedMain/index.js.
import {
  HUANGDOU_DOMAINS,
  HUANGDOU_REQUEST_EVENT,
  HUANGDOU_RESPONSE_EVENT,
  validateHuangdouMediaUrl
} from './index.js';

function resolveActiveSlot(doc, pageUrl, slots) {
  const view = doc.defaultView;
  const visible = (Array.isArray(slots) ? slots : []).filter(slot => {
    const video = slot?.video;
    if (!video?.isConnected || slot.released || slot.preloading || !video.id?.startsWith('__global_video_player__')) {
      return false;
    }
    const rect = video.getBoundingClientRect();
    const style = view?.getComputedStyle?.(video);
    return (
      rect.width > 1 &&
      rect.height > 1 &&
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < (view?.innerHeight || 0) &&
      rect.left < (view?.innerWidth || 0) &&
      style?.display !== 'none' &&
      style?.visibility !== 'hidden' &&
      style?.opacity !== '0'
    );
  });

  const active = visible.find(slot => !slot.video.paused) || visible[0];
  const videoUrl = validateHuangdouMediaUrl(active?.source);
  if (!videoUrl) return null;

  const hlsMatch = new URL(videoUrl).pathname.match(/\/drama\/hls\/([^/]+)\/(\d+)\/play\.m3u8$/);
  const shadow = doc.querySelector('flt-glass-pane')?.shadowRoot;
  const paragraphs = Array.from(shadow?.querySelectorAll('flt-paragraph') || [])
    .map(node => node.textContent?.trim() || '')
    .filter(Boolean);
  const epIdx = paragraphs.findIndex(text => /^第\d+集[丨|｜]/.test(text));
  const epFromDom = paragraphs[epIdx]?.match(/^第(\d+)集/)?.[1];

  if (hlsMatch?.[2] && epFromDom && Number(hlsMatch[2]) !== Number(epFromDom)) return null;
  const episode = hlsMatch?.[2] || epFromDom;
  const series = (epIdx > 0 ? paragraphs[epIdx - 1] : '') || `黄豆短剧 ${hlsMatch?.[1] || 'video'}`;
  const title = episode ? `${series} 第${episode.padStart(2, '0')}集` : series;
  return {pageUrl, videoUrl, title};
}

(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof location === 'undefined') return;
  const baseHost = location.hostname.toLowerCase().split('.').slice(-2).join('.');
  if (!HUANGDOU_DOMAINS.includes(baseHost)) return;
  if (window.__mediaflowMain_huangdou) return;
  window.__mediaflowMain_huangdou = true;

  document.addEventListener(HUANGDOU_REQUEST_EVENT, () => {
    const player = window.GPPlayer;
    const payload = resolveActiveSlot(document, location.href, player?._slots || []);
    document.dispatchEvent(new CustomEvent(HUANGDOU_RESPONSE_EVENT, {detail: JSON.stringify(payload)}));
  });
})();
