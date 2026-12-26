// Declarative catalog of 70+ top video sites and tube host rules.
// Migrated cleanly from legacy top-sites-registry.js with zero chrome.* or DOM globals.
import {extractHostname, stripLocalePathPrefix, stripLocaleSubdomainOnce} from '../core/url.js';

export {stripLocalePathPrefix};

const BASE_TOP_VIDEO_SITES = [
  '4tube.com', 'anybunny.org', 'anyporn.com', 'anysex.com', 'assoass.com',
  'beeg.com', 'bigporn.com', 'colliderporn.com', 'dinotube.com', 'eporner.com',
  'fpo.xxx', 'fuq.com', 'hello.porn', 'hotporntubes.com', 'hqporner.com',
  'iwank.tv', 'ixxx.com', 'justporn.com', 'largehdtube.com', 'letsporn.com',
  'lobstertube.com', 'megatube.xxx', 'melonstube.com', 'ok.xxx', 'ozeex.com',
  'perfectgirls.xxx', 'porn.com', 'porn300.com', 'porndoe.com', 'porndroids.com',
  'porngrey.net', 'pornhat.com', 'pornheed.com', 'pornhub.com', 'pornid.xxx',
  'pornone.com', 'porntrex.com', 'porzo.com', 'pussyspace.com', 'qorno.com',
  'redtube.com', 'sexvid.xxx', 'shameless.com', 'spankbang.com', 'stocking-tease.com',
  'superporn.com', 'theyarehuge.com', 'thisvid.com', 'thumbzilla.com', 'tiava.com',
  'tnaflix.com', 'tube8.com', 'tubegalore.com', 'tubesafari.com', 'tubev.sex',
  'txxx.com', 'usersporn.com', 'vipwank.com', 'viviporn.tv', 'xfuntaxy.com',
  'xgroovy.com', 'xhamster.com', 'xnxx.com', 'xvideos.com', 'xxxbunker.com',
  'youjizz.com', 'youporn.com', 'youramateurporn.com', 'youx.xxx', 'zbporn.com'
];

export const TOP_VIDEO_SITES = Object.freeze([...BASE_TOP_VIDEO_SITES]);

export const EXTRA_PLAYER_HOSTS = Object.freeze([
  'mydaddy.cc',
  '91porn.com',
  '123av.com',
  'rou.video',
  'tangxinvlog.app',
  'huangguoai.com',
  'jable.tv'
]);

const TOP_VIDEO_SITE_SET = new Set(TOP_VIDEO_SITES);
const KNOWN_PLAYER_HOSTS = new Set([...TOP_VIDEO_SITE_SET, ...EXTRA_PLAYER_HOSTS]);

export const IFRAME_PLAYER_HOSTS = new Set(['hqporner.com', 'tnaflix.com', '4tube.com', 'porndoe.com']);

export const NO_IFRAME_FALLBACK_HOSTS = new Set([
  'pornhub.com', 'redtube.com', 'xvideos.com', 'xnxx.com', 'xhamster.com',
  'youporn.com', 'tube8.com', 'thumbzilla.com', 'youjizz.com',
  'eporner.com', 'spankbang.com', 'beeg.com', 'txxx.com'
]);

export const FORCE_LEGACY_HOSTS = new Set([
  'pornhub.com', 'xvideos.com', 'xnxx.com', 'xhamster.com', 'redtube.com'
]);

export const CANONICAL_KEY_HOST = Object.freeze({
  'pornhub.com': 'pornhub',
  'xvideos.com': 'xvideos',
  'xnxx.com': 'xnxx',
  'xhamster.com': 'xhamster'
});

export const KVS_VIDEO_PATH_HOSTS = new Set([
  'txxx.com', 'anyporn.com', 'anysex.com', 'fpo.xxx', 'ok.xxx', 'ozeex.com',
  'porntrex.com', 'vipwank.com', 'xgroovy.com', 'youramateurporn.com', 'zbporn.com',
  'usersporn.com', 'viviporn.tv', '4tube.com', 'bigporn.com', 'justporn.com',
  'largehdtube.com', 'letsporn.com', 'porndroids.com', 'pornid.xxx', 'porzo.com',
  'qorno.com', 'sexvid.xxx', 'stocking-tease.com', 'porndoe.com'
]);

