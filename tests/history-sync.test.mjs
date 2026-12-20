import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHistoryServer, extractDbNameFromUri, parseDotEnv, loadEnvFile} from '../server/history-server.mjs';

function createEvent() {
  const listeners = new Set();
  return {
    addListener: fn => listeners.add(fn),
    removeListener: fn => listeners.delete(fn),
    emit: (...args) => { for (const fn of [...listeners]) fn(...args); },
    listeners
  };
}

function createStorageChromeMock() {
  const values = {};
  const onChanged = createEvent();
  const localChanged = createEvent();
  const local = {
    onChanged: localChanged,
    async get(keys) {
      return Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys])
          .map(k => [k, structuredClone(values[k])])
          .filter(([, v]) => v !== undefined)
      );
    },
    async set(patch) {
      const changes = {};
      for (const [k, v] of Object.entries(patch)) {
        changes[k] = {oldValue: values[k], newValue: structuredClone(v)};
        values[k] = structuredClone(v);
      }
      localChanged.emit(changes);
      onChanged.emit(changes, 'local');
    }
  };
  return {
    runtime: {id: 'history-sync-test', onMessage: createEvent(), sendMessage: async () => ({ok: true})},
    storage: {local, onChanged},
    values
  };
}

function createMockMongoCollections() {
  const docs = new Map();
  const deletes = new Map();
  const indexes = [];
  const delIndexes = [];

  const matches = (doc, query = {}) => {
    if (query.updatedAt?.$gte != null && Number(doc.updatedAt || 0) < query.updatedAt.$gte) return false;
    if (query.deletedAt?.$gte != null && Number(doc.deletedAt || 0) < query.deletedAt.$gte) return false;
    return true;
  };

  const collection = {
    indexes,
    async createIndex(spec, opts) {
      indexes.push({spec, opts});
    },
    async countDocuments() {
      return docs.size;
    },
    find(query = {}, options = {}) {
      const list = [...docs.values()]
        .filter(d => matches(d, query))
        .map(d => {
          const copy = structuredClone(d);
          if (options?.projection?.id === 1) return {id: copy.id};
          return {_id: `mongo-${copy.id}`, ...copy};
        });
      return {
        sort(sortSpec) {
          if (sortSpec?.completedAt === -1) {
            list.sort((a, b) => Number(b.completedAt || 0) - Number(a.completedAt || 0));
          }
          return {toArray: async () => list};
        },
        toArray: async () => list
      };
    },
    async bulkWrite(ops) {
      for (const op of ops) {
        if (op.updateOne) {
          const id = op.updateOne.filter.id;
          const next = op.updateOne.update.$set;
          const prev = docs.get(id) || {};
          docs.set(id, {...prev, ...structuredClone(next)});
        }
      }
    },
    async deleteOne({id}) {
      docs.delete(id);
    },
    async deleteMany() {
      docs.clear();
    }
  };

  const deletesCollection = {
    indexes: delIndexes,
    async createIndex(spec, opts) {
      delIndexes.push({spec, opts});
    },
    find(query = {}) {
      const list = [...deletes.values()].filter(d => matches(d, query)).map(d => structuredClone(d));
      return {toArray: async () => list};
    },
    async bulkWrite(ops) {
      for (const op of ops) {
        if (op.updateOne) {
          const id = op.updateOne.filter.id;
          deletes.set(id, structuredClone(op.updateOne.update.$set));
        }
      }
    },
    async deleteMany({id}) {
      for (const target of id?.$in || []) deletes.delete(target);
    }
  };

  return {collection, deletesCollection, docs, deletes};
}

