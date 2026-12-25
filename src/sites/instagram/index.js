// Instagram SiteAdapter (Reels, Posts, Carousels, Stories, Highlights, Profiles).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {matchesDomain, parseHttpUrl} from '../../core/url.js';
import {extractBalancedJsonFromIndex} from '../../core/js-literal-parser.js';
import {metaContent} from '../../core/metadata.js';
import {defineSiteAdapter} from '../types.js';
import {
  validateSocialMediaUrl,
  validateSocialImageUrl,
  validateSocialThumbnailUrl,
  parseCarouselIndex,
  socialDefaultHeaders,
  buildSocialTitle,
  decodeJsonStringLiteral,
  walkSocialPayload,
  extractSocialHtmlBase,
  expandSocialHlsPlaylist,
  instagramShortcodeToId,
  extractPolarisItemIntoCollector
} from '../_engines/social-base.js';

const IG_PROFILE_EXCLUDED = new Set([
  'p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'direct', 'tv',
  'tags', 'locations', 'directory', 'about', 'legal', 'developer', 'emails',
  'privacy', 'terms', 'challenge', 'session', 'api', 'graphql', 'static', 'web'
]);

export function isInstagramPage(value) {
  const url = parseHttpUrl(value);
  return Boolean(url && matchesDomain(url.hostname.toLowerCase(), 'instagram.com'));
}

export function parseInstagramPage(value) {
  const url = parseHttpUrl(value);
  if (!url || !matchesDomain(url.hostname.toLowerCase(), 'instagram.com')) return null;
  const path = url.pathname;

  const highlightStory = path.match(/^\/stories\/highlights\/(\d+)\/(\d+)\/?$/i);
  if (highlightStory) {
    const [, bucketId, id] = highlightStory;
    return {
      site: 'instagram',
      id,
      code: id,
      bucketId,
      user: '',
      index: 1,
      kind: 'story',
      pageUrl: `https://www.instagram.com/stories/highlights/${bucketId}/${id}/`,
      key: `instagram:story:${id}`
    };
  }
  const highlightBucket = path.match(/^\/stories\/highlights\/(\d+)\/?$/i);
  if (highlightBucket) {
    const bucketId = highlightBucket[1];
    return {
      site: 'instagram',
      id: bucketId,
      code: bucketId,
      bucketId,
      user: '',
      isBucket: true,
      index: 1,
      kind: 'story',
      pageUrl: `https://www.instagram.com/stories/highlights/${bucketId}/`,
      key: `instagram:story:highlight:${bucketId}`
    };
  }
  const story = path.match(/^\/stories\/([A-Za-z0-9._-]+)\/(\d+)\/?$/);
  if (story && story[1].toLowerCase() !== 'highlights') {
    const [, user, id] = story;
    return {
      site: 'instagram',
      id,
      code: id,
      user,
      index: 1,
      kind: 'story',
      pageUrl: `https://www.instagram.com/stories/${user}/${id}/`,
      key: `instagram:story:${id}`
    };
  }
  const storyUser = path.match(/^\/stories\/([A-Za-z0-9._-]+)\/?$/);
  if (storyUser && storyUser[1].toLowerCase() !== 'highlights') {
    const user = storyUser[1];
    const lowerUser = user.toLowerCase();
    return {
      site: 'instagram',
      id: lowerUser,
      code: lowerUser,
      user,
      isBucket: true,
      index: 1,
      kind: 'story',
      pageUrl: `https://www.instagram.com/stories/${user}/`,
      key: `instagram:story:user:${lowerUser}`
    };
  }
  const post = path.match(/^\/(?:[A-Za-z0-9._-]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,64})\/?$/);
  if (!post) return null;
  const index = parseCarouselIndex(url, 1);
  if (index == null) return null;
  const rawKind = post[1] === 'reels' ? 'reel' : post[1];
  const code = post[2];
  const kind = rawKind === 'p' ? 'post' : rawKind;
  const suffix = rawKind === 'p' && index > 1 ? `?img_index=${index}` : '';
  return {
    site: 'instagram',
    id: code,
    code,
    index,
    kind,
    pageUrl: `https://www.instagram.com/${rawKind}/${code}/${suffix}`,
    key: `instagram:${code}:${index}`
  };
}

