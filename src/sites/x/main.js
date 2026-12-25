// X / Twitter document_start MAIN-world observer.
// Passively inspects responses the page already receives; never reads or forwards
// cookies, headers, credentials, or raw API responses.
import {xMediaUrl, extractXCardMedia} from './index.js';

(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof location === 'undefined') return;
  if (!/^(?:(?:www|m|mobile)\.)?(?:x|twitter)\.com$/i.test(location.hostname)) return;
  if (window.__mediaflowMain_x) return;
  window.__mediaflowMain_x = true;

  const cache = new Map();
  const responseEvent = 'mediaflow:x:media';
  const MAX_CACHE = 256;
  const MAX_VISITED = 50000;
  const MAX_DEPTH = 32;
  const MAX_TEXT_BYTES = 16 * 1024 * 1024;
  const MAX_PUBLISH_BYTES = 480 * 1024;
  let requestedIds = null;

  const parseJsonText = text => {
    if (typeof text !== 'string' || !text || text.length > MAX_TEXT_BYTES) return null;
    try { return JSON.parse(text.replace(/^\s*(?:for\s*\(;;\);|\)\]\}'\s*\n?)/, '')); } catch { return null; }
  };

  const sanitizeDetails = media => {
    const list = (Array.isArray(media) ? media : []).map(item => item?.media_results?.result || item);
    return list.slice(0, 4).filter(item => ['video', 'animated_gif'].includes(item?.type)).map(item => {
      const variants = item.video_info?.variants || item.video?.variants || item.media_info?.variants;
      return {
        type: item.type,
        media_url_https: String(item.media_url_https || item.poster || item.media_url || '').slice(0, 2048),
        video_info: {
          variants: (Array.isArray(variants) ? variants : []).slice(0, 16)
            .map(variant => ({url: xMediaUrl(variant?.url || variant?.src)}))
            .filter(variant => variant.url)
        }
      };
    }).filter(item => item.video_info.variants.length);
  };

  function publish() {
    const id = location.pathname.match(/\/(?:status|statuses|tweet)\/(\d+)/)?.[1];
    const ids = requestedIds || (id ? [id] : []);
    const posts = ids.map(postId => cache.get(postId)).filter(Boolean);
    let detail = JSON.stringify({posts});
    while (posts.length > 1 && detail.length > MAX_PUBLISH_BYTES) {
      posts.pop();
      detail = JSON.stringify({posts});
    }
    if (detail.length <= MAX_PUBLISH_BYTES) {
      document.dispatchEvent(new CustomEvent(responseEvent, {detail}));
    }
  }

  function capture(payload) {
    const pending = [{value: payload, depth: 0}], seen = new WeakSet();
    let visited = 0, changed = false;
    while (pending.length && visited++ < MAX_VISITED) {
      const {value, depth} = pending.pop();
      if (!value || typeof value !== 'object' || depth > MAX_DEPTH || seen.has(value)) continue;
      seen.add(value);
      const legacy = value.legacy || value;
      const id = String(value.rest_id || value.id_str || legacy.id_str || '');
      if (/^\d+$/.test(id)) {
        const media = [legacy.extended_entities?.media, value.mediaDetails, legacy.entities?.media].find(arr => Array.isArray(arr) && arr.length);
        let details = sanitizeDetails(media);
        if (!details.length) details = sanitizeDetails(extractXCardMedia(value));
        if (details.length) {
          cache.delete(id);
          cache.set(id, {id_str: id, text: String(legacy.full_text || value.text || '').slice(0, 300), mediaDetails: details});
          while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
          changed = true;
        }
      }
      for (const child of Object.values(value)) {
        if (child && typeof child === 'object') pending.push({value: child, depth: depth + 1});
      }
    }
    if (changed) publish();
  }

  function apiUrl(value) {
    try {
      const raw = typeof value === 'string' ? value : (value?.url || value?.href || '');
      if (!raw) return false;
      const url = new URL(raw, location.href);
      return /^(?:(?:api|www|m|mobile)\.)?(?:x|twitter)\.com$/i.test(url.hostname) && /^\/(?:i\/api\/|graphql\/|1\.1\/|2\/)/i.test(url.pathname);
    } catch {
      return false;
    }
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function(...args) {
      const result = Reflect.apply(originalFetch, this, args);
      if (result && typeof result.then === 'function') {
        result.then(response => {
          if (!response?.ok || !apiUrl(args[0])) return;
          response.clone().text().then(text => {
            const parsed = parseJsonText(text);
            if (parsed) capture(parsed);
          }).catch(() => {});
        }).catch(() => {});
      }
      return result;
    };
  }

  if (typeof XMLHttpRequest === 'function' && XMLHttpRequest.prototype?.open) {
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(...args) {
      if (apiUrl(args[1])) {
        this.addEventListener('load', () => {
          if (this.status < 200 || this.status >= 300) return;
          try {
            if (this.responseType === 'json') { if (this.response) capture(this.response); }
            else if (!this.responseType || this.responseType === 'text') {
              const parsed = parseJsonText(this.responseText);
              if (parsed) capture(parsed);
            }
          } catch {}
        }, {once: true});
      }
      return Reflect.apply(originalOpen, this, args);
    };
  }

  document.addEventListener('mediaflow:x:request', event => {
    if (typeof event.detail === 'string' && event.detail.length < 4096) {
      try {
        const ids = JSON.parse(event.detail).postIds;
        if (Array.isArray(ids)) requestedIds = ids.filter(id => typeof id === 'string' && /^\d+$/.test(id)).slice(0, 32);
      } catch {}
    }
    publish();
  });

  for (const method of ['pushState', 'replaceState']) {
    if (typeof history?.[method] !== 'function') continue;
    const original = history[method];
    history[method] = function(...args) {
      const result = Reflect.apply(original, this, args);
      document.dispatchEvent(new Event('mediaflow:x:navigate'));
      return result;
    };
  }
})();
