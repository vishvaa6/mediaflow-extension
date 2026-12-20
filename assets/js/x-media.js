import {expandHlsChoices} from './hls-playlist.js';

// X post metadata is shared by page detection and background link renewal.
export function isXPage(value) {
  try { const url=new URL(value); return /^https?:$/.test(url.protocol) && /^(?:(?:www|m|mobile)\.)?(?:x|twitter)\.com$/i.test(url.hostname); }
  catch { return false; }
}

const X_PROFILE_EXCLUDED = new Set([
  'home', 'explore', 'search', 'i', 'settings', 'messages', 'notifications',
  'compose', 'login', 'logout', 'signup', 'tos', 'privacy', 'intent', 'hashtag',
  'share', 'jobs', 'premium', 'communities', 'lists', 'bookmarks'
]);

export function isXProfileUrl(value) {
  if (!isXPage(value)) return false;
  const url = new URL(value);
  if (/\/status\//i.test(url.pathname)) return false;
  const match = url.pathname.match(/^\/([A-Za-z0-9_]{1,32})(?:\/(?:media|likes|highlights))?\/?$/i);
  if (!match) return false;
  return !X_PROFILE_EXCLUDED.has(match[1].toLowerCase());
}

export function xPost(value) {
  if (!isXPage(value)) return null;
  const url = new URL(value);
  const match = url.pathname.match(/^\/(?:[^/]+\/status|i\/web\/status|i\/status|statuses|i\/videos\/tweet)\/(\d+)(?:\/(?:video|photo)\/(\d+))?\/?$/);
  if (!match) return null;
  const index = Number(match[2] || 1);
  if (!Number.isSafeInteger(index) || index < 1 || index > 4) return null;
  return {id:match[1],index,pageUrl:`https://x.com/i/status/${match[1]}/video/${index}`};
}

export function xMediaUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname === 'video.twimg.com' && !url.username && !url.password && /\.(?:mp4|m3u8)$/i.test(url.pathname)) return url.href;
  } catch {}
  return '';
}

function thumbnailUrl(value) {
  try { const url=new URL(value); if(url.protocol==='https:' && url.hostname==='pbs.twimg.com')return url.href; } catch {}
  return '';
}

const MAX_VISITED = 50000;
const MAX_DEPTH = 32;

function bindingValue(bindings, key) {
  if (!bindings) return '';
  if (Array.isArray(bindings)) {
    const entry = bindings.find(item => item?.key === key);
    return entry?.value?.string_value ?? entry?.value?.image_value?.url ?? '';
  }
  if (typeof bindings === 'object') {
    const entry = bindings[key];
    return typeof entry === 'string' ? entry : (entry?.string_value ?? entry?.image_value?.url ?? '');
  }
  return '';
}

function cardMedia(value) {
  const card = value?.card;
  if (!card || typeof card !== 'object') return [];
  const bindings = card.legacy?.binding_values || card.binding_values;
  if (!bindings) return [];
  const unified = bindingValue(bindings, 'unified_card');
  if (typeof unified === 'string' && unified && unified.length <= 2 * 1024 * 1024) {
    try {
      const parsed = JSON.parse(unified);
      const entities = parsed?.media_entities;
      if (entities && typeof entities === 'object') {
        const ordered = [];
        const seenIds = new Set();
        const components = parsed.component_objects;
        if (components && typeof components === 'object') {
          for (const [compKey, comp] of Object.entries(components)) {
            const mediaId = comp?.data?.id == null ? '' : String(comp.data.id);
            if (/^media(?:_|$)/i.test(compKey) && mediaId && Object.prototype.hasOwnProperty.call(entities, mediaId) && !seenIds.has(mediaId)) {
              seenIds.add(mediaId);
              ordered.push(entities[mediaId]);
            }
          }
        }
        for (const [mediaId, entity] of Object.entries(entities)) {
          if (!seenIds.has(mediaId)) ordered.push(entity);
        }
        const videos = ordered.filter(item => ['video', 'animated_gif'].includes(item?.type));
        if (videos.length) return videos;
      }
    } catch {}
  }
  const streamUrl = xMediaUrl(bindingValue(bindings, 'player_stream_url'));
  if (streamUrl) {
    const thumb = bindingValue(bindings, 'player_image_original')
      || bindingValue(bindings, 'player_image_large')
      || bindingValue(bindings, 'player_image')
      || bindingValue(bindings, 'thumbnail_image_original')
      || '';
    return [{type:'video', media_url_https:thumb, video_info:{variants:[{url:streamUrl}]}}];
  }
  return [];
}

