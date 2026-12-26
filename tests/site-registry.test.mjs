import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_ADAPTERS,
  MANAGED_SITES,
  SOCIAL_ADAPTERS,
  TUBE_ADAPTERS,
  TOP_VIDEO_SITES,
  resolveAdapter,
  getAdapter,
  isManagedSite,
  isSocialSite,
  parseProfileUrl,
  getMainScriptManifestEntries,
  getProbeScriptEntries
} from '../src/sites/registry.js';
import {decipherXhamsterHex} from '../src/sites/xhamster/index.js';
import {computeKvsLicenseToken, decodeKvsUrl} from '../src/sites/_engines/kvs.js';
import {extractMissavDefinitions} from '../src/sites/missav/index.js';

test('SiteAdapter registry exposes all modular adapters, 70 top sites, 10 MAIN scripts, and 4 probes', () => {
  assert.equal(SOCIAL_ADAPTERS.length, 8);
  assert.equal(MANAGED_SITES.length, 10); // x, missav, 8 social
  assert.ok(TUBE_ADAPTERS.length >= 14);
  assert.equal(ALL_ADAPTERS.length, MANAGED_SITES.length + TUBE_ADAPTERS.length);
  assert.equal(TOP_VIDEO_SITES.length, 70);

  const mainEntries = getMainScriptManifestEntries();
  assert.equal(mainEntries.length, 10);
  const mainIds = new Set(mainEntries.map(e => e.siteId));
  for (const expected of ['x', 'instagram', 'facebook', 'threads', 'tiktok', 'reddit', 'bsky', 'pinterest', 'linkedin', 'huangdou']) {
    assert.ok(mainIds.has(expected), `Expected MAIN script for ${expected}`);
  }

  const probeEntries = getProbeScriptEntries();
  assert.equal(probeEntries.length, 4);
  const probeIds = new Set(probeEntries.map(e => e.siteId));
  for (const expected of ['pornhub', 'xhamster', 'xvideos', 'redtube']) {
    assert.ok(probeIds.has(expected), `Expected on-demand probe script for ${expected}`);
  }
});

test('resolveAdapter routes every major platform to its dedicated module', () => {
  const cases = [
    ['https://x.com/alice/status/2050000000000000001', 'x', true],
    ['https://www.instagram.com/reel/C9AbCdEf123/', 'instagram', true],
    ['https://www.facebook.com/watch/?v=1234567890', 'facebook', true],
    ['https://www.threads.com/@alice/post/C9Thr12345', 'threads', true],
    ['https://www.tiktok.com/@alice/video/7345678901234567890', 'tiktok', true],
    ['https://www.reddit.com/r/videos/comments/abc123/demo/', 'reddit', true],
    ['https://bsky.app/profile/alice.bsky.social/post/3ktest123', 'bsky', true],
    ['https://www.pinterest.com/pin/123456789012345678/', 'pinterest', true],
    ['https://www.linkedin.com/feed/update/urn:li:activity:7123456789012345678/', 'linkedin', true],
    ['https://missav.ws/en/abc-123', 'missav', true],
    ['https://www.pornhub.com/view_video.php?viewkey=ph12345', 'pornhub', false],
    ['https://xhamster.com/videos/demo-12345', 'xhamster', false],
    ['https://www.xvideos.com/video.abc123/demo', 'xvideos', false],
    ['https://www.redtube.com/123456', 'redtube', false],
    ['https://91porn.com/view_video.php?viewkey=abc', '91porn', false],
    ['https://iwgsqufx.cc/drama/1', 'huangdou', false],
    ['https://123av.com/en/v/abc-123', '123av', false],
    ['https://www.eporner.com/video-abc123/demo/', 'eporner', false],
    ['https://spankbang.com/abcde/video/demo', 'spankbang', false],
    ['https://beeg.com/12345678', 'beeg', false],
    ['https://txxx.com/videos/12345/demo/', 'txxx', false],
    ['https://rou.video/v/demo123', 'rou', false],
    ['https://tangxinvlog.app/v/12345', 'tangxin', false],
    ['https://huangguoai.com/video/123/ep-1', 'huangguo', false]
  ];

  for (const [url, id, managed] of cases) {
    const adapter = resolveAdapter(url);
    assert.ok(adapter, `Expected adapter for ${url}`);
    assert.equal(adapter.id, id, `Wrong adapter id for ${url}`);
    assert.equal(isManagedSite(url), managed, `Wrong managed flag for ${url}`);
    assert.equal(getAdapter(id)?.id, id);
  }

  assert.equal(isSocialSite('https://www.instagram.com/reel/abc/'), true);
  assert.equal(isSocialSite('https://x.com/alice/status/123'), false);
  assert.equal(parseProfileUrl('https://bsky.app/profile/alice.bsky.social')?.platform, 'bsky');
});

test('Dedicated site extractors (KVS, XHamster PRNG, MissAV unpacker) work standalone', () => {
  assert.equal(computeKvsLicenseToken('$123456789012345').length, 32);
  assert.equal(decodeKvsUrl('https://cdn.example/video.mp4', ''), 'https://cdn.example/video.mp4');

  // XHamster algo 1 LCG round-trip check
  const plain = 'https://cdn.xh.test/v.m3u8';
  let s = 0x12345678 | 0;
  let hex = '01' + '78563412';
  for (let i = 0; i < plain.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    hex += (plain.charCodeAt(i) ^ (s & 0xff)).toString(16).padStart(2, '0');
  }
  assert.equal(decipherXhamsterHex(hex), plain);

  // MissAV surrit direct extraction without eval
  const missHtml = `<script>var source1280 = 'https://surrit.com/12345678-1234-1234-1234-123456789abc/720p/video.m3u8';</script>`;
  const defs = extractMissavDefinitions(missHtml, 'https://missav.ws/en/abc-123');
  assert.equal(defs.length, 1);
  assert.equal(defs[0].quality, 720);
  assert.equal(defs[0].format, 'm3u8');
});
