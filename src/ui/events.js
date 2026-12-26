import {icon} from './icons.js';
import {videoKey} from '../core/video-keys.js';
import {isManagedSite as isViewportManagedSite, isStoryImageFormat} from '../sites/registry.js';
import {mediaHeaders} from '../core/media-headers.js';
import {settingsStorage} from '../background/storage.js';
import {FILE_ORG_PRESET_TEMPLATES, previewOrganizedPath} from '../core/file-organizer.js';
import {
  state,
  pendingTaskActions,
  requestRender,
  showToast,
  applyTasks,
  applyHistorySyncStatus,
  normalizeProfileQuality,
  refreshMediaDetection,
  refreshFramesVideoMeta,
  patchFramesProgressUi,
  profileVideoDownloaded,
  currentProfileSelection,
  selectProfileVideos,
  scanProfile,
  currentBatchProfileKey,
  updateBatchControls,
  batchDownloadProfileVideos
} from './state.js';
import {t, cleanFileName, escapeHtml, normalizeFormat, getTaskSourceUrl, getSourceDomain} from './format.js';
import {filterAndSortHistory, historyToCsv, parseImportedHistory} from './tabs/history.js';

function clearHistorySyncDrafts(scroll) {
  state.historySyncUrlDraft = '';
  state.historySyncTokenDraft = '';
  const urlInput = scroll?.querySelector('#settings-history-sync-url');
  const tokenInput = scroll?.querySelector('#settings-history-sync-token');
  if (urlInput) urlInput.value = '';
  if (tokenInput) tokenInput.value = '';
}

function readHistorySyncDrafts(scroll) {
  const urlInput = scroll?.querySelector('#settings-history-sync-url');
  const tokenInput = scroll?.querySelector('#settings-history-sync-token');
  return {
    hasUrlInput: Boolean(urlInput),
    hasTokenInput: Boolean(tokenInput),
    urlDraft: String(urlInput ? urlInput.value : state.historySyncUrlDraft || '').trim(),
    tokenDraft: String(tokenInput ? tokenInput.value : state.historySyncTokenDraft || '')
  };
}

function syncBackendDisplayName(backend) {
  if (backend === 'firebase') return 'Firebase';
  if (backend === 'http') return 'Sync server';
  return backend || '';
}

function setHistorySyncStatus(message, status = '') {
  state.historySyncMessage = message;
  state.historySyncMessageStatus = status;
}

function wakeHistorySync() {
  try {
    chrome.runtime?.sendMessage?.({type: 'history-sync-wake'})?.catch?.(() => {});
  } catch {}
}

function buildSaveConfigPayload({enabled, urlDraft, tokenDraft, syncIntervalMinutes, keepExistingUrl, keepExistingToken} = {}) {
  const payload = {
    keepExistingUrl: keepExistingUrl !== false,
    keepExistingToken: keepExistingToken !== false
  };
  if (typeof enabled === 'boolean') payload.enabled = enabled;
  if (syncIntervalMinutes != null) payload.syncIntervalMinutes = Number(syncIntervalMinutes);
  if (urlDraft) {
    payload.url = urlDraft;
    payload.keepExistingUrl = false;
  }
  if (tokenDraft) {
    payload.token = tokenDraft;
    payload.keepExistingToken = false;
  }
  return payload;
}

async function saveHistorySyncConfig(scroll, options = {}) {
  const response = await chrome.runtime.sendMessage({
    type: 'history-sync-save-config',
    ...buildSaveConfigPayload(options)
  });
  if (!response) {
    throw Error('Background worker did not respond — reload MediaFlow on brave://extensions (or chrome://extensions).');
  }
  if (response.success === false) {
    throw Error(response.error || 'Unable to save sync configuration');
  }
  applyHistorySyncStatus(response.status, response.syncState);
  clearHistorySyncDrafts(scroll);
  state.historySyncEditingUrl = false;
  return response;
}

async function saveHistorySyncFromForm(scroll) {
  if (state.historySyncBusy) return;
  const {urlDraft, tokenDraft} = readHistorySyncDrafts(scroll);
  if (!urlDraft && !state.historySyncConfigured) {
    const message = 'Enter a Firebase Realtime Database or HTTP(S) sync server URL first.';
    setHistorySyncStatus(message, 'error');
    requestRender();
    showToast(message, 'error');
    return;
  }
  state.historySyncBusy = true;
  setHistorySyncStatus('Saving sync settings…', '');
  requestRender();
  try {
    await saveHistorySyncConfig(scroll, {
      enabled: !state.historySyncConfigured ? true : undefined,
      urlDraft,
      tokenDraft,
      syncIntervalMinutes: state.historySyncIntervalMinutes,
      keepExistingUrl: !urlDraft,
      keepExistingToken: !tokenDraft
    });
    const message = state.historySyncMaskedUrl
      ? `Saved · ${state.historySyncMaskedUrl}`
      : 'Sync settings saved';
    setHistorySyncStatus(message, 'ok');
    showToast('Sync settings saved', 'success');
  } catch (error) {
    const message = error?.message || 'Unable to save sync settings';
    setHistorySyncStatus(message, 'error');
    showToast(message, 'error');
  } finally {
    state.historySyncBusy = false;
    requestRender();
  }
}

async function clearHistorySyncConfig(scroll) {
  if (state.historySyncBusy) return;
  state.historySyncBusy = true;
  setHistorySyncStatus('Clearing sync settings…', '');
  requestRender();
  try {
    const response = await chrome.runtime.sendMessage({type: 'history-sync-clear-config'});
    if (!response) {
      throw Error('Background worker did not respond — reload MediaFlow on brave://extensions (or chrome://extensions).');
    }
    if (response.success === false) {
      throw Error(response.error || 'Unable to clear sync settings');
    }
    applyHistorySyncStatus(response.status, response.syncState);
    clearHistorySyncDrafts(scroll);
    state.historySyncEditingUrl = false;
    setHistorySyncStatus('Sync configuration cleared', 'ok');
    showToast('Sync configuration cleared', 'success');
  } catch (error) {
    const message = error?.message || 'Unable to clear sync settings';
    setHistorySyncStatus(message, 'error');
    showToast(message, 'error');
  } finally {
    state.historySyncBusy = false;
    requestRender();
  }
}

async function runHistorySyncAction(scroll, {pendingText, fallbackError, action}) {
  if (state.historySyncBusy) return;
  const drafts = readHistorySyncDrafts(scroll);
  if (!state.historySyncConfigured && !drafts.urlDraft) {
    const message = 'Enter a Firebase Realtime Database or HTTP(S) sync server URL first.';
    setHistorySyncStatus(message, 'error');
    requestRender();
    showToast(message, 'error');
    return;
  }
  state.historySyncBusy = true;
  setHistorySyncStatus(pendingText, '');
  requestRender();
  try {
    const outcome = await action(drafts);
    if (!outcome) return;
    setHistorySyncStatus(outcome.message, outcome.ok ? 'ok' : 'error');
    showToast(outcome.message, outcome.ok ? 'success' : 'error');
  } catch (error) {
    const message = error.message || fallbackError;
    setHistorySyncStatus(message, 'error');
    showToast(message, 'error');
  } finally {
    state.historySyncBusy = false;
    requestRender();
  }
}

async function testHistorySyncConnection(scroll) {
  await runHistorySyncAction(scroll, {
    pendingText: 'Testing connection…',
    fallbackError: 'Connection test failed',
    async action({hasUrlInput, urlDraft, tokenDraft}) {
      const payload = {type: 'history-sync-test'};
      if (hasUrlInput && urlDraft) {
        payload.url = urlDraft;
        if (tokenDraft) payload.token = tokenDraft;
      } else if (tokenDraft) {
        payload.token = tokenDraft;
      }
      const response = await chrome.runtime.sendMessage(payload);
      if (!response) {
        return {ok: false, message: 'Background worker did not respond — reload MediaFlow on brave://extensions (or chrome://extensions).'};
      }
      if (!response.ok) return {ok: false, message: response.error || 'Connection test failed'};
      const backendLabel = response.backend ? ` (${syncBackendDisplayName(response.backend)})` : '';
      const countLabel = typeof response.count === 'number' ? ` · ${response.count} records` : '';
      return {ok: true, message: `Connected${backendLabel}${countLabel}`};
    }
  });
}

async function syncHistoryNow(scroll) {
  await runHistorySyncAction(scroll, {
    pendingText: 'Syncing history…',
    fallbackError: 'History sync failed',
    async action({hasUrlInput, urlDraft, tokenDraft}) {
      if (hasUrlInput && (urlDraft || tokenDraft)) {
        await saveHistorySyncConfig(scroll, {
          urlDraft,
          tokenDraft,
          syncIntervalMinutes: state.historySyncIntervalMinutes,
          keepExistingUrl: !urlDraft,
          keepExistingToken: !tokenDraft
        });
      }
      const response = await chrome.runtime.sendMessage({type: 'history-sync-now'});
      if (!response) {
        return {ok: false, message: 'Background worker did not respond — reload MediaFlow on brave://extensions (or chrome://extensions).'};
      }
      if (!response.ok) return {ok: false, message: response.error || 'History sync failed'};
      const pulled = Number(response.lastPulledCount) || 0;
      const pushed = Number(response.lastPushedCount) || 0;
      const deduped = Number(response.dedupedCount) || 0;
      state.historySyncState = {
        ...(state.historySyncState || {}),
        lastSyncedAt: response.lastSyncedAt || Date.now(),
        lastError: '',
        backend: response.backend || state.historySyncState?.backend || '',
        lastPulledCount: pulled,
        lastPushedCount: pushed,
        dedupedCount: deduped
      };
      const backendLabel = response.backend ? ` (${syncBackendDisplayName(response.backend)})` : '';
      const countLabel = typeof response.syncedCount === 'number' ? ` · ${response.syncedCount} records` : '';
      const deltaLabel = ` · ↓${pulled} ↑${pushed}`;
      const dedupLabel = deduped > 0 ? ` · ${deduped} deduped` : '';
      return {ok: true, message: `Synced${backendLabel}${countLabel}${deltaLabel}${dedupLabel}`};
    }
  });
}

