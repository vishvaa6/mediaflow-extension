import {parseProfileDocument} from '../../../assets/js/profile-scanner.js';
import {getVideoMetadata} from '../../../assets/js/video-details.js';
import {installOffscreenDownloads} from '../../../assets/js/offscreen-downloads.js';
import {convertImageBlob} from '../../../assets/js/image-converter.js';
import {extractVideoFrames} from '../../../assets/js/frame-extractor.js';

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
  syncKeepalive();
}

function trackBlob(blob) {
  const blobUrl = URL.createObjectURL(blob);
  const timerId = setTimeout(() => revokeTrackedBlob(blobUrl), BLOB_URL_TTL_MS);
  timerId?.unref?.();
  activeBlobs.set(blobUrl, {createdAt: Date.now(), timerId});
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
    try { respond({ok: true, metadata: getVideoMetadata(new DOMParser().parseFromString(message.html, 'text/html'), message.pageUrl)}); }
    catch (error) { respond({ok: false, error: error.message}); }
    return false;
  }
  if (message.type === 'profile-parse-html') {
    try { respond({ok: true, result: parseProfileDocument(new DOMParser().parseFromString(message.html, 'text/html'), message.pageUrl)}); }
    catch (error) { respond({ok: false, error: error.message}); }
    return false;
  }
  if (message.type === 'profile-scan-keepalive') {
    const job = message.job || 'scan';
    if (message.enabled) keepaliveJobs.add(job); else keepaliveJobs.delete(job);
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
      } catch (error) { respond({ok: false, error: error?.message || String(error)}); }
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
  if (message.type === 'extract-video-frames') {
    (async () => {
      let tempSourceBlobUrl = null;
      let headerRuleId = 0;
      try {
        let sourceUrl = message.blobUrl || '';
        if (!sourceUrl && message.url) {
          if (/\.m3u8(?:[?#]|$)/i.test(message.url)) {
            throw Error('Frame extraction requires a direct MP4/WebM video URL (HLS/M3U8 playlists are not supported).');
          }
          if (message.headers && typeof message.headers === 'object') {
            try {
              const rule = await chrome.runtime.sendMessage({type: 'mf-header-add', url: message.url, headers: message.headers});
              if (rule?.success && rule.result) headerRuleId = rule.result;
            } catch {}
          }
          try {
            const response = await fetch(message.url, {credentials: 'include'});
            if (response.ok) {
              const contentType = String(response.headers.get('Content-Type') || 'video/mp4');
              if (/mpegurl|x-mpegurl/i.test(contentType)) {
                throw Error('Frame extraction requires a direct MP4/WebM video URL (HLS/M3U8 playlists are not supported).');
              }
              if (/^text\/html\b/i.test(contentType)) {
                throw Error('Video URL returned an HTML page instead of a playable video.');
              }
              const blob = new Blob([await response.arrayBuffer()], {type: contentType});
              tempSourceBlobUrl = URL.createObjectURL(blob);
              sourceUrl = tempSourceBlobUrl;
            }
          } catch (fetchErr) {
            if (/HLS\/M3U8|HTML page/i.test(fetchErr?.message || '')) throw fetchErr;
          }
          if (!sourceUrl) sourceUrl = message.url;
        }
        if (!sourceUrl) throw Error('Missing video URL for frame extraction');
        const packageAsZip = message.packageAsZip !== false;
        const mode = message.mode || 'interval';
        let lastProgressSent = 0;
        const reportProgress = ({index, total}) => {
          if (!message.taskId || !total) return;
          const now = Date.now();
          if (index > 1 && index < total && now - lastProgressSent < 150) return;
          lastProgressSent = now;
          const progress = Math.max(0, Math.min(100, Math.round((index / total) * 100)));
          chrome.runtime.sendMessage({
            type: 'extract-video-frames-progress',
            taskId: message.taskId,
            index,
            total,
            progress
          }).catch(() => {});
        };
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
          baseName: message.baseName || 'frame',
          onProgress: reportProgress
        });
        if (packageAsZip) {
          const zipBlobUrl = trackBlob(result.zipBlob);
          respond({
            ok: true,
            zipBlobUrl,
            ext: 'zip',
            mimeType: 'application/zip',
            count: result.count,
            name: result.name,
            bytes: result.zipBlob.size
          });
        } else {
          const files = result.files.map(file => ({
            blobUrl: trackBlob(file.blob),
            ext: file.ext,
            mimeType: file.mimeType,
            name: file.name,
            bytes: file.bytes
          }));
          respond({ok: true, files, count: result.count});
        }
      } catch (error) {
        respond({ok: false, error: error?.message || String(error)});
      } finally {
        if (headerRuleId) {
          chrome.runtime.sendMessage({type: 'mf-header-release', id: headerRuleId}).catch(() => {});
        }
        if (tempSourceBlobUrl) {
          try { URL.revokeObjectURL(tempSourceBlobUrl); } catch {}
        }
      }
    })();
    return true;
  }
  return false;
});
