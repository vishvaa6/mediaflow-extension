// RedTube SiteAdapter (MindGeek page_params + MAIN probe).
// 100% browser-pure ESM, zero chrome.* or DOM globals.
import {stripLocalePathPrefix} from '../../core/url.js';
import {jsonAssignment} from '../../core/js-literal-parser.js';
import {defineSiteAdapter} from '../types.js';
import {normalizeSiteHost} from '../catalog.js';
import {normalizeMindGeekDefinition} from '../_engines/mindgeek.js';

export function isRedTubePage(value) {
  return normalizeSiteHost(value) === 'redtube.com';
}

export function parseRedTubePage(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/i.test(url.protocol) || !isRedTubePage(url.hostname)) return null;
    const path = stripLocalePathPrefix(url.pathname);
    const rt = path.match(/^\/(\d+)\/?$/);
    if (!rt) return null;
    return {site: 'redtube', id: rt[1], kind: 'video', pageUrl: url.href, key: `redtube.com/${rt[1]}`};
  } catch {
    return null;
  }
}

export function extractRedTubeFromHtml(html) {
  const params = jsonAssignment(String(html || ''), /(?:window\.)?page_params\s*=\s*/);
  const defs = params?.generalVideoConfig?.mainRoll?.mediaDefinition;
  if (!Array.isArray(defs)) return [];
  return defs.map(d => normalizeMindGeekDefinition(d)).filter(Boolean);
}

export const redtubeAdapter = defineSiteAdapter({
  id: 'redtube',
  label: 'RedTube',
  tier: 'tube',
  forceMainProbe: true,
  hosts: ['redtube.com'],
  match: isRedTubePage,
  parsePage: parseRedTubePage,
  videoKey: url => parseRedTubePage(url)?.key || '',
  extractFromHtml: extractRedTubeFromHtml,
  probeScript: {
    id: 'probe-redtube',
    entry: 'redtube/main-probe.js',
    outFile: 'probes/redtube.js'
  }
});

export default redtubeAdapter;
