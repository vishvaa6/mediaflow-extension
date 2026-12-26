// Pinterest SiteAdapter (Pins, Story Pins, pin.it short links, Profiles).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {parseHttpUrl} from '../../core/url.js';
import {defineSiteAdapter} from '../types.js';
import {
  PINTEREST_HOST_RE,
  validateSocialMediaUrl,
  validateSocialImageUrl,
  validateSocialThumbnailUrl,
  socialDefaultHeaders,
  socialFormatFromUrl,
  socialQualityFromDimensions,
  buildSocialTitle,
  walkSocialPayload,
  extractSocialHtmlBase,
  expandSocialHlsPlaylist
} from '../_engines/social-base.js';

const PINTEREST_PROFILE_EXCLUDED = new Set([
  'pin', 'search', 'ideas', 'today', 'explore', 'login', 'business',
  'settings', 'notifications', 'messages', 'homefeed', '_', 'resource',
  'api', 'about', 'privacy', 'terms'
]);

export function isPinterestPage(value) {
  const url = parseHttpUrl(value);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  return PINTEREST_HOST_RE.test(host) || host === 'pin.it' || host === 'www.pin.it';
}

export function parsePinterestPage(value) {
  const url = parseHttpUrl(value);
  if (!url || !isPinterestPage(url.href)) return null;
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  if (host === 'pin.it' || host === 'www.pin.it') {
    const short = path.match(/^\/([A-Za-z0-9_-]{4,32})\/?$/);
    if (!short) return null;
    return {site: 'pinterest', id: short[1], code: short[1], index: 1, kind: 'short', pageUrl: `https://pin.it/${short[1]}`, key: `pinterest:short:${short[1]}`};
  }
  const pin = path.match(/^\/pin\/(?:[^/]*--)?(\d{5,30})\/?$/);
  if (!pin) return null;
  return {site: 'pinterest', id: pin[1], code: pin[1], index: 1, kind: 'pin', pageUrl: `https://www.pinterest.com/pin/${pin[1]}/`, key: `pinterest:${pin[1]}`};
}

export function parsePinterestProfileUrl(value) {
  const url = parseHttpUrl(value);
  if (!url || !PINTEREST_HOST_RE.test(url.hostname.toLowerCase())) return null;
  const match = url.pathname.match(/^\/([A-Za-z0-9._-]{2,64})(?:\/(?:_created|_saved|_boards|pins|boards))?\/?$/i);
  if (!match || PINTEREST_PROFILE_EXCLUDED.has(match[1].toLowerCase())) return null;
  return {platform: 'pinterest', handle: match[1], kind: 'user', url: url.href};
}

function extractPinterestVideoList(videoList, collector, title, fallbackThumb) {
  if (!videoList || typeof videoList !== 'object') return;
  for (const [key, entry] of Object.entries(videoList)) {
    if (!entry || typeof entry !== 'object' || typeof entry.url !== 'string') continue;
    const q = socialQualityFromDimensions(entry.width, entry.height, key);
    const fmt = socialFormatFromUrl(entry.url, /hls/i.test(key) ? 'm3u8' : '');
    collector.add({videoUrl: entry.url, quality: q, format: fmt, title, thumbnail: entry.thumbnail || fallbackThumb});
  }
}

function visitPinterestNode(obj, post, collector) {
  const id = String(obj.id || obj.entityId || obj.pin_id || '');
  if (!id || id !== post.id) return;
  const title = buildSocialTitle('pinterest', post.id, obj.grid_title || obj.title || obj.closeup_unified_title || obj.description || '');
  const thumb = obj.images?.orig?.url || obj.images?.['736x']?.url || obj.image_large_url || '';

  if (obj.videos?.video_list) extractPinterestVideoList(obj.videos.video_list, collector, title, thumb);
  if (obj.video_list) extractPinterestVideoList(obj.video_list, collector, title, thumb);
  const pages = obj.story_pin_data?.pages;
  if (Array.isArray(pages)) {
    for (const page of pages.slice(0, 20)) {
      for (const block of Array.isArray(page?.blocks) ? page.blocks.slice(0, 10) : []) {
        if (block?.video?.video_list) extractPinterestVideoList(block.video.video_list, collector, title, thumb);
      }
    }
  }
}

export function extractPinterestMedia(payload, pageUrl) {
  const post = parsePinterestPage(pageUrl);
  if (!post) return [];
  return walkSocialPayload(payload, post, parsePinterestPage, visitPinterestNode);
}

export function extractPinterestFromHtml(html, pageUrl) {
  return extractSocialHtmlBase(html, pageUrl, parsePinterestPage, extractPinterestMedia);
}

export async function fetchPinterestMedia(pageUrl, fetchText) {
  const post = parsePinterestPage(pageUrl);
  if (!post) throw Error('Open a supported Pinterest pin containing a video');
  const targetUrl = post.kind === 'short' ? pageUrl : post.pageUrl;
  let text = '';
  try {
    text = await fetchText(targetUrl, {Referer: 'https://www.pinterest.com/'});
  } catch {
    throw Error('No downloadable Pinterest video is available. Open the post on Pinterest, play the video, then refresh video detection.');
  }
  const fromHtml = extractPinterestFromHtml(text, post.pageUrl);
  if (fromHtml.length) return fromHtml;
  const fromJson = extractPinterestMedia(text, post.pageUrl);
  if (fromJson.length) return fromJson;
  throw Error('No downloadable Pinterest video is available. Open the post on Pinterest, play the video, then refresh video detection.');
}

export const pinterestAdapter = defineSiteAdapter({
  id: 'pinterest',
  label: 'Pinterest',
  tier: 'managed',
  isSocial: true,
  viewportManaged: true,
  skipGenericExtraction: true,
  hosts: ['pinterest.com', 'pin.it'],
  match: isPinterestPage,
  parsePage: parsePinterestPage,
  videoKey: url => parsePinterestPage(url)?.key || '',
  validateMediaUrl: (url, opts) => validateSocialMediaUrl(url, 'pinterest', opts),
  validateImageUrl: url => validateSocialImageUrl(url, 'pinterest'),
  validateThumbnailUrl: url => validateSocialThumbnailUrl(url, 'pinterest'),
  defaultHeaders: () => socialDefaultHeaders('pinterest'),
  extractFromPayload: extractPinterestMedia,
  extractFromHtml: extractPinterestFromHtml,
  fetchRemote: (pageUrl, fetchText) => fetchPinterestMedia(pageUrl, fetchText),
  expandPlaylist: (video, fetchText) => expandSocialHlsPlaylist(video, 'pinterest', fetchText),
  parseProfileUrl: parsePinterestProfileUrl,
  mainScript: {
    id: 'main-pinterest',
    entry: 'pinterest/main.js',
    outFile: 'main/pinterest.js',
    matches: ['https://*.pinterest.com/*', 'https://pin.it/*'],
    runAt: 'document_start'
  }
});

export default pinterestAdapter;
