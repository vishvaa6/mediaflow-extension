// Instagram viewport player collector (pure DOM-injected helper; zero chrome.*).
import {parseInstagramPage, extractInstagramMedia} from './index.js';
import {collectSocialViewportPlayers} from '../_engines/social-viewport-base.js';

export function visibleInstagramPlayers(doc = globalThis.document, pageUrl = globalThis.location?.href || '', view = globalThis.window, observed = null) {
  return collectSocialViewportPlayers({
    site: 'instagram',
    doc,
    pageUrl,
    view,
    observed,
    parsePage: parseInstagramPage,
    extractFromPayload: extractInstagramMedia
  });
}
