// Dedicated Transfer Worker spawned by src/offscreen/offscreen-downloads.js.
// Supports OPFS streaming downloads and JS mux.js/Mp4File remuxing.
self.__MF_DOWNLOAD_WORKER__ = true;

import {HlsDownloader} from './hls-downloader.js';
import {DirectDownloader} from './direct-downloader.js';
import {resolveMedia} from '../core/resolver.js';
import {mediaHeaders} from '../core/media-headers.js';
import {resolveAdapter} from '../sites/registry.js';
import {fetchBytes, errorData, restoreError, networkError} from '../core/utils/network-errors.js';
import {createProgressReporter} from './progress-reporter.js';

let engine, task, controller, reporter, stopped = false, callId = 0;
const pending = new Map();
const emit = (event, data = {}) => postMessage({event, ...data});

function rpc(method, params) {
  const id = ++callId;
  return new Promise((resolve, reject) => {
    pending.set(id, {resolve, reject});
    postMessage({rpc: true, id, method, params});
  });
}

const headerBridge = {
  add: (url, headers) => rpc('headers', {url, headers}),
  remove: id => rpc('release-headers', {id})
};

async function fetchText(url, headers = {}) {
  const id = await headerBridge.add(url, headers);
  const clean = new Headers(headers);
  for (const key of ['Origin', 'Referer', 'Cookie']) clean.delete(key);
  try {
    return new TextDecoder().decode((await fetchBytes(url, {headers: clean, signal: controller.signal, maxBytes: 16 * 1024 * 1024})).data);
  } finally {
    if (id) await headerBridge.remove(id);
  }
}

async function fetchPageHtml(pageUrl) {
  const adapter = resolveAdapter(pageUrl);
  if (adapter?.needsInitialHtml && !adapter.needsInitialHtml(pageUrl)) return '';
  try {
    return await fetchText(pageUrl, {Referer: pageUrl});
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    if (adapter?.allowMissingInitialHtml) return '';
    throw error;
  }
}

async function resolveSource(strict = false) {
  const html = await fetchPageHtml(task.pageUrl);
  const source = await resolveMedia(
    html,
    task.pageUrl,
    task.quality,
    fetchText,
    {...(strict ? {format: task.format, strictQuality: true} : {}), preferMp4: task.outputFormat === 'mp4'}
  );
  source.headers = mediaHeaders(source.headers || task.headers, task.pageUrl);
  source.title ||= task.title;
  const persisted = strict && task.format === 'm3u8' ? {...source, url: task.url} : source;
  const result = await rpc('source', persisted);
  if (result?.skip) { stopped = true; return null; }
  Object.assign(task, persisted);
  emit('source', {source: persisted});
  return source;
}

async function ensureMuxJs() {
  if (globalThis.muxjs?.Transmuxer) return;
  const url = typeof chrome !== 'undefined' && chrome.runtime?.getURL
    ? chrome.runtime.getURL('assets/vendor/mux-mp4.min.js')
    : '../assets/vendor/mux-mp4.min.js';
  await import(/* @vite-ignore */ url);
}

async function run(value) {
  task = value;
  controller = new AbortController();
  stopped = false;
  reporter = createProgressReporter(data => emit('progress', {data}));
  try {
    if (!task.url) {
      reporter.update({phase: 'resolving', progress: 0});
      if (!await resolveSource()) return;
    }
    controller.signal.throwIfAborted();
    const hls = task.format === 'm3u8';
    const onProgress = data => {
      if (data.retrying) {
        reporter.update({phase: 'retrying', ...data});
        reporter.flush();
      } else {
        reporter.update({
          phase: 'downloading',
          retrying: false,
          retryAt: undefined,
          retryAttempt: undefined,
          retryMax: undefined,
          retryError: undefined,
          ...data
        });
      }
    };
    const onFailure = error => {
      reporter.flush();
      if (!stopped) emit('error', {error: errorData(networkError(error))});
    };
    const saveFile = async output => {
      controller.signal.throwIfAborted();
      reporter.flush();
      const outExt = output.format === 'm3u8' ? 'ts' : (output.format === 'jpeg' ? 'jpg' : output.format);
      emit('ready', {output: {...output, onProgress: undefined, outputExtension: outExt}});
    };
    const renewal = task.pageUrl ? () => resolveSource(true) : undefined;

    if (hls) {
      if (task.outputFormat === 'mp4') {
        await ensureMuxJs().catch(() => {});
      }
      controller.signal.throwIfAborted();
      engine = new HlsDownloader({
        saveFile,
        headerBridge,
        resolveSource: renewal,
        maxConcurrent: 4,
        timeout: 60000,
        transmuxerFactory: task.outputFormat === 'mp4' && globalThis.muxjs?.Transmuxer
          ? () => new globalThis.muxjs.Transmuxer({keepOriginalTimestamps: false, remux: true})
          : undefined,
        onProgress,
        onFailure
      });
      await engine.start(task.url, {
        fileName: task.fileName,
        headers: task.headers,
        quality: task.quality,
        audioUrl: task.audioUrl,
        opfsFileName: task.opfsCacheFileName,
        outputFormat: task.outputFormat || 'source',
        downloadSubdir: task.downloadSubdir
      });
    } else {
      engine = new DirectDownloader({
        saveFile,
        headerBridge,
        resolveSource: renewal,
        onSourceRefreshed: source => { Object.assign(task, source); emit('source', {source}); }
      });
      const directFormat = task.format === 'jpeg' ? 'jpg' : task.format;
      const isImage = directFormat === 'jpg' || directFormat === 'webp' || directFormat === 'png';
      const fallbackReason = !isImage && task.outputFormat === 'mp4' && directFormat === 'webm'
        ? 'MP4 is unavailable; saving the original WebM format.'
        : undefined;
      await engine.start({
        ...task,
        format: directFormat,
        opfsFileName: task.opfsCacheFileName,
        onProgress: data => onProgress({
          ...data,
          outputExtension: directFormat,
          outputCacheFileName: task.opfsCacheFileName,
          fallbackReason
        }),
        onFailure
      });
    }
  } catch (error) {
    reporter.flush();
    if (!stopped) emit('error', {error: errorData(networkError(error))});
  } finally {
    reporter.flush();
    reporter.dispose();
  }
}

onmessage = async ({data}) => {
  if (data.reply) {
    const waiter = pending.get(data.id);
    pending.delete(data.id);
    if (waiter) data.error ? waiter.reject(restoreError(data.error)) : waiter.resolve(data.result);
    return;
  }
  if (data.command === 'start') { run(data.task); return; }
  if (data.command === 'pause') {
    stopped = true;
    controller?.abort(new DOMException('Paused', 'AbortError'));
    await engine?.pauseSoft();
    reporter?.flush();
    emit('paused');
  }
};
