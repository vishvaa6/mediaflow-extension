// Canonical video & profile keys, watch-page recognition, and history deduplication.
// Delegates per-site logic to src/sites/registry.js + catalog.js (zero chrome.* or DOM globals).
import {normalizeHistoryUrl} from './url.js';
import {
  resolveAdapter,
  isSupportedPlayerHost,
  isListingOrNonWatchPath,
  isRecognizedSiteWatchPage,
  catalogVideoKey
} from '../sites/registry.js';

export {normalizeHistoryUrl};

export function recognizedVideoPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return false;
    const adapter = resolveAdapter(value);
    if (adapter) {
      if (adapter.isWatchPage(value)) return true;
      if (adapter.viewportManaged || adapter.id === '91porn') return false;
    }
    if (isRecognizedSiteWatchPage(value)) return true;
    if (isSupportedPlayerHost(url.hostname)) return false;
    if (isListingOrNonWatchPath(url.pathname)) return false;
    return (/view_video\.php/.test(url.pathname) && url.searchParams.has('viewkey')) ||
      /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:video[.\d]|videos?\/|v\/)/i.test(url.pathname);
  } catch {
    return false;
  }
}

export function videoKey(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return '';
    const adapter = resolveAdapter(value);
    if (adapter) {
      const adapterKey = adapter.videoKey(value);
      if (adapterKey) return adapterKey;
    }
    return catalogVideoKey(value);
  } catch {
    return '';
  }
}

export function profileKey(value, name = '') {
  try {
    const url = new URL(value);
    const root = url.pathname.match(/^\/(?:model|models|pornstar|channels?|users?|profiles?|creators?)\/[^/]+/i)?.[0] ||
      url.pathname.replace(/\/videos(?:\/.*)?$/i, '');
    return `${url.hostname.toLowerCase().replace(/^www\./, '')}${root.replace(/\/$/, '')}`;
  } catch {
    return `creator:${String(name).trim().toLowerCase()}`;
  }
}

export function historyDedupeKey(record) {
  if (!record || typeof record !== 'object') return '';
  const vk = (typeof record.videoKey === 'string' && record.videoKey.trim()) ||
    (record.pageUrl ? videoKey(record.pageUrl) : '');
  if (vk) return `vk:${vk}`;
  if (typeof record.url === 'string' && record.url.trim()) {
    const norm = normalizeHistoryUrl(record.url);
    return `url:${norm || record.url.trim()}`;
  }
  if (record.id !== undefined && record.id !== null) {
    const id = String(record.id).trim();
    if (id) return `id:${id}`;
  }
  return '';
}

function isEmptyMetaValue(value) {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim());
}

export function mergeDuplicateRecords(a, b) {
  if (!a) return b ? {...b, dedupeKey: historyDedupeKey(b)} : b;
  if (!b) return {...a, dedupeKey: historyDedupeKey(a)};

  const tsA = Number(a.updatedAt || a.completedAt || 0);
  const tsB = Number(b.updatedAt || b.completedAt || 0);
  const idA = String(a.id || '');
  const idB = String(b.id || '');
  const bWins = tsB > tsA || (tsB === tsA && idB < idA);
  const winner = bWins ? b : a;
  const loser = bWins ? a : b;

  const merged = {...loser, ...winner};

  for (const field of ['thumbnail', 'creator', 'title', 'quality', 'fileName', 'pageUrl', 'videoKey', 'poster', 'folder']) {
    if (isEmptyMetaValue(winner[field]) && !isEmptyMetaValue(loser[field])) {
      merged[field] = loser[field];
    }
  }

  const winDownloadId = winner.downloadId;
  const loseDownloadId = loser.downloadId;
  if ((winDownloadId === undefined || winDownloadId === null || winDownloadId === '' || winDownloadId === 0) &&
      (loseDownloadId !== undefined && loseDownloadId !== null && loseDownloadId !== '' && loseDownloadId !== 0)) {
    merged.downloadId = loseDownloadId;
  }

  const winBytes = Number(winner.bytes) || 0;
  const loseBytes = Number(loser.bytes) || 0;
  if (winBytes > 0) merged.bytes = winner.bytes;
  else if (loseBytes > 0) merged.bytes = loser.bytes;

  const thumbUnion = [];
  const seenThumbs = new Set();
  for (const list of [winner.thumbnails, loser.thumbnails]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const clean = typeof entry === 'string' ? entry.trim() : '';
      if (!clean || seenThumbs.has(clean)) continue;
      seenThumbs.add(clean);
      thumbUnion.push(clean);
      if (thumbUnion.length >= 4) break;
    }
    if (thumbUnion.length >= 4) break;
  }
  if (thumbUnion.length > 0 || Array.isArray(winner.thumbnails) || Array.isArray(loser.thumbnails)) {
    merged.thumbnails = thumbUnion;
  }
  if (isEmptyMetaValue(merged.thumbnail) && thumbUnion.length > 0) {
    merged.thumbnail = thumbUnion[0];
  }

  merged.dedupeKey = historyDedupeKey(merged);
  return merged;
}

export function downloadedRecord(records, pageUrl, streamUrl) {
  const key = videoKey(pageUrl);
  return records.find(record => (key && record.pageUrl && videoKey(record.pageUrl) === key) || (streamUrl && record.url === streamUrl));
}

export function createDownloadedLookup(records = []) {
  const pages = new Set(), streams = new Set();
  for (const record of records) {
    if (record.pageUrl) {
      const key = videoKey(record.pageUrl);
      if (key) pages.add(key);
    }
    if (record.url) streams.add(record.url);
  }
  return (pageUrl, streamUrl, key = pageUrl ? videoKey(pageUrl) : '') =>
    Boolean((key && pages.has(key)) || (streamUrl && streams.has(streamUrl)));
}