const VIDEO_OUTPUT_FORMAT_LIST = ['mp4', 'source', 'ts', 'webm', 'audio'];
const IMAGE_OUTPUT_FORMAT_LIST = ['original', 'jpg', 'png', 'webp', 'avif', 'bmp'];
const ALL_IMAGE_EXT_SET = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'bmp', 'svg']);

async function updateOutputFormat(value) {
  const previous = state.outputFormat;
  state.outputFormat = VIDEO_OUTPUT_FORMAT_LIST.includes(value) ? value : 'mp4';
  try {
    await settingsStorage.setOutputFormat(state.outputFormat);
  } catch (error) {
    state.outputFormat = previous;
    requestRender();
    showToast(error.message, 'error');
  }
}

async function updateImageOutputFormat(value) {
  const previous = state.imageOutputFormat;
  const normalized = value === 'jpeg' ? 'jpg' : String(value || '').toLowerCase();
  state.imageOutputFormat = IMAGE_OUTPUT_FORMAT_LIST.includes(normalized) ? normalized : 'original';
  try {
    await settingsStorage.setImageOutputFormat(state.imageOutputFormat);
  } catch (error) {
    state.imageOutputFormat = previous;
    requestRender();
    showToast(error.message, 'error');
  }
}

async function updateImageQuality(value) {
  const previous = state.imageQuality;
  const numeric = Number(value);
  const clamped = Number.isFinite(numeric) ? Math.max(0.6, Math.min(1, Math.round(numeric * 100) / 100)) : 0.92;
  state.imageQuality = clamped;
  try {
    await settingsStorage.setImageQuality(clamped);
  } catch (error) {
    state.imageQuality = previous;
    requestRender();
    showToast(error.message, 'error');
  }
}

function updateFileOrgPreviewDom(scroll) {
  const previewEl = (scroll || document).querySelector?.('[data-role="file-org-preview"]');
  if (previewEl) {
    previewEl.textContent = previewOrganizedPath(state.fileOrgTemplate, state.downloadSubdir);
  }
}

async function saveFileOrgConfig({preset = state.fileOrgPreset, template = state.fileOrgTemplate} = {}) {
  const prevPreset = state.fileOrgPreset;
  const prevTemplate = state.fileOrgTemplate;
  state.fileOrgPreset = preset;
  state.fileOrgTemplate = template;
  try {
    const saved = await settingsStorage.setFileOrgConfig({preset, template});
    if (saved?.fileOrgPreset) state.fileOrgPreset = saved.fileOrgPreset;
    if (saved?.fileOrgTemplate) state.fileOrgTemplate = saved.fileOrgTemplate;
  } catch (error) {
    state.fileOrgPreset = prevPreset;
    state.fileOrgTemplate = prevTemplate;
    showToast(error?.message || 'Unable to save folder template', 'error');
  }
}

async function extractFramesFromActiveVideo(btn) {
  if (state.framesBusy) return;
  const isVideoItem = item => {
    if (!item?.videoUrl) return false;
    const fmt = normalizeFormat(item.format, item.videoUrl);
    return !isStoryImageFormat(fmt) && !ALL_IMAGE_EXT_SET.has(fmt);
  };
  const explicitIdx = btn?.dataset?.videoIndex != null
    ? Number(btn.dataset.videoIndex)
    : (state.framesVideoIndex != null && Number.isInteger(Number(state.framesVideoIndex)) ? Number(state.framesVideoIndex) : NaN);
  const explicitVideo = Number.isFinite(explicitIdx) ? state.detectedVideos[explicitIdx] : null;
  const video = (explicitVideo && isVideoItem(explicitVideo))
    ? explicitVideo
    : state.detectedVideos.find(isVideoItem) || explicitVideo || state.detectedVideos[0];
  if (!video?.videoUrl) {
    state.framesStatus = 'No detected video available for frame extraction.';
    state.framesProgress = {percent: 0, done: 0, total: 0, phase: 'error', taskId: ''};
    showToast(state.framesStatus, 'error');
    requestRender();
    return;
  }
  const selectedFmt = normalizeFormat(video.format, video.videoUrl);
  if (isStoryImageFormat(selectedFmt) || ALL_IMAGE_EXT_SET.has(selectedFmt)) {
    state.framesStatus = 'Frame extraction works on videos, not photo items.';
    state.framesProgress = {percent: 0, done: 0, total: 0, phase: 'error', taskId: ''};
    showToast(state.framesStatus, 'error');
    requestRender();
    return;
  }
  state.framesBusy = true;
  state.framesStatus = '';
  state.framesProgress = {percent: 0, done: 0, total: 0, phase: 'loading', taskId: ''};
  if (state.activeTab === 'video') state.downloadView = 'queue';
  requestRender();
  try {
    const mode = ['fps', 'current', 'interval', 'count', 'range'].includes(state.framesMode) ? state.framesMode : 'interval';
    const useRange = mode === 'range' || mode === 'fps';
    const frameFormat = ['png', 'jpg', 'webp'].includes(state.framesFormat) ? state.framesFormat : 'png';
    const frameBaseName = cleanFileName(state.customFilename || video.title || state.activePageTitle || 'frame', false);
    let currentPlaybackSec = 0;
    if (mode === 'current') {
      // Fast path: capture directly from the active tab's playing <video> element in <20ms
      // (avoids downloading/remuxing an entire HLS stream just for 1 frame; falls back if CORS-tainted).
      if (state.activeBrowserTabId != null) {
        const directCapture = await sendTabMessage(state.activeBrowserTabId, {
          command: 'capture_current_video_frame',
          format: frameFormat,
          quality: state.imageQuality
        }).catch(() => null);
        if (directCapture?.ok && directCapture.dataUrl) {
          const cleanSubdir = String(state.downloadSubdir || '').replace(/\\/g, '/').split('/').map(s => s.trim()).filter(s => s && s !== '.' && s !== '..').join('/');
          const safeName = `${frameBaseName || 'frame'}-01.${directCapture.ext || frameFormat}`;
          const savedPath = cleanSubdir ? `${cleanSubdir}/${safeName}` : safeName;
          await new Promise((resolve, reject) => {
            chrome.downloads.download({url: directCapture.dataUrl, filename: savedPath, saveAs: false, conflictAction: 'uniquify'}, id => {
              const err = chrome.runtime?.lastError;
              if (err || typeof id !== 'number') reject(Error(err?.message || 'Unable to save captured frame'));
              else resolve(id);
            });
          });
          state.framesProgress = {percent: 100, done: 1, total: 1, phase: 'done', taskId: ''};
          state.framesStatus = `Saved 1 frame → Downloads/${savedPath}`;
          showToast(state.framesStatus, 'success');
          return;
        }
      }
      const meta = await refreshFramesVideoMeta();
      if (Number.isFinite(meta?.currentTime) && meta.currentTime > 0) {
        currentPlaybackSec = meta.currentTime;
      }
    }
    const rawQual = Array.isArray(video.quality) ? video.quality[0] : video.quality;
    const payload = {
      type: 'extract-video-frames',
      url: video.videoUrl,
      sourceFormat: selectedFmt,
      audioUrl: video.audioUrl || '',
      qualityChoice: rawQual && rawQual !== 'Auto' ? String(rawQual) : '',
      pageUrl: video.pageUrl || state.activePageUrl || '',
      headers: mediaHeaders(video.headers, state.activePageUrl),
      title: state.customFilename || video.title || state.activePageTitle || 'video',
      baseName: frameBaseName,
      mode,
      intervalSec: Math.max(0.1, Number(state.framesIntervalSec) || 2),
      frameCount: Math.max(1, Math.min(300, Math.round(Number(state.framesCount) || 10))),
      fps: Math.max(0.5, Math.min(60, Number(state.framesFps) || 24)),
      startSec: mode === 'current' ? currentPlaybackSec : (useRange ? Math.max(0, Number(state.framesStartSec) || 0) : 0),
      endSec: useRange ? Math.max(0, Number(state.framesEndSec) || 0) : 0,
      maxFrames: mode === 'fps' ? 3600 : 300,
      format: frameFormat,
      quality: state.imageQuality,
      packageAsZip: state.framesZip !== false
    };
    const response = await chrome.runtime.sendMessage(payload);
    if (!response || response.success === false || response.error) {
      throw Error(response?.error || 'Frame extraction failed');
    }
    const count = Number(response.count) || 0;
    const savedCount = Number(response.savedCount) || count;
    const destSuffix = response.savedPath ? ` → Downloads/${response.savedPath}` : '';
    state.framesProgress = {percent: 100, done: count, total: count, phase: 'done', taskId: ''};
    state.framesStatus = response.mode === 'zip' || state.framesZip
      ? `Saved ${count} frame${count === 1 ? '' : 's'} as ZIP${destSuffix}`
      : `Saved ${savedCount} frame${savedCount === 1 ? '' : 's'}${destSuffix}`;
    showToast(state.framesStatus, 'success');
  } catch (error) {
    state.framesProgress = {percent: 0, done: 0, total: 0, phase: 'error', taskId: ''};
    state.framesStatus = error?.message || 'Frame extraction failed';
    showToast(state.framesStatus, 'error');
  } finally {
    state.framesBusy = false;
    patchFramesProgressUi();
    requestRender();
  }
}

