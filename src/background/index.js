import {installQueueManager} from './queue-manager.js';
import {installOverlayAction} from './overlay-launch.js';
import {
  queueStorage,
  historyStorage,
  historyFoldersStorage,
  settingsStorage,
  historySyncConfigStorage,
  historySyncStateStorage,
  withSubdir
} from './storage.js';
import {buildOrganizedPath, resolveOrgTemplate} from '../core/file-organizer.js';
import {installVisitedTracker} from './visited-index.js';
import {installHistorySync} from './history-sync.js';
import {createBlobFilenameAssigner} from '../core/utils/blob-filename.js';
import {syncDynamicMainScripts} from './dynamic-scripts.js';

const INVALID_FILENAME_CHARS = '<>:"/\\|?*';
const MAX_FILENAME_SEGMENT = 200;

function sanitizeFilenameChars(value) {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 31 || code === 127 || INVALID_FILENAME_CHARS.includes(value[i])) out += '_';
    else out += value[i];
  }
  return out;
}

function sanitizeFilenameSegment(value, maxLength) {
  let cleaned = sanitizeFilenameChars((value || '').trim()).replace(/\s+/g, ' ').trim();
  while (cleaned.length > 0 && (cleaned.endsWith('.') || cleaned.endsWith(' '))) {
    cleaned = cleaned.slice(0, -1).trim();
  }
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'video';
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

function sanitizePathPart(value, maxLength) {
  const cleaned = sanitizeFilenameSegment(value, maxLength);
  return !cleaned || cleaned === '.' || cleaned === '..' ? '' : cleaned;
}

let cachedOrgSettings = {fileOrgPreset: 'creator', fileOrgTemplate: '{creator}/{title}', useChannelFolder: true};
settingsStorage.get?.().then(s => { if (s) cachedOrgSettings = s; }).catch(() => {});
settingsStorage.subscribe?.(() => {
  const snap = settingsStorage.getSnapshot?.();
  if (snap) cachedOrgSettings = snap;
});

function formatFilename(fileName, extension, meta) {
  const cleanExt = String(extension || 'mp4').replace(/^\./, '').toLowerCase();
  const suffix = `.${cleanExt}`;
  if (meta && typeof meta === 'object') {
    const preset = cachedOrgSettings?.fileOrgPreset || 'creator';
    const customTpl = cachedOrgSettings?.fileOrgTemplate || '{creator}/{title}';
    const isDefaultCreator = preset === 'creator' || (preset === 'custom' && customTpl.trim() === '{creator}/{title}');
    if (!isDefaultCreator) {
      const tpl = resolveOrgTemplate(preset, customTpl);
      const organized = buildOrganizedPath(
        tpl,
        {...meta, title: meta.title || fileName, format: cleanExt},
        {useChannelFolder: cachedOrgSettings?.useChannelFolder !== false}
      );
      return formatFilename(organized, cleanExt);
    }
  }
  let raw = String(fileName || '').trim().replace(/\\/g, '/');
  if (raw.toLowerCase().endsWith(suffix)) raw = raw.slice(0, -suffix.length);
  const parts = raw.split('/').map(part => part.trim()).filter(Boolean);
  if (!parts.length) return `video${suffix}`;
  const maxBase = Math.max(1, MAX_FILENAME_SEGMENT - suffix.length);
  const leaf = `${sanitizeFilenameSegment(parts[parts.length - 1], maxBase)}${suffix}`;
  const dirs = parts.slice(0, -1).map(part => sanitizePathPart(part, maxBase)).filter(Boolean);
  return dirs.length ? `${dirs.join('/')}/${leaf}` : leaf;
}

installOverlayAction();

const blobFilenames = createBlobFilenameAssigner({
  downloadsApi: globalThis.chrome?.downloads,
  runtimeId: globalThis.chrome?.runtime?.id
});

const visitedTracker = installVisitedTracker();
const historySync = installHistorySync({
  historyStorage,
  settingsStorage,
  syncConfigStorage: historySyncConfigStorage,
  syncStateStorage: historySyncStateStorage
});

globalThis.chrome?.runtime?.onInstalled?.addListener?.(() => {
  historySync.onLifecycleStart?.().catch?.(() => {});
  syncDynamicMainScripts().catch(() => {});
});
globalThis.chrome?.runtime?.onStartup?.addListener?.(() => {
  historySync.onLifecycleStart?.().catch?.(() => {});
  syncDynamicMainScripts().catch(() => {});
});

installQueueManager({
  queueStorage,
  historyStorage,
  historyFoldersStorage,
  settingsStorage,
  visitedTracker,
  historySync,
  registerBlob: blobFilenames.registerBlob,
  bindBlob: blobFilenames.bindBlob,
  clearBlob: blobFilenames.clearBlob,
  formatFilename,
  withSubdir
});