export const SITE_DISPLAY_LABELS = Object.freeze({
  'pornhub.com': 'Pornhub',
  'xvideos.com': 'XVideos',
  'xnxx.com': 'XNXX',
  'xhamster.com': 'XHamster',
  'youporn.com': 'YouPorn',
  'redtube.com': 'RedTube',
  'spankbang.com': 'SpankBang',
  'eporner.com': 'Eporner',
  'tube8.com': 'Tube8',
  'beeg.com': 'Beeg',
  'youjizz.com': 'YouJizz',
  'tnaflix.com': 'TNAFlix',
  '91porn.com': '91Porn',
  '123av.com': '123AV',
  'txxx.com': 'Txxx',
  'rou.video': 'RouVideo',
  'tangxinvlog.app': 'TangxinVlog',
  'huangguoai.com': 'HuangguoAI'
});

const NON_WATCH_PREFIXES = new Set([
  'categories', 'category', 'cat', 'cats', 'genres', 'genre',
  'tags', 'tag',
  'models', 'model', 'pornstars', 'pornstar', 'stars', 'actors', 'actresses', 'performers',
  'creators', 'creator',
  'channels', 'channel', 'studios', 'studio', 'networks', 'network', 'sites', 'paysites',
  'users', 'user', 'profiles', 'profile', 'members', 'member', 'account',
  'search', 'find', 'results',
  'playlists', 'playlist', 'albums', 'album', 'collections', 'collection',
  'favorites', 'favourites', 'history', 'liked',
  'trending', 'top-rated', 'top_rated', 'most-viewed', 'most_viewed',
  'most-popular', 'most_popular', 'new', 'newest', 'latest', 'recent',
  'popular', 'best', 'hot', 'featured', 'recommended', 'random',
  'live', 'cams', 'cam', 'chat', 'photos', 'pics', 'pictures', 'galleries', 'gallery', 'gifs',
  'stories', 'blog', 'news', 'faq', 'help', 'support', 'contact', 'about',
  'terms', 'privacy', 'dmca', '2257', 'legal', 'cookies', 'sitemap', 'feed', 'rss',
  'login', 'register', 'signup', 'auth', 'api', 'xhr', 'static', 'assets', 'cdn-cgi'
]);

function matchKnownBaseHost(candidate) {
  if (KNOWN_PLAYER_HOSTS.has(candidate)) return candidate;
  if (/^pornhub\.(?:com|org)$|^pornhubpremium\.com$/.test(candidate)) return 'pornhub.com';
  if (/^(?:xvideos\.com|xvv1deos\.com)$/.test(candidate)) return 'xvideos.com';
  if (/^xnxx\.(?:com|es)$/.test(candidate)) return 'xnxx.com';
  if (/^(?:xhamster\d*\.(?:com|desi|one|gg)|xhms\.pro|xhday\.com|xhvid\.com|xhopen\.com|xhofficial\.com|xhaccess\.com|xhbranch\.com|xhchannel\.com)$/.test(candidate)) return 'xhamster.com';
  if (/^txxx\.(?:com|tube)$/.test(candidate)) return 'txxx.com';
  if (candidate === '91porn.com' || candidate.endsWith('.91porn.com')) return '91porn.com';
  return '';
}

export function normalizeSiteHost(hostname) {
  const host = extractHostname(hostname);
  if (!host) return '';
  let candidate = host;
  while (candidate) {
    const matched = matchKnownBaseHost(candidate);
    if (matched) return matched;
    const next = stripLocaleSubdomainOnce(candidate);
    if (next === candidate) break;
    candidate = next;
  }
  return host.replace(/^www\./, '');
}

