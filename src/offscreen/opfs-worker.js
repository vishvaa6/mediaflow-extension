// Dedicated OPFS SyncAccessHandle helper for Worker contexts (download-worker / opfs-worker).
// Always guarantees strict try/finally close() so OPFS file locks never leak across retries or aborts.

export function supportsSyncAccessHandle() {
  return typeof FileSystemFileHandle !== 'undefined' &&
    typeof FileSystemFileHandle.prototype?.createSyncAccessHandle === 'function';
}

/**
 * Atomic file write using OPFS FileSystemSyncAccessHandle (Worker-only) when available,
 * falling back cleanly to createWritable() in Window/Offscreen/test contexts.
 */
export async function writeOpfsAtomic(root, name, data) {
  const handle = await root.getFileHandle(name, {create: true});
  if (typeof handle.createSyncAccessHandle === 'function') {
    const access = await handle.createSyncAccessHandle();
    try {
      access.truncate(0);
      const view = data instanceof Uint8Array
        ? data
        : typeof data === 'string'
          ? new TextEncoder().encode(data)
          : data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      let written = 0;
      while (written < view.byteLength) {
        const count = access.write(view.subarray(written), {at: written});
        if (!(count > 0)) throw new Error(`OPFS sync write stalled on ${name}`);
        written += count;
      }
      access.flush();
      return written;
    } finally {
      try { access.close(); } catch {}
    }
  }

  const writer = await handle.createWritable();
  try {
    await writer.write(data);
    await writer.close();
    return typeof data === 'string' ? data.length : (data?.byteLength || 0);
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

/**
 * Opens an appendable OPFS sink backed by FileSystemSyncAccessHandle when inside a Worker,
 * or FileSystemWritableFileStream otherwise. Strict close()/abort() guarantees no leaked handles.
 */
export async function openOpfsSink(root, name, {keepExistingData = false, initialOffset = 0} = {}) {
  const handle = await root.getFileHandle(name, {create: true});
  if (typeof handle.createSyncAccessHandle === 'function') {
    const access = await handle.createSyncAccessHandle();
    let closed = false;
    let offset = keepExistingData ? Math.max(0, Number(initialOffset) || access.getSize()) : 0;
    if (!keepExistingData) {
      access.truncate(0);
    } else if (offset < access.getSize()) {
      // Allow seeking to exact resume offset while preserving earlier bytes
    }
    const closeHandle = () => {
      if (closed) return;
      closed = true;
      try { access.flush(); } catch {}
      try { access.close(); } catch {}
    };
    return {
      isSync: true,
      async seek(pos) {
        if (closed) throw new Error('OPFS sink is closed');
        offset = Math.max(0, Number(pos) || 0);
      },
      async write(chunk) {
        if (closed) throw new Error('OPFS sink is closed');
        const view = chunk instanceof Uint8Array
          ? chunk
          : chunk instanceof ArrayBuffer
            ? new Uint8Array(chunk)
            : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        let sent = 0;
        while (sent < view.byteLength) {
          const n = access.write(view.subarray(sent), {at: offset + sent});
          if (!(n > 0)) throw new Error(`OPFS sync sink stalled on ${name}`);
          sent += n;
        }
        offset += sent;
        return sent;
      },
      async writeAt(pos, chunk) {
        if (closed) throw new Error('OPFS sink is closed');
        const view = chunk instanceof Uint8Array
          ? chunk
          : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        let sent = 0;
        while (sent < view.byteLength) {
          const n = access.write(view.subarray(sent), {at: pos + sent});
          if (!(n > 0)) throw new Error(`OPFS sync writeAt stalled on ${name}`);
          sent += n;
        }
        return sent;
      },
      getOffset: () => offset,
      async close() {
        closeHandle();
      },
      async abort() {
        closeHandle();
      }
    };
  }

  const writer = await handle.createWritable({keepExistingData});
  let closed = false;
  let offset = keepExistingData ? Math.max(0, Number(initialOffset) || 0) : 0;
  if (keepExistingData && offset > 0) {
    await writer.seek(offset);
  }
  return {
    isSync: false,
    async seek(pos) {
      if (closed) throw new Error('OPFS sink is closed');
      offset = Math.max(0, Number(pos) || 0);
      await writer.seek(offset);
    },
    async write(chunk) {
      if (closed) throw new Error('OPFS sink is closed');
      await writer.write(chunk);
      const len = chunk?.byteLength ?? chunk?.length ?? 0;
      offset += len;
      return len;
    },
    async writeAt(pos, chunk) {
      if (closed) throw new Error('OPFS sink is closed');
      await writer.seek(pos);
      await writer.write(chunk);
      await writer.seek(offset);
      return chunk?.byteLength ?? chunk?.length ?? 0;
    },
    getOffset: () => offset,
    async close() {
      if (closed) return;
      closed = true;
      await writer.close();
    },
    async abort() {
      if (closed) return;
      closed = true;
      await writer.abort().catch(() => {});
    }
  };
}

// Also support standalone dedicated-worker RPC usage if spawned directly via new Worker('./opfs-worker.js')
if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined' && !self.__MF_DOWNLOAD_WORKER__) {
  const sinks = new Map();
  self.onmessage = async ({data}) => {
    if (!data?.op || !data?.id) return;
    try {
      const root = await navigator.storage.getDirectory();
      if (data.op === 'writeAtomic') {
        const bytes = await writeOpfsAtomic(root, data.name, data.bytes);
        self.postMessage({id: data.id, ok: true, bytes});
      } else if (data.op === 'open') {
        const sink = await openOpfsSink(root, data.name, data.options || {});
        sinks.set(data.handleId, sink);
        self.postMessage({id: data.id, ok: true, isSync: sink.isSync});
      } else if (data.op === 'write') {
        const sink = sinks.get(data.handleId);
        if (!sink) throw new Error('Unknown OPFS handle');
        const bytes = await sink.write(data.bytes);
        self.postMessage({id: data.id, ok: true, bytes});
      } else if (data.op === 'close') {
        const sink = sinks.get(data.handleId);
        sinks.delete(data.handleId);
        await sink?.close?.();
        self.postMessage({id: data.id, ok: true});
      } else if (data.op === 'abort') {
        const sink = sinks.get(data.handleId);
        sinks.delete(data.handleId);
        await sink?.abort?.();
        self.postMessage({id: data.id, ok: true});
      } else if (data.op === 'remove') {
        await root.removeEntry(data.name).catch(() => {});
        self.postMessage({id: data.id, ok: true});
      } else {
        throw new Error(`Unsupported OPFS op: ${data.op}`);
      }
    } catch (error) {
      self.postMessage({id: data.id, ok: false, error: error?.message || String(error)});
    }
  };
}
