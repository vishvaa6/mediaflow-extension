import {
  socialPlatform,
  socialPlatformLabel,
  socialPost,
  socialMediaUrl,
  socialThumbnailUrl,
  extractSocialMedia
} from './social-media.js';
import {visibleArea} from './viewport.js';

const OWNER_SELECTOR = [
  'article',
  '[role="article"]',
  'shreddit-post',
  '[data-e2e*="item"]',
  '[data-test-id="pin"]',
  '[data-urn^="urn:li:"]',
  '[data-testid^="feedItem"]',
  '[data-testid^="postThreadItem"]',
  '[data-pressable-container="true"]',
  '[data-pagelet*="FeedUnit"]',
  '.feed-shared-update-v2'
].join(',');

const REDDIT_PLAYER_SELECTOR = 'shreddit-player,shreddit-player-2';
const REDDIT_SHADOW_HOST_SELECTOR = 'shreddit-post,shreddit-player,shreddit-player-2,shreddit-aspect-ratio';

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

function thumbnailPlatform(url) {
  const host = url.hostname.toLowerCase();
  if (host === 'cdninstagram.com' || host.endsWith('.cdninstagram.com') || host === 'fbcdn.net' || host.endsWith('.fbcdn.net') || host === 'fbsbx.com' || host.endsWith('.fbsbx.com')) {
    return 'meta';
  }
  if (/(?:^|\.)(?:tiktokcdn|tiktokcdn-us|tiktokcdn-eu|tiktokv|byteoversea|ibytedtos|muscdn)\.com$/i.test(host)) {
    return 'tiktok';
  }
  if (host === 'i.redd.it' || host === 'preview.redd.it' || host === 'external-preview.redd.it' || host === 'packaged-media.redd.it' || host === 'v.redd.it' || host.endsWith('.redditmedia.com') || host.endsWith('.redditstatic.com')) {
    return 'reddit';
  }
  if (host === 'video.bsky.app' || host === 'cdn.bsky.app') return 'bsky';
  if (host === 'pinimg.com' || host.endsWith('.pinimg.com')) return 'pinterest';
  if (host === 'media.licdn.com' || host === 'dms.licdn.com' || host === 'static.licdn.com') return 'linkedin';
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

function normalizeObservedPosts(observed, site) {
  const raw = Array.isArray(observed) ? observed : Array.isArray(observed?.posts) ? observed.posts : [];
  return raw.filter(item => item && typeof item === 'object' && (!item.site || item.site === site));
}

function safeQueryAll(root, selector) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  try {
    return [...root.querySelectorAll(selector)];
  } catch {
    return [];
  }
}

function safeClosest(node, selector) {
  if (!node || typeof node.closest !== 'function') return null;
  try {
    return node.closest(selector);
  } catch {
    return null;
  }
}

function safeMatches(node, selector) {
  if (!node || typeof node.matches !== 'function') return false;
  try {
    return node.matches(selector);
  } catch {
    return false;
  }
}

function collectVideoNodes(doc, site) {
  const results = [];
  const seen = new Set();
  const add = (video, shadowHost = null) => {
    if (!video || seen.has(video)) return;
    seen.add(video);
    results.push({video, shadowHost});
  };

  for (const video of safeQueryAll(doc, 'video')) {
    const redditHost = site === 'reddit' ? safeClosest(video, REDDIT_PLAYER_SELECTOR) : null;
    add(video, redditHost);
  }

  if (site === 'reddit') {
    const visitedRoots = new Set();
    const walkShadow = (root, topHost, depth) => {
      if (!root || depth > 4 || visitedRoots.has(root)) return;
      visitedRoots.add(root);
      for (const host of safeQueryAll(root, REDDIT_SHADOW_HOST_SELECTOR)) {
        const isPlayer = safeMatches(host, REDDIT_PLAYER_SELECTOR);
        const activeHost = isPlayer ? host : topHost;
        const sr = host.shadowRoot;
        if (sr) {
          for (const video of safeQueryAll(sr, 'video')) add(video, activeHost || host);
          walkShadow(sr, activeHost, depth + 1);
        }
      }
    };
    walkShadow(doc, null, 0);
  }

  return results;
}