export function parseInstagramProfileUrl(value) {
  const url = parseHttpUrl(value);
  if (!url || !matchesDomain(url.hostname.toLowerCase(), 'instagram.com')) return null;
  const match = url.pathname.match(/^\/([A-Za-z0-9._]{1,64})(?:\/(?:reels|tagged))?\/?$/i);
  if (!match || IG_PROFILE_EXCLUDED.has(match[1].toLowerCase())) return null;
  return {platform: 'instagram', handle: match[1], kind: 'user', url: url.href};
}

function visitInstagramNode(obj, post, collector, expectedPk) {
  if (post.kind === 'story' && Array.isArray(obj.items)) {
    const highlightMatch = String(obj.id || '').match(/^highlight:(\d+)$/i);
    const isHighlight = Boolean(highlightMatch || obj.reel_type === 'highlight_reel');
    const highlightId = highlightMatch
      ? highlightMatch[1]
      : (isHighlight && /^\d+$/.test(String(obj.id || '')) ? String(obj.id) : '');
    const containerUser = String(obj.user?.username || obj.owner?.username || '').replace(/[^A-Za-z0-9._-]/g, '');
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
    const hasUserHeader = Boolean(containerUser || obj.user?.pk || obj.owner?.pk);
    if (isExplicitStoryContainer || hasUserHeader) {
      const bucketMatches = Boolean(
        post.isBucket && (
          (post.bucketId && highlightId && highlightId === post.bucketId) ||
          (post.user && containerUser && containerUser.toLowerCase() === post.user.toLowerCase())
        )
      );
      const list = obj.items.slice(0, 64);
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || typeof item !== 'object') continue;
        if (!isExplicitStoryContainer && (item.product_type === 'feed' || item.product_type === 'clips' || item.product_type === 'carousel_container')) {
          continue;
        }
        const pk = String(item.pk || item.id || '').split('_')[0];
        if (!/^\d{5,30}$/.test(pk)) continue;
        if (!bucketMatches && (post.isBucket || pk !== post.id)) continue;
        const itemUser = containerUser || String(item.user?.username || item.owner?.username || post.user || '').replace(/[^A-Za-z0-9._-]/g, '');
        const pageUrl = highlightId
          ? `https://www.instagram.com/stories/highlights/${highlightId}/${pk}/`
          : `https://www.instagram.com/stories/${itemUser || 'story'}/${pk}/`;
        const caption = item.caption?.text || item.accessibility_caption || obj.title || (itemUser ? `${itemUser} story` : 'Story');
        extractPolarisItemIntoCollector(item, post, collector, caption, 1, {
          idOverride: pk,
          pageUrl,
          bucketId: highlightId,
          user: itemUser,
          slideIndex: i + 1,
          slideCount: list.length
        });
      }
    }
  }

  const code = String(obj.code || obj.shortcode || '');
  const pk = String(obj.pk || obj.id || '').split('_')[0];
  const matched = post.kind === 'story'
    ? Boolean(!post.isBucket && pk && pk === post.id)
    : Boolean((code && code === post.code) || (expectedPk && pk && pk === expectedPk));
  if (!matched) return;

  const caption =
    obj.caption?.text ||
    obj.edge_media_to_caption?.edges?.[0]?.node?.text ||
    obj.text_post_app_info?.text ||
    obj.text ||
    obj.title ||
    '';

  const carousel = Array.isArray(obj.carousel_media)
    ? obj.carousel_media
    : Array.isArray(obj.edge_sidecar_to_children?.edges)
      ? obj.edge_sidecar_to_children.edges.map(edge => edge?.node).filter(Boolean)
      : null;

  if (carousel && carousel.length) {
    const target = carousel[post.index - 1];
    if (target) extractPolarisItemIntoCollector(target, post, collector, caption, carousel.length);
    return;
  }

  if (post.index > 1) return;
  const user = String(obj.user?.username || obj.owner?.username || post.user || '').replace(/[^A-Za-z0-9._-]/g, '');
  extractPolarisItemIntoCollector(obj, post, collector, caption, 1, post.kind === 'story' ? {user, bucketId: post.bucketId || ''} : {});
}

