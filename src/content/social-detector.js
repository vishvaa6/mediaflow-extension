// Unified ISOLATED-world managed-site detector shell.
// Works seamlessly for X, MissAV, and all 8 social platforms via the SiteAdapter registry
// (zero per-site hardcoding!).

import {resolveAdapter} from '../sites/registry.js';
import {createPlayerDownloadButtons, fetchPlayerText} from './player-button.js';
import {affectsPage} from './dom-utils.js';
import {samePageUrl} from '../core/url.js';
import {isStoryImageFormat} from '../core/media-types.js';
import {getVideoMetadata} from '../core/metadata.js';

export function installManagedSiteDetection(adapter, onUpdate = () => {}) {
  if (!adapter || !adapter.match(location.href)) return null;

  const isX = adapter.id === 'x';
  const isMissav = adapter.id === 'missav';
  const isSocial = Boolean(adapter.isSocial);
  const reqEvent = isX ? 'mediaflow:x:request' : isSocial ? 'mediaflow:social:request' : '';
  const resEvent = isX ? 'mediaflow:x:media' : isSocial ? 'mediaflow:social:media' : '';
  const navEvent = isX ? 'mediaflow:x:navigate' : isSocial ? 'mediaflow:social:navigate' : '';

  let observed = {posts: []};
  let networkSnapshot = null;
  let snapshotFetch = null;
  let timer = null;
  let lastRequest = '';
  let lastPageUrl = location.href;
  const publicCache = new Map();
  const pending = new Map();
  const watched = new Set();

  const entryKey = entry => adapter.videoKey?.(entry.pageUrl) || `${adapter.id}:${entry.postId || entry.pageUrl}:${entry.index || 1}`;
  const collectEntries = () => typeof adapter.collectViewport === 'function'
    ? adapter.collectViewport(document, location.href, {view: window, observed})
    : [];

  function variants(entry) {
    const out = new Map();
    const addList = list => {
      for (const item of list || []) {
        if (!item?.videoUrl) continue;
        const isImg = Boolean(item.mediaKind === 'image' || isStoryImageFormat(item.format));
        const valid = isImg
          ? adapter.validateImageUrl?.(item.videoUrl)
          : (adapter.validateMediaUrl ? adapter.validateMediaUrl(item.videoUrl) : item.videoUrl);
        if (!valid) continue;
        if (!out.has(valid)) {
          out.set(valid, {
            ...item,
            videoUrl: valid,
            site: adapter.id,
            pageUrl: item.pageUrl || entry.pageUrl,
            title: item.title || entry.title || `${adapter.label} Video`,
            thumbnail: item.thumbnail || entry.poster || entry.thumbnail || '',
            thumbnails: item.thumbnails?.length ? item.thumbnails : (entry.poster ? [entry.poster] : []),
            headers: item.headers || adapter.defaultHeaders?.(entry.pageUrl) || {}
          });
        }
      }
    };

    if (typeof adapter.extractFromPayload === 'function') {
      addList(adapter.extractFromPayload(observed, entry.pageUrl));
    }
    if (Array.isArray(entry.directVariants)) addList(entry.directVariants);
    if (entry.direct) {
      addList([{
        videoUrl: entry.direct,
        quality: entry.mediaKind === 'image' ? 'Photo' : 'Auto',
        format: entry.mediaKind === 'image' ? 'jpg' : (/\.m3u8(?:[?#]|$)/i.test(entry.direct) ? 'm3u8' : 'mp4'),
        mediaKind: entry.mediaKind
      }]);
    }
    addList(publicCache.get(entryKey(entry))?.videos || publicCache.get(entryKey(entry)) || []);

    if (networkSnapshot && samePageUrl(networkSnapshot.pageUrl, location.href)) {
      const activeParsed = adapter.parsePage?.(location.href);
      const entryParsed = adapter.parsePage?.(entry.pageUrl);
      if (!activeParsed || (entryParsed && entryParsed.key === activeParsed.key)) {
        addList(networkSnapshot.videoInfos || []);
      }
    }
    return [...out.values()];
  }

  function snapshot() {
    const entries = collectEntries();
    const videos = new Map();
    const errors = [];
    for (const entry of entries) {
      const cached = publicCache.get(entryKey(entry));
      if (cached?.error) errors.push(cached.error);
      for (const video of variants(entry)) {
        videos.set(`${video.pageUrl}|${video.videoUrl}`, video);
      }
    }
    const videoInfos = [...videos.values()].slice(0, 64);
    const first = videoInfos[0];
    return {
      site: adapter.id,
      viewport: true,
      pageUrl: location.href,
      pageTitle: first?.title || document.title,
      thumbnail: first?.thumbnail || '',
      thumbnails: first?.thumbnails || [],
      videoInfos,
      detectionError: errors[0] || '',
      detectionStatus: pending.size > 0 ? `Resolving ${adapter.label} media…` : ''
    };
  }

  async function queryDetectionSnapshot(targetUrl, {force = false} = {}) {
    const send = globalThis.chrome?.runtime?.sendMessage;
    if (typeof send !== 'function' || !adapter.match(targetUrl)) return null;
    if (snapshotFetch && !force) return snapshotFetch;
    const job = (async () => {
      let timeout;
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => send({type: 'media-detection-snapshot', pageUrl: targetUrl})),
          new Promise(resolve => { timeout = setTimeout(resolve, 2000); })
        ]);
        if (!samePageUrl(location.href, targetUrl)) return null;
        if (result && Array.isArray(result.videoInfos) && (!result.pageUrl || samePageUrl(result.pageUrl, targetUrl))) {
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
      timer = setTimeout(() => { timer = null; refresh(); }, isMissav ? 150 : 100);
    }
  }

  const intersection = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver(schedule, {threshold: [0, 0.01, 0.25, 0.5, 1]})
    : null;

  function loadEntry(entry, force = false) {
    const key = entryKey(entry);
    if (pending.has(key)) return pending.get(key);
    const existing = publicCache.get(key);
    if (!force && existing && Date.now() - (existing.at || 0) < (existing.error ? 60000 : 5 * 60000)) {
      return Promise.resolve();
    }
    if (reqEvent && typeof document?.dispatchEvent === 'function') {
      document.dispatchEvent(new CustomEvent(reqEvent, {
        detail: JSON.stringify({postIds: [entry.postId].filter(Boolean), keys: [key]})
      }));
    }
    const job = Promise.resolve().then(async () => {
      try {
        let videos = [];
        if (typeof adapter.extractFromHtml === 'function' && samePageUrl(entry.pageUrl, location.href) && document.documentElement?.outerHTML) {
          videos = adapter.extractFromHtml(document.documentElement.outerHTML, entry.pageUrl) || [];
        }
        if (!videos.length && typeof adapter.fetchRemote === 'function') {
          const html = samePageUrl(entry.pageUrl, location.href) ? (document.documentElement?.outerHTML || '') : '';
          videos = (await adapter.fetchRemote(entry.pageUrl, fetchPlayerText, html)) || [];
        }
        if (isMissav && videos.length) {
          const meta = getVideoMetadata(document, entry.pageUrl);
          videos = videos.map(v => ({...v, title: v.title || meta.pageTitle || entry.title, thumbnail: v.thumbnail || meta.thumbnail || entry.thumbnail || ''}));
        }
        publicCache.set(key, {videos, error: '', at: Date.now()});
      } catch (err) {
        publicCache.set(key, {videos: [], error: err?.message || '', at: Date.now()});
      }
      await queryDetectionSnapshot(location.href, {force: true});
    }).finally(() => {
      while (publicCache.size > 48) publicCache.delete(publicCache.keys().next().value);
      pending.delete(key);
      onUpdate();
      schedule();
    });
    pending.set(key, job);
    return job;
  }

  const buttons = createPlayerDownloadButtons({
    variants,
    loadEntry,
    visiblePlayers: collectEntries,
    pageScoped: true,
    expandPlaylist: typeof adapter.expandPlaylist === 'function'
      ? video => adapter.expandPlaylist(video, fetchPlayerText)
      : null,
    needsLoad: entry => pending.has(entryKey(entry)) || !publicCache.has(entryKey(entry)),
    unavailable: entry => publicCache.get(entryKey(entry))?.error
  });

  function refresh(force = false) {
    if (!samePageUrl(location.href, lastPageUrl)) {
      lastPageUrl = location.href;
      networkSnapshot = null;
      queryDetectionSnapshot(lastPageUrl, {force: true});
    }
    const entries = collectEntries();
    const elements = new Set(entries.map(e => e.element));
    for (const el of watched) if (!elements.has(el)) { intersection?.unobserve(el); watched.delete(el); }
    for (const el of elements) if (!watched.has(el)) { watched.add(el); intersection?.observe(el); }

    if (reqEvent) {
      const postIds = [...new Set(entries.map(e => e.postId).filter(Boolean))];
      const keys = [...new Set(entries.map(entryKey))];
      const req = JSON.stringify([location.href, postIds, keys]);
      if (force || req !== lastRequest) {
        lastRequest = req;
        document.dispatchEvent(new CustomEvent(reqEvent, {detail: JSON.stringify({postIds, keys})}));
      }
    }

    buttons.sync(entries);
    onUpdate();

    const work = [];
    for (const entry of entries) {
      const key = entryKey(entry);
      if (variants(entry).length || (!force && publicCache.has(key))) continue;
      if (pending.has(key)) { work.push(pending.get(key)); continue; }
      if (pending.size >= 2) continue;
      work.push(loadEntry(entry, force));
    }
    return Promise.all(work);
  }

  if (resEvent) {
    document.addEventListener(resEvent, event => {
      if (typeof event.detail !== 'string' || event.detail.length > 512 * 1024) return;
      try {
        observed = JSON.parse(event.detail);
        buttons.sync(collectEntries());
        onUpdate();
      } catch {}
    });
  }
  if (navEvent) {
    document.addEventListener(navEvent, () => { networkSnapshot = null; schedule(); });
  }
  for (const type of ['play', 'pause', 'loadedmetadata', 'fullscreenchange']) document.addEventListener(type, schedule, true);
  window.addEventListener('popstate', () => { networkSnapshot = null; schedule(); });
  window.addEventListener('scroll', schedule, {passive: true, capture: true});
  window.addEventListener('resize', schedule, {passive: true});
  globalThis.chrome?.runtime?.onMessage?.addListener?.((message, sender) => {
    if (sender?.id && globalThis.chrome?.runtime?.id && sender.id !== globalThis.chrome.runtime.id) return false;
    if (message?.type === 'media-detection-updated' && adapter.match(location.href)) {
      queryDetectionSnapshot(location.href, {force: true});
    }
    return false;
  });
  new MutationObserver(changes => { if (changes.some(affectsPage)) schedule(); }).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['src', 'srcset', 'poster', 'href', 'style', 'class', 'hidden']
  });

  queryDetectionSnapshot(location.href);
  refresh();
  return {snapshot, refresh};
}

export function installSocialDetection(onUpdate = () => {}) {
  const adapter = resolveAdapter(location.href);
  if (!adapter?.isSocial) return null;
  return installManagedSiteDetection(adapter, onUpdate);
}
