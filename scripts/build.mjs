#!/usr/bin/env node
// MediaFlow Pro esbuild pipeline.
// Builds:
//   1. dist/extension/  — Loadable Chrome/Edge/Brave MV3 extension (zero web_accessible JS!)
//   2. dist/android/    — Pure ESM resolver bundle for Android WebView resolver.html
// Generates dist/extension/manifest.json dynamically from manifest.template.json + src/sites/registry.js.

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST_EXT = path.join(ROOT, 'dist', 'extension');
const DIST_ANDROID = path.join(ROOT, 'dist', 'android');

const watchMode = process.argv.includes('--watch');
const minify = process.argv.includes('--minify');

function ensureDir(dir) {
  fs.mkdirSync(dir, {recursive: true});
}

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  ensureDir(dest);
  for (const entry of fs.readdirSync(src, {withFileTypes: true})) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(srcPath, destPath);
    else fs.copyFileSync(srcPath, destPath);
  }
}

async function loadRegistry() {
  const registryPath = path.join(ROOT, 'src', 'sites', 'registry.js');
  if (!fs.existsSync(registryPath)) {
    throw new Error(`Missing site registry at ${registryPath}`);
  }
  const mod = await import(`file:///${registryPath.replace(/\\/g, '/')}`);
  return mod;
}

function copyStaticFiles() {
  ensureDir(DIST_EXT);
  for (const file of ['icon-34.png', 'icon-128.png']) {
    const src = path.join(ROOT, file);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(DIST_EXT, file));
  }
  copyDir(path.join(ROOT, '_locales'), path.join(DIST_EXT, '_locales'));
  copyDir(path.join(ROOT, 'assets'), path.join(DIST_EXT, 'assets'));

  // Copy HTML entrypoints
  ensureDir(path.join(DIST_EXT, 'ui'));
  fs.copyFileSync(path.join(ROOT, 'src', 'ui', 'index.html'), path.join(DIST_EXT, 'ui', 'index.html'));
  fs.copyFileSync(path.join(ROOT, 'src', 'ui', 'overlay.html'), path.join(DIST_EXT, 'ui', 'overlay.html'));
  ensureDir(path.join(DIST_EXT, 'offscreen'));
  fs.copyFileSync(path.join(ROOT, 'src', 'offscreen', 'index.html'), path.join(DIST_EXT, 'offscreen', 'index.html'));
}

function generateManifest(registry) {
  const template = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.template.json'), 'utf8'));
  const mainEntries = typeof registry.getMainScriptManifestEntries === 'function'
    ? registry.getMainScriptManifestEntries()
    : [];

  // Insert per-site document_start MAIN world scripts before generic content scripts
  const manifestMainScripts = mainEntries.map(entry => ({
    run_at: entry.runAt || entry.run_at || 'document_start',
    matches: entry.matches,
    js: [entry.outFile || (Array.isArray(entry.js) ? entry.js[0] : `main/${entry.id}.js`)],
    world: 'MAIN',
    ...(entry.allFrames || entry.all_frames ? {all_frames: true} : {})
  }));

  template.content_scripts = [
    template.content_scripts[0], // overlay-host (document_idle)
    ...manifestMainScripts,
    ...template.content_scripts.slice(1) // bootstrap (document_start, all_frames)
  ];

  fs.writeFileSync(
    path.join(DIST_EXT, 'manifest.json'),
    JSON.stringify(template, null, 2) + '\n',
    'utf8'
  );
  return {mainEntries};
}

function resolveSiteEntryPath(entryRel) {
  const clean = String(entryRel || '').replace(/^\/+/, '');
  if (clean.startsWith('src/')) return path.join(ROOT, clean);
  return path.join(ROOT, 'src', 'sites', clean);
}

