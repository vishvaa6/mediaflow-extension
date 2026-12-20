import {extractMedia,decodeMediaText as decode,mediaHeight} from './media-extraction.js';
import {siteDefinitions} from './site-media.js';
import {expandXPlaylist} from './x-media.js';
import {isSocialPage,socialPlatform,expandSocialPlaylist} from './social-media.js';
import {parsePlaylist} from './hls-playlist.js';
import {is91PornWatchPage,extract91PornPlayerMarkup} from './porn91-media.js';
export {extractMedia} from './media-extraction.js';
function playlistVariants(text, baseUrl, {allowSeparateAudio = false} = {}) {
  const parsed=parsePlaylist(text,baseUrl);
  if (!parsed.variants) return [];
  // Passing a child playlist to the worker loses its master audio group.
  // Only expose variants that contain their audio; if none qualify, keep the
  // master so the downloader reports the unsupported separate track safely
  // (unless the caller explicitly supports separate-audio muxing).
  const combined = parsed.variants.filter(variant=>!parsed.audioGroups.includes(variant.audio))
    .map(variant=>({format:'m3u8',quality:variant.height,videoUrl:variant.url}));
  if (combined.length || !allowSeparateAudio) return combined;
  return parsed.variants.filter(variant=>parsed.audioGroups.includes(variant.audio) && variant.audioUrl)
    .map(variant=>({format:'m3u8',quality:variant.height,videoUrl:variant.url,audioUrl:variant.audioUrl}));
}
const height = definition => mediaHeight(definition.quality);
function normalizeResolvedFormat(rawFormat, resolvedUrl) {
  const raw = String(rawFormat || '').toLowerCase().trim();
  if (/m3u8|mpegurl|^hls$/i.test(raw) || /\.m3u8\/?(?:[?#]|$)/i.test(resolvedUrl)) return 'm3u8';
  if (/webm/i.test(raw) || /\.webm\/?(?:[?#]|$)/i.test(resolvedUrl)) return 'webm';
  if (/^(?:audio|m4a|mp3|aac|ogg|opus|wav|flac)$/i.test(raw) || /^audio\//i.test(raw)) {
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
const AUDIO_FORMAT_RE = /^(?:audio|m4a|mp3|aac|ogg|opus|wav|flac)$/i;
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
export async function collectMediaSources(html,pageUrl,fetchText,requiredFormat) {
  const is91Watch=is91PornWatchPage(pageUrl);
  const isSocial=isSocialPage(pageUrl);
  const media = isSocial ? {definitions:[],title:''} : extractMedia(is91Watch ? extract91PornPlayerMarkup(html) : html), definitions = [];
  const addDefinition = item => {
    const q = height(item);
    const existing = definitions.find(def => def.videoUrl === item.videoUrl && def.format === item.format && (height(def) === q || !height(def) || !q));
    if (existing) {
      if (!height(existing) && q) existing.quality = item.quality;
      return;
    }
    definitions.push(item);
  };
  const site = is91Watch ? [] : await siteDefinitions(html,pageUrl,fetchText);
  for (const definition of [...site,...media.definitions]) {
    if (!definition.videoUrl) continue;
    const url = new URL(decode(definition.videoUrl),pageUrl).href;
    const format = normalizeResolvedFormat(definition.format, url);
    if (requiredFormat && format !== requiredFormat) continue;
    if (definition.isMetadata) {
      try {
        const result = JSON.parse(await fetchText(url,definition.headers || {Referer:pageUrl}));
        for (const item of collectMetadataItems(result, format)) {
          const itemUrl = new URL(decode(item.videoUrl), url).href;
          const itemFormat = normalizeResolvedFormat(item.format, itemUrl);
          if (requiredFormat && itemFormat !== requiredFormat) continue;
          addDefinition({...item, videoUrl: itemUrl, format: itemFormat, headers: definition.headers});
        }
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        /* Other definitions may still provide a working stream. */
      }
    } else addDefinition({...definition,videoUrl:url,format});
  }
  return {definitions,title:media.title};
}

export async function resolveMedia(html,pageUrl,preference,fetchText,{format:requiredFormat,strictQuality=false,preferMp4=false,outputFormat=''} = {}) {
  const {definitions,title}=await collectMediaSources(html,pageUrl,fetchText,requiredFormat);
  const expanded = [];
  for (const definition of definitions) {
    if (definition.format === 'm3u8' && preference !== 'mp4') {
      try {
        if (definition.site === 'x') {
          expanded.push(...await expandXPlaylist(definition,fetchText));
          continue;
        }
        if (socialPlatform(definition.pageUrl || pageUrl)) {
          expanded.push(...await expandSocialPlaylist(definition,fetchText));
          continue;
        }
        const variants = playlistVariants(
          await fetchText(definition.videoUrl,definition.headers || {Referer:pageUrl}),
          definition.videoUrl,
          {allowSeparateAudio: preferMp4 && strictQuality}
        );
        expanded.push(...(variants.length ? variants.map(variant=>({...definition,...variant})) : [definition]));
      } catch { expanded.push(definition); }
    } else expanded.push(definition);
  }
  const wanted=mediaHeight(preference);
  const candidates = strictQuality && wanted > 0 ? expanded.filter(def => height(def) === wanted) : expanded;
  const chosen = chooseDefinition(candidates,preference,{preferMp4,outputFormat});
  if (!chosen && requiredFormat) throw Error('The original video quality/format is unavailable. Cached data was kept; retry when it is available.');
  if (!chosen) throw Error(preference === 'mp4' ? 'No MP4 stream is available for this video' : 'No supported video stream found');
  const useAudioTrack = outputFormat === 'audio' && chosen.audioUrl && !AUDIO_FORMAT_RE.test(chosen.format || '');
  const videoUrl = new URL(decode(useAudioTrack ? chosen.audioUrl : chosen.videoUrl),pageUrl).href;
  const audioUrl = !useAudioTrack && chosen.audioUrl ? new URL(decode(chosen.audioUrl),pageUrl).href : '';
  const finalFormat = useAudioTrack ? normalizeResolvedFormat('audio', videoUrl) : chosen.format;
  const quality = height(chosen);
  return {title:chosen.title || title,url:videoUrl,format:finalFormat,quality:String(quality || 'Auto'),...(audioUrl ? {audioUrl} : {}),...(chosen.headers ? {headers:chosen.headers} : {})};
}

export function safeFilePart(value) {
  let part = decode(value).replace(/\.(mp4|webm|m3u8|ts|jpe?g|webp|png)$/i,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim().replace(/[. ]+$/,'').slice(0,120);
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) part = '_'+part;
  return part || 'video';
}
