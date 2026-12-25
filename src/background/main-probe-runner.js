// CSP-safe on-demand MAIN-world probe runner using chrome.scripting.executeScript({ world: 'MAIN' }).
// Completely replaces legacy handleMessage.CQ9roOTp.js <script src="chrome-extension://.../js/get-*.js">
// DOM injection, eliminating web_accessible_resources exposure and window.postMessage spoofing.

import {resolveAdapter} from '../sites/registry.js';

/**
 * Executes a site's compiled MAIN-world probe script (`probes/<site>.js`) on demand
 * and returns the normalized `{ videoInfos, pageTitle, thumbnail, thumbnails }` payload directly.
 */
export async function runMainWorldProbe({
  tabId,
  frameId = 0,
  pageUrl = '',
  scriptingApi = globalThis.chrome?.scripting
} = {}) {
  if (!Number.isInteger(tabId) || tabId < 0) return {videoInfos: []};
  if (typeof scriptingApi?.executeScript !== 'function') return {videoInfos: []};

  const adapter = resolveAdapter(pageUrl);
  const probeFile = adapter?.probeScript?.outFile || (adapter?.probeScript ? `probes/${adapter.id}.js` : '');
  if (!probeFile) return {videoInfos: []};

  try {
    const results = await scriptingApi.executeScript({
      target: {tabId, frameIds: [Number.isInteger(frameId) ? frameId : 0]},
      world: 'MAIN',
      files: [probeFile]
    });
    const raw = Array.isArray(results) ? results[0]?.result : null;
    if (!raw || typeof raw !== 'object') return {videoInfos: []};
    const videoInfos = Array.isArray(raw.videoInfos) ? raw.videoInfos : (Array.isArray(raw) ? raw : []);
    return {
      pageUrl: raw.pageUrl || pageUrl,
      pageTitle: raw.pageTitle || '',
      thumbnail: raw.thumbnail || '',
      thumbnails: Array.isArray(raw.thumbnails) ? raw.thumbnails : [],
      videoInfos
    };
  } catch (error) {
    return {videoInfos: [], error: error?.message || String(error)};
  }
}
