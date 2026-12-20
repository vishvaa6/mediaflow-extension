import {normalizeQueueLimit,normalizePendingLimit} from './queue-limits.js';
import {videoKey,historyDedupeKey,mergeDuplicateRecords} from './video-details.js';
export const StorageType = {Local:'local',Sync:'sync',Managed:'managed',Session:'session'};
export function createStorage(key, defaults, options = {}) {
  const area = options.storageType || 'local';
  const serialize = options.serialization?.serialize || (value => value);
  const deserialize = options.serialization?.deserialize || (value => value);
  let snapshot = defaults, chain = Promise.resolve(), listeners = [], revision = 0;
  const publish = () => listeners.forEach(fn => fn());
  const get = async () => {
    const store = globalThis.chrome?.storage?.[area];
    if (!store) return structuredClone(defaults);
    return deserialize((await store.get([key]))[key]) ?? structuredClone(defaults);
  };
  if (globalThis.chrome?.storage?.[area]) {
    get().then(value => { if (!revision) { snapshot=value; publish(); } }).catch(console.error);
  }
  if (options.liveUpdate) globalThis.chrome?.storage?.[area]?.onChanged?.addListener(changes => {
    if (!changes[key]) return;
    revision++; snapshot=deserialize(changes[key].newValue) ?? structuredClone(defaults); publish();
  });
  return {
    get,getSnapshot:() => snapshot,
    subscribe(fn) { listeners.push(fn); return () => { listeners=listeners.filter(listener => listener!==fn); }; },
    set(value) {
      const run = async () => { const current=await get(); const next=typeof value==='function' ? await value(current) : value; await chrome.storage[area].set({[key]:serialize(next)}); revision++;snapshot=next;publish(); };
      const result=chain.then(run,run); chain=result.catch(() => {}); return result;
    }
  };
}
export const visitedStorage = createStorage('mediaflowVisitedVideos',{keys:[]},{storageType:'local',liveUpdate:true});

export const MAX_HISTORY_RECORDS = 10000;
export const MAX_HISTORY_THUMBNAILS = 4;
export const MAX_INLINE_DATA_URL_LENGTH = 2048;
export const VIDEO_OUTPUT_FORMATS = Object.freeze(['mp4', 'source', 'ts', 'webm', 'audio']);
export const IMAGE_OUTPUT_FORMATS = Object.freeze(['original', 'jpg', 'png', 'webp', 'avif', 'bmp']);
export const FILE_ORG_PRESETS = Object.freeze(['creator', 'platform-creator', 'platform-creator-type', 'date-creator', 'flat', 'custom']);

function sanitizeMediaUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^data:/i.test(trimmed)) {
    return trimmed.length <= MAX_INLINE_DATA_URL_LENGTH ? trimmed : '';
  }
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return '';
}

function sanitizeThumbnails(thumbnails) {
  if (!Array.isArray(thumbnails)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of thumbnails) {
    const clean = sanitizeMediaUrl(entry);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_HISTORY_THUMBNAILS) break;
  }
  return out;
}

function normalizeHistoryRecord(record) {
  if (!record || typeof record !== 'object' || !record.id) return null;
  const pageUrl = typeof record.pageUrl === 'string' ? record.pageUrl.trim() || undefined : undefined;
  const key = record.videoKey || (pageUrl ? videoKey(pageUrl) : '') || undefined;
  const completedAt = Number(record.completedAt) || Date.now();
  const updatedAt = Number(record.updatedAt) || completedAt;
  const normalized = {
    ...record,
    pageUrl,
    ...(key ? {videoKey: key} : {}),
    completedAt,
    updatedAt
  };
  if ('thumbnails' in normalized) {
    normalized.thumbnails = sanitizeThumbnails(normalized.thumbnails);
  }
  if ('thumbnail' in normalized) {
    normalized.thumbnail = sanitizeMediaUrl(normalized.thumbnail) || normalized.thumbnails?.[0] || '';
  }
  if ('poster' in normalized) {
    normalized.poster = sanitizeMediaUrl(normalized.poster);
  }
  if (typeof normalized.folder === 'string') {
    const cleanFolder = normalized.folder.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 60);
    if (cleanFolder) normalized.folder = cleanFolder;
    else delete normalized.folder;
  } else if ('folder' in normalized) {
    delete normalized.folder;
  }
  normalized.dedupeKey = historyDedupeKey(normalized);
  return normalized;
}

