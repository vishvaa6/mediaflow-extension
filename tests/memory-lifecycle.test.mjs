import test from 'node:test';
import assert from 'node:assert/strict';

function createEvent() {
  const listeners = new Set();
  return {
    addListener(fn) { listeners.add(fn); },
    removeListener(fn) { listeners.delete(fn); },
    hasListener(fn) { return listeners.has(fn); },
    emit(...args) {
      let result;
      for (const fn of [...listeners]) result = fn(...args);
      return result;
    },
    get size() { return listeners.size; },
    listeners
  };
}

function createStorageChromeMock() {
  const values = {};
  const onChanged = createEvent();
  const localChanged = createEvent();
  let setCalls = 0;
  const local = {
    onChanged: localChanged,
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(
        list
          .map(k => [k, structuredClone(values[k])])
          .filter(([, v]) => v !== undefined)
      );
    },
    async set(patch) {
      setCalls++;
      const changes = {};
      for (const [k, v] of Object.entries(patch)) {
        changes[k] = {oldValue: structuredClone(values[k]), newValue: structuredClone(v)};
        values[k] = structuredClone(v);
      }
      localChanged.emit(changes);
      onChanged.emit(changes, 'local');
    }
  };
  return {
    runtime: {
      id: 'memory-lifecycle-test',
      onMessage: createEvent(),
      sendMessage: async () => ({ok: true})
    },
    storage: {local, onChanged},
    values,
    getSetCalls: () => setCalls,
    resetSetCalls: () => { setCalls = 0; }
  };
}

test('createBlobFilenameAssigner always calls suggest, ignores foreign downloads, and detaches when empty', async () => {
  const {createBlobFilenameAssigner} = await import('../assets/js/blob-filename.js');
  const onDeterminingFilename = createEvent();
  const downloadsApi = {onDeterminingFilename};
  const runtimeId = 'mf-ext-id';

  const assigner = createBlobFilenameAssigner({downloadsApi, runtimeId, ttlMs: 60_000});
  assert.equal(onDeterminingFilename.size, 0, 'listener should not attach until a blob is registered');

  const blobUrl = 'blob:chrome-extension://mf-ext-id/file-1';
  const blobUrlKeepAlive = 'blob:chrome-extension://mf-ext-id/file-keepalive';
  assigner.registerBlob(blobUrl, 'Videos/clip.mp4');
  assigner.registerBlob(blobUrlKeepAlive, 'Videos/other.mp4');
  assert.equal(onDeterminingFilename.size, 1, 'listener attaches when blob is registered');

  // Foreign extension download: must call suggest() with no override and not leak state.
  let foreignSuggested = null;
  onDeterminingFilename.emit(
    {id: 9001, url: 'https://other.example/file.zip', byExtensionId: 'other-ext-id'},
    arg => { foreignSuggested = arg === undefined ? 'default' : arg; }
  );
  assert.equal(foreignSuggested, 'default', 'foreign downloads must still invoke suggest()');

  // Matching extension blob download resolves filename and calls suggest({filename}).
  let ownSuggested = null;
  onDeterminingFilename.emit(
    {id: 42, url: blobUrl, byExtensionId: runtimeId},
    arg => { ownSuggested = arg; }
  );
  assert.deepEqual(ownSuggested, {filename: 'Videos/clip.mp4', conflictAction: 'uniquify'});

  // Duplicate event for same downloadId while listener is active still calls suggest() without crashing.
  let dupSuggested = false;
  onDeterminingFilename.emit(
    {id: 42, url: blobUrl, byExtensionId: runtimeId},
    () => { dupSuggested = true; }
  );
  assert.equal(dupSuggested, true, 'repeated onDeterminingFilename must still invoke suggest()');

  // Bind + clearBlob must purge both byUrl and byDownloadId and detach listener once all blobs are cleared.
  assigner.bindBlob(42, blobUrl, 'Videos/clip.mp4');
  assigner.clearBlob(blobUrl, 42);
  assigner.clearBlob(blobUrlKeepAlive);
  assert.equal(onDeterminingFilename.size, 0, 'listener must detach once all tracked blobs are cleared');

  // Register and clear before filename event also detaches cleanly.
  const blobUrl2 = 'blob:chrome-extension://mf-ext-id/file-2';
  assigner.registerBlob(blobUrl2, 'clip2.mp4');
  assigner.bindBlob(43, blobUrl2, 'clip2.mp4');
  assert.equal(onDeterminingFilename.size, 1);
  assigner.clearBlob(blobUrl2);
  assert.equal(onDeterminingFilename.size, 0, 'clearBlob(blobUrl) must purge linked byDownloadId entries too');
});

