import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildAll} from '../scripts/build.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('esbuild pipeline produces valid MV3 dist/extension/ and browser-pure dist/android/resolver-bundle.js', async () => {
  const summary = await buildAll();
  assert.equal(summary.mainCount, 10);
  assert.equal(summary.probeCount, 4);

  const manifestPath = path.join(ROOT, 'dist', 'extension', 'manifest.json');
  assert.ok(fs.existsSync(manifestPath));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.permissions.includes('nativeMessaging'), false);
  assert.equal(manifest.optional_permissions, undefined);

  // Zero JS files exposed in web_accessible_resources!
  const warResources = manifest.web_accessible_resources.flatMap(w => w.resources);
  assert.equal(warResources.some(r => /\.js$/i.test(r)), false, 'No JS files should be in web_accessible_resources');

  // Verify every content_scripts js/css file exists in dist/extension/
  for (const cs of manifest.content_scripts) {
    for (const file of [...(cs.js || []), ...(cs.css || [])]) {
      const full = path.join(ROOT, 'dist', 'extension', file);
      assert.ok(fs.existsSync(full), `Missing built content script asset: ${file}`);
      assert.ok(fs.statSync(full).size > 0, `Empty built asset: ${file}`);
    }
  }

  // Verify all 4 on-demand MAIN probes & offscreen/UI bundles exist
  for (const rel of [
    'background/index.js',
    'content/bootstrap.js',
    'content/overlay-host.js',
    'offscreen/index.html',
    'offscreen/index.js',
    'offscreen/download-worker.js',
    'offscreen/opfs-worker.js',
    'ui/index.html',
    'ui/index.js',
    'ui/overlay.html',
    'ui/overlay-gate.js',
    'probes/pornhub.js',
    'probes/xhamster.js',
    'probes/xvideos.js',
    'probes/redtube.js'
  ]) {
    const full = path.join(ROOT, 'dist', 'extension', rel);
    assert.ok(fs.existsSync(full), `Missing built file: ${rel}`);
  }

  // Verify browser-pure Android resolver bundle imports cleanly in Node with zero chrome.* globals
  const androidBundle = path.join(ROOT, 'dist', 'android', 'resolver-bundle.js');
  assert.ok(fs.existsSync(androidBundle));
  const androidMod = await import(`file:///${androidBundle.replace(/\\/g, '/')}`);
  assert.equal(typeof androidMod.resolveMedia, 'function');
  assert.equal(typeof androidMod.parsePlaylist, 'function');
  assert.equal(typeof androidMod.resolveAdapter, 'function');
  assert.equal(androidMod.resolveAdapter('https://x.com/alice/status/123')?.id, 'x');
});
