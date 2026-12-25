// Pure media format, resolution, and entity-decoding utilities (zero chrome.* or DOM globals).

export const STORY_IMAGE_FORMATS = new Set(['jpg', 'jpeg', 'webp', 'png']);
export const ALL_SOCIAL_IMAGE_FORMATS = Object.freeze(['jpg', 'jpeg', 'webp', 'png', 'avif', 'gif', 'bmp']);
const ALL_SOCIAL_IMAGE_FORMAT_SET = new Set(ALL_SOCIAL_IMAGE_FORMATS);
export const AUDIO_FORMAT_RE = /^(?:audio|m4a|mp3|aac|ogg|opus|wav|flac)$/i;
export const IMAGE_EXT_RE = /^(?:jpe?g|png|webp|avif|gif|bmp|svg)$/i;

export const decodeMediaText = value => String(value || '')
  .replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'")
  .replace(/&#x2f;/gi, '/')
  .replace(/\\\//g, '/')
  .replace(/\\u0026/gi, '&');

export function unescapeHtmlEntities(value) {
  return String(value || '')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x2f;|&#47;/gi, '/')
    .replace(/&amp;/gi, '&');
}

export function mediaHeight(value) {
  const raw = String(Array.isArray(value) ? value[0] : value || '').trim();
  const digits = Number(raw.match(/\d{3,4}/)?.[0]);
  if (digits) return digits;
  if (/(?:^|[^a-z0-9])(?:4k|uhd)(?:$|[^a-z0-9])/i.test(raw)) return 2160;
  if (/(?:^|[^a-z0-9])(?:2k|qhd)(?:$|[^a-z0-9])/i.test(raw)) return 1440;
  return 0;
}

export function urlHeightHint(url) {
  const match = String(url || '').match(/(?:^|[/_.-])(\d{3,4})p?(?:[/_.-]|$)/i);
  if (match) {
    const height = Number(match[1]);
    if (height >= 144 && height <= 4320) return height;
  }
  return mediaHeight(String(url || '').match(/(?:^|[/_.-])(4k|2k|uhd|qhd)(?:[/_.-]|$)/i)?.[1] || '');
}

export function mediaFormat(url, type = '') {
  if (/m3u8|mpegurl|^hls$/i.test(type) || /\.m3u8\/?(?:[?#]|$)/i.test(url)) return 'm3u8';
  if (/webm/i.test(type) || /\.webm\/?(?:[?#]|$)/i.test(url)) return 'webm';
  return 'mp4';
}

export function normalizeResolvedFormat(rawFormat, resolvedUrl = '') {
  const raw = String(rawFormat || '').toLowerCase().trim();
  if (/m3u8|mpegurl|^hls$/i.test(raw) || /\.m3u8\/?(?:[?#]|$)/i.test(resolvedUrl)) return 'm3u8';
  if (/webm/i.test(raw) || /\.webm\/?(?:[?#]|$)/i.test(resolvedUrl)) return 'webm';
  if (AUDIO_FORMAT_RE.test(raw) || /^audio\//i.test(raw)) {
    const extMatch = resolvedUrl.match(/\.(m4a|mp3|aac|ogg|opus|wav|flac)(?:[?#]|$)/i);
    if (extMatch) return extMatch[1].toLowerCase();
    return /^(?:m4a|mp3|aac|ogg|opus|wav|flac)$/i.test(raw) ? raw : 'm4a';
  }
  const audioExt = resolvedUrl.match(/\.(m4a|mp3|aac|ogg|opus|wav|flac)(?:[?#]|$)/i);
  if (audioExt) return audioExt[1].toLowerCase();
  if (raw === 'jpg' || raw === 'jpeg' || /^image\/jpe?g$/i.test(raw)) return 'jpg';
  if (raw === 'webp' || /^image\/webp$/i.test(raw)) return 'webp';
  if (raw === 'png' || /^image\/png$/i.test(raw)) return 'png';
  if (raw === 'avif' || /^image\/avif$/i.test(raw)) return 'avif';
  if (raw === 'gif' || /^image\/gif$/i.test(raw)) return 'gif';
  if (raw === 'bmp' || /^image\/bmp$/i.test(raw)) return 'bmp';
  if (raw === 'svg' || /^image\/svg\+xml$/i.test(raw)) return 'svg';
  return /^(?:mp4|webm|m3u8|ts|m4a|mp3|aac|ogg|opus|wav|flac|jpg|webp|png|avif|gif|bmp|svg)$/.test(raw) ? raw : 'mp4';
}

export function tagAttribute(tag, name) {
  return decodeMediaText(tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1]);
}

export function isStoryImageFormat(format) {
  return STORY_IMAGE_FORMATS.has(String(format || '').toLowerCase().trim());
}

export function isSocialImageFormat(format) {
  return ALL_SOCIAL_IMAGE_FORMAT_SET.has(String(format || '').toLowerCase().trim());
}

export function isImageFormat(format) {
  return IMAGE_EXT_RE.test(String(format || '').toLowerCase().trim());
}

export function qualityNumber(value) {
  const displayed = String(Array.isArray(value) ? value[0] : value || '').trim();
  if (/(?:^|[^a-z0-9])(?:4k|uhd)(?:$|[^a-z0-9])/i.test(displayed)) return 2160;
  if (/(?:^|[^a-z0-9])(?:2k|qhd)(?:$|[^a-z0-9])/i.test(displayed)) return 1440;
  return Number(displayed.match(/\d+/)?.[0]) || Infinity;
}

export function sortQualities(videos) {
  const rank = video => /^(mp4|webm)$/i.test(video.format || '') ? 0 : /^(jpe?g|webp|png)$/i.test(video.format || '') ? 1 : 2;
  return [...videos].sort((a, b) => qualityNumber(a.quality) - qualityNumber(b.quality) || rank(a) - rank(b));
}
