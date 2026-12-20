import {mediaHeight, urlHeightHint} from './kvs-media.js';

export function attributes(value) {
  const result = {};
  for (const match of value.matchAll(/([A-Z0-9-]+)=(?:"([^"]*)"|([^,]*))/gi)) result[match[1].toUpperCase()] = match[2] ?? match[3];
  return result;
}
function distinctPathnameResolutions(pathname) {
  const heights = new Set();
  for (const match of String(pathname || '').matchAll(/(?:^|[/_.,:=;-])(\d{3,4})x(\d{3,4})(?=$|[/_.,:=;-])/gi)) {
    const h = Math.min(Number(match[1]), Number(match[2]));
    if (h >= 144 && h <= 4320) heights.add(h);
  }
  for (const match of String(pathname || '').matchAll(/(?:^|[/_.,:=;-])(\d{3,4})p(?=$|[/_.,:=;-])/gi)) {
    const h = Number(match[1]);
    if (h >= 144 && h <= 4320) heights.add(h);
  }
  for (const match of String(pathname || '').matchAll(/(?:^|[/_.,:=;-])(2160|1440|1080|720|540|480|360|240|144)(?=$|[/_.,:=;-])/g)) {
    heights.add(Number(match[1]));
  }
  return heights.size;
}
export function isMasterHlsPlaylist(video) {
  if (!video || String(video.format || '').toLowerCase().trim() !== 'm3u8') return false;
  try {
    const {pathname} = new URL(video.videoUrl);
    if (/(?:^|[/_.-])(?:master|main|manifest)(?:[._-][^/]*)?(?:\.m3u8)?\/?(?:[;#]|$)/i.test(pathname)) return true;
    if (/_tpl_/i.test(pathname) || /\.urlset\//i.test(pathname) || /\/multi=/i.test(pathname)) return true;
    if (distinctPathnameResolutions(pathname) >= 2) return true;
    const quality = mediaHeight(video.quality);
    const hasResolutionHint =
      /(?:^|[/_.-])(?:2160|1440|1080|720|540|480|360|240|144)p?(?:[/_.-]|$)/i.test(pathname) ||
      quality > 0;
    if (/(?:^|[/_.-])playlist(?:[._-][^/]*)?(?:\.m3u8)?\/?(?:[;#]|$)/i.test(pathname) && !hasResolutionHint) return true;
    return !hasResolutionHint && !/chunklist/i.test(pathname);
  } catch {
    return false;
  }
}
const substituteVars = (value, definitions) => {
  if (!definitions.size || typeof value !== 'string' || !value.includes('{$')) return value;
  return value.replace(/\{\$([a-zA-Z0-9_-]+)\}/g, (match, name) =>
    definitions.has(name) ? definitions.get(name) : match
  );
};
const parseAttributes = (value, definitions) => {
  const attrs = attributes(value);
  if (!definitions.size) return attrs;
  for (const key of Object.keys(attrs)) attrs[key] = substituteVars(attrs[key], definitions);
  return attrs;
};
function variantHeight(attrs, url) {
  const resMatch = String(attrs.RESOLUTION || '').trim().match(/^(\d+)\s*[xX×]\s*(\d+)$/);
  if (resMatch) {
    const w = Number(resMatch[1]), h = Number(resMatch[2]);
    if (w > 0 && h > 0) return Math.min(w, h);
  }
  const singleDim = Number(attrs.RESOLUTION?.split(/x/i)[1]);
  if (singleDim > 0) return singleDim;
  let pathname = url;
  try { pathname = new URL(url).pathname; } catch {}
  return mediaHeight(attrs.NAME || attrs.LABEL) || urlHeightHint(pathname) || 0;
}
function codecPreference(codecs = '') {
  const raw = String(codecs || '').toLowerCase();
  if (/\bavc1\b|avc1\./i.test(raw)) return 2;
  if (/\b(?:av01|hev1|hvc1|vp09)\b|(?:av01|hev1|hvc1|vp09)\./i.test(raw)) return 0;
  return 1;
}
const compareVariants = (a, b) =>
  b.height - a.height ||
  codecPreference(b.codecs) - codecPreference(a.codecs) ||
  b.bandwidth - a.bandwidth;
const absolute = (value, base) => {
  const url = new URL(value, base);
  if (!/^https?:$/.test(url.protocol)) throw Error('Unsupported HLS resource URL');
  return url.href;
};
function byteRange(value, previousEnd, sameResource) {
  const match = String(value).match(/^(\d+)(?:@(\d+))?$/);
  if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) <= 0) throw Error('Invalid HLS byte range');
  if (match[2] === undefined && (!sameResource || previousEnd === undefined)) throw Error('HLS byte range has no starting offset');
  const start = match[2] === undefined ? previousEnd : Number(match[2]);
  const length = Number(match[1]);
  if (!Number.isSafeInteger(start + length)) throw Error('HLS byte range is too large');
  return {start,length};
}
export function parsePlaylist(text, baseUrl, mainDefinitions = null) {
  const lines = String(text).replace(/^\uFEFF/,'').split(/\r?\n/).map(line => line.trim());
  const firstLine = lines.find(line => line.length > 0);
  if (!firstLine || !/^#EXTM3U(?:\s|$)/i.test(firstLine)) throw Error('The server did not return an HLS playlist');
  const variants = [], audioGroups = new Set(), audioRenditions = new Map(), units = [], definitions = new Map();
  let sequence = 0, duration = 0, key = null, map = null, lastMap = '', rangeText, lastRange, lastUrl = '', discontinuity = 0;
  for (let i=0;i<lines.length;i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-DEFINE:')) {
      const attrs = parseAttributes(line.slice(line.indexOf(':')+1), definitions);
      if (attrs.NAME && attrs.VALUE !== undefined) {
        definitions.set(attrs.NAME, attrs.VALUE);
      } else if (attrs.QUERYPARAM) {
        try {
          const paramValue = new URL(baseUrl).searchParams.get(attrs.QUERYPARAM);
          if (paramValue !== null) definitions.set(attrs.QUERYPARAM, paramValue);
        } catch {}
      } else if (attrs.IMPORT) {
        const imported = mainDefinitions instanceof Map
          ? mainDefinitions.get(attrs.IMPORT)
          : mainDefinitions && typeof mainDefinitions === 'object'
            ? mainDefinitions[attrs.IMPORT]
            : undefined;
        if (imported !== undefined) definitions.set(attrs.IMPORT, String(imported));
      }
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributes(line.slice(line.indexOf(':')+1), definitions);
      if (attrs.TYPE === 'AUDIO' && attrs.URI) {
        const groupId = attrs['GROUP-ID'];
        audioGroups.add(groupId);
        const uri = absolute(attrs.URI, baseUrl);
        const list = audioRenditions.get(groupId) || [];
        list.push({
          url: uri,
          isDefault: /^YES$/i.test(attrs.DEFAULT || ''),
          autoselect: /^YES$/i.test(attrs.AUTOSELECT || ''),
          name: attrs.NAME || '',
          language: attrs.LANGUAGE || ''
        });
        audioRenditions.set(groupId, list);
      }
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttributes(line.slice(line.indexOf(':')+1), definitions);
      let next = i+1;
      while (next < lines.length && (!lines[next] || lines[next].startsWith('#'))) next++;
      if (next >= lines.length) throw Error('HLS variant has no playlist URL');
      const variantUrl = absolute(substituteVars(lines[next], definitions), baseUrl);
      variants.push({
        url: variantUrl,
        height: variantHeight(attrs, variantUrl),
        bandwidth: Number(attrs.BANDWIDTH) || 0,
        averageBandwidth: Number(attrs['AVERAGE-BANDWIDTH']) || 0,
        audio: attrs.AUDIO,
        codecs: attrs.CODECS || ''
      });
      i = next;
    } else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      sequence = Number(line.split(':')[1]);
      if (!Number.isSafeInteger(sequence) || sequence < 0) throw Error('Invalid HLS media sequence');
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line.slice(line.indexOf(':')+1), definitions);
      if (attrs.METHOD === 'NONE') key = null;
      else {
        if (attrs.METHOD !== 'AES-128' || (attrs.KEYFORMAT && attrs.KEYFORMAT !== 'identity')) throw Error('This HLS encryption format is unsupported');
        if (!attrs.URI) throw Error('HLS encryption key URL is missing');
        key = {url:absolute(attrs.URI,baseUrl),iv:attrs.IV || ''};
      }
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice(line.indexOf(':')+1), definitions);
      if (!attrs.URI) throw Error('HLS initialization URL is missing');
      if (key && !key.iv) throw Error('Encrypted HLS initialization needs an explicit IV');
      map = {url:absolute(attrs.URI,baseUrl),key:key ? {...key} : null,isMap:true,sequence,duration:0,discontinuity};
      if (attrs.BYTERANGE) map.range = byteRange(attrs.BYTERANGE,undefined,false);
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) rangeText = substituteVars(line.slice(line.indexOf(':')+1), definitions);
    else if (line.startsWith('#EXTINF:')) duration = Number(line.slice(8).split(',')[0]) || 0;
    else if (line === '#EXT-X-DISCONTINUITY') { discontinuity++; lastMap = ''; }
    else if (line === '#EXT-X-GAP') throw Error('The playlist contains an unavailable segment; cached progress is retained');
    else if (line && !line.startsWith('#')) {
      const url = absolute(substituteVars(line, definitions), baseUrl);
      const unit = {url,sequence:sequence++,duration,key:key ? {...key} : null,isMap:false,discontinuity};
      if (rangeText) unit.range = byteRange(rangeText,lastRange?.start + lastRange?.length,url === lastUrl);
      lastRange = unit.range; lastUrl = url; rangeText = undefined;
      if (map) {
        const signature = JSON.stringify(map);
        if (lastMap !== signature) { units.push({...map}); lastMap = signature; }
      }
      units.push(unit);
      duration = 0;
    }
  }
  if (variants.length) {
    const audioTracks = {};
    for (const [groupId, list] of audioRenditions) {
      const best = list.find(item => item.isDefault) || list.find(item => item.autoselect) || list[0];
      if (best?.url) audioTracks[groupId] = best.url;
    }
    for (const variant of variants) {
      if (variant.audio && audioTracks[variant.audio]) variant.audioUrl = audioTracks[variant.audio];
    }
    return {
      variants,
      audioGroups:[...audioGroups],
      audioTracks,
      ...(definitions.size ? {definitions: Object.fromEntries(definitions)} : {})
    };
  }
  if (!units.length) throw Error('The HLS playlist contains no video segments');
  if (!lines.includes('#EXT-X-ENDLIST') && !lines.includes('#EXT-X-PLAYLIST-TYPE:VOD')) throw Error('Persistent resume requires a complete video playlist; this stream is live');
  return {units,outputExtension:units.some(unit => unit.isMap) ? 'mp4' : 'ts'};
}

export async function expandHlsChoices(video,fetchText,acceptUrl=()=>true) {
  const {variants,audioGroups}=parsePlaylist(await fetchText(video.videoUrl,video.headers),video.videoUrl);
  if(!variants)return [video];
  const combined=variants.filter(variant=>!audioGroups.includes(variant.audio) && acceptUrl(variant.url))
    .sort(compareVariants)
    .map(variant=>({...video,videoUrl:variant.url,quality:variant.height || 'Auto'}));
  if(combined.length)return combined;
  // When every variant uses a separate #EXT-X-MEDIA:TYPE=AUDIO rendition (Reddit,
  // Bluesky, X fMP4, Pinterest, LinkedIn), keep the paired audioUrl so MP4 mode muxes both.
  return variants.filter(variant=>audioGroups.includes(variant.audio) && variant.audioUrl && acceptUrl(variant.url) && acceptUrl(variant.audioUrl,{isAudio:true}))
    .sort(compareVariants)
    .map(variant=>({...video,videoUrl:variant.url,audioUrl:variant.audioUrl,quality:variant.height || 'Auto'}));
}
export function chooseVariant(variants, quality) {
  const sorted = [...variants].sort(compareVariants);
  const wanted = Number(String(quality || '').match(/\d+/)?.[0]);
  return wanted ? sorted.find(item => item.height === wanted) || sorted.find(item => item.height < wanted) || sorted[0] : sorted[0];
}
export function compatiblePlaylists(oldUnits, newUnits) {
  // Sequence/timing/layout must match; query signatures and CDN hosts may change.
  return oldUnits.length === newUnits.length && oldUnits.every((unit,i) => {
    const fresh = newUnits[i];
    return unit.sequence === fresh.sequence && unit.duration === fresh.duration && unit.isMap === fresh.isMap &&
      (unit.track || 'main') === (fresh.track || 'main') &&
      unit.discontinuity === fresh.discontinuity && JSON.stringify(unit.range) === JSON.stringify(fresh.range) &&
      Boolean(unit.key) === Boolean(fresh.key) && (unit.key?.iv || '') === (fresh.key?.iv || '') &&
      new URL(unit.url).pathname.split('/').pop() === new URL(fresh.url).pathname.split('/').pop();
  });
}
export function encryptionIV(iv, sequence) {
  if (iv) {
    const hex = iv.replace(/^0x/i,'');
    if (!/^[a-f0-9]{1,32}$/i.test(hex)) throw Error('Invalid HLS encryption IV');
    return Uint8Array.from(hex.padStart(32,'0').match(/../g),value => parseInt(value,16));
  }
  const result = new Uint8Array(16);
  let value = BigInt(sequence);
  for (let i=15;i>=0;i--) { result[i] = Number(value & 255n); value >>= 8n; }
  return result;
}
