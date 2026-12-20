import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  state,
  filterQueueTasks,
  visibleQueueTasks,
  ambientActivityData,
  recordRecentCreator
} from '../src/pages/popup/state.js';
import {renderVideoQueueTab} from '../src/pages/popup/tabs/queue.js';
import {renderProfileTab, filterProfileVideos} from '../src/pages/popup/tabs/profile.js';
import {
  renderHistoryTab,
  extractHistoryDomain,
  filterAndSortHistory,
  summarizeHistory,
  historyToCsv,
  parseImportedHistory
} from '../src/pages/popup/tabs/history.js';
import {createPopupSurface} from '../assets/js/popup-surface.js';
import {buildQueueRoutes, createMessageRouter} from '../assets/js/message-router.js';
import {rangeHint} from '../assets/js/profile-selection.js';
import {profileSelectionModeLabel} from '../src/pages/popup/state.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('createPopupSurface recognizes sidepanel surface', () => {
  const prevLocation = globalThis.location;
  const prevDoc = globalThis.document;
  const prevWindow = globalThis.window;
  globalThis.location = {search: '?surface=sidepanel'};
  globalThis.document = {documentElement: {dataset: {}, style: {}}};
  globalThis.window = {screen: {availWidth: 1280, availHeight: 800}};
  try {
    const surface = createPopupSurface();
    assert.equal(surface.surface, 'sidepanel');
    assert.equal(globalThis.document.documentElement.dataset.surface, 'sidepanel');
  } finally {
    globalThis.location = prevLocation;
    globalThis.document = prevDoc;
    globalThis.window = prevWindow;
  }
});

test('Queue command bar, status filtering, and ambient activity data', () => {
  const prevTasks = state.tasks;
  const prevFilter = state.queueFilter;
  const prevView = state.downloadView;
  try {
    state.downloadView = 'queue';
    state.tasks = [
      {id: '1', status: 'downloading', progress: 40, downloadSpeed: 1024 * 1024, fileName: 'a.mp4'},
      {id: '2', status: 'paused', progress: 10, fileName: 'b.mp4'},
      {id: '3', status: 'error', progress: 0, error: 'Timeout', fileName: 'c.mp4'}
    ];
    assert.equal(filterQueueTasks(state.tasks, 'all').length, 3);
    assert.equal(filterQueueTasks(state.tasks, 'active').length, 1);
    assert.equal(filterQueueTasks(state.tasks, 'paused').length, 1);
    assert.equal(filterQueueTasks(state.tasks, 'error').length, 1);

    state.queueFilter = 'paused';
    const visible = visibleQueueTasks(state.tasks);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].id, '2');

    const ambient = ambientActivityData(state.tasks);
    assert.ok(ambient);
    assert.equal(ambient.activeCount, 1);
    assert.equal(ambient.erroredCount, 1);
    assert.match(ambient.text, /1 active/);
    assert.match(ambient.text, /1 error/);

    const html = renderVideoQueueTab();
    assert.match(html, /queue-command-bar/);
    assert.match(html, /btn-pause-all-queue/);
    assert.match(html, /btn-resume-all-queue/);
    assert.match(html, /btn-retry-all-errors/);
  } finally {
    state.tasks = prevTasks;
    state.queueFilter = prevFilter;
    state.downloadView = prevView;
  }
});

test('Visual grouped media picker renders cards and Download all for multi-item social/story detection', () => {
  const prevDetected = state.detectedVideos;
  const prevView = state.downloadView;
  const prevTasks = state.tasks;
  try {
    state.downloadView = 'detected';
    state.tasks = [];
    state.detectedVideos = [
      {site: 'instagram', pageUrl: 'https://www.instagram.com/stories/u/1/', videoUrl: 'https://cdn.example.com/1.mp4', format: 'mp4', quality: '1080p', title: 'Story 1'},
      {site: 'instagram', pageUrl: 'https://www.instagram.com/stories/u/2/', videoUrl: 'https://cdn.example.com/2.jpg', format: 'jpg', quality: 'Photo', title: 'Story 2'}
    ];
    const html = renderVideoQueueTab();
    assert.match(html, /detected-media-grid/);
    assert.match(html, /btn-download-all-detected/);
    assert.match(html, /Download all \(2\)/);
  } finally {
    state.detectedVideos = prevDetected;
    state.downloadView = prevView;
    state.tasks = prevTasks;
  }
});

