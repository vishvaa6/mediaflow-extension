import {
  isSocialPage,
  socialPlatform,
  socialPlatformLabel,
  socialPost,
  socialVideoKey,
  socialMediaUrl,
  socialImageUrl,
  isStoryImageFormat,
  extractSocialMedia,
  extractSocialMediaFromHtml,
  fetchSocialMedia,
  expandSocialPlaylist
} from './social-media.js';
import {visibleSocialPlayers, sameSocialThumbnail, isStoryUrl} from './social-viewport.js';
import {createPlayerDownloadButtons, fetchPlayerText} from './player-download-button.js';
import {affectsPage} from './extension-mutations.js';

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

const REDDIT_DASH_VIDEO_ONLY_RE = /^\/[^/]+\/(?:DASH|CMAF)_\d+\.mp4$/i;

function defaultHeaders(site) {
  const origin = PLATFORM_ORIGINS[site];
  return origin ? {Origin: origin, Referer: origin + '/'} : {};
}

function isRedditDashVideoOnly(videoUrl) {
  try {
    const u = new URL(videoUrl);
    return u.hostname.toLowerCase() === 'v.redd.it' && REDDIT_DASH_VIDEO_ONLY_RE.test(u.pathname);
  } catch {
    return false;
  }
}

function qualityScore(video) {
  return Number(String(video?.quality || '').match(/\d+/)?.[0]) || 0;
}

function withIndexUrl(post, index) {
  if (!post || index < 1 || index > 10) return '';
  if (post.site === 'instagram' && post.kind !== 'story') {
    const base = post.kind === 'post' ? 'p' : post.kind;
    return `https://www.instagram.com/${base}/${post.code}/${index > 1 ? `?img_index=${index}` : ''}`;
  }
  if (post.site === 'threads') {
    const base = post.user ? `@${post.user}/post/${post.code}` : `t/${post.code}`;
    return `https://www.threads.net/${base}${index > 1 ? `?img_index=${index}` : ''}`;
  }
  return post.pageUrl;
}

