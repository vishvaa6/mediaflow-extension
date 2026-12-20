import test from 'node:test';
import assert from 'node:assert/strict';

import {crc32, sanitizeZipEntryName, buildZipBytes, createZipBlob} from '../assets/js/zip-writer.js';
import {
  IMAGE_FORMATS,
  ALL_IMAGE_EXTS,
  isAnyImageFormat,
  normalizeImageTarget,
  resolveImageMime,
  encodeBmp24
} from '../assets/js/image-converter.js';
import {
  SUPPORTED_FRAME_RATES,
  FULL_VIDEO_MAX_FRAMES,
  normalizeFrameRate,
  planFrameTimestamps
} from '../assets/js/frame-extractor.js';
import {
  FILE_ORG_PRESET_TEMPLATES,
  FILE_ORG_TOKENS,
  detectPlatformName,
  resolveOrgTemplate,
  buildOrganizedPath,
  previewOrganizedPath
} from '../assets/js/file-organizer.js';
import {mergeDuplicateRecords} from '../assets/js/video-details.js';

function createChromeStorageMock() {
  const values = {};
  const listeners = new Set();
  const local = {
    onChanged: {addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn)},
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.map(k => [k, structuredClone(values[k])]).filter(([, v]) => v !== undefined));
    },
    async set(patch) {
      const changes = {};
      for (const [k, v] of Object.entries(patch)) {
        changes[k] = {oldValue: values[k], newValue: structuredClone(v)};
        values[k] = structuredClone(v);
      }
      for (const fn of listeners) fn(changes, 'local');
    }
  };
  return {
    runtime: {id: 'media-test', onMessage: {addListener() {}}, sendMessage: async () => ({ok: true})},
    storage: {local, onChanged: {addListener() {}}}
  };
}

test('zip-writer computes standard CRC32, sanitizes traversal paths, and emits valid STORE ZIP headers', () => {
  const hello = new TextEncoder().encode('123456789');
  assert.equal(crc32(hello), 0xcbf43926);

  assert.equal(sanitizeZipEntryName('..\\..\\C:\\evil\\file:name?.png'), 'evil/file_name_.png');
  assert.equal(sanitizeZipEntryName('/../../..'), 'file');

  const bytes = buildZipBytes([
    {name: '../frames/a.txt', data: new TextEncoder().encode('alpha')},
    {name: 'frames/a.txt', data: new TextEncoder().encode('beta')}
  ]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Local file header signature (PK\x03\x04)
  assert.equal(view.getUint32(0, true), 0x04034b50);
  // UTF-8 flag bit 0x0800 & STORE method 0
  assert.equal(view.getUint16(6, true), 0x0800);
  assert.equal(view.getUint16(8, true), 0);
  // End of central directory record at bytes.length - 22 (PK\x05\x06)
  const eocdOffset = bytes.length - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(view.getUint16(eocdOffset + 8, true), 2);
  assert.equal(view.getUint16(eocdOffset + 10, true), 2);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  assert.equal(view.getUint32(cdOffset, true), 0x02014b50);
  // Duplicate entry deduplicated and traversal stripped
  const archiveText = new TextDecoder().decode(bytes);
  assert.ok(!archiveText.includes('../'));
  assert.ok(archiveText.includes('frames/a.txt'));
  assert.ok(archiveText.includes('frames/a (2).txt'));

  const blob = createZipBlob([{name: 'one.bin', data: new Uint8Array([1, 2, 3])}]);
  assert.equal(blob.type, 'application/zip');
  assert.ok(blob.size > 22);
});

test('image-converter exports format helpers and produces valid padded 24-bit BMP bytes', () => {
  assert.deepEqual(IMAGE_FORMATS, ['original', 'jpg', 'png', 'webp', 'avif', 'bmp']);
  assert.deepEqual(ALL_IMAGE_EXTS, ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'bmp', 'svg']);
  assert.equal(isAnyImageFormat('AVIF'), true);
  assert.equal(isAnyImageFormat('.svg'), true);
  assert.equal(isAnyImageFormat('mp4'), false);
  assert.equal(normalizeImageTarget('jpeg'), 'jpg');
  assert.equal(normalizeImageTarget('unknown'), 'original');
  assert.equal(resolveImageMime('avif'), 'image/avif');
  assert.equal(resolveImageMime('bmp'), 'image/bmp');
  assert.equal(resolveImageMime('svg'), 'image/svg+xml');

  // 3x2 image -> row bytes = 9, padded to 4-byte boundary = 12 bytes/row -> 54 + 24 = 78 bytes total.
  const rgba = new Uint8Array([
    255, 0, 0, 255,   0, 255, 0, 255,   0, 0, 255, 255, // top row (R, G, B)
    10, 20, 30, 255,  40, 50, 60, 255,  70, 80, 90, 255 // bottom row
  ]);
  const bmp = encodeBmp24(3, 2, rgba);
  assert.equal(bmp.length, 78);
  assert.equal(bmp[0], 0x42); // 'B'
  assert.equal(bmp[1], 0x4d); // 'M'
  const view = new DataView(bmp.buffer);
  assert.equal(view.getUint32(2, true), 78);
  assert.equal(view.getUint32(10, true), 54);
  assert.equal(view.getInt32(18, true), 3);
  assert.equal(view.getInt32(22, true), 2);
  assert.equal(view.getUint16(28, true), 24);
  // BMP stores bottom row first in BGR order: pixel (0,1) = RGB(10,20,30) -> BGR(30,20,10)
  assert.deepEqual([...bmp.subarray(54, 57)], [30, 20, 10]);
  // Top row starts at offset 54 + 12 = 66: pixel (0,0) = RGB(255,0,0) -> BGR(0,0,255)
  assert.deepEqual([...bmp.subarray(66, 69)], [0, 0, 255]);
});

