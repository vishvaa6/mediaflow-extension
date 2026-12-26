import {parseProfileDocument} from '../core/profile-crawler.js';
import {getVideoMetadata} from '../core/metadata.js';
import {installOffscreenDownloads} from './offscreen-downloads.js';
import {convertImageBlob} from './image-converter.js';
import {extractVideoFrames} from './frame-extractor.js';
import {HlsDownloader, removeHlsCache} from './hls-downloader.js';
import {createMp4Remuxer} from './mp4-output.js';

const BLOB_URL_TTL_MS = 15 * 60 * 1000;

let keepaliveTimer = null;
const keepaliveJobs = new Set();
const activeBlobs = new Map();

function syncKeepalive() {
  if (keepaliveTimer != null) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }
  if (keepaliveJobs.size || activeBlobs.size) {
    keepaliveTimer = setInterval(() => chrome.runtime.sendMessage({type: 'profile-scan-ping'}).catch(() => {}), 20000);
    keepaliveTimer?.unref?.();
  }
}

function revokeTrackedBlob(blobUrl) {
  const entry = activeBlobs.get(blobUrl);
  if (entry?.timerId != null) clearTimeout(entry.timerId);
  activeBlobs.delete(blobUrl);
  if (blobUrl) {
    try { URL.revokeObjectURL(blobUrl); } catch {}
  }
  if (entry?.opfsFileName) {
    navigator.storage?.getDirectory?.().then(root => root.removeEntry(entry.opfsFileName)).catch(() => {});
  }
  syncKeepalive();
}

function trackBlob(blob, {opfsFileName = ''} = {}) {
  const blobUrl = URL.createObjectURL(blob);
  const timerId = setTimeout(() => revokeTrackedBlob(blobUrl), BLOB_URL_TTL_MS);
  timerId?.unref?.();
  activeBlobs.set(blobUrl, {createdAt: Date.now(), timerId, opfsFileName});
  syncKeepalive();
  return blobUrl;
}

const downloads = installOffscreenDownloads({
  onRunsChange(activeCount) {
    if (activeCount > 0) keepaliveJobs.add('downloads');
    else keepaliveJobs.delete('downloads');
    syncKeepalive();
  }
});

