# MediaFlow Pro

MediaFlow Pro is a modular Manifest V3 browser extension for detecting, queuing, organizing, and downloading videos, images, Stories, and carousels from major social media apps and standard HTML5/HLS web players.

> Built for **Chrome**, **Brave**, and **Edge** (Chromium MV3, target `chrome120+`).

---

## Supported Social Media Apps

| Platform | Supported Media & Features |
| --- | --- |
| **Instagram** | Reels, video & photo posts, carousels, Stories & Highlights |
| **Facebook** | Reels, videos, posts, Stories & Highlights (video & photo) |
| **X (Twitter)** | Videos, animated GIFs, multi-video posts, quality selection |
| **Threads** | Videos, photos & carousel posts |
| **TikTok** | Videos, photo slideshows & Stories |
| **Reddit** | Videos, GIFs, images, galleries & profile scanning |
| **Bluesky** | Videos, images & profile scanning |
| **Pinterest** | Video & image pins |
| **LinkedIn** | Feed videos & post media |
| **Standard Web Players** | Generic HTML5 `<video>` & HLS (`.m3u8`) stream detection |

---

## Key Features

- **Flexible UI Surfaces**: Use MediaFlow Pro as a toolbar popup, Chromium Side Panel, full browser tab, or in-page overlay.
- **Persistent Queue & Streaming Downloads**:
  - Dedicated offscreen download worker using OPFS (`FileSystemSyncAccessHandle`) streaming with safe `try/finally` handle cleanup.
  - Configurable queue concurrency limit (0–12), pause/resume/retry, live transfer speed & ETA, and automatic recovery across restarts.
  - Task-scoped `declarativeNetRequest` header rules for reliable authenticated/embedded stream fetches.
  - Streaming HLS-to-MP4 remuxing (via bundled `mux.js` / `Mp4File`) with original-format fallback when conversion is unsupported.
- **Creator Batch Scans & Profile Tools**:
  - Scan supported social profiles for downloadable media, filter results, select ranges, skip already-downloaded items, and batch-queue downloads.
- **Frame Extraction**:
  - Capture the current video frame or extract multiple frames by **interval**, **count**, **time range**, or **FPS** (`1`–`60` fps, up to `3,600` frames in FPS mode / `300` default).
  - Export extracted frames as a streaming ZIP archive.
- **Smart File Organization**:
  - Built-in folder/filename presets:
    - `creator`: `{creator}/{title}`
    - `platform-creator`: `{platform}/{creator}/{title}`
    - `platform-creator-type`: `{platform}/{creator}/{type}/{title}`
    - `date-creator`: `{date}/{creator}/{title}`
    - `flat`: `{title}`
  - Supported template tokens: `{platform}`, `{creator}`, `{type}`, `{date}`, `{quality}`, `{format}`, `{title}`, `{id}`.
- **Download History, Collections & Optional Sync**:
  - Searchable history with type, date, site, and folder filters, CSV/JSON export & import, and duplicate-key tracking.
  - Optional cross-device history sync via the included self-hosted server (`server/history-server.mjs`) or a Firebase Realtime Database URL.
- **Localization**: Interface translations included for English (`en`), Spanish (`es`), Arabic (`ar`), Hindi (`hi`), and Simplified Chinese (`zh_CN`).

---

## Install from GitHub Releases

