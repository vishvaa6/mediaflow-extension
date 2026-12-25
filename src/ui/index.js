import {is91PornPage} from '../sites/porn91/index.js';
import {normalizeSiteHost} from '../sites/catalog.js';
import {icon} from './icons.js';
import {createPopupSurface} from './popup-surface.js';
import {normalizeQueueLimit, normalizePendingLimit} from '../core/utils/queue-limits.js';
import {
  queueStorage,
  historyStorage,
  historyFoldersStorage,
  settingsStorage,
  visitedStorage,
  historySyncStateStorage,
  normalizeTheme
} from '../background/storage.js';
import {
  state,
  isManagedPage,
  getTabById,
  sendTabMessage,
  setRenderHandler,
  mergeDetectedVideos,
  refreshMediaDetection,
  refreshFramesVideoMeta,
  patchFramesProgressUi,
  refreshVisitedUrls,
  applyVisitedKeys,
  applySavedSelection,
  applyProfileScan,
  applyHistorySyncStatus,
  normalizeProfileQuality,
  scanProfile,
  updateProfileSelection,
  bindThumbnailFallbacks,
  updateDownloadedLabels,
  updateBatchControls,
  applyProfileBatch,
  taskStructureKey,
  getLastTaskStructureKey,
  markTasksRendered,
  seedRenderedProgressMarkup,
  stopRetryTimer,
  applyTasks,
  ambientActivityData
} from './state.js';
import {t, decodeHtmlEntities, escapeHtml} from './format.js';
import {renderVideoQueueTab} from './tabs/queue.js';
import {renderFramesTab} from './tabs/frames.js';
import {renderProfileTab} from './tabs/profile.js';
import {renderHistoryTab} from './tabs/history.js';
import {renderSettingsTab} from './tabs/settings.js';
import {bindEvents} from './events.js';

const popupSurface = createPopupSurface();
const systemDarkQuery = window.matchMedia?.('(prefers-color-scheme: dark)');

function resolveTheme(preference = state.theme) {
  const normalized = normalizeTheme(preference);
  if (normalized === 'system') {
    return systemDarkQuery?.matches === false ? 'light' : 'dark';
  }
  return normalized;
}

function applyTheme(preference = state.theme) {
  const resolved = resolveTheme(preference);
  document.documentElement.dataset.theme = resolved;
  if (popupSurface.surface === 'overlay' && window.parent && window.parent !== window) {
    try {
      window.parent.postMessage({type: 'mediaflow-overlay-theme', theme: resolved}, '*');
    } catch {}
  }
}

const onSystemThemeChange = () => {
  if (normalizeTheme(state.theme) === 'system') applyTheme('system');
};
systemDarkQuery?.addEventListener?.('change', onSystemThemeChange);

applyTheme(state.theme);

function renderTabContent() {
  if (state.activeTab === 'video') return renderVideoQueueTab();
  if (state.activeTab === 'frames') return renderFramesTab();
  if (state.activeTab === 'profile') return renderProfileTab();
  if (state.activeTab === 'settings') return renderSettingsTab();
  if (state.activeTab === 'history') return renderHistoryTab();
  return '';
}

