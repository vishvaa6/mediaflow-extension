import {createDownloadedLookup, profileKey, videoKey} from '../core/video-keys.js';
import {sortQualities} from '../core/metadata.js';
import {selectionView, changeSelection, rangeHint} from '../core/profile-crawler.js';
import {expandHlsChoices, isMasterHlsPlaylist} from '../core/hls-playlist.js';
import {isXPage, expandXPlaylist} from '../sites/x/index.js';
import {isMissavPage} from '../sites/missav/index.js';
import {
  isSocialSite as isSocialPage,
  isManagedSite as isViewportManagedSite,
  getSocialPlatform as socialPlatform,
  resolveAdapter
} from '../sites/registry.js';
const expandSocialPlaylist = (video, fetchText) => {
  const adapter = resolveAdapter(video?.pageUrl || '') || resolveAdapter(video?.videoUrl || '');
  return adapter?.expandPlaylist ? adapter.expandPlaylist(video, fetchText) : expandHlsChoices(video, fetchText);
};
import {mediaHeaders} from '../core/media-headers.js';
import {icon} from './icons.js';
import {batchProgress} from '../core/profile-crawler.js';
import {formatSpeed} from '../core/utils/speed.js';
import {escapeHtml, taskStatusLabel, taskProgressNumsHtml, summarizeQueueMetrics, queueTotalsBarHtml} from './format.js';

export const isManagedPage = value => isXPage(value) || isMissavPage(value) || isSocialPage(value);
const matchesManagedSite = (site, pageUrl) =>
  site === 'x' ? isXPage(pageUrl) : site === 'missav' ? isMissavPage(pageUrl) : Boolean(site && socialPlatform(pageUrl) === site);

export const queuePageSize = 30;
export const pendingTaskActions = new Set();
export const MAX_THUMBNAIL_CACHE_ENTRIES = 60;
export const MAX_THUMBNAIL_CACHE_BYTES = 12 * 1024 * 1024;

function inlineDataUrlBytes(value) {
  return typeof value === 'string' && value.startsWith('data:') ? value.length : 0;
}

export function createThumbnailCache({
  maxEntries = MAX_THUMBNAIL_CACHE_ENTRIES,
  maxBytes = MAX_THUMBNAIL_CACHE_BYTES
} = {}) {
  class ThumbnailLruCache extends Map {
    constructor() {
      super();
      this.maxEntries = maxEntries;
      this.maxBytes = maxBytes;
      this._inlineBytes = 0;
    }

    get inlineBytes() {
      return this._inlineBytes;
    }

    get(key) {
      if (!super.has(key)) return undefined;
      const value = super.get(key);
      super.delete(key);
      super.set(key, value);
      return value;
    }

    set(key, value) {
      if (super.has(key)) {
        this._inlineBytes = Math.max(0, this._inlineBytes - inlineDataUrlBytes(super.get(key)));
        super.delete(key);
      }
      const bytes = inlineDataUrlBytes(value);
      if (bytes > this.maxBytes) return this;
      super.set(key, value);
      this._inlineBytes += bytes;
      while (this.size > this.maxEntries || this._inlineBytes > this.maxBytes) {
        if (this.size === 0) break;
        const oldestKey = this.keys().next().value;
        this.delete(oldestKey);
      }
      return this;
    }

    delete(key) {
      if (!super.has(key)) return false;
      this._inlineBytes = Math.max(0, this._inlineBytes - inlineDataUrlBytes(super.get(key)));
      return super.delete(key);
    }

    clear() {
      this._inlineBytes = 0;
      super.clear();
    }
  }

  return new ThumbnailLruCache();
}

export const thumbnailCache = createThumbnailCache();

export const state = {
  activeTab: 'video', // 'video' | 'frames' | 'profile' | 'settings' | 'history'
  downloadView: 'detected',
  activePageUrl: '',
  activeBrowserTabId: null,
  activePageTitle: '',
  activeDomain: '',
  detectedVideos: [],
  hasSiteDetection: false,
  detectionError: '',
  detectionStatus: '',
  videoThumbnail: '',
  videoThumbnails: [],
  showThumbnails: true,
  autoResumePaused: false,
  historySyncEnabled: false,
  historySyncConfigured: false,
  historySyncHasToken: false,
  historySyncMaskedUrl: '',
  historySyncBackendHint: '',
  historySyncIntervalMinutes: 5,
  historySyncEditingUrl: false,
  historySyncUrlDraft: '',
  historySyncTokenDraft: '',
  historySyncState: null,
  historySyncBusy: false,
  historySyncMessage: '',
  historySyncMessageStatus: '',
  visitedKeys: new Set(),
  historyQuery: '',
  historyTypeFilter: 'all',
  historyDateFilter: 'all',
  historySiteFilter: 'all',
  historySort: 'newest',
  historyViewMode: 'list',
  historyPage: 0,
  historySelectedIds: new Set(),
  historyConfirmClear: false,
  historyLightboxId: '',
  historyFolders: [],
  historyFolderFilter: 'all',
  historyAddingFolder: false,
  profileBatchId: '',
  profileBatchKey: '',
  profileBatchStatus: '',
  profileBatch: null,
  batchControlPending: false,
  isCancellingBatch: false,
  customFilename: '',
  downloadSubdir: '',
  useChannelFolder: true,
  maxConcurrentTasks: 6,
  maxPendingTasks: 0,
  outputFormat: 'mp4',
  imageOutputFormat: 'original',
  imageQuality: 0.92,
  fileOrgPreset: 'creator',
  fileOrgTemplate: '{creator}/{title}',
  framesPanelOpen: false,
  framesVideoIndex: null,
  framesVideoMeta: null,
  framesMode: 'interval',
  framesIntervalSec: 2,
  framesCount: 10,
  framesFps: 24,
  framesStartSec: 0,
  framesEndSec: 0,
  framesFormat: 'png',
  framesZip: true,
  framesBusy: false,
  framesStatus: '',
  framesProgress: {percent: 0, done: 0, total: 0, phase: 'idle', taskId: ''},
  theme: 'dark',
  profileSourceOpen: false,
  profileListScroll: 0,
  profileDetailsCollapsed: false,
  profileSearchQuery: '',
  profileHideDownloaded: false,
  profileMediaFilter: 'all',
  profileSort: 'default',
  recentCreators: [],
  viewScroll: {},
  tasks: [],
  queueFilter: 'all',
  queuePage: 0,
  history: [],
  // Profile state
  profileName: '',
  profileUrl: '',
  profileAvatar: '',
  profileVideos: [],
  selectedIds: new Set(),
  profileSelection: null,
  selectionPending: 0,
  profileQuality: 'best',
  isScanningProfile: false,
  isClearingProfile: false,
  profileInputUrl: '',
  profilePagesScanned: 0,
  profileScanError: '',
  profileGridPage: 0,
  profileScanStatus: '',
  isBatchEnqueuing: false,
  batchProgress: '',
  // Toasts
  toasts: []
};