test('Library power tools: New only filter, sort selector, and recent creators', () => {
  const prevVideos = state.profileVideos;
  const prevHide = state.profileHideDownloaded;
  const prevSort = state.profileSort;
  const prevRecent = state.recentCreators;
  const prevHistory = state.history;
  try {
    state.history = [{id: 'h1', pageUrl: 'https://example.com/v1'}];
    state.profileVideos = [
      {id: 'v1', url: 'https://example.com/v1', title: 'Beta', duration: '01:00', views: '1K'},
      {id: 'v2', url: 'https://example.com/v2', title: 'Alpha', duration: '05:00', views: '2M'}
    ];
    assert.equal(filterProfileVideos(state.profileVideos, '', {hideDownloaded: true}).length, 1);
    recordRecentCreator({url: 'https://example.com/creator', name: 'Creator A', count: 2});
    assert.equal(state.recentCreators.length, 1);

    state.profileHideDownloaded = true;
    state.profileSort = 'duration';
    const html = renderProfileTab();
    assert.match(html, /btn-profile-hide-downloaded/);
    assert.match(html, /profile-sort-select/);
    assert.match(html, /recent-creator-chip/);
  } finally {
    state.profileVideos = prevVideos;
    state.profileHideDownloaded = prevHide;
    state.profileSort = prevSort;
    state.recentCreators = prevRecent;
    state.history = prevHistory;
  }
});

test('History toolbar renders type filters and sort selector', () => {
  const prevHistory = state.history;
  const prevType = state.historyTypeFilter;
  const prevSort = state.historySort;
  try {
    state.history = [
      {id: '1', title: 'Clip', format: 'mp4', bytes: 1000, creator: 'Zed', completedAt: 100},
      {id: '2', title: 'Story Photo', format: 'jpg', bytes: 5000, creator: 'Amy', completedAt: 200}
    ];
    state.historyTypeFilter = 'image';
    state.historySort = 'largest';
    const html = renderHistoryTab();
    assert.match(html, /history-toolbar/);
    assert.match(html, /data-history-type-filter="image"/);
    assert.match(html, /history-sort-select/);
    assert.match(html, /Story Photo/);
    assert.doesNotMatch(html, /Clip/);
  } finally {
    state.history = prevHistory;
    state.historyTypeFilter = prevType;
    state.historySort = prevSort;
  }
});

test('download-badges.js defines non-overlapping card/player/story-player placement CSS and stamps data-placement', async () => {
  const source = await fs.readFile(path.join(rootDir, 'assets/js/download-badges.js'), 'utf8');

  // Default card placement: bottom-left, pointer-events: none.
  assert.match(source, /\.mediaflow-download-status\s*\{[^}]*bottom:\s*8px\s*!important;[^}]*left:\s*8px\s*!important;[^}]*top:\s*auto\s*!important;[^}]*pointer-events:\s*none\s*!important;?/s);
  // Player placement: top-left, pointer-events: none (clear of bottom Play/Pause bar and top-right pill).
  assert.match(source, /\.mediaflow-download-status\[data-placement="player"\]\s*\{[^}]*top:\s*10px\s*!important;[^}]*left:\s*10px\s*!important;[^}]*bottom:\s*auto\s*!important;[^}]*pointer-events:\s*none\s*!important;?/s);
  // Story-player placement: top 54px, left 12px, pointer-events: none.
  assert.match(source, /\.mediaflow-download-status\[data-placement="story-player"\]\s*\{[^}]*top:\s*54px\s*!important;[^}]*left:\s*12px\s*!important;[^}]*bottom:\s*auto\s*!important;[^}]*pointer-events:\s*none\s*!important;?/s);
  // Runtime badge creation stamps data-placement from target placement.
  assert.match(source, /badge\.dataset\.placement\s*=\s*video\.placement\s*\|\|\s*'card'/);
});

