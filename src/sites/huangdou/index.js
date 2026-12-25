// Huangdou Short Drama SiteAdapter (10 rotating domains, Flutter GPPlayer bridge).
// Single source of truth replacing legacy domains.DYqUrMEj.js + minified injectedMain.
import {extractHostname} from '../../core/url.js';
import {defineSiteAdapter} from '../types.js';

export const HUANGDOU_REQUEST_EVENT = 'video-downloader:huangdou:request';
export const HUANGDOU_RESPONSE_EVENT = 'video-downloader:huangdou:response';

export const HUANGDOU_DOMAINS = Object.freeze([
  'iwgsqufx.cc',
  'roufquunbu.cc',
  'ahievheved.cc',
  'nbsito.top',
  'tideember.cc',
  'momodrift.top',
  'zuzuspot.top',
  'zuzucast.top',
  'glowcanvas.cc',
  'eyeonneb.cc'
]);

const HUANGDOU_DOMAIN_SET = new Set(HUANGDOU_DOMAINS);

export function isHuangdouDomain(urlOrHost) {
  const host = extractHostname(urlOrHost);
  if (!host) return false;
  const base = host.split('.').slice(-2).join('.');
  return HUANGDOU_DOMAIN_SET.has(base);
}

export function validateHuangdouMediaUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const parsed = new URL(value);
    return /^https?:$/.test(parsed.protocol) && /\.(?:m3u8|mp4)(?:$|[?#])/i.test(parsed.href) ? parsed.href : '';
  } catch {
    return '';
  }
}

export const huangdouAdapter = defineSiteAdapter({
  id: 'huangdou',
  label: 'Huangdou',
  tier: 'tube',
  hosts: HUANGDOU_DOMAINS,
  match: isHuangdouDomain,
  validateMediaUrl: validateHuangdouMediaUrl,
  mainScript: {
    id: 'main-huangdou',
    entry: 'huangdou/main.js',
    outFile: 'main/huangdou.js',
    matches: HUANGDOU_DOMAINS.map(domain => `https://*.${domain}/*`),
    runAt: 'document_start'
  }
});

export default huangdouAdapter;
