// Safe player iframe discovery and resolution engine (HQPorner, TNAFlix, 4Tube, PornDoe, MyDaddy).
// Zero chrome.* or DOM globals.
import {decodeMediaText, tagAttribute} from '../../core/media-types.js';
import {IFRAME_PLAYER_HOSTS, NO_IFRAME_FALLBACK_HOSTS} from '../catalog.js';

export const AD_IFRAME_HOST_RE = /(?:^|\.)(?:exoclick|realsrv|juicyads|trafficjunky|tsyndicate|doubleclick|googlesyndication|googletagmanager|googleadservices|adservice|popads|popcash|adsterra|propellerads|hilltopads|clickadu|chaturbate|stripchat|bongacams|livejasmin|cam4|camsoda|imlive|disqus|facebook|twitter|instagram|tiktok|hcaptcha|recaptcha)\b/i;
export const AD_IFRAME_PATH_RE = /\/(?:ads?|banner|promo|pop(?:up|under)?|widget|comments?|chat|share|login|signup|social|pixel|beacon|cdn-cgi)\b/i;
export const AD_IFRAME_ATTR_RE = /\b(?:ad|ads|advert|advertisement|banner|promo|sponsor|chat|cam|widget|social|comment|pixel)\b/i;

export function findPlayerIframeUrls(html, pageUrl, host = '') {
  const candidates = [];
  const seen = new Set();
  for (const match of String(html || '').matchAll(/<iframe\b[^>]*>/gi)) {
    const tag = match[0];
    const rawSrc = tagAttribute(tag, 'src') || tagAttribute(tag, 'data-src');
    if (!rawSrc || /^(?:about:|javascript:|data:)/i.test(rawSrc.trim())) continue;
    let embedUrl;
    try {
      embedUrl = new URL(rawSrc.trim(), pageUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/i.test(embedUrl.protocol) || embedUrl.href === pageUrl || seen.has(embedUrl.href)) continue;
    seen.add(embedUrl.href);

    const id = tagAttribute(tag, 'id');
    const cls = tagAttribute(tag, 'class');
    const width = Number(tagAttribute(tag, 'width'));
    const height = Number(tagAttribute(tag, 'height'));
    if (AD_IFRAME_HOST_RE.test(embedUrl.hostname)) continue;
    if (AD_IFRAME_PATH_RE.test(embedUrl.pathname)) continue;
    if (AD_IFRAME_ATTR_RE.test(`${id} ${cls}`)) continue;
    if ((width > 0 && width < 100) || (height > 0 && height < 100)) continue;

    let score = 0;
    if (embedUrl.hostname === 'mydaddy.cc' || embedUrl.hostname.endsWith('.mydaddy.cc')) score += 10;
    if (/\b(?:embed|player|video|e)\b/i.test(`${embedUrl.hostname} ${embedUrl.pathname}`)) score += 5;
    if (/\ballowfullscreen\b/i.test(tag)) score += 3;
    if (/\b(?:player|video|embed|frame)\b/i.test(`${id} ${cls}`)) score += 2;
    if (score > 0 || host === 'hqporner.com') candidates.push({embedUrl, score});
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 2).map(item => item.embedUrl);
}

export async function resolvePlayerIframes(html, pageUrl, host, fetchText, extractMediaFn) {
  if (typeof fetchText !== 'function' || typeof extractMediaFn !== 'function') return [];
  const forceCheck = IFRAME_PLAYER_HOSTS.has(host);
  if (!forceCheck && NO_IFRAME_FALLBACK_HOSTS.has(host)) return [];
  if (!forceCheck && extractMediaFn(html).definitions.some(def => !def.isMetadata)) return [];

  const iframes = findPlayerIframeUrls(html, pageUrl, host);
  for (const embedUrl of iframes) {
    try {
      const embedHtml = await fetchText(embedUrl.href, {Referer: pageUrl});
      const extracted = extractMediaFn(embedHtml);
      const headers = {Origin: embedUrl.origin, Referer: embedUrl.href};
      const out = [];
      for (const def of extracted.definitions) {
        if (!def.videoUrl) continue;
        const resolved = new URL(decodeMediaText(def.videoUrl), embedUrl.href).href;
        if (/(?:_preview\.(?:mp4|webm|m3u8)|\/preview(?:s|_|\/|-))/i.test(resolved)) continue;
        out.push({...def, videoUrl: resolved, headers});
      }
      if (out.length) return out;
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
    }
  }
  return [];
}