test('studio-theme.css defines Poppins/Montserrat fonts, larger tab-surface thumbnails, and max-content grid rows', async () => {
  const css = await fs.readFile(path.join(rootDir, 'assets/css/studio-theme.css'), 'utf8');

  assert.match(css, /--font-sans:\s*'MediaFlowPoppins'/);
  assert.match(css, /--font-display:\s*'MediaFlowMontserrat'/);
  assert.match(css, /html\[data-surface="sidepanel"\]\s+\.profile-video-grid\s*\{[^}]*minmax\(260px,\s*1fr\)/s);
  assert.match(css, /html\[data-surface="tab"\]\s+\.profile-video-grid:not\(\.thumbnails-hidden\)\s*\{[^}]*grid-auto-rows:\s*max-content;/s);
  assert.match(css, /html\[data-surface="tab"\]\s+\.history-records\.is-grid\s*\{[^}]*grid-auto-rows:\s*max-content;/s);
  assert.match(css, /html\[data-surface="tab"\]\s+\.profile-video-grid:not\(\.thumbnails-hidden\)\s+\.profile-thumb-wrapper\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9;/s);
  assert.match(css, /html\[data-surface="tab"\]\s+\.history-thumbnail\s*\{[^}]*width:\s*184px;[^}]*height:\s*104px;/s);
  assert.match(css, /\.history-records\.is-grid\s*\{[^}]*minmax\(290px,\s*1fr\)/s);
  assert.match(css, /html\[data-surface="tab"\]\s+\.detected-item-thumb-wrap\s*\{[^}]*width:\s*116px;[^}]*height:\s*78px;/s);
});

