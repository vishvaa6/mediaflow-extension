import test from 'node:test';
import assert from 'node:assert/strict';
import {createHeaderRules, HEADER_RULE_MIN, HEADER_RULE_MAX, stripRestrictedHeaders} from '../assets/js/header-rules.js';
import {createMessageRouter, buildQueueRoutes, sameExtension, offscreenOnly, tabOnly} from '../assets/js/message-router.js';
import {installWindowManager} from '../assets/js/window-manager.js';
import {isBlankNewTabUrl, handleOverlayAction} from '../src/pages/popup/overlay-launch.js';
import {createFileSaver} from '../assets/js/file-saver.js';
import {createOffscreenManager, removeTaskCache} from '../assets/js/offscreen-manager.js';
import {installQueueManager} from '../assets/js/queue-manager.js';
import {formatDuration, taskBytesInfo, estimateTaskEta, summarizeQueueMetrics} from '../assets/js/eta.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return;
    await sleep(5);
  }
  throw Error('Condition timed out');
}

function createEvent() {
  const listeners = new Set();
  return {
    addListener: fn => listeners.add(fn),
    removeListener: fn => listeners.delete(fn),
    emit: (...args) => { for (const fn of [...listeners]) fn(...args); },
    listeners
  };
}

function createChromeMock({sessionRules = [], offscreenRuns = null} = {}) {
  const values = {};
  const rules = new Map(sessionRules.map(rule => [rule.id, rule]));
  const sentMessages = [];
  const downloadsOnChanged = createEvent();
  const runtimeOnMessage = createEvent();
  const local = {
    onChanged: createEvent(),
    async get(keys) {
      return Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys])
          .map(key => [key, structuredClone(values[key])])
          .filter(([, v]) => v !== undefined)
      );
    },
    async set(patch) {
      for (const [k, v] of Object.entries(patch)) values[k] = structuredClone(v);
    }
  };
  const chromeMock = {
    runtime: {
      id: 'ext-test-id',
      lastError: null,
      getURL: path => `chrome-extension://ext-test-id/${path}`,
      onMessage: runtimeOnMessage,
      sendMessage: async message => {
        sentMessages.push(message);
        if (message.type === 'mf-offscreen-command' && message.command === 'snapshot') {
          return {ok: true, runs: offscreenRuns || []};
        }
        return {ok: true};
      }
    },
    storage: {local, onChanged: createEvent()},
    offscreen: {
      hasDocument: async () => offscreenRuns !== null,
      createDocument: async () => {}
    },
    downloads: {
      onChanged: downloadsOnChanged,
      download: (_opts, cb) => cb(1),
      search: async () => [],
      pause: async () => {},
      resume: async () => {},
      cancel: async () => {}
    },
    declarativeNetRequest: {
      getSessionRules: async () => [...rules.values()],
      updateSessionRules: async ({addRules = [], removeRuleIds = []} = {}) => {
        for (const r of addRules) rules.set(r.id, r);
        for (const id of removeRuleIds) rules.delete(id);
      }
    }
  };
  return {chromeMock, rules, sentMessages, values};
}

async function createQueueHarness(initialTasks = [], {limit = 2, sessionRules = [], offscreenRuns = null, savedState = {}} = {}) {
  const {chromeMock, rules, sentMessages, values} = createChromeMock({sessionRules, offscreenRuns});
  globalThis.chrome = chromeMock;
  if (Object.keys(savedState).length) await chromeMock.storage.local.set(savedState);
  let list = structuredClone(initialTasks);
  const engines = [];
  const patches = [];
  class MockHls {
    constructor(cb) {
      this.cb = cb;
      this.tsUrlList = ['seg'];
      this.pauses = 0;
      this.resumes = 0;
      this.destroyed = null;
      engines.push(this);
    }
    start() { this.started = true; }
    async pauseSoft() { this.pauses++; }
    resume() { this.resumes++; }
    getBytesReceived() { return 500; }
    destroy(removeFile) { this.destroyed = removeFile; }
  }
  const queueListeners = [];
  const queueStorage = {
    get: async () => ({tasks: structuredClone(list)}),
    getSnapshot: () => ({tasks: list}),
    subscribe: fn => queueListeners.push(fn),
    enqueue: async value => {
      const id = String(list.length + 100);
      list.push({...value, id, status: 'queued', createdAt: Number(id), opfsCacheFileName: id});
      queueListeners.forEach(fn => fn());
      return id;
    },
    updateTask: async (id, value) => {
      patches.push({id, value: structuredClone(value)});
      list = list.map(t => t.id === id ? {...t, ...value} : t);
      queueListeners.forEach(fn => fn());
    },
    removeTask: async id => {
      list = list.filter(t => t.id !== id);
      queueListeners.forEach(fn => fn());
    }
  };
  const subscribers = [];
  const manager = installQueueManager({
    queueStorage,
    historyStorage: {get: async () => ({records: []}), addRecord: async () => {}},
    settingsStorage: {
      get: async () => ({maxConcurrentTasks: limit, maxPendingTasks: 0}),
      subscribe: fn => subscribers.push(fn)
    },
    HlsDownloader: MockHls,
    registerBlob() {},
    bindBlob() {},
    clearBlob() {},
    formatFilename: n => n,
    withSubdir: n => n
  });
  await manager.ready;
  return {
    manager,
    engines,
    patches,
    rules,
    sentMessages,
    values,
    chromeMock,
    tasks: () => list,
    setLimit: async nextLimit => {
      limit = nextLimit;
      for (const fn of subscribers) fn();
      await manager.schedule();
    }
  };
}

function sendRuntime(chromeMock, message, sender) {
  return new Promise(resolve => {
    let responded = false;
    let isAsync = false;
    const respond = value => {
      if (!responded) {
        responded = true;
        resolve({handled: true, value});
      }
    };
    for (const listener of chromeMock.runtime.onMessage.listeners) {
      if (listener(message, sender, respond) === true) isAsync = true;
    }
    if (!isAsync && !responded) resolve({handled: false, value: undefined});
  });
}

// --- header-rules.js tests ---

test('header-rules adds, filters, releases, and cleans up rules via withHeaders', async () => {
  const {chromeMock, rules} = createChromeMock();
  globalThis.chrome = chromeMock;
  const headerRules = createHeaderRules();

  await assert.rejects(() => headerRules.addHeaders('javascript:alert(1)', {Referer: 'https://a.test'}), /Invalid request URL/);
  assert.equal(await headerRules.addHeaders('https://cdn.test/v.mp4', {'X-Safe': 'ok', Referer: 'bad\r\ninject'}), 0);
  assert.equal(rules.size, 0);

  const id = await headerRules.addHeaders('https://cdn.test/v.mp4', {
    Referer: 'https://site.test/watch',
    Origin: 'https://site.test',
    Cookie: 'a=1',
    'User-Agent': 'ignored'
  });
  assert.ok(id >= HEADER_RULE_MIN && id < HEADER_RULE_MAX);
  assert.equal(headerRules.activeIds.has(id), true);
  assert.equal(rules.size, 1);
  assert.deepEqual(rules.get(id).action.requestHeaders.map(h => h.header), ['Referer', 'Origin', 'Cookie']);

  await headerRules.releaseHeaders(id);
  assert.equal(rules.size, 0);
  assert.equal(headerRules.activeIds.has(id), false);

  // Releasing unknown/already-released IDs is a safe no-op.
  await headerRules.releaseHeaders(id);
  await headerRules.releaseHeaders(0);

  // withHeaders strips restricted headers and always releases on throw.
  const stripped = stripRestrictedHeaders({Referer: 'https://site.test', Origin: 'https://site.test', Cookie: 'a=1', Accept: '*/*'});
  assert.equal(stripped.has('Referer'), false);
  assert.equal(stripped.has('Origin'), false);
  assert.equal(stripped.has('Cookie'), false);
  assert.equal(stripped.get('Accept'), '*/*');

  let seenRuleId = 0;
  await assert.rejects(
    headerRules.withHeaders('https://cdn.test/fail.mp4', {Referer: 'https://site.test', Accept: 'text/plain'}, async (clean, ruleId) => {
      seenRuleId = ruleId;
      assert.equal(clean.has('Referer'), false);
      assert.equal(clean.get('Accept'), 'text/plain');
      assert.equal(rules.has(ruleId), true);
      throw Error('network boom');
    }),
    /network boom/
  );
  assert.ok(seenRuleId >= HEADER_RULE_MIN);
  assert.equal(rules.has(seenRuleId), false);
  assert.equal(headerRules.activeIds.has(seenRuleId), false);
});