function playerVisibleArea(video, shadowHost, view) {
  let videoArea = 0;
  let hostArea = 0;
  try {
    const rect = video.getBoundingClientRect?.();
    if (rect && rect.width >= 48 && rect.height >= 48) {
      videoArea = visibleArea(video, view);
    }
  } catch {}
  if (shadowHost) {
    try {
      const hRect = shadowHost.getBoundingClientRect?.();
      if (hRect && hRect.width >= 48 && hRect.height >= 48) {
        hostArea = visibleArea(shadowHost, view);
      }
    } catch {}
    if (!hostArea) return 0;
    return videoArea ? Math.min(videoArea, hostArea) : hostArea;
  }
  return videoArea;
}

function isInteractiveWrapper(node) {
  if (!node) return false;
  if (safeMatches(node, 'a,button,[role="button"]')) return true;
  const tag = String(node.tagName || '').toUpperCase();
  return tag === 'A' || tag === 'BUTTON';
}

function rectClose(a, b, tol = 14) {
  if (!a || !b || !a.width || !a.height || !b.width || !b.height) return false;
  return (
    Math.abs(a.left - b.left) <= tol &&
    Math.abs(a.top - b.top) <= tol &&
    Math.abs(a.right - b.right) <= tol &&
    Math.abs(a.bottom - b.bottom) <= tol
  );
}

function hasClickShieldSibling(node, parent, videoRect) {
  if (!parent || !videoRect) return false;
  const children = parent.children ? [...parent.children] : (parent._children || []);
  for (const child of children) {
    if (child === node) continue;
    if (safeMatches(child, '[role="button"],button,a,[data-click-shield]') || child.classList?.contains?.('click-shield')) {
      return true;
    }
    try {
      const r = child.getBoundingClientRect?.();
      if (r && rectClose(r, videoRect, 20)) return true;
    } catch {}
  }
  return false;
}

function chooseOverlayHost(video, shadowHost, owner, doc) {
  const body = doc?.body;
  const rootEl = doc?.documentElement;
  const isDocRoot = node => !node || node === body || node === rootEl;

  // For Reddit Shadow DOM players, always mount in a light-DOM container outside
  // the shadow root so extension CSS applies and the pill is rendered visibly.
  if (shadowHost) {
    let host = shadowHost.parentElement;
    while (host && !isDocRoot(host) && isInteractiveWrapper(host)) host = host.parentElement;
    return host || body || null;
  }

  let base = video;
  const interactive = safeClosest(video, 'a,button');
  if (interactive && (!owner || owner === interactive || owner.contains?.(interactive) !== false)) {
    base = interactive;
  }
  let host = base.parentElement;
  if (!host) return null;

  let videoRect = null;
  try { videoRect = video.getBoundingClientRect?.(); } catch {}

  for (let steps = 0; steps < 3 && host && !isDocRoot(host); steps++) {
    if (isInteractiveWrapper(host)) {
      if (host.parentElement && !isDocRoot(host.parentElement)) {
        host = host.parentElement;
        continue;
      }
      break;
    }
    const parent = host.parentElement;
    if (!parent || isDocRoot(parent)) break;
    if (owner && host === owner) break;
    let parentRect = null;
    try { parentRect = parent.getBoundingClientRect?.(); } catch {}
    if (hasClickShieldSibling(host, parent, videoRect) && (!parentRect || rectClose(parentRect, videoRect, 24))) {
      host = parent;
      continue;
    }
    break;
  }
  return host;
}

function extractPoster(video, shadowHost, overlayHost, site, pageUrl) {
  const candidates = [
    video.getAttribute?.('poster'),
    shadowHost?.getAttribute?.('poster')
  ];
  const container = shadowHost || overlayHost || video.parentElement;
  if (container) {
    for (const img of safeQueryAll(container, 'img').slice(0, 4)) {
      candidates.push(img.getAttribute?.('src'), img.getAttribute?.('data-src'));
    }
  }
  for (const raw of candidates) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    try {
      const resolved = new URL(raw.trim(), pageUrl).href;
      const validated = socialThumbnailUrl(resolved, site);
      if (validated) return validated;
    } catch {}
  }
  return '';
}