test('History helpers (domain, filter/sort, summary, CSV, import) and upgraded History tab markup work cleanly', () => {
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);
  const DAY = 24 * 60 * 60 * 1000;
  const records = [
    {
      id: 'h-1',
      title: 'Beta Clip',
      fileName: 'beta.mp4',
      creator: 'Zed',
      format: 'mp4',
      quality: '1080p',
      bytes: 1024 * 1024,
      completedAt: now - 2 * 60 * 60 * 1000,
      pageUrl: 'https://www.x.com/zed/status/1',
      url: 'https://video.twimg.com/1.mp4',
      thumbnail: 'https://cdn.test/t1.jpg'
    },
    {
      id: 'h-2',
      title: 'Alpha Photo, "Special"',
      fileName: 'alpha.jpg',
      creator: 'Amy',
      format: 'jpg',
      quality: 'Photo',
      bytes: 500_000,
      completedAt: now - 5 * DAY,
      pageUrl: 'https://www.instagram.com/stories/amy/2/',
      url: 'https://scontent.cdninstagram.com/2.jpg',
      thumbnail: 'https://cdn.test/t2.jpg'
    },
    {
      id: 'h-3',
      title: 'Gamma Old',
      fileName: 'gamma.mp4',
      creator: 'Amy',
      format: 'mp4',
      quality: '720p',
      bytes: 2_000_000,
      completedAt: now - 45 * DAY,
      pageUrl: 'https://xvideos.com/video.abc/gamma',
      url: 'https://cdn.xvideos.com/3.mp4'
    }
  ];

  assert.equal(extractHistoryDomain(records[0]), 'x.com');
  assert.equal(extractHistoryDomain(records[1]), 'instagram.com');
  assert.equal(extractHistoryDomain('ftp://invalid.example'), '');

  // Date, site, creator, and sort modes.
  assert.deepEqual(
    filterAndSortHistory(records, {dateFilter: 'today', now}).map(r => r.id),
    ['h-1']
  );
  assert.deepEqual(
    filterAndSortHistory(records, {dateFilter: '7d', now}).map(r => r.id),
    ['h-1', 'h-2']
  );
  assert.deepEqual(
    filterAndSortHistory(records, {siteFilter: 'instagram.com', now}).map(r => r.id),
    ['h-2']
  );
  assert.deepEqual(
    filterAndSortHistory(records, {query: 'amy', sortBy: 'oldest', now}).map(r => r.id),
    ['h-3', 'h-2']
  );
  assert.deepEqual(
    filterAndSortHistory(records, {sortBy: 'title', now}).map(r => r.id),
    ['h-2', 'h-1', 'h-3']
  );

  // Summary stats.
  const summary = summarizeHistory(records);
  assert.equal(summary.totalCount, 3);
  assert.equal(summary.videoCount, 2);
  assert.equal(summary.photoCount, 1);
  assert.equal(summary.uniqueCreators, 2);
  assert.equal(summary.uniqueSites, 3);
  assert.equal(summary.totalBytes, 1024 * 1024 + 500_000 + 2_000_000);

  // CSV escaping (commas and quotes).
  const csv = historyToCsv(records);
  assert.match(csv, /^id,title,creator,domain,format,quality,bytes,completedAt,fileName,pageUrl,url\r\n/);
  assert.match(csv, /"Alpha Photo, ""Special"""/);

  // Import parser.
  const parsedOk = parseImportedHistory(JSON.stringify({records}));
  assert.equal(parsedOk.ok, true);
  assert.equal(parsedOk.records.length, 3);
  const parsedBad = parseImportedHistory('{not-json');
  assert.equal(parsedBad.ok, false);

  // Rendered markup: stats bar, 2-step Clear confirmation, bulk selection bar, and lightbox modal.
  const prev = {
    history: state.history,
    query: state.historyQuery,
    type: state.historyTypeFilter,
    date: state.historyDateFilter,
    site: state.historySiteFilter,
    sort: state.historySort,
    view: state.historyViewMode,
    selected: state.historySelectedIds,
    confirm: state.historyConfirmClear,
    lightbox: state.historyLightboxId
  };
  try {
    state.history = records;
    state.historyQuery = '';
    state.historyTypeFilter = 'all';
    state.historyDateFilter = 'all';
    state.historySiteFilter = 'all';
    state.historySort = 'newest';
    state.historyViewMode = 'grid';
    state.historySelectedIds = new Set(['h-1', 'h-2']);
    state.historyConfirmClear = true;
    state.historyLightboxId = 'h-1';

    const html = renderHistoryTab();
    assert.match(html, /history-stats-bar/);
    assert.match(html, /history-records is-grid/);
    assert.match(html, /btn-confirm-clear-history/);
    assert.match(html, /btn-cancel-clear-history/);
    assert.match(html, /history-bulk-bar/);
    assert.match(html, /btn-history-bulk-delete/);
    assert.match(html, /btn-history-bulk-redownload/);
    assert.match(html, /mf-lightbox-backdrop/);
    assert.match(html, /Beta Clip/);
  } finally {
    state.history = prev.history;
    state.historyQuery = prev.query;
    state.historyTypeFilter = prev.type;
    state.historyDateFilter = prev.date;
    state.historySiteFilter = prev.site;
    state.historySort = prev.sort;
    state.historyViewMode = prev.view;
    state.historySelectedIds = prev.selected;
    state.historyConfirmClear = prev.confirm;
    state.historyLightboxId = prev.lightbox;
  }
});

