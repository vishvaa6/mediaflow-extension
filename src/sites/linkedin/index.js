// LinkedIn SiteAdapter (Voyager API, data-sources JSON, JSON-LD VideoObject, Profiles).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {matchesDomain, parseHttpUrl, safeDecodeURIComponent} from '../../core/url.js';
import {unescapeHtmlEntities} from '../../core/media-types.js';
import {metaContent} from '../../core/metadata.js';
import {defineSiteAdapter} from '../types.js';
import {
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

export function isLinkedInPage(value) {
  const url = parseHttpUrl(value);
  return Boolean(url && matchesDomain(url.hostname.toLowerCase(), 'linkedin.com'));
}

export function parseLinkedInPage(value) {
  const url = parseHttpUrl(value);
  if (!url || !isLinkedInPage(url.href)) return null;
  const decodedPath = safeDecodeURIComponent(url.pathname);
  const urnMatch = decodedPath.match(/^\/(?:embed\/)?feed\/update\/urn:li:(activity|ugcPost|share):(\d{8,25})\/?$/);
  if (urnMatch) {
    const [, urnType, id] = urnMatch;
    return {
      site: 'linkedin',
      id,
      code: id,
      urnType,
      index: 1,
      kind: 'post',
      pageUrl: `https://www.linkedin.com/feed/update/urn:li:${urnType}:${id}/`,
      key: `linkedin:${id}`
    };
  }
  const postMatch = decodedPath.match(/^\/posts\/[^/]*?-(?:(activity|ugcPost|share)-)?(\d{8,25})(?:-[^/]*)?\/?$/);
  if (postMatch) {
    const urnType = postMatch[1] || 'activity';
    const id = postMatch[2];
    return {
      site: 'linkedin',
      id,
      code: id,
      urnType,
      index: 1,
      kind: 'post',
      pageUrl: `https://www.linkedin.com/feed/update/urn:li:${urnType}:${id}/`,
      key: `linkedin:${id}`
    };
  }
  return null;
}

export function parseLinkedInProfileUrl(value) {
  const url = parseHttpUrl(value);
  if (!url || !isLinkedInPage(url.href)) return null;
  if (/\/(?:posts|feed)\//i.test(url.pathname)) return null;
  const match = url.pathname.match(/^\/(in|company)\/([A-Za-z0-9._%-]{2,100})(?:\/(?:videos|about|home))?\/?$/i);
  if (!match) return null;
  return {platform: 'linkedin', handle: safeDecodeURIComponent(match[2]), kind: match[1].toLowerCase(), url: url.href};
}

function extractLinkedInStreams(node, collector, title, thumb) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node.progressiveStreams)) {
    for (const stream of node.progressiveStreams.slice(0, 16)) {
      if (!stream || typeof stream !== 'object') continue;
      const locs = Array.isArray(stream.streamingLocations) ? stream.streamingLocations : [];
      const urls = locs.map(loc => loc?.url).filter(Boolean);
      if (typeof stream.url === 'string') urls.push(stream.url);
      const q = socialQualityFromDimensions(stream.width, stream.height, stream.mediaType || '');
      for (const rawUrl of urls) {
        collector.add({videoUrl: rawUrl, quality: q, format: 'mp4', title, thumbnail: thumb});
      }
    }
  }
  if (Array.isArray(node.adaptiveStreams)) {
    for (const stream of node.adaptiveStreams.slice(0, 8)) {
      if (!stream || typeof stream !== 'object') continue;
      if (stream.protocol && !/^hls$/i.test(String(stream.protocol))) continue;
      for (const pl of Array.isArray(stream.masterPlaylists) ? stream.masterPlaylists : []) {
        if (typeof pl?.url === 'string') {
          collector.add({videoUrl: pl.url, quality: 'Auto', format: 'm3u8', title, thumbnail: thumb});
        }
      }
    }
  }
}