1. Download **`mediaflow-pro-v2.0.0.zip`** (and optionally **`SHA256SUMS.txt`**) from [GitHub Releases](https://github.com/vishvaa6/mediaflow-extension/releases).
2. *(Optional)* Verify the archive checksum:
   ```powershell
   Get-FileHash .\mediaflow-pro-v2.0.0.zip -Algorithm SHA256
   ```
   ```bash
   sha256sum -c SHA256SUMS.txt
   ```
3. Extract the ZIP into a permanent folder (containing `manifest.json`).
4. Open `chrome://extensions`, `edge://extensions`, or `brave://extensions`.
5. Enable **Developer mode**, click **Load unpacked**, and select the extracted folder.
6. Refresh any open social media tabs after installing or updating.

> Keep the same unpacked folder when updating so your extension ID, settings, queue, and history are preserved.

---

## Build from Source

Requires **Node.js** (with `npm`) and **Python 3** (for release packaging).

```bash
npm install
npm run build         # Builds dist/extension/ and dist/android/resolver-bundle.js
npm test              # Runs unit & build verification tests
npm run package       # Creates dist/mediaflow-pro-v2.0.0.zip + dist/SHA256SUMS.txt
```

To build a minified bundle before packaging:

```bash
node scripts/build.mjs --minify
python scripts/package_release.py
```

For development with live rebuilds:

```bash
npm run build:watch
```

Then load `dist/extension/` as an unpacked extension in your Chromium browser.

---

## Architecture Overview

```text
mediaflow-pro-web/
├── manifest.template.json   # MV3 manifest template (version, permissions, side panel)
├── scripts/
│   ├── build.mjs            # esbuild pipeline -> dist/extension/ + dist/android/
│   └── package_release.py   # Packages dist/extension/ into versioned ZIP + SHA256SUMS
├── src/
│   ├── background/          # Service worker, queue manager, storage, DNR rules, sync
│   ├── content/             # Isolated content scripts & player button injection
│   ├── core/                # Shared resolver, HLS playlist parser, file organizer, URL utils
│   ├── offscreen/           # Offscreen worker, OPFS streaming, MP4 remuxer, frame extractor, ZIP
│   ├── sites/               # Modular per-site SiteAdapter implementations & registry
│   └── ui/                  # Popup, Side Panel, overlay, and tabs (Queue, Profile, History, Frames, Settings)
├── server/                  # Optional self-hosted history sync server
├── _locales/                # i18n bundles (en, es, ar, hi, zh_CN)
├── assets/                  # Bundled CSS, fonts, icons, and vendor mux.js
└── tests/                   # Build verification, HLS pipeline, and site registry tests
```

- **Zero `web_accessible_resources` JS exposure**: `esbuild` compiles isolated content scripts and per-site `MAIN`-world hooks into self-contained IIFEs, and on-demand probes use CSP-safe `chrome.scripting.executeScript({ world: 'MAIN' })`.
- **Android WebView bundle**: `npm run build` also emits `dist/android/resolver-bundle.js` (browser-pure ESM with zero `chrome.*` APIs).

---

## Permissions Summary

| Permission | Purpose |
| --- | --- |
| `storage`, `unlimitedStorage` | Save settings, queue state, and download history locally |
| `downloads` | Save finalized files and manage organized subfolders under Downloads |
| `offscreen` | Run streaming downloads, HLS remuxing, ZIP packaging, and frame extraction |
| `declarativeNetRequest`, `webRequest` | Detect streams and apply task-scoped headers for media fetches |
| `activeTab`, `scripting`, `tabs` | Interact with the active tab and run on-demand page probes |
| `alarms` | Schedule background sync and recovery tasks |
| `history` | Track visited media URLs across scans |
| `sidePanel` | Support Chromium Side Panel UI |

---

## Compatibility & Limits

- Live social media layouts, rate limits, and authentication rules change frequently; behavior can vary across accounts and regions.
- DRM-protected media, live HLS broadcasts, and login/CAPTCHA-restricted streams are not universally supported.
- Cross-platform desktop automation requires a Chromium MV3 browser; `sidePanel` and `offscreen` are Chromium-specific APIs.

---

## Attribution

- Uses bundled fonts (`Montserrat`, `Poppins` under SIL Open Font License) and icon assets in `assets/`.
- Uses vendored `mux.js` (`assets/vendor/mux-mp4.min.js`, Apache-2.0) for HLS-to-MP4 transmuxing.