test('validateHistorySyncUrl and settingsStorage.setHistorySyncConfig validate protocols and normalize slashes', async () => {
  globalThis.chrome = createStorageChromeMock();
  const {validateHistorySyncUrl, settingsStorage} = await import('../assets/js/storage.js');

  assert.equal(validateHistorySyncUrl(''), '');
  assert.equal(validateHistorySyncUrl('   '), '');
  assert.equal(validateHistorySyncUrl('http://127.0.0.1:4789/'), 'http://127.0.0.1:4789');
  assert.equal(validateHistorySyncUrl('https://sync.example.com/api///'), 'https://sync.example.com/api');

  assert.throws(
    () => validateHistorySyncUrl('mongodb+srv://user:pass@cluster.mongodb.net/mediaflow'),
    /server\/history-server\.mjs/
  );
  assert.throws(
    () => validateHistorySyncUrl('mongodb://127.0.0.1:27017/mediaflow'),
    /server\/history-server\.mjs/
  );
  assert.throws(() => validateHistorySyncUrl('ftp://files.example.com'), /http:\/\/ or https:\/\//);
  assert.throws(() => validateHistorySyncUrl('not a valid url'), /valid http:\/\/ or https:\/\//);

  const saved = await settingsStorage.setHistorySyncConfig({
    enabled: true,
    url: 'https://sync.example.com/base/',
    token: '  secret-123  '
  });
  assert.deepEqual(saved, {
    historySyncEnabled: true,
    historySyncUrl: 'https://sync.example.com/base',
    historySyncToken: 'secret-123'
  });
  const roundTrip = await settingsStorage.get();
  assert.equal(roundTrip.historySyncEnabled, true);
  assert.equal(roundTrip.historySyncUrl, 'https://sync.example.com/base');
  assert.equal(roundTrip.historySyncToken, 'secret-123');
});

test('historyStorage stamps updatedAt + videoKey and supports replaceRecords & mergeRecords', async () => {
  globalThis.chrome = createStorageChromeMock();
  const {historyStorage} = await import('../assets/js/storage.js');

  await historyStorage.clearAll();
  const rec = await historyStorage.addRecord(
    'Clip 1',
    'https://cdn.test/clip1.mp4',
    'https://www.pornhub.com/view_video.php?viewkey=abc123',
    {taskId: 't-1', completedAt: 1000, updatedAt: 1000}
  );
  assert.equal(rec.id, 't-1');
  assert.equal(rec.videoKey, 'pornhub:viewkey:abc123');
  assert.equal(rec.updatedAt, 1000);

  const rec2 = await historyStorage.addRecord(
    'Clip 2',
    'https://cdn.test/clip2.mp4',
    'https://www.pornhub.com/view_video.php?viewkey=def456',
    {taskId: 't-2', completedAt: 2000, updatedAt: 2000}
  );
  assert.equal(rec2.id, 't-2');

  const merged = await historyStorage.mergeRecords([
    {
      id: 't-1',
      fileName: 'Clip 1 Updated',
      url: 'https://cdn.test/clip1.mp4',
      pageUrl: 'https://www.pornhub.com/view_video.php?viewkey=abc123',
      completedAt: 1000,
      updatedAt: 5000
    },
    {
      id: 't-3',
      fileName: 'Remote Clip 3',
      url: 'https://cdn.test/clip3.mp4',
      pageUrl: 'https://xvideos.com/video.xyz/title',
      completedAt: 3000,
      updatedAt: 3000
    }
  ], ['t-2']);

  assert.deepEqual(merged.map(r => r.id), ['t-3', 't-1']);
  assert.equal(merged.find(r => r.id === 't-1').fileName, 'Clip 1 Updated');
  assert.equal(merged.find(r => r.id === 't-3').videoKey, 'xvideos:video:xyz');

  await historyStorage.replaceRecords([
    {id: 'only-1', fileName: 'Only', url: 'https://cdn.test/only.mp4', completedAt: 9000}
  ]);
  assert.deepEqual((await historyStorage.get()).records.map(r => r.id), ['only-1']);
});

test('server/history-server.mjs works in local JSON mode with persistence, CORS, and Bearer/X-API-Key auth', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mf-history-json-'));
  const historyFile = path.join(tmpDir, 'nested', 'history.json');
  const token = 'top-secret-token';

  const srv1 = await createHistoryServer({port: 0, host: '127.0.0.1', historyFile, token}).start();
  try {
    assert.equal(srv1.backend, 'json');

    // CORS preflight reflects chrome-extension:// origins even with auth configured.
    const extOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
    const extPreflight = await fetch(`${srv1.url}/api/history`, {
      method: 'OPTIONS',
      headers: {Origin: extOrigin}
    });
    assert.equal(extPreflight.status, 204);
    assert.equal(extPreflight.headers.get('access-control-allow-origin'), extOrigin);
    assert.match(String(extPreflight.headers.get('vary') || ''), /origin/i);

    // Untrusted web origins are rejected with 403 on both preflight and API requests.
    const evilPreflight = await fetch(`${srv1.url}/api/history`, {
      method: 'OPTIONS',
      headers: {Origin: 'https://evil.example'}
    });
    assert.equal(evilPreflight.status, 403);
    assert.equal(evilPreflight.headers.get('access-control-allow-origin'), null);

    const evilGet = await fetch(`${srv1.url}/health`, {
      headers: {Origin: 'https://evil.example', Authorization: `Bearer ${token}`}
    });
    assert.equal(evilGet.status, 403);

    // Explicit corsOrigin override permits the allowlisted origin while still rejecting others.
    const customSrv = await createHistoryServer({
      port: 0,
      host: '127.0.0.1',
      historyFile,
      token,
      corsOrigin: 'https://allowed.example'
    }).start();
    try {
      const allowedPreflight = await fetch(`${customSrv.url}/api/history`, {
        method: 'OPTIONS',
        headers: {Origin: 'https://allowed.example'}
      });
      assert.equal(allowedPreflight.status, 204);
      assert.equal(allowedPreflight.headers.get('access-control-allow-origin'), 'https://allowed.example');

      const rejectedPreflight = await fetch(`${customSrv.url}/api/history`, {
        method: 'OPTIONS',
        headers: {Origin: 'https://evil.example'}
      });
      assert.equal(rejectedPreflight.status, 403);
    } finally {
      await customSrv.close();
    }

    // Unauthenticated or wrong token rejected with 401.
    const unauth = await fetch(`${srv1.url}/health`);
    assert.equal(unauth.status, 401);
    const badAuth = await fetch(`${srv1.url}/health`, {headers: {Authorization: 'Bearer wrong'}});
    assert.equal(badAuth.status, 401);

    // Valid Bearer & X-API-Key accepted.
    const health = await fetch(`${srv1.url}/health`, {headers: {Authorization: `Bearer ${token}`}});
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), {ok: true, backend: 'json', count: 0});

    // Upsert & query since.
    const upsertRes = await fetch(`${srv1.url}/api/history/upsert`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-API-Key': token},
      body: JSON.stringify({
        records: [
          {id: 'r1', fileName: 'One.mp4', url: 'https://cdn.test/1.mp4', completedAt: 1000, updatedAt: 1000},
          {id: 'r2', fileName: 'Two.mp4', url: 'https://cdn.test/2.mp4', completedAt: 2000, updatedAt: 2000}
        ]
      })
    });
    assert.equal(upsertRes.status, 200);
    assert.equal((await upsertRes.json()).upserted, 2);

    const sinceRes = await fetch(`${srv1.url}/api/history?since=1500`, {
      headers: {Authorization: `Bearer ${token}`}
    });
    const sinceBody = await sinceRes.json();
    assert.deepEqual(sinceBody.records.map(r => r.id), ['r2']);

    // Delete single record records tombstone.
    const delRes = await fetch(`${srv1.url}/api/history/r1`, {
      method: 'DELETE',
      headers: {Authorization: `Bearer ${token}`}
    });
    assert.equal(delRes.status, 200);

    const listBody = await (await fetch(`${srv1.url}/api/history`, {
      headers: {Authorization: `Bearer ${token}`}
    })).json();
    assert.deepEqual(listBody.records.map(r => r.id), ['r2']);
    assert.deepEqual(listBody.deletedIds, ['r1']);
  } finally {
    await srv1.close();
  }

  // Restart server pointing to the same JSON file -> data persists on disk.
  const srv2 = await createHistoryServer({port: 0, host: '127.0.0.1', historyFile, token}).start();
  try {
    const health2 = await (await fetch(`${srv2.url}/health`, {headers: {Authorization: `Bearer ${token}`}})).json();
    assert.equal(health2.count, 1);

    const clearRes = await fetch(`${srv2.url}/api/history`, {
      method: 'DELETE',
      headers: {Authorization: `Bearer ${token}`}
    });
    assert.equal(clearRes.status, 200);
    const listAfterClear = await (await fetch(`${srv2.url}/api/history`, {
      headers: {Authorization: `Bearer ${token}`}
    })).json();
    assert.deepEqual(listAfterClear.records, []);
    assert.ok(listAfterClear.deletedIds.includes('r2'));
  } finally {
    await srv2.close();
    await fs.rm(tmpDir, {recursive: true, force: true});
  }
});

test('server/history-server.mjs supports MongoDB backend via custom collection adapter', async () => {
  const {collection, deletesCollection, docs} = createMockMongoCollections();
  const srv = await createHistoryServer({
    port: 0,
    host: '127.0.0.1',
    mongoCollection: collection,
    deletesCollection
  }).start();
  try {
    assert.equal(srv.backend, 'mongodb');
    assert.equal(collection.indexes.length, 4);

    const health = await (await fetch(`${srv.url}/health`)).json();
    assert.deepEqual(health, {ok: true, backend: 'mongodb', count: 0});

    await fetch(`${srv.url}/api/history/upsert`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        records: [{id: 'm1', fileName: 'MongoClip.mp4', url: 'https://cdn.test/m1.mp4', completedAt: 5000}]
      })
    });
    assert.equal(docs.size, 1);

    const listed = await (await fetch(`${srv.url}/api/history`)).json();
    assert.equal(listed.backend, 'mongodb');
    assert.equal(listed.records.length, 1);
    assert.equal(listed.records[0]._id, undefined);
    assert.equal(listed.records[0].id, 'm1');

    await fetch(`${srv.url}/api/history/m1`, {method: 'DELETE'});
    const afterDelete = await (await fetch(`${srv.url}/api/history`)).json();
    assert.deepEqual(afterDelete.records, []);
    assert.deepEqual(afterDelete.deletedIds, ['m1']);
  } finally {
    await srv.close();
  }
});