function extractLinkedInDataSources(list, post, collector, title = '', thumb = '') {
  if (!Array.isArray(list)) return;
  const resolvedTitle = title || buildSocialTitle('linkedin', post.id, '');
  for (const item of list.slice(0, 16)) {
    if (!item || typeof item !== 'object' || typeof item.src !== 'string') continue;
    const bitrate = Number(item['data-bitrate'] || item.bitrate) || 0;
    let q = socialQualityFromDimensions(item.width, item.height, item.src);
    if (q === 'Auto' && bitrate > 0) {
      q = bitrate >= 3500000 ? 1080 : bitrate >= 1500000 ? 720 : bitrate >= 600000 ? 480 : 360;
    }
    collector.add({videoUrl: item.src, quality: q, format: socialFormatFromUrl(item.src, item.type), title: resolvedTitle, thumbnail: thumb});
  }
}

function collectLinkedInIncludedMedia(payload, post, collector) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.included)) return;
  const urnSuffix = `:${post.id}`;
  const targetUpdates = payload.included.filter(item => {
    if (!item || typeof item !== 'object') return false;
    return [item.urn, item.entityUrn, item.updateUrn, item.objectUrn, item.shareUrn]
      .some(v => typeof v === 'string' && v.endsWith(urnSuffix));
  });
  if (!targetUpdates.length) return;

  const referencedUrns = new Set();
  const pending = targetUpdates.map(value => ({value, depth: 0}));
  const seen = new WeakSet();
  let visited = 0;
  let title = buildSocialTitle('linkedin', post.id, '');
  while (pending.length && visited++ < 2000) {
    const {value, depth} = pending.pop();
    if (!value || typeof value !== 'object' || depth > 12 || seen.has(value)) continue;
    seen.add(value);
    if (typeof value.commentary?.text?.text === 'string') {
      title = buildSocialTitle('linkedin', post.id, value.commentary.text.text);
    }
    for (const child of Object.values(value)) {
      if (typeof child === 'string' && child.startsWith('urn:li:')) referencedUrns.add(child);
      else if (child && typeof child === 'object') pending.push({value: child, depth: depth + 1});
    }
  }
  for (const item of payload.included) {
    if (!item || typeof item !== 'object') continue;
    if (
      referencedUrns.has(item.entityUrn) ||
      referencedUrns.has(item.media) ||
      referencedUrns.has(item.urn) ||
      (typeof item.entityUrn === 'string' && item.entityUrn.endsWith(urnSuffix))
    ) {
      const thumb = typeof item.thumbnail === 'string' ? item.thumbnail : '';
      extractLinkedInStreams(item, collector, title, thumb);
    }
  }
}

function visitLinkedInNode(obj, post, collector, isRoot) {
  if (isRoot && Array.isArray(obj) && obj.some(item => item && typeof item.src === 'string')) {
    extractLinkedInDataSources(obj, post, collector);
    return;
  }
  if (obj['@type'] === 'VideoObject' && typeof obj.contentUrl === 'string') {
    const urlStr = typeof obj.url === 'string' ? obj.url : '';
    const parsed = urlStr ? parseLinkedInPage(urlStr) : null;
    if (!parsed || parsed.id === post.id) {
      const title = buildSocialTitle('linkedin', post.id, obj.name || obj.description || '');
      const thumb = Array.isArray(obj.thumbnailUrl) ? obj.thumbnailUrl[0] : (obj.thumbnailUrl || '');
      collector.add({videoUrl: obj.contentUrl, quality: socialQualityFromDimensions(obj.width, obj.height, obj.contentUrl), format: socialFormatFromUrl(obj.contentUrl), title, thumbnail: thumb});
    }
    return;
  }
  if (Array.isArray(obj.included)) collectLinkedInIncludedMedia(obj, post, collector);

  const urns = [obj.urn, obj.entityUrn, obj.updateUrn, obj.objectUrn, obj.shareUrn, obj.id]
    .filter(v => v != null)
    .map(String);
  if (!urns.some(u => u === post.id || u.endsWith(`:${post.id}`))) return;

  const title = buildSocialTitle('linkedin', post.id, obj.commentary?.text?.text || obj.name || obj.description || obj.title || '');
  const thumb = (typeof obj.thumbnailUrl === 'string' ? obj.thumbnailUrl : '') || (typeof obj.poster === 'string' ? obj.poster : '') || '';
  extractLinkedInStreams(obj, collector, title, thumb);
  if (obj.videoPlayMetadata) extractLinkedInStreams(obj.videoPlayMetadata, collector, title, thumb);
  if (Array.isArray(obj.dataSources)) extractLinkedInDataSources(obj.dataSources, post, collector, title, thumb);
}

