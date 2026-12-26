import {historyDedupeKey, mergeDuplicateRecords} from '../core/video-keys.js';

const FIREBASE_HOST_RE = /(?:^|\.)(?:firebaseio\.com|firebasedatabase\.app)$/i;
const DEFAULT_CHUNK_SIZE = 200;

function recordTimestamp(record) {
  return Number(record?.updatedAt || record?.completedAt || 0);
}

/**
 * Returns true when the given URL points to a Firebase Realtime Database host.
 */
export function isFirebaseRtdbUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && FIREBASE_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Normalizes a Firebase Realtime Database URL to a clean path prefix (defaulting
 * root URLs to `<origin>/mediaflow` so data is isolated from other app nodes).
 */
export function normalizeFirebaseBaseUrl(url) {
  const parsed = new URL(String(url || '').trim());
  let pathname = parsed.pathname.replace(/\/+$/, '');
  pathname = pathname.replace(/\/\.json$/i, '');
  if (!pathname || pathname === '/') pathname = '/mediaflow';
  return `${parsed.origin}${pathname}`;
}

/**
 * Losslessly encodes record IDs for Firebase RTDB keys (which disallow . $ # [ ] /).
 * Uses `~XX` hex escapes so standard alphanumeric/hyphen IDs remain unchanged and
 * path segments do not collide with URL percent-decoding.
 */
export function encodeFirebaseKey(id) {
  return String(id || '').replace(/[~.$#[\]/\x00-\x1f\x7f]/g, ch =>
    '~' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')
  );
}

export function decodeFirebaseKey(key) {
  return String(key || '').replace(/~([0-9A-Fa-f]{2})/g, (_m, hex) =>
    String.fromCharCode(parseInt(hex, 16))
  );
}

function sanitizeFirebaseValue(value) {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) {
    return value.map(sanitizeFirebaseValue).filter(item => item !== undefined);
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const clean = sanitizeFirebaseValue(v);
      if (clean !== undefined) out[k] = clean;
    }
    return out;
  }
  return value;
}

function normalizeRemoteRecord(raw, fallbackId = '') {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : String(fallbackId || '').trim();
  if (!id) return null;
  const completedAt = Number(raw.completedAt) || Date.now();
  const updatedAt = Number(raw.updatedAt) || completedAt;
  return sanitizeFirebaseValue({...raw, id, completedAt, updatedAt});
}

export function createFirebaseProvider({baseUrl, token = '', requestJson, chunkSize = DEFAULT_CHUNK_SIZE}) {
  const prefix = normalizeFirebaseBaseUrl(baseUrl);
  const cleanToken = String(token || '').trim();

  const endpoint = (subpath, query = {}) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
    }
    if (cleanToken) params.set('auth', cleanToken);
    const qs = params.toString();
    return `${subpath}.json${qs ? `?${qs}` : ''}`;
  };

  const redactFirebaseError = error => {
    let msg = String(error?.message || error || 'Firebase request failed');
    if (cleanToken && cleanToken.length >= 3) {
      msg = msg.split(cleanToken).join('[redacted]').split(encodeURIComponent(cleanToken)).join('[redacted]');
    }
    msg = msg.replace(/([?&]auth=)[^&\s'"#]*/gi, '$1[redacted]');
    const sanitized = Error(msg);
    if (error?.name) sanitized.name = error.name;
    return sanitized;
  };

  const req = async (subpath, {method = 'GET', body, query} = {}) => {
    try {
      return await requestJson(prefix, endpoint(subpath, query), {
        method,
        body,
        skipAuthHeader: true
      });
    } catch (error) {
      throw redactFirebaseError(error);
    }
  };

  return {
    backend: 'firebase',

    async health() {
      const data = await req('/records', {method: 'GET', query: {shallow: 'true'}});
      const count = data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data).length : 0;
      return {backend: 'firebase', count};
    },

    async list({since = 0} = {}) {
      const sinceNum = Number(since) || 0;
      const [recordsMap, deletedMap] = await Promise.all([
        req('/records', {method: 'GET'}),
        req('/deleted', {method: 'GET'})
      ]);

      const records = [];
      if (recordsMap && typeof recordsMap === 'object' && !Array.isArray(recordsMap)) {
        for (const [key, raw] of Object.entries(recordsMap)) {
          const rec = normalizeRemoteRecord(raw, decodeFirebaseKey(key));
          if (!rec) continue;
          if (sinceNum <= 0 || recordTimestamp(rec) >= sinceNum) {
            records.push(rec);
          }
        }
      }
      records.sort((a, b) => (Number(b.completedAt || 0) - Number(a.completedAt || 0)));

      const deletedEntries = [];
      const deletedIds = [];
      if (deletedMap && typeof deletedMap === 'object' && !Array.isArray(deletedMap)) {
        for (const [key, entry] of Object.entries(deletedMap)) {
          const deletedAt = entry && typeof entry === 'object' ? Number(entry.deletedAt || 0) : Number(entry || 0);
          const id = (entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id) || decodeFirebaseKey(key);
          if (id && (sinceNum <= 0 || deletedAt >= sinceNum)) {
            deletedIds.push(id);
            deletedEntries.push({id, deletedAt});
          }
        }
      }
      return {backend: 'firebase', records, deletedIds, deletedEntries};
    },

    async upsert(rawRecords = []) {
      const list = Array.isArray(rawRecords) ? rawRecords : [];
      const byKey = new Map();
      for (const raw of list) {
        const rec = normalizeRemoteRecord(raw);
        if (!rec) continue;
        const key = rec.dedupeKey || historyDedupeKey(rec);
        const mapKey = key || `id:${rec.id}`;
        const existing = byKey.get(mapKey);
        if (!existing) {
          byKey.set(mapKey, key ? {...rec, dedupeKey: key} : rec);
        } else {
          byKey.set(mapKey, mergeDuplicateRecords(existing, rec));
        }
      }
      const cleaned = [...byKey.values()];
      if (!cleaned.length) return {upserted: 0};

      for (let i = 0; i < cleaned.length; i += chunkSize) {
        const chunk = cleaned.slice(i, i + chunkSize);
        const recordsPatch = {};
        const deletedPatch = {};
        for (const rec of chunk) {
          const key = encodeFirebaseKey(rec.id);
          recordsPatch[key] = sanitizeFirebaseValue(rec);
          deletedPatch[key] = null;
        }
        await req('/records', {method: 'PATCH', body: recordsPatch});
        await req('/deleted', {method: 'PATCH', body: deletedPatch});
      }
      return {upserted: cleaned.length};
    },

    async remove(id) {
      const cleanId = String(id || '').trim();
      if (!cleanId) return;
      const key = encodeFirebaseKey(cleanId);
      const safeSegment = encodeURIComponent(key);
      await req(`/records/${safeSegment}`, {method: 'DELETE'});
      await req(`/deleted/${safeSegment}`, {
        method: 'PUT',
        body: {id: cleanId, deletedAt: Date.now()}
      });
    },

    async removeMany(ids = []) {
      const cleanIds = [...new Set(
        (Array.isArray(ids) ? ids : [])
          .map(id => String(id || '').trim())
          .filter(Boolean)
      )];
      if (!cleanIds.length) return {removed: 0};
      const now = Date.now();
      for (let i = 0; i < cleanIds.length; i += chunkSize) {
        const chunk = cleanIds.slice(i, i + chunkSize);
        const recordsPatch = {};
        const deletedPatch = {};
        for (const id of chunk) {
          const key = encodeFirebaseKey(id);
          recordsPatch[key] = null;
          deletedPatch[key] = {id, deletedAt: now};
        }
        await req('/records', {method: 'PATCH', body: recordsPatch});
        await req('/deleted', {method: 'PATCH', body: deletedPatch});
      }
      return {removed: cleanIds.length};
    },

    async clear() {
      const existing = await req('/records', {method: 'GET', query: {shallow: 'true'}});
      if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
        const keys = Object.keys(existing);
        const now = Date.now();
        for (let i = 0; i < keys.length; i += chunkSize) {
          const deletedPatch = {};
          for (const key of keys.slice(i, i + chunkSize)) {
            deletedPatch[key] = {id: decodeFirebaseKey(key), deletedAt: now};
          }
          await req('/deleted', {method: 'PATCH', body: deletedPatch});
        }
      }
      await req('/records', {method: 'DELETE'});
    }
  };
}