test('message-router handles download-history-remove-many and download-history-import', async () => {
  let storedRecords = [
    {id: 'r1', title: 'One', url: 'https://cdn.test/1.mp4', completedAt: 100, updatedAt: 100},
    {id: 'r2', title: 'Two', url: 'https://cdn.test/2.mp4', completedAt: 200, updatedAt: 200},
    {id: 'r3', title: 'Three', url: 'https://cdn.test/3.mp4', completedAt: 300, updatedAt: 300}
  ];
  const pushedDeletes = [];
  let syncNowCalls = 0;

  const historyStorage = {
    async get() { return {records: [...storedRecords]}; },
    async replaceRecords(next) { storedRecords = [...next]; },
    async mergeRecords(incoming) {
      const map = new Map(storedRecords.map(r => [r.id, r]));
      for (const rec of incoming) map.set(rec.id, rec);
      storedRecords = [...map.values()];
      return storedRecords;
    }
  };
  const settingsStorage = {
    async get() { return {historySyncEnabled: true}; }
  };
  const historySync = {
    async pushDelete(id) { pushedDeletes.push(id); },
    async syncNow() { syncNowCalls++; }
  };

  const handlers = buildQueueRoutes({historyStorage, settingsStorage, historySync});

  const removeRes = await handlers['download-history-remove-many']({recordIds: ['r1', 'r3', 'r1', 'missing']});
  assert.deepEqual(removeRes, {removedCount: 2});
  assert.deepEqual(storedRecords.map(r => r.id), ['r2']);
  assert.deepEqual(pushedDeletes, ['r1', 'r3']);

  const importRes = await handlers['download-history-import']({
    records: [
      {id: 'r2', title: 'Two Updated', url: 'https://cdn.test/2.mp4', completedAt: 200, updatedAt: 250},
      {id: 'r4', title: 'Four', url: 'https://cdn.test/4.mp4', completedAt: 400, updatedAt: 400}
    ]
  });
  assert.equal(importRes.totalCount, 2);
  assert.ok(importRes.importedCount >= 1);
  assert.deepEqual(storedRecords.map(r => r.id).sort(), ['r2', 'r4']);
  assert.equal(syncNowCalls, 1);
});