async function saveNewHistoryFolder(rawName) {
  const name = String(rawName || '').trim().slice(0, 60);
  if (!name) {
    state.historyAddingFolder = false;
    requestRender();
    return;
  }
  const existing = Array.isArray(state.historyFolders) ? state.historyFolders : [];
  const next = existing.some(item => String(item).toLowerCase() === name.toLowerCase())
    ? existing
    : [...existing, name].slice(0, 50);
  try {
    const response = await chrome.runtime.sendMessage({type: 'history-folders-save', folders: next});
    if (!response || response.success === false) {
      throw Error(response?.error || 'Unable to save folder');
    }
    state.historyFolders = Array.isArray(response.folders) ? response.folders : next;
    state.historyAddingFolder = false;
    showToast(`Folder "${name}" saved`, 'success');
  } catch (error) {
    showToast(error?.message || 'Unable to save folder', 'error');
  }
  requestRender();
}

async function assignHistoryFolder(recordIds, rawFolder) {
  const ids = Array.isArray(recordIds) ? recordIds.filter(Boolean) : [];
  if (!ids.length) return;
  const folder = String(rawFolder || '').trim().slice(0, 60);
  try {
    const response = await chrome.runtime.sendMessage({type: 'history-set-folder', recordIds: ids, folder});
    if (!response || response.success === false) {
      throw Error(response?.error || 'Unable to update folder');
    }
    showToast(folder ? `Moved ${ids.length} item${ids.length === 1 ? '' : 's'} to "${folder}"` : `Removed folder from ${ids.length} item${ids.length === 1 ? '' : 's'}`, 'success');
    return true;
  } catch (error) {
    showToast(error?.message || 'Unable to update folder', 'error');
    return false;
  }
}

function openSourceUrl(url) {
  if (!url) return;
  chrome.runtime.sendMessage({type: 'open-video-page', url}, response => {
    const error = chrome.runtime.lastError;
    if (error || !response?.success) {
      showToast(error?.message || response?.error || 'Unable to open source page', 'error');
    }
  });
}

async function copySourceUrl(url) {
  if (!url) return;
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      const input = document.createElement('textarea');
      input.value = url;
      input.setAttribute('readonly', '');
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      document.execCommand?.('copy');
      input.remove();
    }
    showToast('Source URL copied', 'success');
  } catch {
    showToast('Unable to copy source URL', 'error');
  }
}

function handleTaskAction(btn) {
  const action = btn.getAttribute('data-action');
  const taskId = btn.getAttribute('data-id');
  if (!action || !taskId) return;

  if (action === 'open-source') {
    const task = state.tasks.find(item => item.id === taskId);
    const sourceUrl = getTaskSourceUrl(task);
    if (!sourceUrl) return;
    openSourceUrl(sourceUrl);
    return;
  }

  if (pendingTaskActions.has(taskId)) return;
  const type = {
    pause: 'download-queue-pause',
    resume: 'download-queue-resume',
    delete: 'download-queue-delete',
    retry: 'download-queue-retry'
  }[action];
  if (!type) return;

  pendingTaskActions.add(taskId);
  btn.disabled = true;
  const task = state.tasks.find(item => item.id === taskId);
  chrome.runtime.sendMessage({type, taskId, ...(action === 'retry' ? {task} : {})}, response => {
    const error = chrome.runtime.lastError;
    pendingTaskActions.delete(taskId);
    if (error || !response?.success) {
      showToast(error?.message || response?.error || 'Action failed', 'error');
    } else {
      chrome.runtime.sendMessage({type: 'download-queue-snapshot'}, result => {
        if (!chrome.runtime.lastError && result?.state?.tasks) applyTasks(result.state.tasks);
      });
    }
    if (btn.isConnected) btn.disabled = false;
  });
}

function enqueueDetectedVideo(btn) {
  const idx = Number(btn.getAttribute('data-download-index'));
  const video = state.detectedVideos[idx];
  if (!video) return;

  const title = isViewportManagedSite(video.site) && (!state.customFilename || state.customFilename === state.activePageTitle)
    ? video.title || state.activePageTitle || 'video'
    : state.customFilename || video.title || state.activePageTitle || 'video';
  const cleanTitle = cleanFileName(title, state.useChannelFolder);
  const normalizedFmt = normalizeFormat(video.format, video.videoUrl);
  const isImage = isStoryImageFormat(normalizedFmt) || ALL_IMAGE_EXT_SET.has(normalizedFmt);
  const card = btn.closest?.('.detected-item-card');
  const rawImgFmt = card?.querySelector?.('[data-image-format-select]')?.value || video.imageOutputFormat || state.imageOutputFormat || 'original';
  const normalizedImgFmt = rawImgFmt === 'jpeg' ? 'jpg' : String(rawImgFmt || 'original').toLowerCase();
  const imageOutputFormat = IMAGE_OUTPUT_FORMAT_LIST.includes(normalizedImgFmt) ? normalizedImgFmt : 'original';
  const qualStr = Array.isArray(video.quality) ? String(video.quality[0]) : String(video.quality || (isImage ? 'Photo' : 'Auto'));

  chrome.runtime.sendMessage(
    {
      type: 'download-queue-enqueue',
      url: video.videoUrl,
      fileName: cleanTitle,
      format: normalizedFmt,
      outputFormat: isImage ? 'source' : state.outputFormat,
      ...(isImage ? {imageOutputFormat, imageQuality: state.imageQuality} : {}),
      quality: qualStr,
      pageUrl: video.pageUrl || state.activePageUrl,
      title: video.title || state.activePageTitle || title,
      thumbnail: video.thumbnail || state.videoThumbnail,
      thumbnails: video.thumbnails || state.videoThumbnails,
      headers: mediaHeaders(video.headers, state.activePageUrl),
      ...(video.audioUrl ? {audioUrl: video.audioUrl} : {}),
      ...(video.totalBytes > 0 ? {totalBytes: video.totalBytes} : {})
    },
    res => {
      if (res && res.success) showToast(t('toastEnqueued'), 'success');
      else showToast(res?.error || 'Failed to enqueue', 'error');
    }
  );
}

function bindChromeEvents(app) {
  app.querySelectorAll('button[title]').forEach(button => {
    if (!button.hasAttribute('aria-label') && !button.textContent.trim()) {
      button.setAttribute('aria-label', button.title);
    }
  });

  app.addEventListener('click', async event => {
    const closeBtn = event.target.closest('#btn-close-overlay');
    if (closeBtn) {
      window.parent.postMessage({type: 'mediaflow-overlay-close'}, '*');
      return;
    }

    if (event.target.closest('#btn-ambient-queue')) {
      state.activeTab = 'video';
      state.downloadView = 'queue';
      requestRender();
      return;
    }

    if (event.target.closest('#btn-open-side-panel')) {
      const surface = document.documentElement.dataset.surface;
      try {
        if (!chrome.sidePanel?.open) throw Error('Side panel requires a newer Chrome/Chromium version');
        const target = state.activeBrowserTabId
          ? {tabId: state.activeBrowserTabId}
          : {windowId: (await chrome.windows?.getCurrent?.())?.id};
        await chrome.sidePanel.open(target);
        if (surface === 'overlay') window.parent.postMessage({type: 'mediaflow-overlay-close'}, '*');
        else if (surface === 'popup' && location.protocol === 'chrome-extension:') window.close?.();
      } catch (error) {
        showToast(error?.message || 'Unable to open side panel', 'error');
      }
      return;
    }

    const openTabBtn = event.target.closest('#btn-open-browser-tab');
    if (openTabBtn) {
      const surface = document.documentElement.dataset.surface;
      const sourceTabId = state.activeBrowserTabId;
      try {
        if (surface !== 'overlay' && chrome.tabs?.create && chrome.runtime?.getURL) {
          await chrome.runtime.sendMessage({type: 'open-extension-tab', sourceTabId, rememberOnly: true}).catch(() => {});
          await chrome.tabs.create({url: chrome.runtime.getURL('src/pages/popup/index.html?surface=tab'), active: true});
          if (location.protocol === 'chrome-extension:' && surface === 'popup') window.close?.();
        } else {
          const response = await chrome.runtime.sendMessage({type: 'open-extension-tab', sourceTabId});
          if (response && response.success === false) throw Error(response.error || 'Unable to open browser tab');
          window.parent.postMessage({type: 'mediaflow-overlay-close'}, '*');
        }
      } catch (error) {
        showToast(error.message, 'error');
      }
      return;
    }

    const tabBtn = event.target.closest('.popup-tab-btn[data-tab]');
    if (tabBtn) {
      const tab = tabBtn.getAttribute('data-tab');
      if (tab) {
        state.activeTab = tab;
        if (tab === 'history') wakeHistorySync();
        if (tab === 'frames') refreshFramesVideoMeta();
        requestRender();
      }
    }
  });
}