export function isTopVideoSite(urlOrHost) {
  return TOP_VIDEO_SITE_SET.has(normalizeSiteHost(urlOrHost));
}

export function isSupportedPlayerHost(urlOrHost) {
  return KNOWN_PLAYER_HOSTS.has(normalizeSiteHost(urlOrHost));
}

export function isListingOrNonWatchPath(pathname) {
  let raw = String(pathname || '').trim();
  if (/^https?:\/\//i.test(raw)) {
    try { raw = new URL(raw).pathname; } catch { return true; }
  }
  raw = raw.split(/[?#]/)[0];
  if (!raw || raw === '/' || /^\/[a-z]{2}(?:-[a-z]{2})?\/?$/i.test(raw)) return true;

  const stripped = stripLocalePathPrefix(raw);
  if (!stripped || stripped === '/') return true;
  if (/^\/(?:index|home|default)(?:\.[a-z0-9]+)?\/?$/i.test(stripped)) return true;
  if (/(?:^|\/)page\/\d+(?:\/|$)/i.test(stripped)) return true;
  if (/\.(?:css|js|mjs|json|xml|txt|rss|jpe?g|png|gif|webp|avif|svg|ico)$/i.test(stripped)) return true;

  const parts = stripped.split('/').filter(Boolean);
  if (!parts.length) return true;

  const first = parts[0].toLowerCase();
  if (NON_WATCH_PREFIXES.has(first)) return true;
  if (first === 'top' && (parts.length === 1 || /^\d+$/.test(parts[1]))) return true;
  if (first === 's' && parts[1]?.toLowerCase() !== 'video') return true;
  if (parts.length === 1 && /^(?:videos?|watch|v|hdporn|hd-porn|movies?|embed)$/i.test(first)) return true;
  if (parts.length >= 2 && /^(?:videos?|watch)$/i.test(first) && (NON_WATCH_PREFIXES.has(parts[1].toLowerCase()) || parts[1].toLowerCase() === 'top')) return true;
  if (parts.length >= 2 && /^playlists?$/i.test(parts[1])) return true;
  return false;
}

export const SITE_WATCH_PATTERNS = Object.freeze({
  'pornhub.com': (path, url) => (/^\/view_video\.php$/i.test(path) && Boolean(url.searchParams.get('viewkey'))) || /^\/(?:shorties|embed)\/[a-z0-9_-]+\/?$/i.test(path),
  '91porn.com': (_path, url) => /^\/view_video(?:_hd)?\.php$/i.test(url.pathname) && Boolean(url.searchParams.get('viewkey')),
  'xvideos.com': path => /^\/(?:video\.[a-z0-9_-]+|video\d+)(?:\/|$)/i.test(path),
  'xnxx.com': path => /^\/(?:video-[a-z0-9_-]+|video\.[a-z0-9_-]+|video\d+)(?:\/|$)/i.test(path),
  'redtube.com': path => /^\/\d+\/?$/i.test(path),
  'youporn.com': path => /^\/watch\/\d+(?:\/[^/]+)?\/?$/i.test(path),
  'tube8.com': path => /^\/(?:[^/]+\/[^/]+\/\d+|watch\/[^/]+|porn-video\/\d+(?:\/[^/]+)?)\/?$/i.test(path),
  'thumbzilla.com': path => /^\/video\/[a-z0-9_-]+(?:\/[^/]+)?\/?$/i.test(path),
  'spankbang.com': path => /^\/(?:[a-z0-9]+\/video(?:\/[^/]+)?|video\/[a-z0-9_-]+)\/?$/i.test(path),
  'eporner.com': path => /^\/(?:video-[a-z0-9_-]+|hd-porn\/[a-z0-9_-]+)(?:\/[^/]+)?\/?$/i.test(path),
  'beeg.com': path => /^\/(?:-?\d{6,}|video\/[^/]+)\/?$/i.test(path),
  'hqporner.com': path => /^\/hdporn\/[^/]+(?:\.html|\/)?$/i.test(path),
  'mydaddy.cc': path => /^\/video\/[a-z0-9_-]+\/?$/i.test(path),
  'tnaflix.com': path => /^\/(?:[^/]+\/[^/]+\/video\d+|video\d+(?:\/[^/]+)?|watch\/[^/]+)\/?$/i.test(path),
  'youjizz.com': path => /^\/videos\/(?:[^/]+\.html|[a-z0-9_-]+-\d+)\/?$/i.test(path),
  'xhamster.com': path => /^\/(?:videos\/[^/]+|movies\/[a-z0-9]+\/[^/]*\.html|moments\/[^/]+)\/?$/i.test(path),
  'jable.tv': path => /^(?:\/s\d+)?\/videos\/[a-z0-9_-]+\/?$/i.test(path),
  'txxx.com': path => /^\/videos?\/\d+(?:\/[^/]+)?\/?$/i.test(path),
  '123av.com': path => /^\/(?:dm\d+\/)?v\/[^/]+\/?$/i.test(path),
  'rou.video': path => /^\/v\/[^/]+\/?$/i.test(path),
  'tangxinvlog.app': path => /^\/v\/[^/]+\/?$/i.test(path),
  'huangguoai.com': path => /^\/(?:video|detail)\/\d+(?:\/ep-\d+)?\/?$/i.test(path),
  'pornone.com': path => /^\/(?:[^/]+\/[^/]+\/\d+|videos?\/[^/]+(?:\/[^/]+)?)\/?$/i.test(path),
  'anysex.com': path => /^\/(?:\d+|videos?\/\d+(?:\/[^/]+)?)\/?$/i.test(path),
  'theyarehuge.com': path => /^\/(?:v\/[^/]+|videos?\/[^/]+(?:\/[^/]+)?)\/?$/i.test(path),
  'iwank.tv': path => /^\/(?:\d+\/[^/]+|videos?\/[^/]+(?:\/[^/]+)?|watch\/[^/]+)\/?$/i.test(path),
  'anybunny.org': path => /^\/(?:videos?\/[^/]+(?:\/[^/]+)?|top\/\d+[^/]*\.html|watch\/[^/]+)\/?$/i.test(path),
  'perfectgirls.xxx': path => /^\/(?:gal\/\d+\/[^/]+|videos?\/[^/]+(?:\/[^/]+)?|watch\/[^/]+)\/?$/i.test(path),
  'xxxbunker.com': path => /^\/(?:videos?\/[^/]+(?:\/[^/]+)?|[a-z0-9]+(?:_[a-z0-9]+)+)\/?$/i.test(path),
  'porngrey.net': path => /^\/(?:videos?\/[^/]+(?:\/[^/]+)?|[^/]+-\d+(?:\.html)?)\/?$/i.test(path)
});

const GENERIC_TOP_WATCH_RE = /^\/(?:video[.\-][a-z0-9_-]+|video\d+|videos?\/[^/]+(?:\/[^/]+)?|watch\/[^/]+(?:\/[^/]+)?|v\/[^/]+|movies?\/[^/]+|hdporn\/[^/]+|hd-porn\/[^/]+|[^/]+-\d{4,}\.html|\d{4,}\/[^/]+)(?:\/|$)/i;

export function isRecognizedSiteWatchPage(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/i.test(parsed.protocol) || parsed.username || parsed.password) return false;
    const host = normalizeSiteHost(parsed.hostname);
    if (!KNOWN_PLAYER_HOSTS.has(host)) return false;
    if (isListingOrNonWatchPath(parsed.pathname)) return false;
    const pathNoLocale = stripLocalePathPrefix(parsed.pathname);
    const custom = SITE_WATCH_PATTERNS[host];
    if (custom) return custom(pathNoLocale, parsed);
    if (/view_video\.php/i.test(pathNoLocale)) return Boolean(parsed.searchParams.get('viewkey'));
    return GENERIC_TOP_WATCH_RE.test(pathNoLocale);
  } catch {
    return false;
  }
}

