// Creator profile crawler, selection view, batch progress, and social profile scanner facade.
// 100% browser-pure ESM, zero chrome.* or implicit DOM globals.
import {httpUrl} from './url.js';
import {videoKey, createDownloadedLookup} from './video-keys.js';
import {
  isRecognizedSiteWatchPage,
  parseProfileUrl,
  resolveAdapter,
  normalizeSocialLibraryItem
} from '../sites/registry.js';
import {crawlBlueskyProfile} from '../sites/bsky/profile.js';
import {crawlRedditProfile} from '../sites/reddit/profile.js';

export {httpUrl, normalizeSocialLibraryItem, crawlBlueskyProfile, crawlRedditProfile};

export const SOCIAL_PROFILE_PLATFORMS = Object.freeze([
  'instagram',
  'facebook',
  'threads',
  'tiktok',
  'reddit',
  'bsky',
  'pinterest',
  'linkedin',
  'x'
]);

export function socialProfilePlatform(url) {
  return parseProfileUrl(url)?.platform || '';
}

export function isSocialProfileUrl(url) {
  return Boolean(parseProfileUrl(url));
}

export function socialProfileHandle(url) {
  return parseProfileUrl(url)?.handle || '';
}

export async function crawlSocialProfile(url, options = {}) {
  const adapter = resolveAdapter(url);
  if (adapter?.crawlProfile) return adapter.crawlProfile(url, options);
  throw Error('Headless profile crawling is only supported for Bluesky and Reddit profiles');
}

export function creatorRoot(value) {
  const url = new URL(value);
  const match = url.pathname.match(/^\/(?:model|models|pornstars?|channels?|users?|profiles?|creators?)\/[^/]+/i);
  return match ? match[0].replace(/\/$/, '') : url.pathname.replace(/\/videos(?:\/.*)?$|\/\d+\/?$/i, '').replace(/\/$/, '');
}

