// Shared social platform engine: CDN rules, Meta EFG decoder, payload walker,
// story/carousel helpers, HTML SSR extraction helper, HLS expansion, profile item
// normalizer, and reusable MAIN-world observer factory.
// Zero chrome.* globals; DOM is only touched when explicitly invoked by MAIN or viewport callers.
import {matchesDomain, parseHttpUrl} from '../../core/url.js';
import {
  unescapeHtmlEntities,
  isStoryImageFormat,
  isSocialImageFormat,
  ALL_SOCIAL_IMAGE_FORMATS
} from '../../core/media-types.js';
import {expandHlsChoices} from '../../core/hls-playlist.js';
import {metaContent, canonicalUrlFromHtml} from '../../core/metadata.js';

export {isStoryImageFormat, isSocialImageFormat, ALL_SOCIAL_IMAGE_FORMATS};

export const SOCIAL_PLATFORMS = Object.freeze([
  'instagram',
  'facebook',
  'threads',
  'tiktok',
  'reddit',
  'bsky',
  'pinterest',
  'linkedin'
]);

export const SOCIAL_PLATFORM_LABELS = Object.freeze({
  instagram: 'Instagram',
  facebook: 'Facebook',
  threads: 'Threads',
  tiktok: 'TikTok',
  reddit: 'Reddit',
  bsky: 'Bluesky',
  pinterest: 'Pinterest',
  linkedin: 'LinkedIn',
  x: 'X',
  missav: 'MissAV'
});

export const SOCIAL_PLATFORM_ORIGINS = Object.freeze({
  instagram: 'https://www.instagram.com',
  facebook: 'https://www.facebook.com',
  threads: 'https://www.threads.net',
  tiktok: 'https://www.tiktok.com',
  reddit: 'https://www.reddit.com',
  bsky: 'https://bsky.app',
  pinterest: 'https://www.pinterest.com',
  linkedin: 'https://www.linkedin.com'
});