function bindVideoQueueEvents(scroll) {
  scroll.addEventListener('click', event => {
    const viewBtn = event.target.closest('[data-download-view]');
    if (viewBtn) {
      state.downloadView = viewBtn.dataset.downloadView;
      requestRender();
      return;
    }

    if (event.target.closest('#btn-open-frames-tab')) {
      state.activeTab = 'frames';
      refreshFramesVideoMeta();
      requestRender();
      return;
    }

    if (event.target.closest('#btn-toggle-frames-panel')) {
      state.framesPanelOpen = !state.framesPanelOpen;
      requestRender();
      return;
    }

    const extractBtn = event.target.closest('#btn-extract-frames');
    if (extractBtn) {
      extractFramesFromActiveVideo(extractBtn);
      return;
    }

    if (event.target.closest('#btn-refresh-detection, [data-refresh-detection]')) {
      refreshMediaDetection(true);
      return;
    }

    const filterBtn = event.target.closest('[data-queue-filter]');
    if (filterBtn) {
      state.queueFilter = filterBtn.dataset.queueFilter || 'all';
      state.queuePage = 0;
      requestRender();
      return;
    }

    if (event.target.closest('#btn-pause-all-queue')) {
      const targets = state.tasks.filter(t => t.status === 'downloading' || t.status === 'retrying' || t.status === 'queued');
      targets.forEach(t => chrome.runtime.sendMessage({type: 'download-queue-pause', taskId: t.id}));
      if (targets.length) showToast(`Pausing ${targets.length} download${targets.length === 1 ? '' : 's'}`, 'info');
      return;
    }

    if (event.target.closest('#btn-resume-all-queue')) {
      const targets = state.tasks.filter(t => t.status === 'paused');
      targets.forEach(t => chrome.runtime.sendMessage({type: 'download-queue-resume', taskId: t.id}));
      if (targets.length) showToast(`Resuming ${targets.length} download${targets.length === 1 ? '' : 's'}`, 'info');
      return;
    }

    if (event.target.closest('#btn-retry-all-errors')) {
      const targets = state.tasks.filter(t => t.status === 'error');
      targets.forEach(t => chrome.runtime.sendMessage({type: 'download-queue-retry', taskId: t.id, task: t}));
      if (targets.length) showToast(`Retrying ${targets.length} failed download${targets.length === 1 ? '' : 's'}`, 'info');
      return;
    }

    if (event.target.closest('#btn-download-all-detected')) {
      const buttons = [...scroll.querySelectorAll('.detected-item-card .btn-download-action:not(:disabled)')];
      buttons.forEach(btn => enqueueDetectedVideo(btn));
      if (buttons.length) showToast(`Queued ${buttons.length} item${buttons.length === 1 ? '' : 's'}`, 'success');
      return;
    }

    const downloadBtn = event.target.closest('.btn-download-action');
    if (downloadBtn) {
      enqueueDetectedVideo(downloadBtn);
      return;
    }

    if (event.target.closest('#btn-clear-queued')) {
      chrome.runtime.sendMessage({type: 'download-queue-clear-queued'});
      return;
    }

    if (event.target.closest('#btn-clear-errors')) {
      chrome.runtime.sendMessage({type: 'download-queue-clear-errors'});
      return;
    }

    if (event.target.closest('#queue-prev')) {
      state.queuePage -= 1;
      requestRender();
      document.querySelector('.queue-section')?.scrollIntoView({block: 'start'});
      return;
    }

    if (event.target.closest('#queue-next')) {
      state.queuePage += 1;
      requestRender();
      document.querySelector('.queue-section')?.scrollIntoView({block: 'start'});
      return;
    }

    if (event.target.closest('#btn-view-history')) {
      state.activeTab = 'history';
      wakeHistorySync();
      requestRender();
      return;
    }

    const emptyAction = event.target.closest('[data-empty-action]');
    if (emptyAction) {
      const target = emptyAction.dataset.emptyAction;
      if (target === 'detected') {
        state.downloadView = 'detected';
        requestRender();
      } else if (target === 'profile') {
        state.activeTab = 'profile';
        requestRender();
      }
      return;
    }

    const actionBtn = event.target.closest('[data-action][data-id]');
    if (actionBtn) {
      handleTaskAction(actionBtn);
    }
  });

  scroll.addEventListener('input', event => {
    if (event.target.matches('#filename-editor-input')) {
      state.customFilename = event.target.value;
      return;
    }
    if (event.target.matches('#frames-interval-input')) {
      state.framesIntervalSec = Math.max(0.1, Number(event.target.value) || 2);
      return;
    }
    if (event.target.matches('#frames-count-input')) {
      state.framesCount = Math.max(1, Math.min(300, Math.round(Number(event.target.value) || 10)));
      return;
    }
    if (event.target.matches('#frames-start-input')) {
      state.framesStartSec = Math.max(0, Number(event.target.value) || 0);
      return;
    }
    if (event.target.matches('#frames-end-input')) {
      state.framesEndSec = Math.max(0, Number(event.target.value) || 0);
    }
  });

  scroll.addEventListener('change', async event => {
    if (event.target.matches('[data-image-format-select]')) {
      const card = event.target.closest('.detected-item-card');
      const btn = card?.querySelector('.btn-download-action');
      const idx = btn ? Number(btn.getAttribute('data-download-index')) : Number(event.target.dataset.imageFormatSelect);
      const val = event.target.value === 'jpeg' ? 'jpg' : String(event.target.value || 'original').toLowerCase();
      const fmt = IMAGE_OUTPUT_FORMAT_LIST.includes(val) ? val : 'original';
      if (Number.isFinite(idx) && state.detectedVideos[idx]) {
        state.detectedVideos[idx].imageOutputFormat = fmt;
      }
      return;
    }
    if (event.target.matches('#frames-mode-select')) {
      state.framesMode = ['fps', 'current', 'interval', 'count', 'range'].includes(event.target.value) ? event.target.value : 'interval';
      requestRender();
      return;
    }
    if (event.target.matches('#frames-fps-select')) {
      const fps = Number(event.target.value);
      state.framesFps = Number.isFinite(fps) && fps >= 0.5 && fps <= 60 ? fps : 24;
      return;
    }
    if (event.target.matches('#frames-format-select')) {
      state.framesFormat = ['png', 'jpg', 'webp'].includes(event.target.value) ? event.target.value : 'png';
      return;
    }
    if (event.target.matches('#frames-zip-toggle')) {
      state.framesZip = Boolean(event.target.checked);
      return;
    }
    if (event.target.matches('.detected-item-select')) {
      const card = event.target.closest('.detected-item-card');
      const btn = card?.querySelector('.btn-download-action');
      const idx = Number(event.target.value);
      const video = state.detectedVideos[idx];
      if (btn && video) {
        btn.setAttribute('data-download-index', String(idx));
        const queuedUrls = new Set(state.tasks.filter(task => task.status !== 'error').map(task => task.url));
        const alreadyQueued = queuedUrls.has(video.videoUrl);
        btn.disabled = alreadyQueued;
        btn.innerHTML = alreadyQueued ? `${icon('check')} In Queue` : `${icon('download')} ${t('popupActionDownload')}`;
      }
      return;
    }
    if (event.target.matches('[data-output-format]')) {
      await updateOutputFormat(event.target.value);
      return;
    }
    if (event.target.matches('[data-queue-limit]')) {
      state.maxConcurrentTasks = await settingsStorage.setMaxConcurrentTasks(event.target.value);
      requestRender();
    }
  });
}

