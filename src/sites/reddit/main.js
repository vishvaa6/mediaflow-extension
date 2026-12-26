// Reddit document_start MAIN-world observer (self-contained when bundled via esbuild).
import {matchesDomain} from '../../core/url.js';
import {
  installSocialMainObserver,
  validateSocialMediaUrl,
  validateSocialThumbnailUrl,
  socialQualityFromDimensions,
  cleanSocialText
} from '../_engines/social-base.js';

installSocialMainObserver({
  site: 'reddit',
  matchHost: h => matchesDomain(h, 'reddit.com') || h === 'redd.it' || h === 'www.redd.it',
  isApiUrl: url => {
    const h = url.hostname.toLowerCase();
    return matchesDomain(h, 'reddit.com') && (/(?:^\/(?:svc\/shreddit\/|api\/|comments\/)|\.json$)/i.test(url.pathname) || h.startsWith('gql'));
  },
  captureNode(obj, {upsertRecord}) {
    let id = String(obj.id || '').toLowerCase();
    if (!/^[a-z0-9]{4,12}$/.test(id)) {
      const m = String(obj.name || '').match(/^t3_([a-z0-9]{4,12})$/i);
      if (m) id = m[1].toLowerCase();
    }
    if (!/^[a-z0-9]{4,12}$/.test(id)) return false;
    const variants = [];
    const addPackaged = pkg => {
      const perms = pkg?.playbackMp4s?.permutations;
      if (!Array.isArray(perms)) return;
      for (const perm of perms.slice(0, 16)) {
        const videoUrl = validateSocialMediaUrl(perm?.source?.url, 'reddit');
        if (videoUrl) variants.push({videoUrl, quality: socialQualityFromDimensions(perm.source.dimensions?.width, perm.source.dimensions?.height, videoUrl), format: 'mp4'});
      }
    };
    if (obj.packaged_media_json) {
      let pkg = obj.packaged_media_json;
      if (typeof pkg === 'string') { try { pkg = JSON.parse(pkg); } catch { pkg = null; } }
      addPackaged(pkg);
    }
    if (obj.playbackMp4s) addPackaged(obj);
    for (const rv of [obj.secure_media?.reddit_video, obj.media?.reddit_video, obj.preview?.reddit_video_preview]) {
      if (!rv || typeof rv !== 'object') continue;
      const hls = validateSocialMediaUrl(String(rv.hls_url || '').replace(/&amp;/gi, '&'), 'reddit');
      if (hls) variants.push({videoUrl: hls, quality: 'Auto', format: 'm3u8'});
      const fb = validateSocialMediaUrl(String(rv.fallback_url || '').replace(/&amp;/gi, '&'), 'reddit');
      if (fb) variants.push({videoUrl: fb, quality: socialQualityFromDimensions(rv.width, rv.height, fb), format: 'mp4'});
    }
    if (!variants.length) return false;
    const thumbnail = validateSocialThumbnailUrl(obj.preview?.images?.[0]?.source?.url || (typeof obj.thumbnail === 'string' ? obj.thumbnail : ''), 'reddit');
    return upsertRecord(`reddit:${id}`, {
      id,
      code: id,
      pageUrl: `https://www.reddit.com/comments/${id}/`,
      index: 1,
      title: cleanSocialText(obj.title || '', 300),
      thumbnail,
      variants
    });
  }
});