export const PINTEREST_HOST_RE = /^(?:[a-z0-9-]+\.)*pinterest\.(?:com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2})$/i;
export const TIKTOK_VIDEO_HOST_RE = /^(?:v\d+[a-z0-9-]*|pull-[a-z0-9-]+)(?:\.[a-z0-9]{2,8})?\.tiktok\.com$/i;
export const BLOCKED_MEDIA_EXT_RE = /\.(?:ts|m4s|mpd|m4a|mp3|aac|ogg|opus|wav|flac|jpe?g|png|webp|avif|gif|svg|ico|vtt|srt|css|js|mjs|html|htm|json|xml|txt|woff2?|ttf|otf)$/i;
export const BLOCKED_IMAGE_EXT_RE = /\.(?:svg|html?|xhtml|xml|js|mjs|cjs|css|json|txt|ico|vtt|srt|mp4|webm|m3u8|mpd|ts|m4s|m4a|mp3|aac|ogg|opus|wav|flac|woff2?|ttf|otf|pdf|zip)$/i;
export const AUDIO_ONLY_PATH_RE = /(?:^|[/_.-])(?:dash_?audio|cmaf_?audio|audio_?only|audio_?\d+k?)(?:[/_.-]|$)|(?:^|\/)audio(?:\/|$)/i;
export const REDDIT_DASH_VIDEO_ONLY_RE = /^\/[^/]+\/(?:DASH|CMAF)_\d+\.mp4$/i;
export const PROFILE_IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|avif|gif|bmp)(?:[?#]|$)/i;

export const MAX_SOCIAL_VISITED = 50000;
export const MAX_SOCIAL_DEPTH = 32;
export const MAX_SOCIAL_PAYLOAD_TEXT = 16 * 1024 * 1024;
export const MAX_SOCIAL_JSON_OBJECTS = 512;

export const SKIPPED_BOILERPLATE_KEYS = new Set([
  'rsrcMap',
  'compMap',
  'allResources',
  'ixData',
  'gkxData',
  'qexData',
  'metaconfig',
  'bootloadable',
  'translations',
  'spritedImages'
]);

export const MEDIA_CDN_RULES = Object.freeze({
  instagram: Object.freeze({suffixes: ['cdninstagram.com', 'fbcdn.net'], exact: []}),
  facebook: Object.freeze({suffixes: ['fbcdn.net'], exact: []}),
  threads: Object.freeze({suffixes: ['cdninstagram.com', 'fbcdn.net'], exact: []}),
  tiktok: Object.freeze({
    suffixes: [
      'tiktokcdn.com',
      'tiktokcdn-us.com',
      'tiktokcdn-eu.com',
      'tiktokcdn-in.com',
      'tiktokv.com',
      'tiktokv.us',
      'tiktokv.eu',
      'tiktokw.us',
      'tiktokw.eu',
      'byteoversea.com',
      'ibytedtos.com',
      'muscdn.com'
    ],
    exact: []
  }),
  reddit: Object.freeze({suffixes: [], exact: ['packaged-media.redd.it', 'v.redd.it']}),
  bsky: Object.freeze({suffixes: [], exact: ['video.bsky.app', 'video.cdn.bsky.app']}),
  pinterest: Object.freeze({suffixes: ['pinimg.com'], exact: []}),
  linkedin: Object.freeze({suffixes: [], exact: ['dms.licdn.com', 'media.licdn.com']})
});

export const THUMBNAIL_CDN_RULES = Object.freeze({
  instagram: Object.freeze({suffixes: ['cdninstagram.com', 'fbcdn.net'], exact: []}),
  facebook: Object.freeze({suffixes: ['fbcdn.net', 'fbsbx.com'], exact: []}),
  threads: Object.freeze({suffixes: ['cdninstagram.com', 'fbcdn.net'], exact: []}),
  tiktok: MEDIA_CDN_RULES.tiktok,
  reddit: Object.freeze({
    suffixes: ['redditmedia.com', 'redditstatic.com'],
    exact: ['i.redd.it', 'preview.redd.it', 'external-preview.redd.it', 'packaged-media.redd.it', 'v.redd.it']
  }),
  bsky: Object.freeze({suffixes: [], exact: ['video.bsky.app', 'video.cdn.bsky.app', 'cdn.bsky.app']}),
  pinterest: Object.freeze({suffixes: ['pinimg.com'], exact: []}),
  linkedin: Object.freeze({suffixes: [], exact: ['media.licdn.com', 'dms.licdn.com', 'static.licdn.com']})
});

export function matchesHostRule(host, rule, site = '') {
  if (!rule || !host) return false;
  if (rule.exact.includes(host)) return true;
  if (rule.suffixes.some(domain => matchesDomain(host, domain))) return true;
  if ((site === 'tiktok' || rule === MEDIA_CDN_RULES.tiktok) && TIKTOK_VIDEO_HOST_RE.test(host)) return true;
  return false;
}

export function metaEfgTag(url) {
  const raw = url.searchParams.get('efg');
  if (!raw || raw.length > 2048) return '';
  try {
    const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const decoded = atob(padded);
    const parsed = JSON.parse(decoded);
    return String(parsed?.vencode_tag || parsed?.encode_tag || '');
  } catch {
    return '';
  }
}

export function isAudioOnlyMetaEfg(url) {
  const tag = metaEfgTag(url);
  return /audio/i.test(tag) && !/(?:video|avc|hevc|vp9|h264|h265)/i.test(tag);
}

export function isVideoMetaEfg(url) {
  const tag = metaEfgTag(url);
  return /(?:xpv_progressive|sve_(?:hd|sd)|video|avc|hevc|vp9|h264|h265)/i.test(tag);
}

export function isAudioOnlyMediaUrl(url) {
  if (AUDIO_ONLY_PATH_RE.test(url.pathname)) return true;
  const mime = String(url.searchParams.get('mime_type') || url.searchParams.get('mimetype') || url.searchParams.get('type') || '');
  if (/^audio(?:[/_-]|$)/i.test(mime)) return true;
  if (url.searchParams.get('is_audio') === '1' || /^(?:1|true)$/i.test(url.searchParams.get('audio_only') || '')) return true;
  if (isAudioOnlyMetaEfg(url)) return true;
  return false;
}

export function normalizeStoryImageFormat(format = '', url = '') {
  const fmt = String(format || '').toLowerCase().trim();
  if (fmt === 'webp') return 'webp';
  if (fmt === 'png') return 'png';
  if (fmt === 'jpg' || fmt === 'jpeg') return 'jpg';
  const u = String(url || '');
  if (/\.webp(?:[?#]|$)/i.test(u) || /[?&](?:format|fm|f)=webp\b/i.test(u) || /~tplv-[^/?#]*\.webp/i.test(u)) return 'webp';
  if (/\.png(?:[?#]|$)/i.test(u) || /[?&](?:format|fm|f)=png\b/i.test(u) || /~tplv-[^/?#]*\.png/i.test(u)) return 'png';
  return 'jpg';
}

export function validateSocialMediaUrl(value, site, {allowAudio = false} = {}) {
  if (typeof value !== 'string' || !value.trim()) return '';
  let url;
  try {
    url = new URL(value.trim().replace(/&amp;/gi, '&'));
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  if (!url.pathname || url.pathname === '/') return '';

  const host = url.hostname.toLowerCase();
  if (site) {
    const rule = MEDIA_CDN_RULES[site];
    if (!rule || !matchesHostRule(host, rule, site)) return '';
  } else {
    const matched = SOCIAL_PLATFORMS.some(platform => matchesHostRule(host, MEDIA_CDN_RULES[platform], platform));
    if (!matched) return '';
  }

  if (url.searchParams.has('bytestart') || url.searchParams.has('byteend') || /[?&](?:bytestart|byteend)=/i.test(url.search)) {
    return '';
  }
  if (BLOCKED_MEDIA_EXT_RE.test(url.pathname)) return '';
  if (!allowAudio && isAudioOnlyMediaUrl(url)) return '';

  const mime = String(url.searchParams.get('mime_type') || url.searchParams.get('mimetype') || url.searchParams.get('type') || '');
  if (/^image(?:[/_-]|$)/i.test(mime)) return '';

  const isVideoOrHlsMime = /^(?:video|application[_/-](?:vnd\.apple\.|x-)?mpegurl)/i.test(mime);
  const isTikTok = site === 'tiktok' || (!site && matchesHostRule(host, MEDIA_CDN_RULES.tiktok, 'tiktok'));
  const isLinkedIn = site === 'linkedin' || (!site && matchesHostRule(host, MEDIA_CDN_RULES.linkedin, 'linkedin'));
  const isMeta = site === 'instagram' || site === 'facebook' || site === 'threads' ||
    (!site && (matchesHostRule(host, MEDIA_CDN_RULES.instagram) || matchesHostRule(host, MEDIA_CDN_RULES.facebook)));

  if (isLinkedIn) {
    if (/\/dms\/image\//i.test(url.pathname)) return '';
    if (!/\.(?:mp4|m3u8)$/i.test(url.pathname) && !/\/(?:playlist\/vid|dms\/video|video)\b|mp4-\d+p/i.test(url.pathname)) return '';
  } else if (isTikTok) {
    if (/~tplv-/i.test(url.pathname)) return '';
    if (!/\.(?:mp4|m3u8)$/i.test(url.pathname) && !/\/(?:video|aweme)\b/i.test(url.pathname) && !isVideoOrHlsMime) return '';
  } else if (isMeta) {
    if (!/\.(?:mp4|m3u8)$/i.test(url.pathname) && !isVideoOrHlsMime && !isVideoMetaEfg(url)) return '';
  } else if (!/\.(?:mp4|m3u8)$/i.test(url.pathname)) {
    return '';
  }

  return url.href;
}

export function validateSocialImageUrl(value, site) {
  if (typeof value !== 'string' || !value.trim()) return '';
  let url;
  try {
    url = new URL(value.trim().replace(/&amp;/gi, '&'));
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  if (!url.pathname || url.pathname === '/') return '';
  const host = url.hostname.toLowerCase();
  if (site) {
    const rule = THUMBNAIL_CDN_RULES[site];
    if (!rule || !matchesHostRule(host, rule, site)) return '';
  } else {
    const matched = SOCIAL_PLATFORMS.some(platform => matchesHostRule(host, THUMBNAIL_CDN_RULES[platform], platform));
    if (!matched) return '';
  }
  if (BLOCKED_IMAGE_EXT_RE.test(url.pathname)) return '';
  if (isAudioOnlyMediaUrl(url)) return '';
  const mime = String(url.searchParams.get('mime_type') || url.searchParams.get('mimetype') || url.searchParams.get('type') || '');
  if (/^(?:audio|video|text|application)(?:[/_-]|$)/i.test(mime) || /svg/i.test(mime)) return '';
  const fmtParam = String(url.searchParams.get('format') || url.searchParams.get('fm') || '');
  if (/^(?:svg|html?|xml|js|css|mp4|webm|m3u8)$/i.test(fmtParam)) return '';
  return url.href;
}

export function validateSocialThumbnailUrl(value, site) {
  if (typeof value !== 'string' || !value.trim()) return '';
  let url;
  try {
    url = new URL(value.trim().replace(/&amp;/gi, '&'));
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  const host = url.hostname.toLowerCase();
  if (site) {
    const rule = THUMBNAIL_CDN_RULES[site];
    if (!rule || !matchesHostRule(host, rule, site)) return '';
  } else {
    const matched = SOCIAL_PLATFORMS.some(platform => matchesHostRule(host, THUMBNAIL_CDN_RULES[platform], platform));
    if (!matched) return '';
  }
  return url.href;
}

export function parseCarouselIndex(url, fallback = 1) {
  const raw = url.searchParams.get('img_index') ?? url.searchParams.get('media_index');
  if (raw == null || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num >= 1 && num <= 10 ? num : null;
}

export function parseSocialPayloadText(text, maxBytes = MAX_SOCIAL_PAYLOAD_TEXT) {
  if (typeof text !== 'string' || !text.trim() || text.length > maxBytes) return [];
  const stripPrefix = value => value
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/^for\s*\(\s*;\s*;\s*\)\s*;\s*/, '')
    .replace(/^\)\]\}'\s*/, '');

  const cleaned = stripPrefix(text);
  if (!cleaned) return [];
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object') return [parsed];
    return [];
  } catch {}

  const objects = [];
  for (const rawLine of cleaned.split(/\r?\n/)) {
    if (objects.length >= MAX_SOCIAL_JSON_OBJECTS) break;
    const line = stripPrefix(rawLine);
    if (!line || (line[0] !== '{' && line[0] !== '[')) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') objects.push(parsed);
    } catch {}
  }
  if (objects.length) return objects;

  let start = -1, depth = 0, inString = false, escaped = false;
  for (let i = 0; i < cleaned.length && objects.length < MAX_SOCIAL_JSON_OBJECTS; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{' || ch === '[') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' || ch === ']') {
      if (depth > 0 && --depth === 0 && start >= 0) {
        try {
          const parsed = JSON.parse(cleaned.slice(start, i + 1));
          if (parsed && typeof parsed === 'object') objects.push(parsed);
        } catch {}
        start = -1;
      }
    }
  }
  return objects;
}

export function socialDefaultHeaders(site) {
  const origin = SOCIAL_PLATFORM_ORIGINS[site];
  return origin ? {Origin: origin, Referer: origin + '/'} : {};
}

export function cleanSocialText(value, limit = 160) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

export function socialFormatFromUrl(url, hint = '') {
  if (/m3u8|hls|mpegurl/i.test(String(hint || '')) || /\.m3u8(?:[?#]|$)/i.test(url) || /[?&](?:mime_type|mimetype|type)=[^&]*mpegurl/i.test(String(url || ''))) return 'm3u8';
  if (/webm/i.test(String(hint || '')) || /\.webm(?:[?#]|$)/i.test(url)) return 'webm';
  return 'mp4';
}

export function socialQualityFromDimensions(width, height, hint = '') {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w > 0 && h > 0) return Math.min(w, h);
  if (h > 0) return h;
  if (w > 0) return w;
  const text = String(hint || '');
  const pMatch = text.match(/(?:^|[^0-9])(2160|1440|1080|720|540|480|360|240|144)p?(?:[^0-9]|$)/i);
  if (pMatch) return Number(pMatch[1]);
  if (/\b(?:4k|uhd)\b/i.test(text)) return 2160;
  if (/\bfhd\b/i.test(text)) return 1080;
  if (/\bhd\b/i.test(text)) return 720;
  if (/\bsd\b/i.test(text)) return 360;
  return 'Auto';
}

export function socialQualityFromUrl(videoUrl) {
  try {
    const {pathname} = new URL(videoUrl);
    const dims = pathname.match(/\/(\d{3,4})x(\d{3,4})\//);
    if (dims) return Math.min(Number(dims[1]), Number(dims[2]));
    const res = pathname.match(/(?:^|[/_.-])(?:res_?|mp4-|v_?)?(2160|1440|1080|720|540|480|360|240|144)p?(?:[/_.-]|$)/i);
    if (res) return Number(res[1]);
  } catch {}
  return 'Auto';
}

export function buildSocialTitle(site, idOrCode, rawTitle, slideSuffix = '') {
  const label = SOCIAL_PLATFORM_LABELS[site] || site;
  const caption = cleanSocialText(rawTitle, 160) || 'Video';
  return `${label} ${idOrCode} - ${caption}${slideSuffix}`;
}

export function isRedditDashVideoOnly(videoUrl) {
  try {
    const parsed = new URL(videoUrl);
    return parsed.hostname.toLowerCase() === 'v.redd.it' && REDDIT_DASH_VIDEO_ONLY_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function decodeJsonStringLiteral(raw) {
  try {
    return JSON.parse('"' + raw + '"');
  } catch {
    return raw.replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
  }
}

export function extractMuxedDashVariants(xml, site) {
  if (typeof xml !== 'string' || xml.length < 40 || xml.length > 512 * 1024 || !xml.includes('<BaseURL')) return [];
  const out = [];
  const videoCodecRe = /(?:avc1|hvc1|hev1|vp09|vp9|av01)/i;
  const audioCodecRe = /(?:mp4a|opus|mp3|aac|vorbis)/i;
  for (const m of xml.matchAll(/<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi)) {
    const attrs = m[1] || '';
    const body = m[2] || '';
    const codecs = attrs.match(/\bcodecs\s*=\s*["']([^"']+)["']/i)?.[1] || '';
    if (!videoCodecRe.test(codecs) || !audioCodecRe.test(codecs)) continue;
    const baseMatch = body.match(/<BaseURL[^>]*>([^<]+)<\/BaseURL>/i);
    if (!baseMatch) continue;
    const videoUrl = validateSocialMediaUrl(unescapeHtmlEntities(baseMatch[1].trim()), site);
    if (!videoUrl) continue;
    const width = Number(attrs.match(/\bwidth\s*=\s*["'](\d+)["']/i)?.[1]) || 0;
    const height = Number(attrs.match(/\bheight\s*=\s*["'](\d+)["']/i)?.[1]) || 0;
    out.push({videoUrl, quality: socialQualityFromDimensions(width, height), format: socialFormatFromUrl(videoUrl)});
    if (out.length >= 12) break;
  }
  return out;
}

export function createSocialCollector(post, parsePageFn) {
  const found = new Map();
  const headers = socialDefaultHeaders(post.site);
  return {
    add({videoUrl, quality, format, title, thumbnail, pageUrl, mediaKind, bucketId, user, slideIndex, slideCount}) {
      const isImage = mediaKind === 'image' || isStoryImageFormat(format);
      const targetPageUrl = pageUrl || post.pageUrl;
      const targetPost = targetPageUrl === post.pageUrl ? post : (parsePageFn?.(targetPageUrl) || post);
      let validUrl = '';
      let resolvedFormat = '';
      let resolvedQuality = 'Auto';

      if (isImage) {
        if (post.kind !== 'story' && targetPost.kind !== 'story') return false;
        validUrl = validateSocialImageUrl(videoUrl, post.site);
        if (!validUrl) return false;
        resolvedFormat = normalizeStoryImageFormat(format, validUrl);
        resolvedQuality = (typeof quality === 'number' && quality > 0)
          ? quality
          : socialQualityFromDimensions(0, 0, quality) !== 'Auto'
            ? socialQualityFromDimensions(0, 0, quality)
            : 'Photo';
      } else {
        validUrl = validateSocialMediaUrl(videoUrl, post.site);
        if (!validUrl) return false;
        resolvedFormat = socialFormatFromUrl(validUrl, format);
        resolvedQuality = (typeof quality === 'number' && quality > 0)
          ? quality
          : socialQualityFromDimensions(0, 0, quality) !== 'Auto'
            ? socialQualityFromDimensions(0, 0, quality)
            : socialQualityFromUrl(validUrl);
      }

      const thumb = validateSocialThumbnailUrl(unescapeHtmlEntities(thumbnail || (isImage ? validUrl : '')), post.site) || (isImage ? validUrl : '');
      const existing = found.get(validUrl);
      const finalTitle = title || existing?.title || buildSocialTitle(post.site, targetPost.code || targetPost.id || post.code || post.id, '');
      const finalThumb = thumb || existing?.thumbnail || '';
      const finalQuality = (resolvedQuality !== 'Auto' && resolvedQuality !== 'Photo')
        ? resolvedQuality
        : (existing?.quality && existing.quality !== 'Auto' ? existing.quality : resolvedQuality);
      const isStoryItem = post.kind === 'story' || targetPost.kind === 'story';
      found.set(validUrl, {
        videoUrl: validUrl,
        quality: finalQuality,
        format: resolvedFormat,
        title: finalTitle,
        thumbnail: finalThumb,
        thumbnails: finalThumb ? [finalThumb] : [],
        pageUrl: targetPageUrl,
        site: post.site,
        headers,
        ...(isStoryItem ? {
          kind: 'story',
          mediaKind: isImage ? 'image' : 'video',
          ...(bucketId || existing?.bucketId ? {bucketId: bucketId || existing.bucketId} : {}),
          ...(user || existing?.user ? {user: user || existing.user} : {}),
          ...(Number.isSafeInteger(slideIndex) && slideIndex > 0 ? {slideIndex} : (existing?.slideIndex ? {slideIndex: existing.slideIndex} : {})),
          ...(Number.isSafeInteger(slideCount) && slideCount > 0 ? {slideCount} : (existing?.slideCount ? {slideCount: existing.slideCount} : {}))
        } : {})
      });
      return true;
    },
    values() {
      let items = [...found.values()];
      if (post.site === 'reddit') {
        const hasMuxed = items.some(item => !isRedditDashVideoOnly(item.videoUrl));
        if (hasMuxed) items = items.filter(item => !isRedditDashVideoOnly(item.videoUrl));
      }
      const pagesWithVideo = new Set(
        items
          .filter(item => item.mediaKind !== 'image' && !isStoryImageFormat(item.format))
          .map(item => item.pageUrl)
      );
      if (pagesWithVideo.size) {
        items = items.filter(item => {
          const isImg = item.mediaKind === 'image' || isStoryImageFormat(item.format);
          return !isImg || !pagesWithVideo.has(item.pageUrl);
        });
      }
      return items;
    }
  };
}

export function extractSanitizedSocialRecord(obj, post, collector, parsePageFn) {
  if (!obj || obj.site !== post.site || !Array.isArray(obj.variants)) return false;
  const recPost = obj.pageUrl ? parsePageFn?.(obj.pageUrl) : null;
  const sameKey = recPost && recPost.key === post.key;
  const sameId = (
    (obj.id != null && String(obj.id).toLowerCase() === String(post.id).toLowerCase()) ||
    (obj.code != null && post.code && String(obj.code) === String(post.code))
  );
  const sameBucket = Boolean(
    post.kind === 'story' &&
    post.isBucket &&
    (obj.kind === 'story' || recPost?.kind === 'story') &&
    (
      (post.bucketId && obj.bucketId && String(obj.bucketId).toLowerCase() === String(post.bucketId).toLowerCase()) ||
      (post.user && (obj.user || recPost?.user) && String(obj.user || recPost.user).toLowerCase() === String(post.user).toLowerCase())
    )
  );
  const recIndex = Number(obj.index || 1);
  if (!sameKey && !sameBucket && !(sameId && recIndex === post.index)) return false;
  const concretePageUrl = (post.kind === 'story' && obj.pageUrl && recPost && !recPost.isBucket)
    ? recPost.pageUrl
    : post.pageUrl;
  for (const variant of obj.variants.slice(0, 24)) {
    if (!variant || typeof variant !== 'object') continue;
    const isImage = variant.mediaKind === 'image' || isStoryImageFormat(variant.format);
    collector.add({
      videoUrl: variant.videoUrl || variant.url,
      quality: variant.quality,
      format: variant.format,
      mediaKind: isImage ? 'image' : 'video',
      title: obj.title || buildSocialTitle(post.site, obj.code || obj.id || post.code || post.id, ''),
      thumbnail: obj.thumbnail || '',
      pageUrl: concretePageUrl,
      bucketId: obj.bucketId || '',
      user: obj.user || '',
      slideIndex: Number(obj.slideIndex) || 0,
      slideCount: Number(obj.slideCount) || 0
    });
  }
  return true;
}

export function walkSocialPayload(payload, post, parsePageFn, visitNode, {allowArrayRoot = false} = {}) {
  if (!post || payload == null) return [];
  const roots = typeof payload === 'string'
    ? parseSocialPayloadText(payload)
    : (typeof payload === 'object' ? [payload] : []);
  if (!roots.length) return [];

  const collector = createSocialCollector(post, parsePageFn);
  const seen = new WeakSet();
  const pending = roots.map(value => ({value, depth: 0, isRoot: true}));
  let visited = 0;

  while (pending.length && visited++ < MAX_SOCIAL_VISITED) {
    const {value, depth, isRoot} = pending.pop();
    if (!value || typeof value !== 'object' || depth > MAX_SOCIAL_DEPTH || seen.has(value)) continue;
    seen.add(value);

    if (allowArrayRoot && isRoot && Array.isArray(value)) {
      visitNode(value, post, collector, true);
    }

    if (!Array.isArray(value)) {
      if (extractSanitizedSocialRecord(value, post, collector, parsePageFn)) continue;
      visitNode(value, post, collector, isRoot);
    }

    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) {
        const child = value[i];
        if (child && typeof child === 'object') pending.push({value: child, depth: depth + 1, isRoot: false});
      }
    } else {
      const entries = Object.entries(value);
      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, child] = entries[i];
        if (SKIPPED_BOILERPLATE_KEYS.has(key)) continue;
        if (child && typeof child === 'object') pending.push({value: child, depth: depth + 1, isRoot: false});
      }
    }
  }

  return collector.values();
}

export function extractSocialHtmlBase(html, pageUrl, parsePageFn, extractFromPayloadFn, extraHtmlHook = null) {
  const initialPost = parsePageFn(pageUrl);
  if (!initialPost || typeof html !== 'string' || !html) return [];

  let post = initialPost;
  if (initialPost.kind === 'short' || initialPost.shareKind) {
    const canonical = canonicalUrlFromHtml(html);
    const canonicalPost = canonical ? parsePageFn(canonical) : null;
    if (canonicalPost && canonicalPost.site === initialPost.site && canonicalPost.kind !== 'short' && !canonicalPost.shareKind) {
      post = canonicalPost;
    }
  }

  const collector = createSocialCollector(post, parsePageFn);
  const addAll = list => { for (const item of list) collector.add(item); };

  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let scriptCount = 0;
  for (const match of html.matchAll(scriptRe)) {
    if (++scriptCount > 1000) break;
    const attrs = match[1] || '';
    const body = match[2] || '';
    if (!body.trim()) continue;
    const isJsonScript =
      /\btype\s*=\s*["']application\/(?:ld\+)?json["']/i.test(attrs) ||
      /\bdata-sjs\b/i.test(attrs) ||
      /\bid\s*=\s*["'](?:__UNIVERSAL_DATA_FOR_REHYDRATION__|SIGI_STATE|__PWS_INITIAL_PROPS__|__NEXT_DATA__)["']/i.test(attrs);

    if (isJsonScript) {
      for (const obj of parseSocialPayloadText(body)) {
        addAll(extractFromPayloadFn(obj, post.pageUrl));
      }
      continue;
    }
    extraHtmlHook?.onInlineScript?.({body, html, post, collector, addAll});
  }

  extraHtmlHook?.onDocument?.({html, post, collector, addAll});

  const ogTitle = metaContent(html, 'og:title');
  const ogImage = metaContent(html, 'og:image');
  for (const prop of ['og:video:secure_url', 'og:video:url', 'og:video']) {
    const raw = metaContent(html, prop);
    if (!raw) continue;
    const valid = validateSocialMediaUrl(raw, post.site);
    if (valid) {
      collector.add({
        videoUrl: valid,
        quality: socialQualityFromUrl(valid),
        format: socialFormatFromUrl(valid),
        title: buildSocialTitle(post.site, post.code || post.id, ogTitle),
        thumbnail: ogImage
      });
    }
  }

  return collector.values();
}

export async function expandSocialHlsPlaylist(video, site, fetchText) {
  if (!site || !validateSocialMediaUrl(video?.videoUrl, site)) return [];
  return expandHlsChoices(video, fetchText, (url, opts) => {
    const valid = validateSocialMediaUrl(url, site, {allowAudio: Boolean(opts?.isAudio)});
    if (!valid) return false;
    try {
      const parsed = new URL(valid);
      const p = parsed.pathname;
      if (/\.m3u8$/i.test(p)) return true;
      const mime = String(parsed.searchParams.get('mime_type') || parsed.searchParams.get('mimetype') || parsed.searchParams.get('type') || '');
      if (/^application[_/-](?:vnd\.apple\.|x-)?mpegurl/i.test(mime)) return true;
      if (site === 'linkedin' && /\/(?:playlist\/vid|dms\/video)\b/i.test(p)) return true;
      if (site === 'tiktok' && /\/(?:video|aweme)\b/i.test(p)) return true;
      return false;
    } catch {
      return false;
    }
  });
}

// --- Shared Polaris (Instagram / Threads) helpers ---

const IG_SHORTCODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function instagramShortcodeToId(code) {
  if (typeof code !== 'string' || !code || code.length > 20) return '';
  let id = 0n;
  for (const ch of code) {
    const idx = IG_SHORTCODE_ALPHABET.indexOf(ch);
    if (idx < 0) return '';
    id = id * 64n + BigInt(idx);
  }
  return id.toString();
}

export function pickHighestResPolarisImage(item, site) {
  if (!item || typeof item !== 'object') return null;
  const candidates = [];
  if (Array.isArray(item.image_versions2?.candidates)) {
    for (const c of item.image_versions2.candidates.slice(0, 16)) {
      if (c && typeof c.url === 'string') {
        candidates.push({url: c.url, width: Number(c.width) || 0, height: Number(c.height) || 0});
      }
    }
  }
  if (Array.isArray(item.display_resources)) {
    for (const c of item.display_resources.slice(0, 16)) {
      if (c && typeof c.src === 'string') {
        candidates.push({url: c.src, width: Number(c.config_width || c.width) || 0, height: Number(c.config_height || c.height) || 0});
      }
    }
  }
  if (typeof item.display_url === 'string') {
    candidates.push({
      url: item.display_url,
      width: Number(item.dimensions?.width || item.original_width) || 0,
      height: Number(item.dimensions?.height || item.original_height) || 0
    });
  }
  let best = null;
  let bestScore = -1;
  for (const cand of candidates) {
    const valid = validateSocialImageUrl(unescapeHtmlEntities(cand.url), site);
    if (!valid) continue;
    const score = cand.width > 0 && cand.height > 0 ? cand.width * cand.height : Math.max(cand.width, cand.height);
    if (!best || score > bestScore) {
      bestScore = score;
      best = {
        url: valid,
        quality: cand.width > 0 || cand.height > 0 ? socialQualityFromDimensions(cand.width, cand.height) : 'Photo',
        format: normalizeStoryImageFormat('', valid)
      };
    }
  }
  return best;
}

export function extractPolarisVariants(item, site) {
  const out = [];
  if (!item || typeof item !== 'object') return out;
  if (Array.isArray(item.video_versions)) {
    for (const v of item.video_versions.slice(0, 16)) {
      const videoUrl = validateSocialMediaUrl(unescapeHtmlEntities(v?.url || v?.src || ''), site);
      if (videoUrl) out.push({videoUrl, quality: socialQualityFromDimensions(v.width, v.height, v.type), format: socialFormatFromUrl(videoUrl)});
    }
  }
  if (Array.isArray(item.video_resources)) {
    for (const v of item.video_resources.slice(0, 16)) {
      const videoUrl = validateSocialMediaUrl(unescapeHtmlEntities(v?.src || v?.url || ''), site);
      if (videoUrl) out.push({videoUrl, quality: socialQualityFromDimensions(v.config_width || v.width, v.config_height || v.height), format: socialFormatFromUrl(videoUrl)});
    }
  }
  if (typeof item.video_url === 'string') {
    const videoUrl = validateSocialMediaUrl(unescapeHtmlEntities(item.video_url), site);
    if (videoUrl) {
      out.push({
        videoUrl,
        quality: socialQualityFromDimensions(item.dimensions?.width || item.original_width, item.dimensions?.height || item.original_height),
        format: 'mp4'
      });
    }
  }
  for (const hls of [item.video_hls_url, item.hls_url, item.hls_playlist_url, item.playback_url, item.manifest_url]) {
    if (typeof hls !== 'string') continue;
    if (hls !== item.video_hls_url && hls !== item.hls_url && hls !== item.hls_playlist_url && !/\.m3u8(?:[?#]|$)/i.test(hls)) continue;
    const videoUrl = validateSocialMediaUrl(unescapeHtmlEntities(hls), site);
    if (videoUrl) out.push({videoUrl, quality: 'Auto', format: 'm3u8'});
  }
  for (const dash of [item.video_dash_manifest, item.dash_manifest, item.dash_info?.video_dash_manifest]) {
    if (typeof dash === 'string') {
      for (const variant of extractMuxedDashVariants(dash, site)) out.push(variant);
    }
  }
  return out;
}

export function extractPolarisThumb(item, site) {
  return validateSocialThumbnailUrl(
    unescapeHtmlEntities(
      item?.image_versions2?.candidates?.[0]?.url ||
      item?.display_url ||
      item?.thumbnail_src ||
      item?.poster ||
      ''
    ),
    site
  );
}

export function extractPolarisItemIntoCollector(item, post, collector, rawCaption, slideCount = 1, meta = {}) {
  if (!item || typeof item !== 'object') return 0;
  const thumb =
    item.image_versions2?.candidates?.[0]?.url ||
    item.display_url ||
    item.thumbnail_src ||
    item.poster ||
    '';
  const slideSuffix = slideCount > 1 ? ` - Video ${post.index}` : '';
  const title = buildSocialTitle(post.site, meta.idOverride || post.code || post.id, rawCaption || item.accessibility_caption || item.title || '', slideSuffix);
  const common = {
    title,
    thumbnail: thumb,
    pageUrl: meta.pageUrl || post.pageUrl,
    bucketId: meta.bucketId || '',
    user: meta.user || '',
    slideIndex: meta.slideIndex || 0,
    slideCount: meta.slideCount || 0
  };

  let videoCount = 0;
  for (const variant of extractPolarisVariants(item, post.site)) {
    if (collector.add({...variant, ...common})) videoCount++;
  }
  if (!videoCount && post.kind === 'story') {
    const photo = pickHighestResPolarisImage(item, post.site);
    if (photo) {
      collector.add({
        videoUrl: photo.url,
        quality: photo.quality,
        format: photo.format,
        mediaKind: 'image',
        ...common,
        thumbnail: photo.url
      });
    }
  }
  return videoCount;
}

// --- Shared Thumbnail Matching (for virtualized carousels & stories) ---

function thumbnailPlatform(url) {
  const host = url.hostname.toLowerCase();
  if (matchesDomain(host, 'cdninstagram.com') || matchesDomain(host, 'fbcdn.net') || matchesDomain(host, 'fbsbx.com')) {
    return 'meta';
  }
  if (matchesHostRule(host, MEDIA_CDN_RULES.tiktok, 'tiktok')) return 'tiktok';
  if (matchesHostRule(host, THUMBNAIL_CDN_RULES.reddit, 'reddit')) return 'reddit';
  if (matchesHostRule(host, THUMBNAIL_CDN_RULES.bsky, 'bsky')) return 'bsky';
  if (matchesDomain(host, 'pinimg.com')) return 'pinterest';
  if (matchesHostRule(host, THUMBNAIL_CDN_RULES.linkedin, 'linkedin')) return 'linkedin';
  return '';
}

function thumbnailSignature(url, family) {
  const path = url.pathname;
  if (family === 'meta') {
    const file = path.split('/').pop() || '';
    return /\d{6,}/.test(file) ? file.toLowerCase() : '';
  }
  if (family === 'tiktok') {
    const tos = path.match(/\/(?:tos-[^/]+|obj)\/([A-Za-z0-9._~-]{8,})/);
    if (tos) return tos[1];
    const file = path.split('/').pop() || '';
    return file.length >= 10 ? file : '';
  }
  if (family === 'bsky') {
    const cid = path.match(/\b(bafk[a-z0-9]{16,})\b/i);
    return cid ? cid[1].toLowerCase() : '';
  }
  if (family === 'pinterest') {
    const hash = path.match(/\/([a-f0-9]{16,})\.[a-z0-9]+$/i);
    return hash ? hash[1].toLowerCase() : '';
  }
  if (family === 'reddit') {
    const file = path.split('/').pop() || '';
    return file.length >= 6 ? file.toLowerCase() : '';
  }
  if (family === 'linkedin') {
    const asset = path.match(/\/(D[0-9A-Za-z_-]{10,})\//) || path.match(/\/([A-Za-z0-9_-]{16,})(?:\/|$)/);
    return asset ? asset[1] : '';
  }
  return '';
}

export function sameSocialThumbnail(a, b) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false;
  try {
    const first = new URL(a.trim());
    const second = new URL(b.trim());
    if (first.protocol !== 'https:' || second.protocol !== 'https:' || first.username || first.password || second.username || second.password) {
      return false;
    }
    const famA = thumbnailPlatform(first);
    const famB = thumbnailPlatform(second);
    if (!famA || famA !== famB) return false;
    if (first.pathname === second.pathname) return true;
    const sigA = thumbnailSignature(first, famA);
    const sigB = thumbnailSignature(second, famB);
    return Boolean(sigA && sigA === sigB);
  } catch {
    return false;
  }
}

// --- Shared Social Profile Item Normalization ---

export function dedupeStrings(values, max = 4) {
  const seen = new Set();
  const out = [];
  for (const val of values) {
    const clean = typeof val === 'string' ? val.trim() : '';
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

export function inferImageExt(url = '', format = '') {
  const fmt = String(format || '').toLowerCase().trim();
  if (fmt === 'jpeg') return 'jpg';
  if (['jpg', 'png', 'webp', 'avif', 'gif', 'bmp'].includes(fmt)) return fmt;
  const lower = String(url || '').toLowerCase();
  const match = lower.match(/\.(jpe?g|png|webp|avif|gif|bmp)(?:[?#]|$)/);
  if (match) return match[1] === 'jpeg' ? 'jpg' : match[1];
  const param = lower.match(/[?&](?:format|fm|f)=(jpe?g|png|webp|avif|gif|bmp)\b/);
  if (param) return param[1] === 'jpeg' ? 'jpg' : param[1];
  return 'jpg';
}

function isImageVariant(variant) {
  if (!variant || typeof variant !== 'object') return false;
  if (variant.kind === 'image' || variant.mediaKind === 'image') return true;
  const fmt = String(variant.format || '').toLowerCase();
  if (['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'bmp'].includes(fmt)) return true;
  const url = String(variant.url || variant.videoUrl || '');
  return PROFILE_IMAGE_EXT_RE.test(url) && !/\.(?:mp4|m3u8|webm)(?:[?#]|$)/i.test(url);
}

function isVideoVariant(variant) {
  if (!variant || typeof variant !== 'object') return false;
  if (variant.kind === 'video' || variant.mediaKind === 'video') return true;
  const fmt = String(variant.format || '').toLowerCase();
  if (['mp4', 'm3u8', 'webm'].includes(fmt)) return true;
  const url = String(variant.url || variant.videoUrl || '');
  return /\.(?:mp4|m3u8|webm)(?:[?#]|$)/i.test(url);
}

export function normalizeSocialLibraryItem(post, platform = '', creator = '') {
  if (!post || typeof post !== 'object') return null;
  const site = String(platform || post.platform || post.site || '').toLowerCase().trim();
  const author = String(creator || post.creator || post.user || '').trim();
  const rawUrl = String(post.url || post.pageUrl || '').trim();
  const rawId = String(post.id || post.code || '').trim();
  const id = rawId || (site && rawUrl ? `${site}:${rawUrl}` : rawUrl);
  if (!id && !rawUrl) return null;

  const rawVariants = Array.isArray(post.mediaVariants)
    ? post.mediaVariants
    : Array.isArray(post.variants)
      ? post.variants
      : [];

  const mediaVariants = [];
  const seenVariantUrls = new Set();
  for (const variant of rawVariants) {
    if (!variant || typeof variant !== 'object') continue;
    const vUrl = String(variant.url || variant.videoUrl || '').trim();
    if (!vUrl || seenVariantUrls.has(vUrl)) continue;
    seenVariantUrls.add(vUrl);
    const img = isImageVariant(variant);
    const vid = !img && isVideoVariant(variant);
    const format = img
      ? inferImageExt(vUrl, variant.format)
      : (String(variant.format || '').toLowerCase() || (/\.m3u8(?:[?#]|$)/i.test(vUrl) ? 'm3u8' : /\.webm(?:[?#]|$)/i.test(vUrl) ? 'webm' : 'mp4'));
    mediaVariants.push({
      url: vUrl,
      videoUrl: vUrl,
      kind: img ? 'image' : (vid ? 'video' : (post.kind === 'image' ? 'image' : 'video')),
      quality: variant.quality || (img ? 'Photo' : 'Auto'),
      format,
      thumbnail: String(variant.thumbnail || post.thumbnail || (img ? vUrl : '')).trim()
    });
  }

  const rawThumbs = [
    ...(Array.isArray(post.thumbnails) ? post.thumbnails : []),
    post.thumbnail,
    ...mediaVariants.map(v => v.thumbnail)
  ];
  const thumbnails = dedupeStrings(rawThumbs, 4);
  const thumbnail = thumbnails[0] || '';

  const videoVariants = mediaVariants.filter(v => v.kind === 'video');
  const imageVariants = mediaVariants.filter(v => v.kind === 'image');

  let kind = String(post.kind || '').toLowerCase();
  let mediaCount = Number(post.mediaCount) || 0;

  if (kind === 'carousel' || (imageVariants.length > 1 && videoVariants.length === 0) || mediaCount > 1) {
    kind = 'carousel';
    if (mediaCount < 2) mediaCount = Math.max(imageVariants.length, mediaVariants.length, 2);
  } else if (kind === 'image' || (imageVariants.length > 0 && videoVariants.length === 0)) {
    kind = 'image';
    mediaCount = Math.max(1, mediaCount || imageVariants.length);
  } else {
    kind = 'video';
    mediaCount = Math.max(1, mediaCount || 1);
  }

  const titleFallback = kind === 'carousel' ? `Carousel (${mediaCount})` : kind === 'image' ? 'Photo' : 'Video';
  const title = String(post.title || '').replace(/\s+/g, ' ').trim() || titleFallback;

  return {
    id,
    url: rawUrl,
    title,
    thumbnail,
    thumbnails,
    duration: post.duration ?? '',
    views: post.views ?? '',
    kind,
    mediaCount,
    platform: site,
    creator: author,
    mediaVariants
  };
}

// --- Shared Per-Platform MAIN-World Observer Factory ---
// Compiled by esbuild into lean per-platform MAIN-world IIFEs so Instagram only
// injects Instagram's hook, TikTok only TikTok's, etc., with zero duplicated rules.

function preferredSocialPageUrl(prevUrl, nextUrl) {
  if (!nextUrl) return prevUrl || '';
  if (!prevUrl) return nextUrl;
  if (/\/stories\/highlights\/\d+\/\d+\/?$/i.test(prevUrl) && !/\/stories\/highlights\//i.test(nextUrl)) return prevUrl;
  if (/\/stories\/story\/\d+\/?$/i.test(nextUrl) && /\/stories\/[^/]+\/\d+\/?$/i.test(prevUrl)) return prevUrl;
  if (/^https:\/\/www\.facebook\.com\/stories\/[^/]+\/[^/]+\/?$/i.test(prevUrl) && /^https:\/\/www\.facebook\.com\/stories\/[^/]+\/?$/i.test(nextUrl)) return prevUrl;
  return nextUrl;
}

export function installSocialMainObserver({
  site,
  matchHost,
  isApiUrl,
  captureNode,
  responseEvent = 'mediaflow:social:media',
  requestEvent = 'mediaflow:social:request',
  navigateEvent = 'mediaflow:social:navigate'
}) {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof location === 'undefined') return;
  const host = String(location.hostname || '').toLowerCase();
  if (typeof matchHost === 'function' && !matchHost(host)) return;
  const guardKey = `__mediaflowMain_${site}`;
  if (window[guardKey]) return;
  window[guardKey] = true;

  const MAX_CACHE = 96;
  const MAX_TEXT_BYTES = 8 * 1024 * 1024;
  const MAX_PUBLISH_BYTES = 480 * 1024;
  const cache = new Map();
  const seenScripts = new WeakSet();
  let requestedIds = null;
  let requestedKeys = null;

  function upsertRecord(key, record) {
    if (!key || !record || !Array.isArray(record.variants) || !record.variants.length) return false;
    const prev = cache.get(key);
    const byUrl = new Map();
    for (const v of prev ? prev.variants : []) byUrl.set(v.videoUrl, v);
    let added = !prev;
    for (const v of record.variants) {
      const fmt = isStoryImageFormat(v.format) ? normalizeStoryImageFormat(v.format, v.videoUrl) : v.format;
      const old = byUrl.get(v.videoUrl);
      if (!old || ((old.quality === 'Auto' || old.quality === 'Photo') && v.quality !== 'Auto' && v.quality !== 'Photo')) {
        byUrl.set(v.videoUrl, {
          videoUrl: v.videoUrl,
          quality: (v.quality !== 'Auto' && v.quality !== 'Photo') ? v.quality : (old?.quality ?? v.quality ?? 'Auto'),
          format: fmt,
          ...(isStoryImageFormat(fmt) || v.mediaKind === 'image' ? {mediaKind: 'image'} : {})
        });
        added = true;
      }
    }
    let variants = [...byUrl.values()].slice(0, 24);
    const hasVideo = variants.some(v => !isStoryImageFormat(v.format) && v.mediaKind !== 'image');
    if (hasVideo) {
      variants = variants.filter(v => !isStoryImageFormat(v.format) && v.mediaKind !== 'image');
    }
    if (site === 'reddit' && variants.some(v => !isRedditDashVideoOnly(v.videoUrl))) {
      variants = variants.filter(v => !isRedditDashVideoOnly(v.videoUrl));
    }
    if (!variants.length) return false;

    const kind = record.kind || prev?.kind || '';
    const mediaKind = kind === 'story' ? (hasVideo ? 'video' : 'image') : (record.mediaKind || prev?.mediaKind || '');
    const bucketId = String(record.bucketId || prev?.bucketId || '').slice(0, 128);
    const user = String(record.user || prev?.user || '').slice(0, 128);
    const slideIndex = Number(record.slideIndex || prev?.slideIndex || 0);
    const slideCount = Number(record.slideCount || prev?.slideCount || 0);
    const pageUrl = String(preferredSocialPageUrl(prev?.pageUrl || '', record.pageUrl || '')).slice(0, 512);

    const merged = {
      site,
      id: String(record.id || prev?.id || '').slice(0, 128),
      code: String(record.code || prev?.code || '').slice(0, 128),
      pageUrl,
      index: Number(record.index || prev?.index || 1),
      title: record.title || prev?.title || '',
      thumbnail: record.thumbnail || prev?.thumbnail || '',
      variants,
      ...(kind ? {kind} : {}),
      ...(mediaKind ? {mediaKind} : {}),
      ...(bucketId ? {bucketId} : {}),
      ...(user ? {user} : {}),
      ...(slideIndex > 0 ? {slideIndex} : {}),
      ...(slideCount > 0 ? {slideCount} : {})
    };
    if (
      !added &&
      prev &&
      prev.title === merged.title &&
      prev.thumbnail === merged.thumbnail &&
      prev.pageUrl === merged.pageUrl &&
      (prev.bucketId || '') === (merged.bucketId || '') &&
      (prev.user || '') === (merged.user || '') &&
      (prev.slideIndex || 0) === (merged.slideIndex || 0) &&
      (prev.slideCount || 0) === (merged.slideCount || 0) &&
      (prev.mediaKind || '') === (merged.mediaKind || '')
    ) return false;

    cache.delete(key);
    cache.set(key, merged);
    while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    return true;
  }

  function publish() {
    const selected = new Map();
    if (requestedKeys?.length) {
      for (const k of requestedKeys) {
        const rec = cache.get(k);
        if (rec) selected.set(k, rec);
      }
    }
    if (requestedIds?.length) {
      const idSet = new Set(requestedIds);
      const lowerIdSet = new Set(requestedIds.map(v => String(v).toLowerCase()));
      for (const [k, rec] of cache) {
        if (
          idSet.has(rec.id) ||
          (rec.code && idSet.has(rec.code)) ||
          (rec.bucketId && (idSet.has(rec.bucketId) || lowerIdSet.has(String(rec.bucketId).toLowerCase()))) ||
          (rec.user && lowerIdSet.has(String(rec.user).toLowerCase()))
        ) {
          selected.set(k, rec);
        }
      }
    }
    const recent = [...cache.entries()].reverse();
    for (const [k, rec] of recent) {
      if (selected.size >= 64) break;
      if (!selected.has(k)) selected.set(k, rec);
    }
    const posts = [...selected.values()];
    let payload = JSON.stringify({posts});
    while (payload.length > MAX_PUBLISH_BYTES && posts.length > 1) {
      posts.pop();
      payload = JSON.stringify({posts});
    }
    if (payload.length <= MAX_PUBLISH_BYTES) {
      document.dispatchEvent(new CustomEvent(responseEvent, {detail: payload}));
    }
  }

  function captureObjects(objects) {
    if (!Array.isArray(objects) || !objects.length) return;
    const seen = new WeakSet();
    const state = {capturedItems: new WeakSet()};
    const pending = objects.map(value => ({value, depth: 0}));
    let visited = 0;
    let changed = false;

    while (pending.length && visited++ < MAX_SOCIAL_VISITED) {
      const {value, depth} = pending.pop();
      if (!value || typeof value !== 'object' || depth > MAX_SOCIAL_DEPTH || seen.has(value)) continue;
      seen.add(value);

      if (!Array.isArray(value)) {
        if (captureNode(value, {upsertRecord, state})) changed = true;
      }

      if (Array.isArray(value)) {
        for (let i = value.length - 1; i >= 0; i--) {
          const child = value[i];
          if (child && typeof child === 'object') pending.push({value: child, depth: depth + 1});
        }
      } else {
        const entries = Object.entries(value);
        for (let i = entries.length - 1; i >= 0; i--) {
          const [key, child] = entries[i];
          if (SKIPPED_BOILERPLATE_KEYS.has(key)) continue;
          if (child && typeof child === 'object') pending.push({value: child, depth: depth + 1});
        }
      }
    }
    if (changed) publish();
  }

  function captureText(text) {
    const objects = parseSocialPayloadText(text, MAX_TEXT_BYTES);
    if (objects.length) captureObjects(objects);
  }

  function isObservedScript(node) {
    if (!node || node.nodeType !== 1 || node.tagName !== 'SCRIPT') return false;
    const type = String(node.getAttribute('type') || '').toLowerCase();
    const id = String(node.id || '');
    return (
      type === 'application/json' ||
      type === 'application/ld+json' ||
      node.hasAttribute('data-sjs') ||
      id === '__UNIVERSAL_DATA_FOR_REHYDRATION__' ||
      id === 'SIGI_STATE' ||
      id === '__PWS_INITIAL_PROPS__' ||
      id === '__NEXT_DATA__'
    );
  }

  function inspectScript(node) {
    if (!isObservedScript(node) || seenScripts.has(node)) return;
    const text = node.textContent || '';
    if (!text.trim()) return;
    const ready = document.readyState !== 'loading';
    const objects = parseSocialPayloadText(text, MAX_TEXT_BYTES);
    if (ready) seenScripts.add(node);
    if (objects.length) captureObjects(objects);
  }

  function scanScripts(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const selector = 'script[type="application/json"],script[type="application/ld+json"],script[data-sjs],script#__UNIVERSAL_DATA_FOR_REHYDRATION__,script#SIGI_STATE,script#__PWS_INITIAL_PROPS__,script#__NEXT_DATA__';
    for (const script of root.querySelectorAll(selector)) inspectScript(script);
  }

  function matchesApi(value) {
    if (!value) return false;
    try {
      const rawUrl = typeof value === 'string' ? value : (value.url || value.href || '');
      if (!rawUrl) return false;
      const url = new URL(rawUrl, location.href);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
      return Boolean(isApiUrl(url));
    } catch {
      return false;
    }
  }

  if (typeof window.fetch === 'function') {
    const originalFetch = window.fetch;
    window.fetch = function(...args) {
      const result = Reflect.apply(originalFetch, this, args);
      if (matchesApi(args[0]) && result && typeof result.then === 'function') {
        result.then(response => {
          if (!response || !response.ok) return;
          response.clone().text().then(captureText).catch(() => {});
        }).catch(() => {});
      }
      return result;
    };
  }

  if (typeof XMLHttpRequest === 'function' && XMLHttpRequest.prototype?.open) {
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(...args) {
      if (matchesApi(args[1])) {
        this.addEventListener('load', () => {
          if (this.status < 200 || this.status >= 300) return;
          try {
            if (this.responseType === 'json' && this.response && typeof this.response === 'object') {
              captureObjects([this.response]);
            } else if (!this.responseType || this.responseType === 'text') {
              captureText(this.responseText);
            }
          } catch {}
        }, {once: true});
      }
      return Reflect.apply(originalOpen, this, args);
    };
  }

  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(mutations => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes || []) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'SCRIPT') inspectScript(node);
          else if (typeof node.querySelectorAll === 'function') scanScripts(node);
        }
      }
    });
    const root = document.documentElement || document;
    if (root) observer.observe(root, {childList: true, subtree: true});
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => scanScripts(document), {once: true});
  } else {
    scanScripts(document);
  }

  document.addEventListener(requestEvent, event => {
    if (typeof event.detail === 'string' && event.detail.length < 8192) {
      try {
        const parsed = JSON.parse(event.detail);
        if (Array.isArray(parsed.postIds)) {
          requestedIds = parsed.postIds.filter(id => typeof id === 'string' && id.length <= 128).slice(0, 32);
        }
        if (Array.isArray(parsed.keys)) {
          requestedKeys = parsed.keys.filter(k => typeof k === 'string' && k.length <= 160).slice(0, 32);
        }
      } catch {}
    }
    scanScripts(document);
    publish();
  });

  for (const method of ['pushState', 'replaceState']) {
    if (typeof history?.[method] !== 'function') continue;
    const original = history[method];
    history[method] = function(...args) {
      const result = Reflect.apply(original, this, args);
      document.dispatchEvent(new Event(navigateEvent));
      return result;
    };
  }
}

export {parseHttpUrl};
