// Pure HTML & document metadata helpers (zero chrome.* or implicit DOM globals).
import {decodeMediaText, unescapeHtmlEntities, qualityNumber, sortQualities} from './media-types.js';

export {qualityNumber, sortQualities};

export function metaContent(html, property) {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re1 = new RegExp(`<meta\\b[^>]*\\b(?:property|name)\\s*=\\s*["']${escaped}["'][^>]*\\bcontent\\s*=\\s*["']([^"']+)["']`, 'i');
  const re2 = new RegExp(`<meta\\b[^>]*\\bcontent\\s*=\\s*["']([^"']+)["'][^>]*\\b(?:property|name)\\s*=\\s*["']${escaped}["']`, 'i');
  const match = String(html || '').match(re1) || String(html || '').match(re2);
  return match ? unescapeHtmlEntities(match[1]) : '';
}

export function canonicalUrlFromHtml(html) {
  const ogUrl = metaContent(html, 'og:url');
  if (ogUrl) return ogUrl;
  const src = String(html || '');
  const link1 = src.match(/<link\b[^>]*\brel\s*=\s*["']canonical["'][^>]*\bhref\s*=\s*["']([^"']+)["']/i);
  const link2 = src.match(/<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*\brel\s*=\s*["']canonical["']/i);
  return unescapeHtmlEntities((link1 || link2)?.[1] || '');
}

export function safeFilePart(value) {
  let part = decodeMediaText(value)
    .replace(/\.(mp4|webm|m3u8|ts|jpe?g|webp|png)$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 120);
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) part = '_' + part;
  return part || 'video';
}

export function getVideoMetadata(doc, baseUrl) {
  const urls = [];
  const add = value => {
    if (typeof value !== 'string' || !value.trim()) return;
    try {
      const url = new URL(value, baseUrl);
      if (/^https?:$/.test(url.protocol)) urls.push(url.href);
    } catch {}
  };
  if (doc && typeof doc.querySelectorAll === 'function') {
    for (const node of doc.querySelectorAll('video[poster]')) add(node.getAttribute('poster'));
    for (const selector of ['meta[property="og:image"]', 'meta[name="twitter:image"]', 'meta[property="twitter:image"]', 'link[rel="image_src"]']) {
      for (const node of doc.querySelectorAll(selector)) add(node.getAttribute('content') || node.getAttribute('href'));
    }
    const visit = object => {
      if (!object || typeof object !== 'object') return;
      if (Array.isArray(object)) { object.forEach(visit); return; }
      if (object['@type'] === 'VideoObject' || object.thumbnailUrl) {
        for (const url of [].concat(object.thumbnailUrl || [])) add(url);
      }
      if (object['@graph']) visit(object['@graph']);
    };
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try { visit(JSON.parse(script.textContent)); } catch {}
    }
    for (const script of doc.querySelectorAll('script:not([src])')) {
      for (const match of (script.textContent || '').matchAll(/"(?:image_url|thumbnail_url|video_thumbnail|poster)"\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
        try { add(JSON.parse('"' + match[1] + '"')); } catch {}
      }
    }
  }
  const thumbnails = [...new Set(urls)];
  const pageTitle = doc?.querySelector?.('meta[property="og:title"]')?.getAttribute?.('content') || doc?.title || '';
  return {pageUrl: baseUrl, pageTitle, thumbnail: thumbnails[0] || '', thumbnails};
}
