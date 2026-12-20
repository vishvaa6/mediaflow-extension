import {
  socialPlatform,
  socialPlatformLabel,
  socialPost,
  socialMediaUrl,
  socialImageUrl,
  isStoryImageFormat,
  socialThumbnailUrl,
  extractSocialMedia
} from './social-media.js';
import {visibleArea} from './viewport.js';

const STORY_SITES = new Set(['instagram', 'facebook', 'tiktok']);

export function isStoryUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  return socialPost(url)?.kind === 'story';
}

function storyImageFormat(url, hint = '') {
  const fmt = String(hint || '').toLowerCase().trim();
  if (fmt === 'webp') return 'webp';
  if (fmt === 'png') return 'png';
  if (fmt === 'jpg' || fmt === 'jpeg') return 'jpg';
  const u = String(url || '');
  if (/\.webp(?:[?#]|$)/i.test(u) || /[?&](?:format|fm|f)=webp\b/i.test(u) || /~tplv-[^/?#]*\.webp/i.test(u)) return 'webp';
  if (/\.png(?:[?#]|$)/i.test(u) || /[?&](?:format|fm|f)=png\b/i.test(u) || /~tplv-[^/?#]*\.png/i.test(u)) return 'png';
  return 'jpg';
}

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
  if (/(?:^|\.)(?:tiktokcdn|tiktokcdn-us|tiktokcdn-eu|tiktokcdn-in|tiktokv|byteoversea|ibytedtos|muscdn)\.com$/i.test(host) || /(?:^|\.)(?:tiktokv|tiktokw)\.(?:us|eu)$/i.test(host) || /^(?:v\d+[a-z0-9-]*|pull-[a-z0-9-]+)(?:\.[a-z0-9]{2,8})?\.tiktok\.com$/i.test(host)) {
    return 'tiktok';
  }
  if (host === 'i.redd.it' || host === 'preview.redd.it' || host === 'external-preview.redd.it' || host === 'packaged-media.redd.it' || host === 'v.redd.it' || host.endsWith('.redditmedia.com') || host.endsWith('.redditstatic.com')) {
    return 'reddit';
  }
  if (host === 'video.bsky.app' || host === 'video.cdn.bsky.app' || host === 'cdn.bsky.app') return 'bsky';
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
    let visitedNodes = 0;
    const walkShadow = (root, topHost, depth) => {
      if (!root || depth > 6 || visitedRoots.has(root) || visitedNodes > 10000) return;
      visitedRoots.add(root);
      const seenHosts = new Set();
      const visitHost = host => {
        if (!host || seenHosts.has(host)) return;
        const sr = host.shadowRoot;
        if (!sr) return;
        seenHosts.add(host);
        const isPlayer = safeMatches(host, REDDIT_PLAYER_SELECTOR);
        const activeHost = isPlayer ? host : topHost;
        for (const video of safeQueryAll(sr, 'video')) add(video, activeHost || host);
        walkShadow(sr, activeHost, depth + 1);
      };
      const searchRoot = root === doc && doc.body ? doc.body : root;
      for (const host of safeQueryAll(root, REDDIT_SHADOW_HOST_SELECTOR)) visitHost(host);
      for (const host of safeQueryAll(searchRoot, '*')) {
        if (++visitedNodes > 10000) return;
        visitHost(host);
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

function isExtensionOverlay(node) {
  return Boolean(
    node?.classList?.contains?.('mediaflow-download-pill') ||
    node?.classList?.contains?.('mediaflow-download-message') ||
    node?.classList?.contains?.('mediaflow-download-status')
  );
}

function hasClickShieldSibling(node, parent, videoRect, pillOffset = null, view = null) {
  if (!parent || !videoRect) return false;
  const offsetTop = Number.isFinite(pillOffset?.top) ? pillOffset.top : 10;
  const offsetRight = Number.isFinite(pillOffset?.right) ? pillOffset.right : 10;
  const pillTop = videoRect.top + offsetTop;
  const pillBottom = pillTop + 36;
  const pillRight = videoRect.right - offsetRight;
  const pillLeft = Math.max(videoRect.left, pillRight - 148);
  const videoArea = videoRect.width > 0 && videoRect.height > 0 ? videoRect.width * videoRect.height : 0;
  const children = parent.children ? [...parent.children] : (parent._children || []);
  for (const child of children) {
    if (child === node || isExtensionOverlay(child)) continue;
    try {
      const style = view?.getComputedStyle?.(child);
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse')) {
        continue;
      }
    } catch {}
    const isInteractiveShield = Boolean(
      safeMatches(child, '[role="button"],button,a,[data-click-shield]') ||
      child.classList?.contains?.('click-shield')
    );
    let r = null;
    try { r = child.getBoundingClientRect?.(); } catch {}
    if (r && r.width > 0 && r.height > 0) {
      const overlapW = Math.min(r.right, videoRect.right) - Math.max(r.left, videoRect.left);
      const overlapH = Math.min(r.bottom, videoRect.bottom) - Math.max(r.top, videoRect.top);
      if (overlapW <= 0 || overlapH <= 0) continue;
      if (isInteractiveShield) return true;
      if (r.right > pillLeft && r.left < pillRight && r.bottom > pillTop && r.top < pillBottom) {
        return true;
      }
      if (rectClose(r, videoRect, 20) || (videoArea > 0 && overlapW * overlapH >= videoArea * 0.35)) {
        return true;
      }
    } else if (isInteractiveShield) {
      return true;
    }
  }
  return false;
}

function chooseOverlayHost(video, shadowHost, owner, doc, isStoryContext = false, pillOffset = null, view = null) {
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
  if (String(host.tagName || '').toUpperCase() === 'PICTURE' && host.parentElement && !isDocRoot(host.parentElement)) {
    host = host.parentElement;
  }

  let videoRect = null;
  try { videoRect = video.getBoundingClientRect?.(); } catch {}

  const dialog = safeClosest(video, '[role="dialog"],dialog,[aria-modal="true"]');
  const stopAt = dialog && owner && dialog.contains?.(owner) ? dialog : owner;

  // Walk past intermediate single-child wrappers (common in Instagram/Meta React trees)
  // so sibling click-shields and overlay layers higher up inside the post/modal are escaped.
  let bestHost = host;
  let cur = host;
  for (let steps = 0; steps < 12 && cur && !isDocRoot(cur); steps++) {
    if (isInteractiveWrapper(cur)) {
      if (cur.parentElement && !isDocRoot(cur.parentElement)) {
        cur = cur.parentElement;
        bestHost = cur;
        continue;
      }
      break;
    }
    const parent = cur.parentElement;
    if (!parent || isDocRoot(parent)) break;
    if (stopAt && cur === stopAt) break;
    if (hasClickShieldSibling(cur, parent, videoRect, pillOffset, view)) {
      bestHost = parent;
    }
    cur = parent;
  }
  host = bestHost;

  // Deeply nested viewers without a card owner (e.g. full-screen Instagram Stories/Reels)
  // render header controls and tap-zones in sibling stacking contexts above the video
  // wrapper. Mount on document.body (position: fixed) so the control stays clickable.
  if (!owner && body && host.parentElement !== body && host.parentElement !== rootEl) {
    return body;
  }
  return host;
}

function resolveImgRawUrl(img) {
  return [img?.currentSrc, img?.getAttribute?.('src'), img?.getAttribute?.('data-src')]
    .find(v => typeof v === 'string' && v.trim()) || '';
}

function extractPoster(video, shadowHost, overlayHost, site, pageUrl, isStoryContext = false) {
  const candidates = [
    video.getAttribute?.('poster'),
    shadowHost?.getAttribute?.('poster')
  ];
  const primaryContainer = shadowHost || overlayHost || video.parentElement;
  const containers = [primaryContainer];
  if (isStoryContext && primaryContainer?.parentElement) {
    const pTag = String(primaryContainer.parentElement.tagName || '').toUpperCase();
    if (pTag !== 'BODY' && pTag !== 'HTML') containers.push(primaryContainer.parentElement);
  }
  const stageImgs = [];
  const fallbackImgs = [];
  const seenImgs = new Set();
  for (const container of containers) {
    if (!container) continue;
    for (const img of safeQueryAll(container, 'img').slice(0, 12)) {
      if (!img || seenImgs.has(img)) continue;
      seenImgs.add(img);
      let rect = null;
      try { rect = img.getBoundingClientRect?.(); } catch {}
      const prominent = Boolean(rect && rect.width >= 160 && rect.height >= 160);
      if (prominent) stageImgs.push({img, area: rect.width * rect.height});
      else if (!isStoryContext) fallbackImgs.push(img);
    }
  }
  stageImgs.sort((a, b) => b.area - a.area);
  for (const {img} of stageImgs) {
    const raw = resolveImgRawUrl(img);
    if (raw) candidates.push(raw);
  }
  for (const img of fallbackImgs.slice(0, 4)) {
    const raw = resolveImgRawUrl(img);
    if (raw) candidates.push(raw);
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

function progressPercentFromBar(bar) {
  const rawNow = bar.getAttribute?.('aria-valuenow');
  if (rawNow != null && rawNow !== '') {
    const val = Number(rawNow);
    const max = Number(bar.getAttribute?.('aria-valuemax')) || 100;
    if (Number.isFinite(val) && max > 0) return Math.max(0, Math.min(100, (val / max) * 100));
  }
  const nodes = [bar, ...(bar.children ? [...bar.children] : (bar._children || [])).slice(0, 2)];
  for (const node of nodes) {
    const styleAttr = String(node?.getAttribute?.('style') || '');
    const widthMatch = styleAttr.match(/\bwidth\s*:\s*(\d+(?:\.\d+)?)%/i);
    if (widthMatch) return Math.max(0, Math.min(100, Number(widthMatch[1])));
    const scaleMatch = styleAttr.match(/scaleX\(\s*(\d+(?:\.\d+)?)\s*\)/i);
    if (scaleMatch) return Math.max(0, Math.min(100, Number(scaleMatch[1]) * 100));
  }
  return null;
}

function detectStorySlideIndex(container, doc) {
  const roots = [container, doc].filter(Boolean);
  for (const root of roots) {
    const explicit = safeQueryAll(root, '[data-story-slide-index],[data-slide-index]')[0];
    if (explicit) {
      const num = Number(explicit.getAttribute?.('data-story-slide-index') || explicit.getAttribute?.('data-slide-index'));
      if (Number.isSafeInteger(num) && num >= 1 && num <= 64) return num;
    }
    const bars = safeQueryAll(root, '[role="progressbar"]');
    if (bars.length >= 2) {
      for (let i = 0; i < bars.length; i++) {
        const bar = bars[i];
        if (
          bar.getAttribute?.('aria-current') === 'true' ||
          bar.getAttribute?.('data-active') === 'true' ||
          bar.getAttribute?.('data-state') === 'active'
        ) {
          return i + 1;
        }
      }
      const percents = bars.map(progressPercentFromBar);
      for (let i = 0; i < percents.length; i++) {
        if (percents[i] != null && percents[i] > 0 && percents[i] < 99.5) return i + 1;
      }
      let lastFull = -1;
      let hasZeroAfter = false;
      for (let i = 0; i < percents.length; i++) {
        if (percents[i] != null && percents[i] >= 99.5) lastFull = i;
        else if (percents[i] != null && percents[i] === 0 && lastFull >= 0) {
          hasZeroAfter = true;
          break;
        }
      }
      if (lastFull >= 0 && hasZeroAfter) return Math.min(bars.length, lastFull + 2);
      if (lastFull === bars.length - 1 && percents.every(p => p != null && p >= 99.5)) return bars.length;
    }
  }
  return 0;
}

function isObservedImageRecord(obs) {
  if (!obs) return false;
  if (obs.mediaKind === 'image') return true;
  if (obs.mediaKind === 'video') return false;
  return Array.isArray(obs.variants) && obs.variants.length > 0 && obs.variants.every(v => isStoryImageFormat(v?.format));
}

function matchObservedStoryRecord({post, current, poster, observedPosts, site, slideIndex = 0, preferImage = false}) {
  const storyObs = observedPosts.filter(obs =>
    obs && (!obs.site || obs.site === site) && (obs.kind === 'story' || isStoryUrl(obs.pageUrl))
  );
  if (!storyObs.length) return null;

  // 1. Exact story ID match
  const targetId =
    (post && !post.isBucket && post.kind === 'story' ? post.id : '') ||
    (current && !current.isBucket && current.kind === 'story' ? current.id : '');
  if (targetId) {
    const exact = storyObs.find(obs =>
      String(obs.id || '') === String(targetId) ||
      String(obs.code || '') === String(targetId) ||
      (obs.pageUrl && socialPost(obs.pageUrl)?.id === targetId)
    );
    if (exact) return exact;
  }

  // 2. Poster / thumbnail / image URL match
  if (poster) {
    const byThumb = storyObs.find(obs =>
      (obs.thumbnail && sameSocialThumbnail(poster, obs.thumbnail)) ||
      (Array.isArray(obs.variants) && obs.variants.some(v => v?.videoUrl && sameSocialThumbnail(poster, v.videoUrl)))
    );
    if (byThumb) return byThumb;
  }

  // 3. Active bucket (bucketId / user) + active progress-bar slide index (fallback slide 1)
  const bucketId = post?.bucketId || current?.bucketId || '';
  const user = String(post?.user || current?.user || '').toLowerCase();
  const bucketMatches = storyObs.filter(obs => {
    if (bucketId) {
      if (obs.bucketId && String(obs.bucketId).toLowerCase() === String(bucketId).toLowerCase()) return true;
      if (obs.pageUrl && obs.pageUrl.includes(`/${bucketId}/`)) return true;
    }
    if (user) {
      if (obs.user && String(obs.user).toLowerCase() === user) return true;
      const obsPost = obs.pageUrl ? socialPost(obs.pageUrl) : null;
      if (obsPost?.user && obsPost.user.toLowerCase() === user) return true;
    }
    return false;
  });
  if (!bucketMatches.length) return null;

  bucketMatches.sort((a, b) => (Number(a.slideIndex) || 9999) - (Number(b.slideIndex) || 9999));
  if (slideIndex > 0) {
    const bySlide = bucketMatches.find(r => Number(r.slideIndex) === slideIndex) || bucketMatches[slideIndex - 1];
    if (bySlide) return bySlide;
  }

  const preferredKind = bucketMatches.filter(r => preferImage ? isObservedImageRecord(r) : !isObservedImageRecord(r));
  const pool = preferredKind.length ? preferredKind : bucketMatches;
  return pool.find(r => Number(r.slideIndex) === 1) || pool[0];
}

const EXCLUDED_STORY_IMG_HINT_RE = /\b(?:avatar|profile[-_\s]?pic(?:ture)?|profile[-_\s]?photo|profile[-_\s]?ring|user[-_\s]?avatar|story[-_\s]?tray|stories[-_\s]?tray|tray[-_\s]?item|icon|logo|emoji|sticker)\b/i;

function isExcludedStoryImage(img, rect, view, current, site, pageUrl) {
  if (!rect || rect.width < 200 || rect.height < 260) return true;
  let cur = img;
  for (let depth = 0; cur && depth < 5; depth++, cur = cur.parentElement) {
    const tag = String(cur.tagName || '').toUpperCase();
    if (tag === 'NAV') return true;
    const ariaHidden = cur.getAttribute?.('aria-hidden');
    if (ariaHidden === 'true') return true;
    const role = String(cur.getAttribute?.('role') || '').toLowerCase();
    if (role === 'navigation' || role === 'tablist') return true;
    const hints = [
      cur.getAttribute?.('alt'),
      cur.getAttribute?.('class'),
      cur.getAttribute?.('id'),
      cur.getAttribute?.('aria-label'),
      cur.getAttribute?.('data-testid')
    ].filter(Boolean).join(' ');
    if (hints && EXCLUDED_STORY_IMG_HINT_RE.test(hints)) return true;
    if (cur.classList?.contains?.('story-tray') || cur.classList?.contains?.('avatar')) return true;
  }
  try {
    const style = view?.getComputedStyle?.(img);
    const radius = String(style?.borderRadius || '').trim();
    if (radius === '50%' || radius === '9999px') return true;
    const px = radius.match(/^(\d+(?:\.\d+)?)px$/);
    if (px && Number(px[1]) >= Math.min(rect.width, rect.height) / 2 - 2) return true;
  } catch {}
  const link = safeClosest(img, 'a[href]');
  if (link) {
    const href = link.getAttribute?.('href');
    if (href) {
      try {
        const linked = socialPost(new URL(href, pageUrl).href);
        if (linked && linked.site === site && linked.kind === 'story' && current) {
          const differentSlide = !current.isBucket && !linked.isBucket && linked.key !== current.key;
          const differentBucket = Boolean(
            linked.bucketId && current.bucketId && linked.bucketId !== current.bucketId
          ) || Boolean(
            linked.user && current.user && linked.user.toLowerCase() !== current.user.toLowerCase()
          );
          if (differentSlide || differentBucket) return true;
        }
      } catch {}
    }
  }
  return false;
}

function collectPhotoStoryVariants(matchedObs, img, imgSrc, post, title, site) {
  const origin = PLATFORM_ORIGINS[site] || '';
  const headers = origin ? {Origin: origin, Referer: origin + '/'} : {};
  const byUrl = new Map();
  const resolvedTitle = matchedObs?.title || title || `${socialPlatformLabel(site)} ${post.code || post.id} - Story`;
  const addPhoto = ({url, quality, format, thumbnail}) => {
    const valid = socialImageUrl(url, site);
    if (!valid) return;
    const fmt = storyImageFormat(valid, format);
    const old = byUrl.get(valid);
    const qNum = v => Number(String(v || '').match(/\d+/)?.[0]) || 0;
    if (old && qNum(old.quality) >= qNum(quality)) return;
    byUrl.set(valid, {
      videoUrl: valid,
      quality: quality || 'Photo',
      format: fmt,
      kind: 'story',
      mediaKind: 'image',
      site,
      pageUrl: post.pageUrl,
      title: resolvedTitle,
      thumbnail: thumbnail || valid,
      thumbnails: [thumbnail || valid],
      headers
    });
  };

  if (matchedObs && Array.isArray(matchedObs.variants)) {
    for (const v of matchedObs.variants) {
      if (!v?.videoUrl) continue;
      if (v.mediaKind === 'image' || isStoryImageFormat(v.format)) {
        addPhoto({
          url: v.videoUrl,
          quality: v.quality || 'Photo',
          format: v.format,
          thumbnail: matchedObs.thumbnail || v.videoUrl
        });
      }
    }
  }

  if (!byUrl.size && imgSrc) {
    const nw = Number(img?.naturalWidth) || 0;
    const nh = Number(img?.naturalHeight) || 0;
    const quality = nw > 0 && nh > 0 ? Math.min(nw, nh) : 'Photo';
    addPhoto({url: imgSrc, quality, format: storyImageFormat(imgSrc), thumbnail: imgSrc});
  }

  const qNum = v => Number(String(v.quality || '').match(/\d+/)?.[0]) || 0;
  return [...byUrl.values()].sort((a, b) => qNum(b) - qNum(a));
}

function detectPhotoStoryPlayer(doc, site, pageUrl, view, current, observedPosts) {
  if (!STORY_SITES.has(site) || !isStoryUrl(pageUrl)) return null;
  const viewWidth = Number(view?.innerWidth) || 1280;
  const centerX = viewWidth / 2;
  const storyObs = observedPosts.filter(obs =>
    obs && (!obs.site || obs.site === site) && (obs.kind === 'story' || isStoryUrl(obs.pageUrl))
  );
  const candidates = [];

  for (const img of safeQueryAll(doc, 'img')) {
    let rect = null;
    try { rect = img.getBoundingClientRect?.(); } catch {}
    if (isExcludedStoryImage(img, rect, view, current, site, pageUrl)) continue;
    const area = visibleArea(img, view);
    if (!area) continue;
    const rawSrc = resolveImgRawUrl(img);
    let imgSrc = '';
    if (rawSrc) {
      try {
        imgSrc = socialImageUrl(new URL(rawSrc, pageUrl).href, site);
      } catch {}
    }
    const matchedThumb = Boolean(
      imgSrc && storyObs.some(obs =>
        (obs.thumbnail && sameSocialThumbnail(imgSrc, obs.thumbnail)) ||
        (Array.isArray(obs.variants) && obs.variants.some(v => v?.videoUrl && sameSocialThumbnail(imgSrc, v.videoUrl)))
      )
    );
    const imgCenterX = rect.left + rect.width / 2;
    const centerPenalty = Math.abs(imgCenterX - centerX);
    const score = (matchedThumb ? 1e9 : 0) + area - centerPenalty * 20;
    candidates.push({img, rect, area, imgSrc, score});
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);

  for (const cand of candidates) {
    const owner = safeClosest(cand.img, OWNER_SELECTOR);
    const overlayHost = chooseOverlayHost(cand.img, null, owner, doc, true, {top: 54, right: 12}, view);
    if (!overlayHost) continue;
    const ownerPost = postFromOwner(owner, site, pageUrl);
    const slideIndex = detectStorySlideIndex(owner || overlayHost, doc);
    const matchedObs = matchObservedStoryRecord({
      post: ownerPost,
      current,
      poster: cand.imgSrc,
      observedPosts,
      site,
      slideIndex,
      preferImage: true
    });
    let resolvedPost = null;
    if (matchedObs?.pageUrl) {
      const parsed = socialPost(matchedObs.pageUrl);
      if (parsed && parsed.site === site && parsed.kind === 'story') resolvedPost = parsed;
    }
    if (!resolvedPost) resolvedPost = ownerPost || current;
    if (!resolvedPost || resolvedPost.kind !== 'story') continue;

    const title = matchedObs?.title || extractTitle(owner, cand.img, null, site, doc);
    const directVariants = collectPhotoStoryVariants(matchedObs, cand.img, cand.imgSrc, resolvedPost, title, site);
    if (!directVariants.length) continue;

    return {
      site,
      element: cand.img,
      overlayHost,
      pillOffset: {top: 54, right: 12},
      pageUrl: resolvedPost.pageUrl,
      postId: resolvedPost.id,
      bucketId: resolvedPost.bucketId || matchedObs?.bucketId || current?.bucketId || '',
      user: resolvedPost.user || matchedObs?.user || current?.user || '',
      index: 1,
      kind: 'story',
      mediaKind: 'image',
      poster: cand.imgSrc || matchedObs?.thumbnail || directVariants[0].videoUrl,
      direct: directVariants[0].videoUrl,
      directVariants,
      title: directVariants[0].title || title,
      playing: false,
      area: cand.area
    };
  }
  return null;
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

  // Non-blob <video src> / currentSrc / <source src> / Reddit shadowHost src validated by socialMediaUrl
  const rawUrls = [video.currentSrc, video.getAttribute?.('src')];
  if (post.site === 'reddit' && shadowHost) rawUrls.push(shadowHost.getAttribute?.('src'));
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

  const pageIsStory = STORY_SITES.has(site) && isStoryUrl(pageUrl);
  for (const {video, shadowHost} of videoEntries) {
    const area = playerVisibleArea(video, shadowHost, view);
    if (!area) continue;
    const anchor = shadowHost || video;
    const owner = safeClosest(anchor, OWNER_SELECTOR);
    let post = postFromOwner(owner, site, pageUrl);
    const isStoryContext = Boolean(pageIsStory || post?.kind === 'story');
    const overlayHost = chooseOverlayHost(video, shadowHost, owner, doc, isStoryContext, isStoryContext ? {top: 54, right: 12} : null, view);
    const poster = extractPoster(video, shadowHost, overlayHost, site, pageUrl, isStoryContext);
    const title = extractTitle(owner, video, shadowHost, site, doc);
    const playing = Boolean(!video.paused && !video.ended);
    const slideIndex = isStoryContext ? detectStorySlideIndex(owner || overlayHost, doc) : 0;
    let matchedStoryObs = null;

    if (isStoryContext && observedPosts.length) {
      matchedStoryObs = matchObservedStoryRecord({
        post,
        current,
        poster,
        observedPosts,
        site,
        slideIndex,
        preferImage: false
      });
      if (matchedStoryObs?.pageUrl) {
        const parsed = socialPost(matchedStoryObs.pageUrl);
        if (parsed && parsed.site === site) post = parsed;
      }
    }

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
      title: matchedStoryObs?.title || title,
      playing,
      area,
      post,
      matchedStoryObs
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
      if (current.kind === 'story' && observedPosts.length) {
        const slideIndex = detectStorySlideIndex(unmatched[0].owner || unmatched[0].overlayHost, doc);
        const matched = matchObservedStoryRecord({
          post: current,
          current,
          poster: unmatched[0].poster,
          observedPosts,
          site,
          slideIndex,
          preferImage: false
        });
        if (matched?.pageUrl) {
          const parsed = socialPost(matched.pageUrl);
          if (parsed && parsed.site === site) {
            unmatched[0].post = parsed;
            unmatched[0].matchedStoryObs = matched;
            if (matched.title) unmatched[0].title = matched.title;
          }
        }
      }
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
      STORY_SITES.has(site) &&
      (resolvedPost.kind === 'story' || isStoryUrl(resolvedPost.pageUrl) || isStoryUrl(pageUrl));
    const pillOffset = isStory ? {top: 54, right: 12} : null;

    visible.push({
      site,
      element: item.video,
      overlayHost: item.overlayHost,
      pillOffset,
      pageUrl: resolvedPost.pageUrl,
      postId: resolvedPost.id,
      ...(isStory ? {
        kind: 'story',
        mediaKind: 'video',
        bucketId: resolvedPost.bucketId || item.matchedStoryObs?.bucketId || current?.bucketId || '',
        user: resolvedPost.user || item.matchedStoryObs?.user || current?.user || ''
      } : {}),
      index: resolvedPost.index || 1,
      poster: item.poster,
      direct,
      directVariants,
      title: item.title,
      playing: item.playing,
      area: item.area
    });
  }

  if (!visible.length && !candidates.length && pageIsStory) {
    const photoStory = detectPhotoStoryPlayer(doc, site, pageUrl, view, current, observedPosts);
    if (photoStory) visible.push(photoStory);
  }

  return visible
    .sort((a, b) => Number(b.playing) - Number(a.playing) || b.area - a.area)
    .slice(0, 16);
}
