// Reddit viewport player collector (supports shreddit-player Shadow DOM).
import {parseRedditPage, extractRedditMedia} from './index.js';
import {collectSocialViewportPlayers} from '../_engines/social-viewport-base.js';

export function visibleRedditPlayers(doc = globalThis.document, pageUrl = globalThis.location?.href || '', view = globalThis.window, observed = null) {
  return collectSocialViewportPlayers({
    site: 'reddit',
    doc,
    pageUrl,
    view,
    observed,
    parsePage: parseRedditPage,
    extractFromPayload: extractRedditMedia
  });
}