export function installSocialDetection(onUpdate = () => {}) {
  if (!socialDetector.matches(location.href)) return null;
  let observed = {posts: []};
  let observedRevision = 0;
  let networkSnapshot = null;
  let snapshotFetch = null;
  let timer = null;
  let lastRequest = '';
  let lastPageUrl = location.href;

  const publicCache = new Map();
  const pending = new Map();
  const watched = new Set();

  const entryKey = entry => socialVideoKey(entry.pageUrl) || `${entry.site}:${entry.postId}:${entry.index || 1}`;
  const collectEntries = () => socialDetector.collect(document, location.href, {view: window, observed});

  function observedVariants(entry) {
    let videos = extractSocialMedia(observed, entry.pageUrl);
    // For virtualized carousels on Instagram/Threads, match poster against API
    // slide thumbnails before trusting DOM slide index.
    if (
      (entry.site === 'instagram' || entry.site === 'threads') &&
      entry.poster &&
      videos.length &&
      !videos.some(video => sameSocialThumbnail(entry.poster, video.thumbnail))
    ) {
      const post = socialPost(entry.pageUrl);
      if (post && post.kind !== 'story') {
        for (let idx = 1; idx <= 10; idx++) {
          const candidateUrl = withIndexUrl(post, idx);
          if (!candidateUrl) continue;
          const candidate = extractSocialMedia(observed, candidateUrl);
          if (candidate.some(video => sameSocialThumbnail(entry.poster, video.thumbnail))) {
            videos = candidate;
            break;
          }
        }
      }
    }
    return videos;
  }

  function networkVariants(entry, platform) {
    const activePost = socialPost(location.href);
    if (!activePost || !networkSnapshot || networkSnapshot.pageUrl !== location.href) return [];
    const entryPost = socialPost(entry.pageUrl);
    if (!entryPost || entryPost.key !== activePost.key) return [];
    const out = [];
    const fallbackTitle = `${socialPlatformLabel(platform)} ${entry.postId} - ${entry.title || 'Video'}`;
    for (const stream of networkSnapshot.videoInfos || []) {
      const valid = socialMediaUrl(stream?.videoUrl, platform);
      if (!valid) continue;
      const format = stream.format === 'm3u8' || /\.m3u8(?:[?#]|$)/i.test(valid)
        ? 'm3u8'
        : stream.format === 'webm' ? 'webm' : 'mp4';
      const thumb = stream.thumbnail || entry.poster || '';
      out.push({
        videoUrl: valid,
        quality: stream.quality || 'Auto',
        format,
        site: platform,
        pageUrl: entry.pageUrl,
        title: stream.title || fallbackTitle,
        thumbnail: thumb,
        thumbnails: stream.thumbnails?.length ? stream.thumbnails : (thumb ? [thumb] : []),
        headers: stream.headers || defaultHeaders(platform)
      });
    }
    return out;
  }

  function normalizeImageFormat(format, url) {
    const f = String(format || '').toLowerCase().trim();
    if (f === 'webp') return 'webp';
    if (f === 'png') return 'png';
    if (f === 'jpg' || f === 'jpeg') return 'jpg';
    const u = String(url || '');
    if (/\.webp(?:[?#]|$)/i.test(u) || /[?&](?:format|fm|f)=webp\b/i.test(u)) return 'webp';
    if (/\.png(?:[?#]|$)/i.test(u) || /[?&](?:format|fm|f)=png\b/i.test(u)) return 'png';
    return 'jpg';
  }

  function directFallbackVariants(entry, platform) {
    if (Array.isArray(entry.directVariants) && entry.directVariants.length) return entry.directVariants;
    if (!entry.direct) return [];
    if (entry.mediaKind === 'image') {
      const valid = socialImageUrl(entry.direct, platform);
      if (!valid) return [];
      return [{
        videoUrl: valid,
        quality: 'Photo',
        format: normalizeImageFormat('', valid),
        kind: 'story',
        mediaKind: 'image',
        site: platform,
        pageUrl: entry.pageUrl,
        title: `${socialPlatformLabel(platform)} ${entry.postId} - ${entry.title || 'Story'}`,
        thumbnail: entry.poster || valid,
        thumbnails: [entry.poster || valid],
        headers: defaultHeaders(platform)
      }];
    }
    const valid = socialMediaUrl(entry.direct, platform);
    if (!valid) return [];
    return [{
      videoUrl: valid,
      quality: 'Auto',
      format: /\.m3u8(?:[?#]|$)/i.test(valid) ? 'm3u8' : 'mp4',
      site: platform,
      pageUrl: entry.pageUrl,
      title: `${socialPlatformLabel(platform)} ${entry.postId} - ${entry.title || 'Video'}`,
      thumbnail: entry.poster || '',
      thumbnails: entry.poster ? [entry.poster] : [],
      headers: defaultHeaders(platform)
    }];
  }

  function variants(entry) {
    const platform = entry.site || socialPlatform(entry.pageUrl) || socialPlatform(location.href);
    if (!platform) return [];

    const entryPost = socialPost(entry.pageUrl);
    const isStoryEntry = Boolean(
      entry.kind === 'story' ||
      entry.mediaKind === 'image' ||
      entryPost?.kind === 'story' ||
      isStoryUrl(entry.pageUrl)
    );
    const obsList = observedVariants(entry);
    const directList = (entry.mediaKind === 'image' && obsList.some(v => v.mediaKind === 'image' || isStoryImageFormat(v.format)))
      ? []
      : directFallbackVariants(entry, platform);

    const sources = [
      ...obsList,
      ...directList,
      ...(publicCache.get(entryKey(entry)) || []),
      ...networkVariants(entry, platform)
    ];

    const byUrl = new Map();
    for (const item of sources) {
      const isImage = Boolean(item?.mediaKind === 'image' || isStoryImageFormat(item?.format));
      let valid = '';
      let format = '';
      if (isImage) {
        if (!isStoryEntry) continue;
        valid = socialImageUrl(item?.videoUrl, platform);
        if (!valid) continue;
        format = normalizeImageFormat(item.format, valid);
      } else {
        valid = socialMediaUrl(item?.videoUrl, platform);
        if (!valid) continue;
        format = item.format === 'm3u8' || /\.m3u8(?:[?#]|$)/i.test(valid)
          ? 'm3u8'
          : item.format === 'webm' ? 'webm' : 'mp4';
      }
      const existing = byUrl.get(valid);
      const q = item.quality && item.quality !== 'Auto' && item.quality !== 'Photo'
        ? item.quality
        : (existing?.quality || item.quality || (isImage ? 'Photo' : 'Auto'));
      const thumb = item.thumbnail || existing?.thumbnail || entry.poster || (isImage ? valid : '');
      const thumbs = item.thumbnails?.length
        ? item.thumbnails
        : existing?.thumbnails?.length
          ? existing.thumbnails
          : (thumb ? [thumb] : []);
      byUrl.set(valid, {
        videoUrl: valid,
        quality: q,
        format,
        site: platform,
        pageUrl: item.pageUrl || entry.pageUrl,
        title: item.title || existing?.title || `${socialPlatformLabel(platform)} ${entry.postId} - ${entry.title || (isImage ? 'Story' : 'Video')}`,
        thumbnail: thumb,
        thumbnails: thumbs,
        headers: item.headers || existing?.headers || defaultHeaders(platform),
        ...(isStoryEntry ? {kind: 'story', mediaKind: isImage ? 'image' : 'video'} : {})
      });
    }

    let merged = [...byUrl.values()];
    if (merged.some(v => v.mediaKind !== 'image' && !isStoryImageFormat(v.format))) {
      merged = merged.filter(v => v.mediaKind !== 'image' && !isStoryImageFormat(v.format));
    }
    if (platform === 'reddit' && merged.some(v => !isRedditDashVideoOnly(v.videoUrl))) {
      merged = merged.filter(v => !isRedditDashVideoOnly(v.videoUrl));
    }
    merged.sort((a, b) => Number(b.format === 'mp4') - Number(a.format === 'mp4') || qualityScore(b) - qualityScore(a));
    return merged;
  }

  function snapshot() {
    const platform = socialPlatform(location.href);
    const videos = new Map();
    for (const entry of collectEntries()) {
      for (const video of variants(entry)) {
        videos.set(video.pageUrl + '|' + video.videoUrl, video);
      }
    }
    const videoInfos = [...videos.values()].slice(0, 64);
    const first = videoInfos[0];
    return {
      site: platform,
      viewport: true,
      pageUrl: location.href,
      pageTitle: first?.title || document.title,
      thumbnail: first?.thumbnail || '',
      thumbnails: first?.thumbnails || [],
      videoInfos
    };
  }

  async function queryDetectionSnapshot(targetUrl, {force = false} = {}) {
    const send = globalThis.chrome?.runtime?.sendMessage;
    if (typeof send !== 'function' || !socialPost(targetUrl)) return null;
    if (snapshotFetch && !force) return snapshotFetch;
    const job = (async () => {
      let timeout;
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => send({type: 'media-detection-snapshot', pageUrl: targetUrl})),
          new Promise(resolve => { timeout = setTimeout(resolve, 2000); })
        ]);
        if (location.href !== targetUrl) return null;
        if (result && Array.isArray(result.videoInfos) && (!result.pageUrl || result.pageUrl === targetUrl)) {
          networkSnapshot = {pageUrl: targetUrl, videoInfos: result.videoInfos};
          schedule();
          return result.videoInfos;
        }
      } catch {} finally {
        clearTimeout(timeout);
        if (snapshotFetch === job) snapshotFetch = null;
      }
      return null;
    })();
    snapshotFetch = job;
    return job;
  }

  function schedule() {
    if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        refresh();
      }, 100);
    }
  }

  const intersection = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver(schedule, {threshold: [0, 0.01, 0.25, 0.5, 1]})
    : null;

  function loadEntry(entry) {
    const cacheKey = entryKey(entry);
    if (pending.has(cacheKey)) return pending.get(cacheKey);
    const job = Promise.resolve().then(async () => {
      try {
        const currentPost = socialPost(location.href);
        const targetPost = socialPost(entry.pageUrl);
        let videos = [];
        if (currentPost && targetPost && currentPost.key === targetPost.key && document.documentElement?.outerHTML) {
          videos = extractSocialMediaFromHtml(document.documentElement.outerHTML, entry.pageUrl);
        }
        if (!videos.length) {
          videos = await fetchSocialMedia(entry.pageUrl, fetchPlayerText);
        }
        publicCache.set(cacheKey, videos);
      } catch {
        publicCache.set(cacheKey, []);
      }
      if (socialPost(location.href)) {
        await queryDetectionSnapshot(location.href);
      }
    }).finally(() => {
      while (publicCache.size > 32) publicCache.delete(publicCache.keys().next().value);
      pending.delete(cacheKey);
      onUpdate();
      schedule();
    });
    pending.set(cacheKey, job);
    return job;
  }

  const buttons = createPlayerDownloadButtons({
    variants,
    loadEntry,
    visiblePlayers: collectEntries,
    pageScoped: true,
    expandPlaylist: video => expandSocialPlaylist(video, fetchPlayerText)
  });

  function refresh(force = false) {
    if (location.href !== lastPageUrl) {
      lastPageUrl = location.href;
      networkSnapshot = null;
      if (socialPost(lastPageUrl)) queryDetectionSnapshot(lastPageUrl, {force: true});
    }
    const entries = collectEntries();
    const elements = new Set(entries.map(entry => entry.element));
    for (const element of watched) {
      if (!elements.has(element)) {
        intersection?.unobserve(element);
        watched.delete(element);
      }
    }
    for (const element of elements) {
      if (!watched.has(element)) {
        watched.add(element);
        intersection?.observe(element);
      }
    }

    const pagePost = socialPost(location.href);
    const postIds = [...new Set([
      ...entries.flatMap(entry => [entry.postId, entry.bucketId, entry.user?.toLowerCase?.()]),
      pagePost?.id,
      pagePost?.bucketId,
      pagePost?.user?.toLowerCase?.()
    ].filter(Boolean))];
    const keys = [...new Set([
      ...entries.map(entryKey),
      pagePost?.key
    ].filter(Boolean))];
    const request = JSON.stringify([location.href, postIds, keys]);
    const beforeObserved = observedRevision;
    if (force || request !== lastRequest) {
      lastRequest = request;
      document.dispatchEvent(new CustomEvent('mediaflow:social:request', {
        detail: JSON.stringify({postIds, keys})
      }));
    }

    const activeEntries = observedRevision !== beforeObserved ? collectEntries() : entries;
    buttons.sync(activeEntries);
    onUpdate();

    const work = [];
    for (const entry of activeEntries) {
      const cacheKey = entryKey(entry);
      if (variants(entry).length || (!force && publicCache.has(cacheKey))) continue;
      if (pending.has(cacheKey)) {
        work.push(pending.get(cacheKey));
        continue;
      }
      if (pending.size >= 2) continue;
      work.push(loadEntry(entry));
    }
    return Promise.all(work);
  }

  document.addEventListener('mediaflow:social:media', event => {
    if (typeof event.detail !== 'string' || event.detail.length > 512 * 1024) return;
    try {
      observed = JSON.parse(event.detail);
      observedRevision++;
      buttons.sync(collectEntries());
      onUpdate();
    } catch {}
  });

  document.addEventListener('mediaflow:social:navigate', () => {
    networkSnapshot = null;
    schedule();
  });

  for (const type of ['play', 'pause', 'loadedmetadata', 'fullscreenchange']) {
    document.addEventListener(type, schedule, true);
  }
  window.addEventListener('popstate', () => {
    networkSnapshot = null;
    schedule();
  });
  window.addEventListener('scroll', schedule, {passive: true, capture: true});
  window.addEventListener('resize', schedule, {passive: true});

  globalThis.chrome?.runtime?.onMessage?.addListener?.((message, sender) => {
    if (sender?.id && globalThis.chrome?.runtime?.id && sender.id !== globalThis.chrome.runtime.id) return false;
    if (message?.type === 'media-detection-updated' && socialPost(location.href)) {
      queryDetectionSnapshot(location.href, {force: true});
    }
    return false;
  });

  const mutations = new MutationObserver(changes => {
    if (changes.some(affectsPage)) schedule();
  });
  mutations.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'srcset', 'poster', 'href', 'style', 'class', 'hidden', 'aria-valuenow', 'aria-current', 'packaged-media-json', 'data-sources']
  });

  if (socialPost(location.href)) queryDetectionSnapshot(location.href);
  refresh();
  return {snapshot, refresh};
}

export const socialDetector = Object.freeze({
  id: 'social',
  matches: isSocialPage,
  collect: (doc = globalThis.document, url = globalThis.location?.href || '', context) =>
    visibleSocialPlayers(
      doc,
      url,
      context?.view ?? (context?.innerWidth != null ? context : globalThis.window),
      context?.observed
    ),
  install: installSocialDetection
});