export function catalogVideoKey(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return '';
    const normalizedHost = normalizeSiteHost(parsed.hostname);
    const host = CANONICAL_KEY_HOST[normalizedHost] || normalizedHost;
    const viewkey = parsed.searchParams.get('viewkey');
    if (viewkey) return `${host}:viewkey:${viewkey}`;
    const pathNoLocale = stripLocalePathPrefix(parsed.pathname);
    const xv = pathNoLocale.match(/^\/(?:video\.([a-z0-9_-]+)|video(\d+))(?:\/|$)/i) ||
      (host === 'xnxx' ? pathNoLocale.match(/^\/video-([a-z0-9_-]+)(?:\/|$)/i) : null);
    if (xv) return `${host}:video:${xv[1] || xv[2]}`;
    if (host === 'redtube.com') {
      const rt = pathNoLocale.match(/^\/(\d+)\/?$/);
      if (rt) return `${host}/${rt[1]}`;
    }
    if (host === 'youporn.com') {
      const yp = pathNoLocale.match(/^\/watch\/(\d+)(?:\/|$)/i);
      if (yp) return `${host}:video:${yp[1]}`;
    }
    if (host === 'tube8.com' && !isListingOrNonWatchPath(parsed.pathname)) {
      const t8 = pathNoLocale.match(/^\/(?:[^/]+\/[^/]+|porn-video)\/(\d+)(?:\/|$)/i) ||
        pathNoLocale.match(/^\/watch\/([a-z0-9_-]+)(?:\/|$)/i);
      if (t8) return `${host}:video:${t8[1]}`;
    }
    if (host === 'thumbzilla.com') {
      const tz = pathNoLocale.match(/^\/video\/([a-z0-9_-]+)(?:\/|$)/i);
      if (tz) return `${host}:video:${tz[1]}`;
    }
    if (host === 'spankbang.com') {
      const sb = pathNoLocale.match(/^\/([a-z0-9]+)\/video(?:\/|$)/i) ||
        pathNoLocale.match(/^\/video\/([a-z0-9_-]+)(?:\/|$)/i);
      if (sb) return `${host}:video:${sb[1].toLowerCase()}`;
    }
    if (host === 'eporner.com') {
      const ep = pathNoLocale.match(/^\/(?:video-|hd-porn\/)([a-z0-9_-]+)(?:\/|$)/i);
      if (ep) return `${host}:video:${ep[1]}`;
    }
    if (host === 'beeg.com') {
      const bg = pathNoLocale.match(/^\/(?:-?(\d{6,})|video\/([a-z0-9_-]+))\/?$/i);
      if (bg) return `${host}:video:${bg[1] || bg[2]}`;
    }
    if (host === 'tnaflix.com') {
      const tn = pathNoLocale.match(/\/video(\d+)(?:\/|$)/i);
      if (tn) return `${host}:video:${tn[1]}`;
    }
    if (host === 'youjizz.com') {
      const yj = pathNoLocale.match(/^\/videos\/(?:.*?-)?(\d+)\.html$/i);
      if (yj) return `${host}:video:${yj[1]}`;
    }
    if (KVS_VIDEO_PATH_HOSTS.has(host) || (isSupportedPlayerHost(normalizedHost) && /^\/videos\/\d+(?:\/|$)/i.test(pathNoLocale))) {
      const kvs = pathNoLocale.match(/^\/videos?\/(\d+)(?:\/|$)/i);
      if (kvs) return `${host}:video:${kvs[1]}`;
    }
    const path = (host === 'xhamster' ? pathNoLocale : parsed.pathname).replace(/\/+$/, '') || '/';
    const queryKeys = host === 'huangguoai.com' ? ['v', 'id', 'video_id', 'ep'] : ['v', 'id', 'video_id'];
    const identity = queryKeys
      .map(key => parsed.searchParams.has(key) ? `${key}=${parsed.searchParams.get(key)}` : '')
      .filter(Boolean)
      .join('&');
    return `${host}${path}${identity ? '?' + identity : ''}`;
  } catch {
    return '';
  }
}
