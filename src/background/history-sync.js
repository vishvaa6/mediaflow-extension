import {
  historySyncStateStorage,
  historySyncConfigStorage,
  migrateLegacyHistorySyncConfig,
  validateHistorySyncUrl,
  normalizeSyncInterval,
  maskHistorySyncUrl,
  redactSyncSecrets
} from './storage.js';
import {createHistoryProvider, isFirebaseRtdbUrl} from './history-providers.js';
import {historyDedupeKey, mergeDuplicateRecords} from '../core/video-keys.js';

export const SYNC_ALARM_NAME = 'mediaflow-history-sync';
export const MAX_PENDING_SYNC_ITEMS = 2000;
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_SYNC_INTERVAL_MINUTES = 5;

const DEFAULT_SYNC_CONFIG = {
  enabled: false,
  url: '',
  token: '',
  syncIntervalMinutes: DEFAULT_SYNC_INTERVAL_MINUTES,
  profileInstanceId: '',
  updatedAt: 0
};

const DEFAULT_SYNC_STATE = {
  lastSyncedAt: 0,
  lastError: '',
  backend: '',
  lastPulledCount: 0,
  lastPushedCount: 0,
  dedupedCount: 0,
  nextSyncAt: 0,
  pendingUpserts: [],
  pendingDeletes: [],
  pendingClearAt: 0
};

function mergePendingUpsert(list = [], record) {
  const key = record.dedupeKey || historyDedupeKey(record);
  return [
    record,
    ...(Array.isArray(list) ? list : []).filter(item => {
      if (!item || item.id === record.id) return false;
      if (key && (item.dedupeKey || historyDedupeKey(item)) === key) return false;
      return true;
    })
  ].slice(0, MAX_PENDING_SYNC_ITEMS);
}

function mergePendingDelete(list = [], id) {
  const filtered = (Array.isArray(list) ? list : []).filter(itemId => itemId && itemId !== id);
  filtered.push(id);
  return filtered.length > MAX_PENDING_SYNC_ITEMS
    ? filtered.slice(-MAX_PENDING_SYNC_ITEMS)
    : filtered;
}

function recordTimestamp(record) {
  return Number(record?.updatedAt || record?.completedAt || 0);
}

function recordMetadataDiffers(next, prev) {
  if (!next || !prev) return true;
  for (const field of ['thumbnail', 'creator', 'title', 'quality', 'fileName', 'pageUrl', 'videoKey', 'poster']) {
    if (String(next[field] ?? '').trim() !== String(prev[field] ?? '').trim()) return true;
  }
  if ((Number(next.bytes) || 0) !== (Number(prev.bytes) || 0)) return true;
  const nextDl = next.downloadId ?? '';
  const prevDl = prev.downloadId ?? '';
  if (String(nextDl) !== String(prevDl)) return true;
  const nextThumbs = Array.isArray(next.thumbnails) ? next.thumbnails : [];
  const prevThumbs = Array.isArray(prev.thumbnails) ? prev.thumbnails : [];
  if (nextThumbs.length !== prevThumbs.length) return true;
  for (let i = 0; i < nextThumbs.length; i++) {
    if (nextThumbs[i] !== prevThumbs[i]) return true;
  }
  return false;
}

