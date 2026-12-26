// Threads viewport player collector (pure DOM-injected helper; zero chrome.*).
import {parseThreadsPage, extractThreadsMedia} from './index.js';
import {collectSocialViewportPlayers} from '../_engines/social-viewport-base.js';

export function visibleThreadsPlayers(doc = globalThis.document, pageUrl = globalThis.location?.href || '', view = globalThis.window, observed = null) {
  return collectSocialViewportPlayers({
    site: 'threads',
    doc,
    pageUrl,
    view,
    observed,
    parsePage: parseThreadsPage,
    extractFromPayload: extractThreadsMedia
  });
}