function recordTimestamp(record) {
  return Number(record?.updatedAt || record?.completedAt || 0);
}

function recordsEquivalent(a = [], b = []) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (!left || !right) return false;
    if (
      left.id !== right.id ||
      recordTimestamp(left) !== recordTimestamp(right) ||
      (left.fileName || '') !== (right.fileName || '') ||
      (left.dedupeKey || '') !== (right.dedupeKey || '')
    ) {
      return false;
    }
  }
  return true;
}

function buildDeletedMap(deletedEntries = []) {
  const deletedMap = new Map();
  for (const entry of Array.isArray(deletedEntries) ? deletedEntries : []) {
    if (typeof entry === 'string') {
      const id = entry.trim();
      if (id) deletedMap.set(id, 0);
      continue;
    }
    if (entry && typeof entry === 'object' && typeof entry.id === 'string') {
      const id = entry.id.trim();
      if (!id) continue;
      const deletedAt = Number(entry.deletedAt) || 0;
      if (!deletedMap.has(id)) {
        deletedMap.set(id, deletedAt);
      } else {
        const prev = deletedMap.get(id);
        deletedMap.set(id, (prev === 0 || deletedAt === 0) ? 0 : Math.max(prev, deletedAt));
      }
    }
  }
  return deletedMap;
}