test('planFrameTimestamps handles current, interval, count, range, dedupe, and maxFrames cap', () => {
  assert.deepEqual(planFrameTimestamps({duration: 10, mode: 'current', startSec: 3.5}), [3.5]);
  assert.deepEqual(planFrameTimestamps({duration: 10, mode: 'interval', intervalSec: 4, startSec: 0, endSec: 10}), [0, 4, 8]);
  assert.deepEqual(planFrameTimestamps({duration: 10, mode: 'count', frameCount: 5, startSec: 0, endSec: 10}), [0, 2.5, 5, 7.5, 10]);
  assert.deepEqual(planFrameTimestamps({duration: 30, mode: 'range', intervalSec: 5, startSec: 10, endSec: 20}), [10, 15, 20]);
  assert.equal(planFrameTimestamps({duration: 1000, mode: 'interval', intervalSec: 0.5, maxFrames: 12}).length, 12);
  assert.deepEqual(planFrameTimestamps({duration: 0, mode: 'interval'}), []);
  assert.deepEqual(planFrameTimestamps({duration: 0, mode: 'current'}), [0]);

  // Full video & range FPS mode across supported frame rates
  assert.deepEqual(SUPPORTED_FRAME_RATES, [1, 2, 5, 10, 15, 24, 25, 30, 60]);
  assert.equal(normalizeFrameRate(24), 24);
  assert.equal(normalizeFrameRate(0), 24);
  assert.equal(normalizeFrameRate(120), 60);
  assert.equal(normalizeFrameRate(0.1), 0.5);
  assert.deepEqual(planFrameTimestamps({duration: 2, mode: 'fps', fps: 2}), [0, 0.5, 1, 1.5, 2]);
  assert.deepEqual(planFrameTimestamps({duration: 10, mode: 'fps', fps: 2, startSec: 3, endSec: 5}), [3, 3.5, 4, 4.5, 5]);
  assert.equal(planFrameTimestamps({duration: 10, mode: 'fps', fps: 24}).length, 241);
  assert.equal(planFrameTimestamps({duration: 200, mode: 'fps', fps: 30}).length, FULL_VIDEO_MAX_FRAMES);
});

test('file-organizer resolves presets, expands tokens, blocks traversal, and sanitizes Windows names', () => {
  assert.equal(FILE_ORG_PRESET_TEMPLATES['platform-creator-type'], '{platform}/{creator}/{type}/{title}');
  assert.ok(FILE_ORG_TOKENS.includes('{platform}'));
  assert.equal(detectPlatformName('https://www.instagram.com/natgeo/'), 'Instagram');
  assert.equal(detectPlatformName('x'), 'X');
  assert.equal(detectPlatformName('https://bsky.app/profile/alice'), 'Bluesky');

  assert.equal(resolveOrgTemplate('flat', ''), '{title}');
  assert.equal(resolveOrgTemplate('custom', '../../C:\\{creator}\\..\\{title}'), '{creator}/{title}');

  const organized = buildOrganizedPath(
    '{platform}/{creator}/{type}/{date}-{title}-{quality}',
    {
      pageUrl: 'https://www.instagram.com/p/abc/',
      creator: 'CON',
      mediaType: 'Photos',
      date: '2026-03-04',
      quality: '1080',
      title: 'Clip:*?"<>|...'
    },
    {downloadSubdir: 'MediaFlow/../Saved', useChannelFolder: true}
  );
  assert.ok(!organized.includes('..'));
  assert.match(organized, /^MediaFlow\/Saved\/Instagram\/_CON\/Photos\/2026-03-04-Clip_+-1080p$/);

  const flat = buildOrganizedPath('{creator}/{title}', {creator: 'Amy', title: 'Video'}, {useChannelFolder: false});
  assert.equal(flat, 'Amy - Video');

  const preview = previewOrganizedPath('{platform}/{creator}/{type}/{title}', 'MediaFlow');
  assert.equal(preview, 'MediaFlow/Instagram/Creator/Videos/Sample Clip.mp4');
});

test('historyFoldersStorage persists collections and mergeDuplicateRecords preserves folder', async () => {
  globalThis.chrome = createChromeStorageMock();
  const {historyFoldersStorage, historyStorage} = await import('../assets/js/storage.js');

  await historyFoldersStorage.set({folders: ['Favorites', 'Reference']});
  assert.deepEqual((await historyFoldersStorage.get()).folders, ['Favorites', 'Reference']);

  await historyStorage.clearAll();
  const rec = await historyStorage.addRecord('clip.mp4', 'https://cdn.test/1.mp4', 'https://example.test/watch?v=1', {
    taskId: 'f1',
    folder: '  Favorites  '
  });
  assert.equal(rec.folder, 'Favorites');

  const mergedWinnerFolder = mergeDuplicateRecords(
    {id: 'b', url: 'https://cdn.test/s.mp4', updatedAt: 200, folder: 'WinnerFolder'},
    {id: 'a', url: 'https://cdn.test/s.mp4', updatedAt: 100, folder: 'LoserFolder'}
  );
  assert.equal(mergedWinnerFolder.folder, 'WinnerFolder');

  const mergedFallbackFolder = mergeDuplicateRecords(
    {id: 'b', url: 'https://cdn.test/s.mp4', updatedAt: 200, folder: ''},
    {id: 'a', url: 'https://cdn.test/s.mp4', updatedAt: 100, folder: 'LoserFolder'}
  );
  assert.equal(mergedFallbackFolder.folder, 'LoserFolder');
});
