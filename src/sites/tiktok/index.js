// TikTok SiteAdapter (Videos, Stories, Short links, Embeds, Profiles).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {matchesDomain, parseHttpUrl} from '../../core/url.js';
import {defineSiteAdapter} from '../types.js';
import {
  validateSocialMediaUrl,
  validateSocialImageUrl,
  validateSocialThumbnailUrl,
  normalizeStoryImageFormat,
  socialDefaultHeaders,
  socialFormatFromUrl,
  socialQualityFromDimensions,
  buildSocialTitle,
  walkSocialPayload,
  extractSocialHtmlBase,
  expandSocialHlsPlaylist
} from '../_engines/social-base.js';

export function isTikTokPage(value) {
  const url = parseHttpUrl(value);
  return Boolean(url && matchesDomain(url.hostname.toLowerCase(), 'tiktok.com'));
}

export function parseTikTokPage(value) {
  const url = parseHttpUrl(value);
  if (!url || !isTikTokPage(url.href)) return null;
  const host = url.hostname.toLowerCase();
  const path = url.pathname;

  if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') {
    const short = path.match(/^\/([A-Za-z0-9_-]{4,64})\/?$/);
    if (!short) return null;
    return {
      site: 'tiktok',
      id: short[1],
      code: short[1],
      index: 1,
      kind: 'short',
      pageUrl: `https://www.tiktok.com/t/${short[1]}/`,
      key: `tiktok:short:${short[1]}`
    };
  }
  const userStory = path.match(/^\/@([A-Za-z0-9._-]+)\/story\/(\d{5,25})\/?$/);
  if (userStory) {
    const [, user, id] = userStory;
    return {
      site: 'tiktok',
      id,
      code: id,
      user,
      index: 1,
      kind: 'story',
      pageUrl: `https://www.tiktok.com/@${user}/story/${id}`,
      key: `tiktok:${id}`
    };
  }
  const directStory = path.match(/^\/story\/(\d{5,25})\/?$/);
  if (directStory) {
    const id = directStory[1];
    return {
      site: 'tiktok',
      id,
      code: id,
      index: 1,
      kind: 'story',
      pageUrl: `https://www.tiktok.com/story/${id}`,
      key: `tiktok:${id}`
    };
  }
  const userVideo = path.match(/^\/@([A-Za-z0-9._-]+)\/video\/(\d{5,25})\/?$/);
  if (userVideo) {
    const [, user, id] = userVideo;
    return {
      site: 'tiktok',
      id,
      code: id,
      user,
      index: 1,
      kind: 'video',
      pageUrl: `https://www.tiktok.com/@${user}/video/${id}`,
      key: `tiktok:${id}`
    };
  }
  const directVideo = path.match(/^\/(?:v|embed(?:\/v2)?)\/(\d{5,25})(?:\.html)?\/?$/);
  if (directVideo) {
    const id = directVideo[1];
    return {
      site: 'tiktok',
      id,
      code: id,
      index: 1,
      kind: 'video',
      pageUrl: `https://www.tiktok.com/v/${id}`,
      key: `tiktok:${id}`
    };
  }
  const short = path.match(/^\/t\/([A-Za-z0-9_-]{4,64})\/?$/);
  if (short) {
    return {
      site: 'tiktok',
      id: short[1],
      code: short[1],
      index: 1,
      kind: 'short',
      pageUrl: `https://www.tiktok.com/t/${short[1]}/`,
      key: `tiktok:short:${short[1]}`
    };
  }
  return null;
}

