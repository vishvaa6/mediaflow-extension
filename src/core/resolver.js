// Registry-driven media source collector & resolver (shared by Content, SW, Offscreen, Android WebView).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {decodeMediaText as decode, mediaHeight, normalizeResolvedFormat, AUDIO_FORMAT_RE} from './media-types.js';
import {safeFilePart} from './metadata.js';
import {parsePlaylist} from './hls-playlist.js';
import {extractMedia} from './generic-extractor.js';
import {resolveAdapter, getAdapter, normalizeSiteHost, isTopVideoSite} from '../sites/registry.js';
import {resolvePlayerIframes} from '../sites/_engines/iframe-embed.js';
import {isRedditDashVideoOnly} from '../sites/_engines/social-base.js';

export {extractMedia, safeFilePart};

function playlistVariants(text, baseUrl, {allowSeparateAudio = false} = {}) {
  const parsed = parsePlaylist(text, baseUrl);
  if (!parsed.variants) return [];
  const combined = parsed.variants
    .filter(variant => !parsed.audioGroups.includes(variant.audio))
    .map(variant => ({format: 'm3u8', quality: variant.height, videoUrl: variant.url}));
  if (combined.length || !allowSeparateAudio) return combined;
  return parsed.variants
    .filter(variant => parsed.audioGroups.includes(variant.audio) && variant.audioUrl)
    .map(variant => ({format: 'm3u8', quality: variant.height, videoUrl: variant.url, audioUrl: variant.audioUrl}));
}

const height = definition => mediaHeight(definition.quality);

function collectMetadataItems(node, parentFormat, parentQuality = 0, depth = 0, visited = new Set()) {
  if (!node || typeof node !== 'object' || depth > 8 || visited.has(node)) return [];
  visited.add(node);
  if (Array.isArray(node)) {
    return node.flatMap(item => collectMetadataItems(item, parentFormat, parentQuality, depth + 1, visited));
  }
  const items = [];
  const rawUrl = node.videoUrl || node.url || node.src || node.file;
  const quality = node.quality || node.label || node.height || node.res || parentQuality;
  const format = node.format || node.type || parentFormat;
  if (typeof rawUrl === 'string' && rawUrl.trim()) {
    items.push({...node, videoUrl: rawUrl, quality, format});
  }
  for (const [key, value] of Object.entries(node)) {
    if (value && typeof value === 'object') {
      const keyFormat = /hls|m3u8/i.test(key) ? 'm3u8' : /webm/i.test(key) ? 'webm' : /mp4/i.test(key) ? 'mp4' : format;
      items.push(...collectMetadataItems(value, keyFormat, mediaHeight(key) || quality, depth + 1, visited));
    }
  }
  return items;
}

export function chooseDefinition(definitions, preference, {preferMp4 = false, outputFormat = ''} = {}) {
  const wantWebm = outputFormat === 'webm' || preference === 'webm';
  const wantAudio = outputFormat === 'audio' || preference === 'audio';
  const sorted = definitions.filter(def => def.videoUrl).sort((a, b) => (
    height(b) - height(a) ||
    (wantWebm ? Number(b.format === 'webm') - Number(a.format === 'webm') : 0) ||
    (wantAudio ? Number(Boolean(b.isAudioOnly || AUDIO_FORMAT_RE.test(b.format || ''))) - Number(Boolean(a.isAudioOnly || AUDIO_FORMAT_RE.test(a.format || ''))) : 0) ||
    (preferMp4 ? Number(b.format === 'mp4') - Number(a.format === 'mp4') : 0)
  ));
  if (preference === 'mp4') return sorted.find(def => def.format === 'mp4');
  const pool = wantWebm
    ? (sorted.filter(def => def.format === 'webm').length ? sorted.filter(def => def.format === 'webm') : sorted)
    : wantAudio
      ? (sorted.filter(def => def.isAudioOnly || AUDIO_FORMAT_RE.test(def.format || '')).length
          ? sorted.filter(def => def.isAudioOnly || AUDIO_FORMAT_RE.test(def.format || ''))
          : sorted)
      : sorted;
  const wanted = mediaHeight(preference);
  return wanted ? pool.find(def => height(def) === wanted) || pool.find(def => height(def) < wanted) || pool[0] : pool[0];
}

export async function siteDefinitions(html, pageUrl, fetchText) {
  const adapter = resolveAdapter(pageUrl);
  if (adapter) {
    if (adapter.isSocial) {
      const fromHtml = (typeof html === 'string' && html && adapter.extractFromHtml)
        ? adapter.extractFromHtml(html, pageUrl)
        : [];
      const redditOnlyDash = adapter.id === 'reddit' && fromHtml.length > 0 &&
        fromHtml.every(v => isRedditDashVideoOnly(v.videoUrl));
      if (fromHtml.length && !redditOnlyDash) return fromHtml;
      if (typeof fetchText === 'function' && adapter.fetchRemote) {
        try {
          const fetched = await adapter.fetchRemote(pageUrl, fetchText, html);
          if (fetched.length) return fetched;
        } catch (error) {
          if (!fromHtml.length) throw error;
        }
      }
      return fromHtml;
    }

    if (adapter.id === 'x' && typeof fetchText === 'function' && adapter.fetchRemote) {
      return adapter.fetchRemote(pageUrl, fetchText, html);
    }

    if (adapter.extractFromHtml) {
      const fromHtml = adapter.extractFromHtml(html, pageUrl);
      if (fromHtml.length) return fromHtml;
    }
    if (typeof fetchText === 'function' && adapter.fetchRemote) {
      const fetched = await adapter.fetchRemote(pageUrl, fetchText, html);
      if (fetched.length) return fetched;
    }
  }

  const normalizedHost = normalizeSiteHost(pageUrl);
  if (isTopVideoSite(normalizedHost)) {
    return resolvePlayerIframes(html, pageUrl, normalizedHost, fetchText, extractMedia);
  }
  return [];
}