function extractTitle(owner, video, shadowHost, site, doc) {
  const candidates = [];
  if (site === 'reddit') {
    candidates.push(
      owner?.getAttribute?.('post-title'),
      shadowHost?.getAttribute?.('aria-label'),
      owner?.querySelector?.('h1,a[slot="title"],[data-testid="post-title"]')?.textContent
    );
  } else if (site === 'tiktok') {
    candidates.push(
      owner?.querySelector?.('[data-e2e="browse-video-desc"],[data-e2e="video-desc"]')?.textContent,
      owner?.querySelector?.('h1')?.textContent
    );
  } else if (site === 'bsky') {
    candidates.push(owner?.querySelector?.('[data-testid="postText"]')?.textContent);
  } else if (site === 'linkedin') {
    candidates.push(owner?.querySelector?.('.feed-shared-update-v2__description,.update-components-text')?.textContent);
  } else if (site === 'pinterest') {
    candidates.push(owner?.querySelector?.('h1,[data-test-id="pin-title"]')?.textContent);
  }
  candidates.push(
    owner?.querySelector?.('figcaption,h1,h2')?.textContent,
    video.getAttribute?.('aria-label'),
    doc?.title
  );
  for (const value of candidates) {
    const clean = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (clean) return clean;
  }
  return '';
}

function postFromOwner(owner, site, pageUrl) {
  if (!owner) return null;

  if (site === 'reddit') {
    const permalink = owner.getAttribute?.('permalink') || owner.getAttribute?.('content-href');
    if (permalink) {
      try {
        const parsed = socialPost(new URL(permalink, pageUrl).href);
        if (parsed && parsed.site === 'reddit') return parsed;
      } catch {}
    }
    const rawId = String(owner.getAttribute?.('id') || '').match(/^t3_([a-z0-9]{4,12})$/i)?.[1];
    if (rawId) {
      const parsed = socialPost(`https://www.reddit.com/comments/${rawId}/`);
      if (parsed) return parsed;
    }
  }

  if (site === 'linkedin') {
    const urn = owner.getAttribute?.('data-urn') || owner.getAttribute?.('data-id') || '';
    if (/^urn:li:(?:activity|ugcPost|share):\d{8,25}$/.test(urn)) {
      const parsed = socialPost(`https://www.linkedin.com/feed/update/${urn}/`);
      if (parsed) return parsed;
    }
  }

  if (site === 'pinterest') {
    const pinId = owner.getAttribute?.('data-test-pin-id') || '';
    if (/^\d{5,30}$/.test(pinId)) {
      const parsed = socialPost(`https://www.pinterest.com/pin/${pinId}/`);
      if (parsed) return parsed;
    }
  }

  const links = safeQueryAll(owner, 'a[href]').filter(link => {
    const closest = safeClosest(link, OWNER_SELECTOR);
    return !closest || closest === owner;
  });
  const posts = [];
  for (const link of links) {
    const href = link.getAttribute?.('href');
    if (!href) continue;
    try {
      const parsed = socialPost(new URL(href, pageUrl).href);
      if (parsed && parsed.site === site) posts.push({link, post: parsed});
    } catch {}
  }
  if (!posts.length) return null;
  const preferred =
    posts.find(item => item.link.querySelector?.('time')) ||
    posts.find(item => item.link.getAttribute?.('rel') === 'bookmark') ||
    posts[0];
  return preferred.post;
}

function withSlideIndex(post, index) {
  if (!post || index === post.index || index < 1 || index > 10) return post;
  if (post.site === 'instagram' && post.kind !== 'story') {
    const basePath = post.kind === 'post' ? 'p' : post.kind;
    const suffix = index > 1 ? `?img_index=${index}` : '';
    const pageUrl = `https://www.instagram.com/${basePath}/${post.code}/${suffix}`;
    return socialPost(pageUrl) || {...post, index, pageUrl};
  }
  if (post.site === 'threads') {
    const base = post.user ? `@${post.user}/post/${post.code}` : `t/${post.code}`;
    const pageUrl = `https://www.threads.net/${base}${index > 1 ? `?img_index=${index}` : ''}`;
    return socialPost(pageUrl) || {...post, index, pageUrl};
  }
  return post;
}

