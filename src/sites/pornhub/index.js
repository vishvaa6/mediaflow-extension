// Pornhub SiteAdapter (watch pages, shorties, embeds, flashvars_* extraction + MAIN probe).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {stripLocalePathPrefix} from '../../core/url.js';
import {defineSiteAdapter} from '../types.js';
import {normalizeSiteHost} from '../catalog.js';
import {extractMindGeekDefinitions} from '../_engines/mindgeek.js';

export function isPornhubPage(value) {
  return normalizeSiteHost(value) === 'pornhub.com';
}

export function parsePornhubPage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol) || !isPornhubPage(url.hostname)) return null;
    const path = stripLocalePathPrefix(url.pathname);
    if (/^\/view_video\.php$/i.test(path)) {
      const viewkey = url.searchParams.get('viewkey');
      if (!viewkey) return null;
      return {site: 'pornhub', id: viewkey, kind: 'video', pageUrl: url.href, key: `pornhub:viewkey:${viewkey}`};
    }
    const shortie = path.match(/^\/(shorties|embed)\/([a-z0-9_-]+)\/?$/i);
    if (shortie) {
      return {site: 'pornhub', id: shortie[2], kind: shortie[1].toLowerCase(), pageUrl: url.href, key: `pornhub:${shortie[1].toLowerCase()}:${shortie[2]}`};
    }
  } catch {}
  return null;
}

export function extractPornhubJsonShorties(html) {
  const src = String(html || '');
  const needle = 'JSON_SHORTIES = insertAfterNthPosition([';
  const startIdx = src.indexOf(needle);
  if (startIdx === -1) return null;
  const bracketStart = startIdx + needle.length - 1;
  let depth = 1, inString = false, escape = false;
  for (let i = bracketStart + 1; i < src.length; i++) {
    const c = src[i];
    if (inString) {
      if (escape) { escape = false; continue; }
      if (c === '\\') { escape = true; continue; }
      if (c === '"') { inString = false; continue; }
      continue;
    }
    if (c === '"') { inString = true; continue; }
    if (c === '[') depth++;
    else if (c === ']') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(src.slice(bracketStart, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

export function extractPornhubFromHtml(html, pageUrl) {
  const {definitions} = extractMindGeekDefinitions(html);
  if (definitions.length) return definitions;
  const parsed = parsePornhubPage(pageUrl);
  if (parsed?.kind === 'shorties') {
    const list = extractPornhubJsonShorties(html) || [];
    const item = list.find(it => it && (it.vkey === parsed.id || String(it.linkUrl || '').includes(parsed.id) || String(it.shortieUrl || '').includes(parsed.id)));
    if (Array.isArray(item?.mediaDefinitions)) {
      return item.mediaDefinitions.filter(def => def?.videoUrl).map(def => ({
        videoUrl: def.videoUrl,
        quality: def.quality || 0,
        format: def.format === 'hls' ? 'm3u8' : (def.format || 'mp4'),
        isMetadata: !/\.(?:mp4|webm|m3u8)\/?(?:[?#]|$)/i.test(def.videoUrl)
      }));
    }
  }
  return [];
}

export const pornhubAdapter = defineSiteAdapter({
  id: 'pornhub',
  label: 'Pornhub',
  tier: 'tube',
  forceMainProbe: true,
  hosts: ['pornhub.com', 'pornhub.org', 'pornhubpremium.com'],
  match: isPornhubPage,
  parsePage: parsePornhubPage,
  videoKey: url => parsePornhubPage(url)?.key || '',
  extractFromHtml: extractPornhubFromHtml,
  probeScript: {
    id: 'probe-pornhub',
    entry: 'pornhub/main-probe.js',
    outFile: 'probes/pornhub.js'
  }
});

export default pornhubAdapter;
