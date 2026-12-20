// MAIN-world observer for social platforms: passively reads responses and SSR
// payloads the page already receives. Never read or forward cookies, request
// headers, credentials, tokens, or raw API responses.
(() => {
  const host = String(location.hostname || '').toLowerCase();
  const matchesDomain = (h, domain) => h === domain || h.endsWith('.' + domain);
  const PINTEREST_HOST_RE = /^(?:[a-z0-9-]+\.)*pinterest\.(?:com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2})$/i;

  function detectSite(h) {
    if (matchesDomain(h, 'instagram.com')) return 'instagram';
    if (matchesDomain(h, 'facebook.com') || h === 'fb.watch' || h === 'www.fb.watch') return 'facebook';
    if (matchesDomain(h, 'threads.net') || matchesDomain(h, 'threads.com')) return 'threads';
    if (matchesDomain(h, 'tiktok.com')) return 'tiktok';
    if (matchesDomain(h, 'reddit.com') || h === 'redd.it' || h === 'www.redd.it') return 'reddit';
    if (matchesDomain(h, 'bsky.app') && h !== 'video.bsky.app') return 'bsky';
    if (PINTEREST_HOST_RE.test(h) || h === 'pin.it' || h === 'www.pin.it') return 'pinterest';
    if (matchesDomain(h, 'linkedin.com')) return 'linkedin';
    return '';
  }

  const site = detectSite(host);
  if (!site) return;

  const MAX_CACHE = 96;
  const MAX_VISITED = 50000;
  const MAX_DEPTH = 32;
  const MAX_TEXT_BYTES = 8 * 1024 * 1024;
  const MAX_PUBLISH_BYTES = 480 * 1024;
  const MAX_JSON_OBJECTS = 512;
  const SKIPPED_BOILERPLATE_KEYS = new Set([
    'rsrcMap',
    'compMap',
    'allResources',
    'ixData',
    'gkxData',
    'qexData',
    'metaconfig',
    'bootloadable',
    'translations',
    'spritedImages'
  ]);
  const RESPONSE_EVENT = 'mediaflow:social:media';
  const REQUEST_EVENT = 'mediaflow:social:request';
  const NAVIGATE_EVENT = 'mediaflow:social:navigate';

  const MEDIA_RULES = {
    instagram: {suffixes: ['cdninstagram.com', 'fbcdn.net'], exact: []},
    facebook: {suffixes: ['fbcdn.net'], exact: []},
    threads: {suffixes: ['cdninstagram.com', 'fbcdn.net'], exact: []},
    tiktok: {
      suffixes: [
        'tiktokcdn.com',
        'tiktokcdn-us.com',
        'tiktokcdn-eu.com',
        'tiktokcdn-in.com',
        'tiktokv.com',
        'tiktokv.us',
        'tiktokv.eu',
        'tiktokw.us',
        'tiktokw.eu',
        'byteoversea.com',
        'ibytedtos.com',
        'muscdn.com'
      ],
      exact: []
    },
    reddit: {suffixes: [], exact: ['packaged-media.redd.it', 'v.redd.it']},
    bsky: {suffixes: [], exact: ['video.bsky.app', 'video.cdn.bsky.app']},
    pinterest: {suffixes: ['pinimg.com'], exact: []},
    linkedin: {suffixes: [], exact: ['dms.licdn.com', 'media.licdn.com']}
  };

  const TIKTOK_VIDEO_HOST_RE = /^(?:v\d+[a-z0-9-]*|pull-[a-z0-9-]+)(?:\.[a-z0-9]{2,8})?\.tiktok\.com$/i;

  const THUMB_RULES = {
    instagram: {suffixes: ['cdninstagram.com', 'fbcdn.net'], exact: []},
    facebook: {suffixes: ['fbcdn.net', 'fbsbx.com'], exact: []},
    threads: {suffixes: ['cdninstagram.com', 'fbcdn.net'], exact: []},
    tiktok: MEDIA_RULES.tiktok,
    reddit: {
      suffixes: ['redditmedia.com', 'redditstatic.com'],
      exact: ['i.redd.it', 'preview.redd.it', 'external-preview.redd.it', 'packaged-media.redd.it', 'v.redd.it']
    },
    bsky: {suffixes: [], exact: ['video.bsky.app', 'video.cdn.bsky.app', 'cdn.bsky.app']},
    pinterest: {suffixes: ['pinimg.com'], exact: []},
    linkedin: {suffixes: [], exact: ['media.licdn.com', 'dms.licdn.com', 'static.licdn.com']}
  };

  const BLOCKED_EXT_RE = /\.(?:ts|m4s|mpd|m4a|mp3|aac|ogg|opus|wav|flac|jpe?g|png|webp|avif|gif|svg|ico|vtt|srt|css|js|mjs|html|htm|json|xml|txt|woff2?|ttf|otf)$/i;
  const BLOCKED_IMAGE_EXT_RE = /\.(?:svg|html?|xhtml|xml|js|mjs|cjs|css|json|txt|ico|vtt|srt|mp4|webm|m3u8|mpd|ts|m4s|m4a|mp3|aac|ogg|opus|wav|flac|woff2?|ttf|otf|pdf|zip)$/i;
  const AUDIO_PATH_RE = /(?:^|[/_.-])(?:dash_?audio|cmaf_?audio|audio_?only|audio_?\d+k?)(?:[/_.-]|$)|(?:^|\/)audio(?:\/|$)/i;
  const REDDIT_DASH_VIDEO_ONLY_RE = /^\/[^/]+\/(?:DASH|CMAF)_\d+\.mp4$/i;

  const cache = new Map();
  const seenScripts = new WeakSet();
  let requestedIds = null;
  let requestedKeys = null;

  function matchesRule(h, rule) {
    if (!rule || !h) return false;
    if (rule.exact.includes(h) || rule.suffixes.some(domain => matchesDomain(h, domain))) return true;
    if (rule === MEDIA_RULES.tiktok && TIKTOK_VIDEO_HOST_RE.test(h)) return true;
    return false;
  }

  function metaEfgTag(url) {
    const raw = url.searchParams.get('efg');
    if (!raw || raw.length > 2048) return '';
    try {
      const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
      const parsed = JSON.parse(atob(padded));
      return String(parsed?.vencode_tag || parsed?.encode_tag || '');
    } catch {
      return '';
    }
  }

  function isAudioOnlyEfg(url) {
    const tag = metaEfgTag(url);
    return /audio/i.test(tag) && !/(?:video|avc|hevc|vp9|h264|h265)/i.test(tag);
  }

  function isVideoMetaEfg(url) {
    const tag = metaEfgTag(url);
    return /(?:xpv_progressive|sve_(?:hd|sd)|video|avc|hevc|vp9|h264|h265)/i.test(tag);
  }

  function validMediaUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
      const url = new URL(value.trim().replace(/&amp;/gi, '&'));
      if (url.protocol !== 'https:' || url.username || url.password || !url.pathname || url.pathname === '/') return '';
      const h = url.hostname.toLowerCase();
      if (!matchesRule(h, MEDIA_RULES[site])) return '';
      if (url.searchParams.has('bytestart') || url.searchParams.has('byteend') || /[?&](?:bytestart|byteend)=/i.test(url.search)) return '';
      if (BLOCKED_EXT_RE.test(url.pathname)) return '';
      if (AUDIO_PATH_RE.test(url.pathname)) return '';
      const mime = String(url.searchParams.get('mime_type') || url.searchParams.get('mimetype') || url.searchParams.get('type') || '');
      if (/^(?:audio|image)(?:[/_-]|$)/i.test(mime)) return '';
      if (url.searchParams.get('is_audio') === '1' || /^(?:1|true)$/i.test(url.searchParams.get('audio_only') || '')) return '';
      if (isAudioOnlyEfg(url)) return '';
      const isVideoOrHlsMime = /^(?:video|application[_/-](?:vnd\.apple\.|x-)?mpegurl)/i.test(mime);
      const isMeta = site === 'instagram' || site === 'facebook' || site === 'threads';
      if (site === 'linkedin') {
        if (/\/dms\/image\//i.test(url.pathname)) return '';
        if (!/\.(?:mp4|m3u8)$/i.test(url.pathname) && !/\/(?:playlist\/vid|dms\/video|video)\b|mp4-\d+p/i.test(url.pathname)) return '';
      } else if (site === 'tiktok') {
        if (/~tplv-/i.test(url.pathname)) return '';
        if (!/\.(?:mp4|m3u8)$/i.test(url.pathname) && !/\/(?:video|aweme)\b/i.test(url.pathname) && !isVideoOrHlsMime) return '';
      } else if (isMeta) {
        if (!/\.(?:mp4|m3u8)$/i.test(url.pathname) && !isVideoOrHlsMime && !isVideoMetaEfg(url)) return '';
      } else if (!/\.(?:mp4|m3u8)$/i.test(url.pathname)) {
        return '';
      }
      return url.href;
    } catch {
      return '';
    }
  }

  function isImageFmt(fmt) {
    const f = String(fmt || '').toLowerCase().trim();
    return f === 'jpg' || f === 'jpeg' || f === 'webp' || f === 'png';
  }

  function imageFormatFromUrl(url, hint) {
    const f = String(hint || '').toLowerCase().trim();
    if (f === 'webp') return 'webp';
    if (f === 'png') return 'png';
    if (f === 'jpg' || f === 'jpeg') return 'jpg';
    const u = String(url || '');
    if (/\.webp(?:[?#]|$)/i.test(u) || /[?&](?:format|fm|f)=webp\b/i.test(u) || /~tplv-[^/?#]*\.webp/i.test(u)) return 'webp';
    if (/\.png(?:[?#]|$)/i.test(u) || /[?&](?:format|fm|f)=png\b/i.test(u) || /~tplv-[^/?#]*\.png/i.test(u)) return 'png';
    return 'jpg';
  }

  function validImageUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
      const url = new URL(value.trim().replace(/&amp;/gi, '&'));
      if (url.protocol !== 'https:' || url.username || url.password || !url.pathname || url.pathname === '/') return '';
      if (!matchesRule(url.hostname.toLowerCase(), THUMB_RULES[site])) return '';
      if (BLOCKED_IMAGE_EXT_RE.test(url.pathname)) return '';
      if (AUDIO_PATH_RE.test(url.pathname)) return '';
      const mime = String(url.searchParams.get('mime_type') || url.searchParams.get('mimetype') || url.searchParams.get('type') || '');
      if (/^(?:audio|video|text|application)(?:[/_-]|$)/i.test(mime) || /svg/i.test(mime)) return '';
      const fmtParam = String(url.searchParams.get('format') || url.searchParams.get('fm') || '');
      if (/^(?:svg|html?|xml|js|css|mp4|webm|m3u8)$/i.test(fmtParam)) return '';
      return url.href.slice(0, 2048);
    } catch {
      return '';
    }
  }

  function validThumbUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
      const url = new URL(value.trim().replace(/&amp;/gi, '&'));
      if (url.protocol !== 'https:' || url.username || url.password) return '';
      if (!matchesRule(url.hostname.toLowerCase(), THUMB_RULES[site])) return '';
      return url.href.slice(0, 2048);
    } catch {
      return '';
    }
  }

  function formatFromUrl(url, hint) {
    if (/m3u8|hls|mpegurl/i.test(String(hint || '')) || /\.m3u8(?:[?#]|$)/i.test(url) || /[?&](?:mime_type|mimetype|type)=[^&]*mpegurl/i.test(String(url || ''))) return 'm3u8';
    if (/webm/i.test(String(hint || '')) || /\.webm(?:[?#]|$)/i.test(url)) return 'webm';
    return 'mp4';
  }

  function qualityHint(width, height, hint) {
    const w = Number(width) || 0, h = Number(height) || 0;
    if (w > 0 && h > 0) return Math.min(w, h);
    if (h > 0) return h;
    if (w > 0) return w;
    const text = String(hint || '');
    const m = text.match(/(?:^|[^0-9])(2160|1440|1080|720|540|480|360|240|144)p?(?:[^0-9]|$)/i);
    if (m) return Number(m[1]);
    if (/\bhd\b/i.test(text)) return 720;
    if (/\bsd\b/i.test(text)) return 360;
    return 'Auto';
  }

  function cleanTitle(value) {
    return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  }

  function isRedditDashOnly(url) {
    try {
      const u = new URL(url);
      return u.hostname.toLowerCase() === 'v.redd.it' && REDDIT_DASH_VIDEO_ONLY_RE.test(u.pathname);
    } catch {
      return false;
    }
  }

  function preferredPageUrl(prevUrl, nextUrl) {
    if (!nextUrl) return prevUrl || '';
    if (!prevUrl) return nextUrl;
    if (/\/stories\/highlights\/\d+\/\d+\/?$/i.test(prevUrl) && !/\/stories\/highlights\//i.test(nextUrl)) return prevUrl;
    if (/\/stories\/story\/\d+\/?$/i.test(nextUrl) && /\/stories\/[^/]+\/\d+\/?$/i.test(prevUrl)) return prevUrl;
    if (/^https:\/\/www\.facebook\.com\/stories\/[^/]+\/[^/]+\/?$/i.test(prevUrl) && /^https:\/\/www\.facebook\.com\/stories\/[^/]+\/?$/i.test(nextUrl)) return prevUrl;
    return nextUrl;
  }

  function upsertRecord(key, record) {
    if (!key || !record || !record.variants.length) return false;
    const prev = cache.get(key);
    const byUrl = new Map();
    for (const v of prev ? prev.variants : []) byUrl.set(v.videoUrl, v);
    let added = !prev;
    for (const v of record.variants) {
      const fmt = isImageFmt(v.format) ? imageFormatFromUrl(v.videoUrl, v.format) : v.format;
      const old = byUrl.get(v.videoUrl);
      if (!old || ((old.quality === 'Auto' || old.quality === 'Photo') && v.quality !== 'Auto' && v.quality !== 'Photo')) {
        byUrl.set(v.videoUrl, {
          videoUrl: v.videoUrl,
          quality: (v.quality !== 'Auto' && v.quality !== 'Photo') ? v.quality : (old?.quality ?? v.quality ?? 'Auto'),
          format: fmt,
          ...(isImageFmt(fmt) || v.mediaKind === 'image' ? {mediaKind: 'image'} : {})
        });
        added = true;
      }
    }
    let variants = [...byUrl.values()].slice(0, 24);
    const hasVideo = variants.some(v => !isImageFmt(v.format) && v.mediaKind !== 'image');
    if (hasVideo) {
      variants = variants.filter(v => !isImageFmt(v.format) && v.mediaKind !== 'image');
    }
    if (site === 'reddit' && variants.some(v => !isRedditDashOnly(v.videoUrl))) {
      variants = variants.filter(v => !isRedditDashOnly(v.videoUrl));
    }
    if (!variants.length) return false;

    const kind = record.kind || prev?.kind || '';
    const mediaKind = kind === 'story' ? (hasVideo ? 'video' : 'image') : (record.mediaKind || prev?.mediaKind || '');
    const bucketId = String(record.bucketId || prev?.bucketId || '').slice(0, 128);
    const user = String(record.user || prev?.user || '').slice(0, 128);
    const slideIndex = Number(record.slideIndex || prev?.slideIndex || 0);
    const slideCount = Number(record.slideCount || prev?.slideCount || 0);
    const pageUrl = String(preferredPageUrl(prev?.pageUrl || '', record.pageUrl || '')).slice(0, 512);

    const merged = {
      site,
      id: String(record.id || prev?.id || '').slice(0, 128),
      code: String(record.code || prev?.code || '').slice(0, 128),
      pageUrl,
      index: Number(record.index || prev?.index || 1),
      title: record.title || prev?.title || '',
      thumbnail: record.thumbnail || prev?.thumbnail || '',
      variants,
      ...(kind ? {kind} : {}),
      ...(mediaKind ? {mediaKind} : {}),
      ...(bucketId ? {bucketId} : {}),
      ...(user ? {user} : {}),
      ...(slideIndex > 0 ? {slideIndex} : {}),
      ...(slideCount > 0 ? {slideCount} : {})
    };
    if (
      !added &&
      prev &&
      prev.title === merged.title &&
      prev.thumbnail === merged.thumbnail &&
      prev.pageUrl === merged.pageUrl &&
      (prev.bucketId || '') === (merged.bucketId || '') &&
      (prev.user || '') === (merged.user || '') &&
      (prev.slideIndex || 0) === (merged.slideIndex || 0) &&
      (prev.slideCount || 0) === (merged.slideCount || 0) &&
      (prev.mediaKind || '') === (merged.mediaKind || '')
    ) return false;
    // Maintain strict LRU recency order.
    cache.delete(key);
    cache.set(key, merged);
    while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    return true;
  }

  function parsePayloadText(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT_BYTES) return [];
    const strip = s => s.replace(/^\uFEFF/, '').trim().replace(/^for\s*\(\s*;\s*;\s*\)\s*;\s*/, '').replace(/^\)\]\}'\s*/, '');
    const cleaned = strip(text);
    if (!cleaned) return [];
    try {
      const one = JSON.parse(cleaned);
      return one && typeof one === 'object' ? [one] : [];
    } catch {}
    const list = [];
    for (const rawLine of cleaned.split(/\r?\n/)) {
      if (list.length >= MAX_JSON_OBJECTS) break;
      const line = strip(rawLine);
      if (!line || (line[0] !== '{' && line[0] !== '[')) continue;
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object') list.push(obj);
      } catch {}
    }
    if (list.length) return list;

    let start = -1, depth = 0, inString = false, escaped = false;
    for (let i = 0; i < cleaned.length && list.length < MAX_JSON_OBJECTS; i++) {
      const ch = cleaned[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{' || ch === '[') {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === '}' || ch === ']') {
        if (depth > 0 && --depth === 0 && start >= 0) {
          try {
            const parsed = JSON.parse(cleaned.slice(start, i + 1));
            if (parsed && typeof parsed === 'object') list.push(parsed);
          } catch {}
          start = -1;
        }
      }
    }
    return list;
  }

  function extractMuxedDashVariants(xml) {
    if (typeof xml !== 'string' || xml.length < 40 || xml.length > 512 * 1024 || !xml.includes('<BaseURL')) return [];
    const out = [];
    const videoCodecRe = /(?:avc1|hvc1|hev1|vp09|vp9|av01)/i;
    const audioCodecRe = /(?:mp4a|opus|mp3|aac|vorbis)/i;
    for (const m of xml.matchAll(/<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi)) {
      const attrs = m[1] || '';
      const body = m[2] || '';
      const codecs = (attrs.match(/\bcodecs\s*=\s*["']([^"']+)["']/i)?.[1] || '');
      if (!videoCodecRe.test(codecs) || !audioCodecRe.test(codecs)) continue;
      const baseMatch = body.match(/<BaseURL[^>]*>([^<]+)<\/BaseURL>/i);
      if (!baseMatch) continue;
      const rawUrl = baseMatch[1].trim().replace(/&amp;/gi, '&');
      const videoUrl = validMediaUrl(rawUrl);
      if (!videoUrl) continue;
      const width = Number(attrs.match(/\bwidth\s*=\s*["'](\d+)["']/i)?.[1]) || 0;
      const height = Number(attrs.match(/\bheight\s*=\s*["'](\d+)["']/i)?.[1]) || 0;
      out.push({videoUrl, quality: qualityHint(width, height), format: formatFromUrl(videoUrl)});
      if (out.length >= 12) break;
    }
    return out;
  }

  function extractPolarisVariants(item) {
    const out = [];
    if (Array.isArray(item.video_versions)) {
      for (const v of item.video_versions.slice(0, 16)) {
        const videoUrl = validMediaUrl(v?.url || v?.src);
        if (videoUrl) out.push({videoUrl, quality: qualityHint(v.width, v.height, v.type), format: formatFromUrl(videoUrl)});
      }
    }
    if (Array.isArray(item.video_resources)) {
      for (const v of item.video_resources.slice(0, 16)) {
        const videoUrl = validMediaUrl(v?.src || v?.url);
        if (videoUrl) out.push({videoUrl, quality: qualityHint(v.config_width || v.width, v.config_height || v.height), format: formatFromUrl(videoUrl)});
      }
    }
    if (typeof item.video_url === 'string') {
      const videoUrl = validMediaUrl(item.video_url);
      if (videoUrl) {
        out.push({
          videoUrl,
          quality: qualityHint(item.dimensions?.width || item.original_width, item.dimensions?.height || item.original_height),
          format: 'mp4'
        });
      }
    }
    for (const hls of [item.video_hls_url, item.hls_url, item.hls_playlist_url, item.playback_url, item.manifest_url]) {
      if (typeof hls !== 'string') continue;
      if (hls !== item.video_hls_url && hls !== item.hls_url && hls !== item.hls_playlist_url && !/\.m3u8(?:[?#]|$)/i.test(hls)) continue;
      const videoUrl = validMediaUrl(hls);
      if (videoUrl) out.push({videoUrl, quality: 'Auto', format: 'm3u8'});
    }
    for (const dash of [item.video_dash_manifest, item.dash_manifest, item.dash_info?.video_dash_manifest]) {
      if (typeof dash === 'string') {
        for (const variant of extractMuxedDashVariants(dash)) out.push(variant);
      }
    }
    return out;
  }

  function extractPolarisThumb(item) {
    return validThumbUrl(
      item?.image_versions2?.candidates?.[0]?.url ||
      item?.display_url ||
      item?.thumbnail_src ||
      item?.poster ||
      ''
    );
  }

  function pickHighestResPolarisImage(item) {
    if (!item || typeof item !== 'object') return null;
    const candidates = [];
    if (Array.isArray(item.image_versions2?.candidates)) {
      for (const c of item.image_versions2.candidates.slice(0, 16)) {
        if (c && typeof c.url === 'string') {
          candidates.push({url: c.url, width: Number(c.width) || 0, height: Number(c.height) || 0});
        }
      }
    }
    if (Array.isArray(item.display_resources)) {
      for (const c of item.display_resources.slice(0, 16)) {
        if (c && typeof c.src === 'string') {
          candidates.push({url: c.src, width: Number(c.config_width || c.width) || 0, height: Number(c.config_height || c.height) || 0});
        }
      }
    }
    if (typeof item.display_url === 'string') {
      candidates.push({
        url: item.display_url,
        width: Number(item.dimensions?.width || item.original_width) || 0,
        height: Number(item.dimensions?.height || item.original_height) || 0
      });
    }
    let best = null;
    let bestScore = -1;
    for (const cand of candidates) {
      const url = validImageUrl(cand.url);
      if (!url) continue;
      const score = cand.width > 0 && cand.height > 0 ? cand.width * cand.height : Math.max(cand.width, cand.height);
      if (!best || score > bestScore) {
        bestScore = score;
        best = {
          videoUrl: url,
          quality: cand.width > 0 || cand.height > 0 ? qualityHint(cand.width, cand.height) : 'Photo',
          format: imageFormatFromUrl(url),
          mediaKind: 'image'
        };
      }
    }
    return best;
  }

  function captureInstagramStoryItem(item, {highlightId = '', containerUser = '', containerTitle = '', slideIndex = 0, slideCount = 0} = {}) {
    if (!item || typeof item !== 'object') return false;
    const pk = String(item.pk || item.id || '').split('_')[0];
    if (!/^\d{5,30}$/.test(pk)) return false;
    let variants = extractPolarisVariants(item);
    let mediaKind = 'video';
    if (!variants.length) {
      const photo = pickHighestResPolarisImage(item);
      if (!photo) return false;
      variants = [photo];
      mediaKind = 'image';
    }
    const user = String(containerUser || item.user?.username || item.owner?.username || '').replace(/[^A-Za-z0-9._-]/g, '');
    const pageUrl = highlightId
      ? `https://www.instagram.com/stories/highlights/${highlightId}/${pk}/`
      : `https://www.instagram.com/stories/${user || 'story'}/${pk}/`;
    const thumbnail = mediaKind === 'image' ? variants[0].videoUrl : extractPolarisThumb(item);
    return upsertRecord(`instagram:story:${pk}`, {
      id: pk,
      code: pk,
      pageUrl,
      index: 1,
      kind: 'story',
      mediaKind,
      bucketId: highlightId,
      user,
      slideIndex,
      slideCount,
      title: cleanTitle(item.caption?.text || item.accessibility_caption || containerTitle || (user ? `${user} story` : 'Story')),
      thumbnail,
      variants
    });
  }

  function captureInstagramOrThreadsNode(obj, capturedStoryItems) {
    let changed = false;
    // Instagram Stories & Highlights containers:
    // REST (/api/v1/feed/reels_media/, /api/v1/feed/reels_tray/) AND
    // GraphQL (xdt_api__v1__feed__reels_media__connection -> edges[].node)
    if (site === 'instagram' && Array.isArray(obj.items) && obj.items.length) {
      const highlightMatch = String(obj.id || '').match(/^highlight:(\d+)$/i);
      const isHighlight = Boolean(highlightMatch || obj.reel_type === 'highlight_reel');
      const highlightId = highlightMatch
        ? highlightMatch[1]
        : (isHighlight && /^\d+$/.test(String(obj.id || '')) ? String(obj.id) : '');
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
      const containerUser = String(obj.user?.username || obj.owner?.username || '').replace(/[^A-Za-z0-9._-]/g, '');
      const hasUserHeader = Boolean(containerUser || obj.user?.pk || obj.owner?.pk);
      if (isExplicitStoryContainer || hasUserHeader) {
        const containerTitle = typeof obj.title === 'string' ? obj.title : '';
        const list = obj.items.slice(0, 64);
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          if (!item || typeof item !== 'object') continue;
          if (item.product_type === 'feed' || item.product_type === 'clips' || item.product_type === 'carousel_container') continue;
          const looksLikeStoryItem = isExplicitStoryContainer ||
            item.product_type === 'story' ||
            item.expiring_at != null ||
            (!item.code && !item.shortcode);
          if (!looksLikeStoryItem) continue;
          if (captureInstagramStoryItem(item, {
            highlightId,
            containerUser,
            containerTitle,
            slideIndex: i + 1,
            slideCount: list.length
          })) changed = true;
          capturedStoryItems?.add(item);
        }
      }
    }

    // Standalone Instagram Story item (not already captured from a parent Story container)
    if (
      site === 'instagram' &&
      !capturedStoryItems?.has(obj) &&
      (obj.product_type === 'story' || (obj.expiring_at != null && !obj.code && !obj.shortcode))
    ) {
      if (captureInstagramStoryItem(obj)) changed = true;
      return changed;
    }

    const code = String(obj.code || obj.shortcode || '');
    if (!code || !/^[A-Za-z0-9_-]{5,64}$/.test(code)) return changed;
    const caption = cleanTitle(
      obj.caption?.text ||
      obj.edge_media_to_caption?.edges?.[0]?.node?.text ||
      obj.text_post_app_info?.text ||
      obj.text ||
      obj.title ||
      ''
    );
    const user = String(obj.user?.username || obj.owner?.username || '').replace(/[^A-Za-z0-9._-]/g, '');
    const carousel = Array.isArray(obj.carousel_media)
      ? obj.carousel_media
      : Array.isArray(obj.edge_sidecar_to_children?.edges)
        ? obj.edge_sidecar_to_children.edges.map(e => e?.node).filter(Boolean)
        : null;

    const buildUrl = idx => {
      if (site === 'threads') {
        const base = user ? `@${user}/post/${code}` : `t/${code}`;
        return `https://www.threads.net/${base}${idx > 1 ? `?img_index=${idx}` : ''}`;
      }
      const isReel = obj.product_type === 'clips' || obj.media_type === 'REEL' || obj.is_reel;
      const prefix = isReel && idx === 1 ? 'reel' : 'p';
      return `https://www.instagram.com/${prefix}/${code}/${idx > 1 ? `?img_index=${idx}` : ''}`;
    };

    if (carousel && carousel.length) {
      for (let i = 0; i < Math.min(carousel.length, 10); i++) {
        const slide = carousel[i];
        const variants = extractPolarisVariants(slide);
        if (!variants.length) continue;
        const idx = i + 1;
        const key = `${site}:${code}:${idx}`;
        if (upsertRecord(key, {
          id: code,
          code,
          pageUrl: buildUrl(idx),
          index: idx,
          title: caption,
          thumbnail: extractPolarisThumb(slide),
          variants
        })) changed = true;
      }
      return changed;
    }

    const variants = extractPolarisVariants(obj);
    if (variants.length) {
      const key = `${site}:${code}:1`;
      if (upsertRecord(key, {
        id: code,
        code,
        pageUrl: buildUrl(1),
        index: 1,
        title: caption,
        thumbnail: extractPolarisThumb(obj),
        variants
      })) changed = true;
    }
    return changed;
  }

  function collectFbVariants(node, out, depth = 0, seen = new WeakSet()) {
    if (!node || typeof node !== 'object' || depth > 6 || seen.has(node)) return;
    seen.add(node);
    const w = Number(node.original_width || node.width) || 0;
    const h = Number(node.original_height || node.height) || 0;
    const hdQ = h >= 720 ? qualityHint(w, h) : 720;
    const sdQ = h > 0 && h < 720 ? qualityHint(w, h) : 360;
    for (const [field, q, fmt] of [
      ['browser_native_hd_url', hdQ, 'mp4'],
      ['playable_url_quality_hd', hdQ, 'mp4'],
      ['hd_src_no_ratelimit', hdQ, 'mp4'],
      ['hd_src', hdQ, 'mp4'],
      ['browser_native_sd_url', sdQ, 'mp4'],
      ['playable_url', sdQ, 'mp4'],
      ['sd_src_no_ratelimit', sdQ, 'mp4'],
      ['sd_src', sdQ, 'mp4'],
      ['hls_url', 'Auto', 'm3u8'],
      ['hls_playlist_url', 'Auto', 'm3u8']
    ]) {
      const videoUrl = validMediaUrl(node[field]);
      if (videoUrl) out.push({videoUrl, quality: q, format: formatFromUrl(videoUrl, fmt)});
    }
    if (Array.isArray(node.progressive_urls)) {
      for (const entry of node.progressive_urls.slice(0, 16)) {
        const videoUrl = validMediaUrl(entry?.progressive_url || entry?.url);
        if (!videoUrl) continue;
        const meta = entry.metadata || {};
        out.push({videoUrl, quality: qualityHint(meta.width, meta.height, meta.quality || entry.quality), format: 'mp4'});
      }
    }
    if (Array.isArray(node.dash_manifests)) {
      for (const entry of node.dash_manifests.slice(0, 8)) {
        if (typeof entry?.manifest_xml === 'string') {
          for (const variant of extractMuxedDashVariants(entry.manifest_xml)) out.push(variant);
        }
      }
    }
    for (const dash of [node.dash_manifest, node.dash_manifest_xml_string, node.video_dash_manifest]) {
      if (typeof dash === 'string') {
        for (const variant of extractMuxedDashVariants(dash)) out.push(variant);
      }
    }
    const parentId = String(node.video_id || node.videoId || node.playable_id || node.id || '');
    for (const k of ['videoDeliveryLegacyFields', 'videoDeliveryResponseFragment', 'videoDeliveryResponseResult', 'playable_video', 'video_data', 'short_form_video_context', 'video_grid_renderer']) {
      const child = node[k];
      if (!child || typeof child !== 'object') continue;
      if (k !== 'playable_video' && !currentFbStoryBucket()) {
        const childId = String(child.id || child.video_id || '');
        if (childId && parentId && /^\d{4,25}$/.test(childId) && /^\d{4,25}$/.test(parentId) && childId !== parentId) continue;
      }
      collectFbVariants(child, out, depth + 1, seen);
    }
  }

  function collectFbAttachmentMedia(card) {
    const out = [];
    const push = node => {
      if (node && typeof node === 'object') out.push(node);
    };
    if (Array.isArray(card.attachments)) {
      for (const att of card.attachments.slice(0, 16)) {
        if (!att || typeof att !== 'object') continue;
        push(att.media);
        push(att.styles?.attachment?.media);
        const subLists = [
          att.subattachments,
          att.subattachments?.nodes,
          Array.isArray(att.subattachments?.edges) ? att.subattachments.edges.map(e => e?.node) : null,
          att.styles?.attachment?.all_subattachments?.nodes
        ];
        for (const list of subLists) {
          if (!Array.isArray(list)) continue;
          for (const sub of list.slice(0, 16)) {
            if (!sub || typeof sub !== 'object') continue;
            push(sub.media || sub);
          }
        }
      }
    }
    push(card.media);
    push(card.video);
    return out;
  }

  function pickHighestResFbPhoto(nodes) {
    const candidates = [];
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      for (const field of ['full_width_image', 'viewer_image', 'photo_image', 'image', 'large_share_image', 'preview_image']) {
        const val = node[field];
        if (!val) continue;
        if (typeof val === 'string') {
          candidates.push({url: val, width: Number(node.original_width || node.width) || 0, height: Number(node.original_height || node.height) || 0});
        } else if (typeof val === 'object') {
          const u = val.uri || val.url;
          if (typeof u === 'string') {
            candidates.push({url: u, width: Number(val.width || node.original_width || node.width) || 0, height: Number(val.height || node.original_height || node.height) || 0});
          }
        }
      }
    }
    let best = null;
    let bestScore = -1;
    for (const cand of candidates) {
      const url = validImageUrl(cand.url);
      if (!url) continue;
      const score = cand.width > 0 && cand.height > 0 ? cand.width * cand.height : Math.max(cand.width, cand.height);
      if (!best || score > bestScore) {
        bestScore = score;
        best = {
          videoUrl: url,
          quality: cand.width > 0 || cand.height > 0 ? qualityHint(cand.width, cand.height) : 'Photo',
          format: imageFormatFromUrl(url),
          mediaKind: 'image'
        };
      }
    }
    return best;
  }

  function currentFbStoryBucket() {
    try {
      const m = String(location.pathname || '').match(/^\/stories\/([A-Za-z0-9._~=%+-]{2,160})(?:\/|$)/);
      if (m && m[1].toLowerCase() !== 'create') return m[1];
    } catch {}
    return '';
  }

  function captureFacebookStoryCard(card, {bucketId = '', user = '', slideIndex = 0, slideCount = 0} = {}) {
    if (!card || typeof card !== 'object') return false;
    const rawId = String(card.id || card.story_card_id || '');
    if (!/^[A-Za-z0-9_=%+-]{4,160}$/.test(rawId)) return false;
    const mediaNodes = collectFbAttachmentMedia(card);
    const variants = [];
    collectFbVariants(card, variants);
    for (const m of mediaNodes) collectFbVariants(m, variants);
    let mediaKind = 'video';
    if (!variants.length) {
      const photo = pickHighestResFbPhoto([card, ...mediaNodes]);
      if (!photo) return false;
      variants.push(photo);
      mediaKind = 'image';
    }
    let resolvedBucket = bucketId;
    if (!resolvedBucket) {
      for (const field of [card.permalink_url, card.url]) {
        if (typeof field !== 'string') continue;
        const m = field.match(/\/stories\/([A-Za-z0-9._~=%+-]{2,160})\/[A-Za-z0-9_=%+-]{4,160}/);
        if (m && m[1].toLowerCase() !== 'create') {
          resolvedBucket = m[1];
          break;
        }
      }
    }
    if (!resolvedBucket) resolvedBucket = currentFbStoryBucket();
    const resolvedUser = cleanTitle(user || card.story_bucket_owner?.name || card.owner?.name || card.actors?.[0]?.name || '').slice(0, 128);
    const title = cleanTitle(
      card.title?.text ||
      (typeof card.title === 'string' ? card.title : '') ||
      card.message?.text ||
      card.accessibility_caption ||
      mediaNodes.find(m => m?.title?.text || m?.accessibility_caption)?.title?.text ||
      mediaNodes.find(m => m?.accessibility_caption)?.accessibility_caption ||
      (resolvedUser ? `${resolvedUser} story` : 'Facebook Story')
    );
    const thumbnail = mediaKind === 'image'
      ? variants[0].videoUrl
      : validThumbUrl(
        card.preferred_thumbnail?.image?.uri ||
        card.thumbnailImage?.uri ||
        card.poster_image?.uri ||
        card.preview_image?.uri ||
        mediaNodes.map(m =>
          m?.preferred_thumbnail?.image?.uri ||
          m?.thumbnailImage?.uri ||
          m?.poster_image?.uri ||
          m?.preview_image?.uri ||
          m?.image?.uri ||
          m?.photo_image?.uri ||
          m?.viewer_image?.uri ||
          m?.full_width_image?.uri ||
          ''
        ).find(Boolean) ||
        ''
      );
    const pageUrl = resolvedBucket
      ? `https://www.facebook.com/stories/${resolvedBucket}/${rawId}/`
      : `https://www.facebook.com/stories/${rawId}/`;
    return upsertRecord(`facebook:story:${rawId}`, {
      id: rawId,
      code: rawId,
      pageUrl,
      index: 1,
      kind: 'story',
      mediaKind,
      bucketId: resolvedBucket,
      user: resolvedUser,
      slideIndex,
      slideCount,
      title,
      thumbnail,
      variants
    });
  }

  function captureFacebookNode(obj, capturedFbStoryCards) {
    let changed = false;

    // Facebook Stories buckets: unified_stories.edges[].node / unified_stories.nodes[]
    const unified = obj.unified_stories;
    const cards = Array.isArray(unified?.edges)
      ? unified.edges.map(e => e?.node).filter(Boolean)
      : Array.isArray(unified?.nodes)
        ? unified.nodes.filter(Boolean)
        : null;
    if (cards && cards.length) {
      const rawBucketId = String(obj.id || obj.bucket_id || '');
      const ownerId = String(obj.story_bucket_owner?.id || obj.owner?.id || '');
      const activeBucket = currentFbStoryBucket();
      const bucketId = (activeBucket && (activeBucket === rawBucketId || activeBucket === ownerId))
        ? activeBucket
        : (rawBucketId || ownerId);
      const user = String(obj.story_bucket_owner?.name || obj.story_bucket_owner?.short_name || obj.owner?.name || '');
      const list = cards.slice(0, 64);
      for (let i = 0; i < list.length; i++) {
        const card = list[i];
        if (!card || typeof card !== 'object') continue;
        if (captureFacebookStoryCard(card, {bucketId, user, slideIndex: i + 1, slideCount: list.length})) {
          changed = true;
        }
        capturedFbStoryCards?.add(card);
      }
      capturedFbStoryCards?.add(obj);
      if (obj.story_bucket_owner && typeof obj.story_bucket_owner === 'object') capturedFbStoryCards?.add(obj.story_bucket_owner);
      if (obj.owner && typeof obj.owner === 'object') capturedFbStoryCards?.add(obj.owner);
      return changed;
    }

    // Standalone Facebook Story card (base64 ID or explicit Story card markers)
    const rawStoryId = String(obj.id || obj.story_card_id || '');
    const isBucketOrOwner = Boolean(
      obj.unified_stories ||
      obj.story_bucket_owner ||
      obj.__typename === 'User' ||
      obj.__typename === 'Page'
    );
    if (
      !isBucketOrOwner &&
      !capturedFbStoryCards?.has(obj) &&
      /^[A-Za-z0-9_=%+-]{4,160}$/.test(rawStoryId)
    ) {
      const storyUrlStr = String(obj.permalink_url || obj.url || '');
      const hasCardStoryUrl = /\/stories\/[A-Za-z0-9._~=%+-]{2,160}\/[A-Za-z0-9_=%+-]{4,160}(?:\/|$|[?#])/i.test(storyUrlStr);
      const explicitStoryCard = Boolean(
        obj.story_card_info ||
        obj.story_card_seen_state ||
        obj.story_default_background ||
        obj.story_overlays ||
        obj.is_story_card ||
        hasCardStoryUrl
      );
      const onStoryPageCard = Boolean(
        currentFbStoryBucket() &&
        Array.isArray(obj.attachments) &&
        /[A-Za-z]/.test(rawStoryId)
      );
      if (explicitStoryCard || onStoryPageCard) {
        if (captureFacebookStoryCard(obj)) changed = true;
        capturedFbStoryCards?.add(obj);
      }
    }

    const id = String(obj.video_id || obj.videoId || obj.playable_id || obj.id || '');
    if (!/^\d{4,25}$/.test(id)) return changed;
    const variants = [];
    collectFbVariants(obj, variants);
    if (!variants.length) return changed;
    const title = cleanTitle(obj.title?.text || (typeof obj.title === 'string' ? obj.title : '') || obj.name || obj.message?.text || obj.savable_description?.text || '');
    const thumbnail = validThumbUrl(
      obj.preferred_thumbnail?.image?.uri ||
      obj.thumbnailImage?.uri ||
      obj.poster_image?.uri ||
      obj.preview_image?.uri ||
      obj.thumbnail_url ||
      ''
    );
    const isReel = Boolean(obj.is_reel || /\/reel\//i.test(String(obj.permalink_url || obj.url || '')));
    const pageUrl = isReel ? `https://www.facebook.com/reel/${id}` : `https://www.facebook.com/watch/?v=${id}`;
    if (upsertRecord(`facebook:${id}`, {id, code: id, pageUrl, index: 1, title, thumbnail, variants})) changed = true;
    return changed;
  }

  function firstTikTokUrl(val) {
    if (typeof val === 'string') return validMediaUrl(val);
    const list = Array.isArray(val)
      ? val
      : Array.isArray(val?.urlList)
        ? val.urlList
        : Array.isArray(val?.UrlList)
          ? val.UrlList
          : Array.isArray(val?.url_list)
            ? val.url_list
            : [];
    for (const u of list) {
      const valid = validMediaUrl(u);
      if (valid) return valid;
    }
    return '';
  }

  function firstTikTokImageUrl(val) {
    if (typeof val === 'string') return validImageUrl(val);
    const list = Array.isArray(val)
      ? val
      : Array.isArray(val?.urlList)
        ? val.urlList
        : Array.isArray(val?.UrlList)
          ? val.UrlList
          : Array.isArray(val?.url_list)
            ? val.url_list
            : [];
    for (const u of list) {
      const valid = validImageUrl(u);
      if (valid) return valid;
    }
    return '';
  }

  function captureTikTokNode(obj) {
    const id = String(obj.id || obj.aweme_id || obj.itemId || '');
    if (!/^\d{5,25}$/.test(id)) return false;
    const isStory = Boolean(
      obj.isStory ||
      obj.is_story ||
      obj.story_ttl ||
      Number(obj.aweme_type) === 40 ||
      Number(obj.awemeType) === 40
    );
    const video = obj.video && typeof obj.video === 'object' ? obj.video : null;
    if (!video && !isStory) return false;

    const variants = [];
    if (video) {
      const baseQ = qualityHint(video.width, video.height, video.ratio);
      const bitrates = Array.isArray(video.bitrateInfo) ? video.bitrateInfo : Array.isArray(video.bit_rate) ? video.bit_rate : [];
      for (const entry of bitrates.slice(0, 16)) {
        const playAddr = entry?.PlayAddr || entry?.play_addr;
        const videoUrl = firstTikTokUrl(playAddr);
        if (!videoUrl) continue;
        const q = qualityHint(playAddr?.Width || playAddr?.width || video.width, playAddr?.Height || playAddr?.height || video.height, entry?.GearName || entry?.gear_name);
        variants.push({videoUrl, quality: q !== 'Auto' ? q : baseQ, format: formatFromUrl(videoUrl)});
      }
      for (const field of [video.playAddr, video.play_addr, video.PlayAddrStruct, video.play_addr_struct, video.downloadAddr, video.download_addr, video.PlayAddrHls, video.play_addr_hls, video.hls_url]) {
        const videoUrl = firstTikTokUrl(field);
        if (videoUrl) variants.push({videoUrl, quality: baseQ, format: formatFromUrl(videoUrl, field === video.PlayAddrHls || field === video.play_addr_hls || field === video.hls_url ? 'm3u8' : '')});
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
        const q = qualityHint(img.imageWidth || img.width, img.imageHeight || img.height);
        variants.push({videoUrl: imgUrl, quality: q !== 'Auto' ? q : 'Photo', format: imageFormatFromUrl(imgUrl), mediaKind: 'image'});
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
      : validThumbUrl(
        (typeof video?.originCover === 'string' ? video.originCover : video?.originCover?.url_list?.[0]) ||
        (typeof video?.cover === 'string' ? video.cover : video?.cover?.url_list?.[0]) ||
        ''
      );
    return upsertRecord(`tiktok:${id}`, {
      id,
      code: id,
      pageUrl,
      index: 1,
      title: cleanTitle(obj.desc || obj.title || ''),
      thumbnail,
      variants,
      ...(isStory ? {kind: 'story', mediaKind, user: author} : {})
    });
  }

  function captureRedditNode(obj) {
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
        const videoUrl = validMediaUrl(perm?.source?.url);
        if (videoUrl) variants.push({videoUrl, quality: qualityHint(perm.source.dimensions?.width, perm.source.dimensions?.height, videoUrl), format: 'mp4'});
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
      const hls = validMediaUrl(String(rv.hls_url || '').replace(/&amp;/gi, '&'));
      if (hls) variants.push({videoUrl: hls, quality: 'Auto', format: 'm3u8'});
      const fb = validMediaUrl(String(rv.fallback_url || '').replace(/&amp;/gi, '&'));
      if (fb) variants.push({videoUrl: fb, quality: qualityHint(rv.width, rv.height, fb), format: 'mp4'});
    }
    if (!variants.length) return false;
    const thumbnail = validThumbUrl(obj.preview?.images?.[0]?.source?.url || (typeof obj.thumbnail === 'string' ? obj.thumbnail : ''));
    return upsertRecord(`reddit:${id}`, {
      id,
      code: id,
      pageUrl: `https://www.reddit.com/comments/${id}/`,
      index: 1,
      title: cleanTitle(obj.title || ''),
      thumbnail,
      variants
    });
  }

  function captureBskyNode(obj) {
    if (typeof obj.uri !== 'string') return false;
    const m = obj.uri.match(/^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._~-]+)$/);
    if (!m) return false;
    const embed = obj.embed?.$type === 'app.bsky.embed.video#view'
      ? obj.embed
      : obj.embed?.media?.$type === 'app.bsky.embed.video#view'
        ? obj.embed.media
        : null;
    if (!embed) return false;
    const videoUrl = validMediaUrl(embed.playlist);
    if (!videoUrl) return false;
    const actor = String(obj.author?.handle || m[1]).toLowerCase();
    const did = m[1].toLowerCase();
    const rkey = m[2];
    const title = cleanTitle(obj.record?.text || embed.alt || '');
    const thumbnail = validThumbUrl(embed.thumbnail || '');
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

  function capturePinterestNode(obj) {
    const id = String(obj.id || obj.entityId || obj.pin_id || '');
    if (!/^\d{5,30}$/.test(id)) return false;
    const variants = [];
    let thumb = validThumbUrl(obj.images?.orig?.url || obj.images?.['736x']?.url || obj.image_large_url || '');
    const addVideoList = vl => {
      if (!vl || typeof vl !== 'object') return;
      for (const [k, entry] of Object.entries(vl)) {
        const videoUrl = validMediaUrl(entry?.url);
        if (!videoUrl) continue;
        if (!thumb && entry.thumbnail) thumb = validThumbUrl(entry.thumbnail);
        variants.push({videoUrl, quality: qualityHint(entry.width, entry.height, k), format: formatFromUrl(videoUrl, /hls/i.test(k) ? 'm3u8' : '')});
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
    const title = cleanTitle(obj.grid_title || obj.title || obj.closeup_unified_title || obj.description || '');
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

  function collectLinkedInNodeVariants(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.progressiveStreams)) {
      for (const s of node.progressiveStreams.slice(0, 16)) {
        const locs = Array.isArray(s?.streamingLocations) ? s.streamingLocations.map(l => l?.url) : [];
        if (typeof s?.url === 'string') locs.push(s.url);
        const q = qualityHint(s?.width, s?.height, s?.mediaType);
        for (const raw of locs) {
          const videoUrl = validMediaUrl(raw);
          if (videoUrl) out.push({videoUrl, quality: q, format: 'mp4'});
        }
      }
    }
    if (Array.isArray(node.adaptiveStreams)) {
      for (const s of node.adaptiveStreams.slice(0, 8)) {
        if (s?.protocol && !/^hls$/i.test(String(s.protocol))) continue;
        for (const pl of Array.isArray(s?.masterPlaylists) ? s.masterPlaylists : []) {
          const videoUrl = validMediaUrl(pl?.url);
          if (videoUrl) out.push({videoUrl, quality: 'Auto', format: 'm3u8'});
        }
      }
    }
  }

  function captureLinkedInIncluded(included) {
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
        if (!thumb && typeof mediaObj.thumbnail === 'string') thumb = validThumbUrl(mediaObj.thumbnail);
      }
      if (variants.length) {
        if (upsertRecord(`linkedin:${id}`, {
          id,
          code: id,
          pageUrl: `https://www.linkedin.com/feed/update/urn:li:${urnType}:${id}/`,
          index: 1,
          title: cleanTitle(item.commentary?.text?.text || item.title || ''),
          thumbnail: thumb,
          variants
        })) changed = true;
      }
    }
    return changed;
  }

  function captureLinkedInNode(obj) {
    let changed = false;
    if (Array.isArray(obj.included) && captureLinkedInIncluded(obj.included)) changed = true;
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
          const thumb = validThumbUrl(obj.thumbnailUrl || obj.poster || '');
          if (upsertRecord(`linkedin:${id}`, {
            id,
            code: id,
            pageUrl: `https://www.linkedin.com/feed/update/urn:li:${urnType}:${id}/`,
            index: 1,
            title: cleanTitle(obj.commentary?.text?.text || obj.name || obj.description || obj.title || ''),
            thumbnail: thumb,
            variants
          })) changed = true;
        }
      }
    } else if (obj['@type'] === 'VideoObject' && typeof obj.contentUrl === 'string') {
      const videoUrl = validMediaUrl(obj.contentUrl);
      const idMatch = String(obj.url || location.href).match(/(?:urn:li:(?:activity|ugcPost|share):|-(?:(?:activity|ugcPost|share)-)?)(\d{8,25})/);
      if (videoUrl && idMatch) {
        const id = idMatch[1];
        const thumb = validThumbUrl(Array.isArray(obj.thumbnailUrl) ? obj.thumbnailUrl[0] : (obj.thumbnailUrl || ''));
        if (upsertRecord(`linkedin:${id}`, {
          id,
          code: id,
          pageUrl: `https://www.linkedin.com/feed/update/urn:li:activity:${id}/`,
          index: 1,
          title: cleanTitle(obj.name || obj.description || ''),
          thumbnail: thumb,
          variants: [{videoUrl, quality: qualityHint(obj.width, obj.height, videoUrl), format: formatFromUrl(videoUrl)}]
        })) changed = true;
      }
    }
    return changed;
  }

  function publish() {
    const selected = new Map();
    if (requestedKeys?.length) {
      for (const k of requestedKeys) {
        const rec = cache.get(k);
        if (rec) selected.set(k, rec);
      }
    }
    if (requestedIds?.length) {
      const idSet = new Set(requestedIds);
      const lowerIdSet = new Set(requestedIds.map(v => String(v).toLowerCase()));
      for (const [k, rec] of cache) {
        if (
          idSet.has(rec.id) ||
          (rec.code && idSet.has(rec.code)) ||
          (rec.bucketId && (idSet.has(rec.bucketId) || lowerIdSet.has(String(rec.bucketId).toLowerCase()))) ||
          (rec.user && lowerIdSet.has(String(rec.user).toLowerCase()))
        ) {
          selected.set(k, rec);
        }
      }
    }
    // Also include recent sanitized entries (newest first) so Reels/TikTok/Stories
    // players without DOM permalink anchors can match by poster thumbnail.
    const recent = [...cache.entries()].reverse();
    for (const [k, rec] of recent) {
      if (selected.size >= 64) break;
      if (!selected.has(k)) selected.set(k, rec);
    }
    const posts = [...selected.values()];
    let payload = JSON.stringify({posts});
    while (payload.length > MAX_PUBLISH_BYTES && posts.length > 1) {
      posts.pop();
      payload = JSON.stringify({posts});
    }
    if (payload.length <= MAX_PUBLISH_BYTES) {
      document.dispatchEvent(new CustomEvent(RESPONSE_EVENT, {detail: payload}));
    }
  }

  function captureObjects(objects) {
    if (!Array.isArray(objects) || !objects.length) return;
    const seen = new WeakSet();
    const capturedStoryItems = new WeakSet();
    const capturedFbStoryCards = new WeakSet();
    const pending = objects.map(value => ({value, depth: 0}));
    let visited = 0;
    let changed = false;

    while (pending.length && visited++ < MAX_VISITED) {
      const {value, depth} = pending.pop();
      if (!value || typeof value !== 'object' || depth > MAX_DEPTH || seen.has(value)) continue;
      seen.add(value);

      if (!Array.isArray(value)) {
        if ((site === 'instagram' || site === 'threads') && captureInstagramOrThreadsNode(value, capturedStoryItems)) changed = true;
        else if (site === 'facebook' && captureFacebookNode(value, capturedFbStoryCards)) changed = true;
        else if (site === 'tiktok' && captureTikTokNode(value)) changed = true;
        else if (site === 'reddit' && captureRedditNode(value)) changed = true;
        else if (site === 'bsky' && captureBskyNode(value)) changed = true;
        else if (site === 'pinterest' && capturePinterestNode(value)) changed = true;
        else if (site === 'linkedin' && captureLinkedInNode(value)) changed = true;
      }

      if (Array.isArray(value)) {
        for (let i = value.length - 1; i >= 0; i--) {
          const child = value[i];
          if (child && typeof child === 'object') pending.push({value: child, depth: depth + 1});
        }
      } else {
        const entries = Object.entries(value);
        for (let i = entries.length - 1; i >= 0; i--) {
          const [key, child] = entries[i];
          if (SKIPPED_BOILERPLATE_KEYS.has(key)) continue;
          if (child && typeof child === 'object') pending.push({value: child, depth: depth + 1});
        }
      }
    }

    if (changed) publish();
  }

  function captureText(text) {
    const objects = parsePayloadText(text);
    if (objects.length) captureObjects(objects);
  }

  function isObservedScript(node) {
    if (!node || node.nodeType !== 1 || node.tagName !== 'SCRIPT') return false;
    const type = String(node.getAttribute('type') || '').toLowerCase();
    const id = String(node.id || '');
    return (
      type === 'application/json' ||
      type === 'application/ld+json' ||
      node.hasAttribute('data-sjs') ||
      id === '__UNIVERSAL_DATA_FOR_REHYDRATION__' ||
      id === 'SIGI_STATE' ||
      id === '__PWS_INITIAL_PROPS__' ||
      id === '__NEXT_DATA__'
    );
  }

  function inspectScript(node) {
    if (!isObservedScript(node) || seenScripts.has(node)) return;
    const text = node.textContent || '';
    if (!text.trim()) return;
    const ready = document.readyState !== 'loading';
    const objects = parsePayloadText(text);
    if (ready) seenScripts.add(node);
    if (objects.length) captureObjects(objects);
  }

  function scanScripts(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const selector = 'script[type="application/json"],script[type="application/ld+json"],script[data-sjs],script#__UNIVERSAL_DATA_FOR_REHYDRATION__,script#SIGI_STATE,script#__PWS_INITIAL_PROPS__,script#__NEXT_DATA__';
    for (const script of root.querySelectorAll(selector)) inspectScript(script);
  }

  function apiUrl(value) {
    if (!value) return false;
    try {
      const rawUrl = typeof value === 'string' ? value : (value.url || value.href || '');
      if (!rawUrl) return false;
      const url = new URL(rawUrl, location.href);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
      const h = url.hostname.toLowerCase();
      const p = url.pathname;
      if (site === 'instagram') return matchesDomain(h, 'instagram.com') && /^\/(?:graphql|api\/v1\/|api\/graphql|ajax\/)/i.test(p);
      if (site === 'facebook') return matchesDomain(h, 'facebook.com') && /^\/(?:api\/graphql|graphql|ajax\/|watch\/|video\/|stories\/)/i.test(p);
      if (site === 'threads') return (matchesDomain(h, 'threads.net') || matchesDomain(h, 'threads.com') || matchesDomain(h, 'instagram.com')) && /^\/(?:api\/graphql|graphql|ajax\/|api\/v1\/)/i.test(p);
      if (site === 'tiktok') return matchesDomain(h, 'tiktok.com') && /^\/(?:api|aweme|node\/share|webapp)\//i.test(p);
      if (site === 'reddit') return matchesDomain(h, 'reddit.com') && (/(?:^\/(?:svc\/shreddit\/|api\/|comments\/)|\.json$)/i.test(p) || h.startsWith('gql'));
      if (site === 'bsky') return /^\/xrpc\/app\.bsky\.(?:feed|unspecced|actor)\./i.test(p);
      if (site === 'pinterest') return PINTEREST_HOST_RE.test(h) && /^\/(?:resource\/|_\/graphql|graphql)/i.test(p);
      if (site === 'linkedin') return matchesDomain(h, 'linkedin.com') && /^\/(?:voyager\/api\/|flagship-web\/)/i.test(p);
      return false;
    } catch {
      return false;
    }
  }

  if (typeof window.fetch === 'function') {
    const originalFetch = window.fetch;
    window.fetch = function(...args) {
      const result = Reflect.apply(originalFetch, this, args);
      const target = args[0];
      if (apiUrl(target) && result && typeof result.then === 'function') {
        result.then(response => {
          if (!response || !response.ok) return;
          response.clone().text().then(captureText).catch(() => {});
        }).catch(() => {});
      }
      return result;
    };
  }

  if (typeof XMLHttpRequest === 'function' && XMLHttpRequest.prototype?.open) {
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(...args) {
      if (apiUrl(args[1])) {
        this.addEventListener('load', () => {
          if (this.status < 200 || this.status >= 300) return;
          try {
            if (this.responseType === 'json' && this.response && typeof this.response === 'object') {
              captureObjects([this.response]);
            } else if (!this.responseType || this.responseType === 'text') {
              captureText(this.responseText);
            }
          } catch {}
        }, {once: true});
      }
      return Reflect.apply(originalOpen, this, args);
    };
  }

  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(mutations => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes || []) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'SCRIPT') inspectScript(node);
          else if (typeof node.querySelectorAll === 'function') scanScripts(node);
        }
      }
    });
    const root = document.documentElement || document;
    if (root) observer.observe(root, {childList: true, subtree: true});
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => scanScripts(document), {once: true});
  } else {
    scanScripts(document);
  }

  document.addEventListener(REQUEST_EVENT, event => {
    if (typeof event.detail === 'string' && event.detail.length < 8192) {
      try {
        const parsed = JSON.parse(event.detail);
        if (Array.isArray(parsed.postIds)) {
          requestedIds = parsed.postIds.filter(id => typeof id === 'string' && id.length <= 128).slice(0, 32);
        }
        if (Array.isArray(parsed.keys)) {
          requestedKeys = parsed.keys.filter(k => typeof k === 'string' && k.length <= 160).slice(0, 32);
        }
      } catch {}
    }
    scanScripts(document);
    publish();
  });

  for (const method of ['pushState', 'replaceState']) {
    if (typeof history?.[method] !== 'function') continue;
    const original = history[method];
    history[method] = function(...args) {
      const result = Reflect.apply(original, this, args);
      document.dispatchEvent(new Event(NAVIGATE_EVENT));
      return result;
    };
  }
})();
