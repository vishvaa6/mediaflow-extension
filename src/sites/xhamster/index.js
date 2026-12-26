// XHamster SiteAdapter: SINGLE deduplicated 7-algorithm PRNG hex URL decipher + initials extractor.
// Shared by HTML extraction, background resolver, Android WebView, AND xhamster/main-probe.js.
import {extractHostname, stripLocalePathPrefix} from '../../core/url.js';
import {decodeMediaText, mediaFormat, mediaHeight, urlHeightHint} from '../../core/media-types.js';
import {jsonAssignment} from '../../core/js-literal-parser.js';
import {defineSiteAdapter} from '../types.js';

const XHAMSTER_HOST_RE = /(?:^|\.)(?:xhamster\d*\.(?:com|desi|one|gg)|xhms\.pro|xhday\.com|xhvid\.com|xhopen\.com|xhofficial\.com|xhaccess\.com|xhbranch\.com|xhchannel\.com)$/i;
const PURE_HEX_RE = /^[0-9a-f]{12,}$/i;
const HEX_PATH_SEGMENT_RE = /^\/([0-9a-f]{12,})([/,].+)$/i;
const VALID_URL_PREFIX_RE = /^(?:https?:\/\/|\/\/|\/)/i;
const MASTER_HLS_HINT_RE = /(?:master|main|manifest|_tpl_|\.urlset\/|\/multi=)/i;

export function isXhamsterHost(urlOrHost) {
  const host = extractHostname(urlOrHost);
  return Boolean(host && XHAMSTER_HOST_RE.test(host));
}

function createByteGenerator(algoId, seed) {
  let s = seed | 0;
  switch (algoId) {
    case 1:
      return () => { s = (Math.imul(s, 1664525) + 1013904223) | 0; return s; };
    case 2:
      return () => { s = (s ^ (s << 13)) | 0; s = (s ^ (s >>> 17)) | 0; s = (s ^ (s << 5)) | 0; return s; };
    case 3:
      return () => {
        s = (s + (0x9e3779b9 | 0)) | 0;
        let x = s ^ (s >>> 16);
        x = Math.imul(x, 0x85ebca77 | 0);
        x = x ^ (x >>> 13);
        x = Math.imul(x, 0xc2b2ae3d | 0);
        return (x ^ (x >>> 16)) | 0;
      };
    case 4:
      return () => {
        s = (s + (0x6d2b79f5 | 0)) | 0;
        let x = (s << 7) | (s >>> 25);
        x = (x + (0x9e3779b9 | 0)) | 0;
        x = x ^ (x >>> 11);
        return Math.imul(x, 0x27d4eb2d);
      };
    case 5:
      return () => { s = s ^ (s << 7); s = s ^ (s >>> 9); s = s ^ (s << 8); s = (s + (0xa5a5a5a5 | 0)) | 0; return s; };
    case 6:
      return () => {
        s = (Math.imul(s, 0x2c9277b5 | 0) + (0xac564b05 | 0)) | 0;
        const s2 = s ^ (s >>> 18);
        const shift = (s >>> 27) & 31;
        return (s2 >>> shift) | 0;
      };
    case 7:
      return () => {
        s = (s + (0x9e3779b9 | 0)) | 0;
        let e = s ^ (s << 5);
        e = Math.imul(e, 0x7feb352d | 0);
        e = e ^ (e >>> 15);
        return Math.imul(e, 0x846ca68b | 0);
      };
    default:
      return null;
  }
}

export function decipherXhamsterHex(hexString) {
  if (typeof hexString !== 'string') return '';
  const hex = hexString.trim();
  if (!PURE_HEX_RE.test(hex) || hex.length % 2 !== 0) return '';
  const algoId = parseInt(hex.slice(0, 2), 16);
  const seed =
    parseInt(hex.slice(2, 4), 16) |
    (parseInt(hex.slice(4, 6), 16) << 8) |
    (parseInt(hex.slice(6, 8), 16) << 16) |
    (parseInt(hex.slice(8, 10), 16) << 24);
  const next = createByteGenerator(algoId, seed);
  if (!next) return '';
  let out = '';
  for (let i = 10; i < hex.length; i += 2) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ (next() & 0xff));
  }
  return out;
}

