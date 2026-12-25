import {classifyNetworkStream, parseContentLength, parseContentRangeTotal} from '../core/network-classifier.js';
import {mediaHeaders} from '../core/media-headers.js';
import {httpUrl} from '../core/url.js';

const MAX_REQUEST_HEADERS = 512;
const ALL_HTTP_URLS = {urls: ['http://*/*', 'https://*/*']};

function getHeader(headers, targetName) {
  if (!Array.isArray(headers)) return '';
  for (const header of headers) {
    if (header?.name?.toLowerCase() === targetName && typeof header.value === 'string') return header.value;
  }
  return '';
}

function setBounded(map, key, value, limit = MAX_REQUEST_HEADERS) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value);
}

function addListenerWithFallback(event, fn, filter, extraCandidates) {
  if (!event?.addListener) return;
  for (const extra of extraCandidates) {
    try {
      if (extra) event.addListener(fn, filter, extra);
      else event.addListener(fn, filter);
      return;
    } catch {}
  }
}

export function installNetworkStreamObserver({discovery, notify} = {}) {
  const webRequest = globalThis.chrome?.webRequest;
  if (!webRequest?.onHeadersReceived?.addListener) return null;

  const requestHeaders = new Map();

  const onBeforeSendHeaders = details => {
    if (!details || details.tabId < 0 || !details.requestId) return;
    const headers = {};
    for (const header of details.requestHeaders || []) {
      const name = header?.name?.toLowerCase();
      const value = typeof header?.value === 'string' ? header.value.trim() : '';
      if (!value || /[\r\n]/.test(value)) continue;
      if (name === 'referer') headers.Referer = value;
      else if (name === 'origin') headers.Origin = value;
    }
    if (headers.Referer || headers.Origin) setBounded(requestHeaders, details.requestId, headers);
  };

  const cleanupRequest = details => {
    if (details?.requestId) requestHeaders.delete(details.requestId);
  };

  const onHeadersReceived = details => {
    if (!details || details.tabId < 0) return;
    if (details.statusCode != null && (details.statusCode < 200 || (details.statusCode >= 300 && details.statusCode !== 304))) return;

    const contentType = getHeader(details.responseHeaders, 'content-type');
    const contentRange = getHeader(details.responseHeaders, 'content-range');
    const contentLength = parseContentRangeTotal(contentRange) ?? getHeader(details.responseHeaders, 'content-length');
    const stream = classifyNetworkStream({url: details.url, contentType, contentLength, type: details.type});
    if (!stream) return;

    const parsedTotalBytes = stream.format !== 'm3u8' ? parseContentLength(contentLength) : null;
    const captured = details.requestId ? {...requestHeaders.get(details.requestId)} : {};

    const reportWithTab = tab => {
      if (tab?.url && !/^https?:/.test(tab.url)) return;
      const tabPageUrl = httpUrl(tab?.url) || httpUrl(tab?.pendingUrl) || '';
      const docUrl = httpUrl(details.documentUrl);
      const refUrl = httpUrl(captured.Referer);
      const initUrl = httpUrl(details.initiator);
      const pageUrl = tabPageUrl || httpUrl(details.pageUrl) || (details.frameId === 0 ? (docUrl || refUrl) : '');
      const frameUrl = docUrl || refUrl || initUrl || pageUrl || '';
      const headers = mediaHeaders(captured, frameUrl || pageUrl);
      const streamWithMeta = {
        ...stream,
        ...(parsedTotalBytes > 0 ? {totalBytes: Math.round(parsedTotalBytes)} : {}),
        ...(Object.keys(headers).length ? {headers} : {})
      };
      const accepted = discovery?.reportNetworkStream?.({
        tabId: details.tabId,
        frameId: Number.isInteger(details.frameId) ? details.frameId : 0,
        pageUrl,
        frameUrl,
        stream: streamWithMeta
      });
      if (accepted !== false) {
        notify?.({type: 'media-detection-updated', tabId: details.tabId});
      }
    };

    const tabsGet = globalThis.chrome?.tabs?.get;
    if (typeof tabsGet === 'function') {
      try {
        const lookup = tabsGet(details.tabId);
        if (lookup && typeof lookup.then === 'function') lookup.then(reportWithTab, () => {});
        else reportWithTab(lookup);
      } catch {}
    } else {
      reportWithTab(null);
    }
  };

  addListenerWithFallback(webRequest.onBeforeSendHeaders, onBeforeSendHeaders, ALL_HTTP_URLS, [
    ['requestHeaders', 'extraHeaders'],
    ['requestHeaders'],
    null
  ]);
  addListenerWithFallback(webRequest.onHeadersReceived, onHeadersReceived, ALL_HTTP_URLS, [
    ['responseHeaders'],
    null
  ]);
  webRequest.onCompleted?.addListener?.(cleanupRequest, ALL_HTTP_URLS);
  webRequest.onErrorOccurred?.addListener?.(cleanupRequest, ALL_HTTP_URLS);

  return {
    uninstall() {
      webRequest.onBeforeSendHeaders?.removeListener?.(onBeforeSendHeaders);
      webRequest.onHeadersReceived?.removeListener?.(onHeadersReceived);
      webRequest.onCompleted?.removeListener?.(cleanupRequest);
      webRequest.onErrorOccurred?.removeListener?.(cleanupRequest);
      requestHeaders.clear();
    }
  };
}
