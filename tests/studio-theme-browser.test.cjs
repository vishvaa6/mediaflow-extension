const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const runtime = process.env.CODEX_NODE_MODULES || 'C:/Users/vishv/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules';
const {chromium} = require(path.join(runtime, 'playwright'));
const root = path.resolve(__dirname, '..');

const server = http.createServer((req, res) => {
  const requested = new URL(req.url, 'http://localhost').pathname;
  if (requested === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (requested === '/thumb.png') {
    res.setHeader('Content-Type', 'image/svg+xml');
    res.end(fs.readFileSync(path.join(root, 'tests/fixtures/library-thumb.svg')));
    return;
  }
  const file = path.resolve(root, '.' + decodeURIComponent(requested));
  if (!file.startsWith(root + path.sep)) {
    res.writeHead(403);
    res.end();
    return;
  }
  try {
    const type = file.endsWith('.js')
      ? 'text/javascript'
      : file.endsWith('.css')
        ? 'text/css'
        : file.endsWith('.png')
          ? 'image/png'
          : 'text/html';
    res.setHeader('Content-Type', type);
    res.end(fs.readFileSync(file));
  } catch {
    res.writeHead(404);
    res.end();
  }
});

function parseRgb(color) {
  const match = String(color || '').match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\s*\)$/);
  assert.ok(match, `expected rgb/rgba color, got: ${color}`);
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: match[4] === undefined ? 1 : Number(match[4])
  };
}

