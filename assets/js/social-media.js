import {expandHlsChoices} from './hls-playlist.js';

// Pure flat ES module shared by content scripts, background queue, offscreen
// worker, and Android resolver.html (zero Node or extension globals).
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

const PLATFORM_LABELS = Object.freeze({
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

const VIEWPORT_MANAGED_SITES = new Set(['x', 'missav', ...SOCIAL_PLATFORMS]);

const PLATFORM_ORIGINS = Object.freeze({
  instagram: 'https://www.instagram.com',
  facebook: 'https://www.facebook.com',
  threads: 'https://www.threads.net',
  tiktok: 'https://www.tiktok.com',
  reddit: 'https://www.reddit.com',
  bsky: 'https://bsky.app',
  pinterest: 'https://www.pinterest.com',
  linkedin: 'https://www.linkedin.com'
});

const MEDIA_CDN_RULES = Object.freeze({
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

const TIKTOK_VIDEO_HOST_RE = /^(?:v\d+[a-z0-9-]*|pull-[a-z0-9-]+)(?:\.[a-z0-9]{2,8})?\.tiktok\.com$/i;

const THUMBNAIL_CDN_RULES = Object.freeze({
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

const PINTEREST_HOST_RE = /^(?:[a-z0-9-]+\.)*pinterest\.(?:com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2})$/i;
const BLOCKED_MEDIA_EXT_RE = /\.(?:ts|m4s|mpd|m4a|mp3|aac|ogg|opus|wav|flac|jpe?g|png|webp|avif|gif|svg|ico|vtt|srt|css|js|mjs|html|htm|json|xml|txt|woff2?|ttf|otf)$/i;
const BLOCKED_IMAGE_EXT_RE = /\.(?:svg|html?|xhtml|xml|js|mjs|cjs|css|json|txt|ico|vtt|srt|mp4|webm|m3u8|mpd|ts|m4s|m4a|mp3|aac|ogg|opus|wav|flac|woff2?|ttf|otf|pdf|zip)$/i;
const STORY_IMAGE_FORMATS = new Set(['jpg', 'jpeg', 'webp', 'png']);
export const ALL_SOCIAL_IMAGE_FORMATS = Object.freeze(['jpg', 'jpeg', 'webp', 'png', 'avif', 'gif', 'bmp']);
const ALL_SOCIAL_IMAGE_FORMAT_SET = new Set(ALL_SOCIAL_IMAGE_FORMATS);
const AUDIO_ONLY_PATH_RE = /(?:^|[/_.-])(?:dash_?audio|cmaf_?audio|audio_?only|audio_?\d+k?)(?:[/_.-]|$)|(?:^|\/)audio(?:\/|$)/i;
const REDDIT_DASH_VIDEO_ONLY_RE = /^\/[^/]+\/(?:DASH|CMAF)_\d+\.mp4$/i;
const IG_SHORTCODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const MAX_VISITED = 50000;
const MAX_DEPTH = 32;
const MAX_PAYLOAD_TEXT = 16 * 1024 * 1024;
const MAX_JSON_OBJECTS = 512;
const SKIPPED_BOILERPLATE_KEYS = new Set([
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

function matchesDomain(host, domain) {
  return host === domain || host.endsWith('.' + domain);
}

function matchesHostRule(host, rule, site = '') {
  if (!rule || !host) return false;
  if (rule.exact.includes(host)) return true;
  if (rule.suffixes.some(domain => matchesDomain(host, domain))) return true;
  if ((site === 'tiktok' || rule === MEDIA_CDN_RULES.tiktok) && TIKTOK_VIDEO_HOST_RE.test(host)) return true;
  return false;
}

function parseHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

export function socialPlatform(value) {
  const url = parseHttpUrl(value);
  if (!url) return '';
  const host = url.hostname.toLowerCase();
  if (matchesDomain(host, 'instagram.com')) return 'instagram';
  if (matchesDomain(host, 'facebook.com') || host === 'fb.watch' || host === 'www.fb.watch') return 'facebook';
  if (matchesDomain(host, 'threads.net') || matchesDomain(host, 'threads.com')) return 'threads';
  if (matchesDomain(host, 'tiktok.com')) return 'tiktok';
  if (matchesDomain(host, 'reddit.com') || host === 'redd.it' || host === 'www.redd.it') return 'reddit';
  if (matchesDomain(host, 'bsky.app') && host !== 'video.bsky.app') return 'bsky';
  if (PINTEREST_HOST_RE.test(host) || host === 'pin.it' || host === 'www.pin.it') return 'pinterest';
  if (matchesDomain(host, 'linkedin.com')) return 'linkedin';
  return '';
}

export function socialPlatformLabel(value) {
  if (typeof value !== 'string' || !value) return '';
  const lower = value.toLowerCase();
  if (PLATFORM_LABELS[lower]) return PLATFORM_LABELS[lower];
  const site = socialPlatform(value);
  return site ? PLATFORM_LABELS[site] : '';
}

export function isSocialPage(value) {
  return Boolean(socialPlatform(value));
}

export function isViewportManagedSite(value) {
  return typeof value === 'string' && VIEWPORT_MANAGED_SITES.has(value.toLowerCase());
}

function parseCarouselIndex(url, fallback = 1) {
  const raw = url.searchParams.get('img_index') ?? url.searchParams.get('media_index');
  if (raw == null || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num >= 1 && num <= 10 ? num : null;
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function socialPost(value) {
  const url = parseHttpUrl(value);
  if (!url) return null;
  const site = socialPlatform(url.href);
  if (!site) return null;
  const host = url.hostname.toLowerCase();
  const path = url.pathname;

  if (site === 'instagram') {
    const highlightStory = path.match(/^\/stories\/highlights\/(\d+)\/(\d+)\/?$/i);
    if (highlightStory) {
      const [, bucketId, id] = highlightStory;
      return {
        site,
        id,
        code: id,
        bucketId,
        user: '',
        index: 1,
        kind: 'story',
        pageUrl: `https://www.instagram.com/stories/highlights/${bucketId}/${id}/`,
        key: `instagram:story:${id}`
      };
    }
    const highlightBucket = path.match(/^\/stories\/highlights\/(\d+)\/?$/i);
    if (highlightBucket) {
      const bucketId = highlightBucket[1];
      return {
        site,
        id: bucketId,
        code: bucketId,
        bucketId,
        user: '',
        isBucket: true,
        index: 1,
        kind: 'story',
        pageUrl: `https://www.instagram.com/stories/highlights/${bucketId}/`,
        key: `instagram:story:highlight:${bucketId}`
      };
    }
    const story = path.match(/^\/stories\/([A-Za-z0-9._-]+)\/(\d+)\/?$/);
    if (story && story[1].toLowerCase() !== 'highlights') {
      const [, user, id] = story;
      return {
        site,
        id,
        code: id,
        user,
        index: 1,
        kind: 'story',
        pageUrl: `https://www.instagram.com/stories/${user}/${id}/`,
        key: `instagram:story:${id}`
      };
    }
    const storyUser = path.match(/^\/stories\/([A-Za-z0-9._-]+)\/?$/);
    if (storyUser && storyUser[1].toLowerCase() !== 'highlights') {
      const user = storyUser[1];
      const lowerUser = user.toLowerCase();
      return {
        site,
        id: lowerUser,
        code: lowerUser,
        user,
        isBucket: true,
        index: 1,
        kind: 'story',
        pageUrl: `https://www.instagram.com/stories/${user}/`,
        key: `instagram:story:user:${lowerUser}`
      };
    }
    const post = path.match(/^\/(?:[A-Za-z0-9._-]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,64})\/?$/);
    if (!post) return null;
    const index = parseCarouselIndex(url, 1);
    if (index == null) return null;
    const rawKind = post[1] === 'reels' ? 'reel' : post[1];
    const code = post[2];
    const kind = rawKind === 'p' ? 'post' : rawKind;
    const suffix = rawKind === 'p' && index > 1 ? `?img_index=${index}` : '';
    return {
      site,
      id: code,
      code,
      index,
      kind,
      pageUrl: `https://www.instagram.com/${rawKind}/${code}/${suffix}`,
      key: `instagram:${code}:${index}`
    };
  }

  if (site === 'facebook') {
    if (host === 'fb.watch' || host === 'www.fb.watch') {
      const short = path.match(/^\/([A-Za-z0-9_-]{4,64})\/?$/);
      if (!short) return null;
      return {
        site,
        id: short[1],
        code: short[1],
        index: 1,
        kind: 'short',
        pageUrl: `https://fb.watch/${short[1]}/`,
        key: `facebook:watch:${short[1]}`
      };
    }
    const watchParam = url.searchParams.get('v');
    if (/^\/(?:watch(?:\/live)?|video\.php)\/?$/i.test(path) && watchParam && /^\d{4,25}$/.test(watchParam)) {
      return {
        site,
        id: watchParam,
        code: watchParam,
        index: 1,
        kind: 'watch',
        pageUrl: `https://www.facebook.com/watch/?v=${watchParam}`,
        key: `facebook:${watchParam}`
      };
    }
    const reel = path.match(/^\/reels?\/(\d{4,25})\/?$/);
    if (reel) {
      return {
        site,
        id: reel[1],
        code: reel[1],
        index: 1,
        kind: 'reel',
        pageUrl: `https://www.facebook.com/reel/${reel[1]}`,
        key: `facebook:${reel[1]}`
      };
    }
    const video = path.match(/^\/(?:[^/]+\/)?videos\/(?:[^/]+\/)?(\d{4,25})\/?$/);
    if (video) {
      return {
        site,
        id: video[1],
        code: video[1],
        index: 1,
        kind: 'video',
        pageUrl: `https://www.facebook.com/watch/?v=${video[1]}`,
        key: `facebook:${video[1]}`
      };
    }
    const storyCard = path.match(/^\/stories\/([A-Za-z0-9._~=%+-]{2,160})\/([A-Za-z0-9_=%+-]{4,160})\/?$/);
    if (storyCard && storyCard[1].toLowerCase() !== 'create') {
      const rawBucket = storyCard[1];
      const rawCard = storyCard[2];
      const decodedBucket = safeDecodeURIComponent(rawBucket);
      const decodedCard = safeDecodeURIComponent(rawCard);
      const bucketId = decodedBucket && !decodedBucket.includes('/') ? decodedBucket : rawBucket;
      const id = decodedCard && !decodedCard.includes('/') ? decodedCard : rawCard;
      return {
        site,
        id,
        code: id,
        bucketId,
        index: 1,
        kind: 'story',
        pageUrl: `https://www.facebook.com/stories/${bucketId}/${id}/`,
        key: `facebook:story:${id}`
      };
    }
    const storyBucket = path.match(/^\/stories\/([A-Za-z0-9._~=%+-]{4,160})\/?$/);
    if (storyBucket && storyBucket[1].toLowerCase() !== 'create') {
      const rawBucket = storyBucket[1];
      const decodedBucket = safeDecodeURIComponent(rawBucket);
      const bucketId = decodedBucket && !decodedBucket.includes('/') ? decodedBucket : rawBucket;
      return {
        site,
        id: bucketId,
        code: bucketId,
        bucketId,
        isBucket: true,
        index: 1,
        kind: 'story',
        pageUrl: `https://www.facebook.com/stories/${bucketId}/`,
        key: `facebook:story:bucket:${bucketId}`
      };
    }
    const share = path.match(/^\/share\/(v|r)\/([A-Za-z0-9_-]{4,128})\/?$/);
    if (share) {
      const shareKind = share[1];
      const id = share[2];
      return {
        site,
        id,
        code: id,
        index: 1,
        kind: shareKind === 'r' ? 'reel' : 'video',
        shareKind,
        pageUrl: `https://www.facebook.com/share/${shareKind}/${id}/`,
        key: `facebook:share:${shareKind}:${id}`
      };
    }
    const storyFbid = url.searchParams.get('story_fbid');
    if (storyFbid && /^[A-Za-z0-9_-]{4,128}$/.test(storyFbid)) {
      const ownerId = url.searchParams.get('id');
      const ownerSuffix = ownerId && /^\d+$/.test(ownerId) ? `&id=${ownerId}` : '';
      return {
        site,
        id: storyFbid,
        code: storyFbid,
        index: 1,
        kind: 'post',
        pageUrl: `https://www.facebook.com/permalink.php?story_fbid=${storyFbid}${ownerSuffix}`,
        key: `facebook:${storyFbid}`
      };
    }
    return null;
  }

  if (site === 'threads') {
    const post = path.match(/^\/(?:@([A-Za-z0-9._-]+)\/post|t)\/([A-Za-z0-9_-]{5,64})(?:\/media\/(\d+))?\/?$/);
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
      site,
      id: code,
      code,
      user: user || '',
      index,
      kind: 'post',
      pageUrl: `https://www.threads.net/${base}${index > 1 ? `?img_index=${index}` : ''}`,
      key: `threads:${code}:${index}`
    };
  }

  if (site === 'tiktok') {
    if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') {
      const short = path.match(/^\/([A-Za-z0-9_-]{4,64})\/?$/);
      if (!short) return null;
      return {
        site,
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
        site,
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
        site,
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
        site,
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
        site,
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
        site,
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

  if (site === 'reddit') {
    if (host === 'redd.it' || host === 'www.redd.it') {
      const short = path.match(/^\/([a-z0-9]{4,12})\/?$/i);
      if (!short) return null;
      const id = short[1].toLowerCase();
      return {
        site,
        id,
        code: id,
        index: 1,
        kind: 'post',
        pageUrl: `https://www.reddit.com/comments/${id}/`,
        key: `reddit:${id}`
      };
    }
    const comments = path.match(/^\/(?:(?:r|user|u)\/([^/]+)\/)?comments\/([a-z0-9]{4,12})(?:\/|$)/i);
    if (!comments) return null;
    const id = comments[2].toLowerCase();
    return {
      site,
      id,
      code: id,
      index: 1,
      kind: 'post',
      pageUrl: `https://www.reddit.com/comments/${id}/`,
      key: `reddit:${id}`
    };
  }

  if (site === 'bsky') {
    const post = path.match(/^\/profile\/([^/]+)\/post\/([A-Za-z0-9._~-]{4,64})\/?$/);
    if (!post) return null;
    const actor = safeDecodeURIComponent(post[1]).toLowerCase();
    const rkey = post[2];
    if (!actor || !/^(?:did:[a-z0-9]+:[a-z0-9._:%-]+|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)$/i.test(actor)) {
      return null;
    }
    return {
      site,
      id: `${actor}:${rkey}`,
      code: rkey,
      actor,
      rkey,
      index: 1,
      kind: 'post',
      pageUrl: `https://bsky.app/profile/${actor}/post/${rkey}`,
      key: `bsky:${actor}:${rkey}`
    };
  }

  if (site === 'pinterest') {
    if (host === 'pin.it' || host === 'www.pin.it') {
      const short = path.match(/^\/([A-Za-z0-9_-]{4,32})\/?$/);
      if (!short) return null;
      return {
        site,
        id: short[1],
        code: short[1],
        index: 1,
        kind: 'short',
        pageUrl: `https://pin.it/${short[1]}`,
        key: `pinterest:short:${short[1]}`
      };
    }
    const pin = path.match(/^\/pin\/(?:[^/]*--)?(\d{5,30})\/?$/);
    if (!pin) return null;
    return {
      site,
      id: pin[1],
      code: pin[1],
      index: 1,
      kind: 'pin',
      pageUrl: `https://www.pinterest.com/pin/${pin[1]}/`,
      key: `pinterest:${pin[1]}`
    };
  }

  if (site === 'linkedin') {
    const decodedPath = safeDecodeURIComponent(path);
    const urnMatch = decodedPath.match(/^\/(?:embed\/)?feed\/update\/urn:li:(activity|ugcPost|share):(\d{8,25})\/?$/);
    if (urnMatch) {
      const [, urnType, id] = urnMatch;
      return {
        site,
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
        site,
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

  return null;
}

export function socialVideoKey(value) {
  const post = socialPost(value);
  return post ? post.key : '';
}

function metaEfgTag(url) {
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

function isAudioOnlyMetaEfg(url) {
  const tag = metaEfgTag(url);
  return /audio/i.test(tag) && !/(?:video|avc|hevc|vp9|h264|h265)/i.test(tag);
}

function isVideoMetaEfg(url) {
  const tag = metaEfgTag(url);
  return /(?:xpv_progressive|sve_(?:hd|sd)|video|avc|hevc|vp9|h264|h265)/i.test(tag);
}

function isAudioOnlyMediaUrl(url) {
  if (AUDIO_ONLY_PATH_RE.test(url.pathname)) return true;
  const mime = String(url.searchParams.get('mime_type') || url.searchParams.get('mimetype') || url.searchParams.get('type') || '');
  if (/^audio(?:[/_-]|$)/i.test(mime)) return true;
  if (url.searchParams.get('is_audio') === '1' || /^(?:1|true)$/i.test(url.searchParams.get('audio_only') || '')) return true;
  if (isAudioOnlyMetaEfg(url)) return true;
  return false;
}

export function socialMediaUrl(value, site, {allowAudio = false} = {}) {
  if (typeof value !== 'string' || !value.trim()) return '';
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  if (!url.pathname || url.pathname === '/') return '';

  const host = url.hostname.toLowerCase();
  if (site) {
    const rule = MEDIA_CDN_RULES[site];
    if (!rule || !matchesHostRule(host, rule)) return '';
  } else {
    const matched = SOCIAL_PLATFORMS.some(platform => matchesHostRule(host, MEDIA_CDN_RULES[platform]));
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
  const isTikTok = site === 'tiktok' || (!site && matchesHostRule(host, MEDIA_CDN_RULES.tiktok));
  const isLinkedIn = site === 'linkedin' || (!site && matchesHostRule(host, MEDIA_CDN_RULES.linkedin));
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

export function isStoryImageFormat(format) {
  return STORY_IMAGE_FORMATS.has(String(format || '').toLowerCase().trim());
}

export function isSocialImageFormat(format) {
  return ALL_SOCIAL_IMAGE_FORMAT_SET.has(String(format || '').toLowerCase().trim());
}

function normalizeStoryImageFormat(format = '', url = '') {
  const fmt = String(format || '').toLowerCase().trim();
  if (fmt === 'webp') return 'webp';
  if (fmt === 'png') return 'png';
  if (fmt === 'jpg' || fmt === 'jpeg') return 'jpg';
  const u = String(url || '');
  if (/\.webp(?:[?#]|$)/i.test(u) || /[?&](?:format|fm|f)=webp\b/i.test(u) || /~tplv-[^/?#]*\.webp/i.test(u)) return 'webp';
  if (/\.png(?:[?#]|$)/i.test(u) || /[?&](?:format|fm|f)=png\b/i.test(u) || /~tplv-[^/?#]*\.png/i.test(u)) return 'png';
  return 'jpg';
}

export function socialImageUrl(value, site) {
  if (typeof value !== 'string' || !value.trim()) return '';
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  if (!url.pathname || url.pathname === '/') return '';
  const host = url.hostname.toLowerCase();
  if (site) {
    const rule = THUMBNAIL_CDN_RULES[site];
    if (!rule || !matchesHostRule(host, rule)) return '';
  } else {
    const matched = SOCIAL_PLATFORMS.some(platform => matchesHostRule(host, THUMBNAIL_CDN_RULES[platform]));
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

export function socialThumbnailUrl(value, site) {
  if (typeof value !== 'string' || !value.trim()) return '';
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  const host = url.hostname.toLowerCase();
  if (site) {
    const rule = THUMBNAIL_CDN_RULES[site];
    if (!rule || !matchesHostRule(host, rule)) return '';
  } else {
    const matched = SOCIAL_PLATFORMS.some(platform => matchesHostRule(host, THUMBNAIL_CDN_RULES[platform]));
    if (!matched) return '';
  }
  return url.href;
}

export function parseSocialPayloadText(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_PAYLOAD_TEXT) return [];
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
    if (objects.length >= MAX_JSON_OBJECTS) break;
    const line = stripPrefix(rawLine);
    if (!line || (line[0] !== '{' && line[0] !== '[')) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') objects.push(parsed);
    } catch {}
  }
  if (objects.length) return objects;

  // Fallback scanner for concatenated JSON objects without newline separators.
  let start = -1, depth = 0, inString = false, escaped = false;
  for (let i = 0; i < cleaned.length && objects.length < MAX_JSON_OBJECTS; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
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

function instagramShortcodeToId(code) {
  if (typeof code !== 'string' || !code || code.length > 20) return '';
  let id = 0n;
  for (const ch of code) {
    const idx = IG_SHORTCODE_ALPHABET.indexOf(ch);
    if (idx < 0) return '';
    id = id * 64n + BigInt(idx);
  }
  return id.toString();
}

function unescapeHtmlEntities(value) {
  return String(value || '')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x2f;|&#47;/gi, '/')
    .replace(/&amp;/gi, '&');
}

function defaultHeaders(site) {
  const origin = PLATFORM_ORIGINS[site];
  return origin ? {Origin: origin, Referer: origin + '/'} : {};
}

function cleanText(value, limit = 160) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function formatFromUrl(url, hint = '') {
  if (/m3u8|hls|mpegurl/i.test(String(hint || '')) || /\.m3u8(?:[?#]|$)/i.test(url) || /[?&](?:mime_type|mimetype|type)=[^&]*mpegurl/i.test(String(url || ''))) return 'm3u8';
  if (/webm/i.test(String(hint || '')) || /\.webm(?:[?#]|$)/i.test(url)) return 'webm';
  return 'mp4';
}

function qualityFromDimensions(width, height, hint = '') {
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

function qualityFromUrl(videoUrl) {
  try {
    const {pathname} = new URL(videoUrl);
    const dims = pathname.match(/\/(\d{3,4})x(\d{3,4})\//);
    if (dims) return Math.min(Number(dims[1]), Number(dims[2]));
    const res = pathname.match(/(?:^|[/_.-])(?:res_?|mp4-|v_?)?(2160|1440|1080|720|540|480|360|240|144)p?(?:[/_.-]|$)/i);
    if (res) return Number(res[1]);
  } catch {}
  return 'Auto';
}

function buildTitle(site, idOrCode, rawTitle, slideSuffix = '') {
  const label = PLATFORM_LABELS[site] || site;
  const caption = cleanText(rawTitle, 160) || 'Video';
  return `${label} ${idOrCode} - ${caption}${slideSuffix}`;
}

function isRedditDashVideoOnly(videoUrl) {
  try {
    const parsed = new URL(videoUrl);
    return parsed.hostname.toLowerCase() === 'v.redd.it' && REDDIT_DASH_VIDEO_ONLY_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

function finalizeVariants(site, foundMap) {
  let items = [...foundMap.values()];
  if (site === 'reddit') {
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

function createCollector(post) {
  const found = new Map();
  const headers = defaultHeaders(post.site);
  return {
    add({videoUrl, quality, format, title, thumbnail, pageUrl, mediaKind, bucketId, user, slideIndex, slideCount}) {
      const isImage = mediaKind === 'image' || isStoryImageFormat(format);
      const targetPageUrl = pageUrl || post.pageUrl;
      const targetPost = targetPageUrl === post.pageUrl ? post : (socialPost(targetPageUrl) || post);
      let validUrl = '';
      let resolvedFormat = '';
      let resolvedQuality = 'Auto';

      if (isImage) {
        if (post.kind !== 'story' && targetPost.kind !== 'story') return false;
        validUrl = socialImageUrl(videoUrl, post.site);
        if (!validUrl) return false;
        resolvedFormat = normalizeStoryImageFormat(format, validUrl);
        resolvedQuality = (typeof quality === 'number' && quality > 0)
          ? quality
          : qualityFromDimensions(0, 0, quality) !== 'Auto'
            ? qualityFromDimensions(0, 0, quality)
            : 'Photo';
      } else {
        validUrl = socialMediaUrl(videoUrl, post.site);
        if (!validUrl) return false;
        resolvedFormat = formatFromUrl(validUrl, format);
        resolvedQuality = (typeof quality === 'number' && quality > 0)
          ? quality
          : qualityFromDimensions(0, 0, quality) !== 'Auto'
            ? qualityFromDimensions(0, 0, quality)
            : qualityFromUrl(validUrl);
      }

      const thumb = socialThumbnailUrl(unescapeHtmlEntities(thumbnail || (isImage ? validUrl : '')), post.site) || (isImage ? validUrl : '');
      const existing = found.get(validUrl);
      const finalTitle = title || existing?.title || buildTitle(post.site, targetPost.code || targetPost.id || post.code || post.id, '');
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
      return finalizeVariants(post.site, found);
    }
  };
}

function extractSanitizedRecord(obj, post, collector) {
  if (!obj || obj.site !== post.site || !Array.isArray(obj.variants)) return false;
  const recPost = obj.pageUrl ? socialPost(obj.pageUrl) : null;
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
      title: obj.title || buildTitle(post.site, obj.code || obj.id || post.code || post.id, ''),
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

function pickHighestResPolarisImage(item, site) {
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
    const valid = socialImageUrl(unescapeHtmlEntities(cand.url), site);
    if (!valid) continue;
    const score = cand.width > 0 && cand.height > 0 ? cand.width * cand.height : Math.max(cand.width, cand.height);
    if (!best || score > bestScore) {
      bestScore = score;
      best = {
        url: valid,
        quality: cand.width > 0 || cand.height > 0 ? qualityFromDimensions(cand.width, cand.height) : 'Photo',
        format: normalizeStoryImageFormat('', valid)
      };
    }
  }
  return best;
}

function extractMuxedDashVariants(xml, site) {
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
    const videoUrl = socialMediaUrl(unescapeHtmlEntities(baseMatch[1].trim()), site);
    if (!videoUrl) continue;
    const width = Number(attrs.match(/\bwidth\s*=\s*["'](\d+)["']/i)?.[1]) || 0;
    const height = Number(attrs.match(/\bheight\s*=\s*["'](\d+)["']/i)?.[1]) || 0;
    out.push({videoUrl, quality: qualityFromDimensions(width, height), format: formatFromUrl(videoUrl)});
    if (out.length >= 12) break;
  }
  return out;
}

function extractPolarisItem(item, post, collector, rawCaption, slideCount = 1, meta = {}) {
  if (!item || typeof item !== 'object') return 0;
  const thumb =
    item.image_versions2?.candidates?.[0]?.url ||
    item.display_url ||
    item.thumbnail_src ||
    item.poster ||
    '';
  const slideSuffix = slideCount > 1 ? ` - Video ${post.index}` : '';
  const title = buildTitle(post.site, meta.idOverride || post.code || post.id, rawCaption || item.accessibility_caption || item.title || '', slideSuffix);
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
  if (Array.isArray(item.video_versions)) {
    for (const v of item.video_versions.slice(0, 16)) {
      if (!v || typeof v !== 'object') continue;
      const rawUrl = typeof (v.url || v.src) === 'string' ? unescapeHtmlEntities(v.url || v.src) : '';
      if (rawUrl && collector.add({
        videoUrl: rawUrl,
        quality: qualityFromDimensions(v.width, v.height, v.type),
        format: formatFromUrl(rawUrl),
        ...common
      })) videoCount++;
    }
  }
  if (Array.isArray(item.video_resources)) {
    for (const v of item.video_resources.slice(0, 16)) {
      if (!v || typeof v !== 'object') continue;
      const rawUrl = typeof (v.src || v.url) === 'string' ? unescapeHtmlEntities(v.src || v.url) : '';
      if (rawUrl && collector.add({
        videoUrl: rawUrl,
        quality: qualityFromDimensions(v.config_width || v.width, v.config_height || v.height),
        format: formatFromUrl(rawUrl),
        ...common
      })) videoCount++;
    }
  }
  if (typeof item.video_url === 'string') {
    const rawUrl = unescapeHtmlEntities(item.video_url);
    if (collector.add({
      videoUrl: rawUrl,
      quality: qualityFromDimensions(
        item.dimensions?.width || item.original_width,
        item.dimensions?.height || item.original_height
      ),
      format: 'mp4',
      ...common
    })) videoCount++;
  }
  for (const hlsField of [item.video_hls_url, item.hls_url, item.hls_playlist_url, item.playback_url, item.manifest_url]) {
    if (typeof hlsField === 'string' && (/\.m3u8(?:[?#]|$)/i.test(hlsField) || hlsField === item.video_hls_url || hlsField === item.hls_url || hlsField === item.hls_playlist_url)) {
      if (collector.add({videoUrl: unescapeHtmlEntities(hlsField), quality: 'Auto', format: 'm3u8', ...common})) videoCount++;
    }
  }
  for (const dash of [item.video_dash_manifest, item.dash_manifest, item.dash_info?.video_dash_manifest]) {
    if (typeof dash === 'string') {
      for (const variant of extractMuxedDashVariants(dash, post.site)) {
        if (collector.add({...variant, ...common})) videoCount++;
      }
    }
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

function extractInstagramOrThreads(obj, post, collector, expectedPk) {
  if (post.site === 'instagram' && post.kind === 'story' && Array.isArray(obj.items)) {
    const highlightMatch = String(obj.id || '').match(/^highlight:(\d+)$/i);
    const isHighlight = Boolean(highlightMatch || obj.reel_type === 'highlight_reel');
    const highlightId = highlightMatch
      ? highlightMatch[1]
      : (isHighlight && /^\d+$/.test(String(obj.id || '')) ? String(obj.id) : '');
    const containerUser = String(obj.user?.username || obj.owner?.username || '').replace(/[^A-Za-z0-9._-]/g, '');
    const isExplicitStoryContainer = Boolean(
      isHighlight ||
      obj.reel_type ||
      obj.latest_reel_media ||
      obj.cover_media ||
      obj.seen != null ||
      obj.expiring_at != null ||
      obj.can_reply != null ||
      obj.has_besties_media != null ||
      obj.muted != null ||
      obj.story_cta != null ||
      /^reel:/i.test(String(obj.id || '')) ||
      obj.__typename === 'XDTReelDict' ||
      obj.__typename === 'XDTReelsMedia' ||
      obj.items.some(it => it && typeof it === 'object' && it.product_type === 'story')
    );
    const hasUserHeader = Boolean(containerUser || obj.user?.pk || obj.owner?.pk);
    if (isExplicitStoryContainer || hasUserHeader) {
      const bucketMatches = Boolean(
        post.isBucket && (
          (post.bucketId && highlightId && highlightId === post.bucketId) ||
          (post.user && containerUser && containerUser.toLowerCase() === post.user.toLowerCase())
        )
      );
      const list = obj.items.slice(0, 64);
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || typeof item !== 'object') continue;
        if (!isExplicitStoryContainer && (item.product_type === 'feed' || item.product_type === 'clips' || item.product_type === 'carousel_container')) {
          continue;
        }
        const pk = String(item.pk || item.id || '').split('_')[0];
        if (!/^\d{5,30}$/.test(pk)) continue;
        if (!bucketMatches && (post.isBucket || pk !== post.id)) continue;
        const itemUser = containerUser || String(item.user?.username || item.owner?.username || post.user || '').replace(/[^A-Za-z0-9._-]/g, '');
        const pageUrl = highlightId
          ? `https://www.instagram.com/stories/highlights/${highlightId}/${pk}/`
          : `https://www.instagram.com/stories/${itemUser || 'story'}/${pk}/`;
        const caption = item.caption?.text || item.accessibility_caption || obj.title || (itemUser ? `${itemUser} story` : 'Story');
        extractPolarisItem(item, post, collector, caption, 1, {
          idOverride: pk,
          pageUrl,
          bucketId: highlightId,
          user: itemUser,
          slideIndex: i + 1,
          slideCount: list.length
        });
      }
    }
  }

  const code = String(obj.code || obj.shortcode || '');
  const pk = String(obj.pk || obj.id || '').split('_')[0];
  let matched = false;
  if (post.kind === 'story') {
    matched = Boolean(!post.isBucket && pk && pk === post.id);
  } else {
    matched = Boolean(
      (code && code === post.code) ||
      (expectedPk && pk && pk === expectedPk)
    );
  }
  if (!matched) return;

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
    if (target) extractPolarisItem(target, post, collector, caption, carousel.length);
    return;
  }

  if (post.index > 1) return;
  const user = String(obj.user?.username || obj.owner?.username || post.user || '').replace(/[^A-Za-z0-9._-]/g, '');
  extractPolarisItem(obj, post, collector, caption, 1, post.kind === 'story' ? {user, bucketId: post.bucketId || ''} : {});
}

function collectFacebookAttachmentMedia(card) {
  const out = [];
  const push = node => {
    if (node && typeof node === 'object') out.push(node);
  };
  if (Array.isArray(card.attachments)) {
    for (const att of card.attachments.slice(0, 16)) {
      if (!att || typeof att !== 'object') continue;
      push(att.media);
      push(att.styles?.attachment?.media);
      const subSources = [
        att.subattachments,
        att.subattachments?.nodes,
        Array.isArray(att.subattachments?.edges) ? att.subattachments.edges.map(e => e?.node) : null,
        att.styles?.attachment?.all_subattachments?.nodes
      ];
      for (const list of subSources) {
        if (!Array.isArray(list)) continue;
        for (const sub of list.slice(0, 16)) {
          if (!sub || typeof sub !== 'object') continue;
          push(sub.media || sub);
        }
      }
    }
  }
  push(card.media);
  push(card.video);
  return out;
}

function pickHighestResFacebookPhoto(nodes) {
  const candidates = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    for (const field of ['full_width_image', 'viewer_image', 'photo_image', 'image', 'large_share_image', 'preview_image']) {
      const val = node[field];
      if (!val) continue;
      if (typeof val === 'string') {
        candidates.push({url: val, width: Number(node.original_width || node.width) || 0, height: Number(node.original_height || node.height) || 0});
      } else if (typeof val === 'object') {
        const u = val.uri || val.url;
        if (typeof u === 'string') {
          candidates.push({url: u, width: Number(val.width || node.original_width || node.width) || 0, height: Number(val.height || node.original_height || node.height) || 0});
        }
      }
    }
  }
  let best = null;
  let bestScore = -1;
  for (const cand of candidates) {
    const valid = socialImageUrl(unescapeHtmlEntities(cand.url), 'facebook');
    if (!valid) continue;
    const score = cand.width > 0 && cand.height > 0 ? cand.width * cand.height : Math.max(cand.width, cand.height);
    if (!best || score > bestScore) {
      bestScore = score;
      best = {
        url: valid,
        quality: cand.width > 0 || cand.height > 0 ? qualityFromDimensions(cand.width, cand.height) : 'Photo',
        format: normalizeStoryImageFormat('', valid)
      };
    }
  }
  return best;
}

function collectFacebookVideoUrls(node, post, collector, title, thumbnail, depth = 0, seen = new WeakSet(), meta = {}) {
  if (!node || typeof node !== 'object' || depth > 8 || seen.has(node)) return 0;
  seen.add(node);

  let added = 0;
  const common = {
    title,
    thumbnail,
    pageUrl: meta.pageUrl || post.pageUrl,
    bucketId: meta.bucketId || '',
    user: meta.user || '',
    slideIndex: meta.slideIndex || 0,
    slideCount: meta.slideCount || 0
  };
  const w = Number(node.original_width || node.width) || 0;
  const h = Number(node.original_height || node.height) || 0;
  const hdQ = h >= 720 ? qualityFromDimensions(w, h) : 720;
  const sdQ = h > 0 && h < 720 ? qualityFromDimensions(w, h) : 360;

  const directFields = [
    ['browser_native_hd_url', hdQ, 'mp4'],
    ['playable_url_quality_hd', hdQ, 'mp4'],
    ['hd_src_no_ratelimit', hdQ, 'mp4'],
    ['hd_src', hdQ, 'mp4'],
    ['browser_native_sd_url', sdQ, 'mp4'],
    ['playable_url', sdQ, 'mp4'],
    ['sd_src_no_ratelimit', sdQ, 'mp4'],
    ['sd_src', sdQ, 'mp4'],
    ['hls_url', 'Auto', 'm3u8'],
    ['hls_playlist_url', 'Auto', 'm3u8']
  ];
  for (const [field, quality, format] of directFields) {
    if (typeof node[field] === 'string' && node[field]) {
      if (collector.add({videoUrl: unescapeHtmlEntities(node[field]), quality, format, ...common})) added++;
    }
  }

  if (Array.isArray(node.progressive_urls)) {
    for (const entry of node.progressive_urls.slice(0, 16)) {
      if (!entry || typeof entry !== 'object') continue;
      const rawUrl = entry.progressive_url || entry.url;
      if (typeof rawUrl !== 'string') continue;
      const metaObj = entry.metadata || {};
      const quality = qualityFromDimensions(metaObj.width, metaObj.height, metaObj.quality || entry.quality || '');
      if (collector.add({videoUrl: unescapeHtmlEntities(rawUrl), quality, format: 'mp4', ...common})) added++;
    }
  }

  if (Array.isArray(node.dash_manifests)) {
    for (const entry of node.dash_manifests.slice(0, 8)) {
      if (typeof entry?.manifest_xml === 'string') {
        for (const variant of extractMuxedDashVariants(entry.manifest_xml, 'facebook')) {
          if (collector.add({...variant, ...common})) added++;
        }
      }
    }
  }
  for (const dash of [node.dash_manifest, node.dash_manifest_xml_string, node.video_dash_manifest]) {
    if (typeof dash === 'string') {
      for (const variant of extractMuxedDashVariants(dash, 'facebook')) {
        if (collector.add({...variant, ...common})) added++;
      }
    }
  }

  const subKeys = [
    'videoDeliveryLegacyFields',
    'videoDeliveryResponseFragment',
    'videoDeliveryResponseResult',
    'media',
    'video',
    'playable_video',
    'video_data',
    'short_form_video_context',
    'video_grid_renderer'
  ];
  for (const key of subKeys) {
    const child = node[key];
    if (!child || typeof child !== 'object') continue;
    // Do not cross into a nested object explicitly belonging to another video ID.
    const childId = String(child.id || child.video_id || '');
    if (post.kind !== 'story' && childId && /^\d{4,25}$/.test(childId) && /^\d{4,25}$/.test(post.id) && childId !== post.id) continue;
    added += collectFacebookVideoUrls(child, post, collector, title, thumbnail, depth + 1, seen, meta);
  }
  return added;
}

function extractFacebookStoryCard(card, post, collector, {bucketId = '', user = '', slideIndex = 0, slideCount = 0} = {}) {
  const cardId = String(card.id || card.story_card_id || post.id || '');
  if (!cardId) return;
  const mediaNodes = collectFacebookAttachmentMedia(card);
  const rawTitle =
    card.title?.text ||
    (typeof card.title === 'string' ? card.title : '') ||
    card.message?.text ||
    card.accessibility_caption ||
    mediaNodes.find(m => m?.title?.text || m?.accessibility_caption)?.title?.text ||
    mediaNodes.find(m => m?.accessibility_caption)?.accessibility_caption ||
    (user ? `${user} story` : 'Story');
  const title = buildTitle('facebook', cardId, rawTitle);
  const thumb =
    card.preferred_thumbnail?.image?.uri ||
    card.thumbnailImage?.uri ||
    card.poster_image?.uri ||
    card.preview_image?.uri ||
    mediaNodes.map(m =>
      m?.preferred_thumbnail?.image?.uri ||
      m?.thumbnailImage?.uri ||
      m?.poster_image?.uri ||
      m?.preview_image?.uri ||
      m?.image?.uri ||
      m?.photo_image?.uri ||
      m?.viewer_image?.uri ||
      m?.full_width_image?.uri ||
      ''
    ).find(Boolean) ||
    '';
  const resolvedBucket = bucketId || post.bucketId || '';
  const pageUrl = resolvedBucket
    ? `https://www.facebook.com/stories/${resolvedBucket}/${cardId}/`
    : `https://www.facebook.com/stories/${cardId}/`;
  const meta = {pageUrl, bucketId: resolvedBucket, user, slideIndex, slideCount};

  let videoCount = collectFacebookVideoUrls(card, post, collector, title, thumb, 0, new WeakSet(), meta);
  for (const media of mediaNodes) {
    videoCount += collectFacebookVideoUrls(media, post, collector, title, thumb, 0, new WeakSet(), meta);
  }
  if (!videoCount) {
    const photo = pickHighestResFacebookPhoto([card, ...mediaNodes]);
    if (photo) {
      collector.add({
        videoUrl: photo.url,
        quality: photo.quality,
        format: photo.format,
        mediaKind: 'image',
        title,
        thumbnail: photo.url,
        pageUrl,
        bucketId: resolvedBucket,
        user,
        slideIndex,
        slideCount
      });
    }
  }
}

function extractFacebook(obj, post, collector) {
  if (post.kind === 'story') {
    const unified = obj.unified_stories;
    const cards = Array.isArray(unified?.edges)
      ? unified.edges.map(e => e?.node).filter(Boolean)
      : Array.isArray(unified?.nodes)
        ? unified.nodes.filter(Boolean)
        : null;
    if (cards && cards.length) {
      const rawBucketId = String(obj.id || obj.bucket_id || '');
      const ownerId = String(obj.story_bucket_owner?.id || obj.owner?.id || '');
      const bucketMatches = Boolean(
        post.isBucket && (
          (rawBucketId && (rawBucketId === post.bucketId || rawBucketId === post.id)) ||
          (ownerId && (ownerId === post.bucketId || ownerId === post.id))
        )
      );
      const bucketId = (post.bucketId && (post.bucketId === rawBucketId || post.bucketId === ownerId))
        ? post.bucketId
        : (rawBucketId || ownerId);
      const user = String(obj.story_bucket_owner?.name || obj.story_bucket_owner?.short_name || obj.owner?.name || '').trim();
      const list = cards.slice(0, 64);
      for (let i = 0; i < list.length; i++) {
        const card = list[i];
        if (!card || typeof card !== 'object') continue;
        const cardId = String(card.id || card.story_card_id || '');
        const cardUrlMatch = [card.permalink_url, card.url].some(u => typeof u === 'string' && socialPost(u)?.key === post.key);
        if (!bucketMatches && cardId !== post.id && !cardUrlMatch) continue;
        extractFacebookStoryCard(card, post, collector, {bucketId, user, slideIndex: i + 1, slideCount: list.length});
      }
      return;
    }
    if (post.isBucket || obj.unified_stories || obj.story_bucket_owner) return;
  }

  const candidates = [
    obj.id,
    obj.video_id,
    obj.videoId,
    obj.playable_id,
    obj.story_fbid,
    obj.legacy_attachment_id,
    obj.media_id
  ].map(v => (v == null ? '' : String(v)));

  let matched = candidates.some(id => id && id === post.id);
  if (!matched) {
    for (const field of [obj.permalink_url, obj.url, obj.wwwURL, obj.shareable_url]) {
      if (typeof field === 'string') {
        const parsed = socialPost(field);
        if (parsed && parsed.key === post.key) {
          matched = true;
          break;
        }
      }
    }
  }
  if (!matched) return;

  if (post.kind === 'story') {
    if (post.isBucket || obj.__typename === 'User' || obj.__typename === 'Page') return;
    const user = String(obj.story_bucket_owner?.name || obj.owner?.name || obj.actors?.[0]?.name || '').trim();
    extractFacebookStoryCard(obj, post, collector, {bucketId: post.bucketId || '', user});
    return;
  }

  const rawTitle =
    obj.title?.text ||
    (typeof obj.title === 'string' ? obj.title : '') ||
    obj.name ||
    obj.message?.text ||
    obj.savable_description?.text ||
    obj.description?.text ||
    '';
  const title = buildTitle('facebook', post.id, rawTitle);
  const thumb =
    obj.preferred_thumbnail?.image?.uri ||
    obj.thumbnailImage?.uri ||
    obj.poster_image?.uri ||
    obj.preview_image?.uri ||
    obj.thumbnail_url ||
    '';

  collectFacebookVideoUrls(obj, post, collector, title, thumb);
}

function firstUrlFromList(value, site) {
  if (typeof value === 'string') return socialMediaUrl(value, site);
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
    const valid = socialMediaUrl(item, site);
    if (valid) return valid;
  }
  return '';
}

function firstImageFromTikTokList(value) {
  if (typeof value === 'string') return socialImageUrl(value, 'tiktok');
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
    const valid = socialImageUrl(item, 'tiktok');
    if (valid) return valid;
  }
  return '';
}

function extractTikTok(obj, post, collector) {
  const id = String(obj.id || obj.aweme_id || obj.itemId || '');
  let matched = Boolean(id && id === post.id);
  if (!matched && post.kind === 'short' && typeof obj.share_url === 'string') {
    matched = socialPost(obj.share_url)?.key === post.key;
  }
  if (!matched) return;
  const video = obj.video && typeof obj.video === 'object' ? obj.video : null;
  const isStoryItem = Boolean(
    post.kind === 'story' ||
    obj.isStory ||
    obj.is_story ||
    obj.story_ttl ||
    Number(obj.aweme_type) === 40 ||
    Number(obj.awemeType) === 40
  );
  if (!video && !isStoryItem) return;

  const title = buildTitle('tiktok', id || post.id, obj.desc || obj.title || '');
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
    const baseQuality = qualityFromDimensions(video.width, video.height, video.ratio || '');
    const bitrates = Array.isArray(video.bitrateInfo)
      ? video.bitrateInfo
      : Array.isArray(video.bit_rate)
        ? video.bit_rate
        : [];

    for (const entry of bitrates.slice(0, 16)) {
      if (!entry || typeof entry !== 'object') continue;
      const playAddr = entry.PlayAddr || entry.play_addr;
      const validUrl = firstUrlFromList(playAddr, 'tiktok');
      if (!validUrl) continue;
      const q = qualityFromDimensions(
        playAddr?.Width || playAddr?.width || video.width,
        playAddr?.Height || playAddr?.height || video.height,
        entry.GearName || entry.gear_name || ''
      );
      if (collector.add({videoUrl: validUrl, quality: q !== 'Auto' ? q : baseQuality, format: formatFromUrl(validUrl), title, thumbnail: thumb, user: author})) {
        videoCount++;
      }
    }

    for (const field of [video.playAddr, video.play_addr, video.PlayAddrStruct, video.play_addr_struct, video.downloadAddr, video.download_addr, video.PlayAddrHls, video.play_addr_hls, video.hls_url]) {
      const validUrl = firstUrlFromList(field, 'tiktok');
      if (validUrl) {
        if (collector.add({videoUrl: validUrl, quality: baseQuality, format: formatFromUrl(validUrl, field === video.PlayAddrHls || field === video.play_addr_hls || field === video.hls_url ? 'm3u8' : ''), title, thumbnail: thumb, user: author})) {
          videoCount++;
        }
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
        firstImageFromTikTokList(img.imageURL) ||
        firstImageFromTikTokList(img.display_image) ||
        firstImageFromTikTokList(img.owner_watermark_image) ||
        firstImageFromTikTokList(img.url_list);
      if (!validImg) continue;
      const q = qualityFromDimensions(img.imageWidth || img.width, img.imageHeight || img.height);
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

function extractRedditPackagedMedia(packaged, post, collector, title, thumb) {
  const perms = packaged?.playbackMp4s?.permutations;
  if (!Array.isArray(perms)) return;
  for (const perm of perms.slice(0, 16)) {
    const src = perm?.source;
    if (!src || typeof src.url !== 'string') continue;
    const q = qualityFromDimensions(src.dimensions?.width, src.dimensions?.height, src.url);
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
    const q = qualityFromDimensions(rv.width, rv.height, fallbackUrl);
    collector.add({videoUrl: fallbackUrl, quality: q, format: 'mp4', title, thumbnail: thumb});
  }
}

function extractReddit(obj, post, collector, isRoot) {
  if (obj.playbackMp4s && isRoot && !obj.id) {
    extractRedditPackagedMedia(obj, post, collector, buildTitle('reddit', post.id, obj.title || ''), '');
    return;
  }
  const rawId = String(obj.id || '').toLowerCase();
  const rawName = String(obj.name || '').toLowerCase();
  const matched = rawId === post.id || rawName === `t3_${post.id}`;
  if (!matched) return;

  const title = buildTitle('reddit', post.id, obj.title || '');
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

  const sources = [
    obj.secure_media?.reddit_video,
    obj.media?.reddit_video,
    obj.preview?.reddit_video_preview,
    obj.crosspost_parent_list?.[0]?.secure_media?.reddit_video,
    obj.crosspost_parent_list?.[0]?.media?.reddit_video
  ];
  for (const rv of sources) extractRedditVideoObject(rv, post, collector, title, thumb);
}

function extractBsky(obj, post, collector, resolvedDid = '') {
  if (typeof obj.uri !== 'string') return;
  const uriMatch = obj.uri.match(/^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._~-]+)$/);
  if (!uriMatch || uriMatch[2] !== post.rkey) return;
  const uriDid = uriMatch[1].toLowerCase();
  const authorDid = String(obj.author?.did || '').toLowerCase();
  const authorHandle = String(obj.author?.handle || '').toLowerCase();
  const actorMatches =
    uriDid === post.actor ||
    authorDid === post.actor ||
    authorHandle === post.actor ||
    (resolvedDid && uriDid === resolvedDid.toLowerCase());
  if (!actorMatches) return;

  const embed = obj.embed?.$type === 'app.bsky.embed.video#view'
    ? obj.embed
    : obj.embed?.media?.$type === 'app.bsky.embed.video#view'
      ? obj.embed.media
      : null;
  if (!embed || typeof embed.playlist !== 'string') return;

  const title = buildTitle('bsky', post.rkey, obj.record?.text || embed.alt || '');
  const thumb = typeof embed.thumbnail === 'string' ? embed.thumbnail : '';
  collector.add({
    videoUrl: embed.playlist,
    quality: 'Auto',
    format: 'm3u8',
    title,
    thumbnail: thumb
  });
}

function extractPinterestVideoList(videoList, collector, title, fallbackThumb) {
  if (!videoList || typeof videoList !== 'object') return;
  for (const [key, entry] of Object.entries(videoList)) {
    if (!entry || typeof entry !== 'object' || typeof entry.url !== 'string') continue;
    const q = qualityFromDimensions(entry.width, entry.height, key);
    const fmt = formatFromUrl(entry.url, /hls/i.test(key) ? 'm3u8' : '');
    collector.add({
      videoUrl: entry.url,
      quality: q,
      format: fmt,
      title,
      thumbnail: entry.thumbnail || fallbackThumb
    });
  }
}

function extractPinterest(obj, post, collector) {
  const id = String(obj.id || obj.entityId || obj.pin_id || '');
  if (!id || id !== post.id) return;
  const title = buildTitle('pinterest', post.id, obj.grid_title || obj.title || obj.closeup_unified_title || obj.description || '');
  const thumb =
    obj.images?.orig?.url ||
    obj.images?.['736x']?.url ||
    obj.image_large_url ||
    '';

  if (obj.videos?.video_list) {
    extractPinterestVideoList(obj.videos.video_list, collector, title, thumb);
  }
  if (obj.video_list) {
    extractPinterestVideoList(obj.video_list, collector, title, thumb);
  }
  const pages = obj.story_pin_data?.pages;
  if (Array.isArray(pages)) {
    for (const page of pages.slice(0, 20)) {
      for (const block of Array.isArray(page?.blocks) ? page.blocks.slice(0, 10) : []) {
        if (block?.video?.video_list) {
          extractPinterestVideoList(block.video.video_list, collector, title, thumb);
        }
      }
    }
  }
}

function extractLinkedInStreams(node, post, collector, title, thumb) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node.progressiveStreams)) {
    for (const stream of node.progressiveStreams.slice(0, 16)) {
      if (!stream || typeof stream !== 'object') continue;
      const locs = Array.isArray(stream.streamingLocations) ? stream.streamingLocations : [];
      const urls = locs.map(loc => loc?.url).filter(Boolean);
      if (typeof stream.url === 'string') urls.push(stream.url);
      const q = qualityFromDimensions(stream.width, stream.height, stream.mediaType || '');
      for (const rawUrl of urls) {
        collector.add({videoUrl: rawUrl, quality: q, format: 'mp4', title, thumbnail: thumb});
      }
    }
  }
  if (Array.isArray(node.adaptiveStreams)) {
    for (const stream of node.adaptiveStreams.slice(0, 8)) {
      if (!stream || typeof stream !== 'object') continue;
      if (stream.protocol && !/^hls$/i.test(String(stream.protocol))) continue;
      const playlists = Array.isArray(stream.masterPlaylists) ? stream.masterPlaylists : [];
      for (const pl of playlists) {
        if (typeof pl?.url === 'string') {
          collector.add({videoUrl: pl.url, quality: 'Auto', format: 'm3u8', title, thumbnail: thumb});
        }
      }
    }
  }
}

function extractLinkedInDataSources(list, post, collector, title = '', thumb = '') {
  if (!Array.isArray(list)) return;
  const resolvedTitle = title || buildTitle('linkedin', post.id, '');
  for (const item of list.slice(0, 16)) {
    if (!item || typeof item !== 'object' || typeof item.src !== 'string') continue;
    const bitrate = Number(item['data-bitrate'] || item.bitrate) || 0;
    let q = qualityFromDimensions(item.width, item.height, item.src);
    if (q === 'Auto' && bitrate > 0) {
      q = bitrate >= 3500000 ? 1080 : bitrate >= 1500000 ? 720 : bitrate >= 600000 ? 480 : 360;
    }
    collector.add({videoUrl: item.src, quality: q, format: formatFromUrl(item.src, item.type), title: resolvedTitle, thumbnail: thumb});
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
  let title = buildTitle('linkedin', post.id, '');
  while (pending.length && visited++ < 2000) {
    const {value, depth} = pending.pop();
    if (!value || typeof value !== 'object' || depth > 12 || seen.has(value)) continue;
    seen.add(value);
    if (typeof value.commentary?.text?.text === 'string') {
      title = buildTitle('linkedin', post.id, value.commentary.text.text);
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
      extractLinkedInStreams(item, post, collector, title, thumb);
    }
  }
}

function extractLinkedIn(obj, post, collector, isRoot) {
  if (isRoot && Array.isArray(obj) && obj.some(item => item && typeof item.src === 'string')) {
    extractLinkedInDataSources(obj, post, collector);
    return;
  }
  if (obj['@type'] === 'VideoObject' && typeof obj.contentUrl === 'string') {
    const urlStr = typeof obj.url === 'string' ? obj.url : '';
    const parsed = urlStr ? socialPost(urlStr) : null;
    if (!parsed || parsed.id === post.id) {
      const title = buildTitle('linkedin', post.id, obj.name || obj.description || '');
      const thumb = Array.isArray(obj.thumbnailUrl) ? obj.thumbnailUrl[0] : (obj.thumbnailUrl || '');
      collector.add({videoUrl: obj.contentUrl, quality: qualityFromDimensions(obj.width, obj.height, obj.contentUrl), format: formatFromUrl(obj.contentUrl), title, thumbnail: thumb});
    }
    return;
  }
  if (Array.isArray(obj.included)) collectLinkedInIncludedMedia(obj, post, collector);

  const urns = [obj.urn, obj.entityUrn, obj.updateUrn, obj.objectUrn, obj.shareUrn, obj.id]
    .filter(v => v != null)
    .map(String);
  const matched = urns.some(u => u === post.id || u.endsWith(`:${post.id}`));
  if (!matched) return;

  const title = buildTitle(
    'linkedin',
    post.id,
    obj.commentary?.text?.text || obj.name || obj.description || obj.title || ''
  );
  const thumb =
    (typeof obj.thumbnailUrl === 'string' ? obj.thumbnailUrl : '') ||
    (typeof obj.poster === 'string' ? obj.poster : '') ||
    '';
  extractLinkedInStreams(obj, post, collector, title, thumb);
  if (obj.videoPlayMetadata) extractLinkedInStreams(obj.videoPlayMetadata, post, collector, title, thumb);
  if (Array.isArray(obj.dataSources)) extractLinkedInDataSources(obj.dataSources, post, collector, title, thumb);
}

export function extractSocialMedia(payload, pageUrl, options = {}) {
  const post = socialPost(pageUrl);
  if (!post || payload == null) return [];

  const roots = typeof payload === 'string'
    ? parseSocialPayloadText(payload)
    : (typeof payload === 'object' ? [payload] : []);
  if (!roots.length) return [];

  const collector = createCollector(post);
  const expectedPk = (post.site === 'instagram' || post.site === 'threads') && post.kind !== 'story'
    ? instagramShortcodeToId(post.code)
    : '';
  const resolvedDid = typeof options?.resolvedDid === 'string' ? options.resolvedDid : '';

  const seen = new WeakSet();
  const pending = roots.map(value => ({value, depth: 0, isRoot: true}));
  let visited = 0;

  while (pending.length && visited++ < MAX_VISITED) {
    const {value, depth, isRoot} = pending.pop();
    if (!value || typeof value !== 'object' || depth > MAX_DEPTH || seen.has(value)) continue;
    seen.add(value);

    if (post.site === 'linkedin' && isRoot && Array.isArray(value)) {
      extractLinkedIn(value, post, collector, true);
    }

    if (!Array.isArray(value)) {
      if (extractSanitizedRecord(value, post, collector)) continue;

      if (post.site === 'instagram' || post.site === 'threads') {
        extractInstagramOrThreads(value, post, collector, expectedPk);
      } else if (post.site === 'facebook') {
        extractFacebook(value, post, collector);
      } else if (post.site === 'tiktok') {
        extractTikTok(value, post, collector);
      } else if (post.site === 'reddit') {
        extractReddit(value, post, collector, isRoot);
      } else if (post.site === 'bsky') {
        extractBsky(value, post, collector, resolvedDid);
      } else if (post.site === 'pinterest') {
        extractPinterest(value, post, collector);
      } else if (post.site === 'linkedin') {
        extractLinkedIn(value, post, collector, isRoot);
      }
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

function metaContent(html, property) {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re1 = new RegExp(`<meta\\b[^>]*\\b(?:property|name)\\s*=\\s*["']${escaped}["'][^>]*\\bcontent\\s*=\\s*["']([^"']+)["']`, 'i');
  const re2 = new RegExp(`<meta\\b[^>]*\\bcontent\\s*=\\s*["']([^"']+)["'][^>]*\\b(?:property|name)\\s*=\\s*["']${escaped}["']`, 'i');
  const match = html.match(re1) || html.match(re2);
  return match ? unescapeHtmlEntities(match[1]) : '';
}

function decodeJsonStringLiteral(raw) {
  try {
    return JSON.parse('"' + raw + '"');
  } catch {
    return raw.replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
  }
}

function canonicalUrlFromHtml(html) {
  const ogUrl = metaContent(html, 'og:url');
  if (ogUrl) return ogUrl;
  const link1 = html.match(/<link\b[^>]*\brel\s*=\s*["']canonical["'][^>]*\bhref\s*=\s*["']([^"']+)["']/i);
  const link2 = html.match(/<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*\brel\s*=\s*["']canonical["']/i);
  return unescapeHtmlEntities((link1 || link2)?.[1] || '');
}

function extractBalancedJsonFromIndex(text, startIdx) {
  if (startIdx < 0 || startIdx >= text.length) return null;
  const open = text[startIdx];
  if (open !== '{' && open !== '[') return null;
  let depth = 0, inString = false, escaped = false;
  const limit = Math.min(text.length, startIdx + 2 * 1024 * 1024);
  for (let i = startIdx; i < limit; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      if (--depth === 0) {
        try { return JSON.parse(text.slice(startIdx, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

export function extractSocialMediaFromHtml(html, pageUrl) {
  const initialPost = socialPost(pageUrl);
  if (!initialPost || typeof html !== 'string' || !html) return [];

  let post = initialPost;
  if (initialPost.kind === 'short' || initialPost.shareKind) {
    const canonical = canonicalUrlFromHtml(html);
    const canonicalPost = canonical ? socialPost(canonical) : null;
    if (canonicalPost && canonicalPost.site === initialPost.site && canonicalPost.kind !== 'short' && !canonicalPost.shareKind) {
      post = canonicalPost;
    }
  }

  const collector = createCollector(post);
  const addAll = list => {
    for (const item of list) collector.add(item);
  };

  // 1. Structured JSON scripts (data-sjs, __UNIVERSAL_DATA_FOR_REHYDRATION__,
  // SIGI_STATE, __PWS_INITIAL_PROPS__, application/ld+json, application/json).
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
        addAll(extractSocialMedia(obj, post.pageUrl));
      }
      continue;
    }

    // Inline JS fallback for Instagram embed/SSR (gql_data / shortcode_media / video_url) & Facebook SSR.
    if (post.site === 'instagram' && (body.includes('video_url') || body.includes('video_versions') || body.includes('shortcode_media'))) {
      let structured = false;
      for (const marker of ['"gql_data":', '"shortcode_media":', '__additionalDataLoaded(']) {
        const idx = body.indexOf(marker);
        if (idx < 0) continue;
        const brace = body.indexOf('{', idx + marker.length);
        const parsed = brace >= 0 ? extractBalancedJsonFromIndex(body, brace) : null;
        if (parsed) {
          const items = extractSocialMedia(parsed, post.pageUrl);
          if (items.length) {
            addAll(items);
            structured = true;
          }
        }
      }
      if (!structured && post.index === 1 && (body.includes(post.code) || body.includes('shortcode_media') || body.includes('gql_data'))) {
        for (const m of body.matchAll(/"video_url"\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
          const decoded = decodeJsonStringLiteral(m[1]);
          const ogImage = metaContent(html, 'og:image');
          const ogTitle = metaContent(html, 'og:title');
          collector.add({videoUrl: decoded, quality: 'Auto', format: 'mp4', title: buildTitle('instagram', post.code, ogTitle), thumbnail: ogImage});
        }
      }
    }
    if (post.site === 'facebook' && body.includes(post.id)) {
      const fbFields = [
        ['browser_native_hd_url', 720],
        ['playable_url_quality_hd', 720],
        ['browser_native_sd_url', 360],
        ['playable_url', 360]
      ];
      for (const [field, quality] of fbFields) {
        const re = new RegExp(`"${field}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, 'g');
        for (const m of body.matchAll(re)) {
          const decoded = decodeJsonStringLiteral(m[1]);
          collector.add({
            videoUrl: decoded,
            quality,
            format: 'mp4',
            title: buildTitle('facebook', post.id, metaContent(html, 'og:title')),
            thumbnail: metaContent(html, 'og:image')
          });
        }
      }
    }
  }

  // 2. Reddit <shreddit-player packaged-media-json="...">
  if (post.site === 'reddit') {
    const ogTitle = metaContent(html, 'og:title');
    const ogImage = metaContent(html, 'og:image');
    for (const m of html.matchAll(/\bpackaged-media-json\s*=\s*(["'])([\s\S]*?)\1/gi)) {
      try {
        const parsed = JSON.parse(unescapeHtmlEntities(m[2]));
        const extracted = extractSocialMedia(parsed, post.pageUrl);
        for (const item of extracted) {
          collector.add({
            ...item,
            title: ogTitle ? buildTitle('reddit', post.id, ogTitle) : item.title,
            thumbnail: item.thumbnail || ogImage
          });
        }
      } catch {}
    }
  }

  // 3. LinkedIn data-sources="[...]"
  if (post.site === 'linkedin') {
    const ogTitle = metaContent(html, 'og:title');
    const ogImage = metaContent(html, 'og:image');
    for (const m of html.matchAll(/\bdata-sources\s*=\s*(["'])([\s\S]*?)\1/gi)) {
      try {
        const parsed = JSON.parse(unescapeHtmlEntities(m[2]));
        const extracted = extractSocialMedia(parsed, post.pageUrl);
        for (const item of extracted) {
          collector.add({
            ...item,
            title: ogTitle ? buildTitle('linkedin', post.id, ogTitle) : item.title,
            thumbnail: item.thumbnail || ogImage
          });
        }
      } catch {}
    }
  }

  // 4. OpenGraph og:video fallback (strictly validated by socialMediaUrl)
  const ogTitle = metaContent(html, 'og:title');
  const ogImage = metaContent(html, 'og:image');
  for (const prop of ['og:video:secure_url', 'og:video:url', 'og:video']) {
    const raw = metaContent(html, prop);
    if (!raw) continue;
    const valid = socialMediaUrl(raw, post.site);
    if (valid) {
      collector.add({
        videoUrl: valid,
        quality: qualityFromUrl(valid),
        format: formatFromUrl(valid),
        title: buildTitle(post.site, post.code || post.id, ogTitle),
        thumbnail: ogImage
      });
    }
  }

  return collector.values();
}

export async function fetchSocialMedia(pageUrl, fetchText) {
  const post = socialPost(pageUrl);
  if (!post) throw Error('Open a supported social media post containing a video');
  if (typeof fetchText !== 'function') throw Error('A fetch function is required to resolve social media');

  const label = PLATFORM_LABELS[post.site] || post.site;
  const unavailable = () => Error(
    `No downloadable ${label} video is available. Open the post on ${label}, play the video, then refresh video detection.`
  );

  if (post.site === 'bsky') {
    let did = post.actor;
    if (!did.startsWith('did:')) {
      const handleUrl = `https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(post.actor)}`;
      const resolved = JSON.parse(await fetchText(handleUrl, {Accept: 'application/json'}));
      if (typeof resolved?.did !== 'string' || !resolved.did.startsWith('did:')) throw unavailable();
      did = resolved.did;
    }
    const atUri = `at://${did}/app.bsky.feed.post/${post.rkey}`;
    const threadUrl = `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(atUri)}&depth=0&parentHeight=0`;
    const thread = JSON.parse(await fetchText(threadUrl, {Accept: 'application/json'}));
    const videos = extractSocialMedia(thread, post.pageUrl, {resolvedDid: did});
    if (!videos.length) throw unavailable();
    return videos;
  }

  if (post.site === 'reddit') {
    const jsonUrl = `https://www.reddit.com/comments/${encodeURIComponent(post.id)}.json?raw_json=1`;
    let jsonVideos = [];
    try {
      const text = await fetchText(jsonUrl, {Accept: 'application/json', Referer: 'https://www.reddit.com/'});
      jsonVideos = extractSocialMedia(text, post.pageUrl);
    } catch {}
    if (jsonVideos.some(v => !isRedditDashVideoOnly(v.videoUrl))) return jsonVideos;
    try {
      const html = await fetchText(post.pageUrl, {Referer: 'https://www.reddit.com/'});
      const htmlVideos = extractSocialMediaFromHtml(html, post.pageUrl);
      if (htmlVideos.length) return htmlVideos;
    } catch {}
    if (jsonVideos.length) return jsonVideos;
    throw unavailable();
  }

  if (post.site === 'instagram') {
    if (post.kind !== 'story') {
      try {
        const embedUrl = `https://www.instagram.com/p/${encodeURIComponent(post.code)}/embed/captioned/`;
        const embedHtml = await fetchText(embedUrl, {Referer: 'https://www.instagram.com/'});
        const embedVideos = extractSocialMediaFromHtml(embedHtml, post.pageUrl);
        if (embedVideos.length) return embedVideos;
      } catch {}
    }
    try {
      const html = await fetchText(post.pageUrl, {Referer: 'https://www.instagram.com/'});
      const videos = extractSocialMediaFromHtml(html, post.pageUrl);
      if (videos.length) return videos;
    } catch {}
    throw unavailable();
  }

  // Facebook, Threads, TikTok, Pinterest, LinkedIn public HTML / SSR fallback.
  const targetUrl = post.kind === 'short' ? pageUrl : post.pageUrl;
  const referer = PLATFORM_ORIGINS[post.site] + '/';
  let text = '';
  try {
    text = await fetchText(targetUrl, {Referer: referer});
  } catch {
    throw unavailable();
  }
  const fromHtml = extractSocialMediaFromHtml(text, post.pageUrl);
  if (fromHtml.length) return fromHtml;
  const fromJson = extractSocialMedia(text, post.pageUrl);
  if (fromJson.length) return fromJson;
  throw unavailable();
}

export async function expandSocialPlaylist(video, fetchText) {
  const site = video?.site && SOCIAL_PLATFORMS.includes(video.site)
    ? video.site
    : socialPlatform(video?.pageUrl || '');
  if (!site || !socialMediaUrl(video?.videoUrl, site)) return [];
  return expandHlsChoices(video, fetchText, (url, opts) => {
    const valid = socialMediaUrl(url, site, {allowAudio: Boolean(opts?.isAudio)});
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
