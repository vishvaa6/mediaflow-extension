// Reddit SiteAdapter (packaged_media_json, HLS, DASH fallback, redd.it, Subreddit & User profiles).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {matchesDomain, parseHttpUrl} from '../../core/url.js';
import {unescapeHtmlEntities} from '../../core/media-types.js';
import {metaContent} from '../../core/metadata.js';
import {defineSiteAdapter} from '../types.js';
import {
  validateSocialMediaUrl,
  validateSocialImageUrl,
  validateSocialThumbnailUrl,
  socialDefaultHeaders,
  socialQualityFromDimensions,
  buildSocialTitle,
  isRedditDashVideoOnly,
  walkSocialPayload,
  extractSocialHtmlBase,
  expandSocialHlsPlaylist
} from '../_engines/social-base.js';
import {parseRedditProfileUrl, crawlRedditProfile} from './profile.js';

export {parseRedditProfileUrl, crawlRedditProfile};

export function isRedditPage(value) {
  const url = parseHttpUrl(value);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  return matchesDomain(host, 'reddit.com') || host === 'redd.it' || host === 'www.redd.it';
}

export function parseRedditPage(value) {
  const url = parseHttpUrl(value);
  if (!url || !isRedditPage(url.href)) return null;
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  if (host === 'redd.it' || host === 'www.redd.it') {
    const short = path.match(/^\/([a-z0-9]{4,12})\/?$/i);
    if (!short) return null;
    const id = short[1].toLowerCase();
    return {site: 'reddit', id, code: id, index: 1, kind: 'post', pageUrl: `https://www.reddit.com/comments/${id}/`, key: `reddit:${id}`};
  }
  const comments = path.match(/^\/(?:(?:r|user|u)\/([^/]+)\/)?comments\/([a-z0-9]{4,12})(?:\/|$)/i);
  if (!comments) return null;
  const id = comments[2].toLowerCase();
  return {site: 'reddit', id, code: id, index: 1, kind: 'post', pageUrl: `https://www.reddit.com/comments/${id}/`, key: `reddit:${id}`};
}

function extractRedditPackagedMedia(packaged, post, collector, title, thumb) {
  const perms = packaged?.playbackMp4s?.permutations;
  if (!Array.isArray(perms)) return;
  for (const perm of perms.slice(0, 16)) {
    const src = perm?.source;
    if (!src || typeof src.url !== 'string') continue;
    const q = socialQualityFromDimensions(src.dimensions?.width, src.dimensions?.height, src.url);
    collector.add({videoUrl: src.url, quality: q, format: 'mp4', title, thumbnail: thumb});
  }
}

function extractRedditVideoObject(rv, post, collector, title, thumb) {
  if (!rv || typeof rv !== 'object') return;
  if (typeof rv.hls_url === 'string') {
    collector.add({videoUrl: unescapeHtmlEntities(rv.hls_url), quality: 'Auto', format: 'm3u8', title, thumbnail: thumb});
  }
  if (typeof rv.fallback_url === 'string') {
    const fallbackUrl = unescapeHtmlEntities(rv.fallback_url);
    const q = socialQualityFromDimensions(rv.width, rv.height, fallbackUrl);
    collector.add({videoUrl: fallbackUrl, quality: q, format: 'mp4', title, thumbnail: thumb});
  }
}

function visitRedditNode(obj, post, collector, isRoot) {
  if (obj.playbackMp4s && isRoot && !obj.id) {
    extractRedditPackagedMedia(obj, post, collector, buildSocialTitle('reddit', post.id, obj.title || ''), '');
    return;
  }
  const rawId = String(obj.id || '').toLowerCase();
  const rawName = String(obj.name || '').toLowerCase();
  if (rawId !== post.id && rawName !== `t3_${post.id}`) return;

  const title = buildSocialTitle('reddit', post.id, obj.title || '');
  const thumb =
    unescapeHtmlEntities(obj.preview?.images?.[0]?.source?.url || '') ||
    (typeof obj.thumbnail === 'string' && obj.thumbnail.startsWith('https://') ? obj.thumbnail : '');

  if (obj.packaged_media_json) {
    let packaged = obj.packaged_media_json;
    if (typeof packaged === 'string') {
      try { packaged = JSON.parse(packaged); } catch { packaged = null; }
    }
    if (packaged && typeof packaged === 'object') {
      extractRedditPackagedMedia(packaged, post, collector, title, thumb);
    }
  }
  if (obj.playbackMp4s) extractRedditPackagedMedia(obj, post, collector, title, thumb);

  for (const rv of [
    obj.secure_media?.reddit_video,
    obj.media?.reddit_video,
    obj.preview?.reddit_video_preview,
    obj.crosspost_parent_list?.[0]?.secure_media?.reddit_video,
    obj.crosspost_parent_list?.[0]?.media?.reddit_video
  ]) {
    extractRedditVideoObject(rv, post, collector, title, thumb);
  }
}