test('header-rules sweepOrphanRules removes only stale rules in range and tolerates missing DNR APIs', async () => {
  const stale1 = HEADER_RULE_MIN + 10;
  const stale2 = HEADER_RULE_MIN + 20;
  const adoptedId = HEADER_RULE_MIN + 30;
  const foreignRuleId = 42;
  const upperOutOfRange = HEADER_RULE_MAX;

  const {chromeMock, rules} = createChromeMock({
    sessionRules: [
      {id: stale1},
      {id: stale2},
      {id: adoptedId},
      {id: foreignRuleId},
      {id: upperOutOfRange}
    ]
  });
  globalThis.chrome = chromeMock;
  const headerRules = createHeaderRules();
  const activeId = await headerRules.addHeaders('https://cdn.test/active.mp4', {Referer: 'https://site.test'});
  headerRules.adopt([adoptedId]);

  const removed = await headerRules.sweepOrphanRules();
  assert.deepEqual(removed.sort((a, b) => a - b), [stale1, stale2]);
  assert.equal(rules.has(stale1), false);
  assert.equal(rules.has(stale2), false);
  assert.equal(rules.has(activeId), true);
  assert.equal(rules.has(adoptedId), true);
  assert.equal(rules.has(foreignRuleId), true);
  assert.equal(rules.has(upperOutOfRange), true);

  // Adopted rule can be released cleanly later.
  await headerRules.releaseHeaders(adoptedId);
  assert.equal(rules.has(adoptedId), false);

  // Missing declarativeNetRequest or getSessionRules safely no-ops.
  globalThis.chrome = {};
  assert.deepEqual(await createHeaderRules().sweepOrphanRules(), []);
  globalThis.chrome = {declarativeNetRequest: {updateSessionRules: async () => {}}};
  assert.deepEqual(await createHeaderRules().sweepOrphanRules(), []);
});

test('queue-manager startup sweeps orphaned DNR session rules while keeping active offscreen rules', async () => {
  const orphanId = HEADER_RULE_MIN + 55;
  const externalId = 99;
  const h = await createQueueHarness([], {
    limit: 1,
    sessionRules: [{id: orphanId}, {id: externalId}]
  });
  assert.equal(h.rules.has(orphanId), false, 'stale rule in queue range must be swept on startup');
  assert.equal(h.rules.has(externalId), true, 'rules outside queue range must not be removed');
});

// --- message-router.js tests ---

test('message-router sender guards enforce sameExtension, offscreenOnly, and tabOnly', async () => {
  const {chromeMock} = createChromeMock();
  globalThis.chrome = chromeMock;

  assert.equal(sameExtension({id: 'ext-test-id'}), true);
  assert.equal(sameExtension({}), true);
  assert.equal(sameExtension({id: 'other-ext'}), false);

  assert.equal(offscreenOnly({url: 'chrome-extension://ext-test-id/src/pages/offscreen/index.html'}), true);
  assert.equal(offscreenOnly({url: 'chrome-extension://ext-test-id/src/pages/offscreen/index.html', tab: {id: 1}}), false);
  assert.equal(offscreenOnly({url: 'chrome-extension://ext-test-id/src/pages/popup/index.html'}), false);
  assert.equal(offscreenOnly({url: 'https://evil.test/src/pages/offscreen/index.html'}), false);
  assert.equal(offscreenOnly({}), false);

  assert.equal(tabOnly({tab: {id: 5}}), true);
  assert.equal(tabOnly({tab: {id: '5'}}), false);
  assert.equal(tabOnly({}), false);

  // Missing getURL fails closed for offscreenOnly.
  globalThis.chrome = {runtime: {id: 'ext-test-id'}};
  assert.equal(offscreenOnly({url: 'chrome-extension://ext-test-id/src/pages/offscreen/index.html'}), false);
  globalThis.chrome = chromeMock;

  const calls = [];
  const router = createMessageRouter({
    'offscreen-secret': {guard: offscreenOnly, handle: async msg => { calls.push(msg); return {secret: 1}; }},
    'tab-only': {guard: tabOnly, handle: async (_msg, sender) => ({tabId: sender.tab.id})},
    'sync-op': {sync: true, handle: () => ({success: true, fast: true})},
    'raw-ok': {raw: true, handle: async () => ({text: 'hello'})},
    'raw-fail': {raw: true, handle: async () => { throw Error('raw boom'); }},
    'sync-throw': () => { throw Error('sync failure'); }
  });

  // Foreign extension blocked.
  let responded = false;
  assert.equal(router({type: 'sync-op'}, {id: 'foreign'}, () => { responded = true; }), false);
  assert.equal(responded, false);

  // Non-offscreen blocked on offscreenOnly route.
  assert.equal(router({type: 'offscreen-secret'}, {id: 'ext-test-id', url: 'chrome-extension://ext-test-id/src/pages/popup/index.html'}, () => { responded = true; }), false);
  assert.equal(router({type: 'offscreen-secret'}, {id: 'ext-test-id', tab: {id: 1}, url: 'chrome-extension://ext-test-id/src/pages/offscreen/index.html'}, () => { responded = true; }), false);
  assert.equal(calls.length, 0);
  assert.equal(responded, false);

  // Valid offscreen accepted.
  const offRes = await new Promise(resolve => {
    const ret = router({type: 'offscreen-secret'}, {id: 'ext-test-id', url: 'chrome-extension://ext-test-id/src/pages/offscreen/index.html'}, resolve);
    assert.equal(ret, true);
  });
  assert.deepEqual(offRes, {success: true, secret: 1});
  assert.equal(calls.length, 1);

  // Sync route responds synchronously and returns false.
  let syncVal;
  assert.equal(router({type: 'sync-op'}, {id: 'ext-test-id'}, v => { syncVal = v; }), false);
  assert.deepEqual(syncVal, {success: true, fast: true});

  // Raw routes preserve {ok: true/false}.
  const rawOk = await new Promise(resolve => {
    assert.equal(router({type: 'raw-ok'}, {id: 'ext-test-id'}, resolve), true);
  });
  assert.deepEqual(rawOk, {ok: true, text: 'hello'});

  const rawFail = await new Promise(resolve => {
    assert.equal(router({type: 'raw-fail'}, {id: 'ext-test-id'}, resolve), true);
  });
  assert.deepEqual(rawFail, {ok: false, error: 'raw boom'});

  // Sync throw inside async route is caught and converted to {success: false}.
  const syncErr = await new Promise(resolve => {
    assert.equal(router({type: 'sync-throw'}, {id: 'ext-test-id'}, resolve), true);
  });
  assert.equal(syncErr.success, false);
  assert.equal(syncErr.error, 'sync failure');

  // Unknown type returns false.
  assert.equal(router({type: 'does-not-exist'}, {id: 'ext-test-id'}, () => { responded = true; }), false);
  assert.equal(responded, false);
});

test('queue-manager message router rejects non-offscreen senders on privileged offscreen commands', async () => {
  const h = await createQueueHarness([]);
  const popupSender = {id: 'ext-test-id', url: 'chrome-extension://ext-test-id/src/pages/popup/index.html'};
  const tabSender = {id: 'ext-test-id', tab: {id: 7}, url: 'chrome-extension://ext-test-id/src/pages/offscreen/index.html'};
  const offscreenSender = {id: 'ext-test-id', url: 'chrome-extension://ext-test-id/src/pages/offscreen/index.html'};
  const foreignSender = {id: 'attacker-ext', url: 'chrome-extension://ext-test-id/src/pages/offscreen/index.html'};

  for (const type of ['mf-header-add', 'mf-header-release', 'mf-run-rpc', 'mf-run-event']) {
    assert.equal((await sendRuntime(h.chromeMock, {type, url: 'https://cdn.test/a.mp4', headers: {Referer: 'https://site.test'}}, popupSender)).handled, false);
    assert.equal((await sendRuntime(h.chromeMock, {type, url: 'https://cdn.test/a.mp4', headers: {Referer: 'https://site.test'}}, tabSender)).handled, false);
    assert.equal((await sendRuntime(h.chromeMock, {type, url: 'https://cdn.test/a.mp4', headers: {Referer: 'https://site.test'}}, foreignSender)).handled, false);
  }
  assert.equal((await sendRuntime(h.chromeMock, {type: 'download-queue-snapshot'}, foreignSender)).handled, false);

  const added = await sendRuntime(h.chromeMock, {type: 'mf-header-add', url: 'https://cdn.test/a.mp4', headers: {Referer: 'https://site.test'}}, offscreenSender);
  assert.equal(added.handled, true);
  assert.equal(added.value.success, true);
  assert.ok(added.value.result >= HEADER_RULE_MIN);

  const released = await sendRuntime(h.chromeMock, {type: 'mf-header-release', id: added.value.result}, offscreenSender);
  assert.equal(released.handled, true);
  assert.equal(released.value.success, true);
  assert.equal(h.rules.size, 0);
});

