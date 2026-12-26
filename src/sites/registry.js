// Central SiteAdapter registry for MediaFlow Pro.
// Single source of truth for site matching, metadata, MAIN scripts, on-demand probes,
// and profile scanners — eliminates scattered site switches across background/content/UI.
import {xAdapter} from './x/index.js';
import {instagramAdapter} from './instagram/index.js';
import {facebookAdapter} from './facebook/index.js';
import {threadsAdapter} from './threads/index.js';
import {tiktokAdapter} from './tiktok/index.js';
import {redditAdapter} from './reddit/index.js';
import {bskyAdapter} from './bsky/index.js';
import {pinterestAdapter} from './pinterest/index.js';
import {linkedinAdapter} from './linkedin/index.js';
import {missavAdapter} from './missav/index.js';
import {pornhubAdapter} from './pornhub/index.js';
import {xhamsterAdapter} from './xhamster/index.js';
import {xvideosAdapter} from './xvideos/index.js';
import {redtubeAdapter} from './redtube/index.js';
import {porn91Adapter} from './porn91/index.js';
import {huangdouAdapter} from './huangdou/index.js';
import {jav123Adapter} from './jav123/index.js';
import {epornerAdapter} from './tubes/eporner.js';
import {spankbangAdapter} from './tubes/spankbang.js';
import {beegAdapter} from './tubes/beeg.js';
import {txxxAdapter} from './tubes/txxx.js';
import {rouAdapter} from './tubes/rou.js';
import {tangxinAdapter} from './tubes/tangxin.js';
import {huangguoAdapter} from './tubes/huangguo.js';
import {
  TOP_VIDEO_SITES,
  EXTRA_PLAYER_HOSTS,
  SITE_DISPLAY_LABELS,
  normalizeSiteHost,
  isTopVideoSite,
  isSupportedPlayerHost,
  isListingOrNonWatchPath,
  isRecognizedSiteWatchPage,
  catalogVideoKey
} from './catalog.js';
import {
  SOCIAL_PLATFORMS,
  validateSocialMediaUrl,
  validateSocialImageUrl,
  validateSocialThumbnailUrl,
  isStoryImageFormat,
  isSocialImageFormat,
  ALL_SOCIAL_IMAGE_FORMATS,
  sameSocialThumbnail,
  normalizeSocialLibraryItem
} from './_engines/social-base.js';
import {collectSocialViewportPlayers, computeVisibleArea} from './_engines/social-viewport-base.js';

export const SOCIAL_ADAPTERS = Object.freeze([
  instagramAdapter,
  facebookAdapter,
  threadsAdapter,
  tiktokAdapter,
  redditAdapter,
  bskyAdapter,
  pinterestAdapter,
  linkedinAdapter
]);

export const MANAGED_SITES = Object.freeze([
  xAdapter,
  missavAdapter,
  ...SOCIAL_ADAPTERS
]);

export const TUBE_ADAPTERS = Object.freeze([
  pornhubAdapter,
  xhamsterAdapter,
  xvideosAdapter,
  redtubeAdapter,
  porn91Adapter,
  huangdouAdapter,
  jav123Adapter,
  epornerAdapter,
  spankbangAdapter,
  beegAdapter,
  txxxAdapter,
  rouAdapter,
  tangxinAdapter,
  huangguoAdapter
]);

export const ALL_ADAPTERS = Object.freeze([
  ...MANAGED_SITES,
  ...TUBE_ADAPTERS
]);

const ADAPTER_BY_ID = new Map(ALL_ADAPTERS.map(adapter => [adapter.id, adapter]));
const MANAGED_ID_SET = new Set(MANAGED_SITES.map(adapter => adapter.id));
const SOCIAL_ID_SET = new Set(SOCIAL_ADAPTERS.map(adapter => adapter.id));

export function getAdapter(id) {
  if (typeof id !== 'string' || !id.trim()) return null;
  const key = id.trim().toLowerCase();
  if (key === 'twitter') return ADAPTER_BY_ID.get('x') || null;
  if (key === 'bluesky') return ADAPTER_BY_ID.get('bsky') || null;
  if (key === 'xnxx') return ADAPTER_BY_ID.get('xvideos') || null;
  return ADAPTER_BY_ID.get(key) || null;
}

export function resolveAdapter(url) {
  if (typeof url !== 'string' || !url.trim()) return null;
  for (const adapter of ALL_ADAPTERS) {
    if (adapter.match(url)) return adapter;
  }
  return null;
}

export function isManagedSite(urlOrId) {
  if (typeof urlOrId !== 'string' || !urlOrId.trim()) return false;
  if (MANAGED_ID_SET.has(urlOrId.trim().toLowerCase())) return true;
  const adapter = resolveAdapter(urlOrId);
  return Boolean(adapter && adapter.viewportManaged);
}

export function isSocialSite(urlOrId) {
  if (typeof urlOrId !== 'string' || !urlOrId.trim()) return false;
  if (SOCIAL_ID_SET.has(urlOrId.trim().toLowerCase())) return true;
  const adapter = resolveAdapter(urlOrId);
  return Boolean(adapter && adapter.isSocial);
}

export function getSocialPlatform(url) {
  const adapter = resolveAdapter(url);
  return adapter?.isSocial ? adapter.id : '';
}

export function parseSocialPost(url) {
  const adapter = resolveAdapter(url);
  return adapter?.isSocial ? adapter.parsePage(url) : null;
}

export function parseProfileUrl(url) {
  const adapter = resolveAdapter(url);
  return adapter?.parseProfileUrl ? adapter.parseProfileUrl(url) : null;
}

export function getMainScriptManifestEntries() {
  return ALL_ADAPTERS
    .filter(adapter => Boolean(adapter.mainScript))
    .map(adapter => ({
      siteId: adapter.id,
      ...adapter.mainScript,
      world: 'MAIN'
    }));
}

export function getProbeScriptEntries() {
  return ALL_ADAPTERS
    .filter(adapter => Boolean(adapter.probeScript))
    .map(adapter => ({
      siteId: adapter.id,
      hosts: adapter.hosts,
      ...adapter.probeScript
    }));
}

export function visibleSocialPlayers(doc = globalThis.document, pageUrl = globalThis.location?.href || '', view = globalThis.window, observed = null) {
  const adapter = resolveAdapter(pageUrl);
  if (!adapter || !adapter.isSocial) return [];
  return collectSocialViewportPlayers({
    site: adapter.id,
    doc,
    pageUrl,
    view,
    observed,
    parsePage: adapter.parsePage,
    extractFromPayload: adapter.extractFromPayload
  });
}

export function isStoryUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  const adapter = resolveAdapter(url);
  return Boolean(adapter?.isSocial && adapter.parsePage(url)?.kind === 'story');
}

export {
  TOP_VIDEO_SITES,
  EXTRA_PLAYER_HOSTS,
  SITE_DISPLAY_LABELS,
  SOCIAL_PLATFORMS,
  ALL_SOCIAL_IMAGE_FORMATS,
  normalizeSiteHost,
  isTopVideoSite,
  isSupportedPlayerHost,
  isListingOrNonWatchPath,
  isRecognizedSiteWatchPage,
  catalogVideoKey,
  validateSocialMediaUrl,
  validateSocialImageUrl,
  validateSocialThumbnailUrl,
  isStoryImageFormat,
  isSocialImageFormat,
  sameSocialThumbnail,
  normalizeSocialLibraryItem,
  computeVisibleArea
};