function relativeLuminance({r, g, b}) {
  const channel = v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true
  });
  const shotDir = process.env.STUDIO_SCREENSHOT_DIR || '';
  if (shotDir) fs.mkdirSync(shotDir, {recursive: true});

  try {
    // ---- 1. Precision Studio Popup: Dark default, Light/System switching & persistence, contrast, geometry, 4 tabs ----
    const page = await browser.newPage({viewport: {width: 720, height: 600}});
    // Start with OS light preference to prove Dark is the true default when theme isn't set.
    await page.emulateMedia({colorScheme: 'light'});
    const errors = [];
    const consoleErrors = [];
    page.on('pageerror', err => errors.push(err.message));
    page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });

    await page.addInitScript(({origin}) => {
      const now = Date.now();
      const persistedSettings = JSON.parse(localStorage.getItem('studioTestSettings') || 'null');
      const values = {
        ...(persistedSettings ? {'download-settings': persistedSettings} : {}),
        downloadQueueState: {
          tasks: [
            {
              id: 'task-1',
              fileName: 'Studio North/Alpine Sunrise 4K.mp4',
              status: 'downloading',
              progress: 58,
              downloadSpeed: 4.8 * 1024 * 1024,
              fetchedBytes: 28 * 1024 * 1024,
              format: 'm3u8',
              outputFormat: 'mp4'
            },
            {
              id: 'task-2',
              fileName: 'Studio North/Coastal Timelapse.mp4',
              status: 'queued',
              progress: 0,
              format: 'mp4',
              outputFormat: 'mp4'
            }
          ]
        },
        m3u8DownloadHistory: {
          records: Array.from({length: 6}, (_, i) => ({
            id: 'hist-' + i,
            title: 'Precision Studio Demo Clip ' + (i + 1),
            fileName: 'Studio North/Precision Studio Demo Clip ' + (i + 1) + '.mp4',
            creator: 'Studio North',
            pageUrl: 'https://example.test/watch?v=hist-' + i,
            url: 'https://cdn.test/hist-' + i + '.mp4',
            quality: i % 2 === 0 ? '1080' : '720',
            format: 'mp4',
            bytes: (32 + i * 7) * 1024 * 1024,
            completedAt: now - (i + 1) * 120000,
            downloadId: 700 + i,
            thumbnail: origin + '/thumb.png'
          }))
        },
        profileScanState: {
          status: 'complete',
          profileName: 'Studio North',
          profileUrl: 'https://example.test/model/studio-north/videos',
          pagesScanned: 3,
          videos: Array.from({length: 14}, (_, i) => ({
            id: 'vid-' + i,
            url: 'https://example.test/watch?v=' + (i < 2 ? 'hist-' + i : 'vid-' + i),
            title: 'Creator Library Episode ' + (i + 1),
            thumbnail: origin + '/thumb.png',
            duration: '3:1' + (i % 9),
            views: (12 + i) + 'K'
          }))
        }
      };

      const onChanged = [];
      const localChanged = [];
      const local = {
        onChanged: {addListener: fn => localChanged.push(fn)},
        async get(keys) {
          return Object.fromEntries(
            (Array.isArray(keys) ? keys : [keys])
              .map(key => [key, structuredClone(values[key])])
              .filter(([, val]) => val !== undefined)
          );
        },
        async set(patch) {
          const changes = {};
          for (const [key, value] of Object.entries(patch)) {
            changes[key] = {oldValue: structuredClone(values[key]), newValue: structuredClone(value)};
            values[key] = structuredClone(value);
            if (key === 'download-settings') {
              localStorage.setItem('studioTestSettings', JSON.stringify(value));
            }
          }
          for (const fn of localChanged) fn(changes);
          for (const fn of onChanged) fn(changes, 'local');
        }
      };

      const qualities = [
        {quality: '1080', format: 'mp4', videoUrl: 'https://cdn.test/demo-1080.mp4', title: 'Cinematic Architectural Walkthrough 4K', thumbnail: origin + '/thumb.png'},
        {quality: '720', format: 'mp4', videoUrl: 'https://cdn.test/demo-720.mp4', title: 'Cinematic Architectural Walkthrough 4K', thumbnail: origin + '/thumb.png'},
        {quality: '480', format: 'm3u8', videoUrl: 'https://cdn.test/demo-480.m3u8', title: 'Cinematic Architectural Walkthrough 4K', thumbnail: origin + '/thumb.png'}
      ];

      window.testStorage = local;
      window.chrome = {
        i18n: {getMessage: () => ''},
        storage: {local, onChanged: {addListener: fn => onChanged.push(fn)}},
        runtime: {
          id: 'studio-theme-test',
          getURL: p => origin + '/' + p,
          getManifest: () => ({version: '1.3.0'}),
          onMessage: {addListener() {}},
          sendMessage(message, cb) {
            const res = message.type === 'download-queue-snapshot'
              ? {success: true, state: values.downloadQueueState}
              : {success: true};
            cb?.(res);
            return Promise.resolve(res);
          }
        },
        tabs: {
          query: (_q, cb) => cb([{id: 1, url: 'https://example.test/watch?v=demo', title: 'Cinematic Architectural Walkthrough 4K'}]),
          sendMessage: (_id, msg, cb) => cb(msg.command === 'get_video_info'
            ? {pageTitle: 'Cinematic Architectural Walkthrough 4K', videoInfos: qualities, thumbnail: origin + '/thumb.png', thumbnails: [origin + '/thumb.png']}
            : {thumbnail: origin + '/thumb.png', thumbnails: [origin + '/thumb.png']})
        },
        windows: {getCurrent: async () => ({id: 1})}
      };
    }, {origin});

    await page.goto(origin + '/src/pages/popup/index.html?surface=popup');
    await page.waitForSelector('.video-detected-box .quality-row');
    await page.evaluate(() => document.fonts.ready);

    // Verify Dark default tokens & zero Liquid Glass remnants
    const darkAudit = await page.evaluate(() => {
      const html = document.documentElement;
      const header = document.querySelector('.popup-header-bar');
      const tabs = document.querySelector('.popup-tabs-bar');
      const scroll = document.querySelector('.popup-scroll');
      const box = document.querySelector('.video-detected-box');
      const row = document.querySelector('.quality-row');
      const btn = document.querySelector('.btn-download-action');
      const title = document.querySelector('.video-detected-title');
      const subtitle = document.querySelector('.view-heading p');
      return {
        theme: html.dataset.theme,
        appBg: getComputedStyle(document.body).backgroundColor,
        headerBg: getComputedStyle(header).backgroundColor,
        tabsBg: getComputedStyle(tabs).backgroundColor,
        tabsBackdrop: getComputedStyle(tabs).backdropFilter,
        tabsRadius: parseFloat(getComputedStyle(tabs).borderRadius),
        tabsBottom: tabs.getBoundingClientRect().bottom,
        scrollTop: scroll.getBoundingClientRect().top,
        boxBg: getComputedStyle(box).backgroundColor,
        boxRadius: parseFloat(getComputedStyle(box).borderRadius),
        rowBg: getComputedStyle(row).backgroundColor,
        btnBg: getComputedStyle(btn).backgroundColor,
        btnColor: getComputedStyle(btn).color,
        btnRadius: parseFloat(getComputedStyle(btn).borderRadius),
        titleColor: getComputedStyle(title).color,
        subtitleColor: getComputedStyle(subtitle).color,
        hasAmbient: Boolean(document.querySelector('.liquid-ambient-stage')),
        hasLens: Boolean(document.querySelector('.liquid-nav-lens, .liquid-switcher-lens')),
        hasSvgDefs: Boolean(document.querySelector('svg[data-mediaflow-glass-defs]'))
      };
    });

    assert.equal(darkAudit.theme, 'dark', 'popup defaults to dark theme regardless of OS preference');
    assert.equal(darkAudit.appBg, 'rgb(9, 9, 11)', 'dark --bg-app is #09090b');
    assert.equal(darkAudit.headerBg, 'rgb(15, 15, 18)', 'dark --bg-elevated header is #0f0f12');
    assert.equal(darkAudit.tabsBg, 'rgb(15, 15, 18)', 'dark --bg-elevated tab bar is #0f0f12');
    assert.equal(darkAudit.tabsBackdrop, 'none', 'tab bar has no backdrop-filter blur');
    assert.equal(darkAudit.tabsRadius, 0, 'docked tab bar has flat docked edges');
    assert.ok(darkAudit.tabsBottom <= darkAudit.scrollTop + 0.5, 'docked tab bar does not overlap scrolled content');
    assert.equal(darkAudit.boxBg, 'rgb(18, 18, 22)', 'dark --bg-surface panel is #121216');
    assert.equal(darkAudit.boxRadius, 10, 'panel uses 10px structured corner radius');
    assert.equal(darkAudit.rowBg, 'rgb(24, 24, 29)', 'dark --bg-card row is #18181d');
    assert.equal(darkAudit.btnRadius, 6, 'action buttons use 6px structured radius (no 999px pill clutter)');
    assert.equal(darkAudit.hasAmbient, false, 'no .liquid-ambient-stage rendered');
    assert.equal(darkAudit.hasLens, false, 'no liquid lens droplets rendered');
    assert.equal(darkAudit.hasSvgDefs, false, 'no SVG glass filter defs rendered');

    // WCAG contrast checks in Dark theme
    assert.ok(contrastRatio(parseRgb(darkAudit.titleColor), parseRgb(darkAudit.boxBg)) >= 10, 'dark title contrast >= 10:1');
    assert.ok(contrastRatio(parseRgb(darkAudit.subtitleColor), parseRgb(darkAudit.appBg)) >= 4.5, 'dark muted text contrast >= 4.5:1');
    assert.ok(contrastRatio(parseRgb(darkAudit.btnColor), parseRgb(darkAudit.btnBg)) >= 4.5, 'dark primary CTA button contrast >= 4.5:1');

    // Capture Dark screenshots for all 4 tabs (720x600)
    if (shotDir) {
      await page.screenshot({path: path.join(shotDir, 'studio-dark-downloads-720x600.png')});
    }

    await page.locator('#tab-profile').click();
    await page.waitForSelector('.profile-video-card');
    await page.waitForSelector('.profile-download-bar');
    const libraryDocked = await page.evaluate(() => {
      const grid = document.querySelector('.profile-video-grid').getBoundingClientRect();
      const footer = document.querySelector('.profile-download-bar').getBoundingClientRect();
      return {gridBottom: grid.bottom, footerTop: footer.top, footerBackdrop: getComputedStyle(document.querySelector('.profile-download-bar')).backdropFilter};
    });
    assert.ok(libraryDocked.gridBottom <= libraryDocked.footerTop + 1, 'Creator Library footer is docked cleanly below the grid (no negative-margin overlap)');
    assert.equal(libraryDocked.footerBackdrop, 'none', 'Creator Library footer has no backdrop blur');
    if (shotDir) {
      await page.screenshot({path: path.join(shotDir, 'studio-dark-library-720x600.png')});
    }

    await page.locator('#tab-history').click();
    await page.waitForSelector('.history-record');
    if (shotDir) {
      await page.screenshot({path: path.join(shotDir, 'studio-dark-history-720x600.png')});
    }

    await page.locator('#tab-settings').click();
    await page.waitForSelector('#theme-select');
    assert.equal(await page.locator('.settings-section').count(), 3, 'Settings must keep exactly 3 .settings-section groups');
    assert.equal(await page.locator('#theme-select').inputValue(), 'dark', 'Theme select reflects dark default');
    const displayIcon = await page.evaluate(() => {
      const heading = document.querySelector('#settings-display-title')?.closest('.settings-section-heading');
      const svg = heading?.querySelector('svg');
      return {hasSvg: Boolean(svg), hasRect: Boolean(svg?.querySelector('rect')), hasCircle: Boolean(svg?.querySelector('circle')), hasPath: Boolean(svg?.querySelector('path'))};
    });
    assert.deepEqual(displayIcon, {hasSvg: true, hasRect: true, hasCircle: true, hasPath: true}, 'Display heading keeps Lucide image icon');
    if (shotDir) {
      await page.locator('#settings-display-title').scrollIntoViewIfNeeded();
      await page.screenshot({path: path.join(shotDir, 'studio-dark-settings-720x600.png')});
    }

    // Switch to Light theme, verify tokens, persistence across reload, contrast & screenshots
    await page.locator('#theme-select').selectOption('light');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    assert.equal(await page.evaluate(async () => (await testStorage.get('download-settings'))['download-settings'].theme), 'light', 'light theme persists to download-settings');

    await page.reload();
    await page.waitForSelector('.video-detected-box .quality-row');
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light', 'light theme persists across popup reload');

    const lightAudit = await page.evaluate(() => {
      const box = document.querySelector('.video-detected-box');
      const row = document.querySelector('.quality-row');
      const btn = document.querySelector('.btn-download-action');
      const title = document.querySelector('.video-detected-title');
      const subtitle = document.querySelector('.view-heading p');
      return {
        appBg: getComputedStyle(document.body).backgroundColor,
        boxBg: getComputedStyle(box).backgroundColor,
        rowBg: getComputedStyle(row).backgroundColor,
        btnBg: getComputedStyle(btn).backgroundColor,
        btnColor: getComputedStyle(btn).color,
        titleColor: getComputedStyle(title).color,
        subtitleColor: getComputedStyle(subtitle).color
      };
    });
    assert.equal(lightAudit.appBg, 'rgb(248, 248, 250)', 'light --bg-app is #f8f8fa');
    assert.equal(lightAudit.boxBg, 'rgb(255, 255, 255)', 'light --bg-surface is #ffffff');
    assert.equal(lightAudit.rowBg, 'rgb(244, 244, 246)', 'light --bg-card is #f4f4f6');
    assert.ok(contrastRatio(parseRgb(lightAudit.titleColor), parseRgb(lightAudit.boxBg)) >= 12, 'light title contrast >= 12:1');
    assert.ok(contrastRatio(parseRgb(lightAudit.subtitleColor), parseRgb(lightAudit.appBg)) >= 4.5, 'light muted text contrast >= 4.5:1');
    assert.ok(contrastRatio(parseRgb(lightAudit.btnColor), parseRgb(lightAudit.btnBg)) >= 4.5, 'light primary CTA button contrast >= 4.5:1');

    if (shotDir) {
      await page.screenshot({path: path.join(shotDir, 'studio-light-downloads-720x600.png')});
      await page.locator('#tab-profile').click();
      await page.waitForSelector('.profile-video-card');
      await page.screenshot({path: path.join(shotDir, 'studio-light-library-720x600.png')});
      await page.locator('#tab-history').click();
      await page.waitForSelector('.history-record');
      await page.screenshot({path: path.join(shotDir, 'studio-light-history-720x600.png')});
    }

    await page.locator('#tab-settings').click();
    await page.waitForSelector('#theme-select');
    assert.equal(await page.locator('#theme-select').inputValue(), 'light', 'Theme select retains light after reload');
    if (shotDir) {
      await page.locator('#settings-display-title').scrollIntoViewIfNeeded();
      await page.screenshot({path: path.join(shotDir, 'studio-light-settings-720x600.png')});
    }

    // Verify System theme tracks live prefers-color-scheme changes
    await page.emulateMedia({colorScheme: 'dark'});
    await page.locator('#theme-select').selectOption('system');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    assert.equal(await page.evaluate(async () => (await testStorage.get('download-settings'))['download-settings'].theme), 'system');
    await page.emulateMedia({colorScheme: 'light'});
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await page.emulateMedia({colorScheme: 'dark'});
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');

    // ---- 2. Strict CSP (`default-src 'none'`) Solid Crisp Overlay Host Verification ----
    const cspPage = await browser.newPage({viewport: {width: 1000, height: 800}});
    await cspPage.emulateMedia({colorScheme: 'dark'});
    const cspConsoleErrors = [];
    cspPage.on('console', msg => { if (msg.type() === 'error') cspConsoleErrors.push(msg.text()); });
    cspPage.on('pageerror', err => errors.push(err.message));

    await cspPage.route('https://strict-csp.test/**', route => {
      const name = new URL(route.request().url()).pathname;
      if (name === '/') {
        return route.fulfill({
          contentType: 'text/html',
          headers: {'Content-Security-Policy': "default-src 'none'; img-src 'none'; script-src 'self'; frame-src https://strict-csp.test; style-src 'self'"},
          body: '<!doctype html><title>Strict CSP</title><body>Strict CSP Host</body>'
        });
      }
      const file = path.resolve(root, '.' + name);
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
      const ext = path.extname(file);
      const type = ext === '.js' ? 'text/javascript' : ext === '.css' ? 'text/css' : ext === '.html' ? 'text/html' : 'application/octet-stream';
      return route.fulfill({contentType: type, body: fs.readFileSync(file)});
    });

    await cspPage.addInitScript(() => {
      const listeners = [];
      const localChanged = [];
      const onChanged = [];
      window.overlayListeners = listeners;
      const session = {
        set: async values => Object.entries(values).forEach(([k, v]) => localStorage.setItem(k, JSON.stringify(v))),
        get: async key => ({[key]: JSON.parse(localStorage.getItem(key) || 'null')}),
        remove: async key => localStorage.removeItem(key)
      };
      const local = {
        onChanged: {addListener: fn => localChanged.push(fn)},
        get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => localStorage.getItem('local:' + k) !== null).map(k => [k, JSON.parse(localStorage.getItem('local:' + k))])),
        set: async patch => {
          const changes = {};
          for (const [k, v] of Object.entries(patch)) {
            changes[k] = {newValue: v};
            localStorage.setItem('local:' + k, JSON.stringify(v));
          }
          localChanged.forEach(fn => fn(changes));
          onChanged.forEach(fn => fn(changes, 'local'));
        }
      };
      window.chrome = {
        i18n: {getMessage: () => ''},
        storage: {session, local, onChanged: {addListener: fn => onChanged.push(fn)}},
        runtime: {
          id: 'csp-fixture',
          getURL: v => 'https://strict-csp.test/' + v,
          onMessage: {addListener: fn => listeners.push(fn)},
          sendMessage: (_m, cb) => { const r = {success: true}; cb?.(r); return Promise.resolve(r); }
        },
        tabs: {
          query: (_q, cb) => cb([{id: 1, url: 'https://strict-csp.test/', title: 'Strict CSP'}]),
          sendMessage: (_id, _m, cb) => cb({videoInfos: []})
        },
        windows: {getCurrent: async () => ({id: 1})}
      };
    });

    await cspPage.goto('https://strict-csp.test/');
    await cspPage.addScriptTag({url: 'https://strict-csp.test/src/pages/overlay-host.js'});
    const opened = await cspPage.evaluate(async () => {
      const token = 'csp-studio-grant';
      await chrome.storage.session.set({['mediaflowOverlayGrant:' + token]: Date.now() + 10000});
      return await new Promise(resolve => overlayListeners[0]({type: 'mediaflow-overlay-toggle', token}, {id: 'csp-fixture'}, resolve));
    });
    assert.equal(opened.success, true, 'solid Studio overlay opens cleanly under strict CSP');
    const hostInfo = await cspPage.locator('[data-mediaflow-glass-panel]').evaluate(el => {
      const s = getComputedStyle(el);
      return {
        bg: s.backgroundColor,
        radius: s.borderRadius,
        backdrop: s.backdropFilter,
        shadow: s.boxShadow,
        theme: el.dataset.theme,
        svgDefs: document.querySelectorAll('svg[data-mediaflow-glass-defs]').length
      };
    });
    assert.equal(hostInfo.bg, 'rgb(9, 9, 11)', 'strict-CSP overlay host renders solid dark #09090b');
    assert.equal(hostInfo.radius, '14px', 'strict-CSP overlay host renders 14px frame radius');
    assert.equal(hostInfo.backdrop, 'none', 'strict-CSP overlay host has no backdrop-filter distortion');
    assert.notEqual(hostInfo.shadow, 'none', 'strict-CSP overlay host has crisp elevation shadow');
    assert.equal(hostInfo.theme, 'dark');
    assert.equal(hostInfo.svgDefs, 0, 'strict-CSP overlay host mounts zero SVG defs');

    // Sync overlay frame to Light theme via download-settings
    const overlayFrame = cspPage.frames().find(f => f.url().includes('/overlay.html'));
    assert.ok(overlayFrame);
    await overlayFrame.waitForSelector('#tab-settings');
    await overlayFrame.locator('#tab-settings').click();
    await overlayFrame.locator('#theme-select').selectOption('light');
    await cspPage.waitForFunction(() => getComputedStyle(document.querySelector('[data-mediaflow-glass-panel]')).backgroundColor === 'rgb(248, 248, 250)');
    assert.equal(await cspPage.locator('[data-mediaflow-glass-panel]').getAttribute('data-theme'), 'light', 'overlay host syncs live to light theme');

    await cspPage.keyboard.press('Escape');
    await cspPage.waitForFunction(() => !document.querySelector('[data-mediaflow-glass-panel]'));

    assert.deepEqual(cspConsoleErrors, [], `strict CSP page must log zero CSP console errors, got: ${cspConsoleErrors}`);
    assert.deepEqual(consoleErrors, [], `popup must log zero console errors, got: ${consoleErrors}`);
    assert.deepEqual(errors, [], `no uncaught page errors, got: ${errors}`);
    console.log('PASS: Precision Studio Dark default, Light/System switching & persistence, WCAG contrast, docked layout, all 4 tabs, and strict-CSP solid overlay verified.');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => server.close());
