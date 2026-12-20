import {isMasterHlsPlaylist} from './hls-playlist.js';
import {mediaHeaders} from './media-headers.js';
import {isXPage, xPost, xMediaUrl} from './x-media.js';
import {isMissavPage, missavVideoPage, missavMediaUrl} from './missav-media.js';
import {isSocialPage, socialPost, socialMediaUrl, socialImageUrl, isStoryImageFormat, socialPlatform} from './social-media.js';

const VALID_FORMATS = new Set(['mp4', 'webm', 'm3u8', 'jpg', 'jpeg', 'png', 'webp']);
const normalizeDiscoveredFormat = fmt => {
  const f = String(fmt || '').toLowerCase().trim();
  return f === 'jpeg' ? 'jpg' : f;
};
const MAX_TABS = 32;
const MAX_FRAMES = 16;
const MAX_STREAMS = 64;

function httpUrl(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const parsed = new URL(value);
    return /^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : '';
  } catch {
    return '';
  }
}

const stripHash = url => String(url || '').split('#')[0];
const samePageUrl = (a, b) => stripHash(a) === stripHash(b);

function streamQualityScore(video) {
  const match = String(Array.isArray(video.quality) ? video.quality[0] : video.quality || '').match(/\d+/);
  return match ? Number(match[0]) : 0;
}

function streamRank(video) {
  if (isMasterHlsPlaylist(video)) return 3;
  if (video.format === 'mp4' || video.format === 'webm') return 2;
  return 1;
}

function headersEqual(a = {}, b = {}) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return keysA.length === keysB.length && keysA.every(key => a[key] === b[key]);
}

function boundMap(map, limit) {
  while (map.size > limit) map.delete(map.keys().next().value);
}

function positiveBytes(value) {
  const num = Math.round(Number(value) || 0);
  return Number.isSafeInteger(num) && num > 0 ? num : 0;
}

const SESSION_KEY = 'mediaflow_discovery_v1';