export async function collectMediaSources(html, pageUrl, fetchText, requiredFormat) {
  const adapter = resolveAdapter(pageUrl);
  const is91Watch = adapter?.id === '91porn' && adapter.isWatchPage(pageUrl);
  const skipGeneric = Boolean(adapter?.skipGenericExtraction);

  const genericInput = is91Watch && adapter?.extractPlayerMarkup
    ? adapter.extractPlayerMarkup(html)
    : html;
  const media = skipGeneric ? {definitions: [], title: ''} : extractMedia(genericInput);
  const definitions = [];

  const addDefinition = item => {
    const q = height(item);
    const existing = definitions.find(def => def.videoUrl === item.videoUrl && def.format === item.format && (height(def) === q || !height(def) || !q));
    if (existing) {
      if (!height(existing) && q) existing.quality = item.quality;
      return;
    }
    definitions.push(item);
  };

  const site = is91Watch ? [] : await siteDefinitions(html, pageUrl, fetchText);
  for (const definition of [...site, ...media.definitions]) {
    if (!definition?.videoUrl) continue;
    const url = new URL(decode(definition.videoUrl), pageUrl).href;
    const format = normalizeResolvedFormat(definition.format, url);
    if (requiredFormat && format !== requiredFormat) continue;
    if (definition.isMetadata && typeof fetchText === 'function') {
      try {
        const result = JSON.parse(await fetchText(url, definition.headers || {Referer: pageUrl}));
        for (const item of collectMetadataItems(result, format)) {
          const itemUrl = new URL(decode(item.videoUrl), url).href;
          const itemFormat = normalizeResolvedFormat(item.format, itemUrl);
          if (requiredFormat && itemFormat !== requiredFormat) continue;
          addDefinition({...item, videoUrl: itemUrl, format: itemFormat, headers: definition.headers});
        }
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
      }
    } else {
      addDefinition({...definition, videoUrl: url, format});
    }
  }
  return {definitions, title: media.title};
}

export async function resolveMedia(html, pageUrl, preference, fetchText, {format: requiredFormat, strictQuality = false, preferMp4 = false, outputFormat = ''} = {}) {
  const {definitions, title} = await collectMediaSources(html, pageUrl, fetchText, requiredFormat);
  const expanded = [];

  for (const definition of definitions) {
    if (definition.format === 'm3u8' && preference !== 'mp4' && typeof fetchText === 'function') {
      try {
        const siteAdapter = (definition.site ? getAdapter(definition.site) : null) || resolveAdapter(definition.pageUrl || pageUrl);
        if (siteAdapter?.expandPlaylist) {
          expanded.push(...await siteAdapter.expandPlaylist(definition, fetchText));
          continue;
        }
        const variants = playlistVariants(
          await fetchText(definition.videoUrl, definition.headers || {Referer: pageUrl}),
          definition.videoUrl,
          {allowSeparateAudio: preferMp4 && strictQuality}
        );
        expanded.push(...(variants.length ? variants.map(variant => ({...definition, ...variant})) : [definition]));
      } catch {
        expanded.push(definition);
      }
    } else {
      expanded.push(definition);
    }
  }

  const wanted = mediaHeight(preference);
  const candidates = strictQuality && wanted > 0 ? expanded.filter(def => height(def) === wanted) : expanded;
  const chosen = chooseDefinition(candidates, preference, {preferMp4, outputFormat});
  if (!chosen && requiredFormat) {
    throw Error('The original video quality/format is unavailable. Cached data was kept; retry when it is available.');
  }
  if (!chosen) {
    throw Error(preference === 'mp4' ? 'No MP4 stream is available for this video' : 'No supported video stream found');
  }
  const useAudioTrack = outputFormat === 'audio' && chosen.audioUrl && !AUDIO_FORMAT_RE.test(chosen.format || '');
  const videoUrl = new URL(decode(useAudioTrack ? chosen.audioUrl : chosen.videoUrl), pageUrl).href;
  const audioUrl = !useAudioTrack && chosen.audioUrl ? new URL(decode(chosen.audioUrl), pageUrl).href : '';
  const finalFormat = useAudioTrack ? normalizeResolvedFormat('audio', videoUrl) : chosen.format;
  const quality = height(chosen);
  return {
    title: chosen.title || title,
    url: videoUrl,
    format: finalFormat,
    quality: String(quality || 'Auto'),
    ...(audioUrl ? {audioUrl} : {}),
    ...(chosen.headers ? {headers: chosen.headers} : {})
  };
}
