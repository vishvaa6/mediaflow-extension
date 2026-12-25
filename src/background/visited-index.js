import {visitedStorage} from './storage.js';
import {recognizedVideoPage, videoKey} from '../core/video-keys.js';

export const MAX_VISITED_KEYS = 25000;
const DEFAULT_WARM_THROTTLE_MS = 60_000;
const DEFAULT_MAX_HISTORY_SEARCH = 10000;
const DEFAULT_MAX_GET_VISITS = 50;
const DEFAULT_LRU_PERSIST_DELAY_MS = 2000;

function callHistoryApi(api, method, query) {
  const fn = api?.[method];
  if (typeof fn !== 'function') return Promise.resolve([]);
  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      resolve(Array.isArray(value) ? value : []);
    };
    try {
      if (fn.length === 1) {
        const maybePromise = fn.call(api, query);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(finish, () => finish([]));
        } else {
          finish(maybePromise);
        }
        return;
      }
      const maybePromise = fn.call(api, query, finish);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(finish, () => finish([]));
      }
    } catch {
      finish([]);
    }
  });
}

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return /^https?:$/i.test(url.protocol);
  } catch {
    return false;
  }
}

/**
 * Creates a canonical visited-video index backed by `visitedStorage` and `chrome.history`.
 * Maintains an LRU-bounded Set of `videoKey(url)` strings (max 25,000 keys by default).
 */