export function extractRedditMedia(payload, pageUrl) {
  const post = parseRedditPage(pageUrl);
  if (!post) return [];
  return walkSocialPayload(payload, post, parseRedditPage, visitRedditNode);
}

export function extractRedditFromHtml(html, pageUrl) {
  return extractSocialHtmlBase(html, pageUrl, parseRedditPage, extractRedditMedia, {
    onDocument({html: fullHtml, post, collector}) {
      const ogTitle = metaContent(fullHtml, 'og:title');
      const ogImage = metaContent(fullHtml, 'og:image');
      for (const m of fullHtml.matchAll(/\bpackaged-media-json\s*=\s*(["'])([\s\S]*?)\1/gi)) {
        try {
          const parsed = JSON.parse(unescapeHtmlEntities(m[2]));
          for (const item of extractRedditMedia(parsed, post.pageUrl)) {
            collector.add({
              ...item,
              title: ogTitle ? buildSocialTitle('reddit', post.id, ogTitle) : item.title,
              thumbnail: item.thumbnail || ogImage
            });
          }
        } catch {}
      }
    }
  });
}

export async function fetchRedditMedia(pageUrl, fetchText) {
  const post = parseRedditPage(pageUrl);
  if (!post) throw Error('Open a supported Reddit post containing a video');
  const jsonUrl = `https://www.reddit.com/comments/${encodeURIComponent(post.id)}.json?raw_json=1`;
  let jsonVideos = [];
  try {
    const text = await fetchText(jsonUrl, {Accept: 'application/json', Referer: 'https://www.reddit.com/'});
    jsonVideos = extractRedditMedia(text, post.pageUrl);
  } catch {}
  if (jsonVideos.some(v => !isRedditDashVideoOnly(v.videoUrl))) return jsonVideos;
  try {
    const html = await fetchText(post.pageUrl, {Referer: 'https://www.reddit.com/'});
    const htmlVideos = extractRedditFromHtml(html, post.pageUrl);
    if (htmlVideos.length) return htmlVideos;
  } catch {}
  if (jsonVideos.length) return jsonVideos;
  throw Error('No downloadable Reddit video is available. Open the post on Reddit, play the video, then refresh video detection.');
}

export const redditAdapter = defineSiteAdapter({
  id: 'reddit',
  label: 'Reddit',
  tier: 'managed',
  isSocial: true,
  viewportManaged: true,
  skipGenericExtraction: true,
  hosts: ['reddit.com', 'redd.it'],
  match: isRedditPage,
  parsePage: parseRedditPage,
  videoKey: url => parseRedditPage(url)?.key || '',
  validateMediaUrl: (url, opts) => validateSocialMediaUrl(url, 'reddit', opts),
  validateImageUrl: url => validateSocialImageUrl(url, 'reddit'),
  validateThumbnailUrl: url => validateSocialThumbnailUrl(url, 'reddit'),
  defaultHeaders: () => socialDefaultHeaders('reddit'),
  extractFromPayload: extractRedditMedia,
  extractFromHtml: extractRedditFromHtml,
  fetchRemote: (pageUrl, fetchText) => fetchRedditMedia(pageUrl, fetchText),
  expandPlaylist: (video, fetchText) => expandSocialHlsPlaylist(video, 'reddit', fetchText),
  parseProfileUrl: parseRedditProfileUrl,
  crawlProfile: crawlRedditProfile,
  mainScript: {
    id: 'main-reddit',
    entry: 'reddit/main.js',
    outFile: 'main/reddit.js',
    matches: ['https://*.reddit.com/*', 'https://redd.it/*'],
    runAt: 'document_start'
  }
});

export default redditAdapter;