function render({resetProfileScroll = false} = {}) {
  markTasksRendered();
  const container = document.querySelector('#app-container');
  if (!container) return;

  const oldScroller = document.querySelector('.popup-scroll');
  if (oldScroller?.dataset.view) state.viewScroll[oldScroller.dataset.view] = oldScroller.scrollTop;
  if (resetProfileScroll) {
    state.profileListScroll = 0;
    state.profileDetailsCollapsed = false;
  } else if (document.querySelector('.profile-video-grid')) {
    state.profileListScroll = document.querySelector('.profile-video-grid').scrollTop;
  }

  const focused = document.activeElement;
  const focusId = focused?.id;
  const focusVideoId = focused?.dataset?.videoId;
  const selection = focused?.selectionStart;

  container.innerHTML = `
    <div class="App">
      <!-- Toasts Container -->
      <div class="toast-container-modern" role="status" aria-live="polite" aria-atomic="true">
        ${state.toasts.map(toast => `
          <div class="toast-item-modern ${toast.type}">
            <span>${icon(toast.type === 'success' ? 'check' : toast.type === 'error' ? 'triangle-alert' : 'info')}</span>
            <span>${escapeHtml(toast.text)}</span>
          </div>
        `).join('')}
      </div>

      <!-- Header -->
      <div class="popup-header-bar">
        <div class="popup-header-left">
          <img src="/assets/icons/mediaflow-mark.svg" class="popup-header-logo" alt="Logo" />
          <div class="popup-header-titles">
            <span class="popup-header-title">MediaFlow</span>
            <span class="popup-header-status" title="${escapeHtml(state.activeDomain || 'No source tab')}"><span class="popup-header-dot"></span>${escapeHtml(state.activeDomain ? (popupSurface.surface === 'tab' ? `${state.activeDomain} · Connected` : state.activeDomain) : 'Ready')}</span>
          </div>
        </div>
        ${(() => {
          const ambient = ambientActivityData(state.tasks);
          return `<button type="button" class="popup-ambient-pill${ambient?.isErrorOnly ? ' is-error' : ''}" id="btn-ambient-queue" title="Open download queue"${ambient ? '' : ' hidden'}><span class="popup-ambient-dot"></span><span data-role="ambient-text">${escapeHtml(ambient?.text || '')}</span></button>`;
        })()}

        <div class="popup-header-actions">
        ${popupSurface.surface === 'popup' || popupSurface.surface === 'overlay' ? `<button type="button" class="btn-icon-btn" id="btn-open-side-panel" title="Open in Side Panel" aria-label="Open in Side Panel">${icon('panel-right')}</button>` : ''}
        ${popupSurface.surface === 'popup' || popupSurface.surface === 'overlay' || popupSurface.surface === 'sidepanel' ? `<button type="button" class="btn-icon-btn" id="btn-open-browser-tab" title="Open full view in a browser tab" aria-label="Open full view in a browser tab">${icon('arrow-up-right')}</button>` : ''}
        ${popupSurface.surface === 'overlay' ? `<button type="button" class="btn-icon-btn" id="btn-close-overlay" title="Close MediaFlow" aria-label="Close MediaFlow">${icon('x')}</button>` : ''}
        <select class="popup-lang-select" id="popup-lang-selector" aria-label="Interface language">
          <option value="en">English</option>
          <option value="zh_CN">简体中文</option>
          <option value="es">Español</option>
          <option value="hi">हिन्दी</option>
          <option value="ar">العربية</option>
        </select>
        </div>
      </div>

      <!-- Primary navigation -->
      <nav class="popup-tabs-bar" aria-label="MediaFlow views">
        <button type="button" class="popup-tab-btn ${state.activeTab === 'video' ? 'active' : ''}" id="tab-video" data-tab="video" aria-pressed="${state.activeTab === 'video'}">
          ${icon('download')} ${t('tabVideoQueue')}
          <span class="tab-badge">${state.tasks.length}</span>
        </button>
        <button type="button" class="popup-tab-btn ${state.activeTab === 'frames' ? 'active' : ''}" id="tab-frames" data-tab="frames" aria-pressed="${state.activeTab === 'frames'}">
          ${icon('image')} Frames
          ${(() => {
            const ft = state.tasks.find(task => task?.kind === 'frames' && (task.status === 'downloading' || task.status === 'retrying'));
            const activePct = ft ? Math.max(0, Math.min(100, Math.round(Number(ft.progress) || 0))) : (state.framesBusy ? Math.max(0, Math.min(100, Math.round(Number(state.framesProgress?.percent) || 0))) : null);
            return `<span class="tab-badge"${activePct == null ? ' hidden' : ''}>${activePct == null ? '' : `${activePct}%`}</span>`;
          })()}
        </button>
        <button type="button" class="popup-tab-btn ${state.activeTab === 'profile' ? 'active' : ''}" id="tab-profile" data-tab="profile" aria-pressed="${state.activeTab === 'profile'}">
          ${icon('user')} ${t('tabProfileVideos')}
          ${state.profileVideos.length ? `<span class="tab-badge">${state.profileVideos.length}</span>` : ''}
        </button>
        <button type="button" class="popup-tab-btn ${state.activeTab === 'settings' ? 'active' : ''}" id="tab-settings" data-tab="settings" aria-pressed="${state.activeTab === 'settings'}">
          ${icon('settings')} ${t('tabSettings')}
        </button>
        <button type="button" class="popup-tab-btn ${state.activeTab === 'history' ? 'active' : ''}" id="tab-history" data-tab="history" aria-pressed="${state.activeTab === 'history'}">${icon('history')} History <span class="tab-badge" data-role="history-count">${state.history.length}</span></button>
      </nav>

      <!-- Tab Content Area -->
      <div class="popup-scroll tab-${state.activeTab}" data-view="${state.activeTab === 'video' ? 'video-' + state.downloadView : state.activeTab}" tabindex="0" role="region" aria-label="${state.activeTab === 'video' ? 'Downloads' : state.activeTab === 'frames' ? 'Extract Frames' : state.activeTab === 'profile' ? 'Library' : state.activeTab === 'settings' ? 'Settings' : 'History'} content">
        ${renderTabContent()}
      </div>
      ${popupSurface.surface === 'popup' || popupSurface.surface === 'overlay' ? `<button type="button" class="popup-resize-handle ${popupSurface.surface === 'overlay' ? 'overlay-resize-handle' : ''}" id="btn-resize-popup" aria-label="Resize MediaFlow. Drag the corner or use arrow keys; press Home to reset." title="Resize MediaFlow">${icon('maximize-2')}</button>` : ''}
      <div class="mf-source-tooltip" id="mf-source-tooltip" role="tooltip" hidden></div>
      <div class="mf-context-menu" id="mf-task-context-menu" role="menu" aria-label="Download source actions" hidden></div>
    </div>
  `;

  seedRenderedProgressMarkup();
  bindEvents(container.querySelector('.App'));
  popupSurface.bindResize(document.getElementById('btn-resize-popup'));
  bindThumbnailFallbacks();
  if (state.activeTab === 'profile') updateProfileSelection();
  updateBatchControls();

  const scroller = document.querySelector('.popup-scroll');
  if (scroller) scroller.scrollTop = state.activeTab === 'profile' ? 0 : state.viewScroll[scroller.dataset.view] || 0;
  const profileGrid = document.querySelector('.profile-video-grid');
  if (profileGrid) profileGrid.scrollTop = state.profileListScroll;

  const nextFocus = focusId
    ? document.getElementById(focusId)
    : focusVideoId
      ? [...document.querySelectorAll('.profile-video-checkbox')].find(node => node.dataset.videoId === focusVideoId)
      : null;
  if (nextFocus) {
    nextFocus.focus({preventScroll: true});
    if (typeof selection === 'number') {
      try { nextFocus.setSelectionRange?.(selection, selection); } catch {}
    }
  }
}

