// Zero-dependency pure ES module ZIP writer (STORE / method 0, UTF-8 filenames).

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  let crc = 0xffffffff;
  for (let i = 0; i < view.length; i++) {
    crc = CRC32_TABLE[(crc ^ view[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function sanitizeZipEntryName(name, fallback = 'file') {
  const raw = String(name || '')
    .replace(/\\/g, '/')
    .replace(/^[A-Za-z]:/, '');
  const parts = raw
    .split('/')
    .map(segment =>
      segment
        .replace(/^[A-Za-z]:$/, '')
        .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_')
        .replace(/[. ]+$/g, '')
        .trim()
    )
    .filter(segment => segment && segment !== '.' && segment !== '..');
  return parts.length ? parts.join('/') : fallback;
}

function toDosDateTime(dateInput) {
  const d = dateInput instanceof Date && !Number.isNaN(dateInput.getTime())
    ? dateInput
    : new Date();
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);
  return {
    time: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f),
    date: (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f)
  };
}

function makeUniqueEntryName(name, used) {
  const clean = sanitizeZipEntryName(name);
  if (!used.has(clean)) {
    used.add(clean);
    return clean;
  }
  const slash = clean.lastIndexOf('/');
  const dir = slash >= 0 ? clean.slice(0, slash + 1) : '';
  const base = slash >= 0 ? clean.slice(slash + 1) : clean;
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  for (let i = 2; ; i++) {
    const candidate = `${dir}${stem} (${i})${ext}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

const MAX_UINT32 = 0xffffffff;
const MAX_UINT16 = 0xffff;

function writeUint64LE(view, offset, value) {
  const big = BigInt(value);
  view.setUint32(offset, Number(big & 0xffffffffn), true);
  view.setUint32(offset + 4, Number((big >> 32n) & 0xffffffffn), true);
}

function buildLocalHeader(item) {
  const header = new Uint8Array(30 + item.nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true); // Local file header signature
  view.setUint16(4, 20, true); // Version needed to extract
  view.setUint16(6, 0x0800, true); // General purpose bit flag: UTF-8
  view.setUint16(8, 0, true); // Compression method: STORE
  view.setUint16(10, item.time, true);
  view.setUint16(12, item.date, true);
  view.setUint32(14, item.checksum, true);
  view.setUint32(18, item.size, true); // Compressed size
  view.setUint32(22, item.size, true); // Uncompressed size
  view.setUint16(26, item.nameBytes.length, true);
  view.setUint16(28, 0, true); // Extra field length
  header.set(item.nameBytes, 30);
  return header;
}

function buildCentralHeader(item) {
  const needsZip64Offset = item.offset > MAX_UINT32;
  const extraLen = needsZip64Offset ? 12 : 0;
  const header = new Uint8Array(46 + item.nameBytes.length + extraLen);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x02014b50, true); // Central directory signature
  view.setUint16(4, needsZip64Offset ? 45 : 20, true); // Version made by
  view.setUint16(6, needsZip64Offset ? 45 : 20, true); // Version needed to extract
  view.setUint16(8, 0x0800, true); // General purpose bit flag: UTF-8
  view.setUint16(10, 0, true); // Compression method: STORE
  view.setUint16(12, item.time, true);
  view.setUint16(14, item.date, true);
  view.setUint32(16, item.checksum, true);
  view.setUint32(20, item.size, true);
  view.setUint32(24, item.size, true);
  view.setUint16(28, item.nameBytes.length, true);
  view.setUint16(30, extraLen, true); // Extra field length
  view.setUint16(32, 0, true); // File comment length
  view.setUint16(34, 0, true); // Disk number start
  view.setUint16(36, 0, true); // Internal file attributes
  view.setUint32(38, 0, true); // External file attributes
  view.setUint32(42, needsZip64Offset ? MAX_UINT32 : item.offset, true); // Relative offset of local header
  header.set(item.nameBytes, 46);
  if (needsZip64Offset) {
    const extraPos = 46 + item.nameBytes.length;
    view.setUint16(extraPos, 0x0001, true); // ZIP64 extended information extra field
    view.setUint16(extraPos + 2, 8, true); // Data size: 8 bytes (relative header offset)
    writeUint64LE(view, extraPos + 4, item.offset);
  }
  return header;
}

function buildEndRecords(entryCount, centralSize, centralOffset) {
  const needsZip64 = entryCount > MAX_UINT16 || centralSize > MAX_UINT32 || centralOffset > MAX_UINT32;
  const chunks = [];
  if (needsZip64) {
    const z64EocdOffset = centralOffset + centralSize;
    const z64Eocd = new Uint8Array(56);
    const z64View = new DataView(z64Eocd.buffer);
    z64View.setUint32(0, 0x06064b50, true); // ZIP64 EOCD signature
    writeUint64LE(z64View, 4, 44); // Size of remaining record
    z64View.setUint16(12, 45, true); // Version made by
    z64View.setUint16(14, 45, true); // Version needed to extract
    z64View.setUint32(16, 0, true); // Disk number
    z64View.setUint32(20, 0, true); // Disk with central directory
    writeUint64LE(z64View, 24, entryCount);
    writeUint64LE(z64View, 32, entryCount);
    writeUint64LE(z64View, 40, centralSize);
    writeUint64LE(z64View, 48, centralOffset);
    chunks.push(z64Eocd);

    const z64Loc = new Uint8Array(20);
    const locView = new DataView(z64Loc.buffer);
    locView.setUint32(0, 0x07064b50, true); // ZIP64 EOCD locator signature
    locView.setUint32(4, 0, true); // Disk with ZIP64 EOCD
    writeUint64LE(locView, 8, z64EocdOffset);
    locView.setUint32(16, 1, true); // Total disks
    chunks.push(z64Loc);
  }

  const eocd = new Uint8Array(22);
  const view = new DataView(eocd.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(4, 0, true); // Disk number
  view.setUint16(6, 0, true); // Disk with central directory
  view.setUint16(8, Math.min(entryCount, MAX_UINT16), true);
  view.setUint16(10, Math.min(entryCount, MAX_UINT16), true);
  view.setUint32(12, Math.min(centralSize, MAX_UINT32), true);
  view.setUint32(16, Math.min(centralOffset, MAX_UINT32), true);
  view.setUint16(20, 0, true); // Comment length
  chunks.push(eocd);
  return chunks;
}

// Streams ZIP entries one by one via `write(Uint8Array)` so large archives never
// allocate one contiguous Uint8Array or hit Blob's single-ArrayBufferView limit.
export function createStreamingZipWriter(write) {
  if (typeof write !== 'function') throw TypeError('A write(chunk) callback is required');
  const encoder = new TextEncoder();
  const used = new Set();
  const records = [];
  let offset = 0;
  let finished = false;

  return {
    async addEntry(entry) {
      if (finished) throw Error('ZIP writer is already finalized');
      const name = makeUniqueEntryName(entry?.name || `file-${records.length + 1}`, used);
      const nameBytes = encoder.encode(name);
      const data = entry?.data instanceof Uint8Array
        ? entry.data
        : entry?.data instanceof ArrayBuffer
          ? new Uint8Array(entry.data)
          : new Uint8Array(entry?.data || 0);
      const checksum = crc32(data);
      const {time, date} = toDosDateTime(entry?.lastModified);
      const record = {nameBytes, size: data.length, checksum, time, date, offset};
      const localHeader = buildLocalHeader(record);
      await write(localHeader);
      if (data.length) await write(data);
      offset += localHeader.length + data.length;
      records.push(record);
      return {name, bytes: data.length};
    },
    async finish() {
      if (finished) throw Error('ZIP writer is already finalized');
      finished = true;
      const centralOffset = offset;
      let centralSize = 0;
      for (const record of records) {
        const centralHeader = buildCentralHeader(record);
        await write(centralHeader);
        centralSize += centralHeader.length;
      }
      const endChunks = buildEndRecords(records.length, centralSize, centralOffset);
      let endSize = 0;
      for (const chunk of endChunks) {
        await write(chunk);
        endSize += chunk.length;
      }
      offset = centralOffset + centralSize + endSize;
      return {count: records.length, bytes: offset};
    }
  };
}

export function buildZipBytes(entries = []) {
  const encoder = new TextEncoder();
  const used = new Set();
  const prepared = [];
  let localTotal = 0;
  let centralTotal = 0;

  for (const entry of entries || []) {
    const name = makeUniqueEntryName(entry?.name || `file-${prepared.length + 1}`, used);
    const nameBytes = encoder.encode(name);
    const data = entry?.data instanceof Uint8Array
      ? entry.data
      : entry?.data instanceof ArrayBuffer
        ? new Uint8Array(entry.data)
        : new Uint8Array(entry?.data || 0);
    const checksum = crc32(data);
    const {time, date} = toDosDateTime(entry?.lastModified);
    prepared.push({nameBytes, data, size: data.length, checksum, time, date, offset: localTotal});
    localTotal += 30 + nameBytes.length + data.length;
    centralTotal += 46 + nameBytes.length;
  }

  const output = new Uint8Array(localTotal + centralTotal + 22);
  let pos = 0;

  for (const item of prepared) {
    const header = buildLocalHeader(item);
    output.set(header, pos);
    pos += header.length;
    output.set(item.data, pos);
    pos += item.data.length;
  }

  const centralOffset = pos;
  for (const item of prepared) {
    const header = buildCentralHeader(item);
    output.set(header, pos);
    pos += header.length;
  }

  for (const chunk of buildEndRecords(prepared.length, centralTotal, centralOffset)) {
    output.set(chunk, pos);
    pos += chunk.length;
  }

  return output;
}

export function createZipBlob(entries = []) {
  const encoder = new TextEncoder();
  const used = new Set();
  const records = [];
  const parts = [];
  let offset = 0;

  for (const entry of entries || []) {
    const name = makeUniqueEntryName(entry?.name || `file-${records.length + 1}`, used);
    const nameBytes = encoder.encode(name);
    const data = entry?.data instanceof Uint8Array
      ? entry.data
      : entry?.data instanceof ArrayBuffer
        ? new Uint8Array(entry.data)
        : new Uint8Array(entry?.data || 0);
    const checksum = crc32(data);
    const {time, date} = toDosDateTime(entry?.lastModified);
    const record = {nameBytes, size: data.length, checksum, time, date, offset};
    const localHeader = buildLocalHeader(record);
    parts.push(localHeader);
    if (data.length) parts.push(data);
    offset += localHeader.length + data.length;
    records.push(record);
  }

  const centralOffset = offset;
  let centralSize = 0;
  for (const record of records) {
    const header = buildCentralHeader(record);
    parts.push(header);
    centralSize += header.length;
  }
  for (const chunk of buildEndRecords(records.length, centralSize, centralOffset)) {
    parts.push(chunk);
  }
  return new Blob(parts, {type: 'application/zip'});
}