let renderHandler = () => {};
export function setRenderHandler(fn) {
  renderHandler = typeof fn === 'function' ? fn : () => {};
}

export function requestRender(options) {
  renderHandler(options);
}

export function showToast(text, type = 'info') {
  const id = Date.now() + Math.random().toString(36).slice(2, 6);
  state.toasts.push({id, text, type});
  requestRender();
  setTimeout(() => {
    state.toasts = state.toasts.filter(toast => toast.id !== id);
    requestRender();
  }, 4000);
}

const MAX_PLAYLIST_CACHE = 64;
const MAX_EXPAND_BATCH = 8;
const EXPAND_CONCURRENCY = 3;
const EXPAND_RETRY_MS = 30000;
const expandedPlaylists = new Map();

function setPlaylistCache(url, entry) {
  expandedPlaylists.set(url, entry);
  while (expandedPlaylists.size > MAX_PLAYLIST_CACHE) {
    expandedPlaylists.delete(expandedPlaylists.keys().next().value);
  }
}

export async function getTabById(tabId) {
  if (!Number.isInteger(tabId)) return null;
  if (chrome.tabs?.get) {
    return await chrome.tabs.get(tabId);
  }
  const response = await chrome.runtime.sendMessage({type: 'mf-tab-get', tabId});
  if (!response?.success) throw Error(response?.error || 'Unable to read tab');
  return response.tab || null;
}

export async function sendTabMessage(tabId, payload) {
  if (!Number.isInteger(tabId)) return null;
  if (chrome.tabs?.sendMessage) {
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
  const response = await chrome.runtime.sendMessage({type: 'mf-tab-send', tabId, payload});
  if (!response?.success) throw Error(response?.error || 'Unable to message tab');
  return response.result;
}

async function fetchPlaylistText(url, headers) {
  if (!chrome.runtime?.sendMessage) throw Error('Runtime messaging unavailable');
  const response = await chrome.runtime.sendMessage({type: 'ext-fetch-text', url, headers});
  if (response?.ok && typeof response.text === 'string') return response.text;
  throw Error(response?.error || 'Unable to load playlist');
}

async function expandMasterVideo(video) {
  const headers = mediaHeaders(video.headers, state.activePageUrl || video.pageUrl);
  const target = {...video, headers};
  if (video.site === 'x' || isXPage(video.pageUrl)) {
    return await expandXPlaylist(target, fetchPlaylistText);
  }
  if ((video.site && socialPlatform(video.pageUrl) === video.site) || isSocialPage(video.pageUrl)) {
    return await expandSocialPlaylist(target, fetchPlaylistText);
  }
  return await expandHlsChoices(target, fetchPlaylistText);
}

function normalizeDetectedVideos(videos) {
  const map = new Map();
  for (const raw of videos) {
    if (!raw?.videoUrl || !/^https?:/.test(raw.videoUrl)) continue;
    const cached = expandedPlaylists.get(raw.videoUrl)?.choices;
    const expanded = cached?.length
      ? cached.map(choice => ({
          ...raw,
          ...choice,
          format: choice.format || raw.format || 'm3u8',
          headers: choice.headers || raw.headers,
          quality: choice.quality || raw.quality || 'Auto',
          ...(choice.audioUrl || raw.audioUrl ? {audioUrl: choice.audioUrl || raw.audioUrl} : {})
        }))
      : [raw];
    for (const video of expanded) {
      if (!video?.videoUrl || !/^https?:/.test(video.videoUrl)) continue;
      const old = map.get(video.videoUrl);
      map.set(video.videoUrl, old ? {
        ...video,
        ...old,
        headers: old.headers || video.headers,
        quality: old.quality === 'Auto' ? video.quality : old.quality,
        ...(old.audioUrl || video.audioUrl ? {audioUrl: old.audioUrl || video.audioUrl} : {}),
        ...(old.totalBytes > 0 || video.totalBytes > 0 ? {totalBytes: old.totalBytes > 0 ? old.totalBytes : video.totalBytes} : {})
      } : video);
    }
  }
  const values = [...map.values()];
  return values.some(video => isViewportManagedSite(video.site))
    ? [...new Set(values.map(video => video.pageUrl))].flatMap(pageUrl => sortQualities(values.filter(video => video.pageUrl === pageUrl)))
    : sortQualities(values);
}

function expandDetectedPlaylists(videos) {
  if (!chrome.runtime?.sendMessage || !Array.isArray(videos) || !videos.length) return;
  const now = Date.now();
  const candidates = [];
  for (const video of videos) {
    if (!video?.videoUrl || !isMasterHlsPlaylist(video)) continue;
    const entry = expandedPlaylists.get(video.videoUrl);
    if (entry?.pending || entry?.choices || (entry?.retryAfter && entry.retryAfter > now)) continue;
    setPlaylistCache(video.videoUrl, {pending: true});
    candidates.push(video);
    if (candidates.length >= MAX_EXPAND_BATCH) break;
  }
  if (!candidates.length) return;
  const contextTabId = state.activeBrowserTabId;
  const contextPageUrl = state.activePageUrl;
  const queue = [...candidates];
  const worker = async () => {
    while (queue.length) {
      const video = queue.shift();
      try {
        const rawChoices = await expandMasterVideo(video);
        const choices = Array.isArray(rawChoices)
          ? rawChoices
              .filter(choice => choice?.videoUrl && /^https?:/.test(choice.videoUrl))
              .map(choice => ({
                videoUrl: choice.videoUrl,
                quality: choice.quality || video.quality || 'Auto',
                format: 'm3u8',
                ...(choice.headers ? {headers: choice.headers} : {}),
                ...(choice.audioUrl ? {audioUrl: choice.audioUrl} : {})
              }))
          : [];
        if (choices.length) {
          setPlaylistCache(video.videoUrl, {choices});
        } else {
          setPlaylistCache(video.videoUrl, {retryAfter: Date.now() + EXPAND_RETRY_MS});
        }
      } catch {
        setPlaylistCache(video.videoUrl, {retryAfter: Date.now() + EXPAND_RETRY_MS});
      }
      if (state.activeBrowserTabId !== contextTabId || state.activePageUrl !== contextPageUrl) continue;
      const next = normalizeDetectedVideos(state.detectedVideos);
      if (JSON.stringify(next) !== JSON.stringify(state.detectedVideos)) {
        state.detectedVideos = next;
        if (state.activeTab === 'video' || state.activeTab === 'frames') requestRender();
      }
    }
  };
  const workers = Array.from({length: Math.min(EXPAND_CONCURRENCY, candidates.length)}, worker);
  Promise.all(workers).catch(() => {});
}

export function mergeDetectedVideos(videos, fromSite = false, renderChanges = true) {
  if (!Array.isArray(videos) || !videos.length) return;
  if (fromSite) state.hasSiteDetection = true;
  if (!fromSite && state.hasSiteDetection) {
    videos = videos.filter(video => state.detectedVideos.some(current => current.videoUrl === video.videoUrl));
  }
  if (!videos.length) return;
  const next = normalizeDetectedVideos([...(fromSite ? [] : state.detectedVideos), ...videos]);
  if (JSON.stringify(next) !== JSON.stringify(state.detectedVideos)) {
    state.detectedVideos = next;
    if (renderChanges && (state.activeTab === 'video' || state.activeTab === 'frames')) requestRender();
    refreshVisitedUrls(next.map(video => video.pageUrl).filter(Boolean));
  }
  expandDetectedPlaylists(next);
}

export function applyDetectionSnapshot(result) {
  if (isViewportManagedSite(result?.site)) {
    if (!matchesManagedSite(result.site, result.pageUrl)) return;
    const before = JSON.stringify([
      state.activePageUrl,
      state.activePageTitle,
      state.customFilename,
      state.videoThumbnail,
      state.videoThumbnails,
      state.detectionError,
      state.detectionStatus,
      state.detectedVideos
    ]);
    const pageChanged = state.activePageUrl !== result.pageUrl;
    state.activePageUrl = result.pageUrl;
    if (pageChanged || result.pageTitle) {
      const title = result.pageTitle || result.videoInfos?.[0]?.title || 'Video';
      if (pageChanged || !state.customFilename || state.customFilename === state.activePageTitle) {
        state.customFilename = title;
      }
      state.activePageTitle = title;
    }
    state.videoThumbnail = result.thumbnail || result.videoInfos?.[0]?.thumbnail || '';
    state.videoThumbnails = result.thumbnails || result.videoInfos?.[0]?.thumbnails || [];
    state.detectionError = result.detectionError || '';
    state.detectionStatus = result.detectionStatus || '';
    state.detectedVideos = [];
    state.hasSiteDetection = true;
    mergeDetectedVideos(result.videoInfos, true, false);
    const after = JSON.stringify([
      state.activePageUrl,
      state.activePageTitle,
      state.customFilename,
      state.videoThumbnail,
      state.videoThumbnails,
      state.detectionError,
      state.detectionStatus,
      state.detectedVideos
    ]);
    if ((state.activeTab === 'video' || state.activeTab === 'frames') && before !== after) requestRender();
    if (pageChanged && result.pageUrl) refreshVisitedUrls([result.pageUrl]);
  } else {
    mergeDetectedVideos(result?.videoInfos);
  }
}

let detectionRequest = 0;
export async function refreshMediaDetection(force = false) {
  if (state.activeBrowserTabId == null) return;
  if (force) {
    for (const [url, entry] of expandedPlaylists) {
      if (!entry.pending && !entry.choices) expandedPlaylists.delete(url);
    }
    expandDetectedPlaylists(state.detectedVideos);
  }
  const request = ++detectionRequest;
  let receivedSiteSnapshot = false;
  sendTabMessage(state.activeBrowserTabId, {command: 'get_generic_video_info', refresh: force}).then(result => {
    if (request !== detectionRequest || !result) return;
    receivedSiteSnapshot = isViewportManagedSite(result?.site);
    applyDetectionSnapshot(result);
  }).catch(() => {});
  try {
    const result = await chrome.runtime.sendMessage({
      type: 'media-detection-snapshot',
      tabId: state.activeBrowserTabId,
      pageUrl: state.activePageUrl
    });
    if (request !== detectionRequest || receivedSiteSnapshot || isViewportManagedSite(result?.site) && result.pageUrl !== state.activePageUrl) {
      return;
    }
    applyDetectionSnapshot(result);
  } catch {}
}

// ---- Downloaded history & profile selection helpers ----
let historyIndex;
let historyIndexSource;
export function isDownloaded(pageUrl, streamUrl) {
  if (historyIndexSource !== state.history) {
    historyIndexSource = state.history;
    historyIndex = createDownloadedLookup(state.history);
  }
  return historyIndex(pageUrl, streamUrl);
}

export function isVisited(pageUrl) {
  if (!pageUrl) return false;
  const key = videoKey(pageUrl);
  return Boolean(key && state.visitedKeys.has(key));
}

export function videoDownloadStatus(pageUrl, streamUrl = '') {
  if (isDownloaded(pageUrl, streamUrl)) return 'downloaded';
  if (isVisited(pageUrl)) return 'visited';
  return 'unvisited';
}

export function applyVisitedKeys(keys) {
  const next = new Set(Array.isArray(keys) ? keys.filter(Boolean) : []);
  if (next.size === state.visitedKeys.size && [...next].every(key => state.visitedKeys.has(key))) {
    return;
  }
  state.visitedKeys = next;
  updateDownloadedLabels();
}

export async function refreshVisitedUrls(urls = []) {
  if (!chrome.runtime?.sendMessage) return;
  const seenKeys = new Set();
  const list = [];
  for (const raw of (Array.isArray(urls) ? urls : [urls])) {
    if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw)) continue;
    const key = videoKey(raw);
    if (key && state.visitedKeys.has(key)) continue;
    const dedup = key || raw;
    if (seenKeys.has(dedup)) continue;
    seenKeys.add(dedup);
    list.push(raw);
  }
  if (!list.length) return;
  try {
    const response = await chrome.runtime.sendMessage({type: 'check-visited-videos', urls: list});
    const keys = Array.isArray(response?.visitedKeys) ? response.visitedKeys : [];
    let changed = false;
    for (const key of keys) {
      if (key && !state.visitedKeys.has(key)) {
        state.visitedKeys.add(key);
        changed = true;
      }
    }
    if (changed) updateDownloadedLabels();
  } catch {}
}