export function createHttpProvider({baseUrl, token = '', requestJson, chunkSize = DEFAULT_CHUNK_SIZE}) {
  return {
    backend: '',

    async health() {
      const data = await requestJson(baseUrl, '/health', {method: 'GET', token});
      return {
        backend: String(data.backend || 'http'),
        count: Number(data.count) || 0
      };
    },

    async list({since = 0} = {}) {
      const path = since > 0 ? `/api/history?since=${encodeURIComponent(since)}` : '/api/history';
      const data = await requestJson(baseUrl, path, {method: 'GET', token});
      const rawDeletedEntries = Array.isArray(data.deletedEntries) ? data.deletedEntries : null;
      const rawDeletedIds = Array.isArray(data.deletedIds) ? data.deletedIds : [];
      const deletedEntries = rawDeletedEntries
        ? rawDeletedEntries
            .map(e => (e && typeof e === 'object' && typeof e.id === 'string' && e.id.trim()
              ? {id: e.id.trim(), deletedAt: Number(e.deletedAt) || 0}
              : null))
            .filter(Boolean)
        : rawDeletedIds
            .map(e => {
              if (typeof e === 'string' && e.trim()) return {id: e.trim(), deletedAt: 0};
              if (e && typeof e === 'object' && typeof e.id === 'string' && e.id.trim()) {
                return {id: e.id.trim(), deletedAt: Number(e.deletedAt) || 0};
              }
              return null;
            })
            .filter(Boolean);
      const deletedIds = rawDeletedIds.length
        ? rawDeletedIds.map(e => (typeof e === 'string' ? e : e?.id)).filter(Boolean)
        : deletedEntries.map(e => e.id);
      return {
        backend: String(data.backend || ''),
        records: Array.isArray(data.records) ? data.records : [],
        deletedIds,
        deletedEntries
      };
    },

    async upsert(rawRecords = []) {
      const list = Array.isArray(rawRecords) ? rawRecords : [];
      for (let i = 0; i < list.length; i += chunkSize) {
        await requestJson(baseUrl, '/api/history/upsert', {
          method: 'POST',
          token,
          body: {records: list.slice(i, i + chunkSize)}
        });
      }
      return {upserted: list.length};
    },

    async remove(id) {
      await requestJson(baseUrl, `/api/history/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        token
      });
    },

    async removeMany(ids = []) {
      const cleanIds = [...new Set(
        (Array.isArray(ids) ? ids : [])
          .map(id => String(id || '').trim())
          .filter(Boolean)
      )];
      for (const id of cleanIds) {
        await this.remove(id);
      }
      return {removed: cleanIds.length};
    },

    async clear() {
      await requestJson(baseUrl, '/api/history', {
        method: 'DELETE',
        token
      });
    }
  };
}

export function createHistoryProvider({url, token = '', requestJson, chunkSize = DEFAULT_CHUNK_SIZE}) {
  if (isFirebaseRtdbUrl(url)) {
    return createFirebaseProvider({baseUrl: url, token, requestJson, chunkSize});
  }
  return createHttpProvider({baseUrl: url, token, requestJson, chunkSize});
}
