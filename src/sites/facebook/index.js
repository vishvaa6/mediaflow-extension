// Facebook SiteAdapter (Watch, Reels, Videos, Stories, fb.watch, Share links, Profiles).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {matchesDomain, parseHttpUrl, safeDecodeURIComponent} from '../../core/url.js';
import {unescapeHtmlEntities} from '../../core/media-types.js';
import {metaContent} from '../../core/metadata.js';
import {defineSiteAdapter} from '../types.js';
import {
  validateSocialMediaUrl,
  validateSocialImageUrl,
  validateSocialThumbnailUrl,
  normalizeStoryImageFormat,
  socialDefaultHeaders,
  socialQualityFromDimensions,
  buildSocialTitle,
  decodeJsonStringLiteral,
  extractMuxedDashVariants,
  walkSocialPayload,
  extractSocialHtmlBase,
  expandSocialHlsPlaylist
} from '../_engines/social-base.js';

const FB_PROFILE_EXCLUDED = new Set([
  'watch', 'reel', 'reels', 'stories', 'groups', 'marketplace', 'events',
  'photo', 'photo.php', 'photos', 'video.php', 'videos', 'share',
  'permalink.php', 'login', 'recover', 'help', 'settings', 'messages',
  'notifications', 'friends', 'bookmarks', 'pages', 'gaming', 'live',
  'saved', 'memories', 'ads', 'business', 'privacy', 'policies', 'l.php'
]);

export function isFacebookPage(value) {
  const url = parseHttpUrl(value);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  return matchesDomain(host, 'facebook.com') || host === 'fb.watch' || host === 'www.fb.watch';
}

export function parseFacebookPage(value) {
  const url = parseHttpUrl(value);
  if (!url || !isFacebookPage(url.href)) return null;
  const host = url.hostname.toLowerCase();
  const path = url.pathname;

  if (host === 'fb.watch' || host === 'www.fb.watch') {
    const short = path.match(/^\/([A-Za-z0-9_-]{4,64})\/?$/);
    if (!short) return null;
    return {
      site: 'facebook',
      id: short[1],
      code: short[1],
      index: 1,
      kind: 'short',
      pageUrl: `https://fb.watch/${short[1]}/`,
      key: `facebook:watch:${short[1]}`
    };
  }
  const watchParam = url.searchParams.get('v');
  if (/^\/(?:watch(?:\/live)?|video\.php)\/?$/i.test(path) && watchParam && /^\d{4,25}$/.test(watchParam)) {
    return {
      site: 'facebook',
      id: watchParam,
      code: watchParam,
      index: 1,
      kind: 'watch',
      pageUrl: `https://www.facebook.com/watch/?v=${watchParam}`,
      key: `facebook:${watchParam}`
    };
  }
  const reel = path.match(/^\/reels?\/(\d{4,25})\/?$/);
  if (reel) {
    return {
      site: 'facebook',
      id: reel[1],
      code: reel[1],
      index: 1,
      kind: 'reel',
      pageUrl: `https://www.facebook.com/reel/${reel[1]}`,
      key: `facebook:${reel[1]}`
    };
  }
  const video = path.match(/^\/(?:[^/]+\/)?videos\/(?:[^/]+\/)?(\d{4,25})\/?$/);
  if (video) {
    return {
      site: 'facebook',
      id: video[1],
      code: video[1],
      index: 1,
      kind: 'video',
      pageUrl: `https://www.facebook.com/watch/?v=${video[1]}`,
      key: `facebook:${video[1]}`
    };
  }
  const storyCard = path.match(/^\/stories\/([A-Za-z0-9._~=%+-]{2,160})\/([A-Za-z0-9_=%+-]{4,160})\/?$/);
  if (storyCard && storyCard[1].toLowerCase() !== 'create') {
    const decodedBucket = safeDecodeURIComponent(storyCard[1]);
    const decodedCard = safeDecodeURIComponent(storyCard[2]);
    const bucketId = decodedBucket && !decodedBucket.includes('/') ? decodedBucket : storyCard[1];
    const id = decodedCard && !decodedCard.includes('/') ? decodedCard : storyCard[2];
    return {
      site: 'facebook',
      id,
      code: id,
      bucketId,
      index: 1,
      kind: 'story',
      pageUrl: `https://www.facebook.com/stories/${bucketId}/${id}/`,
      key: `facebook:story:${id}`
    };
  }
  const storyBucket = path.match(/^\/stories\/([A-Za-z0-9._~=%+-]{4,160})\/?$/);
  if (storyBucket && storyBucket[1].toLowerCase() !== 'create') {
    const decodedBucket = safeDecodeURIComponent(storyBucket[1]);
    const bucketId = decodedBucket && !decodedBucket.includes('/') ? decodedBucket : storyBucket[1];
    return {
      site: 'facebook',
      id: bucketId,
      code: bucketId,
      bucketId,
      isBucket: true,
      index: 1,
      kind: 'story',
      pageUrl: `https://www.facebook.com/stories/${bucketId}/`,
      key: `facebook:story:bucket:${bucketId}`
    };
  }
  const share = path.match(/^\/share\/(v|r)\/([A-Za-z0-9_-]{4,128})\/?$/);
  if (share) {
    const [, shareKind, id] = share;
    return {
      site: 'facebook',
      id,
      code: id,
      index: 1,
      kind: shareKind === 'r' ? 'reel' : 'video',
      shareKind,
      pageUrl: `https://www.facebook.com/share/${shareKind}/${id}/`,
      key: `facebook:share:${shareKind}:${id}`
    };
  }
  const storyFbid = url.searchParams.get('story_fbid');
  if (storyFbid && /^[A-Za-z0-9_-]{4,128}$/.test(storyFbid)) {
    const ownerId = url.searchParams.get('id');
    const ownerSuffix = ownerId && /^\d+$/.test(ownerId) ? `&id=${ownerId}` : '';
    return {
      site: 'facebook',
      id: storyFbid,
      code: storyFbid,
      index: 1,
      kind: 'post',
      pageUrl: `https://www.facebook.com/permalink.php?story_fbid=${storyFbid}${ownerSuffix}`,
      key: `facebook:${storyFbid}`
    };
  }
  return null;
}