// --- file-saver.js tests ---

test('file-saver always revokes blob URL, clears blob registry, and removes onChanged listener in a single finally', async () => {
  async function runSaveCase({downloadImpl, searchImpl, entry, formatFilename = (n, ext) => `${n}.${ext}`}) {
    const {chromeMock, sentMessages} = createChromeMock();
    chromeMock.runtime.sendMessage = async msg => {
      sentMessages.push(msg);
      if (msg.type === 'OPFS_TO_BLOB_URL') return {ok: true, blobUrl: 'blob:ext/video-1'};
      return {ok: true};
    };
    const cancelled = [];
    chromeMock.downloads.download = downloadImpl;
    chromeMock.downloads.search = searchImpl || (async () => [{id: 10, state: 'in_progress'}]);
    chromeMock.downloads.cancel = async id => cancelled.push(id);
    globalThis.chrome = chromeMock;

    const registered = [], bound = [], cleared = [], progresses = [];
    const saver = createFileSaver({
      ensureOffscreen: async () => {},
      registerBlob: (url, name) => registered.push([url, name]),
      bindBlob: (id, url) => bound.push([id, url]),
      clearBlob: url => cleared.push(url),
      formatFilename,
      withSubdir: name => name,
      notify: msg => chromeMock.runtime.sendMessage(msg)
    });
    return {saver, chromeMock, sentMessages, registered, bound, cleared, progresses, cancelled};
  }

  // 1. Complete via onChanged.
  {
    const ctx = await runSaveCase({
      downloadImpl: (_opts, cb) => {
        cb(10);
        setTimeout(() => ctx.chromeMock.downloads.onChanged.emit({id: 10, state: {current: 'complete'}}), 5);
      }
    });
    await ctx.saver.saveFile({opfsFileName: 'cache-1', fileName: 'clip', format: 'mp4', downloadSubdir: '', bytesReceived: 100, onProgress: p => ctx.progresses.push(p)});
    assert.deepEqual(ctx.registered, [['blob:ext/video-1', 'clip.mp4']]);
    assert.deepEqual(ctx.bound, [[10, 'blob:ext/video-1']]);
    assert.deepEqual(ctx.cleared, ['blob:ext/video-1']);
    assert.equal(ctx.chromeMock.downloads.onChanged.listeners.size, 0);
    assert.deepEqual(ctx.sentMessages.filter(m => m.type === 'revoke-blob-url'), [{type: 'revoke-blob-url', blobUrl: 'blob:ext/video-1'}]);
    assert.equal(ctx.progresses[0].chromeDownloadId, 10);
  }

  // 2. Interrupted via onChanged.
  {
    const ctx = await runSaveCase({
      downloadImpl: (_opts, cb) => {
        cb(11);
        setTimeout(() => ctx.chromeMock.downloads.onChanged.emit({id: 11, state: {current: 'interrupted'}, error: {current: 'USER_CANCELED'}}), 5);
      }
    });
    await assert.rejects(ctx.saver.saveFile({opfsFileName: 'cache-2', fileName: 'clip', format: 'mp4'}), /USER_CANCELED/);
    assert.deepEqual(ctx.cleared, ['blob:ext/video-1']);
    assert.equal(ctx.chromeMock.downloads.onChanged.listeners.size, 0);
    assert.equal(ctx.sentMessages.filter(m => m.type === 'revoke-blob-url').length, 1);
  }

  // 3. chrome.runtime.lastError during download().
  {
    const ctx = await runSaveCase({
      downloadImpl: (_opts, cb) => {
        ctx.chromeMock.runtime.lastError = {message: 'Download blocked'};
        cb(undefined);
        ctx.chromeMock.runtime.lastError = null;
      }
    });
    await assert.rejects(ctx.saver.saveFile({opfsFileName: 'cache-3', fileName: 'clip', format: 'mp4'}), /Download blocked/);
    assert.deepEqual(ctx.cleared, ['blob:ext/video-1']);
    assert.equal(ctx.chromeMock.downloads.onChanged.listeners.size, 0);
    assert.equal(ctx.sentMessages.filter(m => m.type === 'revoke-blob-url').length, 1);
  }

  // 4. Synchronous throw from downloads.download().
  {
    const ctx = await runSaveCase({
      downloadImpl: () => { throw Error('sync download failure'); }
    });
    await assert.rejects(ctx.saver.saveFile({opfsFileName: 'cache-4', fileName: 'clip', format: 'mp4'}), /sync download failure/);
    assert.deepEqual(ctx.cleared, ['blob:ext/video-1']);
    assert.equal(ctx.chromeMock.downloads.onChanged.listeners.size, 0);
    assert.equal(ctx.sentMessages.filter(m => m.type === 'revoke-blob-url').length, 1);
  }

  // 5. Entry deleted while download callback is pending.
  {
    const entry = {deleted: false};
    const ctx = await runSaveCase({
      entry,
      downloadImpl: (_opts, cb) => {
        entry.deleted = true;
        cb(12);
      }
    });
    await assert.rejects(ctx.saver.saveFile({opfsFileName: 'cache-5', fileName: 'clip', format: 'mp4', entry}), /Batch cancelled/);
    assert.deepEqual(ctx.cancelled, [12]);
    assert.deepEqual(ctx.cleared, ['blob:ext/video-1']);
    assert.equal(ctx.chromeMock.downloads.onChanged.listeners.size, 0);
    assert.equal(ctx.sentMessages.filter(m => m.type === 'revoke-blob-url').length, 1);
  }
});

test('file-saver handleDownloadChange handles recovered download pause, interrupt, and complete', async () => {
  let tasks = [
    {id: 't1', format: 'mp4', chromeDownloadId: 77, cachedBytes: 128, status: 'downloading', retryAt: 9999, retryAttempt: 1},
    {id: 't2', format: 'mp4', chromeDownloadId: 88, cachedBytes: 256, status: 'downloading'}
  ];
  const patched = [], failedCalls = [], recorded = [], removedCaches = [];
  let scheduled = 0;
  const active = new Map();
  const saver = createFileSaver({
    ensureOffscreen: async () => {},
    formatFilename: n => n,
    withSubdir: n => n,
    notify: async () => {},
    queueStorage: {
      get: async () => ({tasks: structuredClone(tasks)}),
      removeTask: async id => { tasks = tasks.filter(t => t.id !== id); }
    },
    active,
    useOffscreen: false,
    patch: async (id, val) => { patched.push({id, val}); tasks = tasks.map(t => t.id === id ? {...t, ...val} : t); },
    completed: async () => {},
    failed: async (task, entry, error) => failedCalls.push({id: task.id, error: error.message, hasEntry: active.get(task.id) === entry}),
    recordCompletion: async task => recorded.push(task.id),
    removeTaskCache: async task => removedCaches.push(task.id),
    schedule: () => { scheduled++; }
  });

  await saver.handleDownloadChange({id: 77, paused: {current: true}});
  assert.equal(tasks.find(t => t.id === 't1').status, 'paused');
  assert.equal(tasks.find(t => t.id === 't1').retryAt, undefined);

  await saver.handleDownloadChange({id: 77, state: {current: 'interrupted'}, error: {current: 'DISK_FULL'}});
  assert.deepEqual(failedCalls, [{id: 't1', error: 'DISK_FULL', hasEntry: true}]);

  await saver.handleDownloadChange({id: 88, state: {current: 'complete'}});
  assert.deepEqual(recorded, ['t2']);
  assert.deepEqual(removedCaches, ['t2']);
  assert.equal(tasks.some(t => t.id === 't2'), false);
  assert.equal(scheduled, 1);
});

// --- offscreen-manager.js tests ---

