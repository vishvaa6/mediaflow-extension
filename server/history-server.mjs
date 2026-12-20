import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_HISTORY_FILE = path.join(__dirname, 'data', 'history.json');
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_TOMBSTONES = 50000;
const TOMBSTONE_TTL_SECONDS = 90 * 24 * 60 * 60;
const EXTENSION_ORIGIN_RE = /^(?:chrome|moz)-extension:\/\/[^/\s]+$/i;

const TRANSIENT_QUERY_PARAMS = new Set([
  'token',
  'sig',
  'signature',
  'expires',
  'exp',
  'md5',
  'hdnts',
  'key-pair-id'
]);

export function normalizeHistoryUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  parsed.hash = '';
  const keptParams = [];
  for (const [key, val] of parsed.searchParams.entries()) {
    const lower = key.toLowerCase();
    if (TRANSIENT_QUERY_PARAMS.has(lower) || lower.startsWith('x-amz-')) continue;
    keptParams.push([key, val]);
  }
  keptParams.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });
  const searchParams = new URLSearchParams();
  for (const [key, val] of keptParams) {
    searchParams.append(key, val);
  }
  const search = searchParams.toString();
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}${search ? `?${search}` : ''}`;
}

export function computeDedupeKey(record) {
  if (!record || typeof record !== 'object') return '';
  if (typeof record.dedupeKey === 'string' && record.dedupeKey.trim()) {
    return record.dedupeKey.trim();
  }
  if (typeof record.videoKey === 'string' && record.videoKey.trim()) {
    return `vk:${record.videoKey.trim()}`;
  }
  if (record.url) {
    const rawUrl = String(record.url).trim();
    if (rawUrl) return `url:${normalizeHistoryUrl(rawUrl) || rawUrl}`;
  }
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  return id ? `id:${id}` : '';
}

function recordTimestamp(record) {
  return Number(record?.updatedAt || record?.completedAt || 0);
}

function hasNonEmptyValue(value) {
  if (value === undefined || value === null) return false;
  return String(value).trim() !== '';
}

const MERGE_SCALAR_FIELDS = [
  'thumbnail',
  'creator',
  'title',
  'quality',
  'fileName',
  'downloadId',
  'pageUrl',
  'videoKey',
  'poster'
];

export function mergeDuplicateRecords(a, b) {
  if (!a) return b ? {...b, dedupeKey: computeDedupeKey(b)} : b;
  if (!b) return {...a, dedupeKey: computeDedupeKey(a)};

  const tsA = recordTimestamp(a);
  const tsB = recordTimestamp(b);
  const idA = String(a.id || '');
  const idB = String(b.id || '');
  const aWins = tsA !== tsB ? tsA > tsB : idA <= idB;
  const winner = aWins ? a : b;
  const loser = aWins ? b : a;
  const merged = {...winner};

  for (const field of MERGE_SCALAR_FIELDS) {
    if (!hasNonEmptyValue(merged[field]) && hasNonEmptyValue(loser[field])) {
      merged[field] = loser[field];
    }
  }

  if (!(Number(merged.bytes) > 0) && Number(loser.bytes) > 0) {
    merged.bytes = Number(loser.bytes);
  }

  const hasThumbsArray = Array.isArray(winner.thumbnails) || Array.isArray(loser.thumbnails);
  if (hasThumbsArray) {
    const seen = new Set();
    const thumbs = [];
    for (const src of [winner.thumbnails, loser.thumbnails]) {
      if (!Array.isArray(src)) continue;
      for (const item of src) {
        const clean = typeof item === 'string' ? item.trim() : '';
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        thumbs.push(clean);
        if (thumbs.length >= 4) break;
      }
      if (thumbs.length >= 4) break;
    }
    if (thumbs.length) {
      merged.thumbnails = thumbs;
      if (!hasNonEmptyValue(merged.thumbnail)) {
        merged.thumbnail = thumbs[0];
      }
    }
  }

  merged.dedupeKey = computeDedupeKey(merged);
  return merged;
}

function compactRecords(records = []) {
  const byId = new Map();
  const originalIds = new Set();
  for (const raw of records) {
    const norm = normalizeHistoryRecord(raw);
    if (!norm) continue;
    originalIds.add(norm.id);
    const prev = byId.get(norm.id);
    byId.set(norm.id, prev ? mergeDuplicateRecords(prev, norm) : norm);
  }

  const byKey = new Map();
  for (const rec of byId.values()) {
    const key = rec.dedupeKey || computeDedupeKey(rec);
    const prev = byKey.get(key);
    byKey.set(key, prev ? mergeDuplicateRecords(prev, rec) : rec);
  }

  const compacted = [...byKey.values()].sort(
    (a, b) => Number(b.completedAt || 0) - Number(a.completedAt || 0)
  );
  const winnerIds = new Set(compacted.map(r => r.id));
  const loserIds = [...originalIds].filter(id => !winnerIds.has(id));
  return {records: compacted, byKey, winnerIds, loserIds};
}

export function normalizeHistoryRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const clean = {...raw, id};
  delete clean._id;
  const completedAt = Number(clean.completedAt) || Date.now();
  const updatedAt = Number(clean.updatedAt) || completedAt;
  clean.completedAt = completedAt;
  clean.updatedAt = updatedAt;
  clean.dedupeKey = computeDedupeKey(clean);
  return clean;
}

export function createJsonStore(filePath = DEFAULT_HISTORY_FILE) {
  let chain = Promise.resolve();
  let cachedState = null;
  let cachedMtimeMs = -1;
  let cachedSize = -1;
  const serialize = fn => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };

  function cloneState(state) {
    return {
      records: Array.isArray(state?.records) ? state.records.slice() : [],
      deleted: state?.deleted ? {...state.deleted} : {}
    };
  }

  async function readState() {
    try {
      const stat = await fs.stat(filePath);
      if (cachedState && stat.mtimeMs === cachedMtimeMs && stat.size === cachedSize) {
        return cloneState(cachedState);
      }
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      const records = Array.isArray(parsed?.records)
        ? parsed.records.map(normalizeHistoryRecord).filter(Boolean)
        : [];
      const deleted = parsed?.deleted && typeof parsed.deleted === 'object' && !Array.isArray(parsed.deleted)
        ? {...parsed.deleted}
        : {};
      if (Array.isArray(parsed?.deletedIds)) {
        for (const id of parsed.deletedIds) {
          if (typeof id === 'string' && id && !deleted[id]) deleted[id] = Number(parsed.updatedAt) || 1;
        }
      }
      cachedState = {records, deleted};
      cachedMtimeMs = stat.mtimeMs;
      cachedSize = stat.size;
      return cloneState(cachedState);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        cachedState = {records: [], deleted: {}};
        cachedMtimeMs = -1;
        cachedSize = -1;
        return cloneState(cachedState);
      }
      throw error;
    }
  }

  async function writeState(state) {
    const dir = path.dirname(filePath);
    await fs.mkdir(dir, {recursive: true});
    const entries = Object.entries(state.deleted || {});
    if (entries.length > MAX_TOMBSTONES) {
      entries.sort((a, b) => Number(b[1] || 0) - Number(a[1] || 0));
      state.deleted = Object.fromEntries(entries.slice(0, MAX_TOMBSTONES));
    }
    const payload = JSON.stringify({
      records: state.records,
      deleted: state.deleted,
      updatedAt: Date.now()
    }, null, 2);
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await fs.writeFile(tmpPath, payload, 'utf8');
    await fs.rename(tmpPath, filePath);
    const stat = await fs.stat(filePath);
    cachedState = {records: state.records.slice(), deleted: {...state.deleted}};
    cachedMtimeMs = stat.mtimeMs;
    cachedSize = stat.size;
  }

  return {
    backend: 'json',
    filePath,
    async init() {
      await fs.mkdir(path.dirname(filePath), {recursive: true});
      await serialize(async () => {
        try {
          await fs.access(filePath);
        } catch (error) {
          if (error?.code === 'ENOENT') return;
          throw error;
        }
        const state = await readState();
        const {records: compacted, loserIds} = compactRecords(state.records);
        const changed =
          loserIds.length > 0 ||
          compacted.length !== state.records.length ||
          JSON.stringify(compacted) !== JSON.stringify(state.records);
        if (changed) {
          state.records = compacted;
          await writeState(state);
        }
      });
    },
    async count() {
      return serialize(async () => (await readState()).records.length);
    },
    async list({since = 0} = {}) {
      return serialize(async () => {
        const state = await readState();
        const sinceNum = Number(since) || 0;
        const records = state.records
          .filter(r => sinceNum <= 0 || recordTimestamp(r) >= sinceNum)
          .sort((a, b) => (Number(b.completedAt || 0) - Number(a.completedAt || 0)));
        const deletedEntries = Object.entries(state.deleted)
          .filter(([, deletedAt]) => sinceNum <= 0 || Number(deletedAt || 0) >= sinceNum)
          .map(([id, deletedAt]) => ({id, deletedAt: Number(deletedAt || 0)}));
        const deletedIds = deletedEntries.map(entry => entry.id);
        return {records, deletedIds, deletedEntries};
      });
    },
    async upsert(rawRecords = []) {
      const incoming = (Array.isArray(rawRecords) ? rawRecords : []).map(normalizeHistoryRecord).filter(Boolean);
      if (!incoming.length) return {upserted: 0};
      return serialize(async () => {
        const state = await readState();
        const {records: compacted, byKey} = compactRecords([...state.records, ...incoming]);
        for (const rec of incoming) {
          const winner = byKey.get(rec.dedupeKey);
          if (winner?.id) delete state.deleted[winner.id];
        }
        state.records = compacted;
        await writeState(state);
        return {upserted: incoming.length};
      });
    },
    async remove(id) {
      const cleanId = String(id || '').trim();
      if (!cleanId) return;
      return serialize(async () => {
        const state = await readState();
        state.records = state.records.filter(r => r.id !== cleanId);
        state.deleted[cleanId] = Date.now();
        await writeState(state);
      });
    },
    async clear() {
      return serialize(async () => {
        const state = await readState();
        const now = Date.now();
        for (const rec of state.records) {
          if (rec?.id) state.deleted[rec.id] = now;
        }
        state.records = [];
        await writeState(state);
      });
    },
    async close() {}
  };
}

export function extractDbNameFromUri(mongoUri = '') {
  const match = String(mongoUri || '').trim().match(/^mongodb(?:\+srv)?:\/\/[^/?#]+\/([^/?#]+)/i);
  if (!match?.[1]) return '';
  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return match[1].trim();
  }
}

export function createMongoStore({
  mongoUri = '',
  dbName = '',
  collectionName = 'download_history',
  collection = null,
  deletesCollection = null
} = {}) {
  const resolvedDbName = String(dbName || '').trim() || extractDbNameFromUri(mongoUri) || 'mediaflow';
  let client = null;
  let col = collection;
  let delCol = deletesCollection;
  const fallbackDeleted = new Map();

  function recordFallbackDelete(id, ts) {
    if (fallbackDeleted.has(id)) fallbackDeleted.delete(id);
    fallbackDeleted.set(id, ts);
    while (fallbackDeleted.size > MAX_TOMBSTONES) {
      const oldestKey = fallbackDeleted.keys().next().value;
      if (oldestKey === undefined) break;
      fallbackDeleted.delete(oldestKey);
    }
  }

  async function toArraySorted(cursor) {
    if (cursor && typeof cursor.sort === 'function') {
      return await cursor.sort({completedAt: -1}).toArray();
    }
    return await cursor.toArray();
  }

  return {
    backend: 'mongodb',
    async init() {
      if (!col) {
        let mongodb;
        try {
          mongodb = await import('mongodb');
        } catch (error) {
          throw Error(
            `The "mongodb" driver is required when MONGODB_URI is set (${error?.message || 'not installed'}). Run "cd server && npm install".`
          );
        }
        const {MongoClient} = mongodb;
        client = new MongoClient(mongoUri);
        await client.connect();
        const db = client.db(resolvedDbName);
        col = db.collection(collectionName || 'download_history');
        if (!delCol) delCol = db.collection(`${collectionName || 'download_history'}_deletes`);
      }
      // Compact existing duplicates and stamp dedupeKey before creating the unique index.
      const existingDocs = await toArraySorted(col.find({}));
      const rawById = new Map();
      for (const doc of existingDocs || []) {
        const norm = normalizeHistoryRecord(doc);
        if (norm) rawById.set(norm.id, {raw: doc, norm});
      }
      if (rawById.size > 0) {
        const {records: compacted, loserIds} = compactRecords([...rawById.values()].map(v => v.norm));
        for (const loserId of loserIds) {
          await col.deleteOne({id: loserId});
        }
        const toUpdate = compacted.filter(rec => {
          const prev = rawById.get(rec.id);
          if (!prev) return true;
          if (!hasNonEmptyValue(prev.raw?.dedupeKey)) return true;
          return JSON.stringify(prev.norm) !== JSON.stringify(rec);
        });
        if (toUpdate.length) {
          await col.bulkWrite(
            toUpdate.map(rec => ({
              updateOne: {
                filter: {id: rec.id},
                update: {$set: rec},
                upsert: true
              }
            })),
            {ordered: false}
          );
        }
      }
      await col.createIndex?.({id: 1}, {unique: true});
      await col.createIndex?.({videoKey: 1});
      await col.createIndex?.({completedAt: -1});
      try {
        await col.createIndex?.(
          {dedupeKey: 1},
          {unique: true, partialFilterExpression: {dedupeKey: {$type: 'string'}}}
        );
      } catch {
        // Older mocks/servers may not support partialFilterExpression options.
      }
      await delCol?.createIndex?.({id: 1}, {unique: true});
      await delCol?.createIndex?.({deletedAtDate: 1}, {expireAfterSeconds: TOMBSTONE_TTL_SECONDS});
    },
    async count() {
      return await col.countDocuments({});
    },
    async list({since = 0} = {}) {
      const sinceNum = Number(since) || 0;
      const query = sinceNum > 0 ? {updatedAt: {$gte: sinceNum}} : {};
      const docs = await toArraySorted(col.find(query));
      const records = docs.map(normalizeHistoryRecord).filter(Boolean);

      let deletedEntries = [];
      if (delCol) {
        const delQuery = sinceNum > 0 ? {deletedAt: {$gte: sinceNum}} : {};
        const delDocs = await delCol.find(delQuery).toArray();
        deletedEntries = (delDocs || [])
          .filter(d => d?.id)
          .map(d => ({id: d.id, deletedAt: Number(d.deletedAt || 0)}));
      } else {
        for (const [id, deletedAt] of fallbackDeleted.entries()) {
          if (sinceNum <= 0 || deletedAt >= sinceNum) {
            deletedEntries.push({id, deletedAt: Number(deletedAt || 0)});
          }
        }
      }
      const deletedIds = deletedEntries.map(entry => entry.id);
      return {records, deletedIds, deletedEntries};
    },
    async upsert(rawRecords = []) {
      const incoming = (Array.isArray(rawRecords) ? rawRecords : []).map(normalizeHistoryRecord).filter(Boolean);
      if (!incoming.length) return {upserted: 0};
      const ids = [...new Set(incoming.map(r => r.id))];
      const dedupeKeys = [...new Set(incoming.map(r => r.dedupeKey).filter(Boolean))];
      const query = dedupeKeys.length
        ? {$or: [{id: {$in: ids}}, {dedupeKey: {$in: dedupeKeys}}]}
        : {id: {$in: ids}};
      const rawExistingDocs = await col.find(query).toArray();
      const idSet = new Set(ids);
      const keySet = new Set(dedupeKeys);
      const existingDocs = [];
      const existingById = new Map();
      for (const doc of rawExistingDocs || []) {
        const norm = normalizeHistoryRecord(doc);
        if (!norm) continue;
        if (idSet.has(norm.id) || keySet.has(norm.dedupeKey)) {
          existingDocs.push(norm);
          existingById.set(norm.id, norm);
        }
      }

      const {records: compacted, byKey, winnerIds} = compactRecords([...existingDocs, ...incoming]);
      const loserIds = existingDocs.map(d => d.id).filter(id => !winnerIds.has(id));
      const toWrite = compacted.filter(rec => {
        const prev = existingById.get(rec.id);
        if (!prev) return true;
        return JSON.stringify(prev) !== JSON.stringify(rec);
      });

      // Remove losing duplicate docs before writing winners to avoid unique dedupeKey collisions.
      for (const loserId of loserIds) {
        await col.deleteOne({id: loserId});
      }

      if (toWrite.length) {
        const ops = toWrite.map(rec => ({
          updateOne: {
            filter: {id: rec.id},
            update: {$set: rec},
            upsert: true
          }
        }));
        await col.bulkWrite(ops, {ordered: false});
      }

      // Clear tombstones only for canonical winners corresponding to incoming records.
      const clearIds = [...new Set(
        incoming
          .map(rec => byKey.get(rec.dedupeKey)?.id)
          .filter(Boolean)
      )];
      if (clearIds.length) {
        if (delCol) {
          await delCol.deleteMany({id: {$in: clearIds}});
        } else {
          for (const id of clearIds) fallbackDeleted.delete(id);
        }
      }
      return {upserted: toWrite.length};
    },
    async remove(id) {
      const cleanId = String(id || '').trim();
      if (!cleanId) return;
      await col.deleteOne({id: cleanId});
      const now = Date.now();
      if (delCol) {
        await delCol.bulkWrite([{
          updateOne: {
            filter: {id: cleanId},
            update: {$set: {id: cleanId, deletedAt: now, deletedAtDate: new Date(now)}},
            upsert: true
          }
        }], {ordered: false});
        await delCol.deleteMany?.({deletedAt: {$lt: now - TOMBSTONE_TTL_SECONDS * 1000}});
      } else {
        recordFallbackDelete(cleanId, now);
      }
    },
    async clear() {
      const existing = await col.find({}, {projection: {id: 1}}).toArray();
      const now = Date.now();
      const deletedAtDate = new Date(now);
      const ids = (existing || []).map(doc => doc?.id).filter(Boolean);
      if (ids.length) {
        if (delCol) {
          await delCol.bulkWrite(
            ids.map(id => ({
              updateOne: {
                filter: {id},
                update: {$set: {id, deletedAt: now, deletedAtDate}},
                upsert: true
              }
            })),
            {ordered: false}
          );
          await delCol.deleteMany?.({deletedAt: {$lt: now - TOMBSTONE_TTL_SECONDS * 1000}});
        } else {
          for (const id of ids) recordFallbackDelete(id, now);
        }
      }
      await col.deleteMany({});
    },
    async close() {
      await client?.close?.();
    }
  };
}

function parseCorsConfig(corsOrigin = '') {
  const raw = String(corsOrigin || '').trim();
  if (raw === '*') return {allowAll: true, allowedOrigins: new Set()};
  const allowedOrigins = new Set(
    raw
      .split(',')
      .map(item => item.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
  return {allowAll: false, allowedOrigins};
}

function resolveCors(req, corsConfig) {
  const origin = String(req.headers?.origin || '').trim();
  const baseHeaders = {
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-API-Key',
    Vary: 'Origin'
  };
  if (!origin) {
    return {
      allowed: true,
      headers: corsConfig.allowAll
        ? {...baseHeaders, 'Access-Control-Allow-Origin': '*'}
        : baseHeaders
    };
  }
  if (EXTENSION_ORIGIN_RE.test(origin)) {
    return {
      allowed: true,
      headers: {...baseHeaders, 'Access-Control-Allow-Origin': origin}
    };
  }
  if (corsConfig.allowAll) {
    return {
      allowed: true,
      headers: {...baseHeaders, 'Access-Control-Allow-Origin': '*'}
    };
  }
  const normalizedOrigin = origin.replace(/\/+$/, '');
  if (corsConfig.allowedOrigins.has(normalizedOrigin)) {
    return {
      allowed: true,
      headers: {...baseHeaders, 'Access-Control-Allow-Origin': origin}
    };
  }
  return {allowed: false, headers: {Vary: 'Origin'}};
}

function sha256Digest(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function tokensMatch(provided, expectedDigest) {
  if (!provided || !expectedDigest) return false;
  return crypto.timingSafeEqual(sha256Digest(provided), expectedDigest);
}

function sendJson(res, status, data, corsHeaders = {}) {
  res.writeHead(status, {
    ...corsHeaders,
    'Content-Type': 'application/json; charset=utf-8'
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(Error('Request body too large'), {status: 413}));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(Error('Invalid JSON body'), {status: 400}));
      }
    });
    req.on('error', reject);
  });
}

function extractAuthToken(req) {
  const auth = String(req.headers?.authorization || '').trim();
  if (/^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim();
  const apiKey = String(req.headers?.['x-api-key'] || '').trim();
  return apiKey;
}

export function createHistoryServer({
  port = Number(process.env.PORT ?? 4789),
  host = process.env.HOST || '127.0.0.1',
  mongoUri = process.env.MONGODB_URI || '',
  dbName = process.env.MONGODB_DB || '',
  collectionName = process.env.MONGODB_COLLECTION || 'download_history',
  historyFile = process.env.MEDIAFLOW_HISTORY_FILE || DEFAULT_HISTORY_FILE,
  token = process.env.MEDIAFLOW_SYNC_TOKEN || '',
  corsOrigin = process.env.CORS_ORIGIN || '',
  mongoCollection = null,
  deletesCollection = null
} = {}) {
  const useMongo = Boolean(mongoCollection || String(mongoUri || '').trim());
  const store = useMongo
    ? createMongoStore({mongoUri: String(mongoUri || '').trim(), dbName, collectionName, collection: mongoCollection, deletesCollection})
    : createJsonStore(historyFile);
  const expectedToken = String(token || '').trim();
  const expectedTokenDigest = expectedToken ? sha256Digest(expectedToken) : null;
  const corsConfig = parseCorsConfig(corsOrigin);

  const server = http.createServer(async (req, res) => {
    const cors = resolveCors(req, corsConfig);
    if (!cors.allowed) {
      sendJson(res, 403, {ok: false, error: 'Forbidden origin'}, cors.headers);
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors.headers);
      res.end();
      return;
    }

    if (expectedTokenDigest) {
      const provided = extractAuthToken(req);
      if (!tokensMatch(provided, expectedTokenDigest)) {
        sendJson(res, 401, {ok: false, error: 'Unauthorized'}, cors.headers);
        return;
      }
    }

    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = reqUrl.pathname;

      if (req.method === 'GET' && pathname === '/health') {
        const count = await store.count();
        sendJson(res, 200, {ok: true, backend: store.backend, count}, cors.headers);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/history') {
        const since = Number(reqUrl.searchParams.get('since') || 0) || 0;
        const {records, deletedIds, deletedEntries} = await store.list({since});
        sendJson(res, 200, {
          ok: true,
          backend: store.backend,
          records,
          deletedIds,
          deletedEntries,
          serverTime: Date.now()
        }, cors.headers);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/history/upsert') {
        const body = await readJsonBody(req);
        if (!Array.isArray(body?.records)) {
          sendJson(res, 400, {ok: false, error: 'Request body must include a records array'}, cors.headers);
          return;
        }
        const {upserted} = await store.upsert(body.records);
        sendJson(res, 200, {ok: true, upserted, serverTime: Date.now()}, cors.headers);
        return;
      }

      if (req.method === 'DELETE' && pathname === '/api/history') {
        await store.clear();
        sendJson(res, 200, {ok: true, cleared: true}, cors.headers);
        return;
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/history/')) {
        const rawId = pathname.slice('/api/history/'.length);
        const id = decodeURIComponent(rawId);
        if (!id || id.includes('/')) {
          sendJson(res, 400, {ok: false, error: 'Invalid record id'}, cors.headers);
          return;
        }
        await store.remove(id);
        sendJson(res, 200, {ok: true, id}, cors.headers);
        return;
      }

      sendJson(res, 404, {ok: false, error: 'Not found'}, cors.headers);
    } catch (error) {
      const status = Number(error?.status) || 500;
      sendJson(res, status, {ok: false, error: error?.message || 'Internal server error'}, cors.headers);
    }
  });

  async function start() {
    await store.init();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    return {
      port: actualPort,
      host,
      url: `http://${host}:${actualPort}`,
      backend: store.backend,
      server,
      store,
      close
    };
  }

  async function close() {
    await new Promise(resolve => server.close(() => resolve()));
    await store.close();
  }

  return {start, close, server, store};
}

export function parseDotEnv(text = '') {
  const out = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export async function loadEnvFile(envPath = path.join(__dirname, '.env'), targetEnv = process.env) {
  try {
    const raw = await fs.readFile(envPath, 'utf8');
    const parsed = parseDotEnv(raw);
    for (const [key, value] of Object.entries(parsed)) {
      if (targetEnv[key] === undefined || targetEnv[key] === '') {
        targetEnv[key] = value;
      }
    }
    return parsed;
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw error;
  }
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  loadEnvFile()
    .then(() => {
      const srv = createHistoryServer();
      return srv.start().then(info => ({srv, info}));
    })
    .then(({srv, info}) => {
      const extra = info.backend === 'json' ? ` (file: ${info.store.filePath})` : ' (MongoDB)';
      console.log(`[mediaflow-history-server] listening on ${info.url} [${info.backend}]${extra}`);
      const shutdown = () => {
        srv.close().then(() => process.exit(0), () => process.exit(1));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch(error => {
      console.error('[mediaflow-history-server] failed to start:', error?.message || error);
      process.exit(1);
    });
}