export function profileVideoDownloaded(video) {
  return !!video && isDownloaded(video.url, video.videoUrl);
}

export function currentProfileSelection() {
  return state.profileSelection?.profileKey === profileKey(state.profileUrl) ? state.profileSelection : null;
}

let selectionCache;
export function profileSelectionView() {
  const selection = currentProfileSelection();
  if (
    !selectionCache ||
    selectionCache.videos !== state.profileVideos ||
    selectionCache.selection !== selection ||
    selectionCache.history !== state.history
  ) {
    selectionCache = {
      videos: state.profileVideos,
      selection,
      history: state.history,
      view: selectionView(state.profileVideos, selection, state.history)
    };
  }
  return selectionCache.view;
}

export function syncSelectedIds() {
  state.selectedIds = new Set(profileSelectionView().videos.map(video => video.id));
}

export function applySavedSelection(selection) {
  state.profileSelection = selection || null;
  updateProfileSelection();
}

export async function selectProfileVideos(action, video) {
  const key = profileKey(state.profileUrl);
  state.selectionPending++;
  state.profileSelection = {
    ...changeSelection(currentProfileSelection(), action, state.profileVideos, state.history),
    profileKey: key,
    profileUrl: state.profileUrl
  };
  updateProfileSelection();
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'profile-selection-update',
      profileUrl: state.profileUrl,
      action,
      video
    });
    if (!response?.success) throw Error(response?.error || 'Unable to save selection');
    if (response.selection) applySavedSelection(response.selection);
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    state.selectionPending--;
    updateProfileSelection();
  }
}