function bindProfileEvents(scroll) {
  const profileGrid = scroll.querySelector('.profile-video-grid');
  const libraryDetails = scroll.querySelector('#profile-library-details');
  const showLibraryDetails = scroll.querySelector('#btn-show-library-details');

  function setLibraryDetailsCollapsed(collapsed) {
    if (!libraryDetails || !showLibraryDetails || state.profileDetailsCollapsed === collapsed) return;
    if (collapsed && libraryDetails.contains(document.activeElement)) return;
    state.profileDetailsCollapsed = collapsed;
    libraryDetails.classList.toggle('is-collapsed', collapsed);
    libraryDetails.setAttribute('aria-hidden', String(collapsed));
    libraryDetails.inert = collapsed;
    showLibraryDetails.hidden = !collapsed;
    if (!collapsed && document.activeElement === showLibraryDetails) profileGrid?.focus({preventScroll: true});
  }

  profileGrid?.addEventListener('scroll', () => {
    if (profileGrid.scrollTop <= 1) setLibraryDetailsCollapsed(false);
    else if (profileGrid.scrollTop > 48) setLibraryDetailsCollapsed(true);
  }, {passive: true});

  scroll.addEventListener('wheel', event => {
    const grid = scroll.querySelector('.profile-video-grid');
    if (!grid || !event.deltaY || event.ctrlKey || grid.contains(event.target) || event.target.closest?.('select,textarea,[contenteditable="true"]')) return;
    for (let node = event.target; node && node !== scroll; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) return;
    }
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? grid.clientHeight : 1);
    if (delta < 0 && grid.scrollTop <= 0 || delta > 0 && grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 1) return;
    grid.scrollTop += delta;
    event.preventDefault();
  }, {passive: false});

  scroll.querySelector('#profile-source-details')?.addEventListener('toggle', event => {
    if (event.target.isConnected) state.profileSourceOpen = event.target.open;
  });

  scroll.addEventListener('click', async event => {
    if (event.target.closest('#btn-show-library-details')) {
      setLibraryDetailsCollapsed(false);
      return;
    }

    if (event.target.closest('#btn-profile-hide-downloaded')) {
      state.profileHideDownloaded = !state.profileHideDownloaded;
      state.profileGridPage = 0;
      requestRender({resetProfileScroll: true});
      return;
    }

    const mediaFilterBtn = event.target.closest('[data-profile-media-filter]');
    if (mediaFilterBtn) {
      const next = mediaFilterBtn.dataset.profileMediaFilter || 'all';
      state.profileMediaFilter = ['all', 'video', 'image'].includes(next) ? next : 'all';
      state.profileGridPage = 0;
      requestRender({resetProfileScroll: true});
      return;
    }

    const recentBtn = event.target.closest('.recent-creator-chip[data-recent-creator-url]');
    if (recentBtn) {
      const url = recentBtn.dataset.recentCreatorUrl;
      if (url) {
        state.profileInputUrl = url;
        scanProfile(url);
      }
      return;
    }

    if (event.target.closest('#btn-clear-profile-results')) {
      if (state.isClearingProfile) return;
      state.isClearingProfile = true;
      requestRender();
      try {
        const response = await chrome.runtime.sendMessage({type: 'profile-results-clear'});
        if (!response?.success) throw Error(response?.error || 'Unable to clear profile results');
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        state.isClearingProfile = false;
        requestRender();
      }
      return;
    }

    if (event.target.closest('#btn-cancel-profile-batch')) {
      if (state.isCancellingBatch) return;
      state.isCancellingBatch = true;
      updateBatchControls();
      try {
        const response = await chrome.runtime.sendMessage({
          type: 'profile-batch-cancel',
          batchId: state.profileBatchId,
          profileKey: currentBatchProfileKey()
        });
        if (!response?.success) throw Error(response?.error || 'Unable to cancel batch');
      } catch (error) {
        state.isCancellingBatch = false;
        updateBatchControls();
        showToast(error.message, 'error');
      }
      return;
    }

    if (event.target.closest('#btn-pause-profile-batch') || event.target.closest('#btn-retry-profile-batch')) {
      if (state.batchControlPending) return;
      const action = event.target.closest('#btn-pause-profile-batch')
        ? (state.profileBatch?.batchPaused ? 'resume' : 'pause')
        : 'retry-failed';
      state.batchControlPending = true;
      updateBatchControls();
      try {
        const response = await chrome.runtime.sendMessage({type: 'profile-batch-' + action, batchId: state.profileBatchId});
        if (!response?.success) throw Error(response?.error || 'Unable to update batch');
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        state.batchControlPending = false;
        updateBatchControls();
      }
      return;
    }

    if (event.target.closest('#btn-stop-profile-scan')) {
      chrome.runtime.sendMessage({type: 'profile-scan-stop'});
      return;
    }

    if (event.target.closest('#profile-grid-prev')) {
      state.profileGridPage -= 1;
      requestRender({resetProfileScroll: true});
      return;
    }

    if (event.target.closest('#profile-grid-next')) {
      state.profileGridPage += 1;
      requestRender({resetProfileScroll: true});
      return;
    }

    if (event.target.closest('#btn-fetch-profile-videos')) {
      const url = scroll.querySelector('#profile-url-input')?.value.trim();
      if (url) scanProfile(url);
      return;
    }

    if (event.target.closest('#btn-profile-select-all')) {
      selectProfileVideos({type: 'new'});
      return;
    }

    if (event.target.closest('#btn-profile-clear-selection')) {
      selectProfileVideos({type: 'clear'});
      return;
    }

    if (event.target.closest('#btn-profile-open-queue')) {
      state.activeTab = 'video';
      state.downloadView = 'queue';
      requestRender();
      return;
    }

    if (event.target.closest('#btn-profile-cancel-range')) {
      selectProfileVideos({type: 'clear'});
      return;
    }

    if (event.target.closest('#btn-profile-range')) {
      const selection = currentProfileSelection();
      const picking = selection?.mode === 'range' && !selection.end;
      selectProfileVideos({type: picking ? 'clear' : 'range'});
      return;
    }

    if (event.target.closest('#btn-batch-download')) {
      batchDownloadProfileVideos();
      return;
    }

    const card = event.target.closest('.profile-video-card');
    if (card) {
      if (event.target.tagName === 'INPUT' || state.isBatchEnqueuing) return;
      const id = card.getAttribute('data-video-id');
      if (!id) return;
      const video = state.profileVideos.find(item => item.id === id);
      if (state.selectionPending || profileVideoDownloaded(video) && !(currentProfileSelection()?.mode === 'range' && !currentProfileSelection().end)) {
        return;
      }
      selectProfileVideos({type: 'pick', key: videoKey(video.url)}, video);
    }
  });

  scroll.addEventListener('change', async event => {
    const checkbox = event.target.closest('.profile-video-checkbox');
    if (checkbox) {
      const id = checkbox.getAttribute('data-video-id');
      if (!id || state.isBatchEnqueuing || state.selectionPending) return;
      const video = state.profileVideos.find(item => item.id === id);
      if (profileVideoDownloaded(video) && !(currentProfileSelection()?.mode === 'range' && !currentProfileSelection().end)) {
        checkbox.checked = false;
        return;
      }
      selectProfileVideos({type: 'pick', key: videoKey(video.url)}, video);
      return;
    }

    if (event.target.matches('#profile-quality-select')) {
      state.profileQuality = normalizeProfileQuality(event.target.value);
      globalThis.chrome?.storage?.local?.set?.({mediaflowProfileQuality: state.profileQuality})?.catch?.(() => {});
      return;
    }

    if (event.target.matches('#profile-sort-select')) {
      state.profileSort = event.target.value || 'default';
      state.profileGridPage = 0;
      requestRender({resetProfileScroll: true});
      return;
    }

    if (event.target.matches('[data-output-format]')) {
      await updateOutputFormat(event.target.value);
    }
  });

  scroll.addEventListener('input', event => {
    if (event.target.matches('#profile-url-input')) {
      state.profileInputUrl = event.target.value;
      return;
    }
    if (event.target.matches('#profile-filter-input')) {
      state.profileSearchQuery = event.target.value;
      state.profileGridPage = 0;
      requestRender({resetProfileScroll: true});
    }
  });

  scroll.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.matches('#profile-url-input')) {
      const url = event.target.value.trim();
      if (url) scanProfile(url);
    }
  });
}

