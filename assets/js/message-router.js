import {errorData} from './network.js';
import {downloadedRecord} from './video-details.js';
import {buildOrganizedPath, detectPlatformName, resolveOrgTemplate} from './file-organizer.js';
import {isXPage} from './x-media.js';
import {isMissavPage} from './missav-media.js';
import {isSocialPage, socialPlatform} from './social-media.js';

export const sameExtension = sender => !sender?.id || sender.id === chrome.runtime.id;

export function extensionPageOnly(sender) {
  if (!sameExtension(sender)) return false;
  if (!sender?.tab) return true;
  const senderUrl = typeof sender.url === 'string' ? sender.url : '';
  if (!senderUrl) return false;
  const popupPrefix = chrome.runtime?.getURL?.('src/pages/popup/')
    || (chrome.runtime?.id ? `chrome-extension://${chrome.runtime.id}/src/pages/popup/` : '');
  return Boolean(popupPrefix && senderUrl.startsWith(popupPrefix));
}

export function offscreenOnly(sender) {
  const prefix = chrome.runtime?.getURL?.('src/pages/offscreen/');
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
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject);
      }
    } catch (error) {
      reject(error);
    }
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
    try {
      operation = Promise.resolve(handler.handle(message, sender));
    } catch (error) {
      operation = Promise.reject(error);
    }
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
        const tabUrl = chrome.runtime.getURL('src/pages/popup/index.html?surface=tab');
        const windowId = sender?.tab?.windowId ?? message.windowId;
        let existing = null;
        if (chrome.tabs?.query) {
          const query = Number.isInteger(windowId) ? {windowId} : {currentWindow: true};
          const tabs = await chrome.tabs.query(query).catch(() => []);
          existing = tabs.find(t => (t.url || t.pendingUrl) === tabUrl) || null;
        }
        if (existing?.id != null && chrome.tabs?.update) {
          const updated = await chrome.tabs.update(existing.id, {active: true});
          return {tab: updated || existing};
        }
        if (!chrome.tabs?.create) throw Error('Tabs API unavailable');
        const created = await chrome.tabs.create({
          url: tabUrl,
          active: true,
          ...(Number.isInteger(windowId) ? {windowId} : {})
        });
        return {tab: created};
      }
    },
    'open-mediaflow-library': {
      guard: sameExtension,
      handle: async (_message, sender) => {
        const baseUrl = chrome.runtime.getURL('src/pages/popup/index.html');
        const libraryUrl = `${baseUrl}?surface=tab&tab=profile`;
        const windowId = sender?.tab?.windowId;
        let existing = null;
        if (chrome.tabs?.query) {
          const query = Number.isInteger(windowId) ? {windowId} : {currentWindow: true};
          const tabs = await chrome.tabs.query(query).catch(() => []);
          existing = tabs.find(t => {
            const url = t.url || t.pendingUrl || '';
            return url.startsWith(baseUrl);
          }) || null;
        }
        if (existing?.id != null && chrome.tabs?.update) {
          const currentUrl = existing.url || existing.pendingUrl || '';
          const patch = currentUrl === libraryUrl ? {active: true} : {url: libraryUrl, active: true};
          const updated = await chrome.tabs.update(existing.id, patch);
          return {tab: updated || existing};
        }
        if (!chrome.tabs?.create) throw Error('Tabs API unavailable');
        const created = await chrome.tabs.create({
          url: libraryUrl,
          active: true,
          ...(Number.isInteger(windowId) ? {windowId} : {})
        });
        return {tab: created};
      }
    },
    'mf-tab-get': {
      guard: sameExtension,
      handle: async message => {
        if (!Number.isInteger(message.tabId) || !chrome.tabs?.get) return {tab: null};
        const tab = await chrome.tabs.get(message.tabId).catch(() => null);
        return {tab};
      }
    },
    'mf-tab-send': {
      guard: sameExtension,
      handle: async message => {
        if (!Number.isInteger(message.tabId) || !chrome.tabs?.sendMessage) {
          throw Error('Tabs API unavailable');
        }
        const result = await tabSendMessage(message.tabId, message.payload);
        return {result};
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
      handle: message => getReady().then(async () => ({result: await headerRules.addHeaders(message.url, message.headers)}))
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
        if (message.method === 'headers') return {result: await headerRules.addHeaders(message.params.url, message.params.headers)};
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
      const tab = Number.isInteger(tabId) && chrome.tabs?.get
        ? await Promise.resolve().then(() => chrome.tabs.get(tabId)).catch(() => null)
        : null;
      const pageUrl = tab?.url || message.pageUrl || sender?.tab?.url || '';
      const socialSite = isSocialPage(pageUrl) ? socialPlatform(pageUrl) : '';
      return {
        videoInfos: Number.isInteger(tabId) ? discovery.snapshot(tabId, pageUrl) : [],
        pageUrl,
        ...(isXPage(pageUrl) ? {site: 'x'} : isMissavPage(pageUrl) ? {site: 'missav'} : socialSite ? {site: socialSite} : {})
      };
    },
    'media-player-sources': {
      guard: sender => tabOnly(sender) && Boolean(chrome.tabs?.sendMessage),
      handle: (_message, sender) => chrome.tabs.sendMessage(sender.tab.id, {command: 'get_video_info'}, {frameId: sender.frameId || 0}).catch(() => ({}))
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
      if (message.recordId && historySync?.pushDelete) {
        Promise.resolve(historySync.pushDelete(message.recordId)).catch(() => {});
      }
    },
    'download-history-remove-many': async message => {
      const ids = [...new Set(
        (Array.isArray(message.recordIds) ? message.recordIds : [])
          .map(id => (typeof id === 'string' ? id.trim() : ''))
          .filter(Boolean)
      )];
      if (!ids.length) return {removedCount: 0};
      const idSet = new Set(ids);
      let removedIds = [];
      if (typeof historyStorage.get === 'function' && typeof historyStorage.replaceRecords === 'function') {
        const current = (await historyStorage.get())?.records || [];
        removedIds = current.filter(record => record?.id && idSet.has(record.id)).map(record => record.id);
        if (removedIds.length) {
          await historyStorage.replaceRecords(current.filter(record => !record?.id || !idSet.has(record.id)));
        }
      } else {
        for (const id of ids) {
          await historyStorage.removeRecord(id);
          removedIds.push(id);
        }
      }
      if (removedIds.length && historySync?.pushDelete) {
        for (const id of removedIds) {
          Promise.resolve(historySync.pushDelete(id)).catch(() => {});
        }
      }
      return {removedCount: removedIds.length};
    },
    'download-history-import': async message => {
      const incoming = Array.isArray(message.records)
        ? message.records.filter(rec => rec && typeof rec === 'object' && typeof rec.id === 'string' && rec.id.trim())
        : [];
      const beforeRecords = (await historyStorage.get?.())?.records || [];
      if (!incoming.length) return {importedCount: 0, totalCount: beforeRecords.length};
      const beforeIds = new Set(beforeRecords.map(rec => rec?.id).filter(Boolean));
      const merged = typeof historyStorage.mergeRecords === 'function'
        ? await historyStorage.mergeRecords(incoming, [])
        : incoming;
      const totalCount = Array.isArray(merged) ? merged.length : ((await historyStorage.get?.())?.records || []).length;
      const seenIncoming = new Set();
      let importedCount = 0;
      for (const rec of incoming) {
        if (seenIncoming.has(rec.id)) continue;
        seenIncoming.add(rec.id);
        if (!beforeIds.has(rec.id)) importedCount++;
      }
      if (historySync?.syncNow) {
        const status = await historySync.getPublicStatus?.().catch(() => null);
        const settings = status ? null : await settingsStorage?.get?.().catch(() => null);
        if (status?.enabled || settings?.historySyncEnabled) {
          Promise.resolve(historySync.syncNow()).catch(() => {});
        }
      }
      return {importedCount, totalCount};
    },
    'download-history-clear': async () => {
      await historyStorage.clearAll();
      if (historySync?.pushClear) {
        Promise.resolve(historySync.pushClear()).catch(() => {});
      }
    },
    'check-visited-videos': async message => {
      const urls = Array.isArray(message.urls) ? message.urls : [];
      const result = await visitedTracker?.checkVisitedVideos?.(urls);
      const visitedKeys = Array.isArray(result) ? result : (result?.visitedKeys || []);
      return {visitedKeys};
    },
    'history-sync-get-status': {
      guard: extensionPageOnly,
      handle: async () => {
        if (!historySync?.getPublicStatus) {
          return {
            status: {
              enabled: false,
              configured: false,
              hasToken: false,
              backendHint: '',
              maskedUrl: '',
              syncIntervalMinutes: 5
            },
            syncState: null
          };
        }
        const [status, syncState] = await Promise.all([
          historySync.getPublicStatus(),
          historySync.getSyncState?.() ?? Promise.resolve(null)
        ]);
        return {status, syncState};
      }
    },
    'history-sync-save-config': {
      guard: extensionPageOnly,
      handle: async message => {
        if (!historySync?.saveConfig) {
          throw Error('History sync is not initialized.');
        }
        return await historySync.saveConfig({
          enabled: message.enabled,
          url: message.url,
          token: message.token,
          syncIntervalMinutes: message.syncIntervalMinutes,
          keepExistingUrl: message.keepExistingUrl,
          keepExistingToken: message.keepExistingToken
        });
      }
    },
    'history-sync-clear-config': {
      guard: extensionPageOnly,
      handle: async () => {
        if (!historySync?.clearConfig) {
          throw Error('History sync is not initialized.');
        }
        return await historySync.clearConfig();
      }
    },
    'history-sync-test': {
      guard: extensionPageOnly,
      handle: async message => {
        if (!historySync?.testConnection) {
          return {ok: false, backend: '', count: 0, error: 'History sync is not initialized.'};
        }
        return await historySync.testConnection({url: message.url, token: message.token});
      }
    },
    'history-sync-now': {
      guard: extensionPageOnly,
      handle: async () => {
        if (!historySync?.syncNow) {
          return {ok: false, syncedCount: 0, lastSyncedAt: 0, backend: '', error: 'History sync is not initialized.'};
        }
        return await historySync.syncNow();
      }
    },
    'history-sync-wake': {
      guard: extensionPageOnly,
      handle: async () => {
        if (!historySync?.syncIfStale) {
          return {ok: false, skipped: true};
        }
        return await historySync.syncIfStale(30000);
      }
    },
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
    'open-downloads-folder': {
      sync: true,
      handle: () => { chrome.downloads.showDefaultFolder(); return {success: true}; }
    },
    'ext-fetch-text': {
      raw: true,
      handle: async message => ({text: await fetchText(message.url, message.headers)})
    },
    'ext-fetch-image': {
      raw: true,
      handle: async message => ({dataUrl: await fetchResource(message.url, {Referer: message.pageUrl || message.url}, true)})
    },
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
        if (taskId && typeof queueStorage?.updateTask === 'function') {
          Promise.resolve(queueStorage.updateTask(taskId, {
            progress,
            finishNum: index,
            targetSegment: total,
            phase: total > 0 && index >= total ? 'saving' : 'extracting',
            status: 'downloading'
          })).catch(() => {});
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
        const framesTask = {
          id: taskId,
          kind: 'frames',
          url: message.url || '',
          pageUrl: message.pageUrl || message.url || '',
          format: frameFmt,
          outputFormat: 'source',
          fileName: `${title} (Frames)`,
          title: `${title} (Frames)`,
          status: 'downloading',
          phase: 'extracting',
          progress: 0,
          finishNum: 0,
          targetSegment: 0,
          errorNum: 0,
          retryCount: 0,
          createdAt: Date.now()
        };
        if (typeof queueStorage?.set === 'function') {
          await queueStorage.set(current => ({
            tasks: [...(Array.isArray(current?.tasks) ? current.tasks : []).filter(t => t?.id !== taskId), framesTask]
          })).catch(() => {});
        }
        try {
          await offscreen.ensureOffscreen();
          const result = await chrome.runtime.sendMessage({
            type: 'extract-video-frames',
            ...message,
            taskId
          });
          if (!result?.ok) throw Error(result?.error || 'Frame extraction failed');

          const settings = await settingsStorage?.get?.().catch(() => ({})) || {};
          const downloadSubdir = settings.downloadSubdir || '';
          const useChannelFolder = settings.useChannelFolder !== false;
          const tpl = resolveOrgTemplate(settings.fileOrgPreset || 'creator', settings.fileOrgTemplate);
          const creator = message.creator || '';
          const platform = message.platform || detectPlatformName(message.pageUrl || message.url || '');
          const revokeUrls = [];
          let savedCount = 0;
          let succeeded = false;

          const downloadBlobUrl = async (blobUrl, filename) => {
            await new Promise((resolve, reject) => {
              try {
                const maybePromise = chrome.downloads.download(
                  {url: blobUrl, filename, saveAs: false, conflictAction: 'uniquify'},
                  id => {
                    const err = chrome.runtime?.lastError;
                    if (err || typeof id !== 'number') reject(Error(err?.message || 'Unable to save extracted frames'));
                    else resolve(id);
                  }
                );
                if (maybePromise && typeof maybePromise.then === 'function') {
                  maybePromise.then(resolve, reject);
                }
              } catch (error) {
                reject(error);
              }
            });
          };

          try {
            if (typeof queueStorage?.updateTask === 'function') {
              await queueStorage.updateTask(taskId, {phase: 'saving', progress: 100}).catch(() => {});
            }
            if (result.zipBlobUrl) {
              revokeUrls.push(result.zipBlobUrl);
              const basePath = buildOrganizedPath(
                tpl,
                {platform, creator, title: `${title}-frames`, mediaType: 'Frames', format: 'zip', pageUrl: message.pageUrl || message.url || ''},
                {downloadSubdir, useChannelFolder}
              );
              await downloadBlobUrl(result.zipBlobUrl, `${basePath}.zip`);
              savedCount = 1;
              succeeded = true;
              if (typeof queueStorage?.removeTask === 'function') {
                await queueStorage.removeTask(taskId).catch(() => {});
              }
              return {
                count: Number(result.count) || 0,
                savedCount,
                mode: 'zip',
                taskId
              };
            }
            const cleanSubdir = String(downloadSubdir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            const files = Array.isArray(result.files) ? result.files : [];
            for (let i = 0; i < files.length; i++) {
              const file = files[i];
              if (!file?.blobUrl) continue;
              revokeUrls.push(file.blobUrl);
              const ext = String(file.ext || message.format || 'png').replace(/^\./, '').toLowerCase();
              const stem = String(file.name || `${title}-${String(i + 1).padStart(3, '0')}`).replace(/\.(?:png|jpe?g|webp|avif|bmp)$/i, '');
              const basePath = buildOrganizedPath(
                tpl,
                {platform, creator, title: stem, mediaType: 'Frames', format: ext, pageUrl: message.pageUrl || message.url || ''},
                {downloadSubdir, useChannelFolder}
              );
              const finalPath = /(?:^|\/)Frames\//i.test(basePath)
                ? basePath
                : (cleanSubdir && basePath.startsWith(cleanSubdir + '/')
                  ? `${cleanSubdir}/Frames/${basePath.slice(cleanSubdir.length + 1)}`
                  : `Frames/${basePath}`);
              await downloadBlobUrl(file.blobUrl, `${finalPath}.${ext}`);
              savedCount++;
            }
            succeeded = true;
            if (typeof queueStorage?.removeTask === 'function') {
              await queueStorage.removeTask(taskId).catch(() => {});
            }
            return {
              count: Number(result.count) || savedCount,
              savedCount,
              mode: 'files',
              taskId
            };
          } finally {
            // Only revoke immediately on failure; successful saves rely on offscreen's
            // TTL so chrome.downloads can finish reading the blob URL without aborting.
            if (!succeeded) {
              for (const blobUrl of revokeUrls) {
                Promise.resolve(chrome.runtime?.sendMessage?.({type: 'revoke-blob-url', blobUrl})).catch(() => {});
              }
            }
          }
        } catch (error) {
          if (typeof queueStorage?.updateTask === 'function') {
            await queueStorage.updateTask(taskId, {
              status: 'error',
              phase: 'error',
              error: error?.message || 'Frame extraction failed'
            }).catch(() => {});
          }
          throw error;
        }
      }
    },
    'profile-social-append': {
      guard: sameExtension,
      handle: async message => {
        if (!profileBatch?.appendSocialProfileItems) return {addedCount: 0, totalCount: 0};
        return await profileBatch.appendSocialProfileItems({
          profileUrl: message.profileUrl,
          profileName: message.profileName,
          platform: message.platform,
          items: message.items
        });
      }
    },
    'history-folders-save': {
      guard: sameExtension,
      handle: async message => {
        if (!historyFoldersStorage?.set) throw Error('History folders storage unavailable');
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
        const ids = [...new Set(
          (Array.isArray(message.recordIds) ? message.recordIds : (message.recordId ? [message.recordId] : []))
            .map(id => String(id || '').trim())
            .filter(Boolean)
        )];
        const folder = String(message.folder ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 60);
        if (!ids.length) return {updatedCount: 0, folder};
        const idSet = new Set(ids);
        const now = Date.now();
        const updatedRecords = [];
        if (typeof historyStorage.get === 'function' && typeof historyStorage.replaceRecords === 'function') {
          const current = (await historyStorage.get())?.records || [];
          const next = current.map(rec => {
            if (!rec?.id || !idSet.has(rec.id)) return rec;
            const patched = {...rec, updatedAt: now};
            if (folder) patched.folder = folder;
            else delete patched.folder;
            updatedRecords.push(patched);
            return patched;
          });
          if (updatedRecords.length) {
            await historyStorage.replaceRecords(next);
          }
        }
        if (updatedRecords.length && historySync) {
          if (updatedRecords.length === 1 && historySync.pushRecord) {
            Promise.resolve(historySync.pushRecord(updatedRecords[0])).catch(() => {});
          } else if (historySync.syncNow) {
            const status = await historySync.getPublicStatus?.().catch(() => null);
            const settings = status ? null : await settingsStorage?.get?.().catch(() => null);
            if (status?.enabled || settings?.historySyncEnabled) {
              Promise.resolve(historySync.syncNow()).catch(() => {});
            }
          }
        }
        return {updatedCount: updatedRecords.length, folder};
      }
    },
    'profile-scan-start': {
      sync: true,
      handle: message => profileBatch.startProfileScan(message.url)
    },
    'profile-scan-stop': {
      sync: true,
      handle: () => profileBatch.stopProfileScan()
    },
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
