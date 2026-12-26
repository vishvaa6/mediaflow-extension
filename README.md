# MediaFlow Pro — Modular MV3 Extension (`mediaflow-pro-web`)

Modular rewrite of the MediaFlow MV3 browser extension featuring:
- **Per-Site Modular Architecture (`src/sites/`)**: Every major platform (`x`, `instagram`, `facebook`, `threads`, `tiktok`, `reddit`, `bsky`, `pinterest`, `linkedin`, `missav`, `pornhub`, `xhamster`, `xvideos`, `redtube`, `porn91`, `huangdou`, `jav123`, plus individual tube extractors and shared KVS/MindGeek/iframe engines) lives in its own isolated module implementing a unified `SiteAdapter` contract (`src/sites/registry.js`).
- **Zero `web_accessible_resources` JS Exposure**: `esbuild` (`scripts/build.mjs`) compiles ISOLATED content scripts and per-site `document_start` MAIN hooks into self-contained IIFEs, and replaces legacy `<script src="js/get-*.js">` DOM injection with CSP-safe `chrome.scripting.executeScript({ world: 'MAIN' })` probes.
- **OPFS Streaming Pipeline (`src/offscreen/`)**: Worker OPFS `FileSystemSyncAccessHandle` (strict `try/finally close()`), task-scoped DNR header rules, and JS `mux.js`/`Mp4File` remuxing.
- **Android WebView Resolver Bundle**: `npm run build` emits `dist/android/resolver-bundle.js` (100% browser-pure ESM, zero `chrome.*`).

## Quick Start

```bash
npm install
npm run build     # Builds dist/extension/ and dist/android/resolver-bundle.js
npm test          # Runs Node unit & build verification test suite
npm run package   # Produces dist/mediaflow-pro-v2.0.0.zip + SHA256SUMS.txt
```

Load `dist/extension/` as an unpacked extension in Chrome, Edge, or Brave (`chrome://extensions` -> Developer Mode -> Load unpacked).