function triggerBlobDownload(content, filename, mimeType) {
  try {
    const blob = new Blob([content], {type: mimeType});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

function enqueueHistoryRecord(record) {
  if (!record?.url) return Promise.resolve({success: false, error: 'Download URL unavailable'});
  const normalizedFmt = normalizeFormat(record.format, record.url);
  const isImage = isStoryImageFormat(normalizedFmt);
  const fileName = cleanFileName(record.fileName || record.title || 'video', state.useChannelFolder);
  return new Promise(resolve => {
    chrome.runtime.sendMessage(
      {
        type: 'download-queue-enqueue',
        url: record.url,
        fileName,
        format: normalizedFmt,
        outputFormat: isImage ? 'source' : state.outputFormat,
        quality: record.quality || (isImage ? 'Photo' : 'Auto'),
        pageUrl: record.pageUrl || '',
        title: record.title || record.fileName || 'Video',
        creator: record.creator || '',
        thumbnail: record.thumbnail || '',
        thumbnails: Array.isArray(record.thumbnails) ? record.thumbnails : []
      },
      res => {
        const err = chrome.runtime.lastError;
        if (err) resolve({success: false, error: err.message});
        else resolve(res || {success: false, error: 'Failed to enqueue'});
      }
    );
  });
}

function getFilteredHistoryRecords() {
  return filterAndSortHistory(state.history, {
    query: state.historyQuery,
    typeFilter: state.historyTypeFilter || 'all',
    dateFilter: state.historyDateFilter || 'all',
    siteFilter: state.historySiteFilter || 'all',
    sortBy: state.historySort || 'newest'
  });
}

function resetHistoryFilters() {
  state.historyQuery = '';
  state.historyTypeFilter = 'all';
  state.historyDateFilter = 'all';
  state.historySiteFilter = 'all';
  state.historyPage = 0;
}

function bindHistoryEvents(scroll) {
  const selectedIds = state.historySelectedIds instanceof Set ? state.historySelectedIds : (state.historySelectedIds = new Set());

  scroll.addEventListener('click', async event => {
    const typeFilterBtn = event.target.closest('[data-history-type-filter]');
    if (typeFilterBtn) {
      state.historyTypeFilter = typeFilterBtn.dataset.historyTypeFilter || 'all';
      state.historyPage = 0;
      requestRender();
      return;
    }

    const folderFilterBtn = event.target.closest('[data-history-folder-filter]');
    if (folderFilterBtn) {
      state.historyFolderFilter = folderFilterBtn.dataset.historyFolderFilter || 'all';
      state.historyPage = 0;
      requestRender();
      return;
    }

    if (event.target.closest('#btn-history-add-folder')) {
      const existingInput = scroll.querySelector('#history-new-folder-input');
      if (state.historyAddingFolder && existingInput && existingInput.value.trim()) {
        await saveNewHistoryFolder(existingInput.value);
        return;
      }
      state.historyAddingFolder = !state.historyAddingFolder;
      requestRender();
      if (state.historyAddingFolder) {
        document.getElementById('history-new-folder-input')?.focus?.({preventScroll: true});
      }
      return;
    }

    if (event.target.closest('#btn-history-sync-now')) {
      await syncHistoryNow(scroll);
      return;
    }

    if (event.target.closest('#btn-clear-history')) {
      if (!state.history.length) return;
      state.historyConfirmClear = true;
      requestRender();
      return;
    }

    if (event.target.closest('#btn-cancel-clear-history')) {
      state.historyConfirmClear = false;
      requestRender();
      return;
    }

    if (event.target.closest('#btn-confirm-clear-history')) {
      state.historyConfirmClear = false;
      chrome.runtime.sendMessage({type: 'download-history-clear'}, response => {
        if (chrome.runtime.lastError || !response?.success) {
          showToast(chrome.runtime.lastError?.message || response?.error || 'Unable to clear history', 'error');
        } else {
          selectedIds.clear();
          state.historyLightboxId = '';
          showToast('History cleared', 'success');
        }
        requestRender();
      });
      return;
    }

    if (event.target.closest('#btn-history-reset-filters')) {
      resetHistoryFilters();
      requestRender();
      return;
    }

    if (event.target.closest('#btn-history-view-mode')) {
      state.historyViewMode = state.historyViewMode === 'grid' ? 'list' : 'grid';
      requestRender();
      return;
    }

    if (event.target.closest('#btn-history-export-json')) {
      const records = getFilteredHistoryRecords();
      if (!records.length) return;
      const dateTag = new Date().toISOString().slice(0, 10);
      const payload = JSON.stringify({version: 1, exportedAt: new Date().toISOString(), records}, null, 2);
      if (triggerBlobDownload(payload, `mediaflow-history-${dateTag}.json`, 'application/json')) {
        showToast(`Exported ${records.length} record${records.length === 1 ? '' : 's'} as JSON`, 'success');
      } else {
        showToast('Unable to export JSON', 'error');
      }
      return;
    }

    if (event.target.closest('#btn-history-export-csv')) {
      const records = getFilteredHistoryRecords();
      if (!records.length) return;
      const dateTag = new Date().toISOString().slice(0, 10);
      const csv = historyToCsv(records);
      if (triggerBlobDownload(csv, `mediaflow-history-${dateTag}.csv`, 'text/csv;charset=utf-8')) {
        showToast(`Exported ${records.length} record${records.length === 1 ? '' : 's'} as CSV`, 'success');
      } else {
        showToast('Unable to export CSV', 'error');
      }
      return;
    }

    if (event.target.closest('#btn-history-import-json')) {
      scroll.querySelector('#history-import-input')?.click();
      return;
    }

    if (event.target.closest('#btn-history-select-page')) {
      scroll.querySelectorAll('[data-history-select]').forEach(box => {
        if (box.dataset.historySelect) selectedIds.add(box.dataset.historySelect);
      });
      requestRender();
      return;
    }

    if (event.target.closest('#btn-history-clear-selection')) {
      selectedIds.clear();
      requestRender();
      return;
    }

    if (event.target.closest('#btn-history-bulk-redownload')) {
      const targets = state.history.filter(item => selectedIds.has(item.id) && item.url);
      if (!targets.length) {
        showToast('No downloadable URLs in selection', 'info');
        return;
      }
      let queued = 0;
      for (const record of targets) {
        const res = await enqueueHistoryRecord(record);
        if (res?.success) queued += 1;
      }
      selectedIds.clear();
      requestRender();
      showToast(
        queued ? `Queued ${queued} download${queued === 1 ? '' : 's'}` : 'Unable to queue selected downloads',
        queued ? 'success' : 'error'
      );
      return;
    }

    if (event.target.closest('#btn-history-bulk-delete')) {
      const recordIds = [...selectedIds];
      if (!recordIds.length) return;
      try {
        const response = await chrome.runtime.sendMessage({type: 'download-history-remove-many', recordIds});
        if (!response?.success) throw Error(response?.error || 'Unable to delete selected records');
        selectedIds.clear();
        if (recordIds.includes(state.historyLightboxId)) state.historyLightboxId = '';
        showToast(`Removed ${response.removedCount ?? recordIds.length} record${(response.removedCount ?? recordIds.length) === 1 ? '' : 's'}`, 'success');
        requestRender();
      } catch (error) {
        showToast(error?.message || 'Unable to delete selected records', 'error');
      }
      return;
    }

    if (event.target.closest('#btn-history-lightbox-close') || event.target.matches?.('.mf-lightbox-backdrop[data-lightbox-close="backdrop"]')) {
      state.historyLightboxId = '';
      requestRender();
      return;
    }

    const previewEl = event.target.closest('[data-history-preview]');
    if (previewEl) {
      state.historyLightboxId = previewEl.dataset.historyPreview || '';
      requestRender();
      return;
    }

    const creatorBtn = event.target.closest('[data-history-creator]');
    if (creatorBtn) {
      state.historyQuery = creatorBtn.dataset.historyCreator || '';
      state.historyPage = 0;
      requestRender();
      return;
    }

    if (event.target.closest('#history-prev')) {
      state.historyPage -= 1;
      requestRender();
      return;
    }

    if (event.target.closest('#history-next')) {
      state.historyPage += 1;
      requestRender();
      return;
    }

    const emptyAction = event.target.closest('[data-empty-action]');
    if (emptyAction) {
      const action = emptyAction.dataset.emptyAction;
      if (action === 'clear-history-search') {
        resetHistoryFilters();
        requestRender();
      } else if (action === 'downloads') {
        state.activeTab = 'video';
        state.downloadView = 'detected';
        requestRender();
      }
      return;
    }

    const historyBtn = event.target.closest('[data-history-action]');
    if (historyBtn) {
      const record = state.history.find(item => item.id === historyBtn.dataset.id);
      if (!record) return;
      const action = historyBtn.dataset.historyAction;
      if (action === 'copy') {
        await copySourceUrl(record.pageUrl || record.url);
        return;
      }
      if (action === 'redownload') {
        const res = await enqueueHistoryRecord(record);
        showToast(res?.success ? t('toastEnqueued') : (res?.error || 'Failed to enqueue'), res?.success ? 'success' : 'error');
        return;
      }
      try {
        const message = action === 'source'
          ? {type: 'open-video-page', url: record.pageUrl}
          : {type: 'open-download-item', downloadId: record.downloadId, url: record.url, fileName: record.fileName};
        const response = await chrome.runtime.sendMessage(message);
        if (!response?.success) throw Error(response?.error || 'Unable to open download');
      } catch (error) {
        showToast(error.message, 'error');
      }
      return;
    }

    const deleteBtn = event.target.closest('[data-action="delete-history"][data-id]');
    if (deleteBtn) {
      const recordId = deleteBtn.getAttribute('data-id');
      chrome.runtime.sendMessage({type: 'download-history-remove', recordId}, response => {
        if (chrome.runtime.lastError || !response?.success) {
          showToast(chrome.runtime.lastError?.message || response?.error || 'Unable to remove history', 'error');
        } else {
          selectedIds.delete(recordId);
          if (state.historyLightboxId === recordId) state.historyLightboxId = '';
        }
      });
    }
  });

  scroll.addEventListener('keydown', async event => {
    if (event.target.matches?.('#history-new-folder-input')) {
      if (event.key === 'Enter') {
        event.preventDefault();
        await saveNewHistoryFolder(event.target.value);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        state.historyAddingFolder = false;
        requestRender();
      }
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[data-history-preview]')) {
      event.preventDefault();
      state.historyLightboxId = event.target.dataset.historyPreview || '';
      requestRender();
    }
  });

  scroll.addEventListener('input', event => {
    if (event.target.matches('#history-search')) {
      state.historyQuery = event.target.value;
      state.historyPage = 0;
      requestRender();
    }
  });

  scroll.addEventListener('change', async event => {
    if (event.target.matches('select[data-history-folder-assign]')) {
      const recordId = event.target.dataset.historyFolderAssign;
      if (recordId) {
        await assignHistoryFolder([recordId], event.target.value);
        requestRender();
      }
      return;
    }
    if (event.target.matches('#history-bulk-folder-select')) {
      const raw = event.target.value;
      if (!selectedIds.size || raw === '__prompt__' || raw === '__move__') return;
      const folder = raw === '__none__' || raw === '__clear__' ? '' : raw;
      const ok = await assignHistoryFolder([...selectedIds], folder);
      if (ok) selectedIds.clear();
      requestRender();
      return;
    }
    if (event.target.matches('#history-sort-select')) {
      state.historySort = event.target.value || 'newest';
      state.historyPage = 0;
      requestRender();
      return;
    }
    if (event.target.matches('#history-date-filter')) {
      state.historyDateFilter = event.target.value || 'all';
      state.historyPage = 0;
      requestRender();
      return;
    }
    if (event.target.matches('#history-site-filter')) {
      state.historySiteFilter = event.target.value || 'all';
      state.historyPage = 0;
      requestRender();
      return;
    }
    if (event.target.matches('[data-history-select]')) {
      const id = event.target.dataset.historySelect;
      if (id) {
        if (event.target.checked) selectedIds.add(id);
        else selectedIds.delete(id);
        requestRender();
      }
      return;
    }
    if (event.target.matches('#history-import-input')) {
      const input = event.target;
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = parseImportedHistory(text);
        if (!parsed.ok) {
          showToast(parsed.error || 'Invalid history JSON', 'error');
          return;
        }
        const response = await chrome.runtime.sendMessage({type: 'download-history-import', records: parsed.records});
        if (!response?.success) throw Error(response?.error || 'Unable to import history');
        const count = response.importedCount ?? parsed.records.length;
        showToast(`Imported ${count} history record${count === 1 ? '' : 's'}`, 'success');
      } catch (error) {
        showToast(error?.message || 'Unable to import history', 'error');
      }
    }
  });
}

function bindSettingsEvents(scroll) {
  scroll.addEventListener('click', async event => {
    if (event.target.closest('#btn-concurrency-minus')) {
      if (state.maxConcurrentTasks > 0) {
        state.maxConcurrentTasks -= 1;
        await settingsStorage.setMaxConcurrentTasks(state.maxConcurrentTasks);
        requestRender();
      }
      return;
    }

    if (event.target.closest('#btn-concurrency-plus')) {
      if (state.maxConcurrentTasks < 12) {
        state.maxConcurrentTasks += 1;
        await settingsStorage.setMaxConcurrentTasks(state.maxConcurrentTasks);
        requestRender();
      }
      return;
    }

    if (event.target.closest('#toggle-channel-folder, #tog-channel-folder')) {
      state.useChannelFolder = !state.useChannelFolder;
      await settingsStorage.setUseChannelFolder(state.useChannelFolder);
      requestRender();
      return;
    }

    if (event.target.closest('#toggle-thumbnails')) {
      try {
        await settingsStorage.setShowThumbnails(!state.showThumbnails);
      } catch (error) {
        showToast(error.message, 'error');
      }
      return;
    }

    if (event.target.closest('#toggle-auto-resume-paused')) {
      const previous = state.autoResumePaused;
      state.autoResumePaused = !previous;
      try {
        state.autoResumePaused = await settingsStorage.setAutoResumePaused(state.autoResumePaused);
        requestRender();
      } catch (error) {
        state.autoResumePaused = previous;
        requestRender();
        showToast(error.message, 'error');
      }
      return;
    }

    if (event.target.closest('#toggle-history-sync')) {
      const previous = state.historySyncEnabled;
      const {urlDraft, tokenDraft} = readHistorySyncDrafts(scroll);
      const nextEnabled = !previous;
      try {
        await saveHistorySyncConfig(scroll, {
          enabled: nextEnabled,
          urlDraft,
          tokenDraft,
          syncIntervalMinutes: state.historySyncIntervalMinutes,
          keepExistingUrl: !urlDraft,
          keepExistingToken: !tokenDraft
        });
        setHistorySyncStatus('', '');
        requestRender();
      } catch (error) {
        state.historySyncEnabled = previous;
        setHistorySyncStatus(error?.message || 'Unable to update sync setting', 'error');
        requestRender();
        showToast(error?.message || 'Unable to update sync setting', 'error');
      }
      return;
    }

    if (event.target.closest('#btn-replace-history-sync-url')) {
      state.historySyncEditingUrl = true;
      clearHistorySyncDrafts(scroll);
      setHistorySyncStatus('', '');
      requestRender();
      document.getElementById('settings-history-sync-url')?.focus?.({preventScroll: true});
      return;
    }

    if (event.target.closest('#btn-cancel-history-sync-edit')) {
      state.historySyncEditingUrl = false;
      clearHistorySyncDrafts(scroll);
      setHistorySyncStatus('', '');
      requestRender();
      return;
    }

    if (event.target.closest('#btn-save-history-sync')) {
      await saveHistorySyncFromForm(scroll);
      return;
    }

    if (event.target.closest('#btn-clear-history-sync-url')) {
      await clearHistorySyncConfig(scroll);
      return;
    }

    if (event.target.closest('#btn-test-history-sync')) {
      await testHistorySyncConnection(scroll);
      return;
    }

    if (event.target.closest('#btn-sync-history-now')) {
      await syncHistoryNow(scroll);
      return;
    }

    const tokenChip = event.target.closest('.org-token-chip[data-org-token]');
    if (tokenChip) {
      const token = tokenChip.dataset.orgToken || '';
      if (!token) return;
      const input = scroll.querySelector('#file-org-template-input');
      let nextTemplate;
      if (input && typeof input.selectionStart === 'number' && typeof input.selectionEnd === 'number') {
        const val = String(input.value || state.fileOrgTemplate || '');
        const start = input.selectionStart;
        const end = input.selectionEnd;
        nextTemplate = val.slice(0, start) + token + val.slice(end);
      } else {
        const base = String(state.fileOrgTemplate || '').replace(/\s+$/, '');
        nextTemplate = base ? (base.endsWith('/') ? `${base}${token}` : `${base}/${token}`) : token;
      }
      const matchedPreset = Object.entries(FILE_ORG_PRESET_TEMPLATES).find(([, tpl]) => tpl === nextTemplate)?.[0];
      await saveFileOrgConfig({preset: matchedPreset || 'custom', template: nextTemplate});
      requestRender();
      return;
    }

    if (event.target.closest('#btn-open-downloads-folder')) {
      chrome.runtime.sendMessage({type: 'open-downloads-folder'});
    }
  });

  scroll.addEventListener('input', event => {
    if (event.target.matches('#image-quality-range')) {
      const pct = Math.max(60, Math.min(100, Math.round(Number(event.target.value) || 92)));
      state.imageQuality = pct / 100;
      const label = scroll.querySelector('[data-role="image-quality-value"]');
      if (label) label.textContent = `${pct}%`;
      return;
    }
    if (event.target.matches('#file-org-template-input')) {
      state.fileOrgTemplate = event.target.value;
      updateFileOrgPreviewDom(scroll);
      return;
    }
    if (event.target.matches('#settings-history-sync-url')) {
      state.historySyncUrlDraft = event.target.value;
      return;
    }
    if (event.target.matches('#settings-history-sync-token')) {
      state.historySyncTokenDraft = event.target.value;
    }
  });

  scroll.addEventListener('change', async event => {
    if (event.target.matches('#output-format-select')) {
      await updateOutputFormat(event.target.value);
      return;
    }

    if (event.target.matches('#image-output-format-select')) {
      await updateImageOutputFormat(event.target.value);
      return;
    }

    if (event.target.matches('#image-quality-range')) {
      const pct = Math.max(60, Math.min(100, Math.round(Number(event.target.value) || 92)));
      await updateImageQuality(pct / 100);
      return;
    }

    if (event.target.matches('#file-org-preset-select')) {
      const preset = String(event.target.value || 'creator');
      const nextTemplate = preset !== 'custom' && FILE_ORG_PRESET_TEMPLATES[preset]
        ? FILE_ORG_PRESET_TEMPLATES[preset]
        : state.fileOrgTemplate || '{creator}/{title}';
      await saveFileOrgConfig({preset, template: nextTemplate});
      requestRender();
      return;
    }

    if (event.target.matches('#file-org-template-input')) {
      const template = String(event.target.value || '').trim() || '{creator}/{title}';
      const matchedPreset = Object.entries(FILE_ORG_PRESET_TEMPLATES).find(([, tpl]) => tpl === template)?.[0];
      await saveFileOrgConfig({preset: matchedPreset || 'custom', template});
      updateFileOrgPreviewDom(scroll);
      return;
    }

    if (event.target.matches('#theme-select')) {
      const previous = state.theme;
      const next = event.target.value === 'light' || event.target.value === 'system' ? event.target.value : 'dark';
      state.theme = next;
      try {
        state.theme = await settingsStorage.setTheme(next);
      } catch (error) {
        state.theme = previous;
        requestRender();
        showToast(error.message, 'error');
      }
      return;
    }

    if (event.target.matches('#settings-pending-limit')) {
      try {
        state.maxPendingTasks = await settingsStorage.setMaxPendingTasks(event.target.value);
        requestRender();
      } catch (error) {
        showToast(error.message, 'error');
      }
      return;
    }

    if (event.target.matches('#settings-subdir-input')) {
      state.downloadSubdir = await settingsStorage.setDownloadSubdir(event.target.value);
      return;
    }

    if (event.target.matches('#settings-history-sync-interval')) {
      const previous = state.historySyncIntervalMinutes;
      const next = Number(event.target.value);
      const normalized = [1, 5, 15, 30, 60].includes(next) ? next : 5;
      state.historySyncIntervalMinutes = normalized;
      try {
        const response = await chrome.runtime.sendMessage({
          type: 'history-sync-save-config',
          syncIntervalMinutes: normalized,
          keepExistingUrl: true,
          keepExistingToken: true
        });
        if (!response || response.success === false) {
          throw Error(response?.error || 'Unable to update sync interval');
        }
        applyHistorySyncStatus(response.status, response.syncState);
        setHistorySyncStatus('', '');
        requestRender();
      } catch (error) {
        state.historySyncIntervalMinutes = previous;
        setHistorySyncStatus(error?.message || 'Unable to update sync interval', 'error');
        requestRender();
        showToast(error?.message || 'Unable to update sync interval', 'error');
      }
    }
  });
}

let cleanupTaskSourceHud = null;

function formatTruncatedUrl(url, maxLen = 58) {
  const clean = String(url || '').replace(/^https?:\/\/(?:www\.)?/i, '');
  return clean.length > maxLen ? clean.slice(0, maxLen - 1) + '…' : clean;
}

function clampFloatingPos(appRect, elRect, x, y, pad = 10) {
  const maxX = Math.max(pad, appRect.width - elRect.width - pad);
  const maxY = Math.max(pad, appRect.height - elRect.height - pad);
  return {
    left: Math.min(Math.max(pad, x - appRect.left), maxX),
    top: Math.min(Math.max(pad, y - appRect.top), maxY)
  };
}

function bindTaskSourceHud(app, scroll) {
  if (cleanupTaskSourceHud) {
    cleanupTaskSourceHud();
    cleanupTaskSourceHud = null;
  }
  const tooltip = app.querySelector('#mf-source-tooltip');
  const menu = app.querySelector('#mf-task-context-menu');
  if (!tooltip || !menu || typeof app.getBoundingClientRect !== 'function') return;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const sig = controller ? {signal: controller.signal} : undefined;
  let hoverTimer = null;
  let activeTooltipCard = null;
  let activeMenuCard = null;
  let activeMenuUrl = '';

  const hideTooltip = () => {
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    activeTooltipCard = null;
    tooltip.hidden = true;
  };

  const hideMenu = ({restoreFocus = false} = {}) => {
    const returnTo = restoreFocus ? activeMenuCard : null;
    activeMenuCard = null;
    activeMenuUrl = '';
    menu.hidden = true;
    menu.innerHTML = '';
    if (returnTo?.isConnected) returnTo.focus?.({preventScroll: true});
  };

  const showTooltipForCard = card => {
    if (!menu.hidden) return;
    const sourceUrl = card?.dataset?.sourceUrl;
    if (!sourceUrl) return;
    activeTooltipCard = card;
    tooltip.innerHTML = `
      <div class="mf-source-tooltip-url"><span class="mf-source-tooltip-prefix">Source:</span> ${escapeHtml(sourceUrl)}</div>
      <div class="mf-source-tooltip-hint">Right-click to visit source URL</div>
    `;
    tooltip.hidden = false;
    const appRect = app.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const tipRect = tooltip.getBoundingClientRect();
    const preferBelow = cardRect.bottom + 8 + tipRect.height <= appRect.bottom - 8;
    const rawY = preferBelow ? cardRect.bottom + 6 : cardRect.top - tipRect.height - 6;
    const rawX = cardRect.left + Math.min(24, cardRect.width * 0.15);
    const {left, top} = clampFloatingPos(appRect, tipRect, rawX, rawY, 10);
    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
  };

  const openMenuForCard = (card, clientX, clientY) => {
    const sourceUrl = card?.dataset?.sourceUrl;
    if (!sourceUrl) return;
    hideTooltip();
    const domain = card.dataset.sourceDomain || getSourceDomain(sourceUrl) || 'source';
    activeMenuCard = card;
    activeMenuUrl = sourceUrl;
    menu.innerHTML = `
      <div class="mf-context-menu-header">
        <strong class="mf-context-menu-prompt">Open source URL in new tab?</strong>
        <span class="mf-context-menu-sublabel" title="${escapeHtml(sourceUrl)}">${escapeHtml(domain)} · ${escapeHtml(formatTruncatedUrl(sourceUrl))}</span>
      </div>
      <div class="mf-context-menu-actions">
        <button type="button" class="mf-context-menu-item is-primary" role="menuitem" data-menu-action="open">
          ${icon('arrow-up-right')}
          <span>Open in new tab</span>
        </button>
        <button type="button" class="mf-context-menu-item" role="menuitem" data-menu-action="copy">
          ${icon('copy')}
          <span>Copy source URL</span>
        </button>
        <button type="button" class="mf-context-menu-item is-cancel" role="menuitem" data-menu-action="cancel">
          ${icon('x')}
          <span>Cancel</span>
        </button>
      </div>
    `;
    menu.hidden = false;
    const appRect = app.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const {left, top} = clampFloatingPos(appRect, menuRect, clientX, clientY, 10);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.querySelector('[data-menu-action="open"]')?.focus?.({preventScroll: true});
  };

  scroll.addEventListener('pointerover', event => {
    const card = event.target?.closest?.('.task-card-modern[data-source-url]');
    if (!card || card === activeTooltipCard) return;
    if (hoverTimer !== null) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      if (card.isConnected) showTooltipForCard(card);
    }, 140);
  }, sig);

  scroll.addEventListener('pointerout', event => {
    const card = event.target?.closest?.('.task-card-modern[data-source-url]');
    if (!card) return;
    const related = event.relatedTarget;
    if (related && card.contains(related)) return;
    hideTooltip();
  }, sig);

  scroll.addEventListener('focusin', event => {
    const card = event.target?.closest?.('.task-card-modern[data-source-url]');
    if (!card) return;
    if (event.target === card || event.target.classList?.contains('task-source-chip')) {
      showTooltipForCard(card);
    }
  }, sig);

  scroll.addEventListener('focusout', event => {
    const card = event.target?.closest?.('.task-card-modern[data-source-url]');
    if (!card) return;
    if (event.relatedTarget && card.contains(event.relatedTarget)) return;
    hideTooltip();
  }, sig);

  scroll.addEventListener('contextmenu', event => {
    const card = event.target?.closest?.('.task-card-modern[data-source-url]');
    if (!card) return;
    event.preventDefault();
    openMenuForCard(card, event.clientX, event.clientY);
  }, sig);

  scroll.addEventListener('keydown', event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    const card = event.target?.closest?.('.task-card-modern[data-source-url]');
    if (!card) return;
    event.preventDefault();
    const rect = card.getBoundingClientRect();
    openMenuForCard(card, rect.left + Math.min(rect.width * 0.5, 180), rect.top + Math.min(rect.height * 0.5, 36));
  }, sig);

  scroll.addEventListener('scroll', () => {
    hideTooltip();
    if (!menu.hidden) hideMenu();
  }, controller ? {capture: true, passive: true, signal: controller.signal} : {capture: true, passive: true});

  menu.addEventListener('click', event => {
    const item = event.target?.closest?.('[data-menu-action]');
    if (!item) return;
    const action = item.dataset.menuAction;
    const url = activeMenuUrl;
    hideMenu({restoreFocus: action === 'cancel'});
    if (action === 'open' && url) openSourceUrl(url);
    else if (action === 'copy' && url) copySourceUrl(url);
  }, sig);

  menu.addEventListener('keydown', event => {
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(idx + 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      hideMenu({restoreFocus: true});
    }
  }, sig);

  if (typeof document?.addEventListener === 'function') {
    document.addEventListener('pointerdown', event => {
      hideTooltip();
      if (!menu.hidden && !menu.contains(event.target)) {
        hideMenu();
      }
    }, sig);

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        hideTooltip();
        if (!menu.hidden) hideMenu({restoreFocus: true});
      }
    }, sig);
  }

  cleanupTaskSourceHud = () => {
    hideTooltip();
    controller?.abort();
  };
}

