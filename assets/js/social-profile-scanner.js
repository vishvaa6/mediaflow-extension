// Pure flat ES module for social media profile detection, item normalization,
// and headless public feed crawling (Bluesky & Reddit).
// Zero Node, DOM, or extension globals.

export const SOCIAL_PROFILE_PLATFORMS = Object.freeze([
  'instagram',
  'facebook',
  'threads',
  'tiktok',
  'reddit',
  'bsky',
  'pinterest',
  'linkedin',
  'x'
]);

const PINTEREST_HOST_RE = /^(?:[a-z0-9-]+\.)*pinterest\.(?:com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2})$/i;
const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|avif|gif|bmp)(?:[?#]|$)/i;

const IG_EXCLUDED = new Set([
  'p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'direct', 'tv',
  'tags', 'locations', 'directory', 'about', 'legal', 'developer', 'emails',
  'privacy', 'terms', 'challenge', 'session', 'api', 'graphql', 'static', 'web'
]);

const X_EXCLUDED = new Set([
  'home', 'explore', 'search', 'i', 'settings', 'messages', 'notifications',
  'compose', 'login', 'logout', 'signup', 'tos', 'privacy', 'intent', 'hashtag',
  'share', 'jobs', 'premium', 'communities', 'lists', 'bookmarks'
]);

const FB_EXCLUDED = new Set([
  'watch', 'reel', 'reels', 'stories', 'groups', 'marketplace', 'events',
  'photo', 'photo.php', 'photos', 'video.php', 'videos', 'share',
  'permalink.php', 'login', 'recover', 'help', 'settings', 'messages',
  'notifications', 'friends', 'bookmarks', 'pages', 'gaming', 'live',
  'saved', 'memories', 'ads', 'business', 'privacy', 'policies', 'l.php'
]);

const PINTEREST_EXCLUDED = new Set([
  'pin', 'search', 'ideas', 'today', 'explore', 'login', 'business',
  'settings', 'notifications', 'messages', 'homefeed', '_', 'resource',
  'api', 'about', 'privacy', 'terms'
]);

function matchesDomain(host, domain) {
  return host === domain || host.endsWith('.' + domain);
}

function parseHttpUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseProfileTarget(value) {
  const url = parseHttpUrl(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  const path = url.pathname;

  if (matchesDomain(host, 'instagram.com')) {
    const match = path.match(/^\/([A-Za-z0-9._]{1,64})(?:\/(?:reels|tagged))?\/?$/i);
    if (!match) return null;
    const handle = match[1];
    if (IG_EXCLUDED.has(handle.toLowerCase())) return null;
    return {platform: 'instagram', handle, kind: 'user', url: url.href};
  }

  if (matchesDomain(host, 'x.com') || matchesDomain(host, 'twitter.com')) {
    if (/\/status\//i.test(path)) return null;
    const match = path.match(/^\/([A-Za-z0-9_]{1,32})(?:\/(?:media|likes|highlights))?\/?$/i);
    if (!match) return null;
    const handle = match[1];
    if (X_EXCLUDED.has(handle.toLowerCase())) return null;
    return {platform: 'x', handle, kind: 'user', url: url.href};
  }

  if (matchesDomain(host, 'tiktok.com')) {
    if (/\/(?:video|photo|story)\//i.test(path)) return null;
    const match = path.match(/^\/@([A-Za-z0-9._-]{1,64})(?:\/(?:reposts|liked|favorites))?\/?$/i);
    if (!match) return null;
    return {platform: 'tiktok', handle: match[1], kind: 'user', url: url.href};
  }

  if (matchesDomain(host, 'facebook.com')) {
    if (/^\/profile\.php\/?$/i.test(path)) {
      const id = url.searchParams.get('id') || '';
      if (/^\d{4,25}$/.test(id)) {
        return {platform: 'facebook', handle: id, kind: 'user', url: url.href};
      }
      return null;
    }
    const match = path.match(/^\/([A-Za-z0-9._-]{2,80})(?:\/(?:videos|photos|reels))?\/?$/i);
    if (!match) return null;
    const handle = match[1];
    if (FB_EXCLUDED.has(handle.toLowerCase())) return null;
    return {platform: 'facebook', handle, kind: 'user', url: url.href};
  }

  if (matchesDomain(host, 'threads.net') || matchesDomain(host, 'threads.com')) {
    if (/\/post\//i.test(path)) return null;
    const match = path.match(/^\/@([A-Za-z0-9._-]{1,64})(?:\/(?:media|replies|reposts))?\/?$/i);
    if (!match) return null;
    return {platform: 'threads', handle: match[1], kind: 'user', url: url.href};
  }

  if (matchesDomain(host, 'reddit.com')) {
    if (/\/(?:comments|gallery)\//i.test(path)) return null;
    const match = path.match(/^\/(user|u|r)\/([A-Za-z0-9_-]{2,64})(?:\/(?:submitted|posts|top|new|hot|rising))?\/?$/i);
    if (!match) return null;
    const rawKind = match[1].toLowerCase();
    return {
      platform: 'reddit',
      handle: match[2],
      kind: rawKind === 'r' ? 'subreddit' : 'user',
      url: url.href
    };
  }

  if (matchesDomain(host, 'bsky.app') && host !== 'video.bsky.app') {
    if (/\/post\//i.test(path)) return null;
    const match = path.match(/^\/profile\/([A-Za-z0-9.:_%-]{2,128})(?:\/(?:media|videos|lists|feed))?\/?$/i);
    if (!match) return null;
    return {platform: 'bsky', handle: safeDecode(match[1]), kind: 'user', url: url.href};
  }

  if (PINTEREST_HOST_RE.test(host)) {
    const match = path.match(/^\/([A-Za-z0-9._-]{2,64})(?:\/(?:_created|_saved|_boards|pins|boards))?\/?$/i);
    if (!match) return null;
    const handle = match[1];
    if (PINTEREST_EXCLUDED.has(handle.toLowerCase())) return null;
    return {platform: 'pinterest', handle, kind: 'user', url: url.href};
  }

  if (matchesDomain(host, 'linkedin.com')) {
    if (/\/(?:posts|feed)\//i.test(path)) return null;
    const match = path.match(/^\/(in|company)\/([A-Za-z0-9._%-]{2,100})(?:\/(?:videos|about|home))?\/?$/i);
    if (!match) return null;
    return {
      platform: 'linkedin',
      handle: safeDecode(match[2]),
      kind: match[1].toLowerCase(),
      url: url.href
    };
  }

  return null;
}

export function socialProfilePlatform(url) {
  return parseProfileTarget(url)?.platform || '';
}

export function isSocialProfileUrl(url) {
  return Boolean(parseProfileTarget(url));
}

export function socialProfileHandle(url) {
  return parseProfileTarget(url)?.handle || '';
}

function dedupeStrings(values, max = 4) {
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

function inferImageExt(url = '', format = '') {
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
  return IMAGE_EXT_RE.test(url) && !/\.(?:mp4|m3u8|webm)(?:[?#]|$)/i.test(url);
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
    if (mediaCount < 2) {
      mediaCount = Math.max(imageVariants.length, mediaVariants.length, 2);
    }
  } else if (kind === 'image' || (imageVariants.length > 0 && videoVariants.length === 0)) {
    kind = 'image';
    mediaCount = Math.max(1, mediaCount || imageVariants.length);
  } else {
    kind = 'video';
    mediaCount = Math.max(1, mediaCount || 1);
  }

  const titleFallback = kind === 'carousel'
    ? `Carousel (${mediaCount})`
    : kind === 'image'
      ? 'Photo'
      : 'Video';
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

function defaultFetchJson(signal) {
  return async url => {
    const res = await globalThis.fetch(url, {
      credentials: 'omit',
      cache: 'no-store',
      signal
    });
    if (!res.ok) throw Error(`Request failed (${res.status})`);
    return res.json();
  };
}

function extractBskyEmbed(embed) {
  if (!embed || typeof embed !== 'object') return null;
  const media = embed.$type?.includes('recordWithMedia') ? embed.media : embed;
  if (!media || typeof media !== 'object') return null;
  const type = String(media.$type || '');

  if (type.includes('embed.video') || (typeof media.playlist === 'string' && media.playlist)) {
    const playlist = String(media.playlist || '').trim();
    if (!playlist) return null;
    const thumb = String(media.thumbnail || '').trim();
    return {
      kind: 'video',
      mediaCount: 1,
      thumbnail: thumb,
      thumbnails: thumb ? [thumb] : [],
      mediaVariants: [{
        url: playlist,
        videoUrl: playlist,
        kind: 'video',
        quality: 'Auto',
        format: /\.mp4(?:[?#]|$)/i.test(playlist) ? 'mp4' : 'm3u8',
        thumbnail: thumb
      }]
    };
  }

  if (type.includes('embed.images') && Array.isArray(media.images) && media.images.length) {
    const slides = [];
    for (const img of media.images) {
      const full = String(img?.fullsize || img?.thumb || '').trim();
      if (!full) continue;
      const thumb = String(img?.thumb || full).trim();
      slides.push({
        url: full,
        videoUrl: full,
        kind: 'image',
        quality: 'Photo',
        format: inferImageExt(full),
        thumbnail: thumb
      });
    }
    if (!slides.length) return null;
    return {
      kind: slides.length > 1 ? 'carousel' : 'image',
      mediaCount: slides.length,
      thumbnail: slides[0].thumbnail || slides[0].url,
      thumbnails: dedupeStrings(slides.map(s => s.thumbnail || s.url), 4),
      mediaVariants: slides
    };
  }

  return null;
}

export async function crawlBlueskyProfile(url, {
  fetchJson,
  onProgress,
  signal,
  maxPages = 10
} = {}) {
  const target = parseProfileTarget(url);
  if (!target || target.platform !== 'bsky') {
    throw Error('Not a valid Bluesky profile URL');
  }
  const requestJson = fetchJson || defaultFetchJson(signal);
  const limit = Math.max(1, Math.min(50, Number(maxPages) || 10));
  const items = [];
  const seenIds = new Set();
  let cursor = '';
  let pagesScanned = 0;

  for (let page = 1; page <= limit; page++) {
    if (signal?.aborted) break;
    const endpoint = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(target.handle)}&limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const data = await requestJson(endpoint);
    pagesScanned = page;
    const feed = Array.isArray(data?.feed) ? data.feed : [];
    const pageItems = [];

    for (const entry of feed) {
      const post = entry?.post;
      if (!post || typeof post !== 'object') continue;
      const extracted = extractBskyEmbed(post.embed);
      if (!extracted) continue;
      const authorHandle = String(post.author?.handle || target.handle).trim();
      const uriParts = String(post.uri || '').split('/');
      const rkey = uriParts[uriParts.length - 1] || '';
      if (!rkey) continue;
      const id = `bsky:${authorHandle}:${rkey}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const postUrl = `https://bsky.app/profile/${authorHandle}/post/${rkey}`;
      const text = String(post.record?.text || '').replace(/\s+/g, ' ').trim();
      const normalized = normalizeSocialLibraryItem({
        id,
        url: postUrl,
        title: text ? text.slice(0, 120) : (extracted.kind === 'video' ? 'Bluesky Video' : 'Bluesky Photo'),
        thumbnail: extracted.thumbnail,
        thumbnails: extracted.thumbnails,
        kind: extracted.kind,
        mediaCount: extracted.mediaCount,
        mediaVariants: extracted.mediaVariants
      }, 'bsky', authorHandle);
      if (normalized) {
        items.push(normalized);
        pageItems.push(normalized);
      }
    }

    const nextCursor = typeof data?.cursor === 'string' ? data.cursor : '';
    const done = !nextCursor || nextCursor === cursor || page === limit;
    onProgress?.({page, pagesScanned, totalItems: items.length, items: pageItems, done});
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  }

  return {
    platform: 'bsky',
    creator: target.handle,
    profileUrl: target.url,
    pagesScanned,
    items
  };
}

function unescapeUrl(raw) {
  return String(raw || '').replace(/&amp;/g, '&').trim();
}

function extractRedditPost(d) {
  if (!d || typeof d !== 'object') return null;
  const id = String(d.id || '').trim();
  if (!id) return null;
  const permalink = d.permalink
    ? `https://www.reddit.com${d.permalink.startsWith('/') ? '' : '/'}${d.permalink}`
    : `https://www.reddit.com/comments/${id}/`;
  const title = String(d.title || '').replace(/\s+/g, ' ').trim();
  const creator = String(d.author || d.subreddit || '').trim();
  const fallbackThumb = /^https?:\/\//i.test(String(d.thumbnail || '')) ? unescapeUrl(d.thumbnail) : '';

  if (d.is_video && d.media?.reddit_video) {
    const rv = d.media.reddit_video;
    const variants = [];
    if (rv.hls_url) {
      variants.push({
        url: unescapeUrl(rv.hls_url),
        videoUrl: unescapeUrl(rv.hls_url),
        kind: 'video',
        quality: rv.height ? `${rv.height}p` : 'Auto',
        format: 'm3u8',
        thumbnail: fallbackThumb
      });
    }
    if (rv.fallback_url) {
      variants.push({
        url: unescapeUrl(rv.fallback_url),
        videoUrl: unescapeUrl(rv.fallback_url),
        kind: 'video',
        quality: rv.height ? `${rv.height}p` : 'Auto',
        format: 'mp4',
        thumbnail: fallbackThumb
      });
    }
    if (variants.length) {
      return normalizeSocialLibraryItem({
        id: `reddit:${id}`,
        url: permalink,
        title,
        thumbnail: fallbackThumb,
        thumbnails: fallbackThumb ? [fallbackThumb] : [],
        duration: rv.duration ?? '',
        views: d.score ?? '',
        kind: 'video',
        mediaCount: 1,
        mediaVariants: variants
      }, 'reddit', creator);
    }
  }

  if (d.is_gallery && d.media_metadata && typeof d.media_metadata === 'object') {
    const order = Array.isArray(d.gallery_data?.items)
      ? d.gallery_data.items.map(i => i?.media_id).filter(Boolean)
      : Object.keys(d.media_metadata);
    const slides = [];
    for (const mediaId of order) {
      const meta = d.media_metadata[mediaId];
      if (!meta || meta.status === 'failed') continue;
      const src = meta.s?.u || meta.s?.gif || '';
      const cleanUrl = unescapeUrl(src);
      if (!cleanUrl) continue;
      const thumb = unescapeUrl(meta.p?.[0]?.u || cleanUrl);
      slides.push({
        url: cleanUrl,
        videoUrl: cleanUrl,
        kind: 'image',
        quality: 'Photo',
        format: inferImageExt(cleanUrl, meta.m ? String(meta.m).split('/')[1] : ''),
        thumbnail: thumb
      });
    }
    if (slides.length) {
      return normalizeSocialLibraryItem({
        id: `reddit:${id}`,
        url: permalink,
        title,
        thumbnail: slides[0].thumbnail || slides[0].url,
        thumbnails: dedupeStrings(slides.map(s => s.thumbnail || s.url), 4),
        views: d.score ?? '',
        kind: slides.length > 1 ? 'carousel' : 'image',
        mediaCount: slides.length,
        mediaVariants: slides
      }, 'reddit', creator);
    }
  }

  const directUrl = unescapeUrl(d.url_overridden_by_dest || d.url || '');
  if (directUrl && (d.post_hint === 'image' || IMAGE_EXT_RE.test(directUrl))) {
    return normalizeSocialLibraryItem({
      id: `reddit:${id}`,
      url: permalink,
      title,
      thumbnail: fallbackThumb || directUrl,
      thumbnails: dedupeStrings([fallbackThumb, directUrl], 4),
      views: d.score ?? '',
      kind: 'image',
      mediaCount: 1,
      mediaVariants: [{
        url: directUrl,
        videoUrl: directUrl,
        kind: 'image',
        quality: 'Photo',
        format: inferImageExt(directUrl),
        thumbnail: fallbackThumb || directUrl
      }]
    }, 'reddit', creator);
  }

  return null;
}

export async function crawlRedditProfile(url, {
  fetchJson,
  onProgress,
  signal,
  maxPages = 10
} = {}) {
  const target = parseProfileTarget(url);
  if (!target || target.platform !== 'reddit') {
    throw Error('Not a valid Reddit profile or subreddit URL');
  }
  const requestJson = fetchJson || defaultFetchJson(signal);
  const limit = Math.max(1, Math.min(50, Number(maxPages) || 10));
  const baseEndpoint = target.kind === 'subreddit'
    ? `https://www.reddit.com/r/${encodeURIComponent(target.handle)}.json`
    : `https://www.reddit.com/user/${encodeURIComponent(target.handle)}/submitted.json`;

  const items = [];
  const seenIds = new Set();
  let after = '';
  let pagesScanned = 0;

  for (let page = 1; page <= limit; page++) {
    if (signal?.aborted) break;
    const endpoint = `${baseEndpoint}?limit=50&raw_json=1${after ? `&after=${encodeURIComponent(after)}` : ''}`;
    const data = await requestJson(endpoint);
    pagesScanned = page;
    const children = Array.isArray(data?.data?.children) ? data.data.children : [];
    const pageItems = [];

    for (const child of children) {
      const normalized = extractRedditPost(child?.data);
      if (!normalized || seenIds.has(normalized.id)) continue;
      seenIds.add(normalized.id);
      items.push(normalized);
      pageItems.push(normalized);
    }

    const nextAfter = typeof data?.data?.after === 'string' ? data.data.after : '';
    const done = !nextAfter || nextAfter === after || page === limit;
    onProgress?.({page, pagesScanned, totalItems: items.length, items: pageItems, done});
    if (!nextAfter || nextAfter === after) break;
    after = nextAfter;
  }

  return {
    platform: 'reddit',
    creator: target.handle,
    profileUrl: target.url,
    pagesScanned,
    items
  };
}
