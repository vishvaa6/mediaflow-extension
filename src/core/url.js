// Pure URL & hostname helpers (zero chrome.* or DOM globals).

const LOCALE_SUBDOMAIN_RE = /^(?:www|m|mobile|[a-z]{2}(?:-[a-z]{2})?)\./;
const LOCALE_PATH_PREFIX_RE = /^\/(?:en|es|pt|de|fr|it|ja|jp|ko|zh|cn|nl|pl|ru|tr|sv|no|da|fi|cs|cz|hu|ro|el|he|hi|id|ms|th|vi|uk|ar|fil|rt)(?:-[a-z]{2})?(?=\/)/i;

const EPHEMERAL_QUERY_PARAMS = new Set([
  'token',
  'sig',
  'signature',
  'expires',
  'exp',
  'md5',
  'hdnts',
  'key-pair-id'
]);

export function parseHttpUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (!/^https?:$/i.test(url.protocol) || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

export function httpUrl(value, base) {
  if (!value || !String(value).trim()) return '';
  try {
    const url = base !== undefined ? new URL(String(value).trim(), base) : new URL(String(value).trim());
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

export function matchesDomain(host, domain) {
  const h = String(host || '').toLowerCase();
  const d = String(domain || '').toLowerCase();
  return Boolean(h && d && (h === d || h.endsWith('.' + d)));
}

export function extractHostname(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  let host = '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith('//')) {
    try {
      const parsed = new URL(trimmed.startsWith('//') ? `https:${trimmed}` : trimmed);
      if (!/^https?:$/i.test(parsed.protocol)) return '';
      host = parsed.hostname;
    } catch {
      return '';
    }
  } else {
    host = trimmed.replace(/^\/+/, '').split('/')[0].split(':')[0];
  }
  return host.toLowerCase().replace(/^\.+|\.+$/g, '');
}

export function stripLocalePathPrefix(pathname) {
  return String(pathname || '').replace(LOCALE_PATH_PREFIX_RE, '');
}

export function stripLocaleSubdomainOnce(host) {
  return String(host || '').replace(LOCALE_SUBDOMAIN_RE, '');
}

export function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export const stripHash = url => String(url || '').split('#')[0];
export const samePageUrl = (a, b) => stripHash(a) === stripHash(b);

export function normalizeHistoryUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  parsed.hash = '';
  const kept = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    const lower = k.toLowerCase();
    if (EPHEMERAL_QUERY_PARAMS.has(lower) || lower.startsWith('x-amz-')) continue;
    kept.push([k, v]);
  }
  kept.sort((a, b) => (
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0
  ));
  const params = new URLSearchParams();
  for (const [k, v] of kept) params.append(k, v);
  const qs = params.toString();
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${pathname}${qs ? `?${qs}` : ''}`;
}