let globalShortcutsBound = false;

function bindGlobalShortcuts() {
  if (globalShortcutsBound || typeof document?.addEventListener !== 'function') return;
  globalShortcutsBound = true;
  document.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    const isTyping = target && (target.matches?.('input, textarea, select, [contenteditable="true"]') || target.isContentEditable);

    if (event.key === 'Escape') {
      if (state.historyLightboxId) {
        state.historyLightboxId = '';
        requestRender();
        return;
      }
      const menu = document.getElementById('mf-task-context-menu');
      if (menu && !menu.hidden) return;
      if (isTyping) {
        target.blur?.();
        return;
      }
      if (document.documentElement.dataset.surface === 'overlay') {
        window.parent.postMessage({type: 'mediaflow-overlay-close'}, '*');
      }
      return;
    }

    if (isTyping) return;

    if (event.key === '/') {
      const searchEl = document.querySelector('#profile-filter-input, #history-search, #filename-editor-input');
      if (searchEl) {
        event.preventDefault();
        searchEl.focus();
      }
      return;
    }

    const tabMap = {'1': 'video', '2': 'frames', '3': 'profile', '4': 'settings', '5': 'history'};
    if (tabMap[event.key] && state.activeTab !== tabMap[event.key]) {
      state.activeTab = tabMap[event.key];
      if (state.activeTab === 'history') wakeHistorySync();
      if (state.activeTab === 'frames') refreshFramesVideoMeta();
      requestRender();
    }
  });
}