test('offscreen-manager deduplicates ensureOffscreen and cleans task caches', async () => {
  let creates = 0;
  let releaseCreate;
  globalThis.chrome = {
    offscreen: {
      hasDocument: async () => false,
      createDocument: () => new Promise(resolve => { creates++; releaseCreate = resolve; })
    }
  };
  const mgr = createOffscreenManager();
  const p1 = mgr.ensureOffscreen();
  const p2 = mgr.ensureOffscreen();
  await until(() => creates === 1);
  releaseCreate();
  await Promise.all([p1, p2]);
  assert.equal(creates, 1);

  const removed = [];
  const prevStorage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {getDirectory: async () => ({removeEntry: async name => removed.push(name)})}
  });
  try {
    await removeTaskCache({format: 'mp4', opfsCacheFileName: 'raw.mp4', outputCacheFileName: 'converted.mp4'});
    assert.deepEqual(removed, ['converted.mp4', 'raw.mp4']);
  } finally {
    if (prevStorage) Object.defineProperty(navigator, 'storage', prevStorage);
    else delete navigator.storage;
  }
});

// --- queue-manager.js retrying transitions & needsSourceRefresh ---

const makeTask = (id, extra = {}) => ({
  id,
  url: `https://example.test/${id}.m3u8`,
  pageUrl: `https://example.test/watch/${id}`,
  format: 'm3u8',
  status: 'queued',
  createdAt: Number(id),
  opfsCacheFileName: id,
  ...extra
});

test('queue-manager retrying progress flushes immediately, preserves progress, and clears on active progress', async () => {
  const h = await createQueueHarness([makeTask('1')], {limit: 1});
  assert.equal(h.tasks()[0].status, 'downloading');

  // Seed normal progress first (let debounce flush).
  h.engines[0].cb.onProgress({progress: 45, finishNum: 9, targetSegment: 20, bytesReceived: 4096});
  await until(() => h.tasks()[0].progress === 45);

  // Trigger retrying without passing progress/finishNum/targetSegment/bytesReceived.
  const retryAt = Date.now() + 8000;
  h.engines[0].cb.onProgress({
    retrying: true,
    retryAt,
    retryAttempt: 1,
    retryMax: 4,
    retryError: 'HTTP 429: Too Many Requests'
  });

  // Must flush immediately (critical), not after 200ms debounce.
  await sleep(10);
  const retryingTask = h.tasks()[0];
  assert.equal(retryingTask.status, 'retrying');
  assert.equal(retryingTask.retryAt, retryAt);
  assert.equal(retryingTask.retryAttempt, 1);
  assert.equal(retryingTask.retryMax, 4);
  assert.equal(retryingTask.retryError, 'HTTP 429: Too Many Requests');
  assert.equal(retryingTask.progress, 45, 'retrying event must preserve existing progress');
  assert.equal(retryingTask.finishNum, 9, 'retrying event must preserve existing finishNum');
  assert.equal(retryingTask.targetSegment, 20, 'retrying event must preserve existing targetSegment');
  assert.equal(retryingTask.cachedBytes, 4096, 'retrying event must preserve existing bytes');
  assert.equal(retryingTask.downloadSpeed, 0);
  assert.equal(retryingTask.speedFormatted, '');

  // Second retry attempt updates metadata immediately.
  const retryAt2 = Date.now() + 16000;
  h.engines[0].cb.onProgress({
    retrying: true,
    retryAt: retryAt2,
    retryAttempt: 2,
    retryMax: 4,
    retryError: 'HTTP 503'
  });
  await sleep(10);
  assert.equal(h.tasks()[0].status, 'retrying');
  assert.equal(h.tasks()[0].retryAttempt, 2);
  assert.equal(h.tasks()[0].retryAt, retryAt2);
  assert.equal(h.tasks()[0].retryError, 'HTTP 503');

  // Normal active progress restores status to downloading and clears retry fields immediately.
  h.engines[0].cb.onProgress({progress: 50, finishNum: 10, targetSegment: 20, bytesReceived: 5120});
  await sleep(10);
  const resumedTask = h.tasks()[0];
  assert.equal(resumedTask.status, 'downloading');
  assert.equal(resumedTask.retryAt, undefined);
  assert.equal(resumedTask.retryAttempt, undefined);
  assert.equal(resumedTask.retryMax, undefined);
  assert.equal(resumedTask.retryError, undefined);
  assert.equal(resumedTask.progress, 50);

  await h.manager.remove('1');
});

test('queue-manager treats retrying as active for concurrency, pause, limit reduction, cancel, and batch pause', async () => {
  const h = await createQueueHarness([makeTask('1'), makeTask('2')], {limit: 1});
  assert.equal(h.engines.length, 1);
  h.engines[0].cb.onProgress({retrying: true, retryAt: Date.now() + 5000, retryAttempt: 1, retryMax: 4, retryError: 'HTTP 503'});
  await sleep(10);
  assert.equal(h.tasks().find(t => t.id === '1').status, 'retrying');

  // Concurrency: task 2 must NOT start while task 1 is retrying under limit=1.
  await h.manager.schedule();
  assert.equal(h.engines.length, 1);
  assert.equal(h.tasks().find(t => t.id === '2').status, 'queued');

  // Lowering limit to 0 suspends retrying task to queued and clears retry fields.
  await h.setLimit(0);
  assert.equal(h.tasks().find(t => t.id === '1').status, 'queued');
  assert.equal(h.tasks().find(t => t.id === '1').retryAt, undefined);
  assert.equal(h.tasks().find(t => t.id === '1').retryAttempt, undefined);
  assert.equal(h.tasks().find(t => t.id === '1').retryMax, undefined);
  assert.equal(h.tasks().find(t => t.id === '1').retryError, undefined);

  // Restore limit=1, re-enter retrying, then manually pause.
  await h.setLimit(1);
  await until(() => h.tasks().find(t => t.id === '1').status === 'downloading');
  h.engines[0].cb.onProgress({retrying: true, retryAt: Date.now() + 5000, retryAttempt: 2, retryMax: 4, retryError: 'TIMEOUT'});
  await sleep(10);
  assert.equal(h.tasks().find(t => t.id === '1').status, 'retrying');

  await h.manager.pause('1');
  const paused1 = h.tasks().find(t => t.id === '1');
  assert.equal(paused1.status, 'paused');
  assert.equal(paused1.retryAt, undefined);
  assert.equal(paused1.retryAttempt, undefined);
  assert.equal(paused1.retryMax, undefined);
  assert.equal(paused1.retryError, undefined);

  // Late retrying progress while paused must NOT flip paused task to retrying.
  h.engines[0].cb.onProgress({retrying: true, retryAt: Date.now() + 9000, retryAttempt: 3, retryMax: 4, retryError: 'late'});
  await sleep(10);
  assert.equal(h.tasks().find(t => t.id === '1').status, 'paused');

  // Task 2 started when task 1 paused; put task 2 into retrying and remove it.
  await until(() => h.engines.length === 2);
  h.engines[1].cb.onProgress({retrying: true, retryAt: Date.now() + 5000, retryAttempt: 1, retryMax: 4, retryError: 'HTTP 429'});
  await sleep(10);
  assert.equal(h.tasks().find(t => t.id === '2').status, 'retrying');
  await h.manager.remove('2');
  assert.equal(h.tasks().some(t => t.id === '2'), false);
  await h.manager.remove('1');
});

test('batch pause pauses retrying batch tasks and clears their retry metadata', async () => {
  const batch = {id: 'batch-retry', profileKey: 'creator', status: 'complete', total: 1, processed: 1, enqueued: 1, skipped: 0, failed: 0};
  const h = await createQueueHarness([makeTask('1', {batchId: 'batch-retry'})], {limit: 1, savedState: {profileBatchState: batch}});
  h.engines[0].cb.onProgress({retrying: true, retryAt: Date.now() + 5000, retryAttempt: 1, retryMax: 4, retryError: 'HTTP 429'});
  await sleep(10);
  assert.equal(h.tasks()[0].status, 'retrying');

  const res = await sendRuntime(h.chromeMock, {type: 'profile-batch-pause', batchId: 'batch-retry'}, {id: 'ext-test-id'});
  assert.equal(res.value.success, true);
  assert.equal(h.tasks()[0].status, 'paused');
  assert.equal(h.tasks()[0].batchPausedBy, 'batch-retry');
  assert.equal(h.tasks()[0].retryAt, undefined);
  assert.equal(h.tasks()[0].retryAttempt, undefined);
  await h.manager.remove('1');
});