export function createVisitedIndex({
  visitedStorage: storage = visitedStorage,
  recognizedVideoPage: isVideoPage = recognizedVideoPage,
  videoKey: toVideoKey = videoKey,
  historyApi = globalThis.chrome?.history,
  tabsApi = globalThis.chrome?.tabs,
  runtimeApi = globalThis.chrome?.runtime,
  maxKeys = MAX_VISITED_KEYS,
  warmThrottleMs = DEFAULT_WARM_THROTTLE_MS,
  maxHistoryResults = DEFAULT_MAX_HISTORY_SEARCH,
  maxGetVisits = DEFAULT_MAX_GET_VISITS,
  lruPersistDelayMs = DEFAULT_LRU_PERSIST_DELAY_MS,
  now = () => Date.now()
} = {}) {
  const visitedSet = new Set();
  const writerId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let loaded = false;
  let loadPromise = null;
  let warmPromise = null;
  let lastWarmedAt = 0;
  let tailKey = '';
  let writeRevision = 0;
  let lastPersistedRevision = 0;
  let persistTimer = null;
  let persistDirty = false;

  const touchKey = key => {
    if (!key) return {isNew: false, moved: false};
    if (key === tailKey && visitedSet.has(key)) {
      return {isNew: false, moved: false};
    }
    const existed = visitedSet.has(key);
    if (existed) visitedSet.delete(key);
    visitedSet.add(key);
    tailKey = key;
    while (visitedSet.size > maxKeys) {
      const oldest = visitedSet.values().next().value;
      if (oldest === undefined) break;
      visitedSet.delete(oldest);
      if (oldest === tailKey) tailKey = '';
    }
    return {isNew: !existed, moved: true};
  };

  const matchesCurrentSet = keys => {
    if (!Array.isArray(keys) || keys.length !== visitedSet.size) return false;
    let index = 0;
    for (const key of visitedSet) {
      if (keys[index++] !== key) return false;
    }
    return true;
  };

  const applyStoredKeys = keys => {
    if (!Array.isArray(keys)) return;
    const liveKeys = [...visitedSet];
    visitedSet.clear();
    tailKey = '';
    for (const key of keys) {
      if (typeof key === 'string' && key) touchKey(key);
    }
    for (const key of liveKeys) touchKey(key);
  };

  if (typeof storage?.subscribe === 'function') {
    storage.subscribe(() => {
      const snapshot = storage.getSnapshot?.();
      if (!snapshot || !Array.isArray(snapshot.keys)) return;
      if (
        snapshot.writerId === writerId &&
        typeof snapshot.rev === 'number' &&
        snapshot.rev <= lastPersistedRevision
      ) {
        return;
      }
      if (matchesCurrentSet(snapshot.keys)) {
        loaded = true;
        return;
      }
      visitedSet.clear();
      tailKey = '';
      for (const key of snapshot.keys) {
        if (typeof key === 'string' && key) touchKey(key);
      }
      loaded = true;
    });
  }

  const clearPendingPersist = () => {
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    persistDirty = false;
  };

  const ensureLoaded = async () => {
    if (loaded) return;
    if (!loadPromise) {
      loadPromise = (async () => {
        try {
          const data = await storage?.get?.();
          applyStoredKeys(data?.keys);
        } catch {
          // Ignore storage read failures so callers still get best-effort behavior.
        } finally {
          loaded = true;
        }
      })();
    }
    await loadPromise;
  };

  const persist = async () => {
    clearPendingPersist();
    if (typeof storage?.set !== 'function') return;
    const rev = ++writeRevision;
    lastPersistedRevision = rev;
    await storage.set({keys: [...visitedSet], rev, writerId});
  };

  const flush = async () => {
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (!persistDirty) return;
    persistDirty = false;
    try {
      await persist();
    } catch {
      // Keep in-memory index accurate even if persistence temporarily fails.
    }
  };

  const scheduleDebouncedPersist = () => {
    persistDirty = true;
    if (lruPersistDelayMs <= 0) {
      void flush();
      return;
    }
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      if (!persistDirty) return;
      persistDirty = false;
      void persist().catch(() => {});
    }, lruPersistDelayMs);
    persistTimer?.unref?.();
  };

  const broadcastUpdated = async keys => {
    if (!keys.length || typeof runtimeApi?.sendMessage !== 'function') return;
    try {
      const maybePromise = runtimeApi.sendMessage({type: 'mediaflow-visited-updated', keys});
      if (maybePromise && typeof maybePromise.then === 'function') {
        await maybePromise.catch(() => {});
      }
    } catch {
      // No active extension listeners is expected when popup/overlay is closed.
    }
  };

  const warmVisitedIndex = async () => {
    await ensureLoaded();
    if (warmPromise) return await warmPromise;
    const currentTime = now();
    if (lastWarmedAt && currentTime - lastWarmedAt < warmThrottleMs) {
      return visitedSet.size;
    }
    warmPromise = (async () => {
      try {
        lastWarmedAt = now();
        if (typeof historyApi?.search !== 'function') return visitedSet.size;
        const items = await callHistoryApi(historyApi, 'search', {
          text: '',
          startTime: 0,
          maxResults: maxHistoryResults
        });
        let added = 0;
        for (const item of items) {
          const url = item?.url;
          if (!url || !isVideoPage(url)) continue;
          const key = toVideoKey(url);
          if (key && touchKey(key).isNew) added++;
        }
        if (added > 0) await persist();
        return visitedSet.size;
      } catch {
        return visitedSet.size;
      } finally {
        warmPromise = null;
      }
    })();
    return await warmPromise;
  };

  const recordVisitedUrl = async url => {
    if (!url || !isVideoPage(url)) return '';
    const key = toVideoKey(url);
    if (!key) return '';
    await ensureLoaded();
    if (key === tailKey && visitedSet.has(key)) {
      return key;
    }
    const {isNew, moved} = touchKey(key);
    if (!moved) return key;
    if (isNew) {
      try {
        await persist();
      } catch {
        // Keep in-memory index accurate even if persistence temporarily fails.
      }
      await broadcastUpdated([key]);
    } else {
      scheduleDebouncedPersist();
    }
    return key;
  };

  const checkVisitedVideos = async (urls = []) => {
    await ensureLoaded();
    const resultKeys = new Set();
    const unseen = [];
    const seenUrls = new Set();

    for (const rawUrl of Array.isArray(urls) ? urls : []) {
      if (typeof rawUrl !== 'string' || !isHttpUrl(rawUrl)) continue;
      const key = toVideoKey(rawUrl);
      if (!key) continue;
      if (visitedSet.has(key)) {
        resultKeys.add(key);
        continue;
      }
      if (!seenUrls.has(rawUrl)) {
        seenUrls.add(rawUrl);
        unseen.push({url: rawUrl, key});
      }
    }

    if (unseen.length > 0 && typeof historyApi?.getVisits === 'function') {
      const candidates = unseen.slice(0, maxGetVisits);
      let persistedHits = 0;
      const concurrency = 6;
      for (let i = 0; i < candidates.length; i += concurrency) {
        const batch = candidates.slice(i, i + concurrency);
        await Promise.all(batch.map(async ({url, key}) => {
          if (resultKeys.has(key)) return;
          const visits = await callHistoryApi(historyApi, 'getVisits', {url});
          if (visits.length > 0) {
            if (touchKey(key).isNew) persistedHits++;
            resultKeys.add(key);
          }
        }));
      }
      if (persistedHits > 0) {
        try {
          await persist();
        } catch {}
      }
    }

    return {visitedKeys: [...resultKeys]};
  };

  const attachListeners = () => {
    historyApi?.onVisited?.addListener?.(item => {
      if (item?.url) void recordVisitedUrl(item.url);
    });
    tabsApi?.onUpdated?.addListener?.((_tabId, changeInfo, tab) => {
      if (!changeInfo?.url && changeInfo?.status !== 'complete') return;
      const url = changeInfo?.url || tab?.url;
      if (url) void recordVisitedUrl(url);
    });
  };

  return {
    warmVisitedIndex,
    recordVisitedUrl,
    checkVisitedVideos,
    attachListeners,
    flush,
    hasKey: key => visitedSet.has(key),
    size: () => visitedSet.size
  };
}

/**
 * Installs background history & tab visit tracking and warms the visited-video index.
 */
export function installVisitedTracker(options = {}) {
  const index = createVisitedIndex(options);
  index.attachListeners();
  void index.warmVisitedIndex().catch(() => {});
  return {
    warmVisitedIndex: index.warmVisitedIndex,
    recordVisitedUrl: index.recordVisitedUrl,
    checkVisitedVideos: index.checkVisitedVideos,
    flush: index.flush
  };
}
