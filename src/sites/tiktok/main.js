// TikTok document_start MAIN-world observer (self-contained when bundled via esbuild).
import {matchesDomain} from '../../core/url.js';
import {
  installSocialMainObserver,
  validateSocialThumbnailUrl,
  normalizeStoryImageFormat,
  socialFormatFromUrl,
  socialQualityFromDimensions,
  cleanSocialText
} from '../_engines/social-base.js';
import {firstTikTokMediaUrl, firstTikTokImageUrl} from './index.js';

installSocialMainObserver({
  site: 'tiktok',
  matchHost: h => matchesDomain(h, 'tiktok.com'),
  isApiUrl: url => matchesDomain(url.hostname.toLowerCase(), 'tiktok.com') && /^\/(?:api|aweme|node\/share|webapp)\//i.test(url.pathname),
  captureNode(obj, {upsertRecord}) {
    const id = String(obj.id || obj.aweme_id || obj.itemId || '');
    if (!/^\d{5,25}$/.test(id)) return false;
    const isStory = Boolean(
      obj.isStory || obj.is_story || obj.story_ttl || Number(obj.aweme_type) === 40 || Number(obj.awemeType) === 40
    );
    const video = obj.video && typeof obj.video === 'object' ? obj.video : null;
    if (!video && !isStory) return false;

    const variants = [];
    if (video) {
      const baseQ = socialQualityFromDimensions(video.width, video.height, video.ratio);
      const bitrates = Array.isArray(video.bitrateInfo) ? video.bitrateInfo : Array.isArray(video.bit_rate) ? video.bit_rate : [];
      for (const entry of bitrates.slice(0, 16)) {
        const playAddr = entry?.PlayAddr || entry?.play_addr;
        const videoUrl = firstTikTokMediaUrl(playAddr);
        if (!videoUrl) continue;
        const q = socialQualityFromDimensions(playAddr?.Width || playAddr?.width || video.width, playAddr?.Height || playAddr?.height || video.height, entry?.GearName || entry?.gear_name);
        variants.push({videoUrl, quality: q !== 'Auto' ? q : baseQ, format: socialFormatFromUrl(videoUrl)});
      }
      for (const field of [video.playAddr, video.play_addr, video.PlayAddrStruct, video.play_addr_struct, video.downloadAddr, video.download_addr, video.PlayAddrHls, video.play_addr_hls, video.hls_url]) {
        const videoUrl = firstTikTokMediaUrl(field);
        if (videoUrl) {
          const hint = field === video.PlayAddrHls || field === video.play_addr_hls || field === video.hls_url ? 'm3u8' : '';
          variants.push({videoUrl, quality: baseQ, format: socialFormatFromUrl(videoUrl, hint)});
        }
      }
    }

    let mediaKind = 'video';
    if (!variants.length && isStory) {
      const images = Array.isArray(obj.imagePost?.images)
        ? obj.imagePost.images
        : Array.isArray(obj.image_post_info?.images)
          ? obj.image_post_info.images
          : [];
      for (const img of images.slice(0, 16)) {
        if (!img || typeof img !== 'object') continue;
        const imgUrl =
          firstTikTokImageUrl(img.imageURL) ||
          firstTikTokImageUrl(img.display_image) ||
          firstTikTokImageUrl(img.owner_watermark_image) ||
          firstTikTokImageUrl(img.url_list);
        if (!imgUrl) continue;
        const q = socialQualityFromDimensions(img.imageWidth || img.width, img.imageHeight || img.height);
        variants.push({videoUrl: imgUrl, quality: q !== 'Auto' ? q : 'Photo', format: normalizeStoryImageFormat('', imgUrl), mediaKind: 'image'});
      }
      if (variants.length) mediaKind = 'image';
    }
    if (!variants.length) return false;

    const author = String(obj.author?.uniqueId || obj.author?.unique_id || (typeof obj.author === 'string' ? obj.author : '') || '').replace(/[^A-Za-z0-9._-]/g, '');
    const pageUrl = isStory
      ? (author ? `https://www.tiktok.com/@${author}/story/${id}` : `https://www.tiktok.com/story/${id}`)
      : (author ? `https://www.tiktok.com/@${author}/video/${id}` : `https://www.tiktok.com/v/${id}`);
    const thumbnail = mediaKind === 'image'
      ? variants[0].videoUrl
      : validateSocialThumbnailUrl(
        (typeof video?.originCover === 'string' ? video.originCover : video?.originCover?.url_list?.[0]) ||
        (typeof video?.cover === 'string' ? video.cover : video?.cover?.url_list?.[0]) ||
        '',
        'tiktok'
      );
    return upsertRecord(`tiktok:${id}`, {
      id,
      code: id,
      pageUrl,
      index: 1,
      title: cleanSocialText(obj.desc || obj.title || '', 300),
      thumbnail,
      variants,
      ...(isStory ? {kind: 'story', mediaKind, user: author} : {})
    });
  }
});