export function extractInstagramMedia(payload, pageUrl) {
  const post = parseInstagramPage(pageUrl);
  if (!post) return [];
  const expectedPk = post.kind !== 'story' ? instagramShortcodeToId(post.code) : '';
  return walkSocialPayload(payload, post, parseInstagramPage, (node, p, collector) => {
    visitInstagramNode(node, p, collector, expectedPk);
  });
}

export function extractInstagramFromHtml(html, pageUrl) {
  return extractSocialHtmlBase(html, pageUrl, parseInstagramPage, extractInstagramMedia, {
    onInlineScript({body, html: fullHtml, post, collector, addAll}) {
      if (!body.includes('video_url') && !body.includes('video_versions') && !body.includes('shortcode_media')) return;
      let structured = false;
      for (const marker of ['"gql_data":', '"shortcode_media":', '__additionalDataLoaded(']) {
        const idx = body.indexOf(marker);
        if (idx < 0) continue;
        const brace = body.indexOf('{', idx + marker.length);
        const parsed = brace >= 0 ? extractBalancedJsonFromIndex(body, brace) : null;
        if (parsed) {
          const items = extractInstagramMedia(parsed, post.pageUrl);
          if (items.length) {
            addAll(items);
            structured = true;
          }
        }
      }
      if (!structured && post.index === 1 && (body.includes(post.code) || body.includes('shortcode_media') || body.includes('gql_data'))) {
        for (const m of body.matchAll(/"video_url"\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
          const decoded = decodeJsonStringLiteral(m[1]);
          collector.add({
            videoUrl: decoded,
            quality: 'Auto',
            format: 'mp4',
            title: buildSocialTitle('instagram', post.code, metaContent(fullHtml, 'og:title')),
            thumbnail: metaContent(fullHtml, 'og:image')
          });
        }
      }
    }
  });
}

export async function fetchInstagramMedia(pageUrl, fetchText) {
  const post = parseInstagramPage(pageUrl);
  if (!post) throw Error('Open a supported Instagram post containing a video');
  if (post.kind !== 'story') {
    try {
      const embedUrl = `https://www.instagram.com/p/${encodeURIComponent(post.code)}/embed/captioned/`;
      const embedHtml = await fetchText(embedUrl, {Referer: 'https://www.instagram.com/'});
      const embedVideos = extractInstagramFromHtml(embedHtml, post.pageUrl);
      if (embedVideos.length) return embedVideos;
    } catch {}
  }
  try {
    const html = await fetchText(post.pageUrl, {Referer: 'https://www.instagram.com/'});
    const videos = extractInstagramFromHtml(html, post.pageUrl);
    if (videos.length) return videos;
  } catch {}
  throw Error('No downloadable Instagram video is available. Open the post on Instagram, play the video, then refresh video detection.');
}

export const instagramAdapter = defineSiteAdapter({
  id: 'instagram',
  label: 'Instagram',
  tier: 'managed',
  isSocial: true,
  viewportManaged: true,
  skipGenericExtraction: true,
  hosts: ['instagram.com'],
  match: isInstagramPage,
  parsePage: parseInstagramPage,
  videoKey: url => parseInstagramPage(url)?.key || '',
  validateMediaUrl: (url, opts) => validateSocialMediaUrl(url, 'instagram', opts),
  validateImageUrl: url => validateSocialImageUrl(url, 'instagram'),
  validateThumbnailUrl: url => validateSocialThumbnailUrl(url, 'instagram'),
  defaultHeaders: () => socialDefaultHeaders('instagram'),
  extractFromPayload: extractInstagramMedia,
  extractFromHtml: extractInstagramFromHtml,
  fetchRemote: (pageUrl, fetchText) => fetchInstagramMedia(pageUrl, fetchText),
  expandPlaylist: (video, fetchText) => expandSocialHlsPlaylist(video, 'instagram', fetchText),
  parseProfileUrl: parseInstagramProfileUrl,
  mainScript: {
    id: 'main-instagram',
    entry: 'instagram/main.js',
    outFile: 'main/instagram.js',
    matches: ['https://*.instagram.com/*'],
    runAt: 'document_start'
  }
});

export default instagramAdapter;