test('installHistorySync handles testConnection, offline queueing, retry flush, bidirectional merge, and alarms', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mf-sync-live-'));
  const historyFile = path.join(tmpDir, 'history.json');
  const token = 'sync-secret';

  globalThis.chrome = createStorageChromeMock();
  const {historyStorage, settingsStorage, historySyncStateStorage} = await import('../assets/js/storage.js');
  const {installHistorySync, SYNC_ALARM_NAME} = await import('../assets/js/history-sync.js');
  await historyStorage.clearAll();
  await historySyncStateStorage.set({
    lastSyncedAt: 0,
    lastError: '',
    backend: '',
    pendingUpserts: [],
    pendingDeletes: [],
    pendingClearAt: 0
  });

  const alarmsCreated = [];
  const alarmsCleared = [];
  const onAlarm = createEvent();
  const alarmsApi = {
    onAlarm,
    async create(name, info) { alarmsCreated.push({name, info}); },
    async clear(name) { alarmsCleared.push(name); }
  };

  let srv = await createHistoryServer({port: 0, host: '127.0.0.1', historyFile, token}).start();
  const serverUrl = srv.url;
  try {
    // Seed a remote-only record on server before sync.
    await fetch(`${serverUrl}/api/history/upsert`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`},
      body: JSON.stringify({
        records: [{id: 'remote-1', fileName: 'Remote.mp4', url: 'https://cdn.test/remote.mp4', completedAt: 1500, updatedAt: 1500}]
      })
    });

    await settingsStorage.setHistorySyncConfig({enabled: true, url: serverUrl, token});
    const sync = installHistorySync({
      historyStorage,
      settingsStorage,
      syncStateStorage: historySyncStateStorage,
      alarmsApi,
      fetchImpl: globalThis.fetch
    });
    await sync.ready;

    // Initial ready sync pulled remote-1 and scheduled the 5-minute alarm.
    assert.ok(alarmsCreated.some(a => a.name === SYNC_ALARM_NAME && a.info.periodInMinutes === 5));
    assert.deepEqual((await historyStorage.get()).records.map(r => r.id), ['remote-1']);

    // testConnection validates URL, wrong token, and valid connection.
    const invalidTest = await sync.testConnection({url: 'mongodb+srv://u:p@cluster/db', token});
    assert.equal(invalidTest.ok, false);
    assert.match(invalidTest.error, /server\/history-server\.mjs/);

    const badTokenTest = await sync.testConnection({url: serverUrl, token: 'wrong'});
    assert.equal(badTokenTest.ok, false);
    assert.match(badTokenTest.error, /Unauthorized|401/);

    const okTest = await sync.testConnection({url: `${serverUrl}/`, token});
    assert.deepEqual(okTest, {ok: true, backend: 'json', count: 1, error: ''});

    // Immediate pushRecord succeeds while server is online.
    const localRec1 = await historyStorage.addRecord('Local1.mp4', 'https://cdn.test/l1.mp4', 'https://example.test/watch?v=1', {
      taskId: 'local-1',
      completedAt: 2000,
      updatedAt: 2000
    });
    const pushRes = await sync.pushRecord(localRec1);
    assert.equal(pushRes.ok, true);
    const serverAfterPush = await (await fetch(`${serverUrl}/api/history`, {headers: {Authorization: `Bearer ${token}`}})).json();
    assert.deepEqual(serverAfterPush.records.map(r => r.id), ['local-1', 'remote-1']);

    // Stop server -> offline pushRecord & pushDelete queue into syncStateStorage.
    await srv.close();
    srv = null;

    const offlineRec = await historyStorage.addRecord('Offline.mp4', 'https://cdn.test/off.mp4', '', {
      taskId: 'offline-1',
      completedAt: 3000,
      updatedAt: 3000
    });
    const offlinePush = await sync.pushRecord(offlineRec);
    assert.equal(offlinePush.ok, false);
    assert.equal(offlinePush.queued, true);

    await historyStorage.removeRecord('local-1');
    const offlineDel = await sync.pushDelete('local-1');
    assert.equal(offlineDel.ok, false);
    assert.equal(offlineDel.queued, true);

    const queuedState = await historySyncStateStorage.get();
    assert.deepEqual(queuedState.pendingUpserts.map(r => r.id), ['offline-1']);
    assert.deepEqual(queuedState.pendingDeletes, ['local-1']);
    assert.ok(queuedState.lastError.length > 0);

    // Restart server on same port and trigger alarm -> flushes queued ops + syncs cleanly.
    const port = Number(new URL(serverUrl).port);
    srv = await createHistoryServer({port, host: '127.0.0.1', historyFile, token}).start();

    onAlarm.emit({name: SYNC_ALARM_NAME});
    for (let i = 0; i < 100; i++) {
      const st = await historySyncStateStorage.get();
      if (!st.lastError && st.pendingUpserts.length === 0 && st.pendingDeletes.length === 0) break;
      await new Promise(r => setTimeout(r, 10));
    }

    const finalState = await historySyncStateStorage.get();
    assert.equal(finalState.lastError, '');
    assert.deepEqual(finalState.pendingUpserts, []);
    assert.deepEqual(finalState.pendingDeletes, []);
    assert.equal(finalState.backend, 'json');
    assert.ok(finalState.lastSyncedAt > 0);

    const serverAfterFlush = await (await fetch(`${serverUrl}/api/history`, {headers: {Authorization: `Bearer ${token}`}})).json();
    assert.deepEqual(serverAfterFlush.records.map(r => r.id), ['offline-1', 'remote-1']);

    // pushClear clears remote server as well.
    await historyStorage.clearAll();
    const clearRes = await sync.pushClear();
    assert.equal(clearRes.ok, true);
    const serverAfterClear = await (await fetch(`${serverUrl}/api/history`, {headers: {Authorization: `Bearer ${token}`}})).json();
    assert.deepEqual(serverAfterClear.records, []);

    // Disabling sync clears the alarm.
    await settingsStorage.setHistorySyncConfig({enabled: false});
    await new Promise(r => setTimeout(r, 10));
    assert.ok(alarmsCleared.includes(SYNC_ALARM_NAME));
  } finally {
    if (srv) await srv.close();
    await fs.rm(tmpDir, {recursive: true, force: true});
  }
});

test('server/history-server.mjs parses .env files and extracts MongoDB database name from URI', async () => {
  assert.equal(extractDbNameFromUri('mongodb://localhost:27017/media-flow'), 'media-flow');
  assert.equal(extractDbNameFromUri('mongodb+srv://u:p@cluster.mongodb.net/custom_db?retryWrites=true'), 'custom_db');
  assert.equal(extractDbNameFromUri('mongodb://localhost:27017/'), '');

  const parsed = parseDotEnv('# comment\nMONGODB_URI="mongodb://localhost:27017/media-flow"\nPORT=4789\nEMPTY=\n');
  assert.deepEqual(parsed, {
    MONGODB_URI: 'mongodb://localhost:27017/media-flow',
    PORT: '4789',
    EMPTY: ''
  });

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mf-env-'));
  try {
    const envPath = path.join(tmpDir, '.env');
    await fs.writeFile(envPath, 'MONGODB_URI=mongodb://127.0.0.1:27017/media-flow\nPORT=4799\n', 'utf8');
    const targetEnv = {PORT: '5000'};
    await loadEnvFile(envPath, targetEnv);
    assert.equal(targetEnv.MONGODB_URI, 'mongodb://127.0.0.1:27017/media-flow');
    assert.equal(targetEnv.PORT, '5000', 'existing env vars take precedence over .env');
  } finally {
    await fs.rm(tmpDir, {recursive: true, force: true});
  }
});

function createFirebaseFetchMock({secret = 'fb-secret'} = {}) {
  const db = {records: {}, deleted: {}};
  let online = true;
  const requests = [];

  const clone = v => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

  const fetchImpl = async (url, init = {}) => {
    requests.push({url, method: init.method || 'GET', headers: init.headers || {}});
    if (!online) throw Error('Network offline');

    const parsed = new URL(url);
    if (secret && parsed.searchParams.get('auth') !== secret) {
      return new Response(JSON.stringify({error: 'Permission denied'}), {status: 401});
    }
    if (init.headers?.Authorization) {
      return new Response(JSON.stringify({error: 'Invalid authentication credentials'}), {status: 401});
    }

    const pathname = parsed.pathname.replace(/\.json$/, '');
    const parts = pathname.split('/').filter(Boolean);
    const bodyText = init.body ? String(init.body) : '';
    const body = bodyText ? JSON.parse(bodyText) : undefined;
    const method = (init.method || 'GET').toUpperCase();

    // Paths: /mediaflow/records, /mediaflow/records/<key>, /mediaflow/deleted, /mediaflow/deleted/<key>
    const bucket = parts[1]; // 'records' | 'deleted'
    const rawKey = parts[2] ? decodeURIComponent(parts[2]) : null;
    if (!bucket || !db[bucket]) {
      return new Response(JSON.stringify({error: 'Not found'}), {status: 404});
    }

    if (method === 'GET') {
      if (rawKey) {
        return new Response(JSON.stringify(clone(db[bucket][rawKey] ?? null)), {status: 200});
      }
      if (parsed.searchParams.get('shallow') === 'true') {
        const keys = Object.keys(db[bucket]);
        const shallow = keys.length ? Object.fromEntries(keys.map(k => [k, true])) : null;
        return new Response(JSON.stringify(shallow), {status: 200});
      }
      const out = Object.keys(db[bucket]).length ? clone(db[bucket]) : null;
      return new Response(JSON.stringify(out), {status: 200});
    }

    if (method === 'PATCH' && !rawKey) {
      for (const [k, v] of Object.entries(body || {})) {
        if (v === null) delete db[bucket][k];
        else db[bucket][k] = clone(v);
      }
      return new Response(JSON.stringify(clone(body)), {status: 200});
    }

    if (method === 'PUT' && rawKey) {
      if (body === null) delete db[bucket][rawKey];
      else db[bucket][rawKey] = clone(body);
      return new Response(JSON.stringify(clone(body)), {status: 200});
    }

    if (method === 'DELETE') {
      if (rawKey) delete db[bucket][rawKey];
      else db[bucket] = {};
      return new Response('null', {status: 200});
    }

    return new Response(JSON.stringify({error: 'Unsupported'}), {status: 400});
  };

  return {
    db,
    requests,
    setOnline(value) { online = !!value; },
    fetchImpl
  };
}

test('history-providers detects Firebase RTDB URLs and losslessly encodes forbidden keys', async () => {
  const {
    isFirebaseRtdbUrl,
    normalizeFirebaseBaseUrl,
    encodeFirebaseKey,
    decodeFirebaseKey
  } = await import('../assets/js/history-providers.js');

  assert.equal(isFirebaseRtdbUrl('https://my-app-default-rtdb.firebaseio.com'), true);
  assert.equal(isFirebaseRtdbUrl('https://my-app-default-rtdb.asia-southeast1.firebasedatabase.app/'), true);
  assert.equal(isFirebaseRtdbUrl('http://127.0.0.1:4789'), false);
  assert.equal(isFirebaseRtdbUrl('mongodb+srv://cluster.mongodb.net/db'), false);

  assert.equal(
    normalizeFirebaseBaseUrl('https://my-app-default-rtdb.firebaseio.com/.json'),
    'https://my-app-default-rtdb.firebaseio.com/mediaflow'
  );
  assert.equal(
    normalizeFirebaseBaseUrl('https://my-app-default-rtdb.firebaseio.com/custom/path/'),
    'https://my-app-default-rtdb.firebaseio.com/custom/path'
  );

  const trickyIds = ['1765067000000-ab12cd', 'task.1/2#a[0]$b~c'];
  for (const id of trickyIds) {
    const encoded = encodeFirebaseKey(id);
    assert.equal(/[.$#[\]/]/.test(encoded), false);
    assert.equal(decodeFirebaseKey(encoded), id);
  }
  assert.equal(encodeFirebaseKey('1765067000000-ab12cd'), '1765067000000-ab12cd');
});

test('installHistorySync syncs directly with Firebase Realtime Database (no server script)', async () => {
  globalThis.chrome = createStorageChromeMock();
  const {historyStorage, settingsStorage, historySyncStateStorage, validateHistorySyncUrl} = await import('../assets/js/storage.js');
  const {installHistorySync} = await import('../assets/js/history-sync.js');
  const {encodeFirebaseKey} = await import('../assets/js/history-providers.js');

  await historyStorage.clearAll();
  await historySyncStateStorage.set({
    lastSyncedAt: 0,
    lastError: '',
    backend: '',
    pendingUpserts: [],
    pendingDeletes: [],
    pendingClearAt: 0
  });

  const firebaseUrl = validateHistorySyncUrl('https://mediaflow-demo-default-rtdb.firebaseio.com/.json');
  assert.equal(firebaseUrl, 'https://mediaflow-demo-default-rtdb.firebaseio.com');

  const fb = createFirebaseFetchMock({secret: 'fb-secret'});
  fb.db.records['remote-fb-1'] = {
    id: 'remote-fb-1',
    fileName: 'RemoteFirebase.mp4',
    url: 'https://cdn.test/remote-fb.mp4',
    completedAt: 1500,
    updatedAt: 1500
  };

  await settingsStorage.setHistorySyncConfig({enabled: true, url: firebaseUrl, token: 'fb-secret'});
  const sync = installHistorySync({
    historyStorage,
    settingsStorage,
    syncStateStorage: historySyncStateStorage,
    alarmsApi: {onAlarm: createEvent(), async create() {}, async clear() {}},
    fetchImpl: fb.fetchImpl
  });
  await sync.ready;

  // Initial sync pulled remote-fb-1 and recorded backend = 'firebase'.
  assert.deepEqual((await historyStorage.get()).records.map(r => r.id), ['remote-fb-1']);
  assert.equal((await historySyncStateStorage.get()).backend, 'firebase');

  // testConnection verifies auth and returns firebase count without sending Bearer header.
  const badAuth = await sync.testConnection({url: firebaseUrl, token: 'wrong'});
  assert.equal(badAuth.ok, false);
  assert.match(badAuth.error, /Permission denied/);

  const goodAuth = await sync.testConnection({url: `${firebaseUrl}/`, token: 'fb-secret'});
  assert.deepEqual(goodAuth, {ok: true, backend: 'firebase', count: 1, error: ''});
  assert.equal(fb.requests.some(r => Boolean(r.headers.Authorization)), false);

  // pushRecord with Firebase-forbidden characters encodes safely and stores record.
  const specialRec = await historyStorage.addRecord('Special.mp4', 'https://cdn.test/s.mp4', '', {
    taskId: 'task.1/2#a[0]',
    completedAt: 2000,
    updatedAt: 2000
  });
  const pushOk = await sync.pushRecord(specialRec);
  assert.equal(pushOk.ok, true);
  const encodedSpecial = encodeFirebaseKey('task.1/2#a[0]');
  assert.equal(fb.db.records[encodedSpecial].id, 'task.1/2#a[0]');

  // pushDelete deletes record and writes tombstone.
  await historyStorage.removeRecord('task.1/2#a[0]');
  const delOk = await sync.pushDelete('task.1/2#a[0]');
  assert.equal(delOk.ok, true);
  assert.equal(fb.db.records[encodedSpecial], undefined);
  assert.equal(fb.db.deleted[encodedSpecial].id, 'task.1/2#a[0]');

  // Offline queue -> reconnect -> syncNow flushes pendingUpserts to Firebase.
  fb.setOnline(false);
  const offRec = await historyStorage.addRecord('OfflineFb.mp4', 'https://cdn.test/off-fb.mp4', '', {
    taskId: 'offline-fb',
    completedAt: 3000,
    updatedAt: 3000
  });
  const queuedPush = await sync.pushRecord(offRec);
  assert.equal(queuedPush.ok, false);
  assert.equal(queuedPush.queued, true);

  fb.setOnline(true);
  const syncRes = await sync.syncNow();
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.backend, 'firebase');
  assert.equal(fb.db.records['offline-fb'].fileName, 'OfflineFb.mp4');

  // pushClear removes records and writes tombstones for remaining keys.
  await historyStorage.clearAll();
  const clearOk = await sync.pushClear();
  assert.equal(clearOk.ok, true);
  assert.deepEqual(fb.db.records, {});
  assert.equal(fb.db.deleted['offline-fb'].id, 'offline-fb');
  assert.equal(fb.db.deleted['remote-fb-1'].id, 'remote-fb-1');

  await settingsStorage.setHistorySyncConfig({enabled: false});
});

test('settings and history tabs render redacted Firebase status with zero raw URLs or tokens', async () => {
  globalThis.chrome = createStorageChromeMock();
  const {state} = await import('../src/pages/popup/state.js');
  const {renderSettingsTab} = await import('../src/pages/popup/tabs/settings.js');
  const {renderHistoryTab} = await import('../src/pages/popup/tabs/history.js');

  const prev = {
    enabled: state.historySyncEnabled,
    configured: state.historySyncConfigured,
    hasToken: state.historySyncHasToken,
    maskedUrl: state.historySyncMaskedUrl,
    backendHint: state.historySyncBackendHint,
    interval: state.historySyncIntervalMinutes,
    editingUrl: state.historySyncEditingUrl,
    urlDraft: state.historySyncUrlDraft,
    tokenDraft: state.historySyncTokenDraft,
    syncState: state.historySyncState,
    msg: state.historySyncMessage,
    msgStatus: state.historySyncMessageStatus,
    history: state.history
  };
  try {
    state.historySyncMessage = '';
    state.historySyncMessageStatus = '';
    state.historySyncEnabled = true;
    state.historySyncConfigured = true;
    state.historySyncHasToken = true;
    state.historySyncMaskedUrl = 'https://••••••.firebaseio.com';
    state.historySyncBackendHint = 'firebase';
    state.historySyncIntervalMinutes = 15;
    state.historySyncEditingUrl = false;
    state.historySyncUrlDraft = '';
    state.historySyncTokenDraft = '';
    state.historySyncState = null;
    state.history = [];

    const readySettingsHtml = renderSettingsTab();
    assert.match(readySettingsHtml, /Ready to sync with Firebase/);
    assert.match(readySettingsHtml, /Every 15 min/);
    assert.match(readySettingsHtml, /Saved · https:\/\/••••••\.firebaseio\.com/);
    assert.match(readySettingsHtml, /btn-replace-history-sync-url/);
    assert.match(readySettingsHtml, /btn-clear-history-sync-url/);
    assert.match(readySettingsHtml, /settings-history-sync-interval/);
    assert.doesNotMatch(readySettingsHtml, /settings-history-sync-url/);
    assert.doesNotMatch(readySettingsHtml, /demo-default-rtdb\.firebaseio\.com/);

    const readyHistoryHtml = renderHistoryTab();
    assert.match(readyHistoryHtml, /Synced with Firebase · Ready · Every 15 min/);

    state.historySyncState = {
      lastSyncedAt: Date.now(),
      lastError: '',
      backend: 'firebase',
      lastPulledCount: 3,
      lastPushedCount: 2,
      dedupedCount: 1,
      pendingUpserts: [],
      pendingDeletes: [],
      pendingClearAt: 0
    };
    const connectedSettingsHtml = renderSettingsTab();
    assert.match(connectedSettingsHtml, /Firebase · Last synced/);
    assert.match(connectedSettingsHtml, /↓3 ↑2/);
    assert.match(connectedSettingsHtml, /1 deduped/);

    // When unconfigured or replacing, input is password-masked.
    state.historySyncEditingUrl = true;
    const editHtml = renderSettingsTab();
    assert.match(editHtml, /<input type="password"[^>]*id="settings-history-sync-url"/);
    assert.match(editHtml, /Firebase Database URL or Server URL/);
    assert.match(editHtml, /btn-save-history-sync/);
    assert.match(editHtml, /btn-cancel-history-sync-edit/);
  } finally {
    state.historySyncEnabled = prev.enabled;
    state.historySyncConfigured = prev.configured;
    state.historySyncHasToken = prev.hasToken;
    state.historySyncMaskedUrl = prev.maskedUrl;
    state.historySyncBackendHint = prev.backendHint;
    state.historySyncIntervalMinutes = prev.interval;
    state.historySyncEditingUrl = prev.editingUrl;
    state.historySyncUrlDraft = prev.urlDraft;
    state.historySyncTokenDraft = prev.tokenDraft;
    state.historySyncState = prev.syncState;
    state.historySyncMessage = prev.msg;
    state.historySyncMessageStatus = prev.msgStatus;
    state.history = prev.history;
  }
});

test('maskHistorySyncUrl, redactSyncSecrets, and migrateLegacyHistorySyncConfig protect credentials', async () => {
  globalThis.chrome = createStorageChromeMock();
  const {
    maskHistorySyncUrl,
    redactSyncSecrets,
    settingsStorage,
    historySyncConfigStorage,
    migrateLegacyHistorySyncConfig,
    SYNC_INTERVAL_OPTIONS,
    normalizeSyncInterval
  } = await import('../assets/js/storage.js');

  assert.deepEqual(SYNC_INTERVAL_OPTIONS, [1, 5, 15, 30, 60]);
  assert.equal(normalizeSyncInterval(15), 15);
  assert.equal(normalizeSyncInterval(7), 5);

  assert.equal(maskHistorySyncUrl(''), '');
  assert.equal(maskHistorySyncUrl('https://my-secret-default-rtdb.firebaseio.com/foo?auth=bar'), 'https://••••••.firebaseio.com');
  assert.equal(maskHistorySyncUrl('https://my-app.asia-southeast1.firebasedatabase.app/mediaflow'), 'https://••••••.firebasedatabase.app');
  assert.equal(maskHistorySyncUrl('http://127.0.0.1:4789/x'), 'http://••••••:4789');
  assert.equal(maskHistorySyncUrl('https://sync.internal.example.org/custom'), 'https://••••••.org');

  const redacted = redactSyncSecrets(
    'Failed GET https://my-secret-default-rtdb.firebaseio.com/records.json?auth=tok-secret-99 and mongodb+srv://u:p@cluster.mongodb.net/db',
    {url: 'https://my-secret-default-rtdb.firebaseio.com', token: 'tok-secret-99'}
  );
  assert.doesNotMatch(redacted, /my-secret-default-rtdb/);
  assert.doesNotMatch(redacted, /tok-secret-99/);
  assert.doesNotMatch(redacted, /mongodb\+srv/);
  assert.match(redacted, /\[redacted\]/);

  await settingsStorage.setHistorySyncConfig({
    enabled: true,
    url: 'https://legacy-project-default-rtdb.firebaseio.com',
    token: 'legacy-tok'
  });
  const migrated = await migrateLegacyHistorySyncConfig(settingsStorage, historySyncConfigStorage);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.config.url, 'https://legacy-project-default-rtdb.firebaseio.com');
  assert.equal(migrated.config.token, 'legacy-tok');
  assert.equal(migrated.config.enabled, true);
  assert.equal(migrated.config.syncIntervalMinutes, 5);
  assert.ok(migrated.config.profileInstanceId);

  const afterLegacy = await settingsStorage.get();
  assert.equal(afterLegacy.historySyncUrl, '');
  assert.equal(afterLegacy.historySyncToken, '');

  // Second run does not overwrite existing dedicated config.
  const second = await migrateLegacyHistorySyncConfig(settingsStorage, historySyncConfigStorage);
  assert.equal(second.migrated, false);
});

test('saveConfig never wipes URL, clearConfig wipes explicitly, alarms respect interval, and fetch options are hardened', async () => {
  globalThis.chrome = createStorageChromeMock();
  const {historyStorage, settingsStorage, historySyncConfigStorage, historySyncStateStorage} = await import('../assets/js/storage.js');
  const {installHistorySync, SYNC_ALARM_NAME} = await import('../assets/js/history-sync.js');

  await historyStorage.clearAll();
  const capturedInits = [];
  const fb = createFirebaseFetchMock({secret: 'top-secret-fb'});
  const wrappedFetch = async (url, init = {}) => {
    capturedInits.push({url, credentials: init.credentials, cache: init.cache, referrerPolicy: init.referrerPolicy});
    return fb.fetchImpl(url, init);
  };

  const alarmsCreated = [];
  const alarmsCleared = [];
  const alarmsApi = {
    onAlarm: createEvent(),
    async create(name, info) { alarmsCreated.push({name, info}); },
    async clear(name) { alarmsCleared.push(name); }
  };

  const sync = installHistorySync({
    historyStorage,
    settingsStorage,
    syncConfigStorage: historySyncConfigStorage,
    syncStateStorage: historySyncStateStorage,
    alarmsApi,
    fetchImpl: wrappedFetch
  });
  await sync.ready;

  const saved = await sync.saveConfig({
    enabled: true,
    url: 'https://zero-leak-default-rtdb.firebaseio.com',
    token: 'top-secret-fb',
    syncIntervalMinutes: 15
  });
  assert.equal(saved.status.enabled, true);
  assert.equal(saved.status.configured, true);
  assert.equal(saved.status.hasToken, true);
  assert.equal(saved.status.backendHint, 'firebase');
  assert.equal(saved.status.maskedUrl, 'https://••••••.firebaseio.com');
  assert.equal(saved.status.syncIntervalMinutes, 15);
  assert.equal('url' in saved.status, false);
  assert.equal('token' in saved.status, false);

  // Verify hardened fetch options on all outbound sync requests.
  assert.ok(capturedInits.length > 0);
  for (const init of capturedInits) {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.referrerPolicy, 'no-referrer');
  }

  // Verify alarm uses selected interval with small jitter [0, 0.25] min and persists nextSyncAt.
  const latestAlarm = alarmsCreated.filter(a => a.name === SYNC_ALARM_NAME).at(-1);
  assert.ok(latestAlarm);
  assert.equal(latestAlarm.info.periodInMinutes, 15);
  assert.ok(latestAlarm.info.delayInMinutes >= 15 && latestAlarm.info.delayInMinutes <= 15.25);
  assert.ok((await historySyncStateStorage.get()).nextSyncAt > Date.now());

  // Empty URL/token draft MUST NOT wipe existing saved config.
  const kept = await sync.saveConfig({enabled: true, url: '', token: '', syncIntervalMinutes: 30});
  assert.equal(kept.status.configured, true);
  assert.equal(kept.status.hasToken, true);
  assert.equal(kept.status.syncIntervalMinutes, 30);
  const storedCfg = await historySyncConfigStorage.get();
  assert.equal(storedCfg.url, 'https://zero-leak-default-rtdb.firebaseio.com');
  assert.equal(storedCfg.token, 'top-secret-fb');

  // Redact errors even when fetch throws raw URL + token.
  const badSync = installHistorySync({
    historyStorage,
    settingsStorage,
    syncConfigStorage: historySyncConfigStorage,
    syncStateStorage: historySyncStateStorage,
    alarmsApi: {onAlarm: createEvent(), async create() {}, async clear() {}},
    fetchImpl: async () => { throw Error('Boom at https://zero-leak-default-rtdb.firebaseio.com/records.json?auth=top-secret-fb'); }
  });
  const errRes = await badSync.syncNow();
  assert.equal(errRes.ok, false);
  assert.doesNotMatch(errRes.error, /zero-leak-default-rtdb/);
  assert.doesNotMatch(errRes.error, /top-secret-fb/);
  assert.doesNotMatch((await badSync.getSyncState()).lastError, /top-secret-fb/);

  // Explicit clearConfig wipes URL/token, disables sync, clears alarm & error.
  const cleared = await sync.clearConfig();
  assert.equal(cleared.status.enabled, false);
  assert.equal(cleared.status.configured, false);
  assert.equal(cleared.status.hasToken, false);
  assert.equal(cleared.status.maskedUrl, '');
  assert.equal((await historySyncConfigStorage.get()).url, '');
  assert.equal((await historySyncConfigStorage.get()).token, '');
  assert.ok(alarmsCleared.includes(SYNC_ALARM_NAME));
});

test('extensionPageOnly guard blocks sender.tab on all history-sync-* routes', async () => {
  globalThis.chrome = createStorageChromeMock();
  const {createMessageRouter, buildQueueRoutes, extensionPageOnly} = await import('../assets/js/message-router.js');

  const calls = [];
  const historySync = {
    async getPublicStatus() { calls.push('status'); return {enabled: false, configured: false, hasToken: false, backendHint: '', maskedUrl: '', syncIntervalMinutes: 5}; },
    async getSyncState() { return null; },
    async saveConfig() { calls.push('save'); return {status: {}, syncState: null}; },
    async clearConfig() { calls.push('clear'); return {status: {}, syncState: null}; },
    async testConnection() { calls.push('test'); return {ok: true, backend: 'firebase', count: 0, error: ''}; },
    async syncNow() { calls.push('now'); return {ok: true, syncedCount: 0, lastSyncedAt: 1, backend: 'firebase', error: ''}; },
    async syncIfStale() { calls.push('wake'); return {ok: true, skipped: true}; }
  };
  const router = createMessageRouter(buildQueueRoutes({historySync}));
  const syncRoutes = [
    'history-sync-get-status',
    'history-sync-save-config',
    'history-sync-clear-config',
    'history-sync-test',
    'history-sync-now',
    'history-sync-wake'
  ];

  assert.equal(extensionPageOnly({id: 'history-sync-test', tab: {id: 1}}), false);
  assert.equal(extensionPageOnly({id: 'history-sync-test', tab: {id: 1}, url: 'https://example.com/watch'}), false);
  assert.equal(extensionPageOnly({id: 'history-sync-test', tab: {id: 1}, url: 'chrome-extension://history-sync-test/src/pages/popup/overlay.html?surface=overlay'}), true);
  assert.equal(extensionPageOnly({id: 'history-sync-test', tab: {id: 1}, url: 'chrome-extension://history-sync-test/src/pages/popup/index.html?surface=tab'}), true);
  assert.equal(extensionPageOnly({id: 'history-sync-test'}), true);
  assert.equal(extensionPageOnly({id: 'other-ext'}), false);

  for (const type of syncRoutes) {
    let responded = false;
    const handled = router({type}, {id: 'history-sync-test', tab: {id: 42}, url: 'https://example.com/'}, () => { responded = true; });
    assert.equal(handled, false, `${type} must reject web content script sender.tab`);
    assert.equal(responded, false, `${type} must not respond to web content script sender.tab`);
  }
  assert.deepEqual(calls, []);

  // Extension page sender (no tab) succeeds.
  const okRes = await new Promise(resolve => {
    const handled = router({type: 'history-sync-get-status'}, {id: 'history-sync-test'}, resolve);
    assert.equal(handled, true);
  });
  assert.equal(okRes.success, true);

  // Extension overlay iframe / full browser tab sender succeeds.
  const overlayRes = await new Promise(resolve => {
    const handled = router(
      {type: 'history-sync-get-status'},
      {id: 'history-sync-test', tab: {id: 42}, url: 'chrome-extension://history-sync-test/src/pages/popup/overlay.html?surface=overlay'},
      resolve
    );
    assert.equal(handled, true);
  });
  assert.equal(overlayRes.success, true);
  assert.deepEqual(calls, ['status', 'status']);
});

test('timestamped tombstones keep newer local re-download and drop older local record', async () => {
  globalThis.chrome = createStorageChromeMock();
  const {historyStorage} = await import('../assets/js/storage.js');

  await historyStorage.clearAll();
  await historyStorage.addRecord('Redownloaded.mp4', 'https://cdn.test/v1.mp4', 'https://www.pornhub.com/view_video.php?viewkey=keep1', {
    taskId: 'keep-1',
    completedAt: 5000,
    updatedAt: 5000
  });
  await historyStorage.addRecord('OldDelete.mp4', 'https://cdn.test/v2.mp4', 'https://www.pornhub.com/view_video.php?viewkey=drop2', {
    taskId: 'drop-2',
    completedAt: 2000,
    updatedAt: 2000
  });

  const merged = await historyStorage.mergeRecords([], [
    {id: 'keep-1', deletedAt: 3000}, // older delete -> local re-download survives!
    {id: 'drop-2', deletedAt: 4000}  // newer delete -> local record is removed!
  ]);
  assert.deepEqual(merged.map(r => r.id), ['keep-1']);
});

test('detectImageMime sniffs JPEG, PNG, GIF, WebP, AVIF magic bytes and rejects non-images', async () => {
  const {detectImageMime} = await import('../assets/js/offscreen-manager.js');

  assert.equal(detectImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), ''), 'image/jpeg');
  assert.equal(detectImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'application/octet-stream'), 'image/png');
  assert.equal(detectImageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), 'binary/octet-stream'), 'image/gif');
  assert.equal(detectImageMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), ''), 'image/webp');
  assert.equal(detectImageMime(new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]), ''), 'image/avif');
  assert.equal(detectImageMime(new Uint8Array([]), 'image/jpg; charset=utf-8'), 'image/jpeg');
  assert.equal(detectImageMime(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c]), 'text/html'), '');
  assert.equal(detectImageMime(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c]), ''), '');
});

test('deduplication converges across local, Firebase, JSON, and MongoDB mocks with deterministic winner and richest metadata', async () => {
  const {historyDedupeKey, mergeDuplicateRecords, normalizeHistoryUrl} = await import('../assets/js/video-details.js');
  const {createJsonStore, createMongoStore} = await import('../server/history-server.mjs');

  assert.equal(
    normalizeHistoryUrl('https://cdn.test/video.mp4/?token=abc&b=2&a=1&X-Amz-Signature=xyz#frag'),
    'https://cdn.test/video.mp4?a=1&b=2'
  );

  // Local historyStorage.addRecord reuses canonical ID when dedupeKey matches (even with different signed URL tokens).
  globalThis.chrome = createStorageChromeMock();
  const {historyStorage, settingsStorage, historySyncConfigStorage, historySyncStateStorage} = await import('../assets/js/storage.js');
  const {installHistorySync} = await import('../assets/js/history-sync.js');

  await historyStorage.clearAll();
  const rFirst = await historyStorage.addRecord('clip.mp4', 'https://cdn.test/same.mp4?sig=1', 'https://www.pornhub.com/view_video.php?viewkey=dup1', {
    taskId: 'prof-b',
    title: 'Shared Clip',
    thumbnail: '',
    bytes: 0,
    completedAt: 5000,
    updatedAt: 5000
  });
  const rSecond = await historyStorage.addRecord('clip.mp4', 'https://cdn.test/same.mp4?sig=2', 'https://pornhub.com/view_video.php?viewkey=dup1', {
    taskId: 'prof-a',
    creator: 'Creator X',
    thumbnail: 'https://cdn.test/rich.jpg',
    bytes: 9999,
    completedAt: 5000,
    updatedAt: 5000
  });
  assert.equal(rSecond.id, rFirst.id);
  const localRecords = (await historyStorage.get()).records;
  assert.equal(localRecords.length, 1);
  assert.equal(localRecords[0].creator, 'Creator X');
  assert.equal(localRecords[0].thumbnail, 'https://cdn.test/rich.jpg');
  assert.equal(localRecords[0].bytes, 9999);

  // Deterministic tie-break: same updatedAt -> smaller id ('prof-a' < 'prof-b') wins while keeping richest metadata.
  const mergedPair = mergeDuplicateRecords(
    {id: 'prof-b', pageUrl: 'https://www.pornhub.com/view_video.php?viewkey=tie1', updatedAt: 5000, thumbnail: 'https://cdn.test/b.jpg', bytes: 2048},
    {id: 'prof-a', pageUrl: 'https://pornhub.com/view_video.php?viewkey=tie1', updatedAt: 5000, creator: 'Tie Creator', bytes: 0}
  );
  assert.equal(mergedPair.id, 'prof-a');
  assert.equal(mergedPair.thumbnail, 'https://cdn.test/b.jpg');
  assert.equal(mergedPair.creator, 'Tie Creator');
  assert.equal(mergedPair.bytes, 2048);
  assert.equal(mergedPair.dedupeKey, historyDedupeKey(mergedPair));

  // JSON store compacts simultaneous multi-profile duplicates into 1 canonical record.
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mf-dedup-json-'));
  try {
    const store = createJsonStore(path.join(tmpDir, 'history.json'));
    await store.init();
    await store.upsert([
      {id: 'prof-b', pageUrl: 'https://www.pornhub.com/view_video.php?viewkey=json1', videoKey: 'pornhub:viewkey:json1', url: 'https://cdn.test/j.mp4?token=1', completedAt: 5000, updatedAt: 5000, thumbnail: 'https://cdn.test/j.jpg'},
      {id: 'prof-a', pageUrl: 'https://pornhub.com/view_video.php?viewkey=json1', videoKey: 'pornhub:viewkey:json1', url: 'https://cdn.test/j.mp4?token=2', completedAt: 5000, updatedAt: 5000, creator: 'Json Creator', bytes: 4096}
    ]);
    const listed = await store.list();
    assert.equal(listed.records.length, 1);
    assert.equal(listed.records[0].id, 'prof-a');
    assert.equal(listed.records[0].thumbnail, 'https://cdn.test/j.jpg');
    assert.equal(listed.records[0].creator, 'Json Creator');
    assert.equal(listed.records[0].bytes, 4096);
    assert.ok(Array.isArray(listed.deletedEntries));
  } finally {
    await fs.rm(tmpDir, {recursive: true, force: true});
  }

  // MongoDB mock compacts simultaneous multi-profile duplicates into 1 canonical record.
  const {collection, deletesCollection, docs} = createMockMongoCollections();
  const mongoStore = createMongoStore({collection, deletesCollection});
  await mongoStore.init();
  await mongoStore.upsert([
    {id: 'prof-b', videoKey: 'pornhub:viewkey:mongo1', url: 'https://cdn.test/m.mp4?exp=1', completedAt: 6000, updatedAt: 6000, thumbnail: 'https://cdn.test/m.jpg'},
    {id: 'prof-a', videoKey: 'pornhub:viewkey:mongo1', url: 'https://cdn.test/m.mp4?exp=2', completedAt: 6000, updatedAt: 6000, creator: 'Mongo Creator', bytes: 8192}
  ]);
  assert.equal(docs.size, 1);
  const mongoListed = await mongoStore.list();
  assert.equal(mongoListed.records.length, 1);
  assert.equal(mongoListed.records[0].id, 'prof-a');
  assert.equal(mongoListed.records[0].thumbnail, 'https://cdn.test/m.jpg');
  assert.equal(mongoListed.records[0].creator, 'Mongo Creator');
  assert.equal(mongoListed.records[0].bytes, 8192);
  assert.ok(Array.isArray(mongoListed.deletedEntries));

  // Firebase remote duplicate compaction via syncNow().
  const fb = createFirebaseFetchMock({secret: 'dedup-fb'});
  fb.db.records['prof-b'] = {
    id: 'prof-b',
    videoKey: 'pornhub:viewkey:fbdup',
    pageUrl: 'https://www.pornhub.com/view_video.php?viewkey=fbdup',
    url: 'https://cdn.test/f.mp4?sig=1',
    completedAt: 7000,
    updatedAt: 7000,
    thumbnail: 'https://cdn.test/f.jpg',
    bytes: 12345
  };
  fb.db.records['prof-a'] = {
    id: 'prof-a',
    videoKey: 'pornhub:viewkey:fbdup',
    pageUrl: 'https://pornhub.com/view_video.php?viewkey=fbdup',
    url: 'https://cdn.test/f.mp4?sig=2',
    completedAt: 7000,
    updatedAt: 7000,
    creator: 'FB Creator',
    thumbnail: '',
    bytes: 0
  };
  await historyStorage.clearAll();
  await historySyncConfigStorage.set({
    enabled: true,
    url: 'https://dedup-test-default-rtdb.firebaseio.com',
    token: 'dedup-fb',
    syncIntervalMinutes: 5,
    profileInstanceId: 'p1',
    updatedAt: Date.now()
  });
  const sync = installHistorySync({
    historyStorage,
    settingsStorage,
    syncConfigStorage: historySyncConfigStorage,
    syncStateStorage: historySyncStateStorage,
    alarmsApi: {onAlarm: createEvent(), async create() {}, async clear() {}},
    fetchImpl: fb.fetchImpl
  });
  await sync.ready;
  const syncRes = await sync.syncNow();
  assert.equal(syncRes.ok, true);
  assert.equal(Object.keys(fb.db.records).length, 1);
  assert.ok(fb.db.records['prof-a']);
  assert.equal(fb.db.records['prof-b'], undefined);
  assert.equal(fb.db.records['prof-a'].creator, 'FB Creator');
  assert.equal(fb.db.records['prof-a'].thumbnail, 'https://cdn.test/f.jpg');
  assert.equal(fb.db.records['prof-a'].bytes, 12345);
});