export function parseFacebookProfileUrl(value) {
  const url = parseHttpUrl(value);
  if (!url || !matchesDomain(url.hostname.toLowerCase(), 'facebook.com')) return null;
  if (/^\/profile\.php\/?$/i.test(url.pathname)) {
    const id = url.searchParams.get('id') || '';
    return /^\d{4,25}$/.test(id) ? {platform: 'facebook', handle: id, kind: 'user', url: url.href} : null;
  }
  const match = url.pathname.match(/^\/([A-Za-z0-9._-]{2,80})(?:\/(?:videos|photos|reels))?\/?$/i);
  if (!match || FB_PROFILE_EXCLUDED.has(match[1].toLowerCase())) return null;
  return {platform: 'facebook', handle: match[1], kind: 'user', url: url.href};
}

export function collectFacebookAttachmentMedia(card) {
  const out = [];
  const push = node => { if (node && typeof node === 'object') out.push(node); };
  if (Array.isArray(card.attachments)) {
    for (const att of card.attachments.slice(0, 16)) {
      if (!att || typeof att !== 'object') continue;
      push(att.media);
      push(att.styles?.attachment?.media);
      const subSources = [
        att.subattachments,
        att.subattachments?.nodes,
        Array.isArray(att.subattachments?.edges) ? att.subattachments.edges.map(e => e?.node) : null,
        att.styles?.attachment?.all_subattachments?.nodes
      ];
      for (const list of subSources) {
        if (!Array.isArray(list)) continue;
        for (const sub of list.slice(0, 16)) {
          if (sub && typeof sub === 'object') push(sub.media || sub);
        }
      }
    }
  }
  push(card.media);
  push(card.video);
  return out;
}

export function pickHighestResFacebookPhoto(nodes) {
  const candidates = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    for (const field of ['full_width_image', 'viewer_image', 'photo_image', 'image', 'large_share_image', 'preview_image']) {
      const val = node[field];
      if (!val) continue;
      if (typeof val === 'string') {
        candidates.push({url: val, width: Number(node.original_width || node.width) || 0, height: Number(node.original_height || node.height) || 0});
      } else if (typeof val === 'object') {
        const u = val.uri || val.url;
        if (typeof u === 'string') {
          candidates.push({url: u, width: Number(val.width || node.original_width || node.width) || 0, height: Number(val.height || node.original_height || node.height) || 0});
        }
      }
    }
  }
  let best = null, bestScore = -1;
  for (const cand of candidates) {
    const valid = validateSocialImageUrl(unescapeHtmlEntities(cand.url), 'facebook');
    if (!valid) continue;
    const score = cand.width > 0 && cand.height > 0 ? cand.width * cand.height : Math.max(cand.width, cand.height);
    if (!best || score > bestScore) {
      bestScore = score;
      best = {
        url: valid,
        quality: cand.width > 0 || cand.height > 0 ? socialQualityFromDimensions(cand.width, cand.height) : 'Photo',
        format: normalizeStoryImageFormat('', valid)
      };
    }
  }
  return best;
}

