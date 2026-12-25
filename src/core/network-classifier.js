// Pure classifier for network requests observed via webRequest (zero chrome.* or DOM globals).
import {httpUrl} from './url.js';

const MIN_MEDIA_BYTES = 524288; // 512 KiB

const AD_DOMAIN_RE = /(?:^|[.-])(?:exoclick|juicyads|trafficjunky|tsyndicate|doubleclick|googlesyndication|adservice|popads)(?:[.-]|$)/i;
const VAST_PREROLL_RE = /(?:^|[^a-z])(?:vast|preroll|pre[-_]?roll)(?:\d*(?:[^a-z0-9]|$))/i;
const HLS_MIME_RE = /^(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl)|audio\/(?:x-)?mpegurl|video\/(?:x-)?mpegurl|vnd\.apple\.mpegurl)$/i;
const MP4_MIME_RE = /^video\/(?:mp4|x-mp4)$/i;
const WEBM_MIME_RE = /^video\/webm$/i;
const NON_MEDIA_MIME_RE = /^(?:text\/html|application\/xhtml\+xml|application\/json|application\/(?:x-)?javascript|text\/javascript|text\/css|text\/vtt|image\/|font\/|application\/dash\+xml)/i;
const SEGMENT_EXT_RE = /\.(?:ts|m4s|cmfv|cmfa)$/i;
const NON_MEDIA_EXT_RE = /\.(?:html?|json|mjs|cjs|js|css|vtt|srt|ass|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|mpd|mp3|m4a|aac|ogg|wav|xml)$/i;
const SEGMENT_PATH_RE = /(?:^|\/)(?:seg(?:ment)?|chunk|frag(?:ment)?|init)[_-]\d+|(?:^|\/)init(?:[-_][^/]*)?\.(?:mp4|m4s)$/i;
const PREVIEW_PATH_RE = /\/preview|_preview|-preview|\/thumbs\/|\/thumb_vids\/|sprite|teaser/i;
const M3U8_EXT_RE = /\.m3u8\/?(?:[;#?]|$)/i;
const M3U8_QUERY_RE = /[?&][^=]+=[^&]*\.m3u8(?:&|$)/i;
const MP4_EXT_RE = /\.mp4\/?(?:[?#]|$)/i;
const WEBM_EXT_RE = /\.webm\/?(?:[?#]|$)/i;
const HLS_PATH_RE = /(?:\/hls\/.*(?:playlist|manifest)|\/api\/hls\/[^/]+|\/manifest\/hls|\/playlist\/vid\/)/i;
const STANDARD_HEIGHTS = new Set([2160, 1440, 1080, 720, 540, 480, 360, 240, 144]);

export function parseContentLength(value) {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export function parseContentRangeTotal(value) {
  if (typeof value !== 'string' || !value) return null;
  const match = value.match(/^bytes\s+\d+-\d+\/(\d+)$/i);
  if (!match) return null;
  const total = Number(match[1]);
  return Number.isFinite(total) && total >= 0 ? total : null;
}

function countDistinctPathnameResolutions(pathname) {
  const heights = new Set();
  for (const match of pathname.matchAll(/(?:^|[/_.,:=;-])(\d{3,4})x(\d{3,4})(?=$|[/_.,:=;-])/gi)) {
    const h = Math.min(Number(match[1]), Number(match[2]));
    if (h >= 144 && h <= 4320) heights.add(h);
  }
  for (const match of pathname.matchAll(/(?:^|[/_.,:=;-])(\d{3,4})p(?=$|[/_.,:=;-])/gi)) {
    const h = Number(match[1]);
    if (h >= 144 && h <= 4320) heights.add(h);
  }
  for (const match of pathname.matchAll(/(?:^|[/_.,:=;-])(2160|1440|1080|720|540|480|360|240|144)(?=$|[/_.,:=;-])/g)) {
    heights.add(Number(match[1]));
  }
  return heights.size;
}

function isMasterOrMultiVariantPath(pathname) {
  return /_tpl_/i.test(pathname) ||
    /\.urlset\//i.test(pathname) ||
    /\/multi=/i.test(pathname) ||
    countDistinctPathnameResolutions(pathname) >= 2;
}

function extractQualityFromUrl(parsed) {
  const pathname = parsed.pathname || '';
  if (isMasterOrMultiVariantPath(pathname)) return 'Auto';
  const dim = pathname.match(/(?:^|[/_.-])(\d{3,4})x(\d{3,4})(?:[/_.-]|$)/i);
  if (dim) {
    const height = Math.min(Number(dim[1]), Number(dim[2]));
    if (height >= 144 && height <= 4320) return height;
  }
  const pMatch = pathname.match(/(?:^|[/_.-])(\d{3,4})p(?:[/_.-]|$)/i);
  if (pMatch) {
    const height = Number(pMatch[1]);
    if (height >= 144 && height <= 4320) return height;
  }
  const bare = pathname.match(/(?:^|[/_.-])(2160|1440|1080|720|540|480|360|240|144)(?:[/_.-]|$)/);
  if (bare && STANDARD_HEIGHTS.has(Number(bare[1]))) return Number(bare[1]);
  if (/(?:^|[/_.-])(?:4k|uhd)(?:[/_.-]|$)/i.test(pathname)) return 2160;
  if (/(?:^|[/_.-])(?:2k|qhd)(?:[/_.-]|$)/i.test(pathname)) return 1440;
  return 'Auto';
}

export function classifyNetworkStream({url, contentType = '', contentLength = null, type = ''} = {}) {
  const normalizedUrl = httpUrl(url);
  if (!normalizedUrl) return null;

  const parsed = new URL(normalizedUrl);
  const hostname = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname || '';

  if (AD_DOMAIN_RE.test(hostname) || VAST_PREROLL_RE.test(normalizedUrl)) return null;
  if (SEGMENT_EXT_RE.test(pathname) || NON_MEDIA_EXT_RE.test(pathname)) return null;
  if (PREVIEW_PATH_RE.test(pathname)) return null;

  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  const isHlsMime = HLS_MIME_RE.test(ct);
  if (ct && (NON_MEDIA_MIME_RE.test(ct) || (ct.startsWith('audio/') && !isHlsMime))) return null;

  const hasM3u8Ext = M3U8_EXT_RE.test(normalizedUrl) || (M3U8_QUERY_RE.test(parsed.search || '') && type !== 'main_frame');
  const hasMp4Ext = MP4_EXT_RE.test(normalizedUrl);
  const hasWebmExt = WEBM_EXT_RE.test(normalizedUrl);
  const hasHlsPath = HLS_PATH_RE.test(pathname) && !hasMp4Ext && !hasWebmExt && type !== 'main_frame';
  const isHls = isHlsMime || hasM3u8Ext || hasHlsPath;

  const isExtensionlessHls = (isHlsMime || hasHlsPath) && !hasM3u8Ext && !hasMp4Ext && !hasWebmExt;
  if (SEGMENT_PATH_RE.test(pathname) && !isExtensionlessHls && !hasM3u8Ext) return null;

  const quality = extractQualityFromUrl(parsed);
  if (isHls) return {videoUrl: normalizedUrl, format: 'm3u8', quality};
  if (ct && ct.startsWith('text/')) return null;

  const isMp4Mime = MP4_MIME_RE.test(ct);
  const isWebmMime = WEBM_MIME_RE.test(ct);
  if (!hasMp4Ext && !hasWebmExt && !isMp4Mime && !isWebmMime) return null;

  const length = parseContentLength(contentLength);
  const allowUnknown = hasMp4Ext || hasWebmExt || type === 'media';
  if (length == null ? !allowUnknown : length <= MIN_MEDIA_BYTES) return null;

  const format = isWebmMime || (hasWebmExt && !isMp4Mime) ? 'webm' : 'mp4';
  return {videoUrl: normalizedUrl, format, quality};
}