// Transient per-tab discovery only; no browsing log or cookies are persisted.
// Ephemeral chrome.storage.session backing preserves captured streams across MV3 service-worker restarts.
export function createMediaDiscovery() {
  const tabs = new Map();
  const subscribers = new Set();
  let persistTimer = null;

  const sessionStorage = globalThis.chrome?.storage?.session;
  const readyPromise = (async () => {
    if (!sessionStorage?.get) return;
    try {
      const stored = await sessionStorage.get(SESSION_KEY);
      const saved = stored?.[SESSION_KEY];
      if (!Array.isArray(saved)) return;
      for (const item of saved.slice(-MAX_TABS)) {
        if (!Number.isInteger(item?.tabId) || tabs.has(item.tabId)) continue;
        const network = new Map();
        for (const [fId, list] of item.network || []) {
          if (!Number.isInteger(fId) || !Array.isArray(list)) continue;
          const frameMap = new Map();
          for (const stream of list.slice(-MAX_STREAMS)) {
            if (stream?.videoUrl) frameMap.set(stream.videoUrl, stream);
          }
          if (frameMap.size) network.set(fId, frameMap);
        }
        if (network.size) {
          tabs.set(item.tabId, {pageUrl: item.pageUrl || '', frames: new Map(), network});
        }
      }
      boundMap(tabs, MAX_TABS);
    } catch {}
  })();

  function schedulePersist() {
    if (!sessionStorage?.set) return;
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      try {
        const serialized = [];
        for (const [tabId, entry] of tabs) {
          const network = [];
          for (const [fId, frameMap] of entry.network) {
            if (frameMap.size) network.push([fId, [...frameMap.values()].slice(-MAX_STREAMS)]);
          }
          if (network.length) serialized.push({tabId, pageUrl: entry.pageUrl || '', network});
        }
        Promise.resolve(sessionStorage.set({[SESSION_KEY]: serialized.slice(-MAX_TABS)})).catch(() => {});
      } catch {}
    }, 150);
    persistTimer.unref?.();
  }

  function notifySubscribers(event) {
    for (const fn of [...subscribers]) {
      try {
        fn(event);
      } catch {}
    }
  }

  function applySiteScope(item, pageUrl, {fromNetwork = false} = {}) {
    if (!pageUrl) return isStoryImageFormat(item.format) ? null : item;
    const fmt = normalizeDiscoveredFormat(item.format);
    if (isStoryImageFormat(fmt)) {
      if (!isSocialPage(pageUrl)) return null;
      const platform = socialPlatform(pageUrl);
      const sourcePost = socialPost(item.pageUrl || pageUrl);
      if (!sourcePost || sourcePost.site !== platform || sourcePost.kind !== 'story' || !socialImageUrl(item.videoUrl, platform)) {
        return null;
      }
      return {
        ...item,
        format: fmt,
        pageUrl: sourcePost.pageUrl,
        title: String(item.title || '').slice(0, 300),
        site: platform
      };
    }
    if (isXPage(pageUrl)) {
      const sourcePost = xPost(item.pageUrl || pageUrl);
      if (!sourcePost || !xMediaUrl(item.videoUrl)) return null;
      return {
        ...item,
        format: fmt,
        pageUrl: sourcePost.pageUrl,
        title: String(item.title || '').slice(0, 300),
        site: 'x'
      };
    }
    if (isMissavPage(pageUrl)) {
      const missavSource = missavVideoPage(item.pageUrl || pageUrl);
      if (!missavSource || !missavMediaUrl(item.videoUrl)) return null;
      return {
        ...item,
        format: fmt,
        pageUrl: missavSource,
        title: String(item.title || '').slice(0, 300),
        site: 'missav'
      };
    }
    if (isSocialPage(pageUrl)) {
      const platform = socialPlatform(pageUrl);
      const sourcePost = socialPost(item.pageUrl || pageUrl);
      if (!socialMediaUrl(item.videoUrl, platform)) return null;
      if (!fromNetwork && (!sourcePost || sourcePost.site !== platform)) return null;
      return {
        ...item,
        format: fmt,
        pageUrl: (sourcePost && sourcePost.site === platform ? sourcePost.pageUrl : '') || item.pageUrl || pageUrl,
        title: String(item.title || '').slice(0, 300),
        site: platform
      };
    }
    return {...item, format: fmt};
  }

  function ensureTabEntry(tabId, pageUrl = '') {
    let entry = tabs.get(tabId);
    if (!entry) {
      entry = {pageUrl, frames: new Map(), network: new Map()};
      tabs.set(tabId, entry);
      boundMap(tabs, MAX_TABS);
      return entry;
    }
    if (pageUrl && entry.pageUrl && !samePageUrl(entry.pageUrl, pageUrl)) {
      entry = {pageUrl, frames: new Map(), network: new Map()};
      tabs.set(tabId, entry);
      return entry;
    }
    if (pageUrl && !entry.pageUrl) {
      entry.pageUrl = pageUrl;
      if (isXPage(pageUrl) || isMissavPage(pageUrl) || isSocialPage(pageUrl)) {
        for (const [fId, frameMap] of entry.network) {
          for (const [videoUrl, item] of frameMap) {
            const scoped = applySiteScope(item, pageUrl, {fromNetwork: true});
            if (!scoped) frameMap.delete(videoUrl);
            else frameMap.set(videoUrl, scoped);
          }
          if (!frameMap.size) entry.network.delete(fId);
        }
      }
    }
    return entry;
  }

  return {
    report(message, sender) {
      if (!Number.isInteger(sender.tab?.id)) return;
      const frameUrl = sender.url || message.pageUrl;
      const pageUrl = sender.tab.url || frameUrl;
      if (!frameUrl || !/^https?:/.test(frameUrl)) return;
      const key = sender.tab.id;
      const entry = ensureTabEntry(key, pageUrl);
      const videos = [];
      for (const video of (message.videoInfos || []).slice(0, MAX_STREAMS)) {
        try {
          const url = new URL(video.videoUrl);
          const rawFormat = String(video.format || '').toLowerCase().trim();
          if (!/^https?:$/.test(url.protocol) || url.username || url.password || !VALID_FORMATS.has(rawFormat)) continue;
          const format = normalizeDiscoveredFormat(rawFormat);
          const isImage = isStoryImageFormat(format);
          const sourcePost = xPost(video.pageUrl);
          const missavSource = missavVideoPage(video.pageUrl);
          const socialSite = socialPlatform(pageUrl);
          const socialSource = socialPost(video.pageUrl || (isImage ? pageUrl : ''));
          if (isImage) {
            if (!isSocialPage(pageUrl) || !socialSource || socialSource.site !== socialSite || socialSource.kind !== 'story' || !socialImageUrl(url.href, socialSite)) {
              continue;
            }
          } else {
            if (isXPage(pageUrl) && (!sourcePost || !xMediaUrl(url.href))) continue;
            if (isMissavPage(pageUrl) && (!missavSource || !missavMediaUrl(url.href))) continue;
            if (isSocialPage(pageUrl) && (!socialSource || socialSource.site !== socialSite || !socialMediaUrl(url.href, socialSite))) continue;
          }
          const scopedPageUrl = sourcePost?.pageUrl || missavSource || socialSource?.pageUrl;
          const scopedSite = sourcePost ? 'x' : missavSource ? 'missav' : socialSource?.site;
          const totalBytes = positiveBytes(video.totalBytes);
          videos.push({
            videoUrl: url.href,
            ...(typeof video.audioUrl === 'string' && /^https?:\/\//i.test(video.audioUrl) ? {audioUrl: video.audioUrl} : {}),
            quality: video.quality,
            format,
            ...(totalBytes > 0 ? {totalBytes} : {}),
            headers: mediaHeaders(video.headers, frameUrl),
            ...(scopedPageUrl ? {
              pageUrl: scopedPageUrl,
              title: String(video.title || '').slice(0, 300),
              thumbnail: video.thumbnail,
              thumbnails: video.thumbnails,
              site: scopedSite
            } : {})
          });
        } catch {}
      }
      entry.frames.set(sender.frameId || 0, videos);
      boundMap(entry.frames, MAX_FRAMES);
      boundMap(tabs, MAX_TABS);
      notifySubscribers({type: 'report', tabId: key, pageUrl});
    },

    reportNetworkStream({tabId, frameId = 0, pageUrl = '', frameUrl = '', stream} = {}) {
      if (!Number.isInteger(tabId) || tabId < 0 || !stream?.videoUrl) return false;
      const normalizedUrl = httpUrl(stream.videoUrl);
      const rawFormat = String(stream.format || '').toLowerCase().trim();
      if (!normalizedUrl || !VALID_FORMATS.has(rawFormat)) return false;
      const format = normalizeDiscoveredFormat(rawFormat);

      if (pageUrl && !httpUrl(pageUrl)) return false;
      const cleanPageUrl = httpUrl(pageUrl);
      const cleanFrameUrl = httpUrl(frameUrl);
      const existingEntry = tabs.get(tabId);
      const effectivePageUrl = cleanPageUrl || (
        existingEntry?.pageUrl && (!cleanPageUrl || samePageUrl(existingEntry.pageUrl, cleanPageUrl))
          ? existingEntry.pageUrl
          : ''
      );
      if (isStoryImageFormat(format) && !effectivePageUrl) return false;

      const totalBytes = positiveBytes(stream.totalBytes);
      let scoped = {
        videoUrl: normalizedUrl,
        quality: stream.quality || 'Auto',
        format,
        ...(totalBytes > 0 ? {totalBytes} : {}),
        headers: mediaHeaders(stream.headers, cleanFrameUrl || effectivePageUrl || stream.headers?.Referer),
        ...(stream.pageUrl ? {pageUrl: stream.pageUrl} : {}),
        ...(stream.title ? {title: String(stream.title).slice(0, 300)} : {}),
        ...(stream.thumbnail ? {thumbnail: stream.thumbnail} : {}),
        ...(stream.thumbnails ? {thumbnails: stream.thumbnails} : {})
      };
      if (effectivePageUrl) {
        scoped = applySiteScope(scoped, effectivePageUrl, {fromNetwork: true});
        if (!scoped) return false;
      }

      const entry = ensureTabEntry(tabId, cleanPageUrl);
      const targetFrame = Number.isInteger(frameId) ? frameId : 0;
      let frameMap = entry.network.get(targetFrame);
      if (!frameMap) {
        frameMap = new Map();
        entry.network.set(targetFrame, frameMap);
        boundMap(entry.network, MAX_FRAMES);
      }

      const previous = frameMap.get(scoped.videoUrl);
      if (previous) {
        const mergedQuality = previous.quality && previous.quality !== 'Auto'
          ? previous.quality
          : scoped.quality || 'Auto';
        const mergedHeaders = {...previous.headers, ...scoped.headers};
        const mergedTotalBytes = positiveBytes(scoped.totalBytes) || positiveBytes(previous.totalBytes);
        const updated = {
          ...previous,
          ...scoped,
          quality: mergedQuality,
          ...(mergedTotalBytes > 0 ? {totalBytes: mergedTotalBytes} : {}),
          headers: mergedHeaders
        };
        if (
          updated.quality === previous.quality &&
          (updated.totalBytes || 0) === (previous.totalBytes || 0) &&
          headersEqual(updated.headers, previous.headers)
        ) {
          return false;
        }
        frameMap.set(scoped.videoUrl, updated);
        schedulePersist();
        notifySubscribers({type: 'network', tabId, pageUrl: entry.pageUrl, stream: updated});
        return true;
      }

      frameMap.set(scoped.videoUrl, scoped);
      boundMap(frameMap, MAX_STREAMS);
      schedulePersist();
      notifySubscribers({type: 'network', tabId, pageUrl: entry.pageUrl, stream: scoped});
      return true;
    },

    snapshot(tabId, pageUrl) {
      const entry = tabs.get(tabId);
      if (!entry || (pageUrl && entry.pageUrl && !samePageUrl(entry.pageUrl, pageUrl))) return [];
      const merged = new Map();
      const mergeItem = (video, fromNetwork) => {
        const item = !entry.pageUrl && pageUrl ? applySiteScope(video, pageUrl, {fromNetwork}) : video;
        if (!item) return;
        const old = merged.get(item.videoUrl);
        if (!old) {
          merged.set(item.videoUrl, item);
          return;
        }
        const oldQuality = old.quality && old.quality !== 'Auto' ? old.quality : '';
        const newQuality = item.quality && item.quality !== 'Auto' ? item.quality : '';
        const base = fromNetwork ? item : old;
        const preferred = fromNetwork ? old : item;
        const mergedTotalBytes = positiveBytes(preferred.totalBytes) || positiveBytes(base.totalBytes);
        merged.set(item.videoUrl, {
          ...base,
          ...preferred,
          quality: oldQuality || newQuality || 'Auto',
          ...(mergedTotalBytes > 0 ? {totalBytes: mergedTotalBytes} : {}),
          headers: {...item.headers, ...old.headers}
        });
      };

      for (const frameVideos of entry.frames.values()) {
        for (const video of frameVideos) mergeItem(video, false);
      }
      for (const frameMap of entry.network.values()) {
        for (const video of frameMap.values()) mergeItem(video, true);
      }

      const items = [...merged.values()];
      items.sort((a, b) => streamRank(b) - streamRank(a) || streamQualityScore(b) - streamQualityScore(a));
      return items.slice(0, MAX_STREAMS);
    },

    ready() {
      return readyPromise;
    },

    subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },

    remove(tabId) {
      const existed = tabs.delete(tabId);
      if (existed) {
        schedulePersist();
        notifySubscribers({type: 'remove', tabId});
      }
    }
  };
}