function collectFacebookVideoUrls(node, post, collector, title, thumbnail, depth = 0, seen = new WeakSet(), meta = {}) {
  if (!node || typeof node !== 'object' || depth > 8 || seen.has(node)) return 0;
  seen.add(node);

  let added = 0;
  const common = {
    title,
    thumbnail,
    pageUrl: meta.pageUrl || post.pageUrl,
    bucketId: meta.bucketId || '',
    user: meta.user || '',
    slideIndex: meta.slideIndex || 0,
    slideCount: meta.slideCount || 0
  };
  const w = Number(node.original_width || node.width) || 0;
  const h = Number(node.original_height || node.height) || 0;
  const hdQ = h >= 720 ? socialQualityFromDimensions(w, h) : 720;
  const sdQ = h > 0 && h < 720 ? socialQualityFromDimensions(w, h) : 360;

  for (const [field, quality, format] of [
    ['browser_native_hd_url', hdQ, 'mp4'],
    ['playable_url_quality_hd', hdQ, 'mp4'],
    ['hd_src_no_ratelimit', hdQ, 'mp4'],
    ['hd_src', hdQ, 'mp4'],
    ['browser_native_sd_url', sdQ, 'mp4'],
    ['playable_url', sdQ, 'mp4'],
    ['sd_src_no_ratelimit', sdQ, 'mp4'],
    ['sd_src', sdQ, 'mp4'],
    ['hls_url', 'Auto', 'm3u8'],
    ['hls_playlist_url', 'Auto', 'm3u8']
  ]) {
    if (typeof node[field] === 'string' && node[field]) {
      if (collector.add({videoUrl: unescapeHtmlEntities(node[field]), quality, format, ...common})) added++;
    }
  }

  if (Array.isArray(node.progressive_urls)) {
    for (const entry of node.progressive_urls.slice(0, 16)) {
      const rawUrl = entry?.progressive_url || entry?.url;
      if (typeof rawUrl !== 'string') continue;
      const metaObj = entry.metadata || {};
      const quality = socialQualityFromDimensions(metaObj.width, metaObj.height, metaObj.quality || entry.quality || '');
      if (collector.add({videoUrl: unescapeHtmlEntities(rawUrl), quality, format: 'mp4', ...common})) added++;
    }
  }
  if (Array.isArray(node.dash_manifests)) {
    for (const entry of node.dash_manifests.slice(0, 8)) {
      if (typeof entry?.manifest_xml === 'string') {
        for (const variant of extractMuxedDashVariants(entry.manifest_xml, 'facebook')) {
          if (collector.add({...variant, ...common})) added++;
        }
      }
    }
  }
  for (const dash of [node.dash_manifest, node.dash_manifest_xml_string, node.video_dash_manifest]) {
    if (typeof dash === 'string') {
      for (const variant of extractMuxedDashVariants(dash, 'facebook')) {
        if (collector.add({...variant, ...common})) added++;
      }
    }
  }

  for (const key of ['videoDeliveryLegacyFields', 'videoDeliveryResponseFragment', 'videoDeliveryResponseResult', 'media', 'video', 'playable_video', 'video_data', 'short_form_video_context', 'video_grid_renderer']) {
    const child = node[key];
    if (!child || typeof child !== 'object') continue;
    const childId = String(child.id || child.video_id || '');
    if (post.kind !== 'story' && childId && /^\d{4,25}$/.test(childId) && /^\d{4,25}$/.test(post.id) && childId !== post.id) continue;
    added += collectFacebookVideoUrls(child, post, collector, title, thumbnail, depth + 1, seen, meta);
  }
  return added;
}