test('offscreen downloads terminate workers immediately on ready/error and bound drop() pause handshake', async () => {
  const prevChrome = globalThis.chrome;
  const prevWorker = globalThis.Worker;

  const onMessage = createEvent();
  const sentMessages = [];
  const workers = [];

  class FakeWorker {
    constructor() {
      this.posted = [];
      this.terminated = 0;
      this.onmessage = null;
      this.onerror = null;
      workers.push(this);
    }
    postMessage(msg) {
      this.posted.push(msg);
    }
    terminate() {
      this.terminated++;
    }
  }

  globalThis.Worker = FakeWorker;
  globalThis.chrome = {
    runtime: {
      id: 'offscreen-test-id',
      onMessage,
      async sendMessage(msg) {
        sentMessages.push(msg);
        return {success: true};
      }
    }
  };

  try {
    const mod = await import('../assets/js/offscreen-downloads.js');
    const install = mod.installOffscreenDownloads || mod.createOffscreenDownloads;
    assert.equal(typeof install, 'function');

    const runsCounts = [];
    const controller = install({
      onRunsChange: count => runsCounts.push(count),
      pauseTimeoutMs: 60
    });

    const dispatch = message => new Promise(resolve => {
      let responded = false;
      const respond = res => {
        if (!responded) {
          responded = true;
          resolve(res);
        }
      };
      const isAsync = onMessage.emit(message, {id: 'offscreen-test-id'}, respond);
      if (!isAsync && !responded) resolve(undefined);
    });

    // 1. Start task -> worker emits 'ready' -> worker.terminate() called immediately before drop.
    const start1 = await dispatch({
      type: 'mf-offscreen-command',
      command: 'start',
      runId: 'run-1',
      task: {id: 'task-ready', url: 'https://cdn.test/a.mp4'}
    });
    assert.equal(start1.ok, true);
    assert.equal(workers.length, 1);
    const w1 = workers[0];
    assert.equal(w1.terminated, 0);

    await w1.onmessage({data: {event: 'ready', output: {fileName: 'a.mp4'}}});
    assert.equal(w1.terminated, 1, 'worker must be terminated immediately upon ready event');
    if (typeof controller?.activeCount === 'function') {
      assert.equal(controller.activeCount(), 1, 'run metadata remains until drop()');
    }
    const drop1 = await dispatch({type: 'mf-offscreen-command', command: 'drop', taskId: 'task-ready'});
    assert.equal(drop1.ok, true);
    if (typeof controller?.activeCount === 'function') {
      assert.equal(controller.activeCount(), 0);
    }

    // 2. Start task -> worker emits 'error' -> worker.terminate() called immediately.
    const start2 = await dispatch({
      type: 'mf-offscreen-command',
      command: 'start',
      runId: 'run-2',
      task: {id: 'task-error', url: 'https://cdn.test/b.mp4'}
    });
    assert.equal(start2.ok, true);
    const w2 = workers[1];
    await w2.onmessage({data: {event: 'error', error: {message: 'boom'}}});
    assert.equal(w2.terminated, 1, 'worker must be terminated immediately upon error event');
    await dispatch({type: 'mf-offscreen-command', command: 'drop', taskId: 'task-error'});

    // 3. Start hung task -> concurrent drop() calls must resolve within bounded timeout even if worker never replies 'paused'.
    const start3 = await dispatch({
      type: 'mf-offscreen-command',
      command: 'start',
      runId: 'run-3',
      task: {id: 'task-hung', url: 'https://cdn.test/c.mp4'}
    });
    assert.equal(start3.ok, true);
    const w3 = workers[2];

    const startedAt = Date.now();
    const [drop3a, drop3b] = await Promise.all([
      dispatch({type: 'mf-offscreen-command', command: 'drop', taskId: 'task-hung'}),
      dispatch({type: 'mf-offscreen-command', command: 'drop', taskId: 'task-hung'})
    ]);
    const elapsed = Date.now() - startedAt;
    assert.equal(drop3a.ok, true);
    assert.equal(drop3b.ok, true);
    assert.ok(w3.terminated >= 1, 'hung worker must be terminated after pause timeout');
    assert.ok(elapsed < 6500, `bounded drop timeout took too long (${elapsed}ms)`);
  } finally {
    globalThis.chrome = prevChrome;
    globalThis.Worker = prevWorker;
  }
});