export function applyProfileScan(scan) {
  if (!scan) return;
  if (scan.status === 'cleared') {
    for (const video of state.profileVideos) thumbnailCache.delete(video.id);
  }
  const same = scan.profileUrl === state.profileUrl;
  state.profileName = scan.profileName || '';
  state.profileAvatar = scan.profileAvatar || '';
  state.profileUrl = scan.profileUrl || '';
  state.profileInputUrl ||= state.profileUrl;
  state.profileVideos = scan.videos || [];
  if (state.profileVideos.length) {
    refreshVisitedUrls(state.profileVideos.map(video => video.url).filter(Boolean));
  }
  syncSelectedIds();
  state.profilePagesScanned = scan.pagesScanned || 0;
  state.profileScanError = scan.error || '';
  state.profileScanStatus = scan.status || '';
  state.isScanningProfile = scan.status === 'scanning';
  if (scan.status === 'complete') {
    state.profileSourceOpen = false;
    if (state.profileUrl && state.profileVideos.length) {
      recordRecentCreator({
        url: state.profileUrl,
        name: state.profileName || state.profileUrl,
        avatar: state.profileAvatar || '',
        count: state.profileVideos.length
      });
    }
  }
  if (!same) {
    state.profileGridPage = 0;
    state.profileSearchQuery = '';
  }
  if (state.activeTab === 'profile') requestRender({resetProfileScroll: !same});
}

export async function scanProfile(value) {
  if (state.isScanningProfile || state.isBatchEnqueuing || state.isClearingProfile) return;
  try {
    const url = new URL(value || state.activePageUrl);
    if (!/^https?:$/.test(url.protocol)) throw Error('Enter a valid http or https profile URL');
    state.profileInputUrl = url.href;
    state.isScanningProfile = true;
    state.profileScanError = '';
    requestRender();
    const response = await chrome.runtime.sendMessage({type: 'profile-scan-start', url: url.href});
    if (!response?.success) throw Error(response?.error || 'Could not start profile scan');
  } catch (error) {
    state.isScanningProfile = false;
    showToast(error.message, 'error');
  }
}

export function currentBatchProfileKey() {
  return state.profileUrl ? profileKey(state.profileUrl, state.profileName) : state.profileBatchKey;
}

export function profileBatchTasks() {
  return state.profileBatchKey === currentBatchProfileKey()
    ? state.tasks.filter(task => task.batchId === state.profileBatchId)
    : [];
}

export const PROFILE_QUALITY_OPTIONS = ['best', '2160', '1440', '1080', '720', '480', '360', '240'];

export function normalizeProfileQuality(value) {
  const normalized = String(value ?? '').trim();
  return PROFILE_QUALITY_OPTIONS.includes(normalized) ? normalized : 'best';
}

export function profileSelectionModeLabel(selection, view) {
  if (selection?.mode === 'range') {
    if (view?.complete && Number.isInteger(view.start) && Number.isInteger(view.end) && view.start >= 0 && view.end >= 0) {
      return `Range #${Math.min(view.start, view.end) + 1}–${Math.max(view.start, view.end) + 1}`;
    }
    return !selection.start ? 'Range #1: pick start' : 'Range #2: pick end';
  }
  if ((!selection || selection.mode === 'new') && !selection?.excludedKeys?.length) {
    return 'All undownloaded';
  }
  return 'Manual pick';
}

export function profileSelectionNote() {
  const query = state.profileSearchQuery.trim().toLocaleLowerCase();
  const hidden = query
    ? state.profileVideos.filter(video => state.selectedIds.has(video.id) && !String(video.title || '').toLocaleLowerCase().includes(query)).length
    : 0;
  if (hidden) return hidden + ' selected outside this search';
  const view = profileSelectionView();
  const selection = currentProfileSelection();
  if (state.isScanningProfile) return 'Scanning pages…';
  if (selection?.mode === 'range' && !selection.end) return 'Click a second video to finish range';
  if (!view.complete) return 'Finding both range endpoints…';
  if (!state.selectedIds.size) return 'Select videos to download';
  return (state.outputFormat === 'mp4' ? 'MP4 preferred' : 'Original format') + ' · ' + (profileBatchTasks().length ? profileBatchTasks().length + ' in queue' : 'Ready to download');
}

export function updateProfileFooterNote() {
  const note = document.querySelector('[data-role="profile-selection-note"]');
  if (note) note.textContent = profileSelectionNote();
}

export function updateProfileSelection() {
  syncSelectedIds();
  updateProfileFooterNote();
  const selection = currentProfileSelection();
  const view = profileSelectionView();
  const picking = selection?.mode === 'range' && !selection.end;
  for (const card of document.querySelectorAll('.profile-video-card')) {
    const selected = state.selectedIds.has(card.dataset.videoId);
    card.classList.toggle('selected', selected);
    const checkbox = card.querySelector('input');
    checkbox.checked = selected;
    const video = state.profileVideos.find(item => item.id === card.dataset.videoId);
    checkbox.disabled = state.isBatchEnqueuing || !!state.selectionPending || !picking && profileVideoDownloaded(video);
    const tick = card.querySelector('.profile-selection-tick');
    if (tick) tick.hidden = !selected;
    const boundary = card.querySelector('.profile-range-boundary');
    boundary.textContent = selection?.mode === 'range'
      ? [selection.start === videoKey(video?.url) ? 'Start' : '', selection.end === videoKey(video?.url) ? 'End' : ''].filter(Boolean).join(' / ')
      : '';
    boundary.hidden = !boundary.textContent;
  }
  const count = document.querySelector('[data-role="profile-selection-count"]');
  if (count) count.textContent = state.selectedIds.size + ' / ' + state.profileVideos.length + ' selected';
  const button = document.querySelector('#btn-batch-download');
  if (button) {
    button.innerHTML = icon('download') + ' Download (' + state.selectedIds.size + ')';
    button.disabled = !state.selectedIds.size || state.isBatchEnqueuing || state.isScanningProfile || !view.complete || !!state.selectionPending;
  }
  const range = document.querySelector('#btn-profile-range');
  if (range) {
    range.disabled = state.isBatchEnqueuing || !!state.selectionPending;
    range.setAttribute('aria-pressed', String(picking));
    range.innerHTML = picking ? `${icon('x')}Cancel range` : `${icon('list-video')}Pick range`;
    range.title = picking ? 'Exit range selection' : 'Select a range between two videos';
  }
  const clearBtn = document.querySelector('#btn-profile-clear-selection');
  if (clearBtn) {
    clearBtn.disabled = !state.selectedIds.size || state.isBatchEnqueuing || !!state.selectionPending;
  }
  const modePill = document.querySelector('.profile-mode-pill');
  if (modePill) {
    modePill.textContent = profileSelectionModeLabel(selection, view);
  }
  const hint = document.querySelector('[data-role="profile-range-hint"]');
  if (hint) {
    hint.textContent = rangeHint(selection, view);
    if (!hint.closest?.('.profile-range-banner')) hint.hidden = selection?.mode !== 'range';
  }
  const banner = document.querySelector('.profile-range-banner');
  if (banner) {
    banner.hidden = selection?.mode !== 'range';
  }
  const newCount = state.profileVideos.filter(video => !profileVideoDownloaded(video)).length;
  const selectNew = document.querySelector('#btn-profile-select-all');
  if (selectNew) selectNew.disabled = state.isBatchEnqueuing || !newCount;
  const stats = document.querySelector('.profile-stats-text');
  if (stats && state.profileVideos.length) {
    stats.textContent = `${state.profileVideos.length} videos · ${newCount} new · ${state.profileVideos.length - newCount} downloaded`;
  }
  const downloaded = state.profileVideos.length - newCount;
  document.querySelectorAll('[data-role="library-downloaded"]').forEach(node => { node.textContent = downloaded; });
  document.querySelectorAll('[data-role="library-remaining"]').forEach(node => { node.textContent = newCount; });
  const progress = document.querySelector('[data-role="library-progress"]');
  if (progress) {
    const percent = state.profileVideos.length ? Math.round(downloaded / state.profileVideos.length * 100) : 0;
    progress.style.setProperty('--library-progress', `${percent}%`);
    progress.setAttribute('aria-valuenow', String(percent));
  }
}

