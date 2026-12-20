const DEFAULT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_HANDLED_TTL_MS = 30 * 1000;
const DEFAULT_MAX_HANDLED = 512;

function normalizeUrl(value) {
  return String(value ?? '').trim();
}

function extractBlobUrl(item) {
  const finalUrl = normalizeUrl(item?.finalUrl);
  const url = normalizeUrl(item?.url);
  if (finalUrl.startsWith('blob:')) return finalUrl;
  if (url.startsWith('blob:')) return url;
  return finalUrl || url;
}

function isOwnBlobUrl(blobUrl, runtimeId) {
  if (!blobUrl || !blobUrl.startsWith('blob:')) return false;
  if (!runtimeId) return true;
  return blobUrl.includes(`chrome-extension://${runtimeId}/`);
}

function trimMapCapacity(map, maxEntries) {
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export function createBlobFilenameAssigner({
  downloadsApi,
  runtimeId,
  ttlMs = DEFAULT_TTL_MS,
  handledTtlMs = DEFAULT_HANDLED_TTL_MS,
  maxHandled = DEFAULT_MAX_HANDLED
} = {}) {
  const byUrl = new Map();
  const byDownloadId = new Map();
  const handledDownloads = new Map();
  const consumedUrls = new Map();
  let attached = false;

  const getDownloads = () => downloadsApi ?? globalThis.chrome?.downloads;
  const getRuntimeId = () => runtimeId ?? globalThis.chrome?.runtime?.id;

  function pruneStale(now = Date.now()) {
    for (const [url, entry] of byUrl) {
      if (now - entry.createdAt >= ttlMs) byUrl.delete(url);
    }
    for (const [id, entry] of byDownloadId) {
      if (now - entry.createdAt >= ttlMs) byDownloadId.delete(id);
    }
    for (const [id, ts] of handledDownloads) {
      if (now - ts >= handledTtlMs) handledDownloads.delete(id);
    }
    trimMapCapacity(handledDownloads, maxHandled);
    for (const [url, ts] of consumedUrls) {
      if (now - ts >= handledTtlMs) consumedUrls.delete(url);
    }
    trimMapCapacity(consumedUrls, maxHandled);
  }

  function hasPending() {
    return byUrl.size > 0 || byDownloadId.size > 0;
  }

  function attachListener() {
    if (attached) return;
    const event = getDownloads()?.onDeterminingFilename;
    if (typeof event?.addListener === 'function') {
      event.addListener(handleDeterminingFilename);
      attached = true;
    }
  }

  function detachIfIdle() {
    if (!attached || hasPending()) return;
    const event = getDownloads()?.onDeterminingFilename;
    if (typeof event?.removeListener === 'function') {
      event.removeListener(handleDeterminingFilename);
    }
    attached = false;
  }

  function deleteItemUrls(item, extraUrl) {
    const urls = new Set();
    if (extraUrl) urls.add(normalizeUrl(extraUrl));
    if (item?.url) urls.add(normalizeUrl(item.url));
    if (item?.finalUrl) urls.add(normalizeUrl(item.finalUrl));
    for (const u of urls) {
      if (u) byUrl.delete(u);
    }
    for (const [id, entry] of byDownloadId) {
      if (entry.blobUrl && urls.has(entry.blobUrl)) byDownloadId.delete(id);
    }
  }

  function markHandled(downloadId, blobUrl, now) {
    if (typeof downloadId === 'number') {
      handledDownloads.delete(downloadId);
      handledDownloads.set(downloadId, now);
      trimMapCapacity(handledDownloads, maxHandled);
    }
    const cleanUrl = normalizeUrl(blobUrl);
    if (cleanUrl) {
      consumedUrls.delete(cleanUrl);
      consumedUrls.set(cleanUrl, now);
      trimMapCapacity(consumedUrls, maxHandled);
    }
  }

  function handleDeterminingFilename(item, suggest) {
    const safeSuggest = typeof suggest === 'function' ? suggest : () => {};
    const now = Date.now();
    pruneStale(now);

    const ownId = getRuntimeId();
    // Skip non-extension downloads without recording their IDs.
    if (ownId && item?.byExtensionId !== ownId) {
      safeSuggest();
      detachIfIdle();
      return;
    }

    if (typeof item?.id === 'number' && handledDownloads.has(item.id)) {
      safeSuggest();
      detachIfIdle();
      return;
    }

    const byIdEntry = typeof item?.id === 'number' ? byDownloadId.get(item.id) : undefined;
    if (byIdEntry) {
      byDownloadId.delete(item.id);
      deleteItemUrls(item, byIdEntry.blobUrl);
      markHandled(item.id, byIdEntry.blobUrl, now);
      safeSuggest({filename: byIdEntry.filename, conflictAction: 'uniquify'});
      detachIfIdle();
      return;
    }

    const candidateUrl = extractBlobUrl(item);
    if (!isOwnBlobUrl(candidateUrl, ownId)) {
      safeSuggest();
      detachIfIdle();
      return;
    }

    let matchedUrl = candidateUrl;
    let urlEntry = byUrl.get(candidateUrl);
    if (!urlEntry && item?.url) {
      const rawUrl = normalizeUrl(item.url);
      urlEntry = byUrl.get(rawUrl);
      if (urlEntry) matchedUrl = rawUrl;
    }

    if (!urlEntry) {
      safeSuggest();
      detachIfIdle();
      return;
    }

    deleteItemUrls(item, matchedUrl);
    markHandled(item?.id, matchedUrl, now);
    safeSuggest({filename: urlEntry.filename, conflictAction: 'uniquify'});
    detachIfIdle();
  }

  function registerBlob(blobUrl, filename) {
    const cleanUrl = normalizeUrl(blobUrl);
    if (!cleanUrl || filename == null) return;
    const now = Date.now();
    pruneStale(now);
    consumedUrls.delete(cleanUrl);
    byUrl.set(cleanUrl, {filename: String(filename), createdAt: now});
    attachListener();
  }

  function bindBlob(downloadId, blobUrl, filename) {
    if (typeof downloadId !== 'number') return;
    const cleanUrl = normalizeUrl(blobUrl);
    const now = Date.now();
    pruneStale(now);

    // onDeterminingFilename already resolved this download before the download() callback ran.
    if (handledDownloads.has(downloadId) || (cleanUrl && consumedUrls.has(cleanUrl))) {
      if (cleanUrl) byUrl.delete(cleanUrl);
      byDownloadId.delete(downloadId);
      detachIfIdle();
      return;
    }

    const existing = cleanUrl ? byUrl.get(cleanUrl) : undefined;
    const resolvedFilename = existing?.filename ?? (filename != null ? String(filename) : undefined);
    if (resolvedFilename == null) {
      detachIfIdle();
      return;
    }

    byDownloadId.set(downloadId, {blobUrl: cleanUrl, filename: resolvedFilename, createdAt: now});
    attachListener();
  }

  function clearBlob(blobUrl, downloadId) {
    const cleanUrl = normalizeUrl(blobUrl);
    if (cleanUrl) {
      byUrl.delete(cleanUrl);
      for (const [id, entry] of byDownloadId) {
        if (entry.blobUrl === cleanUrl) byDownloadId.delete(id);
      }
    }
    if (typeof downloadId === 'number') {
      byDownloadId.delete(downloadId);
    }
    pruneStale();
    detachIfIdle();
  }

  function dispose() {
    byUrl.clear();
    byDownloadId.clear();
    handledDownloads.clear();
    consumedUrls.clear();
    detachIfIdle();
  }

  return {
    registerBlob,
    bindBlob,
    clearBlob,
    handleDeterminingFilename,
    dispose,
    isAttached: () => attached,
    stats: () => ({
      byUrl: byUrl.size,
      byDownloadId: byDownloadId.size,
      handledDownloads: handledDownloads.size,
      consumedUrls: consumedUrls.size,
      attached
    })
  };
}