function extractFacebookStoryCard(card, post, collector, {bucketId = '', user = '', slideIndex = 0, slideCount = 0} = {}) {
  const cardId = String(card.id || card.story_card_id || post.id || '');
  if (!cardId) return;
  const mediaNodes = collectFacebookAttachmentMedia(card);
  const rawTitle =
    card.title?.text ||
    (typeof card.title === 'string' ? card.title : '') ||
    card.message?.text ||
    card.accessibility_caption ||
    mediaNodes.find(m => m?.title?.text || m?.accessibility_caption)?.title?.text ||
    mediaNodes.find(m => m?.accessibility_caption)?.accessibility_caption ||
    (user ? `${user} story` : 'Story');
  const title = buildSocialTitle('facebook', cardId, rawTitle);
  const thumb =
    card.preferred_thumbnail?.image?.uri ||
    card.thumbnailImage?.uri ||
    card.poster_image?.uri ||
    card.preview_image?.uri ||
    mediaNodes.map(m =>
      m?.preferred_thumbnail?.image?.uri ||
      m?.thumbnailImage?.uri ||
      m?.poster_image?.uri ||
      m?.preview_image?.uri ||
      m?.image?.uri ||
      m?.photo_image?.uri ||
      m?.viewer_image?.uri ||
      m?.full_width_image?.uri ||
      ''
    ).find(Boolean) ||
    '';
  const resolvedBucket = bucketId || post.bucketId || '';
  const pageUrl = resolvedBucket
    ? `https://www.facebook.com/stories/${resolvedBucket}/${cardId}/`
    : `https://www.facebook.com/stories/${cardId}/`;
  const meta = {pageUrl, bucketId: resolvedBucket, user, slideIndex, slideCount};

  let videoCount = collectFacebookVideoUrls(card, post, collector, title, thumb, 0, new WeakSet(), meta);
  for (const media of mediaNodes) {
    videoCount += collectFacebookVideoUrls(media, post, collector, title, thumb, 0, new WeakSet(), meta);
  }
  if (!videoCount) {
    const photo = pickHighestResFacebookPhoto([card, ...mediaNodes]);
    if (photo) {
      collector.add({
        videoUrl: photo.url,
        quality: photo.quality,
        format: photo.format,
        mediaKind: 'image',
        title,
        thumbnail: photo.url,
        pageUrl,
        bucketId: resolvedBucket,
        user,
        slideIndex,
        slideCount
      });
    }
  }
}

function visitFacebookNode(obj, post, collector) {
  if (post.kind === 'story') {
    const unified = obj.unified_stories;
    const cards = Array.isArray(unified?.edges)
      ? unified.edges.map(e => e?.node).filter(Boolean)
      : Array.isArray(unified?.nodes)
        ? unified.nodes.filter(Boolean)
        : null;
    if (cards && cards.length) {
      const rawBucketId = String(obj.id || obj.bucket_id || '');
      const ownerId = String(obj.story_bucket_owner?.id || obj.owner?.id || '');
      const bucketMatches = Boolean(
        post.isBucket && (
          (rawBucketId && (rawBucketId === post.bucketId || rawBucketId === post.id)) ||
          (ownerId && (ownerId === post.bucketId || ownerId === post.id))
        )
      );
      const bucketId = (post.bucketId && (post.bucketId === rawBucketId || post.bucketId === ownerId))
        ? post.bucketId
        : (rawBucketId || ownerId);
      const user = String(obj.story_bucket_owner?.name || obj.story_bucket_owner?.short_name || obj.owner?.name || '').trim();
      const list = cards.slice(0, 64);
      for (let i = 0; i < list.length; i++) {
        const card = list[i];
        if (!card || typeof card !== 'object') continue;
        const cardId = String(card.id || card.story_card_id || '');
        const cardUrlMatch = [card.permalink_url, card.url].some(u => typeof u === 'string' && parseFacebookPage(u)?.key === post.key);
        if (!bucketMatches && cardId !== post.id && !cardUrlMatch) continue;
        extractFacebookStoryCard(card, post, collector, {bucketId, user, slideIndex: i + 1, slideCount: list.length});
      }
      return;
    }
    if (post.isBucket || obj.unified_stories || obj.story_bucket_owner) return;
  }

  const candidates = [obj.id, obj.video_id, obj.videoId, obj.playable_id, obj.story_fbid, obj.legacy_attachment_id, obj.media_id]
    .map(v => (v == null ? '' : String(v)));

  let matched = candidates.some(id => id && id === post.id);
  if (!matched) {
    for (const field of [obj.permalink_url, obj.url, obj.wwwURL, obj.shareable_url]) {
      if (typeof field === 'string' && parseFacebookPage(field)?.key === post.key) {
        matched = true;
        break;
      }
    }
  }
  if (!matched) return;

  if (post.kind === 'story') {
    if (post.isBucket || obj.__typename === 'User' || obj.__typename === 'Page') return;
    const user = String(obj.story_bucket_owner?.name || obj.owner?.name || obj.actors?.[0]?.name || '').trim();
    extractFacebookStoryCard(obj, post, collector, {bucketId: post.bucketId || '', user});
    return;
  }

  const rawTitle =
    obj.title?.text ||
    (typeof obj.title === 'string' ? obj.title : '') ||
    obj.name ||
    obj.message?.text ||
    obj.savable_description?.text ||
    obj.description?.text ||
    '';
  const title = buildSocialTitle('facebook', post.id, rawTitle);
  const thumb =
    obj.preferred_thumbnail?.image?.uri ||
    obj.thumbnailImage?.uri ||
    obj.poster_image?.uri ||
    obj.preview_image?.uri ||
    obj.thumbnail_url ||
    '';
  collectFacebookVideoUrls(obj, post, collector, title, thumb);
}

