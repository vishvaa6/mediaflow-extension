import {errorData} from '../core/utils/network-errors.js';
import {downloadedRecord} from '../core/video-keys.js';
import {detectPlatformName} from '../core/file-organizer.js';
import {resolveAdapter} from '../sites/registry.js';
import {runMainWorldProbe} from './main-probe-runner.js';

export const sameExtension = sender => !sender?.id || sender.id === chrome.runtime.id;

export function extensionPageOnly(sender) {
  if (!sameExtension(sender)) return false;
  if (!sender?.tab) return true;
  const senderUrl = typeof sender.url === 'string' ? sender.url : '';
  if (!senderUrl) return false;
  const uiPrefix = chrome.runtime?.getURL?.('ui/') || (chrome.runtime?.id ? `chrome-extension://${chrome.runtime.id}/ui/` : '');
  return Boolean(uiPrefix && senderUrl.startsWith(uiPrefix));
}

export function offscreenOnly(sender) {
  const prefix = chrome.runtime?.getURL?.('offscreen/');
  return !sender?.tab && Boolean(prefix && sender?.url?.startsWith(prefix));
}

export const tabOnly = sender => Number.isInteger(sender?.tab?.id);

async function tabSendMessage(tabId, payload) {
  return await new Promise((resolve, reject) => {
    try {
      const maybePromise = chrome.tabs.sendMessage(tabId, payload, result => {
        const err = chrome.runtime?.lastError;
        if (err) reject(Error(err.message));
        else resolve(result);
      });
      if (maybePromise && typeof maybePromise.then === 'function') maybePromise.then(resolve, reject);
    } catch (error) { reject(error); }
  });
}

export function createMessageRouter(routes) {
  const table = routes instanceof Map ? routes : new Map(Object.entries(routes));
  return function routeMessage(message, sender, respond) {
    if (!message || typeof message.type !== 'string') return false;
    if (!sameExtension(sender)) return false;
    const entry = table.get(message.type);
    if (!entry) return false;
    const handler = typeof entry === 'function' ? {handle: entry} : entry;
    if (handler.guard && !handler.guard(sender, message)) return false;
    if (handler.sync) {
      const result = handler.handle(message, sender);
      respond(result ?? {success: true});
      return false;
    }
    let operation;
    try { operation = Promise.resolve(handler.handle(message, sender)); }
    catch (error) { operation = Promise.reject(error); }
    if (handler.raw) {
      operation.then(
        result => respond({ok: true, ...(result && typeof result === 'object' ? result : {})}),
        error => respond({ok: false, error: error?.message || String(error)})
      );
      return true;
    }
    operation.then(
      result => respond({success: true, ...(result && typeof result === 'object' ? result : {})}),
      error => respond({success: false, error: error?.message || String(error), detail: errorData(error)})
    );
    return true;
  };
}

export function installMessageRouter(routes) {
  const listener = createMessageRouter(routes);
  chrome.runtime.onMessage.addListener(listener);
  return listener;
}