test('failed() clears retry fields and records needsSourceRefresh without altering error messages', async () => {
  const h = await createQueueHarness([makeTask('1'), makeTask('2')], {limit: 2});
  h.engines[0].cb.onProgress({retrying: true, retryAt: Date.now() + 5000, retryAttempt: 2, retryMax: 4, retryError: 'HTTP 503'});
  await sleep(10);
  assert.equal(h.tasks().find(t => t.id === '1').status, 'retrying');

  // Source-refresh error (403 / explicit needsSourceRefresh).
  h.engines[0].cb.onError(Object.assign(Error('HTTP 403: access denied'), {status: 403, code: 'HTTP', needsSourceRefresh: true}));
  await until(() => h.tasks().find(t => t.id === '1')?.status === 'error');
  const t1 = h.tasks().find(t => t.id === '1');
  assert.equal(t1.error, 'HTTP 403: access denied');
  assert.equal(t1.needsSourceRefresh, true);
  assert.equal(t1.retryAt, undefined);
  assert.equal(t1.retryAttempt, undefined);
  assert.equal(t1.retryMax, undefined);
  assert.equal(t1.retryError, undefined);

  // Generic permanent error must NOT set needsSourceRefresh.
  h.engines[1].cb.onError(Error('Unsupported container'));
  await until(() => h.tasks().find(t => t.id === '2')?.status === 'error');
  const t2 = h.tasks().find(t => t.id === '2');
  assert.equal(t2.error, 'Unsupported container');
  assert.equal(t2.needsSourceRefresh, undefined);

  // Resuming clears needsSourceRefresh.
  await h.manager.resume('1');
  assert.equal(h.tasks().find(t => t.id === '1').needsSourceRefresh, undefined);

  await h.manager.remove('1');
  await h.manager.remove('2');
});

test('startup recovery resets orphaned retrying tasks to queued and clears stale retry metadata', async () => {
  const h = await createQueueHarness([
    makeTask('1', {
      status: 'retrying',
      retryAt: Date.now() + 10000,
      retryAttempt: 3,
      retryMax: 4,
      retryError: 'HTTP 503'
    })
  ], {limit: 0});
  const recovered = h.tasks()[0];
  assert.equal(recovered.status, 'queued');
  assert.equal(recovered.retryAt, undefined);
  assert.equal(recovered.retryAttempt, undefined);
  assert.equal(recovered.retryMax, undefined);
  assert.equal(recovered.retryError, undefined);
});

test('completed() clears retry fields on active entry and removes task from queue', async () => {
  const h = await createQueueHarness([makeTask('1')], {limit: 1});
  const entry = h.manager.active.get('1');
  h.engines[0].cb.onProgress({retrying: true, retryAt: Date.now() + 5000, retryAttempt: 1, retryMax: 4, retryError: 'HTTP 429'});
  await sleep(10);
  assert.equal(entry.task.status, 'retrying');
  h.engines[0].cb.onComplete();
  await until(() => h.tasks().length === 0);
  assert.equal(entry.task.retryAt, undefined);
  assert.equal(entry.task.retryAttempt, undefined);
  assert.equal(entry.task.retryMax, undefined);
  assert.equal(entry.task.retryError, undefined);
});

test('startup recovery adopts a live offscreen run in retrying state and preserves its adopted DNR rules', async () => {
  const adoptedRuleId = HEADER_RULE_MIN + 77;
  const orphanRuleId = HEADER_RULE_MIN + 88;
  const retryAt = Date.now() + 12000;
  const {chromeMock, rules} = createChromeMock({
    sessionRules: [{id: adoptedRuleId}, {id: orphanRuleId}],
    offscreenRuns: [{
      taskId: '1',
      runId: 'run-retrying-1',
      state: 'running',
      bytes: 2048,
      ruleIds: [adoptedRuleId],
      task: {format: 'm3u8', downloadSubdir: ''},
      progress: {phase: 'retrying', retrying: true, retryAt, retryAttempt: 2, retryMax: 4, retryError: 'HTTP 429', progress: 35}
    }]
  });
  globalThis.chrome = chromeMock;

  let tasks = [makeTask('1', {status: 'downloading'})];
  const manager = installQueueManager({
    queueStorage: {
      get: async () => ({tasks: structuredClone(tasks)}),
      updateTask: async (id, patch) => { tasks = tasks.map(t => t.id === id ? {...t, ...patch} : t); },
      removeTask: async id => { tasks = tasks.filter(t => t.id !== id); }
    },
    historyStorage: {get: async () => ({records: []}), addRecord: async () => {}},
    settingsStorage: {get: async () => ({maxConcurrentTasks: 2}), subscribe() {}},
    registerBlob() {},
    bindBlob() {},
    clearBlob() {},
    formatFilename: n => n,
    withSubdir: n => n
  });
  await manager.ready;

  assert.equal(rules.has(adoptedRuleId), true, 'live offscreen rule must be adopted and kept');
  assert.equal(rules.has(orphanRuleId), false, 'stale orphaned rule must be swept');
  assert.equal(tasks[0].status, 'retrying');
  assert.equal(tasks[0].retryAt, retryAt);
  assert.equal(tasks[0].retryAttempt, 2);
  assert.equal(tasks[0].retryMax, 4);
  assert.equal(tasks[0].retryError, 'HTTP 429');

  // Subsequent non-retrying progress from offscreen restores downloading and clears retry fields.
  const offscreenSender = {id: 'ext-test-id', url: 'chrome-extension://ext-test-id/src/pages/offscreen/index.html'};
  await sendRuntime(chromeMock, {
    type: 'mf-run-event',
    taskId: '1',
    runId: 'run-retrying-1',
    event: 'progress',
    data: {phase: 'downloading', retrying: false, progress: 40, bytesReceived: 3072}
  }, offscreenSender);
  await until(() => tasks[0].status === 'downloading');
  assert.equal(tasks[0].retryAt, undefined);
  assert.equal(tasks[0].retryAttempt, undefined);
  assert.equal(tasks[0].retryMax, undefined);
  assert.equal(tasks[0].retryError, undefined);
});

// --- New Tab Launch, Window Manager & Unblessed Iframe Router Routes ---

