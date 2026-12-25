// Facebook viewport player collector (pure DOM-injected helper; zero chrome.*).
import {parseFacebookPage, extractFacebookMedia} from './index.js';
import {collectSocialViewportPlayers} from '../_engines/social-viewport-base.js';

export function visibleFacebookPlayers(doc = globalThis.document, pageUrl = globalThis.location?.href || '', view = globalThis.window, observed = null) {
  return collectSocialViewportPlayers({
    site: 'facebook',
    doc,
    pageUrl,
    view,
    observed,
    parsePage: parseFacebookPage,
    extractFromPayload: extractFacebookMedia
  });
}