test('rangeHint, profileSelectionModeLabel, Library tab UX markup, and open-mediaflow-library route', async () => {
  // rangeHint step messages (preserving 'last video' contract).
  assert.match(rangeHint(null, {complete: true, videos: []}), /Pick range/);
  assert.match(rangeHint({mode: 'range', start: '', end: ''}, {complete: false, videos: []}), /Step 1 of 2/);
  assert.match(rangeHint({mode: 'range', start: 'a', end: ''}, {complete: false, videos: []}), /Step 2 of 2.*last video/i);
  assert.match(rangeHint({mode: 'range', start: 'a', end: 'b'}, {complete: false, videos: []}), /Finding both range endpoints/);
  assert.equal(
    rangeHint({mode: 'range', start: 'a', end: 'b'}, {complete: true, start: 2, end: 6, videos: [{}, {}, {}]}),
    'Range #3–7 · 3 undownloaded selected'
  );

  // profileSelectionModeLabel helper.
  assert.equal(profileSelectionModeLabel(null, {complete: true, videos: []}), 'All undownloaded');
  assert.equal(profileSelectionModeLabel({mode: 'new'}, {complete: true, videos: []}), 'All undownloaded');
  assert.equal(profileSelectionModeLabel({mode: 'manual', keys: ['a']}, {complete: true, videos: []}), 'Manual pick');
  assert.equal(profileSelectionModeLabel({mode: 'range', start: 'a', end: 'b'}, {complete: true, start: 4, end: 1, videos: [{}, {}]}), 'Range #2–5');

  // Library tab markup: mode pill, range banner + inline cancel, batch progress bar + View queue button.
  const prev = {
    videos: state.profileVideos,
    sel: state.profileSelection,
    url: state.profileUrl,
    name: state.profileName,
    selectedIds: state.selectedIds,
    batch: state.profileBatch,
    batchProgress: state.batchProgress,
    batchStatus: state.profileBatchStatus,
    history: state.history,
    tasks: state.tasks
  };
  try {
    state.history = [];
    state.tasks = [];
    state.profileUrl = 'https://example.com/model/test';
    state.profileName = 'Test Creator';
    state.profileVideos = [
      {id: 'v1', url: 'https://example.com/watch?v=1', title: 'Ep 1'},
      {id: 'v2', url: 'https://example.com/watch?v=2', title: 'Ep 2'}
    ];
    state.profileSelection = {profileKey: 'example.com/model/test', mode: 'range', start: 'example.com/watch?v=1', end: ''};
    state.selectedIds = new Set(['v1']);
    state.profileBatch = {id: 'b1', profileKey: 'example.com/model/test', status: 'running', total: 4};
    state.batchProgress = 'Downloading 2 of 4';
    state.profileBatchStatus = 'running';

    const html = renderProfileTab();
    assert.match(html, /profile-mode-pill/);
    assert.match(html, /Cancel range/);
    assert.match(html, /profile-range-banner/);
    assert.match(html, /btn-profile-cancel-range/);
    assert.match(html, /btn-profile-open-queue/);
    assert.match(html, /profile-batch-progress/);
    assert.match(html, /data-role="profile-selection-count">1 \/ 2 selected/);
  } finally {
    state.profileVideos = prev.videos;
    state.profileSelection = prev.sel;
    state.profileUrl = prev.url;
    state.profileName = prev.name;
    state.selectedIds = prev.selectedIds;
    state.profileBatch = prev.batch;
    state.batchProgress = prev.batchProgress;
    state.profileBatchStatus = prev.batchStatus;
    state.history = prev.history;
    state.tasks = prev.tasks;
  }

  // open-mediaflow-library route opens ?surface=tab&tab=profile and reuses existing tab.
  const prevChrome = globalThis.chrome;
  const createdTabs = [];
  const updatedTabs = [];
  let queriedTabs = [];
  globalThis.chrome = {
    runtime: {
      id: 'ext-lib-test',
      getURL: p => `chrome-extension://ext-lib-test/${p}`
    },
    tabs: {
      async query() { return queriedTabs; },
      async create(opts) { createdTabs.push(opts); return {id: 99, ...opts}; },
      async update(id, patch) { updatedTabs.push({id, patch}); return {id, ...patch}; }
    }
  };
  try {
    const routes = buildQueueRoutes({});
    const entry = routes['open-mediaflow-library'];
    assert.ok(entry && typeof entry.guard === 'function');
    assert.equal(entry.guard({id: 'other-ext'}), false);
    assert.equal(entry.guard({id: 'ext-lib-test'}), true);

    await entry.handle({}, {id: 'ext-lib-test', tab: {windowId: 7}});
    assert.equal(createdTabs.length, 1);
    assert.equal(createdTabs[0].url, 'chrome-extension://ext-lib-test/src/pages/popup/index.html?surface=tab&tab=profile');
    assert.equal(createdTabs[0].windowId, 7);

    queriedTabs = [{id: 42, url: 'chrome-extension://ext-lib-test/src/pages/popup/index.html?surface=tab'}];
    await entry.handle({}, {id: 'ext-lib-test', tab: {windowId: 7}});
    assert.equal(updatedTabs.length, 1);
    assert.equal(updatedTabs[0].id, 42);
    assert.deepEqual(updatedTabs[0].patch, {
      url: 'chrome-extension://ext-lib-test/src/pages/popup/index.html?surface=tab&tab=profile',
      active: true
    });
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('groupDetectedByFormat organizes detected qualities by format and descending resolution while preserving download indices', async () => {
  const {groupDetectedByFormat, renderVideoQueueTab} = await import('../src/pages/popup/tabs/queue.js');
  const {state} = await import('../src/pages/popup/state.js');

  const sample = [
    {videoUrl: 'https://cdn.test/240.m3u8', format: 'm3u8', quality: '240'},
    {videoUrl: 'https://cdn.test/240.mp4', format: 'mp4', quality: '240', totalBytes: 500_000},
    {videoUrl: 'https://cdn.test/720.mp4', format: 'mp4', quality: '720', totalBytes: 2_000_000},
    {videoUrl: 'https://cdn.test/480.m3u8', format: 'm3u8', quality: '480'},
    {videoUrl: 'https://cdn.test/auto.webm', format: 'webm', quality: 'Auto'},
    {videoUrl: 'https://cdn.test/480-sm.mp4', format: 'mp4', quality: '480', totalBytes: 800_000},
    {videoUrl: 'https://cdn.test/480-lg.mp4', format: 'mp4', quality: '480', totalBytes: 1_200_000}
  ];

  const grouped = groupDetectedByFormat(sample);
  assert.deepEqual(grouped.map(g => g.format), ['mp4', 'm3u8', 'webm']);
  assert.deepEqual(grouped[0].items.map(i => [i.video.quality, i.idx]), [['720', 2], ['480', 6], ['480', 5], ['240', 1]]);
  assert.deepEqual(grouped[1].items.map(i => [i.video.quality, i.idx]), [['480', 3], ['240', 0]]);
  assert.deepEqual(grouped[2].items.map(i => [i.video.quality, i.idx]), [['Auto', 4]]);

  const prevDetected = state.detectedVideos;
  const prevUrl = state.activePageUrl;
  const prevView = state.downloadView;
  try {
    state.detectedVideos = sample;
    state.activePageUrl = 'https://video.example.test/watch/1';
    state.downloadView = 'detected';
    const html = renderVideoQueueTab();
    assert.match(html, /data-format-group="mp4"/);
    assert.match(html, /data-format-group="m3u8"/);
    assert.match(html, /data-format-group="webm"/);
    assert.ok(html.indexOf('data-format-group="mp4"') < html.indexOf('data-format-group="m3u8"'));
    assert.ok(html.indexOf('data-format-group="m3u8"') < html.indexOf('data-format-group="webm"'));
    assert.ok(html.indexOf('>720p<') < html.indexOf('>480p<'));
    assert.match(html, /data-download-index="2"/);
  } finally {
    state.detectedVideos = prevDetected;
    state.activePageUrl = prevUrl;
    state.downloadView = prevView;
  }
});

test('extract-video-frames progress shows live bar, frame counts, and status labels in the download queue', async () => {
  const {taskStatusLabel, taskProgressNumsHtml} = await import('../src/pages/popup/format.js');
  const {renderTaskCard} = await import('../src/pages/popup/tabs/queue.js');

  const extracting = {
    id: 'frames-1',
    kind: 'frames',
    fileName: 'Demo (Frames)',
    status: 'downloading',
    phase: 'extracting',
    progress: 50,
    finishNum: 12,
    targetSegment: 24,
    format: 'zip',
    outputFormat: 'source'
  };
  assert.equal(taskStatusLabel(extracting), 'Extracting frames…');
  assert.match(taskProgressNumsHtml(extracting), /50%/);
  assert.match(taskProgressNumsHtml(extracting), /12\/24 frames/);
  const cardHtml = renderTaskCard(extracting);
  assert.match(cardHtml, /aria-valuenow="50"/);
  assert.doesNotMatch(cardHtml, /data-action="pause"/);
  assert.equal(taskStatusLabel({...extracting, phase: 'saving'}), 'Saving frames…');

  const updates = [];
  const prevChrome = globalThis.chrome;
  globalThis.chrome = {runtime: {id: 'frames-test'}};
  try {
    const routes = buildQueueRoutes({
      queueStorage: {updateTask: async (id, patch) => updates.push({id, patch})}
    });
    const router = createMessageRouter(routes);
    let reply;
    router(
      {type: 'extract-video-frames-progress', taskId: 'frames-1', index: 24, total: 24, progress: 100},
      {id: 'frames-test'},
      res => { reply = res; }
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(reply.success, true);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].id, 'frames-1');
    assert.deepEqual(updates[0].patch, {
      progress: 100,
      finishNum: 24,
      targetSegment: 24,
      phase: 'saving',
      status: 'downloading'
    });
  } finally {
    globalThis.chrome = prevChrome;
  }
});
