// File organization template engine (delegates platform naming to site registry + catalog).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {IMAGE_EXT_RE} from './media-types.js';
import {getAdapter, resolveAdapter, normalizeSiteHost, SITE_DISPLAY_LABELS} from '../sites/registry.js';

export const FILE_ORG_PRESET_TEMPLATES = Object.freeze({
  creator: '{creator}/{title}',
  'platform-creator': '{platform}/{creator}/{title}',
  'platform-creator-type': '{platform}/{creator}/{type}/{title}',
  'date-creator': '{date}/{creator}/{title}',
  flat: '{title}'
});

export const FILE_ORG_TOKENS = Object.freeze([
  '{platform}',
  '{creator}',
  '{type}',
  '{date}',
  '{quality}',
  '{format}',
  '{title}',
  '{id}'
]);

const EXTRA_PLATFORM_LABELS = Object.freeze({
  youtube: 'YouTube',
  vimeo: 'Vimeo',
  twitch: 'Twitch',
  'youtube.com': 'YouTube',
  'youtu.be': 'YouTube',
  'vimeo.com': 'Vimeo',
  'twitch.tv': 'Twitch'
});

const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const MAX_SEGMENT_LENGTH = 160;

export function detectPlatformName(urlOrSite) {
  const raw = String(urlOrSite || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();

  // Check adapter by ID first (e.g. 'instagram', 'x', 'twitter', 'bsky')
  const byId = getAdapter(lower);
  if (byId) return byId.label;
  if (EXTRA_PLATFORM_LABELS[lower]) return EXTRA_PLATFORM_LABELS[lower];

  // Check adapter by URL
  const byUrl = resolveAdapter(raw);
  if (byUrl) {
    if (byUrl.id === 'xvideos' && normalizeSiteHost(raw) === 'xnxx.com') return 'XNXX';
    return byUrl.label;
  }

  const normalizedHost = normalizeSiteHost(raw);
  if (normalizedHost) {
    if (SITE_DISPLAY_LABELS[normalizedHost]) return SITE_DISPLAY_LABELS[normalizedHost];
    if (EXTRA_PLATFORM_LABELS[normalizedHost]) return EXTRA_PLATFORM_LABELS[normalizedHost];
    const stem = normalizedHost.split('.')[0] || normalizedHost;
    return stem ? stem.charAt(0).toUpperCase() + stem.slice(1) : '';
  }
  return '';
}

function sanitizeSegment(value, fallback = '', maxLen = MAX_SEGMENT_LENGTH) {
  let clean = String(value || '')
    .replace(/^[a-zA-Z]:/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
  while (clean.length > 0 && (clean.endsWith('.') || clean.endsWith(' '))) {
    clean = clean.slice(0, -1).trim();
  }
  if (!clean || clean === '.' || clean === '..') return fallback;
  if (WINDOWS_RESERVED_RE.test(clean)) clean = `_${clean}`;
  return clean.length > maxLen ? clean.slice(0, maxLen).trim().replace(/[. ]+$/, '') || fallback : clean;
}

function sanitizeSubdirParts(subdir) {
  return String(subdir || '')
    .replace(/\\/g, '/')
    .split('/')
    .map(part => sanitizeSegment(part, '', MAX_SEGMENT_LENGTH))
    .filter(Boolean);
}

export function resolveOrgTemplate(preset, customTemplate) {
  if (preset && preset !== 'custom' && FILE_ORG_PRESET_TEMPLATES[preset]) {
    return FILE_ORG_PRESET_TEMPLATES[preset];
  }
  const raw = String(customTemplate || '')
    .replace(/\\/g, '/')
    .split('/')
    .map(part => part
      .trim()
      .replace(/^[a-zA-Z]:/g, '')
      .replace(/[<>:"|?*\x00-\x1f\x7f]/g, '')
      .trim())
    .filter(part => part && part !== '.' && part !== '..')
    .join('/');
  return raw || FILE_ORG_PRESET_TEMPLATES.creator;
}

function formatDateIso(input) {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) return input.trim();
  const ms = input ? Number(input) : Date.now();
  const d = new Date(Number.isFinite(ms) && ms > 0 ? ms : Date.now());
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function normalizeMediaType(meta = {}) {
  const raw = String(meta.mediaType || meta.type || '').trim().toLowerCase();
  if (raw === 'photos' || raw === 'photo' || raw === 'image' || raw === 'images' || raw === 'carousel') return 'Photos';
  if (raw === 'stories' || raw === 'story') return 'Stories';
  if (raw === 'frames' || raw === 'frame') return 'Frames';
  if (raw === 'videos' || raw === 'video') return 'Videos';
  const fmt = String(meta.format || '').trim().replace(/^\./, '').toLowerCase();
  if (IMAGE_EXT_RE.test(fmt)) return 'Photos';
  return 'Videos';
}

function formatQualityToken(quality) {
  const raw = String(quality ?? '').trim();
  if (!raw || raw.toLowerCase() === 'auto' || raw.toLowerCase() === 'best') return '';
  return /^\d+$/.test(raw) ? `${raw}p` : raw;
}

export function buildOrganizedPath(template, meta = {}, {downloadSubdir = '', useChannelFolder = true} = {}) {
  const tpl = resolveOrgTemplate('custom', template);
  const platform = meta.platform || detectPlatformName(meta.site || meta.pageUrl || meta.url || '') || 'Web';
  const creator = meta.creator || 'Creator';
  const mediaType = normalizeMediaType(meta);
  const date = formatDateIso(meta.date || meta.completedAt);
  const quality = formatQualityToken(meta.quality);
  const format = String(meta.format || '').trim().replace(/^\./, '').toLowerCase();
  const title = sanitizeSegment(meta.title || meta.fileName || 'video', 'video', MAX_SEGMENT_LENGTH);
  const id = String(meta.id || '').trim();

  const tokenValues = {
    '{platform}': platform,
    '{creator}': creator,
    '{type}': mediaType,
    '{date}': date,
    '{quality}': quality,
    '{format}': format,
    '{title}': title,
    '{id}': id
  };

  const parts = tpl
    .replace(/\\/g, '/')
    .split('/')
    .map(rawPart => {
      const replaced = rawPart.replace(/\{(?:platform|creator|type|date|quality|format|title|id)\}/g, tok => tokenValues[tok] ?? '');
      const cleaned = replaced.replace(/^[\s\-_.]+|[\s\-_.]+$/g, '').replace(/\s+/g, ' ');
      return sanitizeSegment(cleaned, '', MAX_SEGMENT_LENGTH);
    })
    .filter(Boolean);

  const safeParts = parts.length ? parts : ['video'];
  const organized = useChannelFolder
    ? safeParts
    : [sanitizeSegment(safeParts.join(' - '), 'video', MAX_SEGMENT_LENGTH)];

  const prefix = sanitizeSubdirParts(downloadSubdir);
  return [...prefix, ...organized].join('/');
}

export function previewOrganizedPath(template, downloadSubdir = '') {
  const path = buildOrganizedPath(
    template,
    {
      platform: 'Instagram',
      creator: 'Creator',
      mediaType: 'Videos',
      date: '2026-01-15',
      quality: '1080',
      format: 'mp4',
      title: 'Sample Clip',
      id: 'abc123'
    },
    {downloadSubdir, useChannelFolder: true}
  );
  return `${path}.mp4`;
}