export function extractFacebookMedia(payload, pageUrl) {
  const post = parseFacebookPage(pageUrl);
  if (!post) return [];
  return walkSocialPayload(payload, post, parseFacebookPage, visitFacebookNode);
}

export function extractFacebookFromHtml(html, pageUrl) {
  return extractSocialHtmlBase(html, pageUrl, parseFacebookPage, extractFacebookMedia, {
    onInlineScript({body, html: fullHtml, post, collector}) {
      if (!body.includes(post.id)) return;
      for (const [field, quality] of [
        ['browser_native_hd_url', 720],
        ['playable_url_quality_hd', 720],
        ['browser_native_sd_url', 360],
        ['playable_url', 360]
      ]) {
        const re = new RegExp(`"${field}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, 'g');
        for (const m of body.matchAll(re)) {
          collector.add({
            videoUrl: decodeJsonStringLiteral(m[1]),
            quality,
            format: 'mp4',
            title: buildSocialTitle('facebook', post.id, metaContent(fullHtml, 'og:title')),
            thumbnail: metaContent(fullHtml, 'og:image')
          });
        }
      }
    }
  });
}

export async function fetchFacebookMedia(pageUrl, fetchText) {
  const post = parseFacebookPage(pageUrl);
  if (!post) throw Error('Open a supported Facebook post containing a video');
  const targetUrl = post.kind === 'short' ? pageUrl : post.pageUrl;
  let text = '';
  try {
    text = await fetchText(targetUrl, {Referer: 'https://www.facebook.com/'});
  } catch {
    throw Error('No downloadable Facebook video is available. Open the post on Facebook, play the video, then refresh video detection.');
  }
  const fromHtml = extractFacebookFromHtml(text, post.pageUrl);
  if (fromHtml.length) return fromHtml;
  const fromJson = extractFacebookMedia(text, post.pageUrl);
  if (fromJson.length) return fromJson;
  throw Error('No downloadable Facebook video is available. Open the post on Facebook, play the video, then refresh video detection.');
}

export const facebookAdapter = defineSiteAdapter({
  id: 'facebook',
  label: 'Facebook',
  tier: 'managed',
  isSocial: true,
  viewportManaged: true,
  skipGenericExtraction: true,
  hosts: ['facebook.com', 'fb.watch'],
  match: isFacebookPage,
  parsePage: parseFacebookPage,
  videoKey: url => parseFacebookPage(url)?.key || '',
  validateMediaUrl: (url, opts) => validateSocialMediaUrl(url, 'facebook', opts),
  validateImageUrl: url => validateSocialImageUrl(url, 'facebook'),
  validateThumbnailUrl: url => validateSocialThumbnailUrl(url, 'facebook'),
  defaultHeaders: () => socialDefaultHeaders('facebook'),
  extractFromPayload: extractFacebookMedia,
  extractFromHtml: extractFacebookFromHtml,
  fetchRemote: (pageUrl, fetchText) => fetchFacebookMedia(pageUrl, fetchText),
  expandPlaylist: (video, fetchText) => expandSocialHlsPlaylist(video, 'facebook', fetchText),
  parseProfileUrl: parseFacebookProfileUrl,
  mainScript: {
    id: 'main-facebook',
    entry: 'facebook/main.js',
    outFile: 'main/facebook.js',
    matches: ['https://*.facebook.com/*', 'https://fb.watch/*'],
    runAt: 'document_start'
  }
});

export default facebookAdapter;