export function extractLinkedInMedia(payload, pageUrl) {
  const post = parseLinkedInPage(pageUrl);
  if (!post) return [];
  return walkSocialPayload(payload, post, parseLinkedInPage, visitLinkedInNode, {allowArrayRoot: true});
}

export function extractLinkedInFromHtml(html, pageUrl) {
  return extractSocialHtmlBase(html, pageUrl, parseLinkedInPage, extractLinkedInMedia, {
    onDocument({html: fullHtml, post, collector}) {
      const ogTitle = metaContent(fullHtml, 'og:title');
      const ogImage = metaContent(fullHtml, 'og:image');
      for (const m of fullHtml.matchAll(/\bdata-sources\s*=\s*(["'])([\s\S]*?)\1/gi)) {
        try {
          const parsed = JSON.parse(unescapeHtmlEntities(m[2]));
          for (const item of extractLinkedInMedia(parsed, post.pageUrl)) {
            collector.add({
              ...item,
              title: ogTitle ? buildSocialTitle('linkedin', post.id, ogTitle) : item.title,
              thumbnail: item.thumbnail || ogImage
            });
          }
        } catch {}
      }
    }
  });
}

export async function fetchLinkedInMedia(pageUrl, fetchText) {
  const post = parseLinkedInPage(pageUrl);
  if (!post) throw Error('Open a supported LinkedIn post containing a video');
  let text = '';
  try {
    text = await fetchText(post.pageUrl, {Referer: 'https://www.linkedin.com/'});
  } catch {
    throw Error('No downloadable LinkedIn video is available. Open the post on LinkedIn, play the video, then refresh video detection.');
  }
  const fromHtml = extractLinkedInFromHtml(text, post.pageUrl);
  if (fromHtml.length) return fromHtml;
  const fromJson = extractLinkedInMedia(text, post.pageUrl);
  if (fromJson.length) return fromJson;
  throw Error('No downloadable LinkedIn video is available. Open the post on LinkedIn, play the video, then refresh video detection.');
}

export const linkedinAdapter = defineSiteAdapter({
  id: 'linkedin',
  label: 'LinkedIn',
  tier: 'managed',
  isSocial: true,
  viewportManaged: true,
  skipGenericExtraction: true,
  hosts: ['linkedin.com'],
  match: isLinkedInPage,
  parsePage: parseLinkedInPage,
  videoKey: url => parseLinkedInPage(url)?.key || '',
  validateMediaUrl: (url, opts) => validateSocialMediaUrl(url, 'linkedin', opts),
  validateImageUrl: url => validateSocialImageUrl(url, 'linkedin'),
  validateThumbnailUrl: url => validateSocialThumbnailUrl(url, 'linkedin'),
  defaultHeaders: () => socialDefaultHeaders('linkedin'),
  extractFromPayload: extractLinkedInMedia,
  extractFromHtml: extractLinkedInFromHtml,
  fetchRemote: (pageUrl, fetchText) => fetchLinkedInMedia(pageUrl, fetchText),
  expandPlaylist: (video, fetchText) => expandSocialHlsPlaylist(video, 'linkedin', fetchText),
  parseProfileUrl: parseLinkedInProfileUrl,
  mainScript: {
    id: 'main-linkedin',
    entry: 'linkedin/main.js',
    outFile: 'main/linkedin.js',
    matches: ['https://*.linkedin.com/*'],
    runAt: 'document_start'
  }
});

export default linkedinAdapter;
