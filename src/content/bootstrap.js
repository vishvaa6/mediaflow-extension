// Single unified ISOLATED-world content script entrypoint bundled by esbuild as an IIFE.
// Replaces both legacy contentDetection/index.js AND contentInjected/index.js (no web_accessible_resources JS exposure!).

import {installMediaDetection} from './detector-host.js';
import {installDownloadBadges} from './download-badges.js';
import {installProfilePageSelector} from './profile-selector.js';

(() => {
  if (globalThis.__mediaflowProContentBootstrapped) return;
  globalThis.__mediaflowProContentBootstrapped = true;

  try { installMediaDetection(); } catch (err) { console.warn('MediaFlow detection:', err); }
  try { installDownloadBadges(); } catch (err) { console.warn('MediaFlow badges:', err); }
  try { installProfilePageSelector(); } catch (err) { console.warn('MediaFlow profile selector:', err); }
})();
