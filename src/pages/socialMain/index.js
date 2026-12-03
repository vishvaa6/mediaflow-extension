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
  const MAX_VISITED = 12000;
  const MAX_DEPTH = 32;
  const MAX_TEXT_BYTES = 8 * 1024 * 1024;
  const MAX_PUBLISH_BYTES = 480 * 1024;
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
        'tiktokv.com',
        'byteoversea.com',
        'ibytedtos.com',
        'muscdn.com'
      ],
      exact: []
    },
    reddit: {suffixes: [], exact: ['packaged-media.redd.it', 'v.redd.it']},
    bsky: {suffixes: [], exact: ['video.bsky.app']},
    pinterest: {suffixes: ['pinimg.com'], exact: []},
    linkedin: {suffixes: [], exact: ['dms.licdn.com', 'media.licdn.com']}
  };

  const THUMB_RULES = {
    instagram: {suffixes: ['cdninstagram.com', 'fbcdn.net'], exact: []},
    facebook: {suffixes: ['fbcdn.net', 'fbsbx.com'], exact: []},
    threads: {suffixes: ['cdninstagram.com', 'fbcdn.net'], exact: []},
    tiktok: MEDIA_RULES.tiktok,
    reddit: {
      suffixes: ['redditmedia.com', 'redditstatic.com'],
      exact: ['i.redd.it', 'preview.redd.it', 'external-preview.redd.it', 'packaged-media.redd.it', 'v.redd.it']
    },
    bsky: {suffixes: [], exact: ['video.bsky.app', 'cdn.bsky.app']},
    pinterest: {suffixes: ['pinimg.com'], exact: []},
    linkedin: {suffixes: [], exact: ['media.licdn.com', 'dms.licdn.com', 'static.licdn.com']}
  };

  const BLOCKED_EXT_RE = /\.(?:ts|m4s|mpd|m4a|mp3|aac|ogg|opus|wav|flac|jpe?g|png|webp|avif|gif|svg|ico|vtt|srt|css|js|mjs|html|htm|json|xml|txt|woff2?|ttf|otf)$/i;
  const AUDIO_PATH_RE = /(?:^|[/_.-])(?:dash_?audio|cmaf_?audio|audio_?only|audio_?\d+k?)(?:[/_.-]|$)|(?:^|\/)audio(?:\/|$)/i;
  const REDDIT_DASH_VIDEO_ONLY_RE = /^\/[^/]+\/(?:DASH|CMAF)_\d+\.mp4$/i;

  const cache = new Map();
  const seenScripts = new WeakSet();
  let requestedIds = null;
  let requestedKeys = null;

  function matchesRule(h, rule) {
    if (!rule || !h) return false;
    return rule.exact.includes(h) || rule.suffixes.some(domain => matchesDomain(h, domain));
  }

  function isAudioOnlyEfg(url) {
    const raw = url.searchParams.get('efg');
    if (!raw || raw.length > 2048) return false;
    try {
      const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
      const parsed = JSON.parse(atob(padded));
      const tag = String(parsed?.vencode_tag || parsed?.encode_tag || '');
      return /audio/i.test(tag) && !/(?:video|avc|hevc|vp9|h264|h265)/i.test(tag);
    } catch {
      return false;
    }
  }

  function validMediaUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
      const url = new URL(value.trim());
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
      if (site === 'linkedin') {
        if (/\/dms\/image\//i.test(url.pathname)) return '';
        if (!/\.(?:mp4|m3u8)$/i.test(url.pathname) && !/\/(?:playlist\/vid|dms\/video|video)\b|mp4-\d+p/i.test(url.pathname)) return '';
      } else if (site === 'tiktok') {
        if (/~tplv-/i.test(url.pathname)) return '';
        if (!/\.(?:mp4|m3u8)$/i.test(url.pathname) && !/\/(?:video|aweme)\b/i.test(url.pathname) && !/^video/i.test(mime)) return '';
      } else if (!/\.(?:mp4|m3u8)$/i.test(url.pathname)) {
        return '';
      }
      return url.href;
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
    if (/m3u8|hls|mpegurl/i.test(String(hint || '')) || /\.m3u8(?:[?#]|$)/i.test(url)) return 'm3u8';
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

  function upsertRecord(key, record) {
    if (!key || !record || !record.variants.length) return false;
    const prev = cache.get(key);
    const byUrl = new Map();
    for (const v of prev ? prev.variants : []) byUrl.set(v.videoUrl, v);
    let added = !prev;
    for (const v of record.variants) {
      const old = byUrl.get(v.videoUrl);
      if (!old || (old.quality === 'Auto' && v.quality !== 'Auto')) {
        byUrl.set(v.videoUrl, {
          videoUrl: v.videoUrl,
          quality: v.quality !== 'Auto' ? v.quality : (old?.quality ?? 'Auto'),
          format: v.format
        });
        added = true;
      }
    }
    let variants = [...byUrl.values()].slice(0, 24);
    if (site === 'reddit' && variants.some(v => !isRedditDashOnly(v.videoUrl))) {
      variants = variants.filter(v => !isRedditDashOnly(v.videoUrl));
    }
    if (!variants.length) return false;

    const merged = {
      site,
      id: String(record.id || prev?.id || '').slice(0, 128),
      code: String(record.code || prev?.code || '').slice(0, 128),
      pageUrl: String(record.pageUrl || prev?.pageUrl || '').slice(0, 512),
      index: Number(record.index || prev?.index || 1),
      title: record.title || prev?.title || '',
      thumbnail: record.thumbnail || prev?.thumbnail || '',
      variants
    };
    if (!added && prev && prev.title === merged.title && prev.thumbnail === merged.thumbnail) return false;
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
      if (list.length >= 256) break;
      const line = strip(rawLine);
      if (!line || (line[0] !== '{' && line[0] !== '[')) continue;
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object') list.push(obj);
      } catch {}
    }
    return list;
  }

  function extractPolarisVariants(item) {
    const out = [];
    if (Array.isArray(item.video_versions)) {
      for (const v of item.video_versions.slice(0, 16)) {
        const videoUrl = validMediaUrl(v?.url || v?.src);
        if (videoUrl) out.push({videoUrl, quality: qualityHint(v.width, v.height, v.type), format: formatFromUrl(videoUrl)});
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
    for (const hls of [item.video_hls_url, item.hls_url]) {
      const videoUrl = validMediaUrl(hls);
      if (videoUrl) out.push({videoUrl, quality: 'Auto', format: 'm3u8'});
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

  function captureInstagramOrThreadsNode(obj) {
    let changed = false;
    // Instagram Stories container: reels_media[] or reels{} -> items[]
    if (site === 'instagram' && Array.isArray(obj.items) && (obj.user?.username || obj.reel_type || obj.latest_reel_media)) {
      const user = String(obj.user?.username || 'story').replace(/[^A-Za-z0-9._-]/g, '') || 'story';
      for (const item of obj.items.slice(0, 32)) {
        if (!item || typeof item !== 'object') continue;
        const pk = String(item.pk || item.id || '').split('_')[0];
        if (!/^\d{5,30}$/.test(pk)) continue;
        const variants = extractPolarisVariants(item);
        if (!variants.length) continue;
        const key = `instagram:story:${pk}`;
        if (upsertRecord(key, {
          id: pk,
          code: pk,
          pageUrl: `https://www.instagram.com/stories/${user}/${pk}/`,
          index: 1,
          title: cleanTitle(item.caption?.text || item.accessibility_caption || `${user} story`),
          thumbnail: extractPolarisThumb(item),
          variants
        })) changed = true;
      }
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
      ['hls_url', 'Auto', 'm3u8']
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
    for (const k of ['videoDeliveryLegacyFields', 'videoDeliveryResponseFragment', 'videoDeliveryResponseResult', 'playable_video', 'video_data']) {
      if (node[k] && typeof node[k] === 'object') collectFbVariants(node[k], out, depth + 1, seen);
    }
  }

  function captureFacebookNode(obj) {
    const id = String(obj.video_id || obj.videoId || obj.playable_id || obj.id || '');
    if (!/^\d{4,25}$/.test(id)) return false;
    const variants = [];
    collectFbVariants(obj, variants);
    if (!variants.length) return false;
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
    return upsertRecord(`facebook:${id}`, {id, code: id, pageUrl, index: 1, title, thumbnail, variants});
  }

  function firstTikTokUrl(val) {
    if (typeof val === 'string') return validMediaUrl(val);
    const list = Array.isArray(val) ? val : Array.isArray(val?.UrlList) ? val.UrlList : Array.isArray(val?.url_list) ? val.url_list : [];
    for (const u of list) {
      const valid = validMediaUrl(u);
      if (valid) return valid;
    }
    return '';
  }

  function captureTikTokNode(obj) {
    const id = String(obj.id || obj.aweme_id || obj.itemId || '');
    if (!/^\d{5,25}$/.test(id) || !obj.video || typeof obj.video !== 'object') return false;
    const video = obj.video;
    const baseQ = qualityHint(video.width, video.height, video.ratio);
    const variants = [];
    const bitrates = Array.isArray(video.bitrateInfo) ? video.bitrateInfo : Array.isArray(video.bit_rate) ? video.bit_rate : [];
    for (const entry of bitrates.slice(0, 16)) {
      const playAddr = entry?.PlayAddr || entry?.play_addr;
      const videoUrl = firstTikTokUrl(playAddr);
      if (!videoUrl) continue;
      const q = qualityHint(playAddr?.Width || playAddr?.width || video.width, playAddr?.Height || playAddr?.height || video.height, entry?.GearName || entry?.gear_name);
      variants.push({videoUrl, quality: q !== 'Auto' ? q : baseQ, format: formatFromUrl(videoUrl)});
    }
    for (const field of [video.playAddr, video.play_addr, video.downloadAddr, video.download_addr]) {
      const videoUrl = firstTikTokUrl(field);
      if (videoUrl) variants.push({videoUrl, quality: baseQ, format: formatFromUrl(videoUrl)});
    }
    if (!variants.length) return false;
    const author = String(obj.author?.uniqueId || (typeof obj.author === 'string' ? obj.author : '') || '').replace(/[^A-Za-z0-9._-]/g, '');
    const pageUrl = author ? `https://www.tiktok.com/@${author}/video/${id}` : `https://www.tiktok.com/v/${id}`;
    const thumbnail = validThumbUrl(
      (typeof video.originCover === 'string' ? video.originCover : video.originCover?.url_list?.[0]) ||
      (typeof video.cover === 'string' ? video.cover : video.cover?.url_list?.[0]) ||
      ''
    );
    return upsertRecord(`tiktok:${id}`, {id, code: id, pageUrl, index: 1, title: cleanTitle(obj.desc || obj.title || ''), thumbnail, variants});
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
      for (const [k, rec] of cache) {
        if (idSet.has(rec.id) || (rec.code && idSet.has(rec.code))) selected.set(k, rec);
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
    const pending = objects.map(value => ({value, depth: 0}));
    let visited = 0;
    let changed = false;

    while (pending.length && visited++ < MAX_VISITED) {
      const {value, depth} = pending.pop();
      if (!value || typeof value !== 'object' || depth > MAX_DEPTH || seen.has(value)) continue;
      seen.add(value);

      if (!Array.isArray(value)) {
        if ((site === 'instagram' || site === 'threads') && captureInstagramOrThreadsNode(value)) changed = true;
        else if (site === 'facebook' && captureFacebookNode(value)) changed = true;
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
        const vals = Object.values(value);
        for (let i = vals.length - 1; i >= 0; i--) {
          const child = vals[i];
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
      id === '__PWS_INITIAL_PROPS__'
    );
  }

  function inspectScript(node) {
    if (!isObservedScript(node) || seenScripts.has(node)) return;
    const text = node.textContent || '';
    if (!text.trim()) return;
    seenScripts.add(node);
    captureText(text);
  }

  function scanScripts(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const selector = 'script[type="application/json"],script[type="application/ld+json"],script[data-sjs],script#__UNIVERSAL_DATA_FOR_REHYDRATION__,script#SIGI_STATE,script#__PWS_INITIAL_PROPS__';
    for (const script of root.querySelectorAll(selector)) inspectScript(script);
  }

  function apiUrl(value) {
    if (!value) return false;
    try {
      const url = new URL(typeof value === 'string' ? value : value.url, location.href);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
      const h = url.hostname.toLowerCase();
      const p = url.pathname;
      if (site === 'instagram') return matchesDomain(h, 'instagram.com') && /^\/(?:graphql|api\/v1\/|api\/graphql)/i.test(p);
      if (site === 'facebook') return matchesDomain(h, 'facebook.com') && /^\/(?:api\/graphql|graphql|watch\/|video\/)/i.test(p);
      if (site === 'threads') return (matchesDomain(h, 'threads.net') || matchesDomain(h, 'threads.com')) && /^\/(?:api\/graphql|graphql|ajax\/)/i.test(p);
      if (site === 'tiktok') return matchesDomain(h, 'tiktok.com') && /^\/api\//i.test(p);
      if (site === 'reddit') return matchesDomain(h, 'reddit.com') && (/(?:^\/(?:svc\/shreddit\/|api\/|comments\/)|\.json$)/i.test(p) || h.startsWith('gql'));
      if (site === 'bsky') return (matchesDomain(h, 'bsky.app') || matchesDomain(h, 'bsky.network') || matchesDomain(h, 'bsky.social')) && /^\/xrpc\/app\.bsky\.feed\./i.test(p);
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
      if (apiUrl(target)) {
        Promise.resolve(result).then(response => {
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