export async function buildAll() {
  const started = Date.now();
  fs.rmSync(DIST_EXT, {recursive: true, force: true});
  fs.rmSync(DIST_ANDROID, {recursive: true, force: true});
  copyStaticFiles();

  const registry = await loadRegistry();
  const {mainEntries} = generateManifest(registry);
  const probeEntries = typeof registry.getProbeScriptEntries === 'function'
    ? registry.getProbeScriptEntries()
    : [];

  const common = {
    bundle: true,
    minify,
    sourcemap: !minify,
    target: ['chrome120'],
    logLevel: 'warning'
  };

  // 1. Background service worker (ESM)
  const jobs = [
    esbuild.build({
      ...common,
      format: 'esm',
      entryPoints: [path.join(ROOT, 'src', 'background', 'index.js')],
      outfile: path.join(DIST_EXT, 'background', 'index.js')
    }),

    // 2. ISOLATED content scripts (IIFE — zero web_accessible JS exposure!)
    esbuild.build({
      ...common,
      format: 'iife',
      entryPoints: {
        'content/bootstrap': path.join(ROOT, 'src', 'content', 'bootstrap.js'),
        'content/overlay-host': path.join(ROOT, 'src', 'content', 'overlay-host.js')
      },
      outdir: DIST_EXT
    }),

    // 3. Offscreen document + dedicated transfer & OPFS workers (ESM)
    esbuild.build({
      ...common,
      format: 'esm',
      entryPoints: {
        'offscreen/index': path.join(ROOT, 'src', 'offscreen', 'index.js'),
        'offscreen/download-worker': path.join(ROOT, 'src', 'offscreen', 'download-worker.js'),
        'offscreen/opfs-worker': path.join(ROOT, 'src', 'offscreen', 'opfs-worker.js')
      },
      outdir: DIST_EXT,
      external: ['../assets/vendor/mux-mp4.min.js']
    }),

    // 4. UI pages (popup, sidepanel, overlay) (ESM)
    esbuild.build({
      ...common,
      format: 'esm',
      entryPoints: {
        'ui/index': path.join(ROOT, 'src', 'ui', 'index.js'),
        'ui/overlay-gate': path.join(ROOT, 'src', 'ui', 'overlay-gate.js')
      },
      outdir: DIST_EXT
    })
  ];

  // 5. Per-site document_start MAIN-world scripts (self-contained IIFEs)
  const mainEntryPoints = {};
  for (const entry of mainEntries) {
    const srcFile = resolveSiteEntryPath(entry.entry);
    if (!fs.existsSync(srcFile)) continue;
    const outRel = (entry.outFile || `main/${entry.id}.js`).replace(/\.js$/, '');
    mainEntryPoints[outRel] = srcFile;
  }
  if (Object.keys(mainEntryPoints).length) {
    jobs.push(esbuild.build({
      ...common,
      format: 'iife',
      entryPoints: mainEntryPoints,
      outdir: DIST_EXT
    }));
  }

  // 6. Per-site on-demand MAIN-world probe scripts (chrome.scripting.executeScript({world:'MAIN'}))
  const probeEntryPoints = {};
  for (const entry of probeEntries) {
    const srcFile = resolveSiteEntryPath(entry.entry);
    if (!fs.existsSync(srcFile)) continue;
    const outRel = (entry.outFile || `probes/${entry.id}.js`).replace(/\.js$/, '');
    probeEntryPoints[outRel] = srcFile;
  }
  if (Object.keys(probeEntryPoints).length) {
    jobs.push(esbuild.build({
      ...common,
      format: 'iife',
      entryPoints: probeEntryPoints,
      outdir: DIST_EXT
    }));
  }

  // 7. Browser-pure Android WebView resolver bundle (ESM, zero chrome.*)
  ensureDir(DIST_ANDROID);
  jobs.push(esbuild.build({
    ...common,
    format: 'esm',
    stdin: {
      contents: `
        export {resolveMedia, collectMediaSources, chooseDefinition} from './src/core/resolver.js';
        export {parsePlaylist, chooseVariant, expandHlsChoices} from './src/core/hls-playlist.js';
        export {resolveAdapter, getAdapter, isManagedSite, ALL_ADAPTERS} from './src/sites/registry.js';
      `,
      resolveDir: ROOT,
      loader: 'js'
    },
    outfile: path.join(DIST_ANDROID, 'resolver-bundle.js')
  }));

  await Promise.all(jobs);
  const elapsed = Date.now() - started;
  console.log(
    `Built MediaFlow Pro in ${elapsed}ms -> dist/extension/ (${Object.keys(mainEntryPoints).length} MAIN scripts, ${Object.keys(probeEntryPoints).length} probes) + dist/android/resolver-bundle.js`
  );
  return {
    distExt: DIST_EXT,
    distAndroid: DIST_ANDROID,
    mainCount: Object.keys(mainEntryPoints).length,
    probeCount: Object.keys(probeEntryPoints).length
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildAll().catch(err => {
    console.error('[build] Failed:', err);
    process.exitCode = 1;
  });
  if (watchMode) {
    console.log('[build] Watching src/ for changes...');
    let timer = null;
    fs.watch(path.join(ROOT, 'src'), {recursive: true}, () => {
      clearTimeout(timer);
      timer = setTimeout(() => buildAll().catch(console.error), 150);
    });
  }
}
