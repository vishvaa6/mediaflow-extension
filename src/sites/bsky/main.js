// Bluesky document_start MAIN-world observer (self-contained when bundled via esbuild).
import {matchesDomain} from '../../core/url.js';
import {
  installSocialMainObserver,
  validateSocialMediaUrl,
  validateSocialThumbnailUrl,
  cleanSocialText
} from '../_engines/social-base.js';

installSocialMainObserver({
  site: 'bsky',
  matchHost: h => matchesDomain(h, 'bsky.app') && h !== 'video.bsky.app',
  isApiUrl: url => /^\/xrpc\/app\.bsky\.(?:feed|unspecced|actor)\./i.test(url.pathname),
  captureNode(obj, {upsertRecord}) {
    if (typeof obj.uri !== 'string') return false;
    const m = obj.uri.match(/^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._~-]+)$/);
    if (!m) return false;
    const embed = obj.embed?.$type === 'app.bsky.embed.video#view'
      ? obj.embed
      : obj.embed?.media?.$type === 'app.bsky.embed.video#view'
        ? obj.embed.media
        : null;
    if (!embed) return false;
    const videoUrl = validateSocialMediaUrl(embed.playlist, 'bsky');
    if (!videoUrl) return false;
    const actor = String(obj.author?.handle || m[1]).toLowerCase();
    const did = m[1].toLowerCase();
    const rkey = m[2];
    const title = cleanSocialText(obj.record?.text || embed.alt || '', 300);
    const thumbnail = validateSocialThumbnailUrl(embed.thumbnail || '', 'bsky');
    const variants = [{videoUrl, quality: 'Auto', format: 'm3u8'}];
    let changed = upsertRecord(`bsky:${actor}:${rkey}`, {
      id: `${actor}:${rkey}`,
      code: rkey,
      pageUrl: `https://bsky.app/profile/${actor}/post/${rkey}`,
      index: 1,
      title,
      thumbnail,
      variants
    });
    if (did !== actor) {
      if (upsertRecord(`bsky:${did}:${rkey}`, {
        id: `${did}:${rkey}`,
        code: rkey,
        pageUrl: `https://bsky.app/profile/${did}/post/${rkey}`,
        index: 1,
        title,
        thumbnail,
        variants
      })) changed = true;
    }
    return changed;
  }
});