export function currentVideoThumbnail() {
  const video = state.detectedVideos[0];
  return {
    id: 'current',
    url: video?.pageUrl || state.activePageUrl,
    title: video?.title || state.activePageTitle,
    thumbnail: video?.thumbnail || state.videoThumbnail,
    thumbnails: video?.thumbnails || state.videoThumbnails
  };
}

const SYNC_INTERVALS = [1, 5, 15, 30, 60];

export function applyHistorySyncStatus(status, syncState) {
  if (status && typeof status === 'object') {
    if ('enabled' in status) state.historySyncEnabled = status.enabled === true;
    if ('configured' in status) state.historySyncConfigured = status.configured === true;
    if ('hasToken' in status) state.historySyncHasToken = status.hasToken === true;
    if ('backendHint' in status) {
      state.historySyncBackendHint = status.backendHint === 'firebase' || status.backendHint === 'http'
        ? status.backendHint
        : '';
    }
    if ('maskedUrl' in status) state.historySyncMaskedUrl = String(status.maskedUrl || '');
    if ('syncIntervalMinutes' in status) {
      const n = Number(status.syncIntervalMinutes);
      state.historySyncIntervalMinutes = SYNC_INTERVALS.includes(n) ? n : 5;
    }
  }
  if (syncState !== undefined && syncState !== null && typeof syncState === 'object') {
    state.historySyncState = syncState;
  }
}

export function normalizeThumbUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) return 'https:' + trimmed;
  return trimmed;
}

const MAX_CONCURRENT_THUMB_FETCHES = 4;
let activeThumbFetches = 0;
const thumbFetchQueue = [];

function runThumbFetch(task) {
  return new Promise(resolve => {
    const start = () => {
      activeThumbFetches += 1;
      Promise.resolve()
        .then(task)
        .then(resolve, () => resolve(null))
        .finally(() => {
          activeThumbFetches = Math.max(0, activeThumbFetches - 1);
          const next = thumbFetchQueue.shift();
          if (next) next();
        });
    };
    if (activeThumbFetches < MAX_CONCURRENT_THUMB_FETCHES) start();
    else thumbFetchQueue.push(start);
  });
}

export function thumbnailHtml(video, className) {
  if (!state.showThumbnails) return '';
  const url = normalizeThumbUrl(thumbnailCache.get(video.id) || video.thumbnail || video.thumbnails?.[0]);
  return url
    ? `<img src="${escapeHtml(url)}" data-thumbnail-id="${escapeHtml(video.id)}" class="${className}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="${escapeHtml(video.title || '')}" />`
    : '<span class="thumbnail-placeholder">Thumbnail unavailable</span>';
}

export function downloadedLabel(pageUrl, streamUrl = '') {
  const status = videoDownloadStatus(pageUrl, streamUrl);
  const pageAttr = escapeHtml(pageUrl);
  const streamAttr = escapeHtml(streamUrl);
  if (status === 'downloaded') {
    return `<span class="download-state-label already-downloaded" data-status="downloaded" data-downloaded-page="${pageAttr}" data-downloaded-stream="${streamAttr}" title="Downloaded" aria-label="Downloaded">${icon('check-check')}</span>`;
  }
  if (status === 'visited') {
    return `<span class="download-state-label visited-not-downloaded" data-status="visited" data-downloaded-page="${pageAttr}" data-downloaded-stream="${streamAttr}" title="Visited · Not downloaded" aria-label="Visited, not downloaded">${icon('check')}</span>`;
  }
  return `<span class="download-state-label not-visited" data-status="unvisited" data-downloaded-page="${pageAttr}" data-downloaded-stream="${streamAttr}" hidden></span>`;
}

export function updateDownloadedLabels() {
  document.querySelectorAll('[data-downloaded-page]').forEach(label => {
    const status = videoDownloadStatus(label.dataset.downloadedPage, label.dataset.downloadedStream);
    label.dataset.status = status;
    label.classList.toggle('already-downloaded', status === 'downloaded');
    label.classList.toggle('visited-not-downloaded', status === 'visited');
    label.classList.toggle('not-visited', status === 'unvisited');
    label.classList.remove('not-downloaded');
    if (status === 'downloaded') {
      label.hidden = false;
      label.title = 'Downloaded';
      label.setAttribute('aria-label', 'Downloaded');
      label.innerHTML = icon('check-check');
    } else if (status === 'visited') {
      label.hidden = false;
      label.title = 'Visited · Not downloaded';
      label.setAttribute('aria-label', 'Visited, not downloaded');
      label.innerHTML = icon('check');
    } else {
      label.hidden = true;
      label.removeAttribute('title');
      label.removeAttribute('aria-label');
      label.innerHTML = '';
    }
  });
}

