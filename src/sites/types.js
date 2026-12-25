// Unified SiteAdapter contract for MediaFlow Pro.
// Every per-site adapter in src/sites/<site>/index.js exports a frozen descriptor
// produced by defineSiteAdapter(). All core extractor methods are 100% browser-pure
// ESM (zero chrome.* globals and zero implicit DOM globals).

/**
 * @typedef {Object} MainScriptSpec
 * @property {string} id - Unique script identifier (e.g. 'main-x', 'main-instagram').
 * @property {string} entry - Relative source entry path under src/sites/ (e.g. 'x/main.js').
 * @property {string} outFile - Output path in built extension (e.g. 'main/x.js').
 * @property {string[]} matches - MV3 match patterns for document_start MAIN injection.
 * @property {'document_start'|'document_end'|'document_idle'} [runAt='document_start']
 * @property {boolean} [allFrames=false]
 */

/**
 * @typedef {Object} ProbeScriptSpec
 * @property {string} id - Unique probe identifier (e.g. 'probe-pornhub').
 * @property {string} entry - Relative source entry path under src/sites/ (e.g. 'pornhub/main-probe.js').
 * @property {string} outFile - Output path in built extension (e.g. 'probes/pornhub.js').
 */

/**
 * @typedef {Object} SiteAdapter
 * @property {string} id - Canonical lowercase site identifier (e.g. 'instagram', 'x', 'missav', 'xhamster').
 * @property {string} label - Human-readable platform display name (e.g. 'Instagram', 'X', 'MissAV').
 * @property {'managed'|'tube'|'generic'} tier - 'managed' for viewport-managed social/X/MissAV, 'tube' for dedicated tube sites.
 * @property {boolean} [isSocial=false] - True for the 8 social platforms (IG, FB, Threads, TikTok, Reddit, Bsky, Pinterest, LinkedIn).
 * @property {boolean} [viewportManaged=false] - True when viewport-scoped detection manages playback state.
 * @property {boolean} [skipGenericExtraction=false] - Skip generic extractMedia() pass in resolver (e.g. social platforms).
 * @property {boolean} [skipLegacyInfo=false] - Skip legacy probe fallback (e.g. 91porn).
 * @property {boolean} [forceMainProbe=false] - Prefer on-demand MAIN probe alongside HTML extraction (e.g. PH, XV, XH, RT).
 * @property {readonly string[]} hosts - Primary canonical hostnames/mirrors owned by this adapter.
 * @property {(url: string) => boolean} match - Returns true if the URL belongs to this site.
 * @property {(url: string, base?: string) => Object|null} [parsePage] - Parses canonical post/video metadata from URL.
 * @property {(url: string) => boolean} [isWatchPage] - True when URL points to a watch/post page rather than listing.
 * @property {(url: string) => string} [videoKey] - Canonical deduplication key for history & visited tracking.
 * @property {(url: string, options?: Object) => string} [validateMediaUrl] - Strict CDN allowlist validator for video/HLS URLs.
 * @property {(url: string) => string} [validateImageUrl] - Strict CDN allowlist validator for story/photo image URLs.
 * @property {(url: string) => string} [validateThumbnailUrl] - Strict CDN allowlist validator for thumbnails.
 * @property {(pageUrl?: string) => Record<string, string>} [defaultHeaders] - Default Referer/Origin headers.
 * @property {(pageUrl: string) => boolean} [needsInitialHtml] - False when remote API does not need page HTML (e.g. X, Bluesky).
 * @property {(html: string, pageUrl: string) => Array<Object>} [extractFromHtml] - Pure HTML/SSR extractor.
 * @property {(payload: any, pageUrl: string, options?: Object) => Array<Object>} [extractFromPayload] - Pure JSON/API payload extractor.
 * @property {(pageUrl: string, fetchText: Function, html?: string) => Promise<Array<Object>>} [fetchRemote] - Remote API / secondary page resolver.
 * @property {(video: Object, fetchText: Function) => Promise<Array<Object>>} [expandPlaylist] - Site-scoped HLS master playlist expander.
 * @property {(url: string) => Object|null} [parseProfileUrl] - Parses profile/creator URLs for this site.
 * @property {Function} [crawlProfile] - Headless public profile crawler (e.g. Bluesky, Reddit).
 * @property {MainScriptSpec|null} [mainScript] - Optional document_start MAIN-world hook specification.
 * @property {ProbeScriptSpec|null} [probeScript] - Optional on-demand MAIN-world probe specification.
 */