export function buildQueueRoutes({
  getReady,
  active,
  windowManager,
  discovery,
  headerRules,
  offscreen,
  profileBatch,
  queueStorage,
  historyStorage,
  historyFoldersStorage,
  settingsStorage,
  visitedTracker,
  historySync,
  admit,
  serial,
  pause,
  resume,
  remove,
  patch,
  schedule,
  getSchedulingPromise,
  registerBlob,
  bindBlob,
  fetchResource,
  fetchText,
  notify
}) {
  const enqueue = async message => {
    const url = new URL(message.url);
    if (!/^https?:$/.test(url.protocol)) throw Error('Invalid video URL');
    const rawFormat = String(message.format || '').toLowerCase().trim();
    const format = rawFormat === 'hls' || rawFormat === 'm3u8' || /\.m3u8(?:[?#]|$)/i.test(url.href)
      ? 'm3u8'
      : rawFormat === 'webm'
        ? 'webm'
        : rawFormat === 'ts'
          ? 'ts'
          : rawFormat === 'jpg' || rawFormat === 'jpeg'
            ? 'jpg'
            : /^(?:webp|png|avif|gif|bmp|svg|m4a|mp3|aac|ogg|opus|wav|flac)$/.test(rawFormat)
              ? rawFormat
              : 'mp4';
    const isImage = /^(?:jpg|webp|png|avif|gif|bmp|svg)$/.test(format);
    const settings = await settingsStorage.get();
    const platform = message.platform || detectPlatformName(message.pageUrl || url.href);
    const taskId = await admit({
      ...message,
      url: url.href,
      ...(typeof message.audioUrl === 'string' && /^https?:\/\//i.test(message.audioUrl) ? {audioUrl: message.audioUrl} : {}),
      ...(platform ? {platform} : {}),
      mediaType: message.mediaType || (isImage ? 'Photos' : 'Videos'),
      ...(isImage ? {imageOutputFormat: message.imageOutputFormat || settings.imageOutputFormat || 'original'} : {}),
      format,
      outputFormat: isImage ? 'source' : (message.outputFormat || settings.outputFormat || 'mp4')
    });
    if (!taskId) throw Error('Pending queue is full. Wait for a download to start or increase the queue limit in Settings.');
    return {id: taskId};
  };

  const clearByStatus = status => async () => {
    for (const task of (await queueStorage.get()).tasks.filter(t => t.status === status)) {
      await serial(task.id, () => remove(task.id));
    }
  };

  const cancelByKind = kind => async () => {
    for (const task of (await queueStorage.get()).tasks.filter(t => (t.format === 'm3u8' ? 'm3u8' : 'mp4') === kind)) {
      await serial(task.id, () => remove(task.id));
    }
  };

  const resumeTask = message => serial(message.taskId, () => resume(message.taskId)).then(() => getSchedulingPromise() || schedule());
  const removeTask = message => serial(message.taskId, () => remove(message.taskId));
  const runBatch = fn => () => getReady().then(() => profileBatch.controlBatch(fn));

  return {
    'mediaflow-source-tab': message => windowManager.source(message.windowId),
    'open-extension-tab': {
      guard: sameExtension,
      handle: async (message, sender) => {
        const sourceId = Number.isInteger(message.sourceTabId) ? message.sourceTabId : sender?.tab?.id;
        await windowManager.remember?.(sourceId);
        if (message.rememberOnly) return {};
        const tabUrl = chrome.runtime.getURL('ui/index.html?surface=tab');
        const windowId = sender?.tab?.windowId ?? message.windowId;
        let existing = null;
        if (chrome.tabs?.query) {
          const query = Number.isInteger(windowId) ? {windowId} : {currentWindow: true};
          const tabs = await chrome.tabs.query(query).catch(() => []);
          existing = tabs.find(t => (t.url || t.pendingUrl) === tabUrl) || null;
        }
        if (existing?.id != null && chrome.tabs?.update) return {tab: (await chrome.tabs.update(existing.id, {active: true})) || existing};
        if (!chrome.tabs?.create) throw Error('Tabs API unavailable');
        return {tab: await chrome.tabs.create({url: tabUrl, active: true, ...(Number.isInteger(windowId) ? {windowId} : {})})};
      }
    },
    'open-mediaflow-library': {
      guard: sameExtension,
      handle: async (_message, sender) => {
        const baseUrl = chrome.runtime.getURL('ui/index.html');
        const libraryUrl = `${baseUrl}?surface=tab&tab=profile`;
        const windowId = sender?.tab?.windowId;
        let existing = null;
        if (chrome.tabs?.query) {
          const query = Number.isInteger(windowId) ? {windowId} : {currentWindow: true};
          const tabs = await chrome.tabs.query(query).catch(() => []);
          existing = tabs.find(t => (t.url || t.pendingUrl || '').startsWith(baseUrl)) || null;
        }
        if (existing?.id != null && chrome.tabs?.update) {
          const cur = existing.url || existing.pendingUrl || '';
          const patchObj = cur === libraryUrl ? {active: true} : {url: libraryUrl, active: true};
          return {tab: (await chrome.tabs.update(existing.id, patchObj)) || existing};
        }
        if (!chrome.tabs?.create) throw Error('Tabs API unavailable');
        return {tab: await chrome.tabs.create({url: libraryUrl, active: true, ...(Number.isInteger(windowId) ? {windowId} : {})})};
      }
    },
    'mf-tab-get': {
      guard: sameExtension,
      handle: async message => {
        if (!Number.isInteger(message.tabId) || !chrome.tabs?.get) return {tab: null};
        return {tab: await chrome.tabs.get(message.tabId).catch(() => null)};
      }
    },
    'mf-tab-send': {
      guard: sameExtension,
      handle: async message => {
        if (!Number.isInteger(message.tabId) || !chrome.tabs?.sendMessage) throw Error('Tabs API unavailable');
        return {result: await tabSendMessage(message.tabId, message.payload)};
      }
    },
    'mf-run-event': {
      guard: offscreenOnly,
      sync: true,
      handle: message => {
        getReady().then(() => active.get(message.taskId)?.instance?.handle?.(message)).catch(console.error);
        return {success: true};
      }
    },
    'mf-header-add': {
      guard: offscreenOnly,
      handle: message => getReady().then(async () => ({result: await headerRules.addHeaders(message.url, message.headers, {taskId: message.taskId || ''})}))
    },
    'mf-header-release': {
      guard: offscreenOnly,
      handle: message => getReady().then(async () => { await headerRules.releaseHeaders(message.id); return {}; })
    },
    'mf-run-rpc': {
      guard: offscreenOnly,
      handle: message => getReady().then(async () => {
        const id = message.taskId;
        const entry = active.get(id);
        if (!entry || entry.instance?.runId !== message.runId || entry.deleted) throw Error('This download is no longer active');
        if (message.method === 'source') {
          const source = message.params;
          if (downloadedRecord((await historyStorage.get()).records || [], entry.task.pageUrl, source.url)) {
            serial(id, () => remove(id)).catch(console.error);
            return {result: {skip: true}};
          }
          Object.assign(entry.task, source);
          entry.kind = source.format === 'm3u8' ? 'm3u8' : 'mp4';
          await patch(id, source);
          return {result: {skip: false}};
        }
        if (message.method === 'headers') return {result: await headerRules.addHeaders(message.params.url, message.params.headers, {taskId: id})};
        if (message.method === 'release-headers') { await headerRules.releaseHeaders(message.params.id); return {}; }
        throw Error('Unknown worker operation');
      })
    },
    'media-detection-report': {
      sync: true,
      handle: (message, sender) => {
        discovery.report(message, sender);
        if (sender.tab?.id != null) notify({type: 'media-detection-updated', tabId: sender.tab.id});
        return {success: true};
      }
    },
    'media-detection-snapshot': async (message, sender) => {
      await discovery.ready?.();
      const tabId = message.tabId ?? sender?.tab?.id;
      const tab = Number.isInteger(tabId) && chrome.tabs?.get ? await chrome.tabs.get(tabId).catch(() => null) : null;
      const pageUrl = tab?.url || message.pageUrl || sender?.tab?.url || '';
      const adapter = resolveAdapter(pageUrl);
      return {
        videoInfos: Number.isInteger(tabId) ? discovery.snapshot(tabId, pageUrl) : [],
        pageUrl,
        ...(adapter?.tier === 'managed' ? {site: adapter.id} : {})
      };
    },
    // CSP-safe on-demand MAIN world probe (replaces legacy handleMessage.CQ9roOTp.js get_video_info)
    'media-player-sources': {
      guard: sender => tabOnly(sender),
      handle: (message, sender) => runMainWorldProbe({
        tabId: sender.tab.id,
        frameId: sender.frameId || 0,
        pageUrl: message.pageUrl || sender.url || sender.tab.url || ''
      })
    },
    'media-probe-run': {
      guard: sameExtension,
      handle: message => runMainWorldProbe({
        tabId: message.tabId,
        frameId: message.frameId || 0,
        pageUrl: message.pageUrl || ''
      })
    },

    'download-queue-enqueue': enqueue,
    'm3u8-download-start': enqueue,
    'mp4-download-start': enqueue,
    'download-queue-pause': message => serial(message.taskId, () => pause(message.taskId)),
    'download-queue-resume': resumeTask,
    'download-queue-retry': resumeTask,
    'download-queue-delete': removeTask,
    'download-queue-cancel': removeTask,
    'download-queue-clear-queued': clearByStatus('queued'),
    'download-queue-clear-errors': clearByStatus('error'),
    'download-queue-snapshot': () => queueStorage.get().then(state => ({state})),
    'download-history-remove': async message => {
      await historyStorage.removeRecord(message.recordId);
      if (message.recordId && historySync?.pushDelete) Promise.resolve(historySync.pushDelete(message.recordId)).catch(() => {});
    },
    'download-history-remove-many': async message => {
      const ids = [...new Set((Array.isArray(message.recordIds) ? message.recordIds : []).map(id => (typeof id === 'string' ? id.trim() : '')).filter(Boolean))];
      if (!ids.length) return {removedCount: 0};
      const idSet = new Set(ids);
      let removedIds = [];
      if (typeof historyStorage.get === 'function' && typeof historyStorage.replaceRecords === 'function') {
        const current = (await historyStorage.get())?.records || [];
        removedIds = current.filter(r => r?.id && idSet.has(r.id)).map(r => r.id);
        if (removedIds.length) await historyStorage.replaceRecords(current.filter(r => !r?.id || !idSet.has(r.id)));
      }
      if (removedIds.length && historySync?.pushDelete) {
        for (const id of removedIds) Promise.resolve(historySync.pushDelete(id)).catch(() => {});
      }
      return {removedCount: removedIds.length};
    },
    'download-history-import': async message => {
      const incoming = Array.isArray(message.records) ? message.records.filter(r => r && typeof r === 'object' && typeof r.id === 'string' && r.id.trim()) : [];
      const before = (await historyStorage.get?.())?.records || [];
      if (!incoming.length) return {importedCount: 0, totalCount: before.length};
      const beforeIds = new Set(before.map(r => r?.id).filter(Boolean));
      const merged = await historyStorage.mergeRecords(incoming, []);
      const seen = new Set();
      let importedCount = 0;
      for (const r of incoming) { if (!seen.has(r.id)) { seen.add(r.id); if (!beforeIds.has(r.id)) importedCount++; } }
      return {importedCount, totalCount: merged.length};
    },
    'download-history-clear': async () => {
      await historyStorage.clearAll();
      if (historySync?.pushClear) Promise.resolve(historySync.pushClear()).catch(() => {});
    },
    'check-visited-videos': async message => {
      const urls = Array.isArray(message.urls) ? message.urls : [];
      const result = await visitedTracker?.checkVisitedVideos?.(urls);
      return {visitedKeys: Array.isArray(result) ? result : (result?.visitedKeys || [])};
    },
    'history-sync-get-status': {
      guard: extensionPageOnly,
      handle: async () => {
        if (!historySync?.getPublicStatus) {
          return {status: {enabled: false, configured: false, hasToken: false, backendHint: '', maskedUrl: '', syncIntervalMinutes: 5}, syncState: null};
        }
        const [status, syncState] = await Promise.all([historySync.getPublicStatus(), historySync.getSyncState?.() ?? Promise.resolve(null)]);
        return {status, syncState};
      }
    },
    'history-sync-save-config': {
      guard: extensionPageOnly,
      handle: message => historySync.saveConfig({
        enabled: message.enabled, url: message.url, token: message.token, syncIntervalMinutes: message.syncIntervalMinutes,
        keepExistingUrl: message.keepExistingUrl, keepExistingToken: message.keepExistingToken
      })
    },
    'history-sync-clear-config': {guard: extensionPageOnly, handle: () => historySync.clearConfig()},
    'history-sync-test': {guard: extensionPageOnly, handle: message => historySync.testConnection({url: message.url, token: message.token})},
    'history-sync-now': {guard: extensionPageOnly, handle: () => historySync.syncNow()},
    'history-sync-wake': {guard: extensionPageOnly, handle: () => historySync.syncIfStale(30000)},
    'm3u8-download-cancel': cancelByKind('m3u8'),
    'mp4-download-cancel': cancelByKind('mp4'),
    'open-download-item': async message => {
      let items = typeof message.downloadId === 'number' ? await chrome.downloads.search({id: message.downloadId}) : [];
      if (!items.length && message.url) items = await chrome.downloads.search({url: message.url});
      if (!items.length && message.fileName) items = await chrome.downloads.search({query: [message.fileName]});
      if (!items.length) throw Error('Download not found');
      await chrome.downloads.show(items[0].id);
    },
    'open-video-page': async message => {
      const url = new URL(message.url);
      if (!/^https?:$/.test(url.protocol)) throw Error('Invalid video page');
      await chrome.tabs.create({url: url.href});
    },
    'open-downloads-folder': {sync: true, handle: () => { chrome.downloads.showDefaultFolder(); return {success: true}; }},
    'ext-fetch-text': {raw: true, handle: async message => ({text: await fetchText(message.url, message.headers)})},
    'ext-fetch-image': {raw: true, handle: async message => ({dataUrl: await fetchResource(message.url, {Referer: message.pageUrl || message.url}, true)})},
    'ext-fetch-video-metadata': async message => {
      await offscreen.ensureOffscreen();
      const result = await chrome.runtime.sendMessage({
        type: 'video-parse-metadata',
        html: await fetchText(message.url, {Referer: message.url}),
        pageUrl: message.url
      });
      if (!result?.ok) throw Error(result?.error || 'Unable to read video thumbnail');
      return result.metadata;
    },
    'extract-video-frames-progress': {
      guard: sameExtension,
      sync: true,
      handle: message => {
        const taskId = typeof message.taskId === 'string' ? message.taskId : '';
        const total = Math.max(0, Math.round(Number(message.total) || 0));
        const index = Math.max(0, Math.min(total || Number.MAX_SAFE_INTEGER, Math.round(Number(message.index) || 0)));
        const progress = Math.max(0, Math.min(100, Math.round(Number(message.progress) || (total ? (index / total) * 100 : 0))));
        const phase = ['loading', 'extracting', 'saving'].includes(message.phase) ? message.phase : (total > 0 && index >= total ? 'saving' : 'extracting');
        if (taskId && typeof queueStorage?.updateTask === 'function') {
          Promise.resolve(queueStorage.updateTask(taskId, {progress, finishNum: index, targetSegment: total, phase, status: 'downloading'})).catch(() => {});
        }
        return {success: true};
      }
    },
    'extract-video-frames': {
      guard: sameExtension,
      handle: async message => {
        const taskId = message.taskId || `frames-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const title = message.title || message.baseName || 'frame';
        const frameFmt = message.packageAsZip !== false ? 'zip' : String(message.format || 'png').replace(/^\./, '').toLowerCase();
        if (typeof queueStorage?.set === 'function') {
          await queueStorage.set(current => ({
            tasks: [...(Array.isArray(current?.tasks) ? current.tasks : []).filter(t => t?.id !== taskId), {
              id: taskId, kind: 'frames', url: message.url || '', pageUrl: message.pageUrl || message.url || '',
              format: frameFmt, outputFormat: 'source', fileName: `${title} (Frames)`, title: `${title} (Frames)`,
              status: 'downloading', phase: 'loading', progress: 0, finishNum: 0, targetSegment: 0, errorNum: 0, retryCount: 0, createdAt: Date.now()
            }]
          })).catch(() => {});
        }
        try {
          offscreen.touchActivity?.();
          await offscreen.ensureOffscreen();
          const result = await chrome.runtime.sendMessage({...message, type: 'offscreen-extract-video-frames', taskId});
          if (!result?.ok) throw Error(result?.error || 'Frame extraction failed');
          const settings = await settingsStorage?.get?.().catch(() => ({})) || {};
          const cleanSubdir = String(settings.downloadSubdir || '').replace(/\\/g, '/').split('/').map(s => s.trim()).filter(s => s && s !== '.' && s !== '..').join('/');
          const safeTitle = String(title || 'video').replace(/[\\/:*?"<>|\x00-\x1f\x7f]+/g, '_').replace(/[. ]+$/g, '').trim() || 'video';
          const withSubdirPath = rel => (cleanSubdir ? `${cleanSubdir}/${rel}` : rel);
          const downloadBlobUrl = (blobUrl, filename) => new Promise((resolve, reject) => {
            registerBlob?.(blobUrl, filename);
            chrome.downloads.download({url: blobUrl, filename, saveAs: false, conflictAction: 'uniquify'}, id => {
              const err = chrome.runtime?.lastError;
              if (err || typeof id !== 'number') reject(Error(err?.message || 'Unable to save extracted frames'));
              else {
                bindBlob?.(id, blobUrl, filename);
                resolve(id);
              }
            });
          });
          if (result.zipBlobUrl) {
            const savedPath = withSubdirPath(`${safeTitle}-frames.zip`);
            await downloadBlobUrl(result.zipBlobUrl, savedPath);
            await queueStorage.removeTask(taskId).catch(() => {});
            const donePayload = {count: Number(result.count) || 0, savedCount: 1, savedPath, mode: 'zip', taskId};
            notify?.({type: 'extract-video-frames-complete', ...donePayload});
            return donePayload;
          }
          const files = Array.isArray(result.files) ? result.files : [];
          const framesFolder = withSubdirPath(`${safeTitle}-frames`);
          let savedCount = 0;
          for (let i = 0; i < files.length; i++) {
            const file = files[i];
            if (!file?.blobUrl) continue;
            const ext = String(file.ext || message.format || 'png').replace(/^\./, '').toLowerCase();
            await downloadBlobUrl(file.blobUrl, `${framesFolder}/${safeTitle}-${String(i + 1).padStart(3, '0')}.${ext}`);
            savedCount++;
          }
          await queueStorage.removeTask(taskId).catch(() => {});
          const donePayload = {count: Number(result.count) || savedCount, savedCount, savedPath: framesFolder, mode: 'files', taskId};
          notify?.({type: 'extract-video-frames-complete', ...donePayload});
          return donePayload;
        } catch (error) {
          const errMsg = error?.message || 'Frame extraction failed';
          await queueStorage.updateTask(taskId, {status: 'error', phase: 'error', error: errMsg}).catch(() => {});
          notify?.({type: 'extract-video-frames-error', taskId, error: errMsg});
          throw error;
        } finally {
          offscreen.scheduleIdleClose?.();
        }
      }
    },
    'profile-social-append': {
      guard: sameExtension,
      handle: async message => {
        if (!profileBatch?.appendSocialProfileItems) return {addedCount: 0, totalCount: 0};
        return await profileBatch.appendSocialProfileItems({
          profileUrl: message.profileUrl, profileName: message.profileName, platform: message.platform, items: message.items
        });
      }
    },
    'history-folders-save': {
      guard: sameExtension,
      handle: async message => {
        const seen = new Set();
        const folders = [];
        for (const raw of Array.isArray(message.folders) ? message.folders : []) {
          const clean = String(raw ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 60);
          if (!clean) continue;
          const lower = clean.toLowerCase();
          if (seen.has(lower)) continue;
          seen.add(lower);
          folders.push(clean);
          if (folders.length >= 50) break;
        }
        await historyFoldersStorage.set({folders});
        return {folders};
      }
    },
    'history-set-folder': {
      guard: sameExtension,
      handle: async message => {
        const ids = [...new Set((Array.isArray(message.recordIds) ? message.recordIds : (message.recordId ? [message.recordId] : [])).map(id => String(id || '').trim()).filter(Boolean))];
        const folder = String(message.folder ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 60);
        if (!ids.length) return {updatedCount: 0, folder};
        const idSet = new Set(ids);
        const now = Date.now();
        const current = (await historyStorage.get())?.records || [];
        let updatedCount = 0;
        const next = current.map(rec => {
          if (!rec?.id || !idSet.has(rec.id)) return rec;
          updatedCount++;
          const patched = {...rec, updatedAt: now};
          if (folder) patched.folder = folder; else delete patched.folder;
          return patched;
        });
        if (updatedCount) await historyStorage.replaceRecords(next);
        return {updatedCount, folder};
      }
    },
    'profile-scan-start': {sync: true, handle: message => profileBatch.startProfileScan(message.url)},
    'profile-scan-stop': {sync: true, handle: () => profileBatch.stopProfileScan()},
    'profile-results-clear': () => profileBatch.clearProfileResults(),
    'profile-selection-update': message => profileBatch.updateSelection(message),
    'profile-batch-selected': message => runBatch(() => profileBatch.batchSelectedProfile(message))(),
    'profile-batch-start': message => runBatch(() => profileBatch.beginProfileBatch(message))(),
    'profile-batch-cancel': message => runBatch(() => profileBatch.cancelProfileBatch(message))(),
    'profile-batch-pause': message => runBatch(() => profileBatch.batchAction(message, 'pause'))(),
    'profile-batch-resume': message => runBatch(() => profileBatch.batchAction(message, 'resume'))(),
    'profile-batch-retry-failed': message => runBatch(() => profileBatch.batchAction(message, 'retry'))()
  };
}
