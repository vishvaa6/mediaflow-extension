// Pinterest document_start MAIN-world observer (self-contained when bundled via esbuild).
import {
  PINTEREST_HOST_RE,
  installSocialMainObserver,
  validateSocialMediaUrl,
  validateSocialThumbnailUrl,
  socialFormatFromUrl,
  socialQualityFromDimensions,
  cleanSocialText
} from '../_engines/social-base.js';

installSocialMainObserver({
  site: 'pinterest',
  matchHost: h => PINTEREST_HOST_RE.test(h) || h === 'pin.it' || h === 'www.pin.it',
  isApiUrl: url => PINTEREST_HOST_RE.test(url.hostname.toLowerCase()) && /^\/(?:resource\/|_\/graphql|graphql)/i.test(url.pathname),
  captureNode(obj, {upsertRecord}) {
    const id = String(obj.id || obj.entityId || obj.pin_id || '');
    if (!/^\d{5,30}$/.test(id)) return false;
    const variants = [];
    let thumb = validateSocialThumbnailUrl(obj.images?.orig?.url || obj.images?.['736x']?.url || obj.image_large_url || '', 'pinterest');
    const addVideoList = vl => {
      if (!vl || typeof vl !== 'object') return;
      for (const [k, entry] of Object.entries(vl)) {
        const videoUrl = validateSocialMediaUrl(entry?.url, 'pinterest');
        if (!videoUrl) continue;
        if (!thumb && entry.thumbnail) thumb = validateSocialThumbnailUrl(entry.thumbnail, 'pinterest');
        variants.push({videoUrl, quality: socialQualityFromDimensions(entry.width, entry.height, k), format: socialFormatFromUrl(videoUrl, /hls/i.test(k) ? 'm3u8' : '')});
      }
    };
    addVideoList(obj.videos?.video_list);
    addVideoList(obj.video_list);
    if (Array.isArray(obj.story_pin_data?.pages)) {
      for (const page of obj.story_pin_data.pages.slice(0, 20)) {
        for (const block of Array.isArray(page?.blocks) ? page.blocks.slice(0, 10) : []) {
          addVideoList(block?.video?.video_list);
        }
      }
    }
    if (!variants.length) return false;
    const title = cleanSocialText(obj.grid_title || obj.title || obj.closeup_unified_title || obj.description || '', 300);
    return upsertRecord(`pinterest:${id}`, {
      id,
      code: id,
      pageUrl: `https://www.pinterest.com/pin/${id}/`,
      index: 1,
      title,
      thumbnail: thumb,
      variants
    });
  }
});