test('createOffscreenManager closes idle offscreen document after timeout and respects busy status', async () => {
  const prevChrome = globalThis.chrome;
  let hasDoc = false;
  let createCalls = 0;
  let closeCalls = 0;
  let offscreenIdle = false;

  globalThis.chrome = {
    offscreen: {
      async hasDocument() { return hasDoc; },
      async createDocument() { createCalls++; hasDoc = true; },
      async closeDocument() { closeCalls++; hasDoc = false; }
    },
    runtime: {
      async sendMessage(msg) {
        if (msg?.type === 'offscreen-idle-status') {
          return {ok: true, idle: offscreenIdle, runs: offscreenIdle ? 0 : 1, blobs: 0, fetches: 0, keepalives: 0};
        }
        return {ok: true};
      }
    }
  };

  try {
    const {createOffscreenManager} = await import('../assets/js/offscreen-manager.js');
    const manager = createOffscreenManager({idleTimeoutMs: 40});

    await manager.ensureOffscreen();
    assert.equal(createCalls, 1);
    assert.equal(hasDoc, true);

    // When offscreen reports busy, idle timer must NOT close the document.
    manager.scheduleIdleClose?.();
    await new Promise(r => setTimeout(r, 90));
    assert.equal(closeCalls, 0, 'busy offscreen document must not be closed');
    assert.equal(hasDoc, true);

    // When offscreen reports idle, idle timer closes the document cleanly.
    offscreenIdle = true;
    manager.scheduleIdleClose?.();
    await new Promise(r => setTimeout(r, 90));
    assert.equal(closeCalls, 1, 'idle offscreen document must be closed after timeout');
    assert.equal(hasDoc, false);

    // Subsequent ensureOffscreen recreates cleanly.
    await manager.ensureOffscreen();
    assert.equal(createCalls, 2);
    assert.equal(hasDoc, true);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('visited-index deduplicates consecutive writes for the same URL and avoids self-echo Set rebuilds', async () => {
  const {createVisitedIndex} = await import('../assets/js/visited-index.js');

  let stored = {keys: []};
  let setCalls = 0;
  let keysIterations = 0;
  const subscribers = new Set();

  const mockVisitedStorage = {
    async get() {
      return structuredClone(stored);
    },
    async set(next) {
      setCalls++;
      stored = structuredClone(next);
      // Simulate Chromium's asynchronous chrome.storage.local.onChanged echo
      queueMicrotask(() => {
        for (const fn of subscribers) fn();
      });
    },
    getSnapshot() {
      const copy = structuredClone(stored);
      const rawKeys = copy.keys;
      copy.keys = new Proxy(rawKeys, {
        get(target, prop, receiver) {
          if (prop === Symbol.iterator) {
            return function () {
              keysIterations++;
              return Array.prototype[Symbol.iterator].call(target);
            };
          }
          return Reflect.get(target, prop, receiver);
        }
      });
      return copy;
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    }
  };

  const index = createVisitedIndex({
    visitedStorage: mockVisitedStorage,
    recognizedVideoPage: () => true,
    videoKey: url => `key:${url}`,
    historyApi: null,
    tabsApi: null,
    runtimeApi: {sendMessage: async () => ({ok: true})},
    lruPersistDelayMs: 30
  });

  const url = 'https://example.test/video/123';
  const r1 = await index.recordVisitedUrl(url);
  const r2 = await index.recordVisitedUrl(url);
  const r3 = await index.recordVisitedUrl(url);

  assert.equal(r1, `key:${url}`);
  assert.equal(r2, `key:${url}`);
  assert.equal(r3, `key:${url}`);
  assert.equal(setCalls, 1, '3 consecutive recordVisitedUrl calls for same URL must write to storage only once');

  // Allow async self-echo microtasks to run and ensure no redundant rebuild happened.
  await new Promise(r => setTimeout(r, 50));
  assert.equal(setCalls, 1);

  // Add a second URL, then re-visit the first URL (moves to MRU tail -> debounced write).
  await index.recordVisitedUrl('https://example.test/video/456');
  assert.equal(setCalls, 2);
  await index.recordVisitedUrl(url);
  await index.flush?.();
  assert.equal(index.hasKey(`key:${url}`), true);
  assert.equal(index.hasKey('key:https://example.test/video/456'), true);
  assert.equal(keysIterations, 0, `self-echo must not iterate/rebuild Set from snapshot.keys (keysIterations=${keysIterations})`);
});

test('extractRelevantDocumentMarkup extracts media markup without reading documentElement.outerHTML', async () => {
  const {extractRelevantDocumentMarkup} = await import('../assets/js/media-detection.js');
  assert.equal(typeof extractRelevantDocumentMarkup, 'function');

  let outerHtmlReads = 0;
  const makeEl = (tag, attrs = {}, textContent = '') => ({
    tagName: tag.toUpperCase(),
    attributes: Object.entries(attrs).map(([name, value]) => ({name, value})),
    getAttribute: name => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
    textContent
  });

  const hugeNonMediaScript = 'var x = "' + 'a'.repeat(2_100_000) + '";';
  const mediaScript = 'window.flashvars = { videoUrl: "https://cdn.test/master.m3u8" };';

  const fakeDoc = {
    title: 'Sample Media Title',
    documentElement: {
      get outerHTML() {
        outerHtmlReads++;
        throw Error('documentElement.outerHTML must never be read');
      }
    },
    querySelectorAll(selector) {
      if (selector.includes('meta')) {
        return [makeEl('meta', {property: 'og:video', content: 'https://cdn.test/og.mp4'})];
      }
      if (selector.includes('video') || selector.includes('source')) {
        return [
          makeEl('video', {poster: 'https://cdn.test/poster.jpg', src: 'https://cdn.test/direct.mp4'}),
          makeEl('source', {src: 'https://cdn.test/source.m3u8', type: 'application/x-mpegURL'})
        ];
      }
      if (selector.includes('script')) {
        return [
          makeEl('script', {}, mediaScript),
          makeEl('script', {}, hugeNonMediaScript)
        ];
      }
      return [];
    }
  };

  const markup = extractRelevantDocumentMarkup(fakeDoc);
  assert.equal(outerHtmlReads, 0, 'extractRelevantDocumentMarkup must never access documentElement.outerHTML');
  assert.match(markup, /Sample Media Title/);
  assert.match(markup, /https:\/\/cdn\.test\/og\.mp4/);
  assert.match(markup, /https:\/\/cdn\.test\/source\.m3u8/);
  assert.match(markup, /https:\/\/cdn\.test\/master\.m3u8/);
  assert.ok(markup.length < 100_000, 'huge >2MB non-media script must be skipped');
});

test('thumbnailCache enforces LRU entry limit (60) and inline data-URL byte cap (~12 MB)', async () => {
  const prevChrome = globalThis.chrome;
  globalThis.chrome = createStorageChromeMock();
  try {
    const {thumbnailCache} = await import('../src/pages/popup/state.js');
    thumbnailCache.clear();

    // Insert 70 entries, refreshing key-0 halfway so it stays recent.
    for (let i = 0; i < 50; i++) {
      thumbnailCache.set(`key-${i}`, `https://cdn.test/thumb-${i}.jpg`);
    }
    assert.equal(thumbnailCache.get('key-0'), 'https://cdn.test/thumb-0.jpg');
    for (let i = 50; i < 70; i++) {
      thumbnailCache.set(`key-${i}`, `https://cdn.test/thumb-${i}.jpg`);
    }

    assert.ok(thumbnailCache.size <= 60, `thumbnailCache must be bounded to <= 60 entries (got ${thumbnailCache.size})`);
    assert.equal(thumbnailCache.has('key-0'), true, 'recently accessed key-0 should survive LRU eviction');
    assert.equal(thumbnailCache.has('key-1'), false, 'least-recently-used key-1 should be evicted');

    // Byte cap test: insert 5 x 3 MB inline data URLs -> total must stay <= 12 MB.
    thumbnailCache.clear();
    const threeMbDataUrl = 'data:image/jpeg;base64,' + 'A'.repeat(3 * 1024 * 1024);
    for (let i = 0; i < 5; i++) {
      thumbnailCache.set(`big-${i}`, threeMbDataUrl);
    }
    assert.ok(thumbnailCache.size <= 4, `inline data URL byte cap (~12MB) should evict oldest big entries (got ${thumbnailCache.size})`);
    assert.equal(thumbnailCache.has('big-0'), false, 'oldest 3MB entry should be evicted');
    assert.equal(thumbnailCache.has('big-4'), true, 'newest 3MB entry should remain');
    thumbnailCache.clear();
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('historyStorage enforces 10,000-record cap, sanitizes large data-URL thumbnails, and skips no-op mergeRecords writes', async () => {
  const prevChrome = globalThis.chrome;
  const mock = createStorageChromeMock();
  globalThis.chrome = mock;

  try {
    const {historyStorage} = await import('../assets/js/storage.js');
    await historyStorage.clearAll();

    // 1. Thumbnail/poster sanitization: max 4 HTTP(S) URLs, strip data: URLs > 2048 chars.
    const hugeDataUrl = 'data:image/png;base64,' + 'B'.repeat(4096);
    const smallDataUrl = 'data:image/png;base64,iVBORw0KGgo=';
    const rec = await historyStorage.addRecord('Clip.mp4', 'https://cdn.test/clip.mp4', 'https://example.test/watch/1', {
      taskId: 'san-1',
      completedAt: 1000,
      updatedAt: 1000,
      poster: hugeDataUrl,
      thumbnails: [
        hugeDataUrl,
        'https://cdn.test/t1.jpg',
        'https://cdn.test/t2.jpg',
        'https://cdn.test/t3.jpg',
        'https://cdn.test/t4.jpg',
        'https://cdn.test/t5.jpg',
        smallDataUrl
      ]
    });

    assert.notEqual(rec.poster, hugeDataUrl, 'huge inline data: poster must be stripped');
    assert.ok((rec.thumbnails || []).length <= 4, `thumbnails must be capped at 4 (got ${rec.thumbnails?.length})`);
    assert.equal((rec.thumbnails || []).some(t => t.startsWith('data:') && t.length > 2048), false);

    // 2. No-op mergeRecords must skip writing to chrome.storage.local.
    mock.resetSetCalls();
    await historyStorage.mergeRecords([
      {
        id: 'san-1',
        fileName: 'Clip.mp4',
        url: 'https://cdn.test/clip.mp4',
        pageUrl: 'https://example.test/watch/1',
        completedAt: 1000,
        updatedAt: 1000
      }
    ], []);
    assert.equal(mock.getSetCalls(), 0, 'identical mergeRecords must skip chrome.storage.local.set()');

    // 3. 10,000-record bound via replaceRecords.
    const overLimit = Array.from({length: 10_050}, (_, i) => ({
      id: `rec-${i}`,
      fileName: `Video ${i}.mp4`,
      url: `https://cdn.test/v-${i}.mp4`,
      completedAt: i + 1,
      updatedAt: i + 1
    }));
    await historyStorage.replaceRecords(overLimit);
    const stored = await historyStorage.get();
    assert.equal(stored.records.length, 10_000, 'historyStorage must cap stored records at 10,000');
  } finally {
    globalThis.chrome = prevChrome;
  }
});
