import {removeHlsCache} from '../offscreen/hls-downloader.js';
import {fetchBytes, restoreError} from '../core/utils/network-errors.js';

const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

export async function removeCache(name) {
  if (!name) return;
  try { await (await navigator.storage.getDirectory()).removeEntry(name); } catch {}
}

export async function removeTaskCache(task) {
  if (task?.outputCacheFileName && task.outputCacheFileName !== task.opfsCacheFileName) {
    await removeCache(task.outputCacheFileName);
  }
  if (task?.format === 'm3u8') {
    try { await removeHlsCache(task.opfsCacheFileName); } catch {}
  } else {
    await removeCache(task?.opfsCacheFileName);
  }
}

export function createOffscreenManager({idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS, documentUrl = 'offscreen/index.html'} = {}) {
  let offscreenLock = Promise.resolve();
  let offscreenPromise = null;
  let idleTimer = null;
  let activitySeq = 0;

  function withLock(fn) {
    const next = offscreenLock.then(fn, fn);
    offscreenLock = next.catch(() => {});
    return next;
  }

  function clearIdleTimer() {
    if (idleTimer != null) { clearTimeout(idleTimer); idleTimer = null; }
  }

  function touchActivity() {
    activitySeq++;
    clearIdleTimer();
  }

  async function waitForOffscreenReady() {
    if (typeof chrome.runtime?.sendMessage !== 'function') return;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const res = await chrome.runtime.sendMessage({type: 'offscreen-idle-status'});
        if (res?.ok) return;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 50 + attempt * 25));
    }
  }

  function ensureOffscreen() {
    touchActivity();
    if (!offscreenPromise) {
      offscreenPromise = withLock(async () => {
        if (!(await chrome.offscreen?.hasDocument?.())) {
          try {
            await chrome.offscreen.createDocument({
              url: documentUrl,
              reasons: ['BLOBS', 'DOM_PARSER', 'WORKERS'],
              justification: 'Run OPFS transfer workers, video frame extraction, and DOM/profile parsing'
            });
          } catch (error) {
            if (!/already exists|single offscreen/i.test(error?.message || '')) throw error;
          }
        }
        await waitForOffscreenReady();
      }).finally(() => { offscreenPromise = null; });
    }
    return offscreenPromise;
  }

  function closeIfIdle(expectedSeq = activitySeq) {
    return withLock(async () => {
      if (expectedSeq !== activitySeq) return false;
      if (typeof chrome.offscreen?.closeDocument !== 'function') return false;
      if (typeof chrome.offscreen.hasDocument === 'function') {
        const exists = await chrome.offscreen.hasDocument().catch(() => false);
        if (!exists) return false;
      }
      if (expectedSeq !== activitySeq) return false;
      let status = null;
      try { status = await chrome.runtime?.sendMessage?.({type: 'offscreen-idle-status'}); }
      catch { status = null; }
      if (expectedSeq !== activitySeq) return false;
      if (status?.ok && status?.idle === true) {
        await chrome.offscreen.closeDocument().catch(() => {});
        return true;
      }
      return false;
    });
  }

  function scheduleIdleClose() {
    if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) return;
    if (typeof chrome.offscreen?.closeDocument !== 'function') return;
    clearIdleTimer();
    const seq = activitySeq;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      closeIfIdle(seq).catch(() => {});
    }, idleTimeoutMs);
    idleTimer?.unref?.();
  }

  return {ensureOffscreen, touchActivity, scheduleIdleClose, closeIfIdle, removeCache, removeTaskCache};
}

export function detectImageMime(bytes, contentType = '') {
  let mime = String(contentType || '').trim().toLowerCase().split(';')[0].trim();
  if (mime === 'image/jpg') mime = 'image/jpeg';
  if (/^image\/(jpeg|png|webp|gif|avif)$/.test(mime)) return mime;
  if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
    const view = bytes instanceof Uint8Array ? bytes : (bytes ? new Uint8Array(bytes) : null);
    if (!view) return '';
    if (view.length >= 3 && view[0] === 0xff && view[1] === 0xd8 && view[2] === 0xff) return 'image/jpeg';
    if (view.length >= 8 && view[0] === 0x89 && view[1] === 0x50 && view[2] === 0x4e && view[3] === 0x47) return 'image/png';
    if (view.length >= 4 && view[0] === 0x47 && view[1] === 0x49 && view[2] === 0x46 && view[3] === 0x38) return 'image/gif';
    if (view.length >= 12 && view[0] === 0x52 && view[1] === 0x49 && view[2] === 0x46 && view[3] === 0x46 &&
        view[8] === 0x57 && view[9] === 0x45 && view[10] === 0x42 && view[11] === 0x50) return 'image/webp';
    if (view.length >= 12 && view[4] === 0x66 && view[5] === 0x74 && view[6] === 0x79 && view[7] === 0x70 &&
        view[8] === 0x61 && view[9] === 0x76 && view[10] === 0x69) return 'image/avif';
  }
  return '';
}

export function createResourceFetcher({useOffscreen, ensureOffscreen, touchActivity, scheduleIdleClose, headerRules, notify}) {
  async function fetchResource(url, headers = {}, image = false, signal) {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw Error('Invalid URL');
    if (useOffscreen) {
      touchActivity?.();
      await ensureOffscreen();
      const id = crypto.randomUUID();
      const abort = () => notify({type: 'mf-fetch-cancel', id});
      signal?.throwIfAborted();
      signal?.addEventListener('abort', abort, {once: true});
      try {
        const result = await chrome.runtime.sendMessage({type: 'mf-fetch-resource', id, url: parsed.href, headers, image});
        signal?.throwIfAborted();
        if (!result?.ok) throw restoreError(result?.error || {message: 'The request failed'});
        return image ? result.dataUrl : result.text;
      } finally {
        signal?.removeEventListener('abort', abort);
        scheduleIdleClose?.();
      }
    }
    if (image) {
      const fetchImage = async requestHeaders => {
        const options = {headers: requestHeaders, signal, maxBytes: 5 * 1024 * 1024, timeout: 12000, cache: 'force-cache'};
        let response;
        try { response = await fetchBytes(parsed.href, {...options, credentials: 'omit'}); }
        catch (error) {
          if (error?.status !== 401 && error?.status !== 403) throw error;
          response = await fetchBytes(parsed.href, {...options, credentials: 'include'});
        }
        const mime = detectImageMime(response.data, response.headers.get('Content-Type'));
        if (!mime) throw Error('The thumbnail URL did not return an image');
        let binary = '';
        for (let i = 0; i < response.data.length; i += 8192) binary += String.fromCharCode(...response.data.subarray(i, i + 8192));
        return `data:${mime};base64,${btoa(binary)}`;
      };
      let entered = false;
      try {
        return await headerRules.withHeaders(parsed.href, headers, requestHeaders => { entered = true; return fetchImage(requestHeaders); });
      } catch (error) {
        if (entered || signal?.aborted) throw error;
        return fetchImage({});
      }
    }
    return headerRules.withHeaders(parsed.href, headers, async requestHeaders => {
      const response = await fetchBytes(parsed.href, {headers: requestHeaders, signal, maxBytes: 16 * 1024 * 1024});
      return new TextDecoder().decode(response.data);
    });
  }
  const fetchText = (url, headers, signal) => fetchResource(url, headers, false, signal);
  return {fetchResource, fetchText};
}