function resolveCarouselIndex(video, owner, post, current, poster, observedPosts, pageUrl) {
  if (post.site !== 'instagram' && post.site !== 'threads') return post.index || 1;
  if (post.kind === 'story') return 1;

  // 1. Explicit link wrapping the video with ?img_index=
  const directLink = safeClosest(video, 'a[href]');
  if (directLink) {
    try {
      const linked = socialPost(new URL(directLink.getAttribute('href'), pageUrl).href);
      if (linked && linked.site === post.site && linked.code === post.code && linked.index >= 1 && linked.index <= 10) {
        return linked.index;
      }
    } catch {}
  }

  // 2. Observed API thumbnail match among slides of the same post
  if (poster && observedPosts.length) {
    const match = observedPosts.find(obs =>
      (obs.code === post.code || obs.id === post.id) &&
      obs.thumbnail &&
      sameSocialThumbnail(poster, obs.thumbnail)
    );
    if (match && Number.isSafeInteger(match.index) && match.index >= 1 && match.index <= 10) {
      return match.index;
    }
  }

  // 3. Carousel list item / sibling position inside owner card
  if (owner) {
    const slideItem = safeClosest(video, 'li,[role="listitem"]');
    if (slideItem && slideItem.parentElement && owner.contains?.(slideItem) !== false) {
      const items = [...(slideItem.parentElement.children || slideItem.parentElement._children || [])]
        .filter(child => safeMatches(child, 'li,[role="listitem"]'));
      if (items.length > 1) {
        const pos = items.indexOf(slideItem) + 1;
        if (pos >= 1 && pos <= 10) return pos;
      }
    }
    const siblingVideos = safeQueryAll(owner, 'video').filter(v => {
      const c = safeClosest(v, OWNER_SELECTOR);
      return !c || c === owner;
    });
    if (siblingVideos.length > 1) {
      const pos = siblingVideos.indexOf(video) + 1;
      if (pos >= 1 && pos <= 10) return pos;
    }
  }

  // 4. Active page URL ?img_index= when viewing a single virtualized slide of the same post
  if (current && current.site === post.site && current.code === post.code && current.index > 1) {
    return current.index;
  }

  return post.index || 1;
}