export function parseTikTokProfileUrl(value) {
  const url = parseHttpUrl(value);
  if (!url || !isTikTokPage(url.href)) return null;
  if (/\/(?:video|photo|story)\//i.test(url.pathname)) return null;
  const match = url.pathname.match(/^\/@([A-Za-z0-9._-]{1,64})(?:\/(?:reposts|liked|favorites))?\/?$/i);
  if (!match) return null;
  return {platform: 'tiktok', handle: match[1], kind: 'user', url: url.href};
}

export function firstTikTokMediaUrl(value) {
  if (typeof value === 'string') return validateSocialMediaUrl(value, 'tiktok');
  const list = Array.isArray(value)
    ? value
    : Array.isArray(value?.urlList)
      ? value.urlList
      : Array.isArray(value?.UrlList)
        ? value.UrlList
        : Array.isArray(value?.url_list)
          ? value.url_list
          : [];
  for (const item of list) {
    const valid = validateSocialMediaUrl(item, 'tiktok');
    if (valid) return valid;
  }
  return '';
}

export function firstTikTokImageUrl(value) {
  if (typeof value === 'string') return validateSocialImageUrl(value, 'tiktok');
  const list = Array.isArray(value)
    ? value
    : Array.isArray(value?.urlList)
      ? value.urlList
      : Array.isArray(value?.UrlList)
        ? value.UrlList
        : Array.isArray(value?.url_list)
          ? value.url_list
          : [];
  for (const item of list) {
    const valid = validateSocialImageUrl(item, 'tiktok');
    if (valid) return valid;
  }
  return '';
}

function visitTikTokNode(obj, post, collector) {
  const id = String(obj.id || obj.aweme_id || obj.itemId || '');
  let matched = Boolean(id && id === post.id);
  if (!matched && post.kind === 'short' && typeof obj.share_url === 'string') {
    matched = parseTikTokPage(obj.share_url)?.key === post.key;
  }
  if (!matched) return;
  const video = obj.video && typeof obj.video === 'object' ? obj.video : null;
  const isStoryItem = Boolean(
    post.kind === 'story' || obj.isStory || obj.is_story || obj.story_ttl || Number(obj.aweme_type) === 40 || Number(obj.awemeType) === 40
  );
  if (!video && !isStoryItem) return;

  const title = buildSocialTitle('tiktok', id || post.id, obj.desc || obj.title || '');
  const thumb = video
    ? (
      (typeof video.originCover === 'string' ? video.originCover : video.originCover?.url_list?.[0]) ||
      (typeof video.cover === 'string' ? video.cover : video.cover?.url_list?.[0]) ||
      (typeof video.dynamicCover === 'string' ? video.dynamicCover : '') ||
      ''
    )
    : '';
  const author = String(obj.author?.uniqueId || obj.author?.unique_id || (typeof obj.author === 'string' ? obj.author : '') || '').replace(/[^A-Za-z0-9._-]/g, '');

  let videoCount = 0;
  if (video) {
    const baseQuality = socialQualityFromDimensions(video.width, video.height, video.ratio || '');
    const bitrates = Array.isArray(video.bitrateInfo)
      ? video.bitrateInfo
      : Array.isArray(video.bit_rate)
        ? video.bit_rate
        : [];
    for (const entry of bitrates.slice(0, 16)) {
      if (!entry || typeof entry !== 'object') continue;
      const playAddr = entry.PlayAddr || entry.play_addr;
      const validUrl = firstTikTokMediaUrl(playAddr);
      if (!validUrl) continue;
      const q = socialQualityFromDimensions(
        playAddr?.Width || playAddr?.width || video.width,
        playAddr?.Height || playAddr?.height || video.height,
        entry.GearName || entry.gear_name || ''
      );
      if (collector.add({videoUrl: validUrl, quality: q !== 'Auto' ? q : baseQuality, format: socialFormatFromUrl(validUrl), title, thumbnail: thumb, user: author})) {
        videoCount++;
      }
    }
    for (const field of [video.playAddr, video.play_addr, video.PlayAddrStruct, video.play_addr_struct, video.downloadAddr, video.download_addr, video.PlayAddrHls, video.play_addr_hls, video.hls_url]) {
      const validUrl = firstTikTokMediaUrl(field);
      if (!validUrl) continue;
      const hlsHint = field === video.PlayAddrHls || field === video.play_addr_hls || field === video.hls_url ? 'm3u8' : '';
      if (collector.add({videoUrl: validUrl, quality: baseQuality, format: socialFormatFromUrl(validUrl, hlsHint), title, thumbnail: thumb, user: author})) {
        videoCount++;
      }
    }
  }

  if (!videoCount && post.kind === 'story') {
    const images = Array.isArray(obj.imagePost?.images)
      ? obj.imagePost.images
      : Array.isArray(obj.image_post_info?.images)
        ? obj.image_post_info.images
        : [];
    for (const img of images.slice(0, 16)) {
      if (!img || typeof img !== 'object') continue;
      const validImg =
        firstTikTokImageUrl(img.imageURL) ||
        firstTikTokImageUrl(img.display_image) ||
        firstTikTokImageUrl(img.owner_watermark_image) ||
        firstTikTokImageUrl(img.url_list);
      if (!validImg) continue;
      const q = socialQualityFromDimensions(img.imageWidth || img.width, img.imageHeight || img.height);
      collector.add({
        videoUrl: validImg,
        quality: q !== 'Auto' ? q : 'Photo',
        format: normalizeStoryImageFormat('', validImg),
        mediaKind: 'image',
        title,
        thumbnail: thumb || validImg,
        user: author
      });
    }
  }
}

export function extractTikTokMedia(payload, pageUrl) {
  const post = parseTikTokPage(pageUrl);
  if (!post) return [];
  return walkSocialPayload(payload, post, parseTikTokPage, visitTikTokNode);
}

export function extractTikTokFromHtml(html, pageUrl) {
  return extractSocialHtmlBase(html, pageUrl, parseTikTokPage, extractTikTokMedia);
}

export async function fetchTikTokMedia(pageUrl, fetchText) {
  const post = parseTikTokPage(pageUrl);
  if (!post) throw Error('Open a supported TikTok post containing a video');
  const targetUrl = post.kind === 'short' ? pageUrl : post.pageUrl;
  let text = '';
  try {
    text = await fetchText(targetUrl, {Referer: 'https://www.tiktok.com/'});
  } catch {
    throw Error('No downloadable TikTok video is available. Open the post on TikTok, play the video, then refresh video detection.');
  }
  const fromHtml = extractTikTokFromHtml(text, post.pageUrl);
  if (fromHtml.length) return fromHtml;
  const fromJson = extractTikTokMedia(text, post.pageUrl);
  if (fromJson.length) return fromJson;
  throw Error('No downloadable TikTok video is available. Open the post on TikTok, play the video, then refresh video detection.');
}

export const tiktokAdapter = defineSiteAdapter({
  id: 'tiktok',
  label: 'TikTok',
  tier: 'managed',
  isSocial: true,
  viewportManaged: true,
  skipGenericExtraction: true,
  hosts: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'],
  match: isTikTokPage,
  parsePage: parseTikTokPage,
  videoKey: url => parseTikTokPage(url)?.key || '',
  validateMediaUrl: (url, opts) => validateSocialMediaUrl(url, 'tiktok', opts),
  validateImageUrl: url => validateSocialImageUrl(url, 'tiktok'),
  validateThumbnailUrl: url => validateSocialThumbnailUrl(url, 'tiktok'),
  defaultHeaders: () => socialDefaultHeaders('tiktok'),
  extractFromPayload: extractTikTokMedia,
  extractFromHtml: extractTikTokFromHtml,
  fetchRemote: (pageUrl, fetchText) => fetchTikTokMedia(pageUrl, fetchText),
  expandPlaylist: (video, fetchText) => expandSocialHlsPlaylist(video, 'tiktok', fetchText),
  parseProfileUrl: parseTikTokProfileUrl,
  mainScript: {
    id: 'main-tiktok',
    entry: 'tiktok/main.js',
    outFile: 'main/tiktok.js',
    matches: ['https://*.tiktok.com/*'],
    runAt: 'document_start'
  }
});

export default tiktokAdapter;
