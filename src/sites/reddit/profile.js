// Reddit public profile & subreddit crawler (100% pure ESM, zero chrome.* or DOM globals).
import {matchesDomain, parseHttpUrl} from '../../core/url.js';
import {
  PROFILE_IMAGE_EXT_RE,
  dedupeStrings,
  inferImageExt,
  normalizeSocialLibraryItem
} from '../_engines/social-base.js';

export function parseRedditProfileUrl(value) {
  const url = parseHttpUrl(value);
  if (!url || !matchesDomain(url.hostname.toLowerCase(), 'reddit.com')) return null;
  if (/\/(?:comments|gallery)\//i.test(url.pathname)) return null;
  const match = url.pathname.match(/^\/(user|u|r)\/([A-Za-z0-9_-]{2,64})(?:\/(?:submitted|posts|top|new|hot|rising))?\/?$/i);
  if (!match) return null;
  const rawKind = match[1].toLowerCase();
  return {
    platform: 'reddit',
    handle: match[2],
    kind: rawKind === 'r' ? 'subreddit' : 'user',
    url: url.href
  };
}

function unescapeUrl(raw) {
  return String(raw || '').replace(/&amp;/g, '&').trim();
}

function defaultFetchJson(signal) {
  return async url => {
    const res = await globalThis.fetch(url, {credentials: 'omit', cache: 'no-store', signal});
    if (!res.ok) throw Error(`Request failed (${res.status})`);
    return res.json();
  };
}

function extractRedditPost(d) {
  if (!d || typeof d !== 'object') return null;
  const id = String(d.id || '').trim();
  if (!id) return null;
  const permalink = d.permalink
    ? `https://www.reddit.com${d.permalink.startsWith('/') ? '' : '/'}${d.permalink}`
    : `https://www.reddit.com/comments/${id}/`;
  const title = String(d.title || '').replace(/\s+/g, ' ').trim();
  const creator = String(d.author || d.subreddit || '').trim();
  const fallbackThumb = /^https?:\/\//i.test(String(d.thumbnail || '')) ? unescapeUrl(d.thumbnail) : '';

  if (d.is_video && d.media?.reddit_video) {
    const rv = d.media.reddit_video;
    const variants = [];
    if (rv.hls_url) {
      variants.push({
        url: unescapeUrl(rv.hls_url),
        videoUrl: unescapeUrl(rv.hls_url),
        kind: 'video',
        quality: rv.height ? `${rv.height}p` : 'Auto',
        format: 'm3u8',
        thumbnail: fallbackThumb
      });
    }
    if (rv.fallback_url) {
      variants.push({
        url: unescapeUrl(rv.fallback_url),
        videoUrl: unescapeUrl(rv.fallback_url),
        kind: 'video',
        quality: rv.height ? `${rv.height}p` : 'Auto',
        format: 'mp4',
        thumbnail: fallbackThumb
      });
    }
    if (variants.length) {
      return normalizeSocialLibraryItem({
        id: `reddit:${id}`,
        url: permalink,
        title,
        thumbnail: fallbackThumb,
        thumbnails: fallbackThumb ? [fallbackThumb] : [],
        duration: rv.duration ?? '',
        views: d.score ?? '',
        kind: 'video',
        mediaCount: 1,
        mediaVariants: variants
      }, 'reddit', creator);
    }
  }

  if (d.is_gallery && d.media_metadata && typeof d.media_metadata === 'object') {
    const order = Array.isArray(d.gallery_data?.items)
      ? d.gallery_data.items.map(i => i?.media_id).filter(Boolean)
      : Object.keys(d.media_metadata);
    const slides = [];
    for (const mediaId of order) {
      const meta = d.media_metadata[mediaId];
      if (!meta || meta.status === 'failed') continue;
      const src = meta.s?.u || meta.s?.gif || '';
      const cleanUrl = unescapeUrl(src);
      if (!cleanUrl) continue;
      const thumb = unescapeUrl(meta.p?.[0]?.u || cleanUrl);
      slides.push({
        url: cleanUrl,
        videoUrl: cleanUrl,
        kind: 'image',
        quality: 'Photo',
        format: inferImageExt(cleanUrl, meta.m ? String(meta.m).split('/')[1] : ''),
        thumbnail: thumb
      });
    }
    if (slides.length) {
      return normalizeSocialLibraryItem({
        id: `reddit:${id}`,
        url: permalink,
        title,
        thumbnail: slides[0].thumbnail || slides[0].url,
        thumbnails: dedupeStrings(slides.map(s => s.thumbnail || s.url), 4),
        views: d.score ?? '',
        kind: slides.length > 1 ? 'carousel' : 'image',
        mediaCount: slides.length,
        mediaVariants: slides
      }, 'reddit', creator);
    }
  }

  const directUrl = unescapeUrl(d.url_overridden_by_dest || d.url || '');
  if (directUrl && (d.post_hint === 'image' || PROFILE_IMAGE_EXT_RE.test(directUrl))) {
    return normalizeSocialLibraryItem({
      id: `reddit:${id}`,
      url: permalink,
      title,
      thumbnail: fallbackThumb || directUrl,
      thumbnails: dedupeStrings([fallbackThumb, directUrl], 4),
      views: d.score ?? '',
      kind: 'image',
      mediaCount: 1,
      mediaVariants: [{
        url: directUrl,
        videoUrl: directUrl,
        kind: 'image',
        quality: 'Photo',
        format: inferImageExt(directUrl),
        thumbnail: fallbackThumb || directUrl
      }]
    }, 'reddit', creator);
  }
  return null;
}

export async function crawlRedditProfile(url, {fetchJson, onProgress, signal, maxPages = 10} = {}) {
  const target = parseRedditProfileUrl(url);
  if (!target) throw Error('Not a valid Reddit profile or subreddit URL');
  const requestJson = fetchJson || defaultFetchJson(signal);
  const limit = Math.max(1, Math.min(50, Number(maxPages) || 10));
  const baseEndpoint = target.kind === 'subreddit'
    ? `https://www.reddit.com/r/${encodeURIComponent(target.handle)}.json`
    : `https://www.reddit.com/user/${encodeURIComponent(target.handle)}/submitted.json`;

  const items = [];
  const seenIds = new Set();
  let after = '';
  let pagesScanned = 0;

  for (let page = 1; page <= limit; page++) {
    if (signal?.aborted) break;
    const endpoint = `${baseEndpoint}?limit=50&raw_json=1${after ? `&after=${encodeURIComponent(after)}` : ''}`;
    const data = await requestJson(endpoint);
    pagesScanned = page;
    const children = Array.isArray(data?.data?.children) ? data.data.children : [];
    const pageItems = [];
    for (const child of children) {
      const normalized = extractRedditPost(child?.data);
      if (!normalized || seenIds.has(normalized.id)) continue;
      seenIds.add(normalized.id);
      items.push(normalized);
      pageItems.push(normalized);
    }
    const nextAfter = typeof data?.data?.after === 'string' ? data.data.after : '';
    const done = !nextAfter || nextAfter === after || page === limit;
    onProgress?.({page, pagesScanned, totalItems: items.length, items: pageItems, done});
    if (!nextAfter || nextAfter === after) break;
    after = nextAfter;
  }

  return {platform: 'reddit', creator: target.handle, profileUrl: target.url, pagesScanned, items};
}
