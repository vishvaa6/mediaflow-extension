// Instagram document_start MAIN-world observer (self-contained when bundled via esbuild).
import {matchesDomain} from '../../core/url.js';
import {
  installSocialMainObserver,
  cleanSocialText,
  extractPolarisVariants,
  extractPolarisThumb,
  pickHighestResPolarisImage
} from '../_engines/social-base.js';

function captureInstagramStoryItem(item, upsertRecord, {highlightId = '', containerUser = '', containerTitle = '', slideIndex = 0, slideCount = 0} = {}) {
  if (!item || typeof item !== 'object') return false;
  const pk = String(item.pk || item.id || '').split('_')[0];
  if (!/^\d{5,30}$/.test(pk)) return false;
  let variants = extractPolarisVariants(item, 'instagram');
  let mediaKind = 'video';
  if (!variants.length) {
    const photo = pickHighestResPolarisImage(item, 'instagram');
    if (!photo) return false;
    variants = [{videoUrl: photo.url, quality: photo.quality, format: photo.format, mediaKind: 'image'}];
    mediaKind = 'image';
  }
  const user = String(containerUser || item.user?.username || item.owner?.username || '').replace(/[^A-Za-z0-9._-]/g, '');
  const pageUrl = highlightId
    ? `https://www.instagram.com/stories/highlights/${highlightId}/${pk}/`
    : `https://www.instagram.com/stories/${user || 'story'}/${pk}/`;
  const thumbnail = mediaKind === 'image' ? variants[0].videoUrl : extractPolarisThumb(item, 'instagram');
  return upsertRecord(`instagram:story:${pk}`, {
    id: pk,
    code: pk,
    pageUrl,
    index: 1,
    kind: 'story',
    mediaKind,
    bucketId: highlightId,
    user,
    slideIndex,
    slideCount,
    title: cleanSocialText(item.caption?.text || item.accessibility_caption || containerTitle || (user ? `${user} story` : 'Story'), 300),
    thumbnail,
    variants
  });
}

installSocialMainObserver({
  site: 'instagram',
  matchHost: h => matchesDomain(h, 'instagram.com'),
  isApiUrl: url => matchesDomain(url.hostname.toLowerCase(), 'instagram.com') && /^\/(?:graphql|api\/v1\/|api\/graphql|ajax\/)/i.test(url.pathname),
  captureNode(obj, {upsertRecord, state}) {
    let changed = false;
    if (Array.isArray(obj.items) && obj.items.length) {
      const highlightMatch = String(obj.id || '').match(/^highlight:(\d+)$/i);
      const isHighlight = Boolean(highlightMatch || obj.reel_type === 'highlight_reel');
      const highlightId = highlightMatch
        ? highlightMatch[1]
        : (isHighlight && /^\d+$/.test(String(obj.id || '')) ? String(obj.id) : '');
      const isExplicitStoryContainer = Boolean(
        isHighlight ||
        obj.reel_type ||
        obj.latest_reel_media ||
        obj.cover_media ||
        obj.seen != null ||
        obj.expiring_at != null ||
        obj.can_reply != null ||
        obj.has_besties_media != null ||
        obj.muted != null ||
        obj.story_cta != null ||
        /^reel:/i.test(String(obj.id || '')) ||
        obj.__typename === 'XDTReelDict' ||
        obj.__typename === 'XDTReelsMedia' ||
        obj.items.some(it => it && typeof it === 'object' && it.product_type === 'story')
      );
      const containerUser = String(obj.user?.username || obj.owner?.username || '').replace(/[^A-Za-z0-9._-]/g, '');
      const hasUserHeader = Boolean(containerUser || obj.user?.pk || obj.owner?.pk);
      if (isExplicitStoryContainer || hasUserHeader) {
        const containerTitle = typeof obj.title === 'string' ? obj.title : '';
        const list = obj.items.slice(0, 64);
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          if (!item || typeof item !== 'object') continue;
          if (item.product_type === 'feed' || item.product_type === 'clips' || item.product_type === 'carousel_container') continue;
          const looksLikeStoryItem = isExplicitStoryContainer || item.product_type === 'story' || item.expiring_at != null || (!item.code && !item.shortcode);
          if (!looksLikeStoryItem) continue;
          if (captureInstagramStoryItem(item, upsertRecord, {highlightId, containerUser, containerTitle, slideIndex: i + 1, slideCount: list.length})) {
            changed = true;
          }
          state.capturedItems.add(item);
        }
      }
    }

    if (!state.capturedItems.has(obj) && (obj.product_type === 'story' || (obj.expiring_at != null && !obj.code && !obj.shortcode))) {
      if (captureInstagramStoryItem(obj, upsertRecord)) changed = true;
      return changed;
    }

    const code = String(obj.code || obj.shortcode || '');
    if (!code || !/^[A-Za-z0-9_-]{5,64}$/.test(code)) return changed;
    const caption = cleanSocialText(
      obj.caption?.text ||
      obj.edge_media_to_caption?.edges?.[0]?.node?.text ||
      obj.text_post_app_info?.text ||
      obj.text ||
      obj.title ||
      '',
      300
    );
    const carousel = Array.isArray(obj.carousel_media)
      ? obj.carousel_media
      : Array.isArray(obj.edge_sidecar_to_children?.edges)
        ? obj.edge_sidecar_to_children.edges.map(e => e?.node).filter(Boolean)
        : null;

    const buildUrl = idx => {
      const isReel = obj.product_type === 'clips' || obj.media_type === 'REEL' || obj.is_reel;
      const prefix = isReel && idx === 1 ? 'reel' : 'p';
      return `https://www.instagram.com/${prefix}/${code}/${idx > 1 ? `?img_index=${idx}` : ''}`;
    };

    if (carousel && carousel.length) {
      for (let i = 0; i < Math.min(carousel.length, 10); i++) {
        const slide = carousel[i];
        const variants = extractPolarisVariants(slide, 'instagram');
        if (!variants.length) continue;
        const idx = i + 1;
        if (upsertRecord(`instagram:${code}:${idx}`, {
          id: code,
          code,
          pageUrl: buildUrl(idx),
          index: idx,
          title: caption,
          thumbnail: extractPolarisThumb(slide, 'instagram'),
          variants
        })) changed = true;
      }
      return changed;
    }

    const variants = extractPolarisVariants(obj, 'instagram');
    if (variants.length) {
      if (upsertRecord(`instagram:${code}:1`, {
        id: code,
        code,
        pageUrl: buildUrl(1),
        index: 1,
        title: caption,
        thumbnail: extractPolarisThumb(obj, 'instagram'),
        variants
      })) changed = true;
    }
    return changed;
  }
});
