// Threads SiteAdapter (Posts, Carousels, Profiles on threads.net and threads.com).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {matchesDomain, parseHttpUrl} from '../../core/url.js';
import {defineSiteAdapter} from '../types.js';
import {
  validateSocialMediaUrl,
  validateSocialImageUrl,
  validateSocialThumbnailUrl,
  parseCarouselIndex,
  socialDefaultHeaders,
  walkSocialPayload,
  extractSocialHtmlBase,
  expandSocialHlsPlaylist,
  instagramShortcodeToId,
  extractPolarisItemIntoCollector
} from '../_engines/social-base.js';

export function isThreadsPage(value) {
  const url = parseHttpUrl(value);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  return matchesDomain(host, 'threads.net') || matchesDomain(host, 'threads.com');
}

export function parseThreadsPage(value) {
  const url = parseHttpUrl(value);
  if (!url || !isThreadsPage(url.href)) return null;
  const post = url.pathname.match(/^\/(?:@([A-Za-z0-9._-]+)\/post|t)\/([A-Za-z0-9_-]{5,64})(?:\/media\/(\d+))?\/?$/);
  if (!post) return null;
  const [, user, code, mediaIdx] = post;
  let index = 1;
  if (mediaIdx != null) {
    const n = Number(mediaIdx);
    if (!Number.isSafeInteger(n) || n < 1 || n > 10) return null;
    index = n;
  } else {
    const parsedIdx = parseCarouselIndex(url, 1);
    if (parsedIdx == null) return null;
    index = parsedIdx;
  }
  const base = user ? `@${user}/post/${code}` : `t/${code}`;
  return {
    site: 'threads',
    id: code,
    code,
    user: user || '',
    index,
    kind: 'post',
    pageUrl: `https://www.threads.net/${base}${index > 1 ? `?img_index=${index}` : ''}`,
    key: `threads:${code}:${index}`
  };
}

export function parseThreadsProfileUrl(value) {
  const url = parseHttpUrl(value);
  if (!url || !isThreadsPage(url.href)) return null;
  if (/\/post\//i.test(url.pathname)) return null;
  const match = url.pathname.match(/^\/@([A-Za-z0-9._-]{1,64})(?:\/(?:media|replies|reposts))?\/?$/i);
  if (!match) return null;
  return {platform: 'threads', handle: match[1], kind: 'user', url: url.href};
}

function visitThreadsNode(obj, post, collector, expectedPk) {
  const code = String(obj.code || obj.shortcode || '');
  const pk = String(obj.pk || obj.id || '').split('_')[0];
  if (!((code && code === post.code) || (expectedPk && pk && pk === expectedPk))) return;

  const caption =
    obj.caption?.text ||
    obj.edge_media_to_caption?.edges?.[0]?.node?.text ||
    obj.text_post_app_info?.text ||
    obj.text ||
    obj.title ||
    '';

  const carousel = Array.isArray(obj.carousel_media)
    ? obj.carousel_media
    : Array.isArray(obj.edge_sidecar_to_children?.edges)
      ? obj.edge_sidecar_to_children.edges.map(edge => edge?.node).filter(Boolean)
      : null;

  if (carousel && carousel.length) {
    const target = carousel[post.index - 1];
    if (target) extractPolarisItemIntoCollector(target, post, collector, caption, carousel.length);
    return;
  }
  if (post.index > 1) return;
  extractPolarisItemIntoCollector(obj, post, collector, caption, 1);
}

export function extractThreadsMedia(payload, pageUrl) {
  const post = parseThreadsPage(pageUrl);
  if (!post) return [];
  const expectedPk = instagramShortcodeToId(post.code);
  return walkSocialPayload(payload, post, parseThreadsPage, (node, p, collector) => {
    visitThreadsNode(node, p, collector, expectedPk);
  });
}

export function extractThreadsFromHtml(html, pageUrl) {
  return extractSocialHtmlBase(html, pageUrl, parseThreadsPage, extractThreadsMedia);
}

export async function fetchThreadsMedia(pageUrl, fetchText) {
  const post = parseThreadsPage(pageUrl);
  if (!post) throw Error('Open a supported Threads post containing a video');
  let text = '';
  try {
    text = await fetchText(post.pageUrl, {Referer: 'https://www.threads.net/'});
  } catch {
    throw Error('No downloadable Threads video is available. Open the post on Threads, play the video, then refresh video detection.');
  }
  const fromHtml = extractThreadsFromHtml(text, post.pageUrl);
  if (fromHtml.length) return fromHtml;
  const fromJson = extractThreadsMedia(text, post.pageUrl);
  if (fromJson.length) return fromJson;
  throw Error('No downloadable Threads video is available. Open the post on Threads, play the video, then refresh video detection.');
}

export const threadsAdapter = defineSiteAdapter({
  id: 'threads',
  label: 'Threads',
  tier: 'managed',
  isSocial: true,
  viewportManaged: true,
  skipGenericExtraction: true,
  hosts: ['threads.net', 'threads.com'],
  match: isThreadsPage,
  parsePage: parseThreadsPage,
  videoKey: url => parseThreadsPage(url)?.key || '',
  validateMediaUrl: (url, opts) => validateSocialMediaUrl(url, 'threads', opts),
  validateImageUrl: url => validateSocialImageUrl(url, 'threads'),
  validateThumbnailUrl: url => validateSocialThumbnailUrl(url, 'threads'),
  defaultHeaders: pageUrl => {
    if (typeof pageUrl === 'string' && /(?:^|\.)threads\.com/i.test(pageUrl)) {
      return {Origin: 'https://www.threads.com', Referer: 'https://www.threads.com/'};
    }
    return socialDefaultHeaders('threads');
  },
  extractFromPayload: extractThreadsMedia,
  extractFromHtml: extractThreadsFromHtml,
  fetchRemote: (pageUrl, fetchText) => fetchThreadsMedia(pageUrl, fetchText),
  expandPlaylist: (video, fetchText) => expandSocialHlsPlaylist(video, 'threads', fetchText),
  parseProfileUrl: parseThreadsProfileUrl,
  mainScript: {
    id: 'main-threads',
    entry: 'threads/main.js',
    outFile: 'main/threads.js',
    matches: ['https://*.threads.net/*', 'https://*.threads.com/*'],
    runAt: 'document_start'
  }
});

export default threadsAdapter;
