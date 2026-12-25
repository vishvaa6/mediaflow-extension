// Shared MindGeek/Aylo player extraction engine (Pornhub, RedTube, YouPorn, Tube8, Thumbzilla).
// Zero chrome.* or DOM globals.
import {decodeMediaText, mediaFormat, mediaHeight} from '../../core/media-types.js';
import {jsonAssignment, parseJsArrayLiteral} from '../../core/js-literal-parser.js';

export const MINDGEEK_HOSTS = Object.freeze([
  'pornhub.com',
  'redtube.com',
  'youporn.com',
  'tube8.com',
  'thumbzilla.com'
]);

export const MINDGEEK_PLAYER_SELECTORS = Object.freeze({
  player: '.mgp_player,.mhp1138_player',
  toolbar: '.mgp_controlsBar,.mhp1138_controlsBar',
  video: 'video.mgp_videoElement,video.mhp1138_videoElement',
  nextButton: '.mgp_nextBtn,.mhp1138_nextBtn',
  contextMenu: '.mgp_contextMenu,.mhp1138_contextMenu,[role="menu"]'
});

export function normalizeMindGeekDefinition(def, fallbackQuality = 0) {
  if (!def || typeof def !== 'object' || typeof def.videoUrl !== 'string') return null;
  const rawFormat = String(def.format || def.type || 'mp4');
  if (!/^(?:mp4|webm|hls|m3u8)$/i.test(rawFormat)) return null;
  let url = decodeMediaText(def.videoUrl).trim();
  if (!url || /^(?:blob:|data:|javascript:|function\/0\/)/i.test(url)) return null;
  if (url.startsWith('//')) url = 'https:' + url;
  const hasDirectExt = /\.(?:mp4|webm|m3u8)\/?(?:[?#]|$)/i.test(url);
  return {
    videoUrl: url,
    quality: mediaHeight(def.quality || def.label || def.height || fallbackQuality) || 0,
    format: mediaFormat(url, rawFormat),
    isMetadata: !hasDirectExt || Boolean(def.remote)
  };
}

export function extractMindGeekDefinitions(html) {
  const src = String(html || '');
  const out = [];
  const seen = new Set();
  const push = (def, fallbackQuality = 0) => {
    const normalized = normalizeMindGeekDefinition(def, fallbackQuality);
    if (!normalized) return;
    const key = `${normalized.videoUrl}|${normalized.quality}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(normalized);
  };

  const flashvars = jsonAssignment(src, /(?:var|let|const)\s+flashvars_\d+\s*=\s*/);
  for (const def of flashvars?.mediaDefinitions || []) push(def);

  for (const match of src.matchAll(/(?:["']mediaDefinitions?["']|\bmediaDefinitions?)\s*:\s*/gi)) {
    const arr = parseJsArrayLiteral(src, match.index + match[0].length);
    if (Array.isArray(arr)) {
      for (const def of arr) push(def);
    }
  }

  return {
    definitions: out,
    title: decodeMediaText(flashvars?.video_title || '')
  };
}