export function bindThumbnailFallbacks() {
  const avatars = document.querySelectorAll('img[data-avatar-fallback]');
  avatars.forEach(img => {
    const rawSrc = img.getAttribute('src');
    if (typeof rawSrc === 'string' && rawSrc.trim().startsWith('//')) {
      img.src = normalizeThumbUrl(rawSrc);
    }
    const replaceWithFallback = () => {
      if (!img.isConnected) return;
      const fallback = document.createElement('span');
      fallback.className = img.className || 'profile-avatar-fallback';
      fallback.setAttribute('aria-hidden', 'true');
      fallback.innerHTML = icon('user');
      if (typeof img.replaceWith === 'function') img.replaceWith(fallback);
      else img.parentNode?.replaceChild?.(fallback, img);
    };
    img.addEventListener('error', replaceWithFallback, {once: true});
    if (img.complete && img.naturalWidth === 0) replaceWithFallback();
  });

  if (!state.showThumbnails) return;
  const images = document.querySelectorAll('img[data-thumbnail-id]');
  if (!images.length) return;
  const items = new Map(state.profileVideos.map(video => [String(video.id), video]));
  for (const record of state.history) {
    items.set('history:' + record.id, {...record, id: 'history:' + record.id, url: record.pageUrl || record.url});
  }
  items.set('current', currentVideoThumbnail());
  images.forEach(img => {
    const video = items.get(img.dataset.thumbnailId);
    if (!video) return;
    const candidates = [...new Set([video.thumbnail, ...(video.thumbnails || [])].map(normalizeThumbUrl).filter(Boolean))];
    const rawSrc = img.getAttribute('src');
    const normalizedSrc = normalizeThumbUrl(rawSrc);
    if (normalizedSrc && rawSrc && rawSrc.trim().startsWith('//')) {
      img.src = normalizedSrc;
    }
    let index = Math.max(0, candidates.indexOf(normalizedSrc));
    let fetching = false;
    let fallbackDone = false;
    const markUnavailable = () => {
      img.hidden = true;
      img.parentElement?.classList.add('thumbnail-unavailable');
    };
    img.addEventListener('load', () => {
      img.classList.add('loaded');
      const src = img.getAttribute('src');
      if (src) thumbnailCache.set(video.id, src);
    });
    const handleError = async () => {
      if (fetching || !state.showThumbnails || !img.isConnected) return;
      if (fallbackDone) {
        markUnavailable();
        return;
      }
      if (++index < candidates.length) {
        img.src = candidates[index];
        return;
      }
      fetching = true;
      fallbackDone = true;
      try {
        const dataUrl = await runThumbFetch(async () => {
          if (!state.showThumbnails || !img.isConnected) return null;
          for (const url of candidates) {
            try {
              const response = await chrome.runtime.sendMessage({type: 'ext-fetch-image', url, pageUrl: video.url});
              if (!state.showThumbnails || !img.isConnected) return null;
              if (response?.ok && response.dataUrl) {
                return response.dataUrl;
              }
            } catch {}
          }
          return null;
        });
        if (!state.showThumbnails || !img.isConnected) return;
        if (dataUrl) {
          thumbnailCache.set(video.id, dataUrl);
          img.src = dataUrl;
          return;
        }
        markUnavailable();
      } finally {
        fetching = false;
      }
    };
    img.addEventListener('error', handleError);
    if (img.complete && img.naturalWidth === 0) {
      handleError();
    } else if (img.complete && img.naturalWidth > 0) {
      img.classList.add('loaded');
      if (normalizedSrc) thumbnailCache.set(video.id, normalizedSrc);
    }
  });
}

export function updateBatchControls() {
  updateProfileFooterNote();
  const batch = state.profileBatch;
  const summary = batchProgress(batch, state.tasks, state.history);
  if (summary) {
    state.batchProgress = summary.text;
    const progress = document.querySelector('[data-role="batch-progress"]');
    if (progress) {
      progress.textContent = summary.text;
      progress.title = summary.text;
    }
    const progressBar = document.querySelector('.profile-batch-progress');
    if (progressBar && summary.counts) {
      const total = Number(batch?.total) || (
        summary.counts.remaining +
        summary.counts.waiting +
        summary.counts.active +
        summary.counts.paused +
        summary.counts.completed +
        summary.counts.failed
      );
      const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((summary.counts.completed / total) * 100))) : 0;
      progressBar.style.setProperty('--batch-progress', `${pct}%`);
      if (progressBar.getAttribute?.('role') === 'progressbar') {
        progressBar.setAttribute('aria-valuenow', String(pct));
      }
    }
  }
  const here = batch?.profileKey === currentBatchProfileKey();
  const controllable = here && !['cancelled', 'cancelling'].includes(batch.status);
  const pauseButton = document.querySelector('#btn-pause-profile-batch');
  if (pauseButton) {
    pauseButton.hidden = !controllable || !(batch.batchPaused || summary?.counts.remaining || summary?.counts.waiting || summary?.counts.active);
    pauseButton.disabled = state.batchControlPending;
    pauseButton.textContent = batch.batchPaused ? 'Resume batch' : 'Pause batch';
  }
  const retryButton = document.querySelector('#btn-retry-profile-batch');
  if (retryButton) {
    retryButton.hidden = !controllable || !summary?.counts.failed;
    retryButton.disabled = state.batchControlPending || !!batch.batchPaused;
  }
  const button = document.querySelector('#btn-cancel-profile-batch');
  if (!button) return;
  const count = profileBatchTasks().length;
  const running = state.isBatchEnqueuing && state.profileBatchKey === currentBatchProfileKey();
  button.hidden = !(count || running || state.isCancellingBatch);
  button.disabled = state.isCancellingBatch || state.batchControlPending;
  button.textContent = state.isCancellingBatch ? 'Cancelling…' : `Cancel batch${count ? ' (' + count + ')' : ''}`;
}

export function applyProfileBatch(batch) {
  if (!batch) return;
  const wasRunning = state.isBatchEnqueuing;
  state.profileBatchId = batch.id || '';
  state.profileBatchKey = batch.profileKey || '';
  state.profileBatchStatus = batch.status;
  state.profileBatch = batch;
  state.isCancellingBatch = batch.status === 'cancelling';
  state.isBatchEnqueuing = batch.status === 'running' || batch.status === 'cancelling' || !!batch.batchPaused;
  state.batchProgress = batchProgress(batch, state.tasks, state.history)?.text || '';
  if (wasRunning && !state.isBatchEnqueuing) {
    showToast(state.batchProgress, batch.failed || batch.error ? 'warning' : 'success');
  } else if (state.activeTab === 'profile') {
    const progress = document.querySelector('[data-role="batch-progress"]');
    if (wasRunning === state.isBatchEnqueuing && progress) progress.textContent = state.batchProgress;
    else requestRender();
  }
  updateBatchControls();
}

export async function batchDownloadProfileVideos() {
  if (state.isBatchEnqueuing || state.isScanningProfile || state.selectionPending || !profileSelectionView().complete) return;
  const videos = state.profileVideos.filter(video => state.selectedIds.has(video.id) && !profileVideoDownloaded(video));
  if (!videos.length) {
    showToast('Select at least one new video. Downloaded videos are skipped.', 'info');
    return;
  }
  state.isBatchEnqueuing = true;
  state.batchProgress = 'Starting batch…';
  requestRender();
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'profile-batch-start',
      videos,
      quality: state.profileQuality,
      outputFormat: state.outputFormat,
      profileName: state.profileName,
      profileUrl: state.profileUrl,
      useChannelFolder: state.useChannelFolder
    });
    if (!response?.success) throw Error(response?.error || 'Could not start batch');
    state.profileBatchId = response.batchId || state.profileBatchId;
  } catch (error) {
    state.isBatchEnqueuing = false;
    showToast(error.message, 'error');
  }
}

