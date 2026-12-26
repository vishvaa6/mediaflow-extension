// LinkedIn viewport player collector (pure DOM-injected helper; zero chrome.*).
import {parseLinkedInPage, extractLinkedInMedia} from './index.js';
import {collectSocialViewportPlayers} from '../_engines/social-viewport-base.js';

export function visibleLinkedInPlayers(doc = globalThis.document, pageUrl = globalThis.location?.href || '', view = globalThis.window, observed = null) {
  return collectSocialViewportPlayers({
    site: 'linkedin',
    doc,
    pageUrl,
    view,
    observed,
    parsePage: parseLinkedInPage,
    extractFromPayload: extractLinkedInMedia
  });
}
