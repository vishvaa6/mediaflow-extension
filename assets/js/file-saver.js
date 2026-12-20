import {isAnyImageFormat, normalizeImageTarget, resolveImageMime} from './image-converter.js';

const CLEAR_RETRY = {retryAt: undefined, retryAttempt: undefined, retryMax: undefined, retryError: undefined};

const MEDIA_MIME_MAP = Object.freeze({
  ts: 'video/MP2T',
  m3u8: 'video/MP2T',
  webm: 'video/webm',
  mp4: 'video/mp4',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  wav: 'audio/wav',
  flac: 'audio/flac'
});

function resolveMediaMime(fmt) {
  if (isAnyImageFormat(fmt)) return resolveImageMime(fmt);
  return MEDIA_MIME_MAP[fmt] || 'video/mp4';
}

export function createFileSaver({
  ensureOffscreen,
  registerBlob,
  bindBlob,
  clearBlob,
  formatFilename,
  withSubdir,
  notify,
  queueStorage,
  settingsStorage,
  active,
  useOffscreen = false,
  needsMp4Rebuild,
  patch,
  progress,
  completed,
  failed,
  recordCompletion,
  removeTaskCache,
  schedule,
  onCompleted,
  scheduleIdleClose
}) {
  async function saveFile({opfsFileName, fileName, format, downloadSubdir, onProgress, bytesReceived, entry, meta}) {
    if (entry?.deleted) throw Error('Batch cancelled');
    await ensureOffscreen();
    const rawFmt = String(format || '').toLowerCase().trim();
    const fmt = rawFmt === 'jpeg' ? 'jpg' : rawFmt;
    const isImage = isAnyImageFormat(fmt);
    let saveExt = fmt === 'm3u8' ? 'ts' : (fmt || 'mp4');
    let blobUrl = null;

    if (isImage) {
      let targetFormat = entry?.task?.imageOutputFormat;
      let quality = entry?.task?.imageQuality;
      if (!targetFormat || quality === undefined) {
        try {
          const settings = await settingsStorage?.get?.();
          if (!targetFormat) targetFormat = settings?.imageOutputFormat;
          if (quality === undefined) quality = settings?.imageQuality;
        } catch {}
      }
      const normalizedTarget = normalizeImageTarget(targetFormat);
      if (normalizedTarget !== 'original') {
        try {
          const converted = await chrome.runtime.sendMessage({
            type: 'convert-image-blob',
            filename: opfsFileName,
            targetFormat: normalizedTarget,
            quality: quality ?? 0.92,
            sourceExt: fmt
          });
          if (converted?.ok && converted.blobUrl) {
            blobUrl = converted.blobUrl;
            saveExt = converted.ext || normalizedTarget;
          }
        } catch {}
      }
    }

    if (!blobUrl) {
      const mimeType = resolveMediaMime(fmt);
      const result = await chrome.runtime.sendMessage({type: 'OPFS_TO_BLOB_URL', filename: opfsFileName, mimeType});
      if (!result?.ok || !result.blobUrl) throw Error(result?.error || 'Could not open the cached video');
      blobUrl = result.blobUrl;
    }

    let downloadId, done = false, changed = null;
    try {
      if (entry) entry.phase = 'saving';
      const baseName = fileName || 'video';
      const formattedName = meta ? formatFilename(baseName, saveExt, meta) : formatFilename(baseName, saveExt);
      const name = withSubdir(formattedName, downloadSubdir);
      if (entry?.deleted) throw Error('Batch cancelled');
      await new Promise((resolve, reject) => {
        const finish = error => {
          if (done) return;
          done = true;
          error ? reject(error) : resolve();
        };
        changed = delta => {
          if (delta.id !== downloadId) return;
          if (delta.state?.current === 'complete') finish();
          else if (delta.state?.current === 'interrupted') finish(Error(delta.error?.current || 'File save interrupted'));
        };
        chrome.downloads.onChanged.addListener(changed);
        registerBlob?.(blobUrl, name);
        chrome.downloads.download({url: blobUrl, filename: name, saveAs: false, conflictAction: 'uniquify'}, async id => {
          if (chrome.runtime.lastError || typeof id !== 'number') {
            finish(Error(chrome.runtime.lastError?.message || 'Unable to save video'));
            return;
          }
          downloadId = id;
          bindBlob?.(id, blobUrl, name);
          if (entry?.deleted) {
            await chrome.downloads.cancel(id).catch(() => {});
            finish(Error('Batch cancelled'));
            return;
          }
          onProgress?.({progress: 95, bytesReceived, isFileDownloading: true, chromeDownloadId: id, savedFileName: name});
          // Cover a completion event arriving before the download callback.
          try {
            const [item] = await chrome.downloads.search({id});
            if (item?.state === 'complete') finish();
            else if (item?.state === 'interrupted') finish(Error(item.error || 'File save interrupted'));
          } catch (error) {
            finish(error);
          }
        });
      });
    } finally {
      if (changed) chrome.downloads.onChanged.removeListener(changed);
      try {
        clearBlob?.(blobUrl, downloadId);
      } finally {
        await notify({type: 'revoke-blob-url', blobUrl});
        scheduleIdleClose?.();
      }
    }
  }

  async function exportCachedSave(task, previous) {
    // Some browsers cannot resume an interrupted blob download. Save the same
    // committed cache again instead of leaving the task permanently paused.
    if (needsMp4Rebuild?.(task)) {
      const oldId = previous?.saveId ?? task.chromeDownloadId;
      if (typeof oldId === 'number') await chrome.downloads.cancel(oldId).catch(() => {});
      if (previous) { previous.finished = true; clearTimeout(previous.progressTimer); await previous.instance?.destroy?.(false); }
      active.delete(task.id);
      await patch(task.id, {status: 'queued', outputReady: false, chromeDownloadId: undefined, isFileDownloading: false, ...CLEAR_RETRY});
      schedule();
      return;
    }
    const entry = {
      kind: task.format === 'm3u8' ? 'm3u8' : 'mp4',
      phase: 'saving',
      paused: false,
      task,
      instance: {getBytesReceived: () => task.cachedBytes || task.fetchedBytes || 0, destroy: async () => {}}
    };
    if (previous) { previous.finished = true; clearTimeout(previous.progressTimer); }
    active.set(task.id, entry);
    const oldId = previous?.saveId ?? task.chromeDownloadId;
    if (typeof oldId === 'number') await chrome.downloads.cancel(oldId).catch(() => {});
    await previous?.instance?.destroy?.(false);
    Object.assign(entry.task, {status: 'downloading', ...CLEAR_RETRY});
    await patch(task.id, {status: 'downloading', isFileDownloading: true, chromeDownloadId: undefined, error: undefined, needsSourceRefresh: undefined, downloadSpeed: 0, speedFormatted: '', ...CLEAR_RETRY});
    const settings = await settingsStorage.get();
    const exportFormat = task.outputExtension || (task.outputFormat === 'ts' ? 'ts' : task.outputFormat === 'webm' ? 'webm' : task.format);
    saveFile({
      opfsFileName: task.outputCacheFileName || task.opfsCacheFileName,
      fileName: task.fileName,
      format: exportFormat,
      downloadSubdir: settings.downloadSubdir || '',
      entry,
      bytesReceived: entry.instance.getBytesReceived(),
      onProgress: data => progress(task, entry, data)
    }).then(() => completed(task, entry), error => failed(task, entry, error.message)).catch(console.error);
  }

  // Restore saves after a worker restart, including paused browser downloads.
  async function handleDownloadChange(delta) {
    if (!queueStorage) return;
    for (const task of (await queueStorage.get()).tasks) {
      if (task.chromeDownloadId !== delta.id || (active.has(task.id) && !active.get(task.id).recoveredSave)) continue;
      const entry = active.get(task.id);
      if (delta.state?.current === 'complete') {
        if (entry) { await completed(task, entry); continue; }
        await recordCompletion(task);
        if (useOffscreen) await notify({type: 'mf-offscreen-command', command: 'drop', taskId: task.id});
        await queueStorage.removeTask(task.id);
        await removeTaskCache(task);
        await schedule();
        await onCompleted?.();
      } else if (delta.state?.current === 'interrupted') {
        const recovered = entry || {
          kind: task.format === 'm3u8' ? 'm3u8' : 'mp4',
          phase: 'saving',
          paused: false,
          task,
          instance: {getBytesReceived: () => task.cachedBytes || 0}
        };
        if (!entry) active.set(task.id, recovered);
        await failed(task, recovered, Error(delta.error?.current || 'File save interrupted'));
      } else if (delta.paused) {
        await patch(task.id, {
          status: delta.paused.current ? (task.queueLimited ? 'queued' : 'paused') : 'downloading',
          ...(delta.paused.current ? CLEAR_RETRY : {})
        });
      }
    }
  }

  function installDownloadListener() {
    chrome.downloads?.onChanged?.addListener(handleDownloadChange);
    return handleDownloadChange;
  }

  return {saveFile, exportCachedSave, handleDownloadChange, installDownloadListener};
}