setRenderHandler(render);

let historySyncStatusLoaded = false;

function isEditingHistorySyncField() {
  if (state.activeTab !== 'settings') return false;
  const active = document.activeElement;
  if (!active) return false;
  return (
    active.id === 'settings-history-sync-url' ||
    active.id === 'settings-history-sync-token' ||
    active.id === 'settings-history-sync-interval'
  );
}

function applySettingsSnapshot(settings) {
  if (!settings) return;
  state.downloadSubdir = settings.downloadSubdir || '';
  state.useChannelFolder = settings.useChannelFolder !== false;
  state.maxConcurrentTasks = normalizeQueueLimit(settings.maxConcurrentTasks);
  state.maxPendingTasks = normalizePendingLimit(settings.maxPendingTasks);
  state.outputFormat = settings.outputFormat || 'mp4';
  state.imageOutputFormat = settings.imageOutputFormat || 'original';
  const rawQuality = Number(settings.imageQuality);
  state.imageQuality = Number.isFinite(rawQuality) ? Math.max(0.6, Math.min(1, rawQuality)) : 0.92;
  state.fileOrgPreset = settings.fileOrgPreset || 'creator';
  state.fileOrgTemplate = settings.fileOrgTemplate || '{creator}/{title}';
  state.showThumbnails = settings.showThumbnails !== false;
  state.autoResumePaused = settings.autoResumePaused === true;
  if (!historySyncStatusLoaded && 'historySyncEnabled' in settings) {
    state.historySyncEnabled = settings.historySyncEnabled === true;
  }
  state.theme = normalizeTheme(settings.theme);
  applyTheme(state.theme);
}

