// Pinterest viewport player collector (pure DOM-injected helper; zero chrome.*).
import {parsePinterestPage, extractPinterestMedia} from './index.js';
import {collectSocialViewportPlayers} from '../_engines/social-viewport-base.js';

export function visiblePinterestPlayers(doc = globalThis.document, pageUrl = globalThis.location?.href || '', view = globalThis.window, observed = null) {
  return collectSocialViewportPlayers({
    site: 'pinterest',
    doc,
    pageUrl,
    view,
    observed,
    parsePage: parsePinterestPage,
    extractFromPayload: extractPinterestMedia
  });
}