export function decipherXhamsterUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = decodeMediaText(rawUrl).trim();
  if (!trimmed) return '';
  if (PURE_HEX_RE.test(trimmed)) return decipherXhamsterHex(trimmed);
  if (!VALID_URL_PREFIX_RE.test(trimmed)) return '';

  const urlMatch = trimmed.match(/^((?:https?:)?\/\/[^/?#]+)?(\/[^?#]*)?([?#].*)?$/i);
  if (!urlMatch || (!urlMatch[1] && !urlMatch[2])) return '';
  const originPart = urlMatch[1] || '';
  const pathPart = urlMatch[2] || '';
  const tailPart = urlMatch[3] || '';

  const segMatch = pathPart.match(HEX_PATH_SEGMENT_RE);
  if (!segMatch) return trimmed;
  const deciphered = decipherXhamsterHex(segMatch[1]);
  if (!deciphered) return '';
  return `${originPart}/${deciphered.replace(/^\/+/, '')}${segMatch[2]}${tailPart}`;
}

function normalizeCandidateUrl(rawUrl) {
  const deciphered = decipherXhamsterUrl(rawUrl);
  if (!deciphered || !VALID_URL_PREFIX_RE.test(deciphered)) return '';
  return deciphered.startsWith('//') ? `https:${deciphered}` : deciphered;
}

function isM3u8Url(url) {
  return mediaFormat(url) === 'm3u8';
}

function hlsQualityForUrl(url, explicitQuality = 0) {
  const height = mediaHeight(explicitQuality);
  if (height) return height;
  if (MASTER_HLS_HINT_RE.test(url)) return 0;
  return urlHeightHint(url) || 0;
}

function pushUnique(target, entry) {
  const existing = target.find(item => item.videoUrl === entry.videoUrl);
  if (existing) {
    if (!existing.quality && entry.quality) existing.quality = entry.quality;
    return;
  }
  target.push(entry);
}

function collectHlsNode(node, pushHls, qualityHint = 0) {
  if (!node) return;
  if (typeof node === 'string') {
    const videoUrl = normalizeCandidateUrl(node);
    if (videoUrl) pushHls({videoUrl, quality: hlsQualityForUrl(videoUrl, qualityHint), format: 'm3u8'});
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectHlsNode(item, pushHls, qualityHint);
    return;
  }
  if (typeof node !== 'object') return;

  const orderedKeys = ['h264', 'url', 'fallback', 'av1'];
  const seenKeys = new Set();
  for (const key of orderedKeys) {
    if (Object.prototype.hasOwnProperty.call(node, key)) {
      seenKeys.add(key);
      if ((key === 'url' || key === 'fallback') && typeof node[key] === 'string') {
        const videoUrl = normalizeCandidateUrl(node[key]);
        if (videoUrl) {
          pushHls({videoUrl, quality: hlsQualityForUrl(videoUrl, node.quality || node.label || node.height || qualityHint), format: 'm3u8'});
        }
      } else {
        collectHlsNode(node[key], pushHls, qualityHint);
      }
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (!seenKeys.has(key)) collectHlsNode(value, pushHls, mediaHeight(key) || qualityHint);
  }
}

function collectStandardItems(items, pushHls, pushMp4, keyHint = 0) {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (typeof item === 'string') {
      const videoUrl = normalizeCandidateUrl(item);
      if (!videoUrl) continue;
      if (isM3u8Url(videoUrl)) pushHls({videoUrl, quality: hlsQualityForUrl(videoUrl, keyHint), format: 'm3u8'});
      else pushMp4({videoUrl, quality: mediaHeight(keyHint) || urlHeightHint(videoUrl) || 0, format: mediaFormat(videoUrl)});
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const rawQuality = item.quality || item.label || item.height || keyHint || 0;
    for (const field of ['url', 'fallback']) {
      if (typeof item[field] !== 'string') continue;
      const videoUrl = normalizeCandidateUrl(item[field]);
      if (!videoUrl) continue;
      if (isM3u8Url(videoUrl)) {
        pushHls({videoUrl, quality: hlsQualityForUrl(videoUrl, rawQuality), format: 'm3u8'});
      } else {
        pushMp4({videoUrl, quality: mediaHeight(rawQuality) || urlHeightHint(videoUrl) || 0, format: mediaFormat(videoUrl)});
      }
    }
  }
}

export function extractXhamsterInitials(initials) {
  if (!initials || typeof initials !== 'object') return [];
  const hlsEntries = [];
  const mp4FallbackEntries = [];
  const pushHls = entry => pushUnique(hlsEntries, entry);
  const pushMp4 = entry => pushUnique(mp4FallbackEntries, entry);

  const xpSources = initials.xplayerSettings?.sources;
  const vmSources = initials.videoModel?.sources;
  if (xpSources && typeof xpSources === 'object') collectHlsNode(xpSources.hls, pushHls);
  if (vmSources && typeof vmSources === 'object') collectHlsNode(vmSources.hls, pushHls);

  const standard = xpSources?.standard;
  if (Array.isArray(standard)) {
    collectStandardItems(standard, pushHls, pushMp4);
  } else if (standard && typeof standard === 'object') {
    const visited = new Set();
    for (const key of ['h264', 'mp4', 'av1']) {
      if (Array.isArray(standard[key])) {
        visited.add(key);
        collectStandardItems(standard[key], pushHls, pushMp4);
      }
    }
    for (const [key, list] of Object.entries(standard)) {
      if (!visited.has(key) && Array.isArray(list)) collectStandardItems(list, pushHls, pushMp4, mediaHeight(key));
    }
  }

  if (vmSources && typeof vmSources === 'object') {
    const vmMp4 = vmSources.mp4;
    if (Array.isArray(vmMp4)) {
      collectStandardItems(vmMp4, pushHls, pushMp4);
    } else if (vmMp4 && typeof vmMp4 === 'object') {
      for (const [key, value] of Object.entries(vmMp4)) {
        if (typeof value !== 'string') continue;
        const videoUrl = normalizeCandidateUrl(value);
        if (!videoUrl) continue;
        const q = mediaHeight(key) || urlHeightHint(videoUrl) || 0;
        if (isM3u8Url(videoUrl)) pushHls({videoUrl, quality: hlsQualityForUrl(videoUrl, q), format: 'm3u8'});
        else pushMp4({videoUrl, quality: q, format: mediaFormat(videoUrl)});
      }
    }
  }

  return hlsEntries.length ? hlsEntries : mp4FallbackEntries;
}

export function parseXhamsterPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol) || !isXhamsterHost(url.hostname)) return null;
    const path = stripLocalePathPrefix(url.pathname);
    if (!/^\/(?:videos\/[^/]+|movies\/[a-z0-9]+\/[^/]*\.html|moments\/[^/]+)\/?$/i.test(path)) return null;
    const cleanPath = path.replace(/\/+$/, '');
    return {site: 'xhamster', id: cleanPath, kind: 'video', pageUrl: url.href, key: `xhamster${cleanPath}`};
  } catch {
    return null;
  }
}

export function extractXhamsterFromHtml(html) {
  const initials = jsonAssignment(String(html || ''), /(?:window\.)?initials\s*=\s*/);
  return extractXhamsterInitials(initials);
}

export const xhamsterAdapter = defineSiteAdapter({
  id: 'xhamster',
  label: 'XHamster',
  tier: 'tube',
  forceMainProbe: true,
  hosts: ['xhamster.com', 'xhamster.desi', 'xhamster.one', 'xhms.pro'],
  match: isXhamsterHost,
  parsePage: parseXhamsterPage,
  videoKey: url => parseXhamsterPage(url)?.key || '',
  extractFromHtml: extractXhamsterFromHtml,
  probeScript: {
    id: 'probe-xhamster',
    entry: 'xhamster/main-probe.js',
    outFile: 'probes/xhamster.js'
  }
});

export default xhamsterAdapter;