function mergeHistoryLists(localRecords = [], remoteRecords = [], deletedEntries = []) {
  const deletedMap = buildDeletedMap(deletedEntries);
  const isDeleted = rec => {
    if (!deletedMap.has(rec.id)) return false;
    const deletedAt = deletedMap.get(rec.id);
    if (deletedAt === 0) return true;
    return deletedAt >= recordTimestamp(rec);
  };

  const byKey = new Map();
  const addRecordToMap = raw => {
    const rec = normalizeHistoryRecord(raw);
    if (!rec || isDeleted(rec)) return;
    const key = rec.dedupeKey || `id:${rec.id}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, rec);
      return;
    }
    byKey.set(key, normalizeHistoryRecord(mergeDuplicateRecords(existing, rec)) || rec);
  };

  for (const raw of Array.isArray(localRecords) ? localRecords : []) {
    addRecordToMap(raw);
  }
  for (const raw of Array.isArray(remoteRecords) ? remoteRecords : []) {
    addRecordToMap(raw);
  }
  return [...byKey.values()]
    .sort((a, b) => (Number(b.completedAt || b.updatedAt || 0) - Number(a.completedAt || a.updatedAt || 0)))
    .slice(0, MAX_HISTORY_RECORDS);
}

const history = createStorage('m3u8DownloadHistory',{records:[]},{storageType:'local',liveUpdate:true});
export const historyStorage = {...history,
  async addRecord(fileName,url,pageUrl,metadata = {}) {
    const now = Date.now();
    const cleanPageUrl = pageUrl?.trim() || undefined;
    const computedVideoKey = metadata.videoKey || (cleanPageUrl ? videoKey(cleanPageUrl) : '') || undefined;
    const record = normalizeHistoryRecord({
      id:metadata.taskId || `${now}-${Math.random().toString(36).slice(2,8)}`,fileName,url,pageUrl:cleanPageUrl,
      ...(computedVideoKey ? {videoKey:computedVideoKey} : {}),
      completedAt:metadata.completedAt || now,updatedAt:metadata.updatedAt || now,
      title:metadata.title || fileName,creator:metadata.creator || '',quality:metadata.quality,format:metadata.format,
      thumbnail:metadata.thumbnail || '',thumbnails:metadata.thumbnails || [],
      ...(metadata.poster !== undefined ? {poster:metadata.poster} : {}),
      ...(metadata.folder !== undefined ? {folder:metadata.folder} : {}),
      bytes:metadata.bytes,downloadId:metadata.downloadId,batchId:metadata.batchId
    });
    let savedRecord = record;
    await history.set(current => {
      const existingList = Array.isArray(current?.records) ? current.records : [];
      const key = record.dedupeKey || historyDedupeKey(record);
      const match = existingList.find(old =>
        old && (old.id === record.id || (key && (old.dedupeKey || historyDedupeKey(old)) === key))
      );
      if (match) {
        const normalizedMatch = normalizeHistoryRecord(match) || match;
        const candidate = {...record, id: match.id};
        savedRecord = normalizeHistoryRecord(mergeDuplicateRecords(normalizedMatch, candidate)) || candidate;
        return {
          records: [
            savedRecord,
            ...existingList.filter(old =>
              old && old.id !== match.id && old.id !== record.id &&
              (!key || (old.dedupeKey || historyDedupeKey(old)) !== key)
            )
          ].slice(0, MAX_HISTORY_RECORDS)
        };
      }
      savedRecord = record;
      return {
        records: [record, ...existingList.filter(old => old && old.id !== record.id)].slice(0, MAX_HISTORY_RECORDS)
      };
    });
    return savedRecord;
  },
  async removeRecord(id) { await history.set(current => ({records:(current.records || []).filter(record => record.id!==id)})); },
  async clearAll() { await history.set({records:[]}); },
  async replaceRecords(records = []) {
    const normalized = (Array.isArray(records) ? records : []).map(normalizeHistoryRecord).filter(Boolean)
      .sort((a, b) => (Number(b.completedAt || b.updatedAt || 0) - Number(a.completedAt || a.updatedAt || 0)))
      .slice(0, MAX_HISTORY_RECORDS);
    await history.set({records:normalized});
    return normalized;
  },
  async mergeRecords(remoteRecords = [], deletedIds = []) {
    const current = await history.get();
    const currentRecords = Array.isArray(current?.records) ? current.records : [];
    const initialMerged = mergeHistoryLists(currentRecords, remoteRecords, deletedIds);
    if (recordsEquivalent(currentRecords, initialMerged)) {
      return currentRecords;
    }
    let merged = initialMerged;
    await history.set(latest => {
      merged = mergeHistoryLists(latest?.records || [], remoteRecords, deletedIds);
      return {records:merged};
    });
    return merged;
  }
};
const queue=createStorage('downloadQueueState',{tasks:[]},{storageType:'local',liveUpdate:true});
export const queueStorage={...queue,
  async enqueue(value) {
    const id=`${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
    const url=String(value.url || '').trim(),raw=String(value.format || '').toLowerCase().trim();
    const hls=raw==='hls'||raw==='m3u8'||/\.m3u8(?:[?#]|$)|\/hls\//i.test(url);
    const img=raw==='jpeg'?'jpg':(raw==='jpg'||raw==='webp'||raw==='png'?raw:'');
    const format=!url && value.pageUrl?'pending':hls?'m3u8':img?img:raw==='webm'?'webm':'mp4';
    const totalBytes=Math.round(Number(value.totalBytes) || 0);
    const task={id,url,format,fileName:value.fileName || '',quality:value.quality,pageUrl:value.pageUrl,headers:value.headers,
      title:value.title || value.fileName || '',thumbnail:value.thumbnail || '',thumbnails:value.thumbnails || [],creator:value.creator || '',
      batchId:value.batchId,batchProfileKey:value.batchProfileKey,outputFormat:img?'source':(value.outputFormat==='mp4'?'mp4':'source'),
      ...(totalBytes > 0 ? {totalBytes} : {}),
      ...(typeof value.totalBytesEstimated === 'boolean' ? {totalBytesEstimated:value.totalBytesEstimated} : {}),
      status:'queued',phase:'queued',retryCount:0,createdAt:Date.now(),progress:0,finishNum:0,targetSegment:hls?0:1,errorNum:0,
      opfsCacheFileName:`vd-ext-${id.replace(/[^a-zA-Z0-9_-]/g,'_')}.${hls?'ts':format}`};
    await queue.set(current => ({tasks:[...current.tasks,task]}));return id;
  },
  async updateTask(id,patch) { await queue.set(current => ({tasks:current.tasks.map(task => task.id===id ? {...task,...patch} : task)})); },
  async removeTask(id) { await queue.set(current => ({tasks:current.tasks.filter(task => task.id!==id)})); },
  async clearQueued() { await queue.set(current => ({tasks:current.tasks.filter(task => task.status!=='queued')})); },
  async clearErrors() { await queue.set(current => ({tasks:current.tasks.filter(task => task.status!=='error')})); }
};
export function sanitizeSubdir(value) {
  const clean=String(value || '').replace(/\\/g,'/').replace(/[\x00-\x1f\x7f:*?"<>|]/g,'').split('/').map(part => part.trim()).filter(part => part && part!=='.' && part!=='..').join('/');
  if(clean.length<=200)return clean;const truncated=clean.slice(0,200),last=truncated.lastIndexOf('/');return last>0?truncated.slice(0,last):truncated;
}
export const withSubdir=(name,subdir) => sanitizeSubdir(subdir) ? `${sanitizeSubdir(subdir)}/${name}` : name;
export const normalizeTheme = value => (value === 'light' || value === 'system' ? value : 'dark');
export function validateHistorySyncUrl(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  if (/^mongodb(?:\+srv)?:\/\//i.test(raw)) {
    throw Error('Browser extensions cannot connect directly to mongodb:// or mongodb+srv:// URIs. Use a Firebase Realtime Database https:// URL directly (no script needed), or run server/history-server.mjs with MONGODB_URI and enter its http:// or https:// URL.');
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw Error('Enter a valid http:// or https:// database or sync server URL (e.g. https://your-project-default-rtdb.firebaseio.com or http://127.0.0.1:4789).');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Error('History sync server URL must use http:// or https://.');
  }
  const normalized = parsed.href.replace(/\/+$/, '');
  return /(?:^|\.)(?:firebaseio\.com|firebasedatabase\.app)$/i.test(parsed.hostname)
    ? normalized.replace(/\/\.json$/i, '')
    : normalized;
}

function normalizeImageOutputFormat(value) {
  const raw = String(value || '').trim().toLowerCase();
  const mapped = raw === 'jpeg' ? 'jpg' : raw;
  return IMAGE_OUTPUT_FORMATS.includes(mapped) ? mapped : 'original';
}

function normalizeImageQuality(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0.92;
  return Math.round(Math.min(1, Math.max(0.6, num)) * 100) / 100;
}

function sanitizeOrgTemplate(value) {
  const raw = String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/^[a-zA-Z]:/, '')
    .replace(/[<>:"|?*\x00-\x1f\x7f]/g, '')
    .split('/')
    .map(part => part.trim())
    .filter(part => part && part !== '.' && part !== '..')
    .join('/');
  return raw || '{creator}/{title}';
}

const defaults={downloadSubdir:'',useChannelFolder:true,maxConcurrentTasks:6,maxPendingTasks:0,showThumbnails:true,outputFormat:'mp4',imageOutputFormat:'original',imageQuality:0.92,fileOrgPreset:'creator',fileOrgTemplate:'{creator}/{title}',theme:'dark',autoResumePaused:false,historySyncEnabled:false,historySyncUrl:'',historySyncToken:''};
const settings=createStorage('download-settings',defaults,{storageType:'local',liveUpdate:true});
export const settingsStorage={...settings,
  async setDownloadSubdir(value) { const next=sanitizeSubdir(value);await settings.set(old => ({...defaults,...old,downloadSubdir:next}));return next; },
  async setUseChannelFolder(value) { const next=!!value;await settings.set(old => ({...defaults,...old,useChannelFolder:next}));return next; },
  async setMaxConcurrentTasks(value) { const next=normalizeQueueLimit(value);await settings.set(old => ({...defaults,...old,maxConcurrentTasks:next}));return next; },
  async getMaxConcurrentTasks() { return normalizeQueueLimit((await settings.get()).maxConcurrentTasks); },
  async setMaxPendingTasks(value) { const next=normalizePendingLimit(value);await settings.set(old => ({...defaults,...old,maxPendingTasks:next}));return next; },
  async setOutputFormat(value) {
    const raw = String(value || '').trim().toLowerCase();
    const next = VIDEO_OUTPUT_FORMATS.includes(raw) ? raw : 'mp4';
    await settings.set(old => ({...defaults,...old,outputFormat:next}));
    return next;
  },
  async setImageOutputFormat(value) {
    const next = normalizeImageOutputFormat(value);
    await settings.set(old => ({...defaults,...old,imageOutputFormat:next}));
    return next;
  },
  async setImageQuality(value) {
    const next = normalizeImageQuality(value);
    await settings.set(old => ({...defaults,...old,imageQuality:next}));
    return next;
  },
  async setFileOrgConfig({preset, template} = {}) {
    let saved = null;
    await settings.set(old => {
      const merged = {...defaults, ...old};
      const rawPreset = preset === undefined ? merged.fileOrgPreset : String(preset || '').trim().toLowerCase();
      const nextPreset = FILE_ORG_PRESETS.includes(rawPreset) ? rawPreset : 'creator';
      const nextTemplate = template === undefined ? sanitizeOrgTemplate(merged.fileOrgTemplate) : sanitizeOrgTemplate(template);
      saved = {fileOrgPreset: nextPreset, fileOrgTemplate: nextTemplate};
      return {...merged, ...saved};
    });
    return saved;
  },
  async setShowThumbnails(value) { const next=!!value;await settings.set(old => ({...defaults,...old,showThumbnails:next}));return next; },
  async setTheme(value) { const next=normalizeTheme(value);await settings.set(old => ({...defaults,...old,theme:next}));return next; },
  async setAutoResumePaused(value) { const next=!!value;await settings.set(old => ({...defaults,...old,autoResumePaused:next}));return next; },
  async setHistorySyncConfig({enabled, url, token} = {}) {
    let saved = null;
    await settings.set(old => {
      const merged = {...defaults, ...old};
      const nextEnabled = enabled === undefined ? !!merged.historySyncEnabled : !!enabled;
      const nextUrl = url === undefined ? validateHistorySyncUrl(merged.historySyncUrl) : validateHistorySyncUrl(url);
      const nextToken = token === undefined ? String(merged.historySyncToken || '').trim() : String(token ?? '').trim();
      saved = {historySyncEnabled: nextEnabled, historySyncUrl: nextUrl, historySyncToken: nextToken};
      return {...merged, ...saved};
    });
    return saved;
  }
};

export const historyFoldersStorage = createStorage(
  'mediaflowHistoryFolders',
  {folders: []},
  {storageType:'local',liveUpdate:true}
);
export const SYNC_INTERVAL_OPTIONS = [1, 5, 15, 30, 60];
export function normalizeSyncInterval(value) {
  const num = Number(value);
  return SYNC_INTERVAL_OPTIONS.includes(num) ? num : 5;
}

export function maskHistorySyncUrl(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  const proto = parsed.protocol;
  const host = parsed.hostname.toLowerCase();
  if (/(?:^|\.)firebaseio\.com$/i.test(host)) {
    return `${proto}//••••••.firebaseio.com${parsed.port ? `:${parsed.port}` : ''}`;
  }
  if (/(?:^|\.)firebasedatabase\.app$/i.test(host)) {
    return `${proto}//••••••.firebasedatabase.app${parsed.port ? `:${parsed.port}` : ''}`;
  }
  if (parsed.port) {
    return `${proto}//••••••:${parsed.port}`;
  }
  const labels = host.split('.').filter(Boolean);
  const tld = labels.length >= 2 && !/^\d+$/.test(labels[labels.length - 1]) ? labels[labels.length - 1] : '';
  return tld && /^[a-z0-9-]+$/i.test(tld)
    ? `${proto}//••••••.${tld}`
    : `${proto}//••••••`;
}

export function redactSyncSecrets(message, {url = '', token = ''} = {}) {
  let out = String(message ?? '');
  if (!out) return '';

  const literalSecrets = new Set();
  const rawUrl = String(url ?? '').trim();
  if (rawUrl) {
    literalSecrets.add(rawUrl);
    literalSecrets.add(rawUrl.replace(/\/+$/, ''));
    try {
      const parsed = new URL(rawUrl);
      literalSecrets.add(parsed.href);
      if (parsed.pathname && parsed.pathname !== '/') {
        literalSecrets.add(`${parsed.origin}${parsed.pathname}`);
      }
    } catch {}
  }
  const rawToken = String(token ?? '').trim();
  if (rawToken.length >= 3) {
    literalSecrets.add(rawToken);
    literalSecrets.add(encodeURIComponent(rawToken));
  }

  const ordered = [...literalSecrets].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    out = out.split(secret).join('[redacted]');
  }

  out = out.replace(/mongodb(?:\+srv)?:\/\/[^\s'"]+/gi, '[redacted]');
  out = out.replace(/https?:\/\/[^\s'"]*(?:firebaseio\.com|firebasedatabase\.app)[^\s'"]*/gi, '[redacted]');
  out = out.replace(/([?&](?:auth|token|key|secret|api_key)=)[^&\s'"#]*/gi, '$1[redacted]');
  return out;
}

const DEFAULT_HISTORY_SYNC_CONFIG = {
  enabled: false,
  url: '',
  token: '',
  syncIntervalMinutes: 5,
  profileInstanceId: '',
  updatedAt: 0
};
export const historySyncConfigStorage = createStorage(
  'mediaflowHistorySyncConfig',
  DEFAULT_HISTORY_SYNC_CONFIG,
  {storageType:'local',liveUpdate:true}
);

export async function migrateLegacyHistorySyncConfig(
  settingsStorageRef = settingsStorage,
  configStorageRef = historySyncConfigStorage
) {
  const currentConfig = {...DEFAULT_HISTORY_SYNC_CONFIG, ...((await configStorageRef?.get?.()) || {})};
  if (String(currentConfig.url || '').trim()) {
    return {migrated: false, config: currentConfig};
  }
  const legacy = (await settingsStorageRef?.get?.()) || {};
  const rawLegacyUrl = String(legacy.historySyncUrl || '').trim();
  if (!rawLegacyUrl) {
    return {migrated: false, config: currentConfig};
  }
  let validatedUrl = '';
  try {
    validatedUrl = validateHistorySyncUrl(rawLegacyUrl);
  } catch {
    return {migrated: false, config: currentConfig};
  }
  if (!validatedUrl) {
    return {migrated: false, config: currentConfig};
  }
  const profileInstanceId = (typeof currentConfig.profileInstanceId === 'string' && currentConfig.profileInstanceId.trim())
    ? currentConfig.profileInstanceId.trim()
    : (globalThis.crypto?.randomUUID?.() || `mf-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  const nextConfig = {
    enabled: Boolean(legacy.historySyncEnabled),
    url: validatedUrl,
    token: String(legacy.historySyncToken || '').trim(),
    syncIntervalMinutes: normalizeSyncInterval(currentConfig.syncIntervalMinutes),
    profileInstanceId,
    updatedAt: Date.now()
  };
  await configStorageRef.set(nextConfig);
  const verified = await configStorageRef.get();
  if (verified?.url === validatedUrl && typeof settingsStorageRef?.set === 'function') {
    await settingsStorageRef.set(old => ({
      ...defaults,
      ...(old || {}),
      historySyncUrl: '',
      historySyncToken: ''
    }));
  }
  return {migrated: true, config: verified || nextConfig};
}

export const historySyncStateStorage = createStorage(
  'mediaflowHistorySyncState',
  {lastSyncedAt:0,lastError:'',backend:'',lastPulledCount:0,lastPushedCount:0,dedupedCount:0,nextSyncAt:0,pendingUpserts:[],pendingDeletes:[],pendingClearAt:0},
  {storageType:'local',liveUpdate:true}
);
export const getUseChannelFolder=value => value?.useChannelFolder!==false;
export const getDownloadSubdir=async () => sanitizeSubdir((await settingsStorage.get()).downloadSubdir);