async function attachSourceTab(activeTab) {
  if (!activeTab || !/^https?:\/\//i.test(activeTab.url || '')) {
    state.detectedVideos = [];
    state.hasSiteDetection = false;
    state.videoThumbnail = '';
    state.videoThumbnails = [];
    state.detectionError = '';
    state.detectionStatus = '';
    state.framesVideoIndex = null;
    state.framesVideoMeta = null;
    state.activeBrowserTabId = null;
    state.activePageUrl = '';
    state.activePageTitle = '';
    state.customFilename = '';
    state.activeDomain = '';
    render();
    return;
  }

  if (state.activeBrowserTabId !== activeTab.id || state.activePageUrl !== activeTab.url) {
    state.detectedVideos = [];
    state.hasSiteDetection = false;
    state.videoThumbnail = '';
    state.videoThumbnails = [];
    state.detectionError = '';
    state.detectionStatus = '';
    state.framesVideoIndex = null;
    state.framesVideoMeta = null;
  }
  state.activePageUrl = activeTab.url || '';
  refreshVisitedUrls([state.activePageUrl]);
  state.activeBrowserTabId = activeTab.id;
  state.activePageTitle = decodeHtmlEntities(activeTab.title || '');
  state.customFilename = decodeHtmlEntities(activeTab.title || '');

  let pathname = '';
  try {
    const urlObj = new URL(state.activePageUrl);
    state.activeDomain = urlObj.hostname.replace(/^www\./, '');
    pathname = urlObj.pathname;
  } catch {}

  if (!isManagedPage(state.activePageUrl) && !is91PornPage(state.activePageUrl)) {
    chrome.runtime.sendMessage({type: 'media-probe-run', tabId: activeTab.id, pageUrl: state.activePageUrl}).then(res => {
      if (state.activeBrowserTabId !== activeTab.id || state.activePageUrl !== activeTab.url) return;
      if (res && res.videoInfos?.length) {
        mergeDetectedVideos(res.videoInfos, false);
        state.videoThumbnail = res.thumbnail || res.videoInfos.find(video => video.thumbnail)?.thumbnail || state.videoThumbnail;
        state.videoThumbnails = res.thumbnails || [];
        if (res.pageTitle) {
          const decoded = decodeHtmlEntities(res.pageTitle);
          state.activePageTitle = decoded;
          state.customFilename = decoded;
        }
      }
      render();
    }).catch(() => {});
  }

  refreshMediaDetection();
  refreshFramesVideoMeta();
  (async () => {
    let metadata = null;
    try {
      metadata = await sendTabMessage(activeTab.id, {command: 'get_video_metadata'});
    } catch {}
    if (state.activeBrowserTabId !== activeTab.id || state.activePageUrl !== activeTab.url) return;
    if (isManagedPage(state.activePageUrl)) return;
    if (!metadata?.thumbnail) {
      try {
        metadata = await chrome.runtime.sendMessage({type: 'ext-fetch-video-metadata', url: state.activePageUrl});
      } catch {
        return;
      }
    }
    if (state.activeBrowserTabId !== activeTab.id || state.activePageUrl !== activeTab.url) return;
    if (metadata?.thumbnail) {
      state.videoThumbnail = metadata.thumbnail;
      state.videoThumbnails = metadata.thumbnails || [metadata.thumbnail];
      if (state.activeTab === 'video') render();
    }
  })();

  if (
    /\/model\/|\/pornstar\/|\/channels\/|\/users\/|\/profiles\//i.test(state.activePageUrl) ||
    /xvideos\.com\/(profiles|channels|models)/i.test(state.activePageUrl) ||
    (normalizeSiteHost(state.activePageUrl) === 'xhamster.com' && /\/(?:users|creators|channels)(?:\/|$)/i.test(pathname))
  ) {
    if (!state.profileVideos.length && !state.isScanningProfile && state.profileScanStatus !== 'cleared') {
      scanProfile(state.activePageUrl);
    }
  }
}