test('isBlankNewTabUrl and handleOverlayAction launch MediaFlow tab directly on New Tabs and non-site pages without stalling on openPopup', async () => {
  for (const blankUrl of [
    'chrome://newtab/',
    'chrome://newtab',
    'brave://newtab/',
    'chrome://new-tab-page/',
    'chrome://new-tab-page-third-party/',
    'edge://newtab/',
    'vivaldi://newtab/',
    'opera://newtab/',
    'opera://startpage/',
    'chrome-search://local-ntp/local-ntp.html',
    'about:newtab',
    'about:blank'
  ]) {
    assert.equal(isBlankNewTabUrl(blankUrl), true, blankUrl);
  }
  for (const nonBlankUrl of ['https://example.test/', 'chrome://settings/', 'chrome://version/', 'brave://settings/', '']) {
    assert.equal(isBlankNewTabUrl(nonBlankUrl), false, nonBlankUrl);
  }

  const prevChrome = globalThis.chrome;
  try {
    const calls = [];
    const openTabs = [];
    globalThis.chrome = {
      runtime: {
        getURL: p => `chrome-extension://ext-id/${p}`,
        getContexts: async () => []
      },
      action: {
        setPopup: async opts => calls.push(['setPopup', opts]),
        openPopup: async opts => calls.push(['openPopup', opts])
      },
      tabs: {
        get: async id => openTabs.find(t => t.id === id) || {id, windowId: 1, url: ''},
        query: async () => openTabs,
        update: async (id, opts) => {
          calls.push(['tabs.update', id, opts]);
          return {id, ...opts};
        },
        create: async opts => {
          calls.push(['tabs.create', opts]);
          return {id: 99, ...opts};
        }
      }
    };

    // 1. brave://newtab/ updates the blank tab directly without calling openPopup.
    const resultBrave = await handleOverlayAction({id: 12, windowId: 1, url: 'brave://newtab/'});
    assert.equal(resultBrave, 'tab');
    assert.deepEqual(calls, [
      ['tabs.update', 12, {url: 'chrome-extension://ext-id/src/pages/popup/index.html?surface=tab', active: true}]
    ]);

    // 2. chrome://new-tab-page/ updates in-place directly.
    calls.length = 0;
    const resultNtp = await handleOverlayAction({id: 14, windowId: 1, url: 'chrome://new-tab-page/'});
    assert.equal(resultNtp, 'tab');
    assert.deepEqual(calls, [
      ['tabs.update', 14, {url: 'chrome-extension://ext-id/src/pages/popup/index.html?surface=tab', active: true}]
    ]);

    // 3. Empty url resolves via chrome.tabs.get and navigates in-place if still empty.
    calls.length = 0;
    const resultEmpty = await handleOverlayAction({id: 15, windowId: 1, url: ''});
    assert.equal(resultEmpty, 'tab');
    assert.deepEqual(calls, [
      ['tabs.update', 15, {url: 'chrome-extension://ext-id/src/pages/popup/index.html?surface=tab', active: true}]
    ]);

    // 4. Non-blank internal page (brave://settings/) opens a new MediaFlow tab directly without calling openPopup.
    calls.length = 0;
    const resultSettings = await handleOverlayAction({id: 18, windowId: 1, url: 'brave://settings/'});
    assert.equal(resultSettings, 'tab');
    assert.deepEqual(calls, [
      ['tabs.create', {url: 'chrome-extension://ext-id/src/pages/popup/index.html?surface=tab', active: true}]
    ]);

    // 5. Blocked http(s) page tries openPopup (with 0 contexts fallback) then creates tab.
    calls.length = 0;
    const resultBlockedHttp = await handleOverlayAction({id: 19, windowId: 1, url: 'https://blocked.test/page'});
    assert.equal(resultBlockedHttp, 'tab');
    assert.deepEqual(calls, [
      ['setPopup', {tabId: 19, popup: 'src/pages/popup/index.html?surface=popup'}],
      ['openPopup', {windowId: 1}],
      ['setPopup', {tabId: 19, popup: ''}],
      ['tabs.create', {url: 'chrome-extension://ext-id/src/pages/popup/index.html?surface=tab', active: true}]
    ]);

    // 6. Legacy environments without chrome.tabs.create or update return 'popup-on-next-click'.
    globalThis.chrome.tabs = {};
    assert.equal(await handleOverlayAction({id: 21, windowId: 1, url: 'chrome://version/'}), 'popup-on-next-click');
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('windowManager.remember and source() preserve source tab and fall back to most recently accessed http(s) tab', async () => {
  const prevChrome = globalThis.chrome;
  const savedStorage = {};
  const tabsList = [
    {id: 1, windowId: 10, url: 'chrome://newtab/', active: false, lastAccessed: 5000},
    {id: 2, windowId: 10, url: 'https://older.test/watch', active: false, lastAccessed: 1000},
    {id: 3, windowId: 10, url: 'https://recent.test/video', active: false, lastAccessed: 4000},
    {id: 4, windowId: 10, url: 'chrome-extension://ext-id/src/pages/popup/index.html?surface=tab', active: true, lastAccessed: 6000}
  ];
  globalThis.chrome = {
    storage: {
      local: {
        get: async key => ({[key]: savedStorage[key]}),
        set: async patch => Object.assign(savedStorage, patch)
      }
    },
    runtime: {
      sendMessage: async () => ({})
    },
    tabs: {
      get: async id => {
        const found = tabsList.find(t => t.id === id);
        if (!found) throw Error('No tab');
        return found;
      },
      query: async query => {
        if (query.active && query.windowId != null) return tabsList.filter(t => t.active && t.windowId === query.windowId);
        if (query.windowId != null) return tabsList.filter(t => t.windowId === query.windowId);
        return tabsList;
      },
      onActivated: {addListener() {}},
      onUpdated: {addListener() {}},
      onRemoved: {addListener() {}}
    },
    windows: {
      get: async id => ({id, type: 'normal'}),
      onFocusChanged: {addListener() {}}
    }
  };
  try {
    const wm = installWindowManager();
    // Active tab is index.html?surface=tab and nothing remembered yet -> picks most recent http(s) tab (#3)
    const fallback = await wm.source(10);
    assert.equal(fallback.tab?.id, 3);
    assert.equal(fallback.tab?.url, 'https://recent.test/video');

    // Explicit remember(2) overrides to tab #2 even when tab #4 is active
    const remembered = await wm.remember(2);
    assert.equal(remembered?.id, 2);
    const afterRemember = await wm.source(10);
    assert.equal(afterRemember.tab?.id, 2);

    // Remembering a non-http(s) tab is ignored
    assert.equal(await wm.remember(4), null);
    assert.equal((await wm.source(10)).tab?.id, 2);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('message-router handles open-extension-tab, mf-tab-get, and mf-tab-send with sameExtension guard', async () => {
  const prevChrome = globalThis.chrome;
  const tabUrl = 'chrome-extension://ext-id/src/pages/popup/index.html?surface=tab';
  let openTabs = [{id: 5, windowId: 1, url: 'https://video.test/watch'}];
  const rememberedIds = [];
  const createdTabs = [];
  const updatedTabs = [];
  const sentToTabs = [];

  globalThis.chrome = {
    runtime: {
      id: 'ext-id',
      lastError: null,
      getURL: p => `chrome-extension://ext-id/${p}`
    },
    tabs: {
      query: async ({windowId} = {}) => openTabs.filter(t => windowId == null || t.windowId === windowId),
      get: async id => openTabs.find(t => t.id === id) || null,
      create: async opts => {
        const tab = {id: 50 + createdTabs.length, windowId: opts.windowId ?? 1, ...opts};
        createdTabs.push(tab);
        openTabs.push(tab);
        return tab;
      },
      update: async (id, opts) => {
        updatedTabs.push({id, opts});
        const found = openTabs.find(t => t.id === id);
        if (found) Object.assign(found, opts);
        return found;
      },
      sendMessage: (tabId, payload, cb) => {
        sentToTabs.push({tabId, payload});
        cb({videoInfos: [{videoUrl: 'https://cdn.test/v.mp4', format: 'mp4', quality: 720}]});
      }
    }
  };
  try {
    const routes = buildQueueRoutes({
      getReady: async () => {},
      active: new Map(),
      windowManager: {
        source: async () => ({tab: openTabs[0]}),
        remember: async id => { rememberedIds.push(id); }
      },
      discovery: {snapshot: () => [], report() {}},
      headerRules: {},
      offscreen: {},
      profileBatch: {},
      queueStorage: {get: async () => ({tasks: []})},
      historyStorage: {get: async () => ({records: []})},
      settingsStorage: {get: async () => ({})},
      admit: async () => '1',
      serial: async (_id, fn) => fn(),
      pause: async () => {},
      resume: async () => {},
      remove: async () => {},
      patch: async () => {},
      schedule: async () => {},
      getSchedulingPromise: () => null,
      fetchResource: async () => '',
      fetchText: async () => '',
      notify: () => {}
    });
    const router = createMessageRouter(routes);
    const dispatch = (msg, sender = {id: 'ext-id', tab: {id: 5, windowId: 1}}) =>
      new Promise(resolve => {
        const handled = router(msg, sender, response => resolve({handled, response}));
        if (!handled) resolve({handled: false, response: undefined});
      });

    // Foreign sender rejected
    assert.equal((await dispatch({type: 'open-extension-tab', sourceTabId: 5}, {id: 'evil'})).handled, false);
    assert.equal((await dispatch({type: 'mf-tab-get', tabId: 5}, {id: 'evil'})).handled, false);
    assert.equal((await dispatch({type: 'mf-tab-send', tabId: 5, payload: {command: 'get_video_info'}}, {id: 'evil'})).handled, false);

    // rememberOnly records sourceTabId without opening a tab
    const remOnly = await dispatch({type: 'open-extension-tab', sourceTabId: 5, rememberOnly: true}, {id: 'ext-id'});
    assert.equal(remOnly.response.success, true);
    assert.deepEqual(rememberedIds, [5]);
    assert.equal(createdTabs.length, 0);

    // First open-extension-tab creates index.html?surface=tab
    const opened = await dispatch({type: 'open-extension-tab', sourceTabId: 5}, {id: 'ext-id', tab: {id: 5, windowId: 1}});
    assert.equal(opened.response.success, true);
    assert.equal(opened.response.tab.url, tabUrl);
    assert.equal(createdTabs.length, 1);

    // Second open-extension-tab focuses existing tab instead of creating a duplicate
    const focused = await dispatch({type: 'open-extension-tab', sourceTabId: 5}, {id: 'ext-id', tab: {id: 5, windowId: 1}});
    assert.equal(focused.response.success, true);
    assert.equal(createdTabs.length, 1);
    assert.deepEqual(updatedTabs, [{id: 50, opts: {active: true}}]);

    // mf-tab-get & mf-tab-send proxy for unblessed overlay iframes
    const gotTab = await dispatch({type: 'mf-tab-get', tabId: 5}, {id: 'ext-id'});
    assert.equal(gotTab.response.success, true);
    assert.equal(gotTab.response.tab.url, 'https://video.test/watch');

    const sentTab = await dispatch({type: 'mf-tab-send', tabId: 5, payload: {command: 'get_video_info'}}, {id: 'ext-id'});
    assert.equal(sentTab.response.success, true);
    assert.equal(sentTab.response.result.videoInfos[0].videoUrl, 'https://cdn.test/v.mp4');
    assert.deepEqual(sentToTabs, [{tabId: 5, payload: {command: 'get_video_info'}}]);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

// --- autoResumePaused & historySync / visitedTracker queue-manager & router tests ---

async function createAutoResumeHarness(initialTasks, {limit = 1, autoResumePaused = false, savedState = {}, historySync = null, visitedTracker = null} = {}) {
  const {chromeMock} = createChromeMock();
  globalThis.chrome = chromeMock;
  if (Object.keys(savedState).length) await chromeMock.storage.local.set(savedState);
  let list = structuredClone(initialTasks);
  const engines = [];
  const addedRecords = [];
  const removedHistory = [];
  let clearedHistory = 0;

  class MockHls {
    constructor(cb) {
      this.cb = cb;
      this.tsUrlList = ['seg'];
      engines.push(this);
    }
    start() { this.started = true; }
    async pauseSoft() {}
    resume() {}
    getBytesReceived() { return 256; }
    destroy() {}
  }

  const queueStorage = {
    get: async () => ({tasks: structuredClone(list)}),
    getSnapshot: () => ({tasks: list}),
    subscribe() {},
    enqueue: async value => {
      const id = String(list.length + 100);
      list.push({...value, id, status: 'queued', createdAt: Number(id), opfsCacheFileName: id});
      return id;
    },
    updateTask: async (id, value) => {
      list = list.map(t => t.id === id ? {...t, ...value} : t);
    },
    removeTask: async id => {
      list = list.filter(t => t.id !== id);
    }
  };
  const historyStorage = {
    get: async () => ({records: addedRecords}),
    addRecord: async (fileName, url, pageUrl, metadata = {}) => {
      const rec = {id: metadata.taskId || String(addedRecords.length + 1), fileName, url, pageUrl, ...metadata, updatedAt: Date.now()};
      addedRecords.push(rec);
      return rec;
    },
    removeRecord: async id => { removedHistory.push(id); },
    clearAll: async () => { clearedHistory++; }
  };

  let currentAutoResume = autoResumePaused;
  let currentLimit = limit;
  const manager = installQueueManager({
    queueStorage,
    historyStorage,
    settingsStorage: {
      get: async () => ({maxConcurrentTasks: currentLimit, maxPendingTasks: 0, autoResumePaused: currentAutoResume}),
      subscribe() {}
    },
    visitedTracker,
    historySync,
    HlsDownloader: MockHls,
    registerBlob() {},
    bindBlob() {},
    clearBlob() {},
    formatFilename: n => n,
    withSubdir: n => n
  });
  await manager.ready;
  return {
    manager,
    engines,
    chromeMock,
    tasks: () => list,
    addedRecords,
    removedHistory,
    getClearedHistory: () => clearedHistory,
    setAutoResume: v => { currentAutoResume = v; },
    setLimitValue: v => { currentLimit = v; }
  };
}

test('autoResumePaused OFF leaves paused tasks paused on completion', async () => {
  const h = await createAutoResumeHarness([
    makeTask('1', {createdAt: 1}),
    makeTask('2', {status: 'paused', createdAt: 2})
  ], {limit: 1, autoResumePaused: false});

  assert.equal(h.engines.length, 1);
  h.engines[0].cb.onComplete();
  await until(() => h.tasks().length === 1);
  await sleep(20);
  assert.equal(h.tasks()[0].status, 'paused');
  assert.equal(h.engines.length, 1);
  await h.manager.remove('2');
});

test('autoResumePaused ON resumes only the oldest eligible paused task on completion, respecting queued priority and batch pauses', async () => {
  const batch = {id: 'paused-batch', profileKey: 'creator', status: 'complete', batchPaused: true, total: 1, processed: 1, enqueued: 1, skipped: 0, failed: 0};
  const h = await createAutoResumeHarness([
    makeTask('1', {createdAt: 1}),
    makeTask('2', {status: 'paused', batchId: 'paused-batch', createdAt: 2}),
    makeTask('3', {status: 'paused', createdAt: 3}),
    makeTask('4', {status: 'paused', createdAt: 4})
  ], {limit: 1, autoResumePaused: true, savedState: {profileBatchState: batch}});

  assert.equal(h.engines.length, 1);
  h.engines[0].cb.onComplete();
  await until(() => h.tasks().find(t => t.id === '3')?.status === 'downloading');
  assert.equal(h.tasks().find(t => t.id === '2').status, 'paused', 'batch-paused task must be skipped');
  assert.equal(h.tasks().find(t => t.id === '4').status, 'paused', 'only 1 paused task resumes per completion');

  // If a queued task is already waiting, it claims the freed slot and paused task 4 stays paused.
  await h.manager.pause('4').catch(() => {});
  h.tasks().push(makeTask('5', {status: 'queued', createdAt: 5}));
  h.engines[1].cb.onComplete();
  await until(() => h.tasks().find(t => t.id === '5')?.status === 'downloading');
  await sleep(20);
  assert.equal(h.tasks().find(t => t.id === '4').status, 'paused', 'queued tasks must claim slots before paused tasks');

  await h.manager.remove('5');
  await h.manager.remove('4');
  await h.manager.remove('2');
});

test('autoResumePaused does NOT trigger on failed() or remove() or when limit is 0', async () => {
  const h = await createAutoResumeHarness([
    makeTask('1', {createdAt: 1}),
    makeTask('2', {createdAt: 2}),
    makeTask('3', {status: 'paused', createdAt: 3})
  ], {limit: 2, autoResumePaused: true});

  assert.equal(h.engines.length, 2);
  // Permanent failure must not auto-resume task 3.
  h.engines[0].cb.onError(Object.assign(Error('HTTP 403'), {status: 403, code: 'HTTP'}));
  await until(() => h.tasks().find(t => t.id === '1')?.status === 'error');
  await sleep(20);
  assert.equal(h.tasks().find(t => t.id === '3').status, 'paused');

  // Manual remove must not auto-resume task 3.
  await h.manager.remove('2');
  await sleep(20);
  assert.equal(h.tasks().find(t => t.id === '3').status, 'paused');

  // Limit 0 prevents auto-resume even if another task completes.
  h.setLimitValue(0);
  h.tasks().push(makeTask('4', {status: 'queued', createdAt: 4}));
  // Re-enable limit=1 temporarily to start task 4, then drop limit=0 before completion.
  h.setLimitValue(1);
  await h.manager.schedule();
  await until(() => h.engines.length === 3);
  h.setLimitValue(0);
  h.engines[2].cb.onComplete();
  await until(() => !h.tasks().some(t => t.id === '4'));
  await sleep(20);
  assert.equal(h.tasks().find(t => t.id === '3').status, 'paused');

  await h.manager.remove('1');
  await h.manager.remove('3');
});

test('queue-manager & message-router hook historySync (non-blocking) and visitedTracker routes', async () => {
  const pushed = [];
  const deleted = [];
  let cleared = 0;
  const historySync = {
    async pushRecord(rec) { pushed.push(rec); throw Error('offline'); },
    async pushDelete(id) { deleted.push(id); throw Error('offline'); },
    async pushClear() { cleared++; },
    async testConnection({url, token}) { return {ok: true, backend: 'json', count: url && token ? 2 : 0, error: ''}; },
    async syncNow() { return {ok: true, syncedCount: 3, lastSyncedAt: 12345, backend: 'json', error: ''}; }
  };
  const visitedTracker = {
    async checkVisitedVideos(urls) { return {visitedKeys: urls.map(u => `key:${u}`)}; }
  };

  const h = await createAutoResumeHarness([makeTask('1')], {limit: 1, historySync, visitedTracker});
  h.engines[0].cb.onComplete();
  await until(() => h.tasks().length === 0);
  assert.equal(h.addedRecords.length, 1);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].id, '1');

  const visitedRes = await sendRuntime(h.chromeMock, {type: 'check-visited-videos', urls: ['https://a.test/v1']}, {id: 'ext-test-id'});
  assert.equal(visitedRes.value.success, true);
  assert.deepEqual(visitedRes.value.visitedKeys, ['key:https://a.test/v1']);

  const testRes = await sendRuntime(h.chromeMock, {type: 'history-sync-test', url: 'http://127.0.0.1:4789', token: 'abc'}, {id: 'ext-test-id'});
  assert.equal(testRes.value.ok, true);
  assert.equal(testRes.value.backend, 'json');
  assert.equal(testRes.value.count, 2);

  const syncRes = await sendRuntime(h.chromeMock, {type: 'history-sync-now'}, {id: 'ext-test-id'});
  assert.equal(syncRes.value.ok, true);
  assert.equal(syncRes.value.syncedCount, 3);

  const delRes = await sendRuntime(h.chromeMock, {type: 'download-history-remove', recordId: 'rec-99'}, {id: 'ext-test-id'});
  assert.equal(delRes.value.success, true);
  assert.deepEqual(h.removedHistory, ['rec-99']);
  assert.deepEqual(deleted, ['rec-99']);

  const clearRes = await sendRuntime(h.chromeMock, {type: 'download-history-clear'}, {id: 'ext-test-id'});
  assert.equal(clearRes.value.success, true);
  assert.equal(h.getClearedHistory(), 1);
  assert.equal(cleared, 1);
});

test('queue-manager persists totalBytes and totalBytesEstimated on progress and locks exact size when outputBytes arrives', async () => {
  const h = await createQueueHarness([makeTask('1')], {limit: 1});
  assert.equal(h.tasks()[0].status, 'downloading');

  h.engines[0].cb.onProgress({
    progress: 25,
    finishNum: 5,
    targetSegment: 20,
    bytesReceived: 250000,
    totalBytes: 1000000.4,
    totalBytesEstimated: true
  });
  await until(() => h.tasks()[0].totalBytes === 1000000);
  assert.equal(h.tasks()[0].totalBytes, 1000000);
  assert.equal(h.tasks()[0].totalBytesEstimated, true);

  h.engines[0].cb.onProgress({
    progress: 94,
    phase: 'saving',
    isFileDownloading: true,
    bytesReceived: 980000,
    outputBytes: 980000,
    outputCacheFileName: '1.converted.mp4'
  });
  await sleep(10);
  assert.equal(h.tasks()[0].totalBytes, 980000);
  assert.equal(h.tasks()[0].outputBytes, 980000);
  assert.equal(h.tasks()[0].totalBytesEstimated, false);

  await h.manager.remove('1');
});

test('eta.js formatDuration, taskBytesInfo, estimateTaskEta, and summarizeQueueMetrics handle all edge cases', () => {
  // formatDuration
  assert.equal(formatDuration(0), '');
  assert.equal(formatDuration(-5), '');
  assert.equal(formatDuration(NaN), '');
  assert.equal(formatDuration(Infinity), '');
  assert.equal(formatDuration(100 * 86400), '');
  assert.equal(formatDuration(0.4), '< 1s');
  assert.equal(formatDuration(42), '42s');
  assert.equal(formatDuration(185), '3m 05s');
  assert.equal(formatDuration(4320), '1h 12m');
  assert.equal(formatDuration(2 * 86400 + 4 * 3600), '2d 4h');

  // taskBytesInfo
  assert.deepEqual(
    taskBytesInfo({fetchedBytes: 400, totalBytes: 1000, totalBytesEstimated: false}),
    {downloadedBytes: 400, totalBytes: 1000, estimated: false, remainingBytes: 600}
  );
  // Clamps downloadedBytes <= totalBytes
  assert.deepEqual(
    taskBytesInfo({fetchedBytes: 1200, totalBytes: 1000, totalBytesEstimated: true}),
    {downloadedBytes: 1000, totalBytes: 1000, estimated: true, remainingBytes: 0}
  );
  // outputReady / outputBytes locks exact size
  assert.deepEqual(
    taskBytesInfo({fetchedBytes: 900, totalBytes: 1200, totalBytesEstimated: true, outputBytes: 1050, outputReady: true}),
    {downloadedBytes: 1050, totalBytes: 1050, estimated: false, remainingBytes: 0}
  );
  // Legacy HLS fallback via finishNum / targetSegment
  assert.deepEqual(
    taskBytesInfo({format: 'm3u8', cachedBytes: 500, finishNum: 2, targetSegment: 10}),
    {downloadedBytes: 500, totalBytes: 2500, estimated: true, remainingBytes: 2000}
  );

  // estimateTaskEta
  assert.equal(estimateTaskEta({status: 'error', totalBytes: 1000, downloadSpeed: 100}), null);
  assert.equal(estimateTaskEta({status: 'retrying', totalBytes: 1000, downloadSpeed: 100}), null);
  assert.equal(estimateTaskEta({status: 'downloading', phase: 'saving', totalBytes: 1000, downloadSpeed: 100}), null);
  assert.equal(estimateTaskEta({status: 'downloading', phase: 'converting', totalBytes: 1000, downloadSpeed: 100}), null);
  assert.equal(estimateTaskEta({status: 'downloading', isFileDownloading: true, totalBytes: 1000, downloadSpeed: 100}), null);
  assert.deepEqual(
    estimateTaskEta({status: 'downloading', fetchedBytes: 200, totalBytes: 1000, downloadSpeed: 200}),
    {seconds: 4, estimated: false, basedOnQueueSpeed: false}
  );
  // Undershooting HLS estimate falls back to segment average when segments remain
  assert.deepEqual(
    estimateTaskEta({status: 'downloading', format: 'm3u8', fetchedBytes: 1200, totalBytes: 1000, totalBytesEstimated: true, finishNum: 5, targetSegment: 10, downloadSpeed: 100}),
    {seconds: 10, estimated: true, basedOnQueueSpeed: false}
  );
  // Queued/paused with fallbackSpeed
  assert.deepEqual(
    estimateTaskEta({status: 'queued', totalBytes: 1000}, {fallbackSpeed: 250}),
    {seconds: 4, estimated: true, basedOnQueueSpeed: true}
  );
  assert.deepEqual(
    estimateTaskEta({status: 'paused', cachedBytes: 200, totalBytes: 1000}, {fallbackSpeed: 200}),
    {seconds: 4, estimated: true, basedOnQueueSpeed: true}
  );
  assert.equal(estimateTaskEta({status: 'queued', totalBytes: 1000}, {fallbackSpeed: 0}), null);

  // summarizeQueueMetrics: parallel-aware max(slowestActiveEta, totalRemaining / aggregateSpeed)
  const parallel = summarizeQueueMetrics([
    {status: 'downloading', fetchedBytes: 0, totalBytes: 1000, downloadSpeed: 100}, // 10s
    {status: 'downloading', fetchedBytes: 0, totalBytes: 200, downloadSpeed: 10},   // 20s (slowest)
    {status: 'paused', fetchedBytes: 0, totalBytes: 5000, downloadSpeed: 0},        // excluded from ETA
    {status: 'error', fetchedBytes: 0, totalBytes: 9000, downloadSpeed: 0}          // excluded from ETA & size
  ]);
  assert.equal(parallel.aggregateSpeed, 110);
  assert.equal(parallel.avgActiveSpeed, 55);
  assert.equal(parallel.activeTransferCount, 2);
  assert.equal(parallel.totalKnownBytes, 6200);
  assert.equal(parallel.sizedCount, 3);
  assert.equal(parallel.unsizedCount, 0);
  assert.equal(parallel.totalEtaSeconds, 20);
  assert.equal(parallel.totalEtaPartial, false);

  // With queued sized + unsized tasks
  const withQueued = summarizeQueueMetrics([
    {status: 'downloading', fetchedBytes: 0, totalBytes: 1000, downloadSpeed: 100}, // 10s
    {status: 'queued', totalBytes: 2000},                                           // adds 2000B -> 3000/100 = 30s
    {status: 'queued', totalBytes: 0}                                               // unsized -> partial = true
  ]);
  assert.equal(withQueued.totalEtaSeconds, 30);
  assert.equal(withQueued.totalEtaEstimated, true);
  assert.equal(withQueued.totalEtaPartial, true);
  assert.equal(withQueued.totalBytesPartial, true);
  assert.equal(withQueued.sizedCount, 2);
  assert.equal(withQueued.unsizedCount, 1);
});
