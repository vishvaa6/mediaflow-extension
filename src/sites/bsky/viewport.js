// Bluesky viewport player collector (pure DOM-injected helper; zero chrome.*).
import {parseBlueskyPage, extractBlueskyMedia} from './index.js';
import {collectSocialViewportPlayers} from '../_engines/social-viewport-base.js';

export function visibleBlueskyPlayers(doc = globalThis.document, pageUrl = globalThis.location?.href || '', view = globalThis.window, observed = null) {
  return collectSocialViewportPlayers({
    site: 'bsky',
    doc,
    pageUrl,
    view,
    observed,
    parsePage: parseBlueskyPage,
    extractFromPayload: extractBlueskyMedia
  });
}