export function extractXMedia(payload,pageUrl) {
  const post=xPost(pageUrl);
  if(!post)return [];
  const found=new Map(), pending=[{value:payload,depth:0}], seen=new WeakSet();
  let visited=0;
  while(pending.length && visited++<MAX_VISITED){
    const {value,depth}=pending.pop();
    if(!value || typeof value!=='object' || depth>MAX_DEPTH || seen.has(value))continue;
    seen.add(value);
    const legacy=value.legacy || value;
    if(String(value.rest_id || value.id_str || legacy.id_str || '')===post.id){
      const rawMedia=[legacy.extended_entities?.media,value.mediaDetails,legacy.entities?.media].find(arr=>Array.isArray(arr) && arr.length) || [];
      const media=(Array.isArray(rawMedia) ? rawMedia : []).map(item=>item?.media_results?.result || item);
      let videos=media.filter(item=>['video','animated_gif'].includes(item?.type));
      if(!videos.length)videos=cardMedia(value);
      const item=videos[post.index-1], info=item?.video_info || item?.video || item?.media_info;
      const title=`X ${post.id} - ${String(legacy.full_text || value.text || '').replace(/\s+/g,' ').trim().slice(0,160) || 'Video'}${videos.length>1?' - Video '+post.index:''}`;
      const thumbnail=thumbnailUrl(item?.media_url_https || item?.poster || item?.media_url);
      for(const variant of Array.isArray(info?.variants) ? info.variants.slice(0,16) : []){
        const videoUrl=xMediaUrl(variant?.url || variant?.src);
        if(!videoUrl)continue;
        const dimensions=new URL(videoUrl).pathname.match(/\/(\d{2,5})x(\d{2,5})\//);
        const quality=dimensions ? Math.min(Number(dimensions[1]),Number(dimensions[2])) : 'Auto';
        found.set(videoUrl,{videoUrl,quality,format:/\.m3u8(?:[?#]|$)/i.test(videoUrl)?'m3u8':'mp4',
          title,thumbnail,thumbnails:thumbnail?[thumbnail]:[],pageUrl:post.pageUrl,site:'x',
          headers:{Origin:'https://x.com',Referer:'https://x.com/'}});
      }
    }
    for(const child of Object.values(value))if(child && typeof child==='object')pending.push({value:child,depth:depth+1});
  }
  return [...found.values()];
}

export function xSyndicationUrl(pageUrl) {
  const post=xPost(pageUrl);
  if(!post)throw Error('Open an X/Twitter post containing a video');
  const url=new URL('https://cdn.syndication.twimg.com/tweet-result');
  url.searchParams.set('id',post.id);
  url.searchParams.set('lang','en');
  // X's public embed token; also documented in yt-dlp's Twitter extractor:
  // https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/twitter.py
  url.searchParams.set('token',((Number(post.id)/1e15)*Math.PI).toString(36).replace(/[0.]/g,''));
  return url.href;
}

export async function fetchXMedia(pageUrl,fetchText) {
  const payload=JSON.parse(await fetchText(xSyndicationUrl(pageUrl),{Referer:'https://x.com/'}));
  const videos=extractXMedia(payload,pageUrl);
  if(!videos.length)throw Error('No downloadable X video is available. Open the post on X, play the video, then refresh video detection.');
  return videos;
}

export function expandXPlaylist(video,fetchText) {
  return expandHlsChoices(video,fetchText,url=>/\.m3u8(?:[?#]|$)/i.test(xMediaUrl(url)));
}
