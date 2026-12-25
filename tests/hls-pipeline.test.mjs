import test from 'node:test';
import assert from 'node:assert/strict';
import {HlsDownloader} from '../src/offscreen/hls-downloader.js';
import {openOpfsSink, writeOpfsAtomic} from '../src/offscreen/opfs-worker.js';
import {createHeaderRules} from '../src/background/header-rules.js';

function createMockOpfs() {
  const files = new Map();
  let syncCloses = 0;
  const root = {
    async getFileHandle(name, opts = {}) {
      if (!files.has(name)) {
        if (!opts.create) throw Object.assign(new Error('Not found'), {name: 'NotFoundError'});
        files.set(name, new Uint8Array(0));
      }
      return {
        async getFile() {
          const data = files.get(name) || new Uint8Array(0);
          return {
            size: data.byteLength,
            async text() { return new TextDecoder().decode(data); },
            async arrayBuffer() { return data.slice().buffer; },
            stream() {
              return new ReadableStream({
                start(ctrl) { ctrl.enqueue(data.slice()); ctrl.close(); }
              });
            }
          };
        },
        async createSyncAccessHandle() {
          let buf = new Uint8Array(files.get(name) || 0);
          return {
            getSize: () => buf.byteLength,
            truncate(len) { buf = buf.slice(0, len); },
            write(chunk, {at = 0} = {}) {
              const need = at + chunk.byteLength;
              if (need > buf.byteLength) {
                const next = new Uint8Array(need);
                next.set(buf);
                buf = next;
              }
              buf.set(chunk, at);
              return chunk.byteLength;
            },
            flush() { files.set(name, buf); },
            close() { syncCloses++; files.set(name, buf); }
          };
        },
        async createWritable() {
          const chunks = [];
          return {
            async write(d) {
              const b = typeof d === 'string' ? new TextEncoder().encode(d) : new Uint8Array(d);
              chunks.push(b);
            },
            async close() {
              const total = chunks.reduce((a, b) => a + b.byteLength, 0);
              const out = new Uint8Array(total);
              let off = 0;
              for (const c of chunks) { out.set(c, off); off += c.byteLength; }
              files.set(name, out);
            },
            async abort() {}
          };
        }
      };
    },
    async removeEntry(name) { files.delete(name); },
    async *entries() { for (const k of [...files.keys()]) yield [k]; }
  };
  return {
    files,
    getSyncCloses: () => syncCloses,
    storage: {getDirectory: async () => root},
    root
  };
}

test('openOpfsSink & writeOpfsAtomic use FileSystemSyncAccessHandle and always close() handles', async () => {
  const opfs = createMockOpfs();
  const written = await writeOpfsAtomic(opfs.root, 'seg0.ts', new Uint8Array([1, 2, 3, 4]));
  assert.equal(written, 4);
  assert.equal(opfs.getSyncCloses(), 1);

  const sink = await openOpfsSink(opfs.root, 'out.mp4');
  assert.equal(sink.isSync, true);
  await sink.write(new Uint8Array([10, 20]));
  await sink.writeAt(0, new Uint8Array([99]));
  await sink.close();
  assert.equal(opfs.getSyncCloses(), 2);
  assert.deepEqual([...opfs.files.get('out.mp4')], [99, 20]);
});

test('HlsDownloader uses custom streaming remuxer when provided and immediately evicts consumed raw segments', async () => {
  const opfs = createMockOpfs();
  const tsSeg = new Uint8Array(188).fill(0);
  tsSeg[0] = 0x47;
  const playlist = '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4.0,\nseg0.ts\n#EXTINF:4.0,\nseg1.ts\n#EXT-X-ENDLIST\n';

  const mockFetch = async url => {
    const body = url.endsWith('.m3u8') ? new TextEncoder().encode(playlist) : tsSeg;
    return {
      ok: true,
      status: 200,
      url,
      headers: new Headers({'Content-Type': url.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t'}),
      body: new ReadableStream({start(c) { c.enqueue(body.slice()); c.close(); }})
    };
  };

  let wasmAppends = 0;
  let savedOutput = null;
  const mockRemuxerFactory = async ({root, output}) => {
    const sink = await openOpfsSink(root, output);
    return {
      engine: 'streaming-test',
      async append(unit) {
        wasmAppends++;
        const f = await (await root.getFileHandle(unit.cacheName)).getFile();
        await sink.write(new Uint8Array(await f.arrayBuffer()));
      },
      async finish() {
        const size = sink.getOffset();
        await sink.close();
        return size;
      },
      async abort() { await sink.abort(); }
    };
  };

  const hls = new HlsDownloader({
    fetcher: mockFetch,
    storage: opfs.storage,
    remuxerFactory: mockRemuxerFactory,
    evictAfterRemux: true,
    saveFile: async output => { savedOutput = output; }
  });

  await hls.start('https://cdn.test/index.m3u8', {
    fileName: 'demo',
    outputFormat: 'mp4',
    opfsFileName: 'task-1.ts'
  });

  assert.equal(wasmAppends, 2);
  assert.equal(savedOutput.format, 'mp4');
  assert.equal(savedOutput.bytesReceived, 376);
  // Raw segments must have been immediately evicted after WASM remux
  assert.equal(opfs.files.has('task-1.ts.hls-seg-0000000'), false);
  assert.equal(opfs.files.has('task-1.ts.hls-seg-0000001'), false);
  assert.equal(opfs.files.has('task-1.ts.converted.mp4'), true);
});

test('Task-scoped DNR header rules release all rules for a task atomically', async () => {
  const added = [];
  const removed = [];
  const dnr = {
    async updateSessionRules({addRules = [], removeRuleIds = []}) {
      for (const r of addRules) added.push(r.id);
      for (const id of removeRuleIds) removed.push(id);
    },
    async getSessionRules() { return added.filter(id => !removed.includes(id)).map(id => ({id})); }
  };

  const rules = createHeaderRules({dnr});
  const id1 = await rules.addHeaders('https://cdn.test/a.ts', {Referer: 'https://site.test/'}, {taskId: 't1'});
  const id2 = await rules.addHeaders('https://cdn.test/b.ts', {Origin: 'https://site.test'}, {taskId: 't1'});
  const id3 = await rules.addHeaders('https://cdn.test/c.ts', {Referer: 'https://other.test/'}, {taskId: 't2'});

  assert.equal(await rules.releaseTaskHeaders('t1'), 2);
  assert.deepEqual(new Set(removed), new Set([id1, id2]));
  assert.equal(rules.activeIds.has(id3), true);
});
