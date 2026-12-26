// Facebook document_start MAIN-world observer (self-contained when bundled via esbuild).
import {matchesDomain} from '../../core/url.js';
import {
  installSocialMainObserver,
  validateSocialMediaUrl,
  validateSocialThumbnailUrl,
  socialFormatFromUrl,
  socialQualityFromDimensions,
  cleanSocialText,
  extractMuxedDashVariants
} from '../_engines/social-base.js';
import {collectFacebookAttachmentMedia, pickHighestResFacebookPhoto} from './index.js';

function currentFbStoryBucket() {
  try {
    const m = String(location.pathname || '').match(/^\/stories\/([A-Za-z0-9._~=%+-]{2,160})(?:\/|$)/);
    if (m && m[1].toLowerCase() !== 'create') return m[1];
  } catch {}
  return '';
}

function collectFbVariants(node, out, depth = 0, seen = new WeakSet()) {
  if (!node || typeof node !== 'object' || depth > 6 || seen.has(node)) return;
  seen.add(node);
  const w = Number(node.original_width || node.width) || 0;
  const h = Number(node.original_height || node.height) || 0;
  const hdQ = h >= 720 ? socialQualityFromDimensions(w, h) : 720;
  const sdQ = h > 0 && h < 720 ? socialQualityFromDimensions(w, h) : 360;
  for (const [field, q, fmt] of [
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
    const videoUrl = validateSocialMediaUrl(node[field], 'facebook');
    if (videoUrl) out.push({videoUrl, quality: q, format: socialFormatFromUrl(videoUrl, fmt)});
  }
  if (Array.isArray(node.progressive_urls)) {
    for (const entry of node.progressive_urls.slice(0, 16)) {
      const videoUrl = validateSocialMediaUrl(entry?.progressive_url || entry?.url, 'facebook');
      if (!videoUrl) continue;
      const meta = entry.metadata || {};
      out.push({videoUrl, quality: socialQualityFromDimensions(meta.width, meta.height, meta.quality || entry.quality), format: 'mp4'});
    }
  }
  if (Array.isArray(node.dash_manifests)) {
    for (const entry of node.dash_manifests.slice(0, 8)) {
      if (typeof entry?.manifest_xml === 'string') {
        for (const variant of extractMuxedDashVariants(entry.manifest_xml, 'facebook')) out.push(variant);
      }
    }
  }
  for (const dash of [node.dash_manifest, node.dash_manifest_xml_string, node.video_dash_manifest]) {
    if (typeof dash === 'string') {
      for (const variant of extractMuxedDashVariants(dash, 'facebook')) out.push(variant);
    }
  }
  const parentId = String(node.video_id || node.videoId || node.playable_id || node.id || '');
  for (const k of ['videoDeliveryLegacyFields', 'videoDeliveryResponseFragment', 'videoDeliveryResponseResult', 'playable_video', 'video_data', 'short_form_video_context', 'video_grid_renderer']) {
    const child = node[k];
    if (!child || typeof child !== 'object') continue;
    if (k !== 'playable_video' && !currentFbStoryBucket()) {
      const childId = String(child.id || child.video_id || '');
      if (childId && parentId && /^\d{4,25}$/.test(childId) && /^\d{4,25}$/.test(parentId) && childId !== parentId) continue;
    }
    collectFbVariants(child, out, depth + 1, seen);
  }
}

function captureFacebookStoryCard(card, upsertRecord, {bucketId = '', user = '', slideIndex = 0, slideCount = 0} = {}) {
  if (!card || typeof card !== 'object') return false;
  const rawId = String(card.id || card.story_card_id || '');
  if (!/^[A-Za-z0-9_=%+-]{4,160}$/.test(rawId)) return false;
  const mediaNodes = collectFacebookAttachmentMedia(card);
  const variants = [];
  collectFbVariants(card, variants);
  for (const m of mediaNodes) collectFbVariants(m, variants);
  let mediaKind = 'video';
  if (!variants.length) {
    const photo = pickHighestResFacebookPhoto([card, ...mediaNodes]);
    if (!photo) return false;
    variants.push({videoUrl: photo.url, quality: photo.quality, format: photo.format, mediaKind: 'image'});
    mediaKind = 'image';
  }
  let resolvedBucket = bucketId;
  if (!resolvedBucket) {
    for (const field of [card.permalink_url, card.url]) {
      if (typeof field !== 'string') continue;
      const m = field.match(/\/stories\/([A-Za-z0-9._~=%+-]{2,160})\/[A-Za-z0-9_=%+-]{4,160}/);
      if (m && m[1].toLowerCase() !== 'create') { resolvedBucket = m[1]; break; }
    }
  }
  if (!resolvedBucket) resolvedBucket = currentFbStoryBucket();
  const resolvedUser = cleanSocialText(user || card.story_bucket_owner?.name || card.owner?.name || card.actors?.[0]?.name || '', 128);
  const title = cleanSocialText(
    card.title?.text ||
    (typeof card.title === 'string' ? card.title : '') ||
    card.message?.text ||
    card.accessibility_caption ||
    mediaNodes.find(m => m?.title?.text || m?.accessibility_caption)?.title?.text ||
    mediaNodes.find(m => m?.accessibility_caption)?.accessibility_caption ||
    (resolvedUser ? `${resolvedUser} story` : 'Facebook Story'),
    300
  );
  const thumbnail = mediaKind === 'image'
    ? variants[0].videoUrl
    : validateSocialThumbnailUrl(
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
      '',
      'facebook'
    );
  const pageUrl = resolvedBucket
    ? `https://www.facebook.com/stories/${resolvedBucket}/${rawId}/`
    : `https://www.facebook.com/stories/${rawId}/`;
  return upsertRecord(`facebook:story:${rawId}`, {
    id: rawId,
    code: rawId,
    pageUrl,
    index: 1,
    kind: 'story',
    mediaKind,
    bucketId: resolvedBucket,
    user: resolvedUser,
    slideIndex,
    slideCount,
    title,
    thumbnail,
    variants
  });
}

installSocialMainObserver({
  site: 'facebook',
  matchHost: h => matchesDomain(h, 'facebook.com') || h === 'fb.watch' || h === 'www.fb.watch',
  isApiUrl: url => matchesDomain(url.hostname.toLowerCase(), 'facebook.com') && /^\/(?:api\/graphql|graphql|ajax\/|watch\/|video\/|stories\/)/i.test(url.pathname),
  captureNode(obj, {upsertRecord, state}) {
    let changed = false;
    const unified = obj.unified_stories;
    const cards = Array.isArray(unified?.edges)
      ? unified.edges.map(e => e?.node).filter(Boolean)
      : Array.isArray(unified?.nodes)
        ? unified.nodes.filter(Boolean)
        : null;
    if (cards && cards.length) {
      const rawBucketId = String(obj.id || obj.bucket_id || '');
      const ownerId = String(obj.story_bucket_owner?.id || obj.owner?.id || '');
      const activeBucket = currentFbStoryBucket();
      const bucketId = (activeBucket && (activeBucket === rawBucketId || activeBucket === ownerId))
        ? activeBucket
        : (rawBucketId || ownerId);
      const user = String(obj.story_bucket_owner?.name || obj.story_bucket_owner?.short_name || obj.owner?.name || '');
      const list = cards.slice(0, 64);
      for (let i = 0; i < list.length; i++) {
        const card = list[i];
        if (!card || typeof card !== 'object') continue;
        if (captureFacebookStoryCard(card, upsertRecord, {bucketId, user, slideIndex: i + 1, slideCount: list.length})) {
          changed = true;
        }
        state.capturedItems.add(card);
      }
      state.capturedItems.add(obj);
      if (obj.story_bucket_owner && typeof obj.story_bucket_owner === 'object') state.capturedItems.add(obj.story_bucket_owner);
      if (obj.owner && typeof obj.owner === 'object') state.capturedItems.add(obj.owner);
      return changed;
    }

    const rawStoryId = String(obj.id || obj.story_card_id || '');
    const isBucketOrOwner = Boolean(obj.unified_stories || obj.story_bucket_owner || obj.__typename === 'User' || obj.__typename === 'Page');
    if (!isBucketOrOwner && !state.capturedItems.has(obj) && /^[A-Za-z0-9_=%+-]{4,160}$/.test(rawStoryId)) {
      const storyUrlStr = String(obj.permalink_url || obj.url || '');
      const hasCardStoryUrl = /\/stories\/[A-Za-z0-9._~=%+-]{2,160}\/[A-Za-z0-9_=%+-]{4,160}(?:\/|$|[?#])/i.test(storyUrlStr);
      const explicitStoryCard = Boolean(
        obj.story_card_info || obj.story_card_seen_state || obj.story_default_background || obj.story_overlays || obj.is_story_card || hasCardStoryUrl
      );
      const onStoryPageCard = Boolean(currentFbStoryBucket() && Array.isArray(obj.attachments) && /[A-Za-z]/.test(rawStoryId));
      if (explicitStoryCard || onStoryPageCard) {
        if (captureFacebookStoryCard(obj, upsertRecord)) changed = true;
        state.capturedItems.add(obj);
      }
    }

    const id = String(obj.video_id || obj.videoId || obj.playable_id || obj.id || '');
    if (!/^\d{4,25}$/.test(id)) return changed;
    const variants = [];
    collectFbVariants(obj, variants);
    if (!variants.length) return changed;
    const title = cleanSocialText(obj.title?.text || (typeof obj.title === 'string' ? obj.title : '') || obj.name || obj.message?.text || obj.savable_description?.text || '', 300);
    const thumbnail = validateSocialThumbnailUrl(
      obj.preferred_thumbnail?.image?.uri ||
      obj.thumbnailImage?.uri ||
      obj.poster_image?.uri ||
      obj.preview_image?.uri ||
      obj.thumbnail_url ||
      '',
      'facebook'
    );
    const isReel = Boolean(obj.is_reel || /\/reel\//i.test(String(obj.permalink_url || obj.url || '')));
    const pageUrl = isReel ? `https://www.facebook.com/reel/${id}` : `https://www.facebook.com/watch/?v=${id}`;
    if (upsertRecord(`facebook:${id}`, {id, code: id, pageUrl, index: 1, title, thumbnail, variants})) changed = true;
    return changed;
  }
});
