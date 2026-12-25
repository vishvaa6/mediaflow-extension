// Bluesky public author feed crawler (100% pure ESM, zero chrome.* or DOM globals).
import {matchesDomain, parseHttpUrl, safeDecodeURIComponent} from '../../core/url.js';
import {dedupeStrings, inferImageExt, normalizeSocialLibraryItem} from '../_engines/social-base.js';

export function parseBlueskyProfileUrl(value) {
  const url = parseHttpUrl(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  if (!matchesDomain(host, 'bsky.app') || host === 'video.bsky.app') return null;
  if (/\/post\//i.test(url.pathname)) return null;
  const match = url.pathname.match(/^\/profile\/([A-Za-z0-9.:_%-]{2,128})(?:\/(?:media|videos|lists|feed))?\/?$/i);
  if (!match) return null;
  return {platform: 'bsky', handle: safeDecodeURIComponent(match[1]), kind: 'user', url: url.href};
}

function defaultFetchJson(signal) {
  return async url => {
    const res = await globalThis.fetch(url, {credentials: 'omit', cache: 'no-store', signal});
    if (!res.ok) throw Error(`Request failed (${res.status})`);
    return res.json();
  };
}

function extractBskyEmbed(embed) {
  if (!embed || typeof embed !== 'object') return null;
  const media = embed.$type?.includes('recordWithMedia') ? embed.media : embed;
  if (!media || typeof media !== 'object') return null;
  const type = String(media.$type || '');

  if (type.includes('embed.video') || (typeof media.playlist === 'string' && media.playlist)) {
    const playlist = String(media.playlist || '').trim();
    if (!playlist) return null;
    const thumb = String(media.thumbnail || '').trim();
    return {
      kind: 'video',
      mediaCount: 1,
      thumbnail: thumb,
      thumbnails: thumb ? [thumb] : [],
      mediaVariants: [{
        url: playlist,
        videoUrl: playlist,
        kind: 'video',
        quality: 'Auto',
        format: /\.mp4(?:[?#]|$)/i.test(playlist) ? 'mp4' : 'm3u8',
        thumbnail: thumb
      }]
    };
  }

  if (type.includes('embed.images') && Array.isArray(media.images) && media.images.length) {
    const slides = [];
    for (const img of media.images) {
      const full = String(img?.fullsize || img?.thumb || '').trim();
      if (!full) continue;
      const thumb = String(img?.thumb || full).trim();
      slides.push({
        url: full,
        videoUrl: full,
        kind: 'image',
        quality: 'Photo',
        format: inferImageExt(full),
        thumbnail: thumb
      });
    }
    if (!slides.length) return null;
    return {
      kind: slides.length > 1 ? 'carousel' : 'image',
      mediaCount: slides.length,
      thumbnail: slides[0].thumbnail || slides[0].url,
      thumbnails: dedupeStrings(slides.map(s => s.thumbnail || s.url), 4),
      mediaVariants: slides
    };
  }
  return null;
}

export async function crawlBlueskyProfile(url, {fetchJson, onProgress, signal, maxPages = 10} = {}) {
  const target = parseBlueskyProfileUrl(url);
  if (!target) throw Error('Not a valid Bluesky profile URL');
  const requestJson = fetchJson || defaultFetchJson(signal);
  const limit = Math.max(1, Math.min(50, Number(maxPages) || 10));
  const items = [];
  const seenIds = new Set();
  let cursor = '';
  let pagesScanned = 0;

  for (let page = 1; page <= limit; page++) {
    if (signal?.aborted) break;
    const endpoint = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(target.handle)}&limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const data = await requestJson(endpoint);
    pagesScanned = page;
    const feed = Array.isArray(data?.feed) ? data.feed : [];
    const pageItems = [];
    for (const entry of feed) {
      const post = entry?.post;
      if (!post || typeof post !== 'object') continue;
      const extracted = extractBskyEmbed(post.embed);
      if (!extracted) continue;
      const authorHandle = String(post.author?.handle || target.handle).trim();
      const uriParts = String(post.uri || '').split('/');
      const rkey = uriParts[uriParts.length - 1] || '';
      if (!rkey) continue;
      const id = `bsky:${authorHandle}:${rkey}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const postUrl = `https://bsky.app/profile/${authorHandle}/post/${rkey}`;
      const text = String(post.record?.text || '').replace(/\s+/g, ' ').trim();
      const normalized = normalizeSocialLibraryItem({
        id,
        url: postUrl,
        title: text ? text.slice(0, 120) : (extracted.kind === 'video' ? 'Bluesky Video' : 'Bluesky Photo'),
        thumbnail: extracted.thumbnail,
        thumbnails: extracted.thumbnails,
        kind: extracted.kind,
        mediaCount: extracted.mediaCount,
        mediaVariants: extracted.mediaVariants
      }, 'bsky', authorHandle);
      if (normalized) {
        items.push(normalized);
        pageItems.push(normalized);
      }
    }
    const nextCursor = typeof data?.cursor === 'string' ? data.cursor : '';
    const done = !nextCursor || nextCursor === cursor || page === limit;
    onProgress?.({page, pagesScanned, totalItems: items.length, items: pageItems, done});
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  }

  return {platform: 'bsky', creator: target.handle, profileUrl: target.url, pagesScanned, items};
}