function bindFramesEvents(scroll) {
  scroll.addEventListener('click', event => {
    const extractBtn = event.target.closest('#btn-extract-frames');
    if (extractBtn) {
      extractFramesFromActiveVideo(extractBtn);
      return;
    }
    if (event.target.closest('#btn-refresh-detection, [data-refresh-detection]')) {
      refreshMediaDetection(true);
      refreshFramesVideoMeta();
    }
  });

  scroll.addEventListener('input', event => {
    if (event.target.matches('#frames-interval-input')) {
      state.framesIntervalSec = Math.max(0.1, Number(event.target.value) || 2);
      return;
    }
    if (event.target.matches('#frames-count-input')) {
      state.framesCount = Math.max(1, Math.min(300, Math.round(Number(event.target.value) || 10)));
      return;
    }
    if (event.target.matches('#frames-start-input')) {
      state.framesStartSec = Math.max(0, Number(event.target.value) || 0);
      return;
    }
    if (event.target.matches('#frames-end-input')) {
      state.framesEndSec = Math.max(0, Number(event.target.value) || 0);
    }
  });

  scroll.addEventListener('change', event => {
    if (event.target.matches('#frames-video-select')) {
      const idx = Number(event.target.value);
      state.framesVideoIndex = Number.isInteger(idx) ? idx : null;
      state.framesProgress = {percent: 0, done: 0, total: 0, phase: 'idle', taskId: ''};
      state.framesStatus = '';
      requestRender();
      return;
    }
    if (event.target.matches('#frames-mode-select')) {
      state.framesMode = ['fps', 'current', 'interval', 'count', 'range'].includes(event.target.value) ? event.target.value : 'interval';
      if (state.framesMode === 'current') refreshFramesVideoMeta();
      requestRender();
      return;
    }
    if (event.target.matches('#frames-fps-select')) {
      const fps = Number(event.target.value);
      state.framesFps = Number.isFinite(fps) && fps >= 0.5 && fps <= 60 ? fps : 24;
      requestRender();
      return;
    }
    if (event.target.matches('#frames-format-select')) {
      state.framesFormat = ['png', 'jpg', 'webp'].includes(event.target.value) ? event.target.value : 'png';
      return;
    }
    if (event.target.matches('#frames-zip-toggle')) {
      state.framesZip = Boolean(event.target.checked);
    }
  });
}

export function bindEvents(app = document.querySelector('#app-container .App')) {
  if (!app) return;
  bindGlobalShortcuts();
  bindChromeEvents(app);
  const scroll = app.querySelector('.popup-scroll');
  if (!scroll) return;
  if (state.activeTab === 'video') {
    bindVideoQueueEvents(scroll);
    bindTaskSourceHud(app, scroll);
  } else {
    if (cleanupTaskSourceHud) {
      cleanupTaskSourceHud();
      cleanupTaskSourceHud = null;
    }
    if (state.activeTab === 'frames') bindFramesEvents(scroll);
    else if (state.activeTab === 'profile') bindProfileEvents(scroll);
    else if (state.activeTab === 'history') bindHistoryEvents(scroll);
    else if (state.activeTab === 'settings') bindSettingsEvents(scroll);
  }
}
