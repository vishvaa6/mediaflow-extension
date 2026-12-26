// Bluesky SiteAdapter (ATProto public XRPC + video.bsky.app HLS + Author feed crawler).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {matchesDomain, parseHttpUrl, safeDecodeURIComponent} from '../../core/url.js';
import {defineSiteAdapter} from '../types.js';
import {
  validateSocialMediaUrl,
  validateSocialImageUrl,
  validateSocialThumbnailUrl,
  socialDefaultHeaders,
  buildSocialTitle,
  walkSocialPayload,
  extractSocialHtmlBase,
  expandSocialHlsPlaylist
} from '../_engines/social-base.js';
import {parseBlueskyProfileUrl, crawlBlueskyProfile} from './profile.js';

export {parseBlueskyProfileUrl, crawlBlueskyProfile};

export function isBlueskyPage(value) {
  const url = parseHttpUrl(value);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  return matchesDomain(host, 'bsky.app') && host !== 'video.bsky.app';
}

export function parseBlueskyPage(value) {
  const url = parseHttpUrl(value);
  if (!url || !isBlueskyPage(url.href)) return null;
  const post = url.pathname.match(/^\/profile\/([^/]+)\/post\/([A-Za-z0-9._~-]{4,64})\/?$/);
  if (!post) return null;
  const actor = safeDecodeURIComponent(post[1]).toLowerCase();
  const rkey = post[2];
  if (!actor || !/^(?:did:[a-z0-9]+:[a-z0-9._:%-]+|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)$/i.test(actor)) {
    return null;
  }
  return {
    site: 'bsky',
    id: `${actor}:${rkey}`,
    code: rkey,
    actor,
    rkey,
    index: 1,
    kind: 'post',
    pageUrl: `https://bsky.app/profile/${actor}/post/${rkey}`,
    key: `bsky:${actor}:${rkey}`
  };
}

function visitBskyNode(obj, post, collector, resolvedDid) {
  if (typeof obj.uri !== 'string') return;
  const uriMatch = obj.uri.match(/^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._~-]+)$/);
  if (!uriMatch || uriMatch[2] !== post.rkey) return;
  const uriDid = uriMatch[1].toLowerCase();
  const authorDid = String(obj.author?.did || '').toLowerCase();
  const authorHandle = String(obj.author?.handle || '').toLowerCase();
  const actorMatches =
    uriDid === post.actor ||
    authorDid === post.actor ||
    authorHandle === post.actor ||
    (resolvedDid && uriDid === resolvedDid.toLowerCase());
  if (!actorMatches) return;

  const embed = obj.embed?.$type === 'app.bsky.embed.video#view'
    ? obj.embed
    : obj.embed?.media?.$type === 'app.bsky.embed.video#view'
      ? obj.embed.media
      : null;
  if (!embed || typeof embed.playlist !== 'string') return;

  const title = buildSocialTitle('bsky', post.rkey, obj.record?.text || embed.alt || '');
  const thumb = typeof embed.thumbnail === 'string' ? embed.thumbnail : '';
  collector.add({videoUrl: embed.playlist, quality: 'Auto', format: 'm3u8', title, thumbnail: thumb});
}

export function extractBlueskyMedia(payload, pageUrl, options = {}) {
  const post = parseBlueskyPage(pageUrl);
  if (!post) return [];
  const resolvedDid = typeof options?.resolvedDid === 'string' ? options.resolvedDid : '';
  return walkSocialPayload(payload, post, parseBlueskyPage, (node, p, collector) => {
    visitBskyNode(node, p, collector, resolvedDid);
  });
}

export function extractBlueskyFromHtml(html, pageUrl) {
  return extractSocialHtmlBase(html, pageUrl, parseBlueskyPage, extractBlueskyMedia);
}

export async function fetchBlueskyMedia(pageUrl, fetchText) {
  const post = parseBlueskyPage(pageUrl);
  if (!post) throw Error('Open a supported Bluesky post containing a video');
  const unavailable = () => Error('No downloadable Bluesky video is available. Open the post on Bluesky, play the video, then refresh video detection.');
  let did = post.actor;
  if (!did.startsWith('did:')) {
    const handleUrl = `https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(post.actor)}`;
    const resolved = JSON.parse(await fetchText(handleUrl, {Accept: 'application/json'}));
    if (typeof resolved?.did !== 'string' || !resolved.did.startsWith('did:')) throw unavailable();
    did = resolved.did;
  }
  const atUri = `at://${did}/app.bsky.feed.post/${post.rkey}`;
  const threadUrl = `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(atUri)}&depth=0&parentHeight=0`;
  const thread = JSON.parse(await fetchText(threadUrl, {Accept: 'application/json'}));
  const videos = extractBlueskyMedia(thread, post.pageUrl, {resolvedDid: did});
  if (!videos.length) throw unavailable();
  return videos;
}

export const bskyAdapter = defineSiteAdapter({
  id: 'bsky',
  label: 'Bluesky',
  tier: 'managed',
  isSocial: true,
  viewportManaged: true,
  skipGenericExtraction: true,
  hosts: ['bsky.app'],
  match: isBlueskyPage,
  parsePage: parseBlueskyPage,
  videoKey: url => parseBlueskyPage(url)?.key || '',
  validateMediaUrl: (url, opts) => validateSocialMediaUrl(url, 'bsky', opts),
  validateImageUrl: url => validateSocialImageUrl(url, 'bsky'),
  validateThumbnailUrl: url => validateSocialThumbnailUrl(url, 'bsky'),
  defaultHeaders: () => socialDefaultHeaders('bsky'),
  needsInitialHtml: () => false,
  extractFromPayload: extractBlueskyMedia,
  extractFromHtml: extractBlueskyFromHtml,
  fetchRemote: (pageUrl, fetchText) => fetchBlueskyMedia(pageUrl, fetchText),
  expandPlaylist: (video, fetchText) => expandSocialHlsPlaylist(video, 'bsky', fetchText),
  parseProfileUrl: parseBlueskyProfileUrl,
  crawlProfile: crawlBlueskyProfile,
  mainScript: {
    id: 'main-bsky',
    entry: 'bsky/main.js',
    outFile: 'main/bsky.js',
    matches: ['https://bsky.app/*', 'https://*.bsky.app/*'],
    runAt: 'document_start'
  }
});

export default bskyAdapter;