async function init() {
  await popupSurface.ready;
  const requestedTab = new URLSearchParams(location.search || '').get('tab');
  if (['video', 'frames', 'profile', 'settings', 'history'].includes(requestedTab)) {
    state.activeTab = requestedTab;
  }
  document.title = t('popupTitle');

  const cleanups = [
    stopRetryTimer,
    () => systemDarkQuery?.removeEventListener?.('change', onSystemThemeChange)
  ];
  let pollIntervalId = null;
  let cleanedUp = false;
  const handlePageHide = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (pollIntervalId !== null) {
      clearInterval(pollIntervalId);
      pollIntervalId = null;
    }
    for (const cleanup of cleanups) {
      try { cleanup(); } catch {}
    }
    cleanups.length = 0;
  };
  window.addEventListener('pagehide', handlePageHide, {once: true});

  const onRuntimeMessage = message => {
    if (message.type === 'extract-video-frames-progress') {
      const total = Math.max(0, Math.round(Number(message.total) || 0));
      const done = Math.max(0, Math.min(total || Number.MAX_SAFE_INTEGER, Math.round(Number(message.index) || 0)));
      const percent = Math.max(0, Math.min(100, Math.round(Number(message.progress) || (total ? (done / total) * 100 : 0))));
      const phase = ['loading', 'extracting', 'saving'].includes(message.phase)
        ? message.phase
        : (total > 0 && done >= total ? 'saving' : 'extracting');
      state.framesProgress = {percent, done, total, phase, taskId: message.taskId || ''};
      patchFramesProgressUi();
      return false;
    }
    if (message.type === 'extract-video-frames-complete') {
      const count = Number(message.count) || 0;
      const destSuffix = message.savedPath ? ` → Downloads/${message.savedPath}` : '';
      state.framesBusy = false;
      state.framesProgress = {percent: 100, done: count, total: count, phase: 'done', taskId: ''};
      state.framesStatus = message.mode === 'zip'
        ? `Saved ${count} frame${count === 1 ? '' : 's'} as ZIP${destSuffix}`
        : `Saved ${Number(message.savedCount) || count} frame${count === 1 ? '' : 's'}${destSuffix}`;
      patchFramesProgressUi();
      if (state.activeTab === 'frames') render();
      return false;
    }
    if (message.type === 'extract-video-frames-error') {
      state.framesBusy = false;
      state.framesProgress = {percent: 0, done: 0, total: 0, phase: 'error', taskId: ''};
      state.framesStatus = message.error || 'Frame extraction failed';
      patchFramesProgressUi();
      if (state.activeTab === 'frames') render();
      return false;
    }
    if (message.type === 'media-detection-updated' && message.tabId === state.activeBrowserTabId) {
      refreshMediaDetection();
      refreshFramesVideoMeta();
    }
    if (message.type === 'mediaflow-visited-updated') {
      const incomingKeys = Array.isArray(message.visitedKeys)
        ? message.visitedKeys
        : Array.isArray(message.keys)
          ? message.keys
          : null;
      if (incomingKeys) {
        let changed = false;
        for (const key of incomingKeys) {
          if (key && !state.visitedKeys.has(key)) {
            state.visitedKeys.add(key);
            changed = true;
          }
        }
        if (changed) updateDownloadedLabels();
      } else if (typeof message.key === 'string' && message.key) {
        if (!state.visitedKeys.has(message.key)) {
          state.visitedKeys.add(message.key);
          updateDownloadedLabels();
        }
      } else if (typeof message.url === 'string' && message.url) {
        refreshVisitedUrls([message.url]);
      } else {
        refreshVisitedUrls([
          state.activePageUrl,
          ...state.detectedVideos.map(video => video.pageUrl),
          ...state.profileVideos.map(video => video.url)
        ]);
        updateDownloadedLabels();
      }
    }
    if (message.type === 'mediaflow-source-changed') {
      if (message.tabId == null) {
        attachSourceTab(null);
      } else {
        getTabById(message.tabId).then(attachSourceTab).catch(() => {
          state.detectedVideos = [];
          render();
        });
      }
    }
    return false;
  };
  chrome.runtime?.onMessage?.addListener?.(onRuntimeMessage);
  cleanups.push(() => chrome.runtime?.onMessage?.removeListener?.(onRuntimeMessage));

  applySettingsSnapshot(await settingsStorage.get());
  if (cleanedUp) return;

  const unsubSettings = settingsStorage.subscribe(() => {
    const snapshot = settingsStorage.getSnapshot();
    if (snapshot) {
      applySettingsSnapshot(snapshot);
      if (!isEditingHistorySyncField()) render();
    }
  });
  if (typeof unsubSettings === 'function') cleanups.push(unsubSettings);

  const queueState = await queueStorage.get();
  if (cleanedUp) return;
  if (queueState?.tasks) state.tasks = queueState.tasks;

  const unsubQueue = queueStorage.subscribe(() => {
    const qs = queueStorage.getSnapshot();
    if (qs?.tasks) applyTasks(qs.tasks);
  });
  if (typeof unsubQueue === 'function') cleanups.push(unsubQueue);

  // Direct storage listener + polling fallback so progress always updates live
  const onStorageChanged = (changes, area) => {
    if (area === 'local' && changes.profileScanState) applyProfileScan(changes.profileScanState.newValue);
    if (area === 'local' && changes.profileSelectionState) applySavedSelection(changes.profileSelectionState.newValue);
    if (area === 'local' && changes.profileBatchState) applyProfileBatch(changes.profileBatchState.newValue);
    if (area === 'local' && changes.mediaflowVisitedVideos) applyVisitedKeys(changes.mediaflowVisitedVideos.newValue?.keys);
    if (area === 'local' && changes.mediaflowProfileQuality) {
      state.profileQuality = normalizeProfileQuality(changes.mediaflowProfileQuality.newValue);
      const qualitySelect = document.querySelector('#profile-quality-select');
      if (qualitySelect) {
        if (qualitySelect.value !== state.profileQuality) qualitySelect.value = state.profileQuality;
      } else if (state.activeTab === 'profile') {
        render();
      }
    }
  };
  chrome.storage?.onChanged?.addListener?.(onStorageChanged);
  cleanups.push(() => chrome.storage?.onChanged?.removeListener?.(onStorageChanged));

  pollIntervalId = setInterval(async () => {
    if (document.hidden) return;
    try {
      const result = await chrome.storage.local.get('downloadQueueState');
      const tasks = result?.downloadQueueState?.tasks || [];
      if (
        tasks.some(task => task.status === 'downloading' || task.status === 'retrying' || task.status === 'queued') ||
        taskStructureKey(tasks) !== getLastTaskStructureKey()
      ) {
        applyTasks(tasks);
      }
    } catch {}
  }, 2000);

  const hist = await historyStorage.get();
  if (cleanedUp) return;
  if (hist?.records) state.history = hist.records;

  const unsubHistory = historyStorage.subscribe(() => {
    const hs = historyStorage.getSnapshot();
    if (hs?.records) {
      state.history = hs.records;
      updateBatchControls();
      updateProfileSelection();
      document.querySelectorAll('[data-role="history-count"]').forEach(node => { node.textContent = state.history.length; });
      if (state.activeTab === 'video' || state.activeTab === 'history') render();
      else updateDownloadedLabels();
    }
  });
  if (typeof unsubHistory === 'function') cleanups.push(unsubHistory);

  try {
    const foldersData = await historyFoldersStorage.get();
    if (!cleanedUp && Array.isArray(foldersData?.folders)) {
      state.historyFolders = foldersData.folders;
    }
  } catch {}
  if (cleanedUp) return;

  const unsubHistoryFolders = historyFoldersStorage.subscribe?.(() => {
    const fs = historyFoldersStorage.getSnapshot?.();
    if (Array.isArray(fs?.folders)) {
      state.historyFolders = fs.folders;
      if (state.activeTab === 'history') render();
    }
  });
  if (typeof unsubHistoryFolders === 'function') cleanups.push(unsubHistoryFolders);

  const visited = await visitedStorage.get();
  if (cleanedUp) return;
  if (Array.isArray(visited?.keys)) state.visitedKeys = new Set(visited.keys.filter(Boolean));

  const unsubVisited = visitedStorage.subscribe(() => {
    const vs = visitedStorage.getSnapshot();
    if (vs) applyVisitedKeys(vs.keys);
  });
  if (typeof unsubVisited === 'function') cleanups.push(unsubVisited);

  const syncState = await historySyncStateStorage.get();
  if (cleanedUp) return;
  if (syncState) state.historySyncState = syncState;

  try {
    const statusRes = await chrome.runtime?.sendMessage?.({type: 'history-sync-get-status'});
    if (!cleanedUp && statusRes?.success !== false && statusRes?.status) {
      historySyncStatusLoaded = true;
      applyHistorySyncStatus(statusRes.status, statusRes.syncState);
    }
  } catch {}
  if (cleanedUp) return;

  try {
    chrome.runtime?.sendMessage?.({type: 'history-sync-wake'})?.catch?.(() => {});
  } catch {}

  const unsubHistorySync = historySyncStateStorage.subscribe(() => {
    const nextSyncState = historySyncStateStorage.getSnapshot();
    if (nextSyncState) {
      state.historySyncState = nextSyncState;
      if (state.activeTab === 'history' || (state.activeTab === 'settings' && !isEditingHistorySyncField())) {
        render();
      }
    }
  });
  if (typeof unsubHistorySync === 'function') cleanups.push(unsubHistorySync);

  const savedProfile = await chrome.storage.local.get(['profileScanState', 'profileSelectionState', 'mediaflowRecentCreators', 'mediaflowProfileQuality']);
  if (cleanedUp) return;
  state.profileSelection = savedProfile.profileSelectionState || null;
  if (savedProfile.mediaflowProfileQuality) {
    state.profileQuality = normalizeProfileQuality(savedProfile.mediaflowProfileQuality);
  }
  if (Array.isArray(savedProfile.mediaflowRecentCreators)) {
    state.recentCreators = savedProfile.mediaflowRecentCreators.slice(0, 5);
  }
  applyProfileScan(savedProfile.profileScanState);
  applyProfileBatch((await chrome.storage.local.get('profileBatchState')).profileBatchState);
  if (cleanedUp) return;

  let source;
  let sourceWindowId;
  try { sourceWindowId = (await chrome.windows?.getCurrent?.())?.id; } catch {}
  try { source = await chrome.runtime.sendMessage({type: 'mediaflow-source-tab', windowId: sourceWindowId}); } catch {}
  if (cleanedUp) return;
  if (source?.tab) await attachSourceTab(source.tab);
  else if (chrome.tabs?.query) chrome.tabs.query({active: true, windowType: 'normal'}, tabs => attachSourceTab(tabs?.[0]));
  else await attachSourceTab(null);
  if (cleanedUp) return;

  if (popupSurface.surface === 'sidepanel' && chrome.tabs?.onActivated) {
    const onTabActivated = ({tabId}) => {
      getTabById(tabId).then(tab => {
        if (tab && tab.url && !tab.url.startsWith('chrome-extension://')) attachSourceTab(tab);
      }).catch(() => {});
    };
    chrome.tabs.onActivated.addListener(onTabActivated);
    cleanups.push(() => chrome.tabs?.onActivated?.removeListener?.(onTabActivated));
  }

  render();
}

init();

if (popupSurface.surface === 'popup' && chrome.action?.setPopup && chrome.tabs?.query) {
  chrome.tabs.query({active: true, currentWindow: true}, tabs => {
    if (tabs?.[0]?.id != null) chrome.action.setPopup({tabId: tabs[0].id, popup: ''}).catch(() => {});
  });
}