function generateProfileInstanceId() {
  return globalThis.crypto?.randomUUID?.() ||
    `mf-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function installHistorySync({
  historyStorage,
  settingsStorage,
  syncConfigStorage = historySyncConfigStorage,
  syncStateStorage = historySyncStateStorage,
  alarmsApi = globalThis.chrome?.alarms,
  fetchImpl
} = {}) {
  let opChain = Promise.resolve();

  const enqueue = fn => {
    const next = opChain.then(fn, fn);
    opChain = next.catch(() => {});
    return next;
  };

  async function requestJson(baseUrl, path, {method = 'GET', token = '', body, timeoutMs = DEFAULT_TIMEOUT_MS, skipAuthHeader = false} = {}) {
    const doFetch = fetchImpl || globalThis.fetch;
    if (typeof doFetch !== 'function') throw Error('Fetch API unavailable');

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    timer?.unref?.();

    const headers = {};
    const cleanToken = String(token || '').trim();
    if (!skipAuthHeader && cleanToken) headers.Authorization = `Bearer ${cleanToken}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    try {
      const response = await doFetch(`${baseUrl}${path}`, {
        method,
        headers,
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        ...(body !== undefined ? {body: JSON.stringify(body)} : {}),
        ...(controller ? {signal: controller.signal} : {})
      });
      const text = await response.text();
      let data = {};
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          if (!response.ok) throw Error(`HTTP ${response.status}`);
          throw Error('Invalid JSON response from sync server');
        }
      }
      if (!response.ok || data?.ok === false) {
        throw Error(data?.error || `HTTP ${response.status}`);
      }
      return data;
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw Error(`Connection timed out after ${Math.round(timeoutMs / 1000)}s.`);
      }
      throw error;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  async function updateSyncState(updater) {
    if (!syncStateStorage) return {...DEFAULT_SYNC_STATE};
    let nextState = {...DEFAULT_SYNC_STATE};
    await syncStateStorage.set(old => {
      const base = {...DEFAULT_SYNC_STATE, ...(old || {})};
      nextState = typeof updater === 'function' ? updater(base) : {...base, ...updater};
      if (Array.isArray(nextState.pendingUpserts) && nextState.pendingUpserts.length > MAX_PENDING_SYNC_ITEMS) {
        nextState = {...nextState, pendingUpserts: nextState.pendingUpserts.slice(0, MAX_PENDING_SYNC_ITEMS)};
      }
      if (Array.isArray(nextState.pendingDeletes) && nextState.pendingDeletes.length > MAX_PENDING_SYNC_ITEMS) {
        nextState = {...nextState, pendingDeletes: nextState.pendingDeletes.slice(-MAX_PENDING_SYNC_ITEMS)};
      }
      return nextState;
    });
    return nextState;
  }

  async function resolveRawConfig() {
    const dedicated = {...DEFAULT_SYNC_CONFIG, ...((await syncConfigStorage?.get?.()) || {})};
    if (String(dedicated.url || '').trim()) {
      return {
        enabled: Boolean(dedicated.enabled),
        url: String(dedicated.url || '').trim(),
        token: String(dedicated.token || '').trim(),
        syncIntervalMinutes: normalizeSyncInterval(dedicated.syncIntervalMinutes),
        profileInstanceId: String(dedicated.profileInstanceId || '').trim(),
        source: 'dedicated'
      };
    }
    const legacy = (await settingsStorage?.get?.()) || {};
    if (String(legacy.historySyncUrl || '').trim()) {
      return {
        enabled: Boolean(legacy.historySyncEnabled),
        url: String(legacy.historySyncUrl || '').trim(),
        token: String(legacy.historySyncToken || '').trim(),
        syncIntervalMinutes: normalizeSyncInterval(dedicated.syncIntervalMinutes),
        profileInstanceId: String(dedicated.profileInstanceId || '').trim(),
        source: 'legacy'
      };
    }
    return {
      enabled: Boolean(dedicated.enabled),
      url: '',
      token: '',
      syncIntervalMinutes: normalizeSyncInterval(dedicated.syncIntervalMinutes),
      profileInstanceId: String(dedicated.profileInstanceId || '').trim(),
      source: 'dedicated'
    };
  }

  async function getActiveConfig() {
    const raw = await resolveRawConfig();
    if (!raw.enabled || !raw.url) {
      return {
        enabled: false,
        url: '',
        token: '',
        syncIntervalMinutes: raw.syncIntervalMinutes,
        profileInstanceId: raw.profileInstanceId
      };
    }
    const url = validateHistorySyncUrl(raw.url);
    if (!url) {
      return {
        enabled: false,
        url: '',
        token: '',
        syncIntervalMinutes: raw.syncIntervalMinutes,
        profileInstanceId: raw.profileInstanceId
      };
    }
    return {
      enabled: true,
      url,
      token: raw.token,
      syncIntervalMinutes: raw.syncIntervalMinutes,
      profileInstanceId: raw.profileInstanceId
    };
  }

  async function getPublicStatus() {
    const raw = await resolveRawConfig();
    let validatedUrl = '';
    if (raw.url) {
      try {
        validatedUrl = validateHistorySyncUrl(raw.url);
      } catch {
        validatedUrl = raw.url;
      }
    }
    const configured = Boolean(validatedUrl);
    const backendHint = configured ? (isFirebaseRtdbUrl(validatedUrl) ? 'firebase' : 'http') : '';
    return {
      enabled: Boolean(raw.enabled && configured),
      configured,
      hasToken: Boolean(raw.token),
      backendHint,
      maskedUrl: validatedUrl ? maskHistorySyncUrl(validatedUrl) : '',
      syncIntervalMinutes: normalizeSyncInterval(raw.syncIntervalMinutes)
    };
  }

  async function getRedactedSyncState() {
    const raw = await resolveRawConfig();
    const state = {...DEFAULT_SYNC_STATE, ...((await syncStateStorage?.get?.()) || {})};
    return {
      ...state,
      lastError: redactSyncSecrets(state.lastError || '', {url: raw.url, token: raw.token})
    };
  }

  function redactError(error, ctx = {}) {
    return redactSyncSecrets(error?.message || String(error || 'History sync failed'), ctx);
  }

  async function saveConfig({
    enabled,
    url,
    token,
    syncIntervalMinutes,
    keepExistingUrl = true,
    keepExistingToken = true
  } = {}) {
    const current = await resolveRawConfig();
    const trimmedUrl = url === undefined ? '' : String(url ?? '').trim();
    const trimmedToken = token === undefined ? '' : String(token ?? '').trim();

    let nextUrl = '';
    if (trimmedUrl) {
      try {
        nextUrl = validateHistorySyncUrl(trimmedUrl);
      } catch (error) {
        throw Error(redactError(error, {url: trimmedUrl, token: trimmedToken}));
      }
    } else if (keepExistingUrl && current.url) {
      try {
        nextUrl = validateHistorySyncUrl(current.url);
      } catch (error) {
        throw Error(redactError(error, {url: current.url, token: current.token}));
      }
    }

    const nextToken = trimmedToken
      ? trimmedToken
      : (keepExistingToken ? current.token : '');

    const nextEnabled = enabled === undefined ? current.enabled : Boolean(enabled);
    if (nextEnabled && !nextUrl) {
      throw Error('Enter a history sync server URL.');
    }

    const nextInterval = syncIntervalMinutes === undefined
      ? current.syncIntervalMinutes
      : normalizeSyncInterval(syncIntervalMinutes);
    const profileInstanceId = current.profileInstanceId || generateProfileInstanceId();

    const saved = {
      enabled: nextEnabled,
      url: nextUrl,
      token: nextToken,
      syncIntervalMinutes: nextInterval,
      profileInstanceId,
      updatedAt: Date.now()
    };

    if (syncConfigStorage?.set) {
      await syncConfigStorage.set(saved);
    } else if (settingsStorage?.setHistorySyncConfig) {
      await settingsStorage.setHistorySyncConfig({
        enabled: nextEnabled,
        url: nextUrl,
        token: nextToken
      });
    }

    await ensureAlarm();
    if (nextEnabled && nextUrl) {
      await syncNow().catch(() => {});
    }

    return {
      status: await getPublicStatus(),
      syncState: await getRedactedSyncState()
    };
  }

  async function clearConfig() {
    if (syncConfigStorage?.set) {
      await syncConfigStorage.set(old => ({
        ...DEFAULT_SYNC_CONFIG,
        profileInstanceId: old?.profileInstanceId || '',
        enabled: false,
        url: '',
        token: '',
        updatedAt: Date.now()
      }));
    }
    if (settingsStorage?.setHistorySyncConfig) {
      await settingsStorage.setHistorySyncConfig({
        enabled: false,
        url: '',
        token: ''
      }).catch(() => {});
    }
    try {
      await alarmsApi?.clear?.(SYNC_ALARM_NAME);
    } catch {}
    await updateSyncState(s => ({
      ...s,
      lastError: '',
      nextSyncAt: 0
    }));
    return {
      status: await getPublicStatus(),
      syncState: await getRedactedSyncState()
    };
  }

  async function testConnection({url, token} = {}) {
    const current = await resolveRawConfig();
    const rawUrlInput = url === undefined ? '' : String(url ?? '').trim();
    const rawTokenInput = token === undefined ? '' : String(token ?? '').trim();

    const usingStoredUrl = !rawUrlInput && Boolean(current.url);
    const candidateUrl = rawUrlInput || current.url || '';

    let baseUrl = '';
    try {
      baseUrl = validateHistorySyncUrl(candidateUrl);
    } catch (error) {
      return {
        ok: false,
        backend: '',
        count: 0,
        error: redactError(error, {url: candidateUrl, token: rawTokenInput || current.token})
      };
    }
    if (!baseUrl) {
      return {ok: false, backend: '', count: 0, error: 'Enter a history sync server URL.'};
    }

    let currentNormalized = '';
    if (current.url) {
      try { currentNormalized = validateHistorySyncUrl(current.url); } catch {}
    }
    const sameAsStored = usingStoredUrl || (currentNormalized && baseUrl === currentNormalized);
    const effectiveToken = rawTokenInput || (sameAsStored ? current.token : '');

    try {
      const provider = createHistoryProvider({url: baseUrl, token: effectiveToken, requestJson});
      const data = await provider.health();
      return {
        ok: true,
        backend: String(data.backend || 'http'),
        count: Number(data.count) || 0,
        error: ''
      };
    } catch (error) {
      return {
        ok: false,
        backend: '',
        count: 0,
        error: redactError(error, {url: baseUrl, token: effectiveToken})
      };
    }
  }

  function pushRecord(record) {
    if (!record || !record.id) return Promise.resolve({ok: false, skipped: true});
    return enqueue(async () => {
      let config;
      try {
        config = await getActiveConfig();
      } catch (error) {
        const message = redactError(error);
        await updateSyncState(s => ({...s, lastError: message}));
        return {ok: false, error: message};
      }
      if (!config.enabled) return {ok: false, skipped: true};

      try {
        const provider = createHistoryProvider({url: config.url, token: config.token, requestJson});
        await provider.upsert([record]);
        await updateSyncState(s => ({
          ...s,
          lastSyncedAt: Date.now(),
          lastError: '',
          ...(provider.backend ? {backend: provider.backend} : {}),
          pendingUpserts: (s.pendingUpserts || []).filter(item => item?.id !== record.id),
          pendingDeletes: (s.pendingDeletes || []).filter(id => id !== record.id)
        }));
        return {ok: true};
      } catch (error) {
        const message = redactError(error, {url: config.url, token: config.token});
        await updateSyncState(s => ({
          ...s,
          lastError: message,
          pendingUpserts: mergePendingUpsert(s.pendingUpserts, record),
          pendingDeletes: (s.pendingDeletes || []).filter(id => id !== record.id)
        }));
        return {ok: false, queued: true, error: message};
      }
    });
  }

  function pushDelete(id) {
    if (!id) return Promise.resolve({ok: false, skipped: true});
    return enqueue(async () => {
      let config;
      try {
        config = await getActiveConfig();
      } catch (error) {
        const message = redactError(error);
        await updateSyncState(s => ({...s, lastError: message}));
        return {ok: false, error: message};
      }
      if (!config.enabled) return {ok: false, skipped: true};

      try {
        const provider = createHistoryProvider({url: config.url, token: config.token, requestJson});
        await provider.remove(id);
        await updateSyncState(s => ({
          ...s,
          lastSyncedAt: Date.now(),
          lastError: '',
          ...(provider.backend ? {backend: provider.backend} : {}),
          pendingUpserts: (s.pendingUpserts || []).filter(item => item?.id !== id),
          pendingDeletes: (s.pendingDeletes || []).filter(itemId => itemId !== id)
        }));
        return {ok: true};
      } catch (error) {
        const message = redactError(error, {url: config.url, token: config.token});
        await updateSyncState(s => ({
          ...s,
          lastError: message,
          pendingUpserts: (s.pendingUpserts || []).filter(item => item?.id !== id),
          pendingDeletes: mergePendingDelete(s.pendingDeletes, id)
        }));
        return {ok: false, queued: true, error: message};
      }
    });
  }

  function pushClear() {
    return enqueue(async () => {
      let config;
      try {
        config = await getActiveConfig();
      } catch (error) {
        const message = redactError(error);
        await updateSyncState(s => ({...s, lastError: message}));
        return {ok: false, error: message};
      }
      if (!config.enabled) return {ok: false, skipped: true};

      try {
        const provider = createHistoryProvider({url: config.url, token: config.token, requestJson});
        await provider.clear();
        await updateSyncState(s => ({
          ...s,
          lastSyncedAt: Date.now(),
          lastError: '',
          ...(provider.backend ? {backend: provider.backend} : {}),
          pendingUpserts: [],
          pendingDeletes: [],
          pendingClearAt: 0
        }));
        return {ok: true};
      } catch (error) {
        const message = redactError(error, {url: config.url, token: config.token});
        await updateSyncState(s => ({
          ...s,
          lastError: message,
          pendingUpserts: [],
          pendingDeletes: [],
          pendingClearAt: Date.now()
        }));
        return {ok: false, queued: true, error: message};
      }
    });
  }

  function syncNow() {
    return enqueue(async () => {
      const raw = await resolveRawConfig();
      const prior = {...DEFAULT_SYNC_STATE, ...((await syncStateStorage?.get?.()) || {})};
      if (!raw.enabled) {
        return {
          ok: false,
          syncedCount: 0,
          lastSyncedAt: prior.lastSyncedAt || 0,
          backend: prior.backend || '',
          error: 'History sync is disabled.'
        };
      }

      let baseUrl = '';
      try {
        baseUrl = validateHistorySyncUrl(raw.url || '');
      } catch (error) {
        const message = redactError(error, {url: raw.url, token: raw.token});
        await updateSyncState(s => ({...s, lastError: message}));
        return {
          ok: false,
          syncedCount: 0,
          lastSyncedAt: prior.lastSyncedAt || 0,
          backend: prior.backend || '',
          error: message
        };
      }
      if (!baseUrl) {
        const error = 'Enter a history sync server URL.';
        await updateSyncState(s => ({...s, lastError: error}));
        return {
          ok: false,
          syncedCount: 0,
          lastSyncedAt: prior.lastSyncedAt || 0,
          backend: prior.backend || '',
          error
        };
      }

      const token = raw.token;
      const provider = createHistoryProvider({url: baseUrl, token, requestJson});
      let pendingClearAt = Number(prior.pendingClearAt) || 0;
      let pendingDeletes = [...(prior.pendingDeletes || [])];
      let pendingUpserts = [...(prior.pendingUpserts || [])];

      try {
        if (pendingClearAt > 0) {
          await provider.clear();
          pendingClearAt = 0;
          await updateSyncState(s => ({...s, pendingClearAt: 0}));
        }

        if (pendingDeletes.length > 0) {
          const remainingDeletes = [];
          for (let i = 0; i < pendingDeletes.length; i++) {
            const id = pendingDeletes[i];
            try {
              await provider.remove(id);
            } catch (err) {
              remainingDeletes.push(...pendingDeletes.slice(i));
              await updateSyncState(s => ({...s, pendingDeletes: remainingDeletes}));
              throw err;
            }
          }
          pendingDeletes = [];
          await updateSyncState(s => ({...s, pendingDeletes: []}));
        }

        if (pendingUpserts.length > 0) {
          await provider.upsert(pendingUpserts);
          pendingUpserts = [];
          await updateSyncState(s => ({...s, pendingUpserts: []}));
        }

        const remote = await provider.list();
        const remoteRecords = Array.isArray(remote.records) ? remote.records : [];
        const deletedEntries = Array.isArray(remote.deletedEntries)
          ? remote.deletedEntries
          : (Array.isArray(remote.deletedIds) ? remote.deletedIds : [])
              .map(entry => (typeof entry === 'string'
                ? {id: entry, deletedAt: 0}
                : {id: entry?.id, deletedAt: Number(entry?.deletedAt) || 0}))
              .filter(entry => entry.id);

        const lastPulledCount = remoteRecords.length;

        let backend = String(remote.backend || provider.backend || prior.backend || '');
        if (!backend) {
          try {
            const health = await provider.health();
            backend = String(health.backend || '');
          } catch {}
        }

        const rawRemoteById = new Map();
        const canonicalRemote = new Map();
        const compactedWinnerIds = new Set();
        const duplicateIds = new Set();
        for (const rec of remoteRecords) {
          if (!rec || !rec.id) continue;
          rawRemoteById.set(rec.id, rec);
          const key = rec.dedupeKey || historyDedupeKey(rec);
          const mapKey = key || `__raw__:${rec.id}`;
          const existing = canonicalRemote.get(mapKey);
          if (!existing) {
            canonicalRemote.set(mapKey, key ? {...rec, dedupeKey: key} : rec);
            continue;
          }
          const winner = mergeDuplicateRecords(existing, rec);
          const loserId = winner.id === existing.id ? rec.id : existing.id;
          if (loserId && loserId !== winner.id) {
            duplicateIds.add(loserId);
            compactedWinnerIds.delete(loserId);
          }
          compactedWinnerIds.add(winner.id);
          canonicalRemote.set(mapKey, winner);
        }
        const dedupedRemote = [...canonicalRemote.values()];

        const merged = await historyStorage.mergeRecords(dedupedRemote, deletedEntries);

        const remoteById = new Map();
        const remoteByKey = new Map();
        for (const r of dedupedRemote) {
          if (!r || !r.id) continue;
          remoteById.set(r.id, r);
          const key = r.dedupeKey || historyDedupeKey(r);
          if (key) remoteByKey.set(key, r);
        }

        const toPush = [];
        const pushedIds = new Set();
        const queuePush = candidate => {
          if (!candidate || !candidate.id || pushedIds.has(candidate.id)) return;
          pushedIds.add(candidate.id);
          toPush.push(candidate);
        };
        for (const rec of merged) {
          if (!rec || !rec.id) continue;
          const key = rec.dedupeKey || historyDedupeKey(rec);
          const remoteMatch = remoteById.get(rec.id) || (key ? remoteByKey.get(key) : null);
          if (!remoteMatch) {
            queuePush(rec);
            continue;
          }
          if (remoteMatch.id !== rec.id) {
            const winner = mergeDuplicateRecords(rec, remoteMatch);
            if (winner.id === rec.id) {
              duplicateIds.add(remoteMatch.id);
              queuePush(winner);
            } else {
              duplicateIds.add(rec.id);
              const rawWinner = rawRemoteById.get(winner.id);
              if (
                compactedWinnerIds.has(winner.id) ||
                !rawWinner ||
                recordTimestamp(winner) > recordTimestamp(rawWinner) ||
                recordMetadataDiffers(winner, rawWinner)
              ) {
                queuePush(winner);
              }
            }
            continue;
          }
          const rawWinner = rawRemoteById.get(rec.id);
          if (
            compactedWinnerIds.has(rec.id) ||
            !rawWinner ||
            recordTimestamp(rec) > recordTimestamp(rawWinner) ||
            recordMetadataDiffers(rec, rawWinner)
          ) {
            queuePush(rec);
          }
        }

        if (toPush.length > 0) {
          await provider.upsert(toPush);
        }

        const idsToRemove = [...duplicateIds];
        if (idsToRemove.length > 0) {
          try {
            if (typeof provider.removeMany === 'function') {
              await provider.removeMany(idsToRemove);
            } else {
              for (const dupId of idsToRemove) {
                await provider.remove(dupId);
              }
            }
          } catch {}
        }

        const lastSyncedAt = Date.now();
        const dedupedCount = idsToRemove.length;
        const lastPushedCount = toPush.length;
        await updateSyncState(s => ({
          ...s,
          lastSyncedAt,
          lastError: '',
          backend,
          lastPulledCount,
          lastPushedCount,
          dedupedCount,
          pendingUpserts: [],
          pendingDeletes: [],
          pendingClearAt: 0
        }));
        return {
          ok: true,
          syncedCount: merged.length,
          lastSyncedAt,
          backend,
          lastPulledCount,
          lastPushedCount,
          dedupedCount,
          error: ''
        };
      } catch (error) {
        const message = redactError(error, {url: baseUrl, token});
        await updateSyncState(s => ({...s, lastError: message}));
        return {
          ok: false,
          syncedCount: 0,
          lastSyncedAt: prior.lastSyncedAt || 0,
          backend: prior.backend || '',
          error: message
        };
      }
    });
  }

  async function syncIfStale(maxAgeMs = 30000) {
    let config;
    try {
      config = await getActiveConfig();
    } catch {
      return {ok: false, skipped: true};
    }
    if (!config.enabled) return {ok: false, skipped: true, reason: 'disabled'};
    const state = {...DEFAULT_SYNC_STATE, ...((await syncStateStorage?.get?.()) || {})};
    const lastSyncedAt = Number(state.lastSyncedAt) || 0;
    if (lastSyncedAt > 0 && Date.now() - lastSyncedAt < maxAgeMs) {
      return {ok: true, skipped: true, lastSyncedAt};
    }
    return await syncNow();
  }

  async function ensureAlarm() {
    try {
      const config = await getActiveConfig();
      if (config.enabled) {
        const periodInMinutes = normalizeSyncInterval(config.syncIntervalMinutes);
        const jitter = Math.random() * 0.25;
        const delayInMinutes = periodInMinutes + jitter;
        const nextSyncAt = Date.now() + Math.round(delayInMinutes * 60000);
        await alarmsApi?.create?.(SYNC_ALARM_NAME, {periodInMinutes, delayInMinutes});
        await updateSyncState(s => ({...s, nextSyncAt}));
      } else {
        await alarmsApi?.clear?.(SYNC_ALARM_NAME);
        await updateSyncState(s => ({...s, nextSyncAt: 0}));
      }
    } catch {}
  }

  async function onLifecycleStart() {
    try {
      await migrateLegacyHistorySyncConfig(settingsStorage, syncConfigStorage);
    } catch {}
    await ensureAlarm();
    try {
      const config = await getActiveConfig();
      if (config.enabled) await syncNow();
    } catch {}
  }

  alarmsApi?.onAlarm?.addListener?.(alarm => {
    if (alarm?.name === SYNC_ALARM_NAME) {
      syncNow().catch(() => {});
    }
  });

  syncConfigStorage?.subscribe?.(() => {
    ensureAlarm().catch(() => {});
  });

  settingsStorage?.subscribe?.(() => {
    ensureAlarm().catch(() => {});
  });

  const ready = (async () => {
    await ensureAlarm();
    try {
      const config = await getActiveConfig();
      if (config.enabled) await syncNow();
    } catch {}
  })();

  return {
    ready,
    validateUrl: validateHistorySyncUrl,
    getPublicStatus,
    getSyncState: getRedactedSyncState,
    saveConfig,
    clearConfig,
    testConnection,
    pushRecord,
    pushDelete,
    pushClear,
    syncNow,
    syncIfStale,
    ensureAlarm,
    onLifecycleStart
  };
}