export function recordRecentCreator(entry) {
  if (!entry?.url) return;
  const next = [
    {url: entry.url, name: entry.name || entry.url, avatar: entry.avatar || '', count: Number(entry.count) || 0, updatedAt: Date.now()},
    ...state.recentCreators.filter(item => item.url !== entry.url)
  ].slice(0, 5);
  state.recentCreators = next;
  globalThis.chrome?.storage?.local?.set?.({mediaflowRecentCreators: next}).catch(() => {});
}

export function ambientActivityData(tasks = state.tasks) {
  const activeCount = tasks.filter(task => task.status === 'downloading' || task.status === 'retrying').length;
  const erroredCount = tasks.filter(task => task.status === 'error').length;
  const metrics = summarizeQueueMetrics(tasks);
  if (!activeCount && !erroredCount) return null;
  const parts = [];
  if (activeCount > 0) {
    parts.push(`${activeCount} active`);
    if (metrics.avgActiveSpeed > 0) parts.push(formatSpeed(metrics.avgActiveSpeed));
  }
  if (erroredCount > 0) parts.push(`${erroredCount} ${erroredCount === 1 ? 'error' : 'errors'}`);
  return {
    activeCount,
    erroredCount,
    text: parts.join(' · '),
    isErrorOnly: activeCount === 0 && erroredCount > 0
  };
}

export function filterQueueTasks(tasks = state.tasks, filter = state.queueFilter) {
  if (filter === 'active') return tasks.filter(task => task.status === 'downloading' || task.status === 'retrying' || task.status === 'queued');
  if (filter === 'paused') return tasks.filter(task => task.status === 'paused');
  if (filter === 'error') return tasks.filter(task => task.status === 'error');
  return tasks;
}

// ---- Queue state, in-place patching & live retry countdown ----
export function visibleQueueTasks(tasks = state.tasks) {
  const filtered = filterQueueTasks(tasks);
  const pages = Math.max(1, Math.ceil(filtered.length / queuePageSize));
  state.queuePage = Math.min(Math.max(0, state.queuePage), pages - 1);
  return filtered.slice(state.queuePage * queuePageSize, (state.queuePage + 1) * queuePageSize);
}

export function taskStructureKey(tasks) {
  tasks = tasks || [];
  const counts = {downloading: 0, retrying: 0, queued: 0, error: 0};
  const urls = new Set();
  const batch = [];
  for (const task of tasks) {
    if (task.status in counts) counts[task.status]++;
    if (task.status !== 'error' && task.url) urls.add(task.url);
    if (task.batchId && task.batchId === state.profileBatchId) batch.push([task.id, task.status]);
  }
  const visible = visibleQueueTasks(tasks).map(task => [
    task.id,
    task.status,
    task.phase,
    !!task.isFileDownloading,
    task.error,
    task.errorStatus,
    task.errorCode,
    !!task.needsSourceRefresh,
    task.pageUrl,
    task.retryError,
    task.fallbackReason,
    task.outputExtension,
    task.outputFormat,
    task.outputReady,
    task.fileName,
    task.nextRetryAt,
    task.retryCount
  ]);
  return JSON.stringify([
    tasks.length,
    state.queuePage,
    counts,
    visible,
    batch,
    state.detectedVideos.map(video => urls.has(video.videoUrl))
  ]);
}

let lastTaskStructureKey = '';
let lastTaskSnapshot = '';
let lastQueueTotalsMarkup = '';
const progressMarkup = new WeakMap();
let retryCountdownTimer = null;

export function getLastTaskStructureKey() {
  return lastTaskStructureKey;
}

export function hasActiveRetryCountdown(tasks = state.tasks, now = Date.now()) {
  return (tasks || []).some(task => task.status === 'retrying' && Number(task.retryAt) > now);
}

export function stopRetryTimer() {
  if (retryCountdownTimer !== null) {
    clearInterval(retryCountdownTimer);
    retryCountdownTimer = null;
  }
}

export function patchRetryingStatuses(now = Date.now()) {
  const hasRetrying = state.tasks.some(task => task.status === 'retrying');
  if (!hasRetrying) {
    stopRetryTimer();
    return;
  }
  if (state.activeTab === 'video') {
    const list = document.querySelector('.queue-items-list');
    if (list) {
      const cards = new Map([...list.querySelectorAll('[data-task-id]')].map(card => [card.dataset.taskId, card]));
      for (const task of visibleQueueTasks(state.tasks)) {
        if (task.status !== 'retrying') continue;
        const card = cards.get(String(task.id));
        const st = card?.querySelector('[data-role="status"]');
        const label = taskStatusLabel(task, now);
        if (st && st.textContent !== label) st.textContent = label;
      }
    }
  }
  if (!hasActiveRetryCountdown(state.tasks, now)) {
    stopRetryTimer();
  }
}

export function syncRetryTimer(now = Date.now()) {
  if (hasActiveRetryCountdown(state.tasks, now)) {
    if (retryCountdownTimer === null) {
      retryCountdownTimer = setInterval(() => patchRetryingStatuses(Date.now()), 1000);
    }
  } else {
    stopRetryTimer();
  }
}

export function markTasksRendered() {
  lastTaskStructureKey = taskStructureKey(state.tasks);
  syncRetryTimer();
}

export function seedRenderedProgressMarkup() {
  if (state.activeTab !== 'video') return;
  const list = document.querySelector('.queue-items-list');
  if (!list) return;
  const metrics = summarizeQueueMetrics(state.tasks);
  lastQueueTotalsMarkup = queueTotalsBarHtml(metrics);
  const cards = new Map([...list.querySelectorAll('[data-task-id]')].map(card => [card.dataset.taskId, card]));
  for (const task of visibleQueueTasks(state.tasks)) {
    const nums = cards.get(String(task.id))?.querySelector('[data-role="nums"]');
    if (nums) progressMarkup.set(nums, taskProgressNumsHtml(task, {fallbackSpeed: metrics.avgActiveSpeed}));
  }
}

export async function refreshFramesVideoMeta() {
  if (state.activeBrowserTabId == null) {
    state.framesVideoMeta = null;
    return null;
  }
  const tabId = state.activeBrowserTabId;
  const pageUrl = state.activePageUrl;
  try {
    const meta = await sendTabMessage(tabId, {command: 'get_video_playback_state'});
    if (state.activeBrowserTabId !== tabId || state.activePageUrl !== pageUrl) return null;
    state.framesVideoMeta = meta && typeof meta === 'object' ? meta : null;
    if (state.activeTab === 'frames') requestRender();
    return state.framesVideoMeta;
  } catch {
    return null;
  }
}