export function cardOwner(link, baseUrl = link.ownerDocument?.baseURI) {
  const known = link.closest('li.videoBox, .pcVideoListItem, .thumb-block, .thumb-list__item, [data-video-id], .videoUList > li, .video-card, .video-item, article');
  if (known) return known;
  let parent = link.parentElement, candidate = link;
  for (let depth = 0; parent && depth < 4; depth++, parent = parent.parentElement) {
    if (parent.matches('body,main,section,ul,ol,nav')) break;
    if (
      parent.querySelector('img,video') &&
      [...parent.querySelectorAll('a[href]')]
        .filter(a => /view_video\.php|\/videos?[./]|\/movies\/|\/moments\//.test(a.getAttribute('href')))
        .every(a => {
          try {
            const one = new URL(a.getAttribute('href'), baseUrl);
            const two = new URL(link.getAttribute('href'), baseUrl);
            return one.pathname === two.pathname && one.searchParams.get('viewkey') === two.searchParams.get('viewkey');
          } catch {
            return false;
          }
        })
    ) {
      candidate = parent;
    } else if (parent.querySelector('img,video')) {
      break;
    }
  }
  return candidate;
}

export function profileVideoElements(doc, baseUrl) {
  const base = new URL(baseUrl), result = [];
  for (const link of doc.querySelectorAll('a[href*="view_video.php"], a[href*="/video"], a[href*="/movies/"], a[href*="/moments/"]')) {
    const url = httpUrl(link.getAttribute('href'), baseUrl);
    if (!url) continue;
    const parsed = new URL(url);
    const matchesWatch = (/view_video\.php/.test(parsed.pathname) && parsed.searchParams.has('viewkey')) ||
      /\/video(?:\.[\w-]+|\d[\w-]*)(?:\/|$)|\/videos?\/(?:[\w-]+\/)*\d[\w-]*(?:\/|$)/i.test(parsed.pathname) ||
      isRecognizedSiteWatchPage(url);
    if (parsed.origin !== base.origin || !matchesWatch) continue;
    const card = cardOwner(link, baseUrl);
    if (!card.closest('.recommended, .recommendations, #recommendedVideos, .related-videos')) {
      result.push({link, card, url, parsed});
    }
  }
  return result;
}

export function parseProfileDocument(doc, baseUrl) {
  const base = new URL(baseUrl);
  const root = creatorRoot(baseUrl);
  const absolute = value => httpUrl(value, baseUrl);
  const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
  const pageText = node => {
    if (!node || node.closest?.('.mediaflow-download-status,.mediaflow-pick-tick')) return '';
    if (!node.querySelector?.('.mediaflow-download-status,.mediaflow-pick-tick')) return node.textContent;
    const walker = doc.createTreeWalker(node, 4);
    let text = '', part;
    while ((part = walker.nextNode())) {
      if (!part.parentElement?.closest('.mediaflow-download-status,.mediaflow-pick-tick')) text += part.textContent;
    }
    return text;
  };
  const imageUrls = img => {
    if (!img) return [];
    const values = ['data-thumb_url', 'data-thumb-url', 'data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-poster', 'src'].map(a => img.getAttribute(a));
    for (const attr of ['data-srcset', 'srcset']) {
      const candidates = (img.getAttribute(attr) || '').split(',').map(s => s.trim().split(/\s+/)[0]).filter(Boolean);
      values.unshift(...candidates.reverse());
    }
    return [...new Set(values.map(absolute).filter(url => url && !/\.(?:mp4|webm)(?:[?#]|$)/i.test(url) && !/(?:blank|spacer|placeholder|transparent)\./i.test(url)))];
  };
  const name = doc.querySelector('h1.profileUserName, .profileUserName, .userContainer .title, .nameSubscribe .username, #profileHeader h1, .profile-title, .channel-title, .profile-header-info h1, h1');
  const avatar = doc.querySelector('.userContainer img, .profile-header img, img.userAvatar, img.channel-avatar, .thumb-block-channel img');
  const videos = new Map();
  for (const {link, card, url, parsed} of profileVideoElements(doc, baseUrl)) {
    const id = parsed.searchParams.get('viewkey') || parsed.pathname.replace(/\/$/, '');
    const img = card.querySelector('img') || link.querySelector('img');
    const titleEl = card.querySelector('.title a, a.title, .videoTitle, [data-title]');
    const titleChild = [...(titleEl?.querySelectorAll('h2,h3,span:not(.duration)') || [])].find(node => !node.closest('.mediaflow-download-status,.mediaflow-pick-tick'));
    const titleText = pageText(titleChild) || pageText(titleEl);
    const titleCandidates = [
      titleEl?.getAttribute('title'),
      titleEl?.getAttribute('data-title'),
      titleText,
      ...[...card.querySelectorAll('a[title],a[href]')].map(node => node.getAttribute('title')),
      img?.getAttribute('alt'),
      ...[...card.querySelectorAll('a[href]')].map(pageText),
      link.getAttribute('title'),
      pageText(link)
    ].map(clean);
    const title = titleCandidates.find(value => value && !/^(?:\d+:){1,2}\d+(?:\s+\S+)?$/.test(value) && !/^(?:select|selected|downloaded|not downloaded)$/i.test(value)) || '';
    const thumbnails = imageUrls(img);
    const item = {
      id,
      url,
      title: title || `Video ${id}`,
      thumbnail: thumbnails[0] || '',
      thumbnails,
      duration: clean(card.querySelector('.duration, [data-role="video-duration"]')?.textContent),
      views: clean(card.querySelector('.views')?.textContent)
    };
    const old = videos.get(id);
    if (!old || (!old.thumbnail && item.thumbnail) || old.title.startsWith('Video ')) videos.set(id, item);
  }
  const nextPages = new Set();
  let videosPage = '';
  for (const link of doc.querySelectorAll('a[href], link[rel="next"]')) {
    const url = absolute(link.getAttribute('href'));
    if (!url) continue;
    const parsed = new URL(url);
    if (parsed.origin !== base.origin || creatorRoot(url) !== root) continue;
    parsed.hash = '';
    if (/\/videos\/?$/i.test(parsed.pathname) && !parsed.search && !videosPage) videosPage = parsed.href;
    const inPager = link.closest('.pagination, .pager, .paging, .pagination3, [aria-label*="agination"], .page-list, .pageList');
    const next = /\bnext\b/i.test(link.getAttribute('rel') || '') || /^(?:next|next page|›|»|→)$/i.test(clean(link.textContent)) || /next/i.test(link.getAttribute('aria-label') || '');
    const numbered = /^\d+$/.test(clean(link.textContent));
    const pageURL = [...parsed.searchParams.keys()].some(k => /^(?:page|p|from|offset)$/i.test(k)) || /\/(?:videos\/)?\d+\/?$/.test(parsed.pathname);
    if ((inPager && (next || numbered || pageURL)) || next || (numbered && pageURL)) nextPages.add(parsed.href);
  }
  return {
    profileName: clean(name?.textContent || doc.title?.replace(/ - [^-]+$/, '')),
    profileAvatar: imageUrls(avatar)[0] || '',
    profileUrl: baseUrl,
    videos: [...videos.values()],
    nextPages: [...nextPages],
    videosPage
  };
}

export async function crawlProfile(url, {fetchPage, parsePage, onProgress = async () => {}, signal}) {
  const start = new URL(url);
  if (!/^https?:$/.test(start.protocol)) throw new Error('Enter a valid http or https creator URL');
  start.hash = '';
  const root = creatorRoot(start.href);
  if (!root || root === '/') throw new Error('Enter the creator profile URL, including the creator name');
  if (start.pathname.replace(/\/$/, '') !== root) start.pathname = start.pathname.replace(/\/(?:page\/)?\d+\/?$/, '');
  for (const key of ['page', 'p', 'from', 'offset']) start.searchParams.delete(key);
  const pending = [start.href], visited = new Set(), videos = new Map();
  let profileName = '', profileAvatar = '', pagesScanned = 0;
  while (pending.length) {
    signal?.throwIfAborted();
    const pageUrl = pending.shift();
    if (visited.has(pageUrl)) continue;
    visited.add(pageUrl);
    const parsed = await parsePage(await fetchPage(pageUrl), pageUrl);
    signal?.throwIfAborted();
    profileName ||= parsed.profileName;
    profileAvatar ||= parsed.profileAvatar;
    if (!pagesScanned && parsed.videosPage && parsed.videosPage !== pageUrl && !visited.has(parsed.videosPage)) {
      pending.unshift(parsed.videosPage);
      continue;
    }
    pagesScanned++;
    for (const video of parsed.videos) {
      const old = videos.get(video.id);
      if (!old) videos.set(video.id, video);
      else videos.set(video.id, {...old, thumbnail: old.thumbnail || video.thumbnail, thumbnails: [...new Set([...(old.thumbnails || []), ...(video.thumbnails || [])])]});
    }
    for (const next of parsed.nextPages || []) {
      const candidate = new URL(next, pageUrl);
      candidate.hash = '';
      for (const key of ['page', 'p']) if (candidate.searchParams.get(key) === '1') candidate.searchParams.delete(key);
      if (candidate.origin === start.origin && creatorRoot(candidate.href) === root && !visited.has(candidate.href) && !pending.includes(candidate.href)) {
        pending.push(candidate.href);
      }
    }
    await onProgress({profileName, profileAvatar, profileUrl: start.href, videos: [...videos.values()], pagesScanned, currentPage: pageUrl, remainingPages: pending.length});
  }
  return {profileName, profileAvatar, profileUrl: start.href, videos: [...videos.values()], pagesScanned};
}

export function selectionView(videos, selection, history = []) {
  const keys = videos.map(video => videoKey(video.url));
  const start = selection?.mode === 'range' ? keys.indexOf(selection.start) : -1;
  const end = selection?.mode === 'range' ? keys.indexOf(selection.end) : -1;
  const complete = selection?.mode !== 'range' || (start >= 0 && end >= 0);
  const excluded = new Set(selection?.excludedKeys || []);
  const wanted = selection?.mode === 'range'
    ? new Set(complete ? keys.slice(Math.min(start, end), Math.max(start, end) + 1) : [selection.start].filter(Boolean))
    : selection?.mode === 'manual' ? new Set(selection.keys) : new Set(keys.filter(key => !excluded.has(key)));
  const downloaded = createDownloadedLookup(history);
  const selected = [], selectedKeys = new Set();
  videos.forEach((video, index) => {
    const key = keys[index];
    if (wanted.has(key) && !downloaded(video.url, video.videoUrl, key)) {
      selected.push(video);
      selectedKeys.add(key);
    }
  });
  return {videos: selected, keys: selectedKeys, start, end, complete};
}

export function changeSelection(previous, action, videos, history = []) {
  if (action.type === 'range') return {mode: 'range', start: '', end: ''};
  if (action.type === 'new') return {mode: 'new'};
  if (action.type === 'clear') return {mode: 'manual', keys: []};
  if (!action.key) throw Error('Choose a video');
  if (action.type === 'pick' && previous?.mode === 'range' && !previous.end) {
    return {...previous, start: previous.start || action.key, end: previous.start ? action.key : ''};
  }
  if (action.type !== 'pick' && action.type !== 'toggle') throw Error('Unknown video selection action');
  if (!previous || previous.mode === 'new') {
    const excluded = new Set(previous?.excludedKeys || []);
    if (excluded.has(action.key)) excluded.delete(action.key);
    else excluded.add(action.key);
    return {mode: 'new', excludedKeys: [...excluded]};
  }
  const keys = previous?.mode === 'manual' ? new Set(previous.keys) : selectionView(videos, previous, history).keys;
  if (keys.has(action.key)) keys.delete(action.key);
  else keys.add(action.key);
  return {mode: 'manual', keys: [...keys]};
}

export function rangeHint(selection, view) {
  if (selection?.mode !== 'range') return 'Click videos to pick individually, or use Pick range.';
  if (!selection.start) return 'Step 1 of 2: Click the first video in your range.';
  if (!selection.end) return 'Step 2 of 2: Click the last video (you can change pages first).';
  if (!view.complete) return 'Finding both range endpoints in the creator scan…';
  return `Range #${Math.min(view.start, view.end) + 1}–${Math.max(view.start, view.end) + 1} · ${view.videos.length} undownloaded selected`;
}

export function batchProgress(batch, tasks = [], records = []) {
  if (!batch?.id) return null;
  const own = tasks.filter(task => task.batchId === batch.id);
  const ids = new Set(own.map(task => task.id));
  const completed = records.filter(record => record.batchId === batch.id && !ids.has(record.id)).length;
  const counts = {remaining: Math.max(0, (batch.total || 0) - (batch.processed || 0)), waiting: 0, active: 0, paused: 0, completed, failed: 0};
  for (const task of own) {
    if (task.status === 'queued') counts.waiting++;
    else if (task.status === 'downloading' || task.status === 'retrying') counts.active++;
    else if (task.status === 'paused') counts.paused++;
    else if (task.status === 'error') counts.failed++;
  }
  const finished = batch.status === 'complete' && !counts.remaining && !counts.waiting && !counts.active && !counts.paused && !counts.failed && !(batch.failed || 0) && completed + (batch.skipped || 0) >= (batch.total || 0);
  const label = batch.status === 'cancelled'
    ? 'Batch cancelled'
    : batch.status === 'cancelling'
      ? 'Cancelling batch'
      : batch.batchPaused
        ? 'Batch paused'
        : finished
          ? 'All downloads completed'
          : batch.status === 'complete'
            ? (batch.failed || batch.skipped ? 'Finished adding videos' : 'All videos queued')
            : batch.status === 'error'
              ? 'Batch interrupted'
              : batch.waitingForQueue
                ? 'Waiting for queue space'
                : 'Adding videos';
  const details = `${counts.remaining} not added · ${counts.waiting} waiting · ${counts.active} active · ${counts.paused} paused · ${counts.completed} completed · ${counts.failed} failed`;
  return {
    counts,
    finished,
    label,
    text: `${label} · ${details}${batch.skipped ? ' · ' + batch.skipped + ' skipped' : ''}${batch.failed ? ' · ' + batch.failed + ' could not be added' : ''}${batch.error ? ' · ' + batch.error : ''}`
  };
}
