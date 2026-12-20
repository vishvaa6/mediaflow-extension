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
    prepared.push({nameBytes, data, checksum, time, date, offset: localTotal});
    localTotal += 30 + nameBytes.length + data.length;
    centralTotal += 46 + nameBytes.length;
  }

  const output = new Uint8Array(localTotal + centralTotal + 22);
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
  let pos = 0;

  // Local file headers + uncompressed data (method 0 / STORE).
  for (const item of prepared) {
    view.setUint32(pos, 0x04034b50, true); // Local file header signature
    view.setUint16(pos + 4, 20, true); // Version needed to extract
    view.setUint16(pos + 6, 0x0800, true); // General purpose bit flag: UTF-8
    view.setUint16(pos + 8, 0, true); // Compression method: STORE
    view.setUint16(pos + 10, item.time, true);
    view.setUint16(pos + 12, item.date, true);
    view.setUint32(pos + 14, item.checksum, true);
    view.setUint32(pos + 18, item.data.length, true); // Compressed size
    view.setUint32(pos + 22, item.data.length, true); // Uncompressed size
    view.setUint16(pos + 26, item.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true); // Extra field length
    pos += 30;
    output.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
    output.set(item.data, pos);
    pos += item.data.length;
  }

  // Central directory headers.
  const centralOffset = pos;
  for (const item of prepared) {
    view.setUint32(pos, 0x02014b50, true); // Central directory signature
    view.setUint16(pos + 4, 20, true); // Version made by
    view.setUint16(pos + 6, 20, true); // Version needed to extract
    view.setUint16(pos + 8, 0x0800, true); // General purpose bit flag: UTF-8
    view.setUint16(pos + 10, 0, true); // Compression method: STORE
    view.setUint16(pos + 12, item.time, true);
    view.setUint16(pos + 14, item.date, true);
    view.setUint32(pos + 16, item.checksum, true);
    view.setUint32(pos + 20, item.data.length, true);
    view.setUint32(pos + 24, item.data.length, true);
    view.setUint16(pos + 28, item.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true); // Extra field length
    view.setUint16(pos + 32, 0, true); // File comment length
    view.setUint16(pos + 34, 0, true); // Disk number start
    view.setUint16(pos + 36, 0, true); // Internal file attributes
    view.setUint32(pos + 38, 0, true); // External file attributes
    view.setUint32(pos + 42, item.offset, true); // Relative offset of local header
    pos += 46;
    output.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
  }

  // End of central directory record.
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true); // Disk number
  view.setUint16(pos + 6, 0, true); // Disk with central directory
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, centralTotal, true);
  view.setUint32(pos + 16, centralOffset, true);
  view.setUint16(pos + 20, 0, true); // Comment length

  return output;
}

export function createZipBlob(entries = []) {
  return new Blob([buildZipBytes(entries)], {type: 'application/zip'});
}