export function defineSiteAdapter(def) {
  if (!def || typeof def !== 'object') {
    throw new TypeError('SiteAdapter definition must be an object');
  }
  const id = typeof def.id === 'string' ? def.id.trim().toLowerCase() : '';
  if (!id) throw new TypeError('SiteAdapter.id must be a non-empty string');
  const label = typeof def.label === 'string' && def.label.trim() ? def.label.trim() : id;
  if (typeof def.match !== 'function') {
    throw new TypeError(`SiteAdapter "${id}" must define match(url)`);
  }

  const hosts = Object.freeze(Array.isArray(def.hosts) ? [...def.hosts] : []);
  const tier = def.tier === 'managed' || def.tier === 'tube' || def.tier === 'generic'
    ? def.tier
    : (def.isSocial ? 'managed' : 'tube');

  const safeMatch = url => {
    try {
      return Boolean(def.match(url));
    } catch {
      return false;
    }
  };

  const adapter = {
    id,
    label,
    tier,
    isSocial: Boolean(def.isSocial),
    viewportManaged: Boolean(def.viewportManaged ?? (tier === 'managed')),
    skipGenericExtraction: Boolean(def.skipGenericExtraction ?? def.isSocial),
    skipLegacyInfo: Boolean(def.skipLegacyInfo),
    forceMainProbe: Boolean(def.forceMainProbe),
    hosts,
    match: safeMatch,
    parsePage: typeof def.parsePage === 'function' ? def.parsePage : () => null,
    isWatchPage: typeof def.isWatchPage === 'function'
      ? def.isWatchPage
      : url => Boolean(def.parsePage?.(url)),
    videoKey: typeof def.videoKey === 'function' ? def.videoKey : () => '',
    validateMediaUrl: typeof def.validateMediaUrl === 'function' ? def.validateMediaUrl : null,
    validateImageUrl: typeof def.validateImageUrl === 'function' ? def.validateImageUrl : null,
    validateThumbnailUrl: typeof def.validateThumbnailUrl === 'function' ? def.validateThumbnailUrl : null,
    defaultHeaders: typeof def.defaultHeaders === 'function' ? def.defaultHeaders : () => ({}),
    needsInitialHtml: typeof def.needsInitialHtml === 'function' ? def.needsInitialHtml : () => true,
    extractFromHtml: typeof def.extractFromHtml === 'function' ? def.extractFromHtml : null,
    extractFromPayload: typeof def.extractFromPayload === 'function' ? def.extractFromPayload : null,
    fetchRemote: typeof def.fetchRemote === 'function' ? def.fetchRemote : null,
    expandPlaylist: typeof def.expandPlaylist === 'function' ? def.expandPlaylist : null,
    parseProfileUrl: typeof def.parseProfileUrl === 'function' ? def.parseProfileUrl : null,
    crawlProfile: typeof def.crawlProfile === 'function' ? def.crawlProfile : null,
    collectViewport: typeof def.collectViewport === 'function' ? def.collectViewport : null,
    findPlayer: typeof def.findPlayer === 'function' ? def.findPlayer : null,
    extractPlayerMarkup: typeof def.extractPlayerMarkup === 'function' ? def.extractPlayerMarkup : null,
    needsVerification: typeof def.needsVerification === 'function' ? def.needsVerification : null,
    mainScript: def.mainScript ? Object.freeze({...def.mainScript, matches: Object.freeze([...(def.mainScript.matches || [])])}) : null,
    probeScript: def.probeScript ? Object.freeze({...def.probeScript}) : null
  };

  return Object.freeze(adapter);
}
