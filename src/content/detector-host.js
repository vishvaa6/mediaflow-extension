import {extractMedia} from '../core/generic-extractor.js';
import {mediaFormat, mediaHeight} from '../core/media-types.js';
import {mediaHeaders} from '../core/media-headers.js';
import {getVideoMetadata} from '../core/metadata.js';
import {collectMediaSources} from '../core/resolver.js';
import {fetchPlayerText} from './player-button.js';
import {expandHlsChoices, isMasterHlsPlaylist} from '../core/hls-playlist.js';
import {genericPlayerDetector, extractRelevantDocumentMarkup} from './generic-player.js';
import {installManagedSiteDetection} from './social-detector.js';
import {notifyIfContextInvalid} from './dom-utils.js';
import {resolveAdapter} from '../sites/registry.js';

export {extractRelevantDocumentMarkup};

const videoResource = /\.(?:m3u8|mp4|webm)(?:[?#]|$)/i;
const MAX_OBSERVED_RESOURCES = 64;

export function detectDocumentMedia(doc = document, baseUrl = location.href, timing = performance, extraResources = null) {
  const found = new Map();
  const add = (value, quality = 0, type = '', headers, audioUrl = '') => {
    try {
      const url = new URL(value, baseUrl);
      if (!/^https?:$/.test(url.protocol)) return;
      const video = {
        videoUrl: url.href,
        quality: mediaHeight(quality) || 'Auto',
        format: mediaFormat(url.href, type),
        headers: mediaHeaders(headers, baseUrl),
        ...(audioUrl ? {audioUrl} : {})
      };
      const old = found.get(url.href);
      if (!old || old.quality === 'Auto') {
        found.set(url.href, old ? {...old, ...video, audioUrl: video.audioUrl || old.audioUrl} : video);
      } else if (audioUrl && !old.audioUrl) {
        found.set(url.href, {...old, audioUrl});
      }
    } catch {}
  };

  const adapter = resolveAdapter(baseUrl);
  if (adapter?.skipLegacyInfo) {
    const player = adapter.isWatchPage?.(baseUrl) ? adapter.findMainPlayer?.(doc, baseUrl) : null;
    if (player) {
      if (player.currentSrc || player.getAttribute('src')) add(player.currentSrc || player.getAttribute('src'), player.videoHeight, player.getAttribute('type'));
      for (const source of player.querySelectorAll('source[src]')) add(source.getAttribute('src'), source.getAttribute('size') || source.getAttribute('label'), source.getAttribute('type'));
    }
    return {pageUrl: baseUrl, ...getVideoMetadata(doc, baseUrl), videoInfos: [...found.values()]};
  }

  for (const video of doc.querySelectorAll('video')) {
    if (video.currentSrc || video.getAttribute('src')) add(video.currentSrc || video.getAttribute('src'), video.videoHeight, video.getAttribute('type'));
  }
  for (const def of extractMedia(extractRelevantDocumentMarkup(doc)).definitions) {
    if (!def.isMetadata) add(def.videoUrl, def.quality, def.format, def.headers, def.audioUrl);
  }
  for (const entry of timing?.getEntriesByType?.('resource') || []) {
    if (videoResource.test(entry.name)) add(entry.name, entry.name.match(/(?:[/_.-])(\d{3,4})p?(?:[/_.-])/)?.[1]);
  }
  if (extraResources) {
    for (const item of extraResources) {
      if (typeof item === 'string') {
        if (videoResource.test(item)) add(item, item.match(/(?:[/_.-])(\d{3,4})p?(?:[/_.-])/)?.[1]);
      } else if (item?.videoUrl) {
        add(item.videoUrl, item.quality, item.format, item.headers, item.audioUrl);
      }
    }
  }
  return {pageUrl: baseUrl, ...getVideoMetadata(doc, baseUrl), videoInfos: [...found.values()].slice(-64)};
}

export function installMediaDetection() {
  let timer, last = '', currentPage = location.href, siteDetection = null, genericPlayers = null;
  const observedResources = new Set();
  let resolvedPage = {pageUrl: '', items: [], expandedUrls: new Set()};
  let resolvingPage = '';

  const rememberResource = name => {
    if (!name || !videoResource.test(name) || observedResources.has(name)) return false;
    observedResources.add(name);
    while (observedResources.size > MAX_OBSERVED_RESOURCES) observedResources.delete(observedResources.values().next().value);
    return true;
  };
  const extraForPage = pageUrl => [...observedResources, ...(resolvedPage.pageUrl === pageUrl ? resolvedPage.items : [])];

  const snapshot = () => {
    if (siteDetection) return siteDetection.snapshot();
    const result = detectDocumentMedia(document, location.href, performance, extraForPage(location.href));
    if (resolvedPage.pageUrl === location.href && resolvedPage.expandedUrls?.size) {
      result.videoInfos = result.videoInfos.filter(item => !resolvedPage.expandedUrls.has(item.videoUrl));
    }
    return result;
  };

  const resolvePageMedia = async (pageUrl, force = false) => {
    if (typeof document === 'undefined' || typeof location === 'undefined' || typeof window === 'undefined') return;
    const adapter = resolveAdapter(pageUrl);
    if (siteDetection || window.top !== window || adapter?.skipLegacyInfo) return;
    if (!force && (resolvedPage.pageUrl === pageUrl || resolvingPage === pageUrl)) return;
    resolvingPage = pageUrl;
    try {
      const html = extractRelevantDocumentMarkup(document);
      const {definitions = []} = await collectMediaSources(html, pageUrl, fetchPlayerText);
      if (location.href !== pageUrl) return;
      let networkItems = [];
      try {
        const send = globalThis.chrome?.runtime?.sendMessage;
        if (typeof send === 'function') {
          let timerId;
          const snap = await Promise.race([
            Promise.resolve().then(() => send({type: 'media-detection-snapshot'})),
            new Promise(resolve => { timerId = setTimeout(resolve, 1500); })
          ]);
          clearTimeout(timerId);
          if (snap && Array.isArray(snap.videoInfos) && (!snap.pageUrl || snap.pageUrl.split('#')[0] === pageUrl.split('#')[0])) {
            networkItems = snap.videoInfos;
          }
        }
      } catch {}
      if (location.href !== pageUrl) return;

      const candidateMap = new Map();
      const addCandidate = item => {
        if (!item) return;
        const rawUrl = typeof item === 'string' ? item : item.videoUrl;
        if (!rawUrl || !/^https?:/i.test(rawUrl)) return;
        try {
          const url = new URL(rawUrl, pageUrl).href;
          const format = mediaFormat(url, typeof item === 'string' ? '' : item.format);
          const quality = mediaHeight(typeof item === 'string' ? url.match(/(?:[/_.-])(\d{3,4})p?(?:[/_.-])/)?.[1] : item.quality) || 'Auto';
          const headers = mediaHeaders(typeof item === 'string' ? undefined : item.headers, pageUrl);
          const audioUrl = typeof item === 'string' ? '' : (item.audioUrl || '');
          const old = candidateMap.get(url);
          if (!old) candidateMap.set(url, {videoUrl: url, quality, format, headers, ...(audioUrl ? {audioUrl} : {})});
          else candidateMap.set(url, {...old, quality: old.quality === 'Auto' ? quality : old.quality, headers: {...headers, ...old.headers}, ...(old.audioUrl || audioUrl ? {audioUrl: old.audioUrl || audioUrl} : {})});
        } catch {}
      };
      for (const item of definitions) addCandidate(item);
      for (const item of observedResources) addCandidate(item);
      for (const item of networkItems) addCandidate(item);

      const expanded = [];
      const hlsCandidates = [...candidateMap.values()]
        .filter(item => item.format === 'm3u8')
        .sort((a, b) => Number(isMasterHlsPlaylist(b)) - Number(isMasterHlsPlaylist(a)))
        .slice(0, 8);
      const expandedUrls = new Set();
      const coveredUrls = new Set();
      for (const item of hlsCandidates) {
        if (coveredUrls.has(item.videoUrl)) continue;
        try {
          const choices = await expandHlsChoices({...item, format: 'm3u8', headers: mediaHeaders(item.headers, pageUrl)}, fetchPlayerText);
          if (location.href !== pageUrl) return;
          if (choices.length && (choices.length > 1 || choices[0].videoUrl !== item.videoUrl || choices[0].audioUrl)) {
            expandedUrls.add(item.videoUrl);
            for (const choice of choices) {
              coveredUrls.add(choice.videoUrl);
              expanded.push({
                videoUrl: choice.videoUrl, quality: choice.quality || item.quality || 'Auto',
                format: 'm3u8', headers: mediaHeaders(item.headers, pageUrl),
                ...(choice.audioUrl ? {audioUrl: choice.audioUrl} : {})
              });
            }
          }
        } catch {}
      }
      const items = [
        ...[...candidateMap.values()].filter(item => item?.videoUrl && !expandedUrls.has(item.videoUrl) && !coveredUrls.has(item.videoUrl)),
        ...expanded
      ];
      if (location.href !== pageUrl) return;
      resolvedPage = {pageUrl, items, expandedUrls};
      if (items.length) schedule();
    } catch {} finally {
      if (resolvingPage === pageUrl) resolvingPage = '';
    }
  };

  const report = () => {
    clearTimeout(timer);
    timer = null;
    if (typeof document === 'undefined' || typeof location === 'undefined') return;
    if (location.href !== currentPage) {
      currentPage = location.href;
      last = '';
      observedResources.clear();
      resolvedPage = {pageUrl: '', items: [], expandedUrls: new Set()};
    }
    const result = snapshot();
    const key = JSON.stringify([currentPage, result.videoInfos, result.detectionError, result.detectionStatus, result.pageTitle, result.thumbnail, result.thumbnails]);
    if (key === last) return;
    last = key;
    genericPlayers?.update(result);
    try { Promise.resolve(chrome.runtime.sendMessage({type: 'media-detection-report', ...result})).catch(notifyIfContextInvalid); }
    catch (error) { notifyIfContextInvalid(error); }
    if (!siteDetection && window.top === window && document.readyState !== 'loading') resolvePageMedia(currentPage);
  };

  const schedule = () => {
    if (siteDetection) { if (!timer) timer = setTimeout(report, 150); }
    else { clearTimeout(timer); timer = setTimeout(report, 250); }
  };

  const matchedAdapter = resolveAdapter(currentPage);
  if (matchedAdapter?.viewportManaged) {
    siteDetection = installManagedSiteDetection(matchedAdapter, schedule);
  }
  if (!siteDetection && genericPlayerDetector.matches(currentPage)) {
    genericPlayers = genericPlayerDetector.install();
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id && sender.id !== chrome.runtime.id) return false;
    if (message.command === 'get_video_metadata' && window.top === window) {
      respond(getVideoMetadata(document, location.href));
      return false;
    }
    if (message.command === 'get_generic_video_info' && window.top === window) {
      if (siteDetection && message.refresh) siteDetection.refresh(true);
      else if (!siteDetection && message.refresh) resolvePageMedia(location.href, true);
      respond(snapshot());
      return false;
    }
    if (message.command === 'get_video_playback_state') {
      const videos = [...document.querySelectorAll('video')].filter(v => v && (v.readyState >= 1 || v.currentSrc || v.src));
      if (videos.length) {
        videos.sort((a, b) => {
          const aPlay = !a.paused && !a.ended ? 1 : 0;
          const bPlay = !b.paused && !b.ended ? 1 : 0;
          if (aPlay !== bPlay) return bPlay - aPlay;
          return ((b.videoWidth || b.clientWidth || 0) * (b.videoHeight || b.clientHeight || 0)) -
            ((a.videoWidth || a.clientWidth || 0) * (a.videoHeight || a.clientHeight || 0));
        });
        const v = videos[0];
        respond({
          currentTime: Number.isFinite(v.currentTime) ? v.currentTime : 0,
          duration: Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0,
          paused: Boolean(v.paused),
          videoWidth: Number(v.videoWidth) || 0,
          videoHeight: Number(v.videoHeight) || 0,
          src: v.currentSrc || v.src || ''
        });
        return false;
      }
      if (window.top === window) { respond(null); return false; }
    }
    if (message.command === 'capture_current_video_frame') {
      const videos = [...document.querySelectorAll('video')].filter(v => v && v.readyState >= 2 && (v.videoWidth || 0) > 0 && (v.videoHeight || 0) > 0);
      if (videos.length) {
        videos.sort((a, b) => {
          const aPlay = !a.paused && !a.ended ? 1 : 0;
          const bPlay = !b.paused && !b.ended ? 1 : 0;
          if (aPlay !== bPlay) return bPlay - aPlay;
          return ((b.videoWidth || 0) * (b.videoHeight || 0)) - ((a.videoWidth || 0) * (a.videoHeight || 0));
        });
        const v = videos[0];
        const fmt = ['jpg', 'jpeg', 'webp'].includes(String(message.format || '').toLowerCase()) ? String(message.format).toLowerCase() : 'png';
        const ext = fmt === 'jpeg' ? 'jpg' : fmt;
        const mime = ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
        const q = Math.max(0.6, Math.min(1, Number(message.quality) || 0.92));
        try {
          const canvas = document.createElement('canvas');
          canvas.width = v.videoWidth;
          canvas.height = v.videoHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw Error('Canvas context unavailable');
          if (ext === 'jpg') {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          }
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const dataUrl = ext === 'png' ? canvas.toDataURL(mime) : canvas.toDataURL(mime, q);
          respond({ok: true, dataUrl, ext, mimeType: mime, width: canvas.width, height: canvas.height, currentTime: Number(v.currentTime) || 0});
          return false;
        } catch (err) {
          respond({ok: false, tainted: true, error: err?.message || 'Canvas tainted'});
          return false;
        }
      }
      if (window.top === window) { respond({ok: false, error: 'No ready video element'}); return false; }
    }
    return false;
  });

  document.addEventListener('loadedmetadata', schedule, true);
  document.addEventListener('play', schedule, true);
  window.addEventListener('popstate', schedule);
  if (!siteDetection && typeof PerformanceObserver !== 'undefined') {
    const observer = new PerformanceObserver(list => {
      let added = false;
      for (const entry of list.getEntries()) if (rememberResource(entry.name)) added = true;
      if (added) schedule();
    });
    try { observer.observe({type: 'resource', buffered: true}); } catch {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule, {once: true});
  else schedule();
}