export function patchFramesProgressUi() {
  const framesTask = (state.tasks || []).find(t => t?.kind === 'frames' && (t.status === 'downloading' || t.status === 'retrying'))
    || (state.tasks || []).find(t => t?.kind === 'frames' && t.status === 'error')
    || null;
  const local = state.framesProgress || {};
  let percent = 0;
  let done = 0;
  let total = 0;
  let phase = 'idle';
  let statusText = '';
  let stateClass = 'is-idle';
  let indeterminate = false;

  if (framesTask && (framesTask.status === 'downloading' || framesTask.status === 'retrying')) {
    percent = Math.max(0, Math.min(100, Math.round(Number(framesTask.progress) || 0)));
    done = Math.max(0, Math.round(Number(framesTask.finishNum) || 0));
    total = Math.max(0, Math.round(Number(framesTask.targetSegment) || 0));
    phase = framesTask.phase || 'extracting';
    statusText = phase === 'loading' ? 'Loading video…' : phase === 'saving' ? 'Saving frames…' : 'Extracting frames…';
    stateClass = 'is-extracting';
    indeterminate = phase === 'loading' && percent === 0;
  } else if (state.framesBusy) {
    percent = Math.max(0, Math.min(100, Math.round(Number(local.percent) || 0)));
    done = Math.max(0, Math.round(Number(local.done) || 0));
    total = Math.max(0, Math.round(Number(local.total) || 0));
    phase = local.phase || 'loading';
    statusText = phase === 'loading' ? 'Loading video…' : phase === 'saving' ? 'Saving frames…' : 'Extracting frames…';
    stateClass = 'is-extracting';
    indeterminate = phase === 'loading' && percent === 0;
  } else if (framesTask && framesTask.status === 'error') {
    percent = Math.max(0, Math.min(100, Math.round(Number(framesTask.progress) || 0)));
    done = Math.max(0, Math.round(Number(framesTask.finishNum) || 0));
    total = Math.max(0, Math.round(Number(framesTask.targetSegment) || 0));
    phase = 'error';
    statusText = framesTask.error || state.framesStatus || 'Frame extraction failed';
    stateClass = 'is-error';
  } else if (local.phase === 'done') {
    percent = 100;
    done = Math.max(0, Math.round(Number(local.done || local.total) || 0));
    total = done;
    phase = 'done';
    statusText = state.framesStatus || (done ? `Saved ${done} frame${done === 1 ? '' : 's'}` : 'Extraction complete');
    stateClass = 'is-done';
  } else if (local.phase === 'error') {
    percent = 0;
    phase = 'error';
    statusText = state.framesStatus || 'Frame extraction failed';
    stateClass = 'is-error';
  }

  const tabBadge = document.querySelector('[data-tab="frames"] .tab-badge');
  if (tabBadge) {
    if (stateClass === 'is-extracting') {
      tabBadge.textContent = `${percent}%`;
      tabBadge.hidden = false;
    } else {
      tabBadge.hidden = true;
    }
  }

  if (state.activeTab !== 'frames') return;
  const section = document.querySelector('[data-role="frames-progress-section"]');
  if (!section) return;
  section.classList.remove('is-idle', 'is-extracting', 'is-done', 'is-error', 'is-indeterminate');
  section.classList.add(stateClass);
  if (indeterminate) section.classList.add('is-indeterminate');
  const label = section.querySelector('[data-role="frames-progress-label"]');
  if (label && statusText && label.textContent !== statusText) label.textContent = statusText;
  const countsEl = section.querySelector('[data-role="frames-progress-counts"]');
  if (countsEl && total > 0) {
    const text = `${done}/${total} frame${total === 1 ? '' : 's'}`;
    if (countsEl.textContent !== text) countsEl.textContent = text;
    countsEl.hidden = false;
  }
  const pctEl = section.querySelector('[data-role="frames-progress-percent"]');
  if (pctEl) {
    const pctText = `${percent}%`;
    if (pctEl.textContent !== pctText) pctEl.textContent = pctText;
  }
  const track = section.querySelector('[data-role="frames-progress-track"]');
  if (track) track.setAttribute('aria-valuenow', String(percent));
  const bar = section.querySelector('[data-role="frames-progress-bar"]');
  if (bar && bar.style.width !== `${percent}%`) bar.style.width = `${percent}%`;
}

export function applyTasks(tasks) {
  state.tasks = tasks || [];
  syncRetryTimer();
  patchFramesProgressUi();
  const key = taskStructureKey(state.tasks);
  const visible = visibleQueueTasks(state.tasks);
  const metrics = summarizeQueueMetrics(state.tasks);
  const totalsHtml = queueTotalsBarHtml(metrics);
  const snapshot = key + '|' + totalsHtml + '|' + JSON.stringify(visible) + '|' + visible.map(task => taskStatusLabel(task)).join('|');
  if (snapshot === lastTaskSnapshot) return;
  lastTaskSnapshot = snapshot;
  const list = document.querySelector('.queue-items-list');
  const ambientBtn = document.querySelector('#btn-ambient-queue');
  const ambient = ambientActivityData(state.tasks);
  if (ambientBtn) {
    if (!ambient) {
      ambientBtn.hidden = true;
    } else {
      ambientBtn.hidden = false;
      ambientBtn.classList.toggle('is-error', ambient.isErrorOnly);
      const label = ambientBtn.querySelector('[data-role="ambient-text"]');
      if (label && label.textContent !== ambient.text) label.textContent = ambient.text;
    }
  }
  if (state.activeTab !== 'video') {
    const badge = document.querySelector('[data-tab="video"] .tab-badge');
    if (badge) badge.textContent = state.tasks.length;
    updateBatchControls();
    return;
  }
  if (state.downloadView === 'detected' && key === lastTaskStructureKey && !list) {
    const count = document.querySelector('[data-role="queue-count"]');
    if (count) count.textContent = state.tasks.length;
    return;
  }
  if (key !== lastTaskStructureKey || !list) {
    lastTaskStructureKey = key;
    requestRender();
    return;
  }
  const totalsBar = document.querySelector('[data-role="queue-totals"]');
  if (totalsBar && totalsHtml !== lastQueueTotalsMarkup) {
    totalsBar.innerHTML = totalsHtml;
    totalsBar.hidden = !totalsHtml;
    lastQueueTotalsMarkup = totalsHtml;
  }
  const cards = new Map([...list.querySelectorAll('[data-task-id]')].map(card => [card.dataset.taskId, card]));
  for (const task of visible) {
    const card = cards.get(String(task.id));
    if (!card) {
      requestRender();
      return;
    }
    const progress = Math.max(0, Math.min(100, Math.round(task.progress || 0)));
    const bar = card.querySelector('[data-role="bar"]');
    if (bar && bar.style.width !== `${progress}%`) bar.style.width = `${progress}%`;
    const track = card.querySelector('[role="progressbar"]');
    if (track) track.setAttribute('aria-valuenow', String(progress));
    const nums = card.querySelector('[data-role="nums"]');
    if (nums) {
      const html = taskProgressNumsHtml(task, {fallbackSpeed: metrics.avgActiveSpeed});
      if (progressMarkup.get(nums) !== html) {
        nums.innerHTML = html;
        progressMarkup.set(nums, html);
      }
    }
    const st = card.querySelector('[data-role="status"]');
    const label = taskStatusLabel(task);
    if (st && st.textContent !== label) st.textContent = label;
  }
}
