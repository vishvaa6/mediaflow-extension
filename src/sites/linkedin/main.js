// LinkedIn document_start MAIN-world observer (self-contained when bundled via esbuild).
import {matchesDomain} from '../../core/url.js';
import {
  installSocialMainObserver,
  validateSocialMediaUrl,
  validateSocialThumbnailUrl,
  socialFormatFromUrl,
  socialQualityFromDimensions,
  cleanSocialText
} from '../_engines/social-base.js';

function collectLinkedInNodeVariants(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node.progressiveStreams)) {
    for (const s of node.progressiveStreams.slice(0, 16)) {
      const locs = Array.isArray(s?.streamingLocations) ? s.streamingLocations.map(l => l?.url) : [];
      if (typeof s?.url === 'string') locs.push(s.url);
      const q = socialQualityFromDimensions(s?.width, s?.height, s?.mediaType);
      for (const raw of locs) {
        const videoUrl = validateSocialMediaUrl(raw, 'linkedin');
        if (videoUrl) out.push({videoUrl, quality: q, format: 'mp4'});
      }
    }
  }
  if (Array.isArray(node.adaptiveStreams)) {
    for (const s of node.adaptiveStreams.slice(0, 8)) {
      if (s?.protocol && !/^hls$/i.test(String(s.protocol))) continue;
      for (const pl of Array.isArray(s?.masterPlaylists) ? s.masterPlaylists : []) {
        const videoUrl = validateSocialMediaUrl(pl?.url, 'linkedin');
        if (videoUrl) out.push({videoUrl, quality: 'Auto', format: 'm3u8'});
      }
    }
  }
}

function captureLinkedInIncluded(included, upsertRecord) {
  let changed = false;
  const mediaByUrn = new Map();
  for (const item of included) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.progressiveStreams) || Array.isArray(item.adaptiveStreams)) {
      for (const k of [item.entityUrn, item.media, item.urn]) {
        if (typeof k === 'string') mediaByUrn.set(k, item);
      }
    }
  }
  if (!mediaByUrn.size) return false;
  for (const item of included) {
    if (!item || typeof item !== 'object') continue;
    const urn = [item.urn, item.entityUrn, item.updateUrn, item.objectUrn, item.shareUrn].find(
      v => typeof v === 'string' && /urn:li:(?:activity|ugcPost|share):\d{8,25}$/.test(v)
    );
    if (!urn) continue;
    const m = urn.match(/urn:li:(activity|ugcPost|share):(\d{8,25})$/);
    if (!m) continue;
    const [, urnType, id] = m;
    const refs = new Set();
    const stack = [{value: item, depth: 0}];
    const seen = new WeakSet();
    let steps = 0;
    while (stack.length && steps++ < 500) {
      const {value, depth} = stack.pop();
      if (!value || typeof value !== 'object' || depth > 8 || seen.has(value)) continue;
      seen.add(value);
      for (const child of Object.values(value)) {
        if (typeof child === 'string' && mediaByUrn.has(child)) refs.add(child);
        else if (child && typeof child === 'object') stack.push({value: child, depth: depth + 1});
      }
    }
    const variants = [];
    let thumb = '';
    for (const ref of refs) {
      const mediaObj = mediaByUrn.get(ref);
      collectLinkedInNodeVariants(mediaObj, variants);
      if (!thumb && typeof mediaObj.thumbnail === 'string') thumb = validateSocialThumbnailUrl(mediaObj.thumbnail, 'linkedin');
    }
    if (variants.length) {
      if (upsertRecord(`linkedin:${id}`, {
        id,
        code: id,
        pageUrl: `https://www.linkedin.com/feed/update/urn:li:${urnType}:${id}/`,
        index: 1,
        title: cleanSocialText(item.commentary?.text?.text || item.title || '', 300),
        thumbnail: thumb,
        variants
      })) changed = true;
    }
  }
  return changed;
}

installSocialMainObserver({
  site: 'linkedin',
  matchHost: h => matchesDomain(h, 'linkedin.com'),
  isApiUrl: url => matchesDomain(url.hostname.toLowerCase(), 'linkedin.com') && /^\/(?:voyager\/api\/|flagship-web\/)/i.test(url.pathname),
  captureNode(obj, {upsertRecord}) {
    let changed = false;
    if (Array.isArray(obj.included) && captureLinkedInIncluded(obj.included, upsertRecord)) changed = true;
    const urn = [obj.urn, obj.entityUrn, obj.updateUrn, obj.objectUrn, obj.shareUrn].find(
      v => typeof v === 'string' && /urn:li:(?:activity|ugcPost|share):\d{8,25}$/.test(v)
    );
    if (urn) {
      const m = urn.match(/urn:li:(activity|ugcPost|share):(\d{8,25})$/);
      if (m) {
        const [, urnType, id] = m;
        const variants = [];
        collectLinkedInNodeVariants(obj, variants);
        if (obj.videoPlayMetadata) collectLinkedInNodeVariants(obj.videoPlayMetadata, variants);
        if (variants.length) {
          const thumb = validateSocialThumbnailUrl(obj.thumbnailUrl || obj.poster || '', 'linkedin');
          if (upsertRecord(`linkedin:${id}`, {
            id,
            code: id,
            pageUrl: `https://www.linkedin.com/feed/update/urn:li:${urnType}:${id}/`,
            index: 1,
            title: cleanSocialText(obj.commentary?.text?.text || obj.name || obj.description || obj.title || '', 300),
            thumbnail: thumb,
            variants
          })) changed = true;
        }
      }
    } else if (obj['@type'] === 'VideoObject' && typeof obj.contentUrl === 'string') {
      const videoUrl = validateSocialMediaUrl(obj.contentUrl, 'linkedin');
      const idMatch = String(obj.url || location.href).match(/(?:urn:li:(?:activity|ugcPost|share):|-(?:(?:activity|ugcPost|share)-)?)(\d{8,25})/);
      if (videoUrl && idMatch) {
        const id = idMatch[1];
        const thumb = validateSocialThumbnailUrl(Array.isArray(obj.thumbnailUrl) ? obj.thumbnailUrl[0] : (obj.thumbnailUrl || ''), 'linkedin');
        if (upsertRecord(`linkedin:${id}`, {
          id,
          code: id,
          pageUrl: `https://www.linkedin.com/feed/update/urn:li:activity:${id}/`,
          index: 1,
          title: cleanSocialText(obj.name || obj.description || '', 300),
          thumbnail: thumb,
          variants: [{videoUrl, quality: socialQualityFromDimensions(obj.width, obj.height, videoUrl), format: socialFormatFromUrl(videoUrl)}]
        })) changed = true;
      }
    }
    return changed;
  }
});
