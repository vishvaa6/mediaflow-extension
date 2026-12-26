// Generic HTML5/JSON-LD/JWPlayer/Video.js/Hls.js/KVS/MindGeek/XHamster extractor.
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {decodeMediaText, mediaHeight, mediaFormat, tagAttribute} from './media-types.js';
import {jsonAssignment, parseJsObjectLiteral, parseJsArrayLiteral} from './js-literal-parser.js';
import {extractKvsDefinitions, extractKvsFlashvars} from '../sites/_engines/kvs.js';
import {normalizeMindGeekDefinition} from '../sites/_engines/mindgeek.js';
import {extractXhamsterInitials} from '../sites/xhamster/index.js';
import {extractSpankbangStreams} from '../sites/tubes/spankbang.js';

export {decodeMediaText, mediaHeight, mediaFormat, jsonAssignment, extractSpankbangStreams};

export function extractMedia(html) {
  const src = String(html || '');
  const definitions = [];
  const add = (url, quality = 0, type = '', extra = {}) => {
    url = decodeMediaText(url).trim();
    if (!url || /^(?:blob:|data:|javascript:|function\/0\/)/i.test(url)) return;
    if (url.startsWith('//')) url = 'https:' + url;
    const format = mediaFormat(url, type);
    const height = mediaHeight(quality);
    const existing = definitions.find(def => def.videoUrl === url && (mediaHeight(def.quality) === height || !mediaHeight(def.quality) || !height));
    if (existing) {
      if (!mediaHeight(existing.quality) && height) existing.quality = quality;
      if (extra.isMetadata && existing.isMetadata === undefined) existing.isMetadata = extra.isMetadata;
      return;
    }
    definitions.push({videoUrl: url, quality, format, ...extra});
  };

  const addMindGeekDef = (def, fallbackQuality = 0) => {
    const normalized = normalizeMindGeekDefinition(def, fallbackQuality);
    if (normalized) add(normalized.videoUrl, normalized.quality, normalized.format, {isMetadata: normalized.isMetadata});
  };

  const addEncodingsArray = (items, fallbackQuality = 0) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const rawUrl = item.filename || item.src || item.url || item.file || item.videoUrl;
      if (typeof rawUrl !== 'string') continue;
      const q = item.quality || item.label || item.height || item.res || item.name || fallbackQuality || 0;
      const hint = item.type || item.format || (/hls|m3u8/i.test(String(item.name || item.quality || '')) ? 'm3u8' : '');
      add(rawUrl, q, hint);
    }
  };

  const flashvars = jsonAssignment(src, /(?:var|let|const)\s+flashvars_\d+\s*=\s*/);
  for (const def of flashvars?.mediaDefinitions || []) addMindGeekDef(def);

  for (const match of src.matchAll(/(?:["']mediaDefinitions?["']|\bmediaDefinitions?)\s*:\s*/gi)) {
    const arr = parseJsArrayLiteral(src, match.index + match[0].length);
    if (Array.isArray(arr)) for (const def of arr) addMindGeekDef(def);
  }
  for (const def of extractKvsDefinitions(src)) add(def.videoUrl, def.quality, def.format);
  for (const match of src.matchAll(/(?:(?:var|let|const)\s+|window\.)?stream_data\s*=\s*/gi)) {
    const obj = parseJsObjectLiteral(src, match.index + match[0].length);
    for (const def of extractSpankbangStreams(obj)) add(def.videoUrl, def.quality, def.format);
  }
  for (const match of src.matchAll(/\bstream_url_([a-z0-9]+)\s*[:=]\s*(['"])((?:\\.|(?!\2)[^\\\r\n])*?)\2/gi)) {
    if (/^(?:live|preview)/i.test(match[1])) continue;
    add(match[3], mediaHeight(match[1]), /m3u8|hls/i.test(match[1]) ? 'm3u8' : '');
  }
  for (const match of src.matchAll(/(?:(?:var|let|const)\s+|window\.)?(?:dataEncodings|encodings)\s*[:=]\s*/gi)) {
    addEncodingsArray(parseJsArrayLiteral(src, match.index + match[0].length));
  }
  for (const [method, type, quality] of [['setVideoHLS', 'm3u8', 0], ['setVideoUrlHigh', 'mp4', 720], ['setVideoUrlLow', 'mp4', 480]]) {
    const match = src.match(new RegExp('html5player\\.' + method + '\\(["\']([^"\']+)["\']\\)'));
    if (match) add(match[1], quality, type);
  }
  for (const match of src.matchAll(/<(?:video|source)\b[^>]*>/gi)) {
    const tag = match[0], url = tagAttribute(tag, 'src') || tagAttribute(tag, 'data-src');
    if (!url) continue;
    const isSource = /^<source\b/i.test(tag);
    const quality = tagAttribute(tag, 'size') || tagAttribute(tag, 'data-quality') || tagAttribute(tag, 'data-res') ||
      tagAttribute(tag, 'data-label') || tagAttribute(tag, 'label') || tagAttribute(tag, 'res') ||
      (isSource ? tagAttribute(tag, 'title') : '') || 0;
    add(url, quality, tagAttribute(tag, 'type'));
  }

  let visited = 0;
  const visit = (object, quality = 0, depth = 0, formatHint = '') => {
    if (!object || typeof object !== 'object' || depth > 12 || ++visited > 10000) return;
    if (Array.isArray(object)) { object.forEach(item => visit(item, quality, depth + 1, formatHint)); return; }
    const q = object.quality || object.label || object.height || object.res || object.size || quality;
    if (object.videoUrl && /^(?:mp4|webm|hls|m3u8)$/i.test(String(object.format || ''))) addMindGeekDef(object, q);
    for (const [key, value] of Object.entries(object)) {
      if (key === 'xplayerSettings' && value && typeof value === 'object') continue;
      if ((key === 'dataEncodings' || key === 'encodings') && Array.isArray(value)) { addEncodingsArray(value, q); continue; }
      const nextFormat = /^(?:hls|m3u8)(?:_?url)?$/i.test(key) ? 'm3u8' : formatHint;
      if (typeof value === 'string' && /^(?:file|src|url|video_?url|video_?src|contentUrl|hls(?:_?url)?|m3u8(?:_?url)?|stream(?:_?url)?|chromecastSource|filename|manifest(?:_?url)?|playlist(?:_?url)?)$/i.test(key)) {
        const decoded = decodeMediaText(value);
        if (/\.(?:m3u8|mp4|webm)\/?(?:[?#]|$)/i.test(decoded) || (nextFormat === 'm3u8' && /^(?:https?:)?\/\//i.test(decoded))) {
          add(value, q, object.type || object.format || nextFormat);
        }
      } else if (value && typeof value === 'object') {
        visit(value, mediaHeight(key) || q, depth + 1, nextFormat);
      }
    }
  };

  for (const match of src.matchAll(/<script\b[^>]*type=["']application\/(?:ld\+)?json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && typeof parsed === 'object' && (parsed.xplayerSettings || parsed.videoModel)) {
        for (const def of extractXhamsterInitials(parsed)) add(def.videoUrl, def.quality, def.format);
      } else {
        visit(parsed);
      }
    } catch {}
  }

  const initials = jsonAssignment(src, /(?:window\.)?initials\s*=\s*/);
  if (initials && typeof initials === 'object') {
    if (initials.xplayerSettings || initials.videoModel) {
      for (const def of extractXhamsterInitials(initials)) add(def.videoUrl, def.quality, def.format);
    } else {
      visit(initials);
    }
  }
  for (const pattern of [/(?:window\.)?page_params\s*=\s*/, /(?:window\.)?__PRELOADED_STATE__\s*=\s*/]) {
    visit(jsonAssignment(src, pattern));
  }

  const visitConfig = (node, fallbackQuality = 0, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 8) return;
    if (Array.isArray(node)) { node.forEach(item => visitConfig(item, fallbackQuality, depth + 1)); return; }
    const q = node.quality || node.label || node.res || node.size || node.height || node.title || fallbackQuality;
    const typeHint = typeof node.type === 'string' ? node.type : typeof node.format === 'string' ? node.format : '';
    for (const [key, value] of Object.entries(node)) {
      if (/^(?:file|src|url|video_?url|video_?src|hls(?:_?url)?|m3u8(?:_?url)?|stream(?:_?url)?|manifest(?:_?url)?|playlist(?:_?url)?)$/i.test(key) && typeof value === 'string') {
        const decoded = decodeMediaText(value).trim();
        const keyHls = /^(?:hls|m3u8)(?:_?url)?$/i.test(key);
        if (/\.(?:m3u8|mp4|webm)\/?(?:[?#]|$)/i.test(decoded) || /video\/|mpegurl|m3u8|^hls$/i.test(typeHint) || (keyHls && /^(?:https?:)?\/\//i.test(decoded))) {
          add(decoded, q, typeHint || (keyHls ? 'm3u8' : ''));
        }
      } else if (value && typeof value === 'object' && !/poster|thumb|preview|ad|vast|track|sprite/i.test(key)) {
        visitConfig(value, mediaHeight(key) || q, depth + 1);
      }
    }
  };

  for (const match of src.matchAll(/(?:\b(?:sources|playlist)\s*:\s*|\.(?:setup|src)\s*\(\s*)/gi)) {
    const offset = match.index + match[0].length;
    const parsed = parseJsArrayLiteral(src, offset) || parseJsObjectLiteral(src, offset);
    if (parsed) visitConfig(parsed);
  }

  for (const match of src.matchAll(/(?:["'](file|src|contentUrl|video_?url|video_?src|hls(?:_?url)?|m3u8(?:_?url)?|stream_?url|manifest_?url|playlist_?url)["']|\b(file|src|contentUrl|video_?url|video_?src|hls(?:_?url)?|m3u8(?:_?url)?|stream_?url|manifest_?url|playlist_?url))\s*[:=]\s*(["'])((?:\\.|(?!\3)[^\\\r\n])*?)\3/gi)) {
    const keyName = match[1] || match[2] || '';
    const url = decodeMediaText(match[4]);
    const isHlsKey = /^(?:hls|m3u8)/i.test(keyName);
    if (/\.(?:m3u8|mp4|webm)\/?(?:[?#]|$)/i.test(url)) {
      add(url);
    } else if (isHlsKey && /^(?:https?:)?\/\//i.test(url) && !/\.(?:jpe?g|png|gif|webp|avif|svg|css|js|html?|vtt|ts)(?:[?#]|$)/i.test(url)) {
      add(url, 0, 'm3u8');
    }
  }
  for (const match of src.matchAll(/\.loadSource\(\s*(['"])((?:\\.|(?!\1)[^\\\r\n])*?)\1\s*\)/gi)) {
    const url = decodeMediaText(match[2]);
    if (/\.(?:m3u8|mp4|webm)\/?(?:[?#]|$)/i.test(url)) {
      add(url);
    } else if (/^(?:https?:)?\/\//i.test(url) && !/\.(?:jpe?g|png|gif|webp|avif|svg|css|js|html?|vtt|ts)(?:[?#]|$)/i.test(url)) {
      add(url, 0, 'm3u8');
    }
  }

  const kvsTitle = extractKvsFlashvars(src)?.video_title;
  const title = decodeMediaText(flashvars?.video_title || kvsTitle || src.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || '');
  return {title: title.replace(/ - XVIDEOS\.COM/i, ''), definitions};
}