function collectDirectVariants(video, shadowHost, owner, post, title, poster) {
  const byUrl = new Map();
  const origin = PLATFORM_ORIGINS[post.site] || '';
  const headers = origin ? {Origin: origin, Referer: origin + '/'} : {};
  const addVariant = v => {
    const valid = socialMediaUrl(v?.videoUrl, post.site);
    if (!valid) return;
    const old = byUrl.get(valid);
    if (old && (v.quality === 'Auto' || !v.quality)) return;
    byUrl.set(valid, {
      videoUrl: valid,
      quality: v.quality || 'Auto',
      format: v.format || (/\.m3u8(?:[?#]|$)/i.test(valid) ? 'm3u8' : 'mp4'),
      site: post.site,
      pageUrl: post.pageUrl,
      title: v.title || `${socialPlatformLabel(post.site)} ${post.code || post.id} - ${title || 'Video'}`,
      thumbnail: v.thumbnail || poster || '',
      thumbnails: (v.thumbnail || poster) ? [v.thumbnail || poster] : [],
      headers: v.headers || headers
    });
  };

  // Reddit packaged-media-json (muxed MP4s)
  if (post.site === 'reddit') {
    const playerEl =
      (shadowHost?.getAttribute?.('packaged-media-json') ? shadowHost : null) ||
      safeClosest(video, '[packaged-media-json]') ||
      owner?.querySelector?.('shreddit-player[packaged-media-json],shreddit-player-2[packaged-media-json]');
    const rawJson = playerEl?.getAttribute?.('packaged-media-json');
    if (rawJson) {
      try {
        const parsed = JSON.parse(rawJson);
        for (const item of extractSocialMedia(parsed, post.pageUrl)) {
          addVariant({...item, title: title ? `${socialPlatformLabel('reddit')} ${post.id} - ${title}` : item.title});
        }
      } catch {}
    }
  }

  // LinkedIn data-sources JSON
  if (post.site === 'linkedin') {
    const sourceEl =
      (video.getAttribute?.('data-sources') ? video : null) ||
      safeClosest(video, '[data-sources]');
    const rawJson = sourceEl?.getAttribute?.('data-sources');
    if (rawJson) {
      try {
        const parsed = JSON.parse(rawJson);
        for (const item of extractSocialMedia(parsed, post.pageUrl)) {
          addVariant({...item, title: title ? `${socialPlatformLabel('linkedin')} ${post.id} - ${title}` : item.title});
        }
      } catch {}
    }
  }

  // Non-blob <video src> / currentSrc / <source src> validated by socialMediaUrl
  const rawUrls = [video.currentSrc, video.getAttribute?.('src')];
  for (const srcEl of safeQueryAll(video, 'source[src]')) rawUrls.push(srcEl.getAttribute?.('src'));
  for (const raw of rawUrls) {
    const valid = socialMediaUrl(raw, post.site);
    if (!valid) continue;
    const format = /\.m3u8(?:[?#]|$)/i.test(valid) ? 'm3u8' : 'mp4';
    const quality = video.videoHeight > 0 ? Math.min(video.videoWidth || video.videoHeight, video.videoHeight) : 'Auto';
    addVariant({videoUrl: valid, quality, format});
  }

  let list = [...byUrl.values()];
  if (post.site === 'reddit') {
    const isDashOnly = url => {
      try {
        const u = new URL(url);
        return u.hostname.toLowerCase() === 'v.redd.it' && /^\/[^/]+\/(?:DASH|CMAF)_\d+\.mp4$/i.test(u.pathname);
      } catch {
        return false;
      }
    };
    if (list.some(v => !isDashOnly(v.videoUrl))) {
      list = list.filter(v => !isDashOnly(v.videoUrl));
    }
  }
  const qNum = v => Number(String(v.quality || '').match(/\d+/)?.[0]) || 0;
  list.sort((a, b) => Number(b.format === 'mp4') - Number(a.format === 'mp4') || qNum(b) - qNum(a));
  return list;
}

export function visibleSocialPlayers(doc = globalThis.document, pageUrl = globalThis.location?.href || '', view = globalThis.window, observed = null) {
  const site = socialPlatform(pageUrl);
  if (!site || !doc) return [];

  const current = socialPost(pageUrl);
  const observedPosts = normalizeObservedPosts(observed, site);
  const videoEntries = collectVideoNodes(doc, site);
  const candidates = [];

  for (const {video, shadowHost} of videoEntries) {
    const area = playerVisibleArea(video, shadowHost, view);
    if (!area) continue;
    const anchor = shadowHost || video;
    const owner = safeClosest(anchor, OWNER_SELECTOR);
    const overlayHost = chooseOverlayHost(video, shadowHost, owner, doc);
    const poster = extractPoster(video, shadowHost, overlayHost, site, pageUrl);
    const title = extractTitle(owner, video, shadowHost, site, doc);
    const playing = Boolean(!video.paused && !video.ended);

    let post = postFromOwner(owner, site, pageUrl);
    if (!post && poster && observedPosts.length) {
      const matchedObs = observedPosts.find(obs => obs.thumbnail && sameSocialThumbnail(poster, obs.thumbnail) && obs.pageUrl);
      if (matchedObs) {
        const parsed = socialPost(matchedObs.pageUrl);
        if (parsed && parsed.site === site) post = parsed;
      }
    }

    candidates.push({
      video,
      shadowHost,
      owner,
      overlayHost,
      poster,
      title,
      playing,
      area,
      post
    });
  }

  // Fallback for vertical Reels / TikTok / Stories / standalone watch pages:
  // bind ONLY the primary viewport unmatched player to active socialPost(pageUrl).
  if (current) {
    const unmatched = candidates
      .filter(c => !c.post)
      .sort((a, b) => Number(b.playing) - Number(a.playing) || b.area - a.area);
    if (unmatched.length) {
      unmatched[0].post = current;
    }
  }

  const visible = [];
  for (const item of candidates) {
    if (!item.post) continue;
    const index = resolveCarouselIndex(item.video, item.owner, item.post, current, item.poster, observedPosts, pageUrl);
    const resolvedPost = withSlideIndex(item.post, index);
    const directVariants = collectDirectVariants(item.video, item.shadowHost, item.owner, resolvedPost, item.title, item.poster);
    const direct = directVariants[0]?.videoUrl || '';
    const isStory =
      (site === 'instagram' || site === 'facebook') &&
      (resolvedPost.kind === 'story' || /\/stories\//i.test(resolvedPost.pageUrl) || /\/stories\//i.test(pageUrl));
    const pillOffset = isStory ? {top: 54, right: 12} : null;

    visible.push({
      site,
      element: item.video,
      overlayHost: item.overlayHost,
      pillOffset,
      pageUrl: resolvedPost.pageUrl,
      postId: resolvedPost.id,
      index: resolvedPost.index || 1,
      poster: item.poster,
      direct,
      directVariants,
      title: item.title,
      playing: item.playing,
      area: item.area
    });
  }

  return visible
    .sort((a, b) => Number(b.playing) - Number(a.playing) || b.area - a.area)
    .slice(0, 16);
}