async function ensureMuxJs() {
  if (globalThis.muxjs?.Transmuxer) return;
  const url = typeof chrome !== 'undefined' && chrome.runtime?.getURL
    ? chrome.runtime.getURL('assets/vendor/mux-mp4.min.js')
    : '../assets/vendor/mux-mp4.min.js';
  if (typeof document !== 'undefined' && document.head) {
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.onload = () => resolve();
      s.onerror = () => reject(Error('Failed to load mux-mp4.min.js'));
      document.head.appendChild(s);
    });
    if (globalThis.muxjs?.Transmuxer) return;
  }
  await import(/* @vite-ignore */ url);
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id && sender.id !== chrome.runtime.id) return false;

  if (message.type === 'offscreen-idle-status') {
    const runs = downloads.activeCount();
    const blobs = activeBlobs.size;
    const fetches = downloads.activeFetchCount();
    const keepalives = keepaliveJobs.size;
    const idle = runs === 0 && blobs === 0 && fetches === 0 && keepalives === 0;
    respond({ok: true, idle, runs, blobs, fetches, keepalives});
    return false;
  }

  if (message.type === 'video-parse-metadata') {
    try {
      respond({ok: true, metadata: getVideoMetadata(new DOMParser().parseFromString(message.html, 'text/html'), message.pageUrl)});
    } catch (error) {
      respond({ok: false, error: error.message});
    }
    return false;
  }

  if (message.type === 'profile-parse-html') {
    try {
      respond({ok: true, result: parseProfileDocument(new DOMParser().parseFromString(message.html, 'text/html'), message.pageUrl)});
    } catch (error) {
      respond({ok: false, error: error.message});
    }
    return false;
  }

  if (message.type === 'profile-scan-keepalive') {
    const job = message.job || 'scan';
    if (message.enabled) keepaliveJobs.add(job);
    else keepaliveJobs.delete(job);
    syncKeepalive();
    return false;
  }

  if (message.type === 'revoke-blob-url') {
    revokeTrackedBlob(message.blobUrl);
    return false;
  }

  if (message.type === 'OPFS_TO_BLOB_URL') {
    (async () => {
      try {
        const root = await navigator.storage.getDirectory();
        const file = await (await root.getFileHandle(message.filename)).getFile();
        const blob = new Blob([file], {type: message.mimeType || file.type || 'application/octet-stream'});
        const blobUrl = trackBlob(blob);
        respond({ok: true, blobUrl});
      } catch (error) {
        respond({ok: false, error: error?.message || String(error)});
      }
    })();
    return true;
  }

  if (message.type === 'convert-image-blob') {
    (async () => {
      try {
        let sourceBlob;
        if (message.filename) {
          const root = await navigator.storage.getDirectory();
          const file = await (await root.getFileHandle(message.filename)).getFile();
          sourceBlob = new Blob([file], {type: message.mimeType || file.type || 'application/octet-stream'});
        } else if (message.url) {
          const response = await fetch(message.url, {cache: 'force-cache'});
          if (!response.ok) throw Error(`HTTP ${response.status}: unable to fetch image`);
          const contentType = response.headers.get('Content-Type') || message.mimeType || 'application/octet-stream';
          sourceBlob = new Blob([await response.arrayBuffer()], {type: contentType});
        } else {
          throw Error('Missing image filename or url');
        }
        const converted = await convertImageBlob(sourceBlob, {
          targetFormat: message.targetFormat || 'original',
          quality: message.quality ?? 0.92,
          sourceExt: message.sourceExt || ''
        });
        const blobUrl = trackBlob(converted.blob);
        respond({
          ok: true,
          blobUrl,
          ext: converted.ext,
          mimeType: converted.mimeType,
          bytes: converted.blob.size,
          converted: Boolean(converted.converted),
          fallbackUsed: Boolean(converted.fallbackUsed)
        });
      } catch (error) {
        respond({ok: false, error: error?.message || String(error)});
      }
    })();
    return true;
  }

  if (message.type === 'offscreen-extract-video-frames') {
    (async () => {
      const jobKey = `frames:${message.taskId || Date.now()}`;
      keepaliveJobs.add(jobKey);
      syncKeepalive();
      let tempSourceBlobUrl = null;
      let tempHlsCache = '';
      const tempOpfsFiles = [];
      let headerRuleId = 0;

      const sendProgress = ({index = 0, total = 0, progress = 0, phase = 'extracting'} = {}) => {
        if (!message.taskId) return;
        chrome.runtime.sendMessage({
          type: 'extract-video-frames-progress',
          taskId: message.taskId,
          index,
          total,
          progress: Math.max(0, Math.min(100, Math.round(progress))),
          phase
        }).catch(() => {});
      };

      const prepareHlsSource = async () => {
        sendProgress({index: 0, total: 0, progress: 2, phase: 'loading'});
        await ensureMuxJs().catch(() => {});
        tempHlsCache = `mf-frames-hls-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const headerBridge = {
          add: async (url, headers) => {
            const rule = await chrome.runtime.sendMessage({type: 'mf-header-add', url, headers});
            return rule?.success && rule.result ? rule.result : 0;
          },
          remove: id => chrome.runtime.sendMessage({type: 'mf-header-release', id}).catch(() => {})
        };
        let readyOutput = null;
        let hlsFailure = null;
        let lastHlsSent = 0;
        const hls = new HlsDownloader({
          saveFile: async output => { readyOutput = output; },
          headerBridge,
          maxConcurrent: 4,
          timeout: 60000,
          transmuxerFactory: globalThis.muxjs?.Transmuxer
            ? () => new globalThis.muxjs.Transmuxer({keepOriginalTimestamps: false, remux: true})
            : undefined,
          onProgress: data => {
            const now = Date.now();
            const rawPct = Math.max(0, Math.min(100, Number(data?.progress) || 0));
            if (rawPct < 100 && now - lastHlsSent < 150) return;
            lastHlsSent = now;
            sendProgress({index: 0, total: 0, progress: Math.max(2, Math.min(45, Math.round((rawPct / 100) * 45))), phase: 'loading'});
          },
          onFailure: err => { hlsFailure = err; }
        });
        await hls.start(message.url, {
          fileName: 'frames.mp4',
          headers: message.headers || {},
          quality: message.qualityChoice || '',
          audioUrl: '',
          opfsFileName: tempHlsCache,
          outputFormat: 'mp4',
          videoOnly: true
        });
        if (hlsFailure) throw hlsFailure;
        if (!readyOutput?.opfsFileName || readyOutput.format !== 'mp4') {
          throw Error('Unable to convert HLS stream to MP4 for frame extraction.');
        }
        const root = await navigator.storage.getDirectory();
        const file = await (await root.getFileHandle(readyOutput.opfsFileName)).getFile();
        tempSourceBlobUrl = URL.createObjectURL(new Blob([file], {type: 'video/mp4'}));
        sendProgress({index: 0, total: 0, progress: 45, phase: 'loading'});
        return tempSourceBlobUrl;
      };

      const remuxTsOpfsToMp4 = async tsFileName => {
        await ensureMuxJs().catch(() => {});
        const root = await navigator.storage.getDirectory();
        const mp4FileName = `mf-frames-ts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`;
        tempOpfsFiles.push(mp4FileName);
        const remuxer = await createMp4Remuxer({
          root,
          output: mp4FileName,
          transmuxerFactory: () => new globalThis.muxjs.Transmuxer({keepOriginalTimestamps: false, remux: true}),
          fragmented: false,
          videoOnly: true
        });
        try {
          await remuxer.append({cacheName: tsFileName, track: 'main', duration: 0, discontinuity: 0});
          await remuxer.finish();
        } finally {
          await remuxer.abort().catch(() => {});
        }
        const file = await (await root.getFileHandle(mp4FileName)).getFile();
        return new Blob([file], {type: 'video/mp4'});
      };

      const inferVideoMime = (rawType, urlStr) => {
        if (rawType && rawType !== 'application/octet-stream' && rawType !== 'binary/octet-stream') return rawType;
        if (/\.webm(?:[?#]|$)/i.test(urlStr)) return 'video/webm';
        if (/\.og[gv](?:[?#]|$)/i.test(urlStr)) return 'video/ogg';
        if (/\.mov(?:[?#]|$)/i.test(urlStr)) return 'video/quicktime';
        if (/\.mkv(?:[?#]|$)/i.test(urlStr)) return 'video/x-matroska';
        return 'video/mp4';
      };

      try {
        let sourceUrl = message.blobUrl || '';
        let usedStagedLoad = false;
        if (!sourceUrl && message.url) {
          const declaredFmt = String(message.sourceFormat || '').trim().toLowerCase();
          if (declaredFmt === 'm3u8' || /\.m3u8(?:[?#]|$)/i.test(message.url)) {
            usedStagedLoad = true;
            sourceUrl = await prepareHlsSource();
          } else {
            sendProgress({index: 0, total: 0, progress: 0, phase: 'loading'});
            if (message.headers && typeof message.headers === 'object') {
              try {
                const rule = await chrome.runtime.sendMessage({type: 'mf-header-add', url: message.url, headers: message.headers});
                if (rule?.success && rule.result) headerRuleId = rule.result;
              } catch {}
            }
            const fetchVideoSource = async credentials => {
              const response = await fetch(message.url, {credentials});
              if (!response.ok) return null;
              const rawType = String(response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
              if (/mpegurl|x-mpegurl/i.test(rawType)) {
                await response.body?.cancel?.().catch(() => {});
                return {isHls: true};
              }
              if (/^text\/html\b/i.test(rawType)) {
                await response.body?.cancel?.().catch(() => {});
                throw Error('Video URL returned an HTML page instead of a playable video.');
              }
              const totalBytes = Number(response.headers.get('Content-Length')) || 0;
              const hasOpfs = typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
              if (hasOpfs && response.body?.getReader) {
                const root = await navigator.storage.getDirectory();
                const srcFileName = `mf-frames-src-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.bin`;
                tempOpfsFiles.push(srcFileName);
                const handle = await root.getFileHandle(srcFileName, {create: true});
                const writer = await handle.createWritable();
                const reader = response.body.getReader();
                let received = 0;
                let headBytes = null;
                let lastSent = 0;
                try {
                  while (true) {
                    const {done, value} = await reader.read();
                    if (done) break;
                    if (!value?.byteLength) continue;
                    if (!headBytes) {
                      headBytes = value.subarray(0, Math.min(256, value.byteLength));
                      const headText = new TextDecoder().decode(headBytes.subarray(0, Math.min(16, headBytes.byteLength))).trimStart();
                      if (headText.startsWith('#EXTM3U')) {
                        await reader.cancel().catch(() => {});
                        await writer.abort().catch(() => {});
                        return {isHls: true};
                      }
                    }
                    await writer.write(value);
                    received += value.byteLength;
                    if (totalBytes > 0) {
                      const now = Date.now();
                      if (now - lastSent >= 150) {
                        lastSent = now;
                        sendProgress({index: 0, total: 0, progress: Math.max(2, Math.min(45, Math.round((received / totalBytes) * 45))), phase: 'loading'});
                      }
                    }
                  }
                  await writer.close();
                } catch (err) {
                  await reader.cancel().catch(() => {});
                  await writer.abort().catch(() => {});
                  throw err;
                }
                if (!received) return null;
                const isTs = declaredFmt === 'ts' || /\.ts(?:[?#]|$)/i.test(message.url) || rawType === 'video/mp2t' ||
                  (headBytes && headBytes.length >= 189 && headBytes[0] === 0x47 && headBytes[188] === 0x47);
                if (isTs) {
                  sendProgress({index: 0, total: 0, progress: 45, phase: 'loading'});
                  return {blob: await remuxTsOpfsToMp4(srcFileName), staged: true};
                }
                return {blob: new Blob([await handle.getFile()], {type: inferVideoMime(rawType, message.url)}), staged: totalBytes > 0};
              }
              const buffer = await response.arrayBuffer();
              if (!buffer.byteLength) return null;
              const headText = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(16, buffer.byteLength))).trimStart();
              if (headText.startsWith('#EXTM3U')) return {isHls: true};
              return {blob: new Blob([buffer], {type: inferVideoMime(rawType, message.url)}), staged: false};
            };
            try {
              let fetched = await fetchVideoSource('include').catch(err => {
                if (/HTML page/i.test(err?.message || '')) throw err;
                return null;
              });
              if (!fetched) {
                fetched = await fetchVideoSource('omit').catch(err => {
                  if (/HTML page/i.test(err?.message || '')) throw err;
                  return null;
                });
              }
              if (fetched?.isHls) {
                usedStagedLoad = true;
                sourceUrl = await prepareHlsSource();
              } else if (fetched?.blob) {
                usedStagedLoad = Boolean(fetched.staged);
                tempSourceBlobUrl = URL.createObjectURL(fetched.blob);
                sourceUrl = tempSourceBlobUrl;
              }
            } catch (fetchErr) {
              if (/HTML page/i.test(fetchErr?.message || '')) throw fetchErr;
            }
            if (!sourceUrl) sourceUrl = message.url;
          }
        }
        if (!sourceUrl) throw Error('Missing video URL for frame extraction');

        const packageAsZip = message.packageAsZip !== false;
        const mode = message.mode || 'interval';
        let lastProgressSent = 0;
        const reportProgress = ({index, total, phase}) => {
          if (!message.taskId || !total) return;
          const now = Date.now();
          if (index > 1 && index < total && phase !== 'saving' && now - lastProgressSent < 120) return;
          lastProgressSent = now;
          const rawProgress = (index / total) * 100;
          const progress = usedStagedLoad
            ? Math.max(45, Math.min(100, Math.round(45 + rawProgress * 0.55)))
            : Math.max(0, Math.min(100, Math.round(rawProgress)));
          sendProgress({index, total, progress, phase: phase || (index >= total ? 'saving' : 'extracting')});
        };
        const zipOpfsFileName = packageAsZip ? `mf-frames-zip-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.zip` : '';
        const result = await extractVideoFrames({
          blobUrl: sourceUrl,
          mode,
          intervalSec: message.intervalSec ?? 2,
          frameCount: message.frameCount ?? 10,
          fps: message.fps ?? 24,
          startSec: message.startSec ?? 0,
          endSec: message.endSec ?? 0,
          format: message.format || 'png',
          quality: message.quality ?? 0.92,
          maxFrames: message.maxFrames ?? (mode === 'fps' ? 3600 : 300),
          packageAsZip,
          zipOpfsFileName,
          baseName: message.baseName || 'frame',
          onProgress: reportProgress
        });
        if (packageAsZip) {
          respond({
            ok: true,
            zipBlobUrl: trackBlob(result.zipBlob, {opfsFileName: result.zipOpfsFileName || ''}),
            ext: 'zip',
            mimeType: 'application/zip',
            count: result.count,
            name: result.name,
            bytes: result.zipBlob.size
          });
        } else {
          respond({
            ok: true,
            files: result.files.map(file => ({
              blobUrl: trackBlob(file.blob),
              ext: file.ext,
              mimeType: file.mimeType,
              name: file.name,
              bytes: file.bytes
            })),
            count: result.count
          });
        }
      } catch (error) {
        respond({ok: false, error: error?.message || String(error)});
      } finally {
        keepaliveJobs.delete(jobKey);
        syncKeepalive();
        if (headerRuleId) chrome.runtime.sendMessage({type: 'mf-header-release', id: headerRuleId}).catch(() => {});
        if (tempSourceBlobUrl) try { URL.revokeObjectURL(tempSourceBlobUrl); } catch {}
        if (tempHlsCache) await removeHlsCache(tempHlsCache).catch(() => {});
        if (tempOpfsFiles.length && typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function') {
          const root = await navigator.storage.getDirectory().catch(() => null);
          if (root) {
            for (const name of tempOpfsFiles) await root.removeEntry(name).catch(() => {});
          }
        }
      }
    })();
    return true;
  }

  return false;
});
