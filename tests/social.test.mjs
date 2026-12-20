import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {
  SOCIAL_PLATFORMS,
  socialPlatform,
  socialPlatformLabel,
  isSocialPage,
  isViewportManagedSite,
  socialPost,
  socialVideoKey,
  socialMediaUrl,
  socialImageUrl,
  isStoryImageFormat,
  socialThumbnailUrl,
  extractSocialMedia,
  extractSocialMediaFromHtml,
  fetchSocialMedia,
  expandSocialPlaylist,
  parseSocialPayloadText
} from '../assets/js/social-media.js';
import {visibleSocialPlayers, sameSocialThumbnail, isStoryUrl} from '../assets/js/social-viewport.js';
import {socialDetector, installSocialDetection} from '../assets/js/social-detection.js';
import {createMediaDiscovery} from '../assets/js/media-discovery.js';
import {bestPlayerDownload, createPlayerDownloadButtons} from '../assets/js/player-download-button.js';
import {createFileSaver} from '../assets/js/file-saver.js';
import {buildQueueRoutes} from '../assets/js/message-router.js';
import {normalizeFormat} from '../src/pages/popup/format.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeView({width = 1280, height = 800} = {}) {
  const view = {
    innerWidth: width,
    innerHeight: height,
    getComputedStyle: node => node._style || {
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      overflowX: 'visible',
      overflowY: 'visible',
      pointerEvents: 'auto'
    }
  };
  view.top = view;
  return view;
}

function makeNode({
  tag = 'div',
  attrs = {},
  classes = [],
  id = '',
  textContent = '',
  rect = {left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360},
  parent = null,
  ownerDocument = null,
  style = null,
  shadowRoot = null,
  extra = {}
} = {}) {
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id,
    textContent,
    parentElement: parent,
    ownerDocument,
    shadowRoot,
    _attrs: attrs,
    _classes: new Set(classes),
    _children: [],
    _style: style,
    get children() { return node._children; },
    classList: {contains: cls => node._classes.has(cls)},
    getAttribute: name => (name in node._attrs ? node._attrs[name] : null),
    hasAttribute: name => name in node._attrs,
    getBoundingClientRect: () => rect,
    contains: target => {
      for (let cur = target; cur; cur = cur.parentElement) {
        if (cur === node) return true;
      }
      return false;
    },
    matches: selector => selector.split(',').some(part => {
      const s = part.trim();
      if (!s) return false;
      if (s === tag) return true;
      if (s === 'a[href]') return tag === 'a' && node.getAttribute('href') != null;
      if (s === 'source[src]') return tag === 'source' && node.getAttribute('src') != null;
      if (s.startsWith('.') && node._classes.has(s.slice(1))) return true;
      const tagAttr = s.match(/^([a-z0-9-]+)\[([^=\]]+)\]$/i);
      if (tagAttr) return tag === tagAttr[1].toLowerCase() && node.hasAttribute(tagAttr[2]);
      const bareAttr = s.match(/^\[([^=\]]+)\]$/);
      if (bareAttr) return node.hasAttribute(bareAttr[1]);
      const prefixAttr = s.match(/^\[([^=^*\]]+)\^="([^"]+)"\]$/);
      if (prefixAttr) return String(node.getAttribute(prefixAttr[1]) || '').startsWith(prefixAttr[2]);
      const containsAttr = s.match(/^\[([^=^*\]]+)\*="([^"]+)"\]$/);
      if (containsAttr) return String(node.getAttribute(containsAttr[1]) || '').includes(containsAttr[2]);
      const eqAttr = s.match(/^\[([^=^*\]]+)="([^"]+)"\]$/);
      if (eqAttr) return node.getAttribute(eqAttr[1]) === eqAttr[2];
      return false;
    }),
    closest: selector => {
      for (let cur = node; cur; cur = cur.parentElement) {
        if (cur.matches(selector)) return cur;
      }
      return null;
    },
    querySelector: selector => node.querySelectorAll(selector)[0] || null,
    querySelectorAll: selector => {
      const out = [];
      const visit = cur => {
        for (const child of cur._children) {
          if (child.matches(selector)) out.push(child);
          visit(child);
        }
      };
      visit(node);
      return out;
    },
    ...extra
  };
  if (parent) parent._children.push(node);
  return node;
}

function makeDocument({title = 'Social Test'} = {}) {
  const doc = {title, documentElement: {outerHTML: '<html></html>'}, scrollingElement: null, body: null, _children: []};
  doc.scrollingElement = doc.documentElement;
  doc.body = makeNode({tag: 'body', ownerDocument: doc, rect: {left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800}});
  doc._children.push(doc.body);
  doc.querySelector = selector => doc.body.querySelector(selector);
  doc.querySelectorAll = selector => doc.body.querySelectorAll(selector);
  return doc;
}

test('social-media.js is a pure flat ES module compatible with Android resolver.html', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'assets/js/social-media.js'), 'utf8');
  const imports = [...src.matchAll(/^\s*import\s+[\s\S]*?from\s+['"]([^'"]+)['"]/gm)].map(m => m[1]);
  assert.deepEqual(imports, ['./hls-playlist.js']);
  assert.doesNotMatch(src, /\b(?:chrome\.|browser\.|process\.|require\(|node:|window\.|document\.)/);
  assert.deepEqual(SOCIAL_PLATFORMS, ['instagram', 'facebook', 'threads', 'tiktok', 'reddit', 'bsky', 'pinterest', 'linkedin']);
});

test('socialPlatform, socialPlatformLabel, isSocialPage, and isViewportManagedSite cover all 8 platforms and reject spoofed hosts', () => {
  const cases = [
    ['https://www.instagram.com/reel/C8abc123/', 'instagram', 'Instagram'],
    ['https://m.instagram.com/p/C8abc123/', 'instagram', 'Instagram'],
    ['https://www.facebook.com/watch/?v=1234567890', 'facebook', 'Facebook'],
    ['https://fb.watch/abc12345/', 'facebook', 'Facebook'],
    ['https://www.threads.net/@alice/post/C9xyz123', 'threads', 'Threads'],
    ['https://www.threads.com/t/C9xyz123', 'threads', 'Threads'],
    ['https://www.tiktok.com/@alice/video/7350000000000000001', 'tiktok', 'TikTok'],
    ['https://vm.tiktok.com/ZTRabc123/', 'tiktok', 'TikTok'],
    ['https://old.reddit.com/r/videos/comments/1abc23/demo/', 'reddit', 'Reddit'],
    ['https://redd.it/1abc23', 'reddit', 'Reddit'],
    ['https://bsky.app/profile/alice.bsky.social/post/3k2abcde', 'bsky', 'Bluesky'],
    ['https://main.bsky.app/profile/alice.bsky.social/post/3k2abcde', 'bsky', 'Bluesky'],
    ['https://www.pinterest.com/pin/123456789012/', 'pinterest', 'Pinterest'],
    ['https://www.pinterest.co.uk/pin/123456789012/', 'pinterest', 'Pinterest'],
    ['https://in.pinterest.com/pin/123456789012/', 'pinterest', 'Pinterest'],
    ['https://www.pinterest.de/pin/123456789012/', 'pinterest', 'Pinterest'],
    ['https://pin.it/abc1234', 'pinterest', 'Pinterest'],
    ['https://www.linkedin.com/feed/update/urn:li:activity:7189012345678901234/', 'linkedin', 'LinkedIn']
  ];
  for (const [url, expectedSite, expectedLabel] of cases) {
    assert.equal(socialPlatform(url), expectedSite, url);
    assert.equal(socialPlatformLabel(expectedSite), expectedLabel);
    assert.equal(socialPlatformLabel(url), expectedLabel);
    assert.equal(isSocialPage(url), true, url);
    assert.equal(isViewportManagedSite(expectedSite), true);
  }
  assert.equal(isViewportManagedSite('x'), true);
  assert.equal(isViewportManagedSite('missav'), true);
  assert.equal(isViewportManagedSite('youtube'), false);
  assert.equal(socialPlatformLabel('x'), 'X');
  assert.equal(socialPlatformLabel('missav'), 'MissAV');

  const rejected = [
    'https://instagram.com.evil.test/reel/C8abc123/',
    'https://notinstagram.com/reel/C8abc123/',
    'https://facebook.com.attacker.test/watch/?v=123456',
    'https://threads.net.evil.test/t/C9xyz123',
    'https://tiktok.com.evil.test/@a/video/7350000000000000001',
    'https://reddit.com.evil.test/comments/1abc23/',
    'https://v.redd.it/abc/HLSPlaylist.m3u8',
    'https://video.bsky.app/watch/did/cid/playlist.m3u8',
    'https://bsky.app.evil.test/profile/a.bsky.social/post/3k2abc',
    'https://pinterest.com.evil.test/pin/123456/',
    'https://pinterest.evil.test/pin/123456/',
    'https://linkedin.com.evil.test/feed/update/urn:li:activity:7189012345678901234/',
    'https://x.com/alice/status/2050000000000000001',
    'https://user:pass@www.instagram.com/reel/C8abc123/',
    'javascript:alert(1)',
    'blob:https://www.instagram.com/1234'
  ];
  for (const bad of rejected) {
    assert.equal(socialPlatform(bad), '', `must reject ${bad}`);
    assert.equal(isSocialPage(bad), false, `must reject ${bad}`);
  }
});

test('socialPost and socialVideoKey parse and canonicalize all 8 platforms (feeds, reels, carousels, stories, short links)', () => {
  // Instagram
  const igPost = socialPost('https://www.instagram.com/p/C8xAbCdEfGh/?img_index=2&utm_source=ig');
  assert.equal(igPost.site, 'instagram');
  assert.equal(igPost.code, 'C8xAbCdEfGh');
  assert.equal(igPost.index, 2);
  assert.equal(igPost.pageUrl, 'https://www.instagram.com/p/C8xAbCdEfGh/?img_index=2');
  assert.equal(socialVideoKey('https://www.instagram.com/p/C8xAbCdEfGh/'), socialVideoKey('https://www.instagram.com/reel/C8xAbCdEfGh/'));
  assert.equal(socialVideoKey('https://www.instagram.com/reels/C8xAbCdEfGh/'), socialVideoKey('https://www.instagram.com/tv/C8xAbCdEfGh/'));
  assert.equal(socialVideoKey('https://www.instagram.com/alice/reel/C8xAbCdEfGh/'), socialVideoKey('https://www.instagram.com/reel/C8xAbCdEfGh/'));
  assert.notEqual(socialVideoKey('https://www.instagram.com/p/C8xAbCdEfGh/?img_index=1'), socialVideoKey('https://www.instagram.com/p/C8xAbCdEfGh/?img_index=2'));
  assert.equal(socialPost('https://www.instagram.com/p/C8xAbCdEfGh/?img_index=0'), null);
  assert.equal(socialPost('https://www.instagram.com/p/C8xAbCdEfGh/?img_index=11'), null);
  assert.equal(socialPost('https://www.instagram.com/explore/'), null);
  const igStory = socialPost('https://www.instagram.com/stories/alice/3399123456789012345/');
  assert.equal(igStory.kind, 'story');
  assert.equal(igStory.id, '3399123456789012345');
  assert.equal(igStory.key, 'instagram:story:3399123456789012345');

  // Facebook
  assert.equal(
    socialVideoKey('https://www.facebook.com/watch/?v=123456789012'),
    socialVideoKey('https://www.facebook.com/reel/123456789012')
  );
  assert.equal(
    socialVideoKey('https://www.facebook.com/alice/videos/123456789012/'),
    socialVideoKey('https://www.facebook.com/videos/123456789012/')
  );
  assert.equal(socialPost('https://www.facebook.com/stories/UzpfSVNDOjEyMzQ1/').kind, 'story');
  assert.equal(socialPost('https://www.facebook.com/share/v/1AbCdEfGh/').kind, 'video');
  assert.equal(socialPost('https://www.facebook.com/share/r/1AbCdEfGh/').kind, 'reel');
  assert.equal(socialPost('https://www.facebook.com/permalink.php?story_fbid=987654321&id=111222').id, '987654321');
  assert.equal(socialPost('https://fb.watch/sHoRt123/').kind, 'short');
  assert.equal(socialPost('https://www.facebook.com/watch/'), null);

  // Threads
  assert.equal(
    socialVideoKey('https://www.threads.net/@alice/post/C9xyzAbCd'),
    socialVideoKey('https://www.threads.com/t/C9xyzAbCd')
  );
  assert.equal(socialPost('https://www.threads.net/@alice/post/C9xyzAbCd?img_index=3').index, 3);
  assert.equal(socialPost('https://www.threads.net/@alice/post/C9xyzAbCd?img_index=11'), null);

  // TikTok
  assert.equal(
    socialVideoKey('https://www.tiktok.com/@alice/video/7350000000000000001'),
    socialVideoKey('https://m.tiktok.com/v/7350000000000000001.html')
  );
  assert.equal(socialPost('https://www.tiktok.com/t/ZTRabc123/').kind, 'short');
  assert.equal(socialPost('https://vm.tiktok.com/ZTRabc123/').key, 'tiktok:short:ZTRabc123');
  assert.equal(socialPost('https://www.tiktok.com/foryou'), null);

  // Reddit
  assert.equal(
    socialVideoKey('https://www.reddit.com/r/videos/comments/1AbC23/my_video_slug/'),
    socialVideoKey('https://redd.it/1abc23')
  );
  assert.equal(
    socialVideoKey('https://old.reddit.com/user/alice/comments/1abc23/clip/'),
    socialVideoKey('https://www.reddit.com/comments/1abc23/')
  );
  assert.equal(socialPost('https://www.reddit.com/r/videos/'), null);

  // Bluesky
  const bsky = socialPost('https://bsky.app/profile/Alice.Bsky.Social/post/3k2abcdefg');
  assert.equal(bsky.actor, 'alice.bsky.social');
  assert.equal(bsky.rkey, '3k2abcdefg');
  assert.equal(bsky.key, 'bsky:alice.bsky.social:3k2abcdefg');
  assert.equal(socialPost('https://bsky.app/profile/did:plc:abc123xyz/post/3k2abcdefg').actor, 'did:plc:abc123xyz');
  assert.equal(socialPost('https://bsky.app/profile/alice.bsky.social'), null);

  // Pinterest
  assert.equal(
    socialVideoKey('https://www.pinterest.co.uk/pin/cool-clip--123456789012345/'),
    socialVideoKey('https://www.pinterest.com/pin/123456789012345/')
  );
  assert.equal(socialPost('https://pin.it/AbCd123').kind, 'short');

  // LinkedIn
  assert.equal(
    socialVideoKey('https://www.linkedin.com/feed/update/urn:li:activity:7189012345678901234/'),
    socialVideoKey('https://www.linkedin.com/posts/alice-smith_demo-activity-7189012345678901234-XyZw/')
  );
  assert.equal(
    socialPost('https://www.linkedin.com/feed/update/urn%3Ali%3AugcPost%3A7189012345678901235/').urnType,
    'ugcPost'
  );
  assert.equal(socialPost('https://www.linkedin.com/feed/'), null);
});

test('socialMediaUrl and socialThumbnailUrl enforce strict CDN allowlists and reject unsafe, byte-range, and audio-only URLs', () => {
  const validMedia = [
    ['https://scontent-iad3-1.cdninstagram.com/v/t50.2886-16/12345_n.mp4?oh=abc', 'instagram'],
    ['https://video-iad3-1.xx.fbcdn.net/v/t42.1790-2/12345_n.mp4?efg=eyJ2ZW5jb2RlX3RhZyI6InN2ZV9oZCJ9', 'facebook'],
    ['https://scontent.cdninstagram.com/v/t50/clip.mp4', 'threads'],
    ['https://v16-webapp-prime.tiktokcdn.com/video/tos/useast2a/abc/?mime_type=video_mp4', 'tiktok'],
    ['https://v16m.tiktokcdn-us.com/video/tos/abc/', 'tiktok'],
    ['https://v16m.tiktokcdn-eu.com/video/tos/abc/', 'tiktok'],
    ['https://api16.tiktokv.com/aweme/v1/play/?video_id=123', 'tiktok'],
    ['https://v16.byteoversea.com/video/tos/abc/', 'tiktok'],
    ['https://v16.ibytedtos.com/video/tos/abc/', 'tiktok'],
    ['https://v16.muscdn.com/video/tos/abc/', 'tiktok'],
    ['https://packaged-media.redd.it/abc123/pb/m2-res_720p.mp4?m=DASHPlaylist.mpd', 'reddit'],
    ['https://v.redd.it/abc123/HLSPlaylist.m3u8?a=1', 'reddit'],
    ['https://video.bsky.app/watch/did%3Aplc%3A123/bafkreiabc/playlist.m3u8', 'bsky'],
    ['https://v1.pinimg.com/videos/mc/720p/ab/cd/ef.mp4', 'pinterest'],
    ['https://dms.licdn.com/playlist/vid/v2/D4E05AQF123/mp4-720p-30fp-crf28/0/171234?e=999', 'linkedin'],
    ['https://media.licdn.com/dms/video/D4E05AQF123/mp4-720p.mp4', 'linkedin']
  ];
  for (const [url, site] of validMedia) {
    assert.equal(socialMediaUrl(url, site), url, `expected valid ${site}: ${url}`);
  }

  const audioEfg = Buffer.from(JSON.stringify({vencode_tag: 'dash_ln_heaac_vbr3_audio'})).toString('base64');
  const rejectedMedia = [
    ['http://scontent.cdninstagram.com/v/clip.mp4', 'instagram'],
    ['https://user:pass@scontent.cdninstagram.com/v/clip.mp4', 'instagram'],
    ['blob:https://www.instagram.com/550e8400', 'instagram'],
    ['javascript:alert(1)', 'instagram'],
    ['https://scontent.cdninstagram.com.evil.test/v/clip.mp4', 'instagram'],
    ['https://evil.v.redd.it/abc/HLSPlaylist.m3u8', 'reddit'],
    ['https://v.redd.it/abc/HLSPlaylist.m3u8', 'instagram'],
    ['https://scontent.cdninstagram.com/v/clip.mp4?bytestart=0&byteend=4095', 'instagram'],
    ['https://video.xx.fbcdn.net/v/clip.mp4?byteend=8192', 'facebook'],
    ['https://v.redd.it/abc/DASH_AUDIO_128.mp4', 'reddit'],
    ['https://v.redd.it/abc/CMAF_AUDIO_64.mp4', 'reddit'],
    ['https://v16.tiktokcdn.com/audio/tos/abc/?mime_type=audio_mp4', 'tiktok'],
    [`https://video.xx.fbcdn.net/v/clip.mp4?efg=${encodeURIComponent(audioEfg)}`, 'facebook'],
    ['https://video.bsky.app/watch/did/cid/seg0.ts', 'bsky'],
    ['https://video.bsky.app/watch/did/cid/thumbnail.jpg', 'bsky'],
    ['https://v.redd.it/abc/DASHPlaylist.mpd', 'reddit'],
    ['https://i.pinimg.com/originals/ab/cd/image.jpg', 'pinterest'],
    ['https://media.licdn.com/dms/image/D4E03AQF/profile-displayphoto/0/171234', 'linkedin'],
    ['https://p16-sign-va.tiktokcdn.com/tos-useast2a-p-0037/abc~tplv-tiktokx-origin', 'tiktok'],
    ['https://scontent.cdninstagram.com/v/t51/extensionless_asset', 'instagram'],
    ['https://scontent.cdninstagram.com/v/clip.mp4', 'unknown']
  ];
  for (const [url, site] of rejectedMedia) {
    assert.equal(socialMediaUrl(url, site), '', `must reject ${site}: ${url}`);
  }

  assert.equal(socialThumbnailUrl('https://cdn.bsky.app/img/feed_thumbnail/plain/did/bafk@jpeg', 'bsky'), 'https://cdn.bsky.app/img/feed_thumbnail/plain/did/bafk@jpeg');
  assert.equal(socialThumbnailUrl('https://attacker.test/thumb.jpg', 'bsky'), '');
  assert.equal(socialThumbnailUrl('http://i.pinimg.com/236x/a.jpg', 'pinterest'), '');
});

test('parseSocialPayloadText handles Meta for(;;); prefix and NDJSON, and extractSocialMedia is cycle-safe and bounded', () => {
  const ndjson = [
    'for (;;);{"data":{"video":{"id":"99887766","browser_native_hd_url":"https://video.xx.fbcdn.net/v/hd.mp4"}}}',
    '{"label":"Second","data":{"video":{"id":"99887766","browser_native_sd_url":"https://video.xx.fbcdn.net/v/sd.mp4"}}}'
  ].join('\n');
  const parsed = parseSocialPayloadText(ndjson);
  assert.equal(parsed.length, 2);
  const fbVideos = extractSocialMedia(ndjson, 'https://www.facebook.com/watch/?v=99887766');
  assert.equal(fbVideos.length, 2);
  assert.deepEqual(fbVideos.map(v => v.quality).sort((a, b) => b - a), [720, 360]);

  assert.deepEqual(parseSocialPayloadText('not json at all'), []);

  // Cyclic payload must terminate immediately without throwing or hanging
  const cyclic = {code: 'C8cyclic1'};
  cyclic.self = cyclic;
  assert.deepEqual(extractSocialMedia(cyclic, 'https://www.instagram.com/reel/C8cyclic1/'), []);

  // Deeply nested (> 32 levels) payload is safely bounded
  let deep = {code: 'C8deep123', video_versions: [{url: 'https://scontent.cdninstagram.com/v/deep.mp4', width: 720, height: 1280}]};
  for (let i = 0; i < 40; i++) deep = {nested: deep};
  assert.deepEqual(extractSocialMedia(deep, 'https://www.instagram.com/reel/C8deep123/'), []);
});

test('Instagram extraction handles Polaris video_versions, carousels, stories, data-sjs SSR, and embed HTML fallback', async () => {
  const polaris = {
    items: [
      {
        code: 'C8reelXYZ',
        caption: {text: 'Sunset reel'},
        image_versions2: {candidates: [{url: 'https://scontent.cdninstagram.com/v/t51/poster_123456.jpg'}]},
        video_versions: [
          {url: 'https://scontent.cdninstagram.com/v/t50/reel_1080.mp4', width: 1080, height: 1920},
          {url: 'https://scontent.cdninstagram.com/v/t50/reel_720.mp4', width: 720, height: 1280},
          {url: 'https://evil.test/steal.mp4', width: 1080, height: 1920}
        ]
      },
      {
        code: 'C8other99',
        video_versions: [{url: 'https://scontent.cdninstagram.com/v/t50/other.mp4', width: 720, height: 1280}]
      }
    ]
  };
  const reel = extractSocialMedia(polaris, 'https://www.instagram.com/reel/C8reelXYZ/');
  assert.equal(reel.length, 2);
  assert.deepEqual(reel.map(v => v.quality), [1080, 720]);
  assert.match(reel[0].title, /Sunset reel/);
  assert.equal(reel[0].thumbnail, 'https://scontent.cdninstagram.com/v/t51/poster_123456.jpg');
  assert.deepEqual(extractSocialMedia(polaris, 'https://www.instagram.com/'), []);

  // Carousel slides
  const carouselPayload = {
    code: 'C8carou12',
    caption: {text: 'Trip dump'},
    carousel_media: [
      {image_versions2: {candidates: [{url: 'https://scontent.cdninstagram.com/v/photo1.jpg'}]}},
      {
        image_versions2: {candidates: [{url: 'https://scontent.cdninstagram.com/v/slide2_poster.jpg'}]},
        video_versions: [{url: 'https://scontent.cdninstagram.com/v/slide2.mp4', width: 720, height: 900}]
      }
    ]
  };
  assert.deepEqual(extractSocialMedia(carouselPayload, 'https://www.instagram.com/p/C8carou12/?img_index=1'), []);
  const slide2 = extractSocialMedia(carouselPayload, 'https://www.instagram.com/p/C8carou12/?img_index=2');
  assert.equal(slide2.length, 1);
  assert.equal(slide2[0].quality, 720);
  assert.match(slide2[0].title, /Video 2$/);
  assert.deepEqual(extractSocialMedia(carouselPayload, 'https://www.instagram.com/p/C8carou12/?img_index=3'), []);

  // Stories (reels_media)
  const storyPayload = {
    reels_media: [{
      id: '99999',
      user: {username: 'alice'},
      items: [{
        pk: '3399123456789012345',
        id: '3399123456789012345_99999',
        image_versions2: {candidates: [{url: 'https://scontent.cdninstagram.com/v/story_thumb.jpg'}]},
        video_versions: [{url: 'https://scontent.cdninstagram.com/v/story_clip.mp4', width: 1080, height: 1920}]
      }]
    }]
  };
  const story = extractSocialMedia(storyPayload, 'https://www.instagram.com/stories/alice/3399123456789012345/');
  assert.equal(story.length, 1);
  assert.equal(story[0].quality, 1080);

  // SSR data-sjs & /p/<code>/embed/captioned/ HTML fallback
  const ssrHtml = `<html><script type="application/json" data-sjs>${JSON.stringify(polaris)}</script></html>`;
  assert.equal(extractSocialMediaFromHtml(ssrHtml, 'https://www.instagram.com/reel/C8reelXYZ/').length, 2);

  const embedHtml = `<html><meta property="og:title" content="Embed clip"><script>window.__additionalDataLoaded('extra', {"shortcode_media":{"shortcode":"C8embed99","video_url":"https:\\/\\/scontent.cdninstagram.com\\/v\\/embed_clip.mp4","dimensions":{"width":720,"height":1280},"display_url":"https:\\/\\/scontent.cdninstagram.com\\/v\\/embed.jpg"}});</script></html>`;
  const calls = [];
  const fetched = await fetchSocialMedia('https://www.instagram.com/p/C8embed99/', async url => {
    calls.push(url);
    return embedHtml;
  });
  assert.equal(calls[0], 'https://www.instagram.com/p/C8embed99/embed/captioned/');
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0].videoUrl, 'https://scontent.cdninstagram.com/v/embed_clip.mp4');
  assert.equal(fetched[0].quality, 720);
});

test('Facebook extraction handles Relay progressive_urls, HD/SD fields, NDJSON, SSR data-sjs, og:video, and rejects DASH fragments', () => {
  const fbRelay = {
    data: {
      node: {
        id: '555666777888',
        title: {text: 'Launch keynote'},
        preferred_thumbnail: {image: {uri: 'https://scontent.xx.fbcdn.net/v/poster_555666.jpg'}},
        videoDeliveryResponseFragment: {
          videoDeliveryResponseResult: {
            progressive_urls: [
              {progressive_url: 'https://video.xx.fbcdn.net/v/keynote_hd.mp4', metadata: {quality: 'HD', width: 1280, height: 720}},
              {progressive_url: 'https://video.xx.fbcdn.net/v/keynote_sd.mp4', metadata: {quality: 'SD', width: 640, height: 360}},
              {progressive_url: 'https://video.xx.fbcdn.net/v/dash_frag.mp4?bytestart=0&byteend=9999', metadata: {quality: 'HD'}}
            ]
          }
        },
        playable_url_quality_hd: 'https://video.xx.fbcdn.net/v/legacy_hd.mp4',
        playable_url: 'https://video.xx.fbcdn.net/v/legacy_sd.mp4'
      },
      other: {
        id: '111222333444',
        browser_native_hd_url: 'https://video.xx.fbcdn.net/v/unrelated.mp4'
      }
    }
  };
  const found = extractSocialMedia(fbRelay, 'https://www.facebook.com/reel/555666777888');
  assert.equal(found.length, 4);
  assert.ok(found.every(v => !v.videoUrl.includes('unrelated') && !v.videoUrl.includes('bytestart')));
  assert.match(found[0].title, /Launch keynote/);

  const ogHtml = `<html><head><meta property="og:title" content="FB OG"><meta property="og:image" content="https://scontent.xx.fbcdn.net/v/og.jpg"><meta property="og:video" content="https://video.xx.fbcdn.net/v/og_video.mp4"></head></html>`;
  const fromOg = extractSocialMediaFromHtml(ogHtml, 'https://www.facebook.com/watch/?v=555666777888');
  assert.equal(fromOg.length, 1);
  assert.equal(fromOg[0].videoUrl, 'https://video.xx.fbcdn.net/v/og_video.mp4');
});

test('Threads extraction handles Polaris video_versions, carousels, and SSR data-sjs', () => {
  const payload = {
    thread_items: [{
      post: {
        code: 'C9thr1234',
        caption: {text: 'Thread clip'},
        carousel_media: [
          {video_versions: [{url: 'https://scontent.cdninstagram.com/v/t1.mp4', width: 720, height: 1280}]},
          {video_versions: [{url: 'https://scontent.cdninstagram.com/v/t2.mp4', width: 1080, height: 1920}]}
        ]
      }
    }]
  };
  const s1 = extractSocialMedia(payload, 'https://www.threads.com/@alice/post/C9thr1234');
  assert.equal(s1.length, 1);
  assert.equal(s1[0].quality, 720);
  const s2 = extractSocialMedia(payload, 'https://www.threads.net/t/C9thr1234?img_index=2');
  assert.equal(s2.length, 1);
  assert.equal(s2[0].quality, 1080);

  const html = `<html><script type="application/json" data-sjs>${JSON.stringify(payload)}</script></html>`;
  assert.equal(extractSocialMediaFromHtml(html, 'https://www.threads.net/t/C9thr1234').length, 1);
});

test('TikTok extraction handles __UNIVERSAL_DATA_FOR_REHYDRATION__, SIGI_STATE, and item_list bitrateInfo', () => {
  const id = '7350000000000000001';
  const itemStruct = {
    id,
    desc: 'Dance tutorial',
    video: {
      width: 576,
      height: 1024,
      originCover: 'https://p16-sign-va.tiktokcdn.com/tos-useast2a-p-0037/cover123.jpeg',
      playAddr: 'https://v16-webapp-prime.tiktokcdn.com/video/tos/useast2a/play/?mime_type=video_mp4',
      downloadAddr: 'https://v16-webapp-prime.tiktokcdn.com/video/tos/useast2a/dl/?mime_type=video_mp4',
      bitrateInfo: [
        {
          GearName: 'normal_1080_0',
          PlayAddr: {
            Width: 1080,
            Height: 1920,
            UrlList: ['https://v16-webapp-prime.tiktokcdn.com/video/tos/useast2a/hd1080/?mime_type=video_mp4']
          }
        },
        {
          GearName: 'lower_540_0',
          PlayAddr: {
            Width: 540,
            Height: 960,
            UrlList: ['https://v16m.tiktokcdn-us.com/video/tos/useast2a/sd540/?mime_type=video_mp4']
          }
        }
      ]
    }
  };

  const universalHtml = `<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
    __DEFAULT_SCOPE__: {'webapp.video-detail': {itemInfo: {itemStruct}}}
  })}</script></html>`;
  const fromUniversal = extractSocialMediaFromHtml(universalHtml, `https://www.tiktok.com/@alice/video/${id}`);
  assert.equal(fromUniversal.length, 4);
  assert.ok(fromUniversal.some(v => v.quality === 1080));
  assert.ok(fromUniversal.some(v => v.quality === 540));

  const sigiHtml = `<html><script id="SIGI_STATE" type="application/json">${JSON.stringify({ItemModule: {[id]: itemStruct}})}</script></html>`;
  assert.equal(extractSocialMediaFromHtml(sigiHtml, `https://www.tiktok.com/v/${id}`).length, 4);

  const feedPayload = {
    itemList: [
      {id: '7350000000000000099', desc: 'Other', video: {playAddr: 'https://v16.tiktokcdn.com/video/tos/other/'}},
      itemStruct
    ]
  };
  const fromFeed = extractSocialMedia(feedPayload, `https://www.tiktok.com/@alice/video/${id}`);
  assert.ok(fromFeed.every(v => !v.videoUrl.includes('other')));
});

test('Reddit extraction prioritizes muxed packaged-media-json MP4s, supports .json fallback, and rejects DASH_720 video-only & audio-only', async () => {
  const pageUrl = 'https://www.reddit.com/r/videos/comments/1abc23/awesome_clip/';
  const packaged = {
    playbackMp4s: {
      permutations: [
        {source: {url: 'https://packaged-media.redd.it/xyz/pb/m2-res_720p.mp4?m=DASHPlaylist.mpd', dimensions: {width: 1280, height: 720}}},
        {source: {url: 'https://packaged-media.redd.it/xyz/pb/m2-res_480p.mp4?m=DASHPlaylist.mpd', dimensions: {width: 854, height: 480}}}
      ]
    }
  };
  const fromPackaged = extractSocialMedia(packaged, pageUrl);
  assert.equal(fromPackaged.length, 2);
  assert.deepEqual(fromPackaged.map(v => v.quality), [720, 480]);

  // Reddit .json API listing with both hls_url and video-only DASH_720.mp4 -> DASH_720.mp4 must be rejected!
  const jsonListing = [{
    kind: 'Listing',
    data: {
      children: [
        {
          data: {
            id: 'other9',
            title: 'Wrong post',
            secure_media: {reddit_video: {hls_url: 'https://v.redd.it/wrong/HLSPlaylist.m3u8'}}
          }
        },
        {
          data: {
            id: '1abc23',
            title: 'Awesome clip',
            preview: {images: [{source: {url: 'https://preview.redd.it/thumb123.jpg?auto=webp&amp;s=abc'}}]},
            secure_media: {
              reddit_video: {
                hls_url: 'https://v.redd.it/xyz/HLSPlaylist.m3u8?a=1&amp;b=2',
                fallback_url: 'https://v.redd.it/xyz/DASH_720.mp4?source=fallback',
                width: 1280,
                height: 720
              }
            }
          }
        }
      ]
    }
  }];
  const fromJson = await fetchSocialMedia(pageUrl, async url => {
    assert.match(url, /\/comments\/1abc23\.json/);
    return JSON.stringify(jsonListing);
  });
  assert.equal(fromJson.length, 1);
  assert.equal(fromJson[0].format, 'm3u8');
  assert.equal(fromJson[0].videoUrl, 'https://v.redd.it/xyz/HLSPlaylist.m3u8?a=1&b=2');
  assert.equal(fromJson[0].thumbnail, 'https://preview.redd.it/thumb123.jpg?auto=webp&s=abc');

  // Combined packaged-media + DASH_720 -> rejects DASH_720 and keeps muxed packaged MP4s
  const combined = {
    id: '1abc23',
    title: 'Combined',
    packaged_media_json: packaged,
    secure_media: {reddit_video: {fallback_url: 'https://v.redd.it/xyz/DASH_720.mp4'}}
  };
  const combinedVideos = extractSocialMedia(combined, pageUrl);
  assert.equal(combinedVideos.length, 2);
  assert.ok(combinedVideos.every(v => v.videoUrl.includes('packaged-media.redd.it')));
});

test('Bluesky extraction supports HLS embed, public XRPC resolveHandle + getPostThread fallback, and expandSocialPlaylist', async () => {
  const pageUrl = 'https://bsky.app/profile/alice.bsky.social/post/3k2abcdefg';
  const did = 'did:plc:xyz123456789';
  const threadResponse = {
    thread: {
      parent: {
        post: {
          uri: `at://${did}/app.bsky.feed.post/3k2parent99`,
          author: {did, handle: 'alice.bsky.social'},
          embed: {$type: 'app.bsky.embed.video#view', playlist: 'https://video.bsky.app/watch/did%3Aplc%3Axyz/bafkparent/playlist.m3u8'}
        }
      },
      post: {
        uri: `at://${did}/app.bsky.feed.post/3k2abcdefg`,
        author: {did, handle: 'alice.bsky.social'},
        record: {text: 'Blue skies video'},
        embed: {
          $type: 'app.bsky.embed.video#view',
          playlist: 'https://video.bsky.app/watch/did%3Aplc%3Axyz/bafkrei1234567890abcdef/playlist.m3u8',
          thumbnail: 'https://video.bsky.app/watch/did%3Aplc%3Axyz/bafkrei1234567890abcdef/thumbnail.jpg'
        }
      }
    }
  };
  const calls = [];
  const videos = await fetchSocialMedia(pageUrl, async url => {
    calls.push(url);
    if (url.includes('resolveHandle')) return JSON.stringify({did});
    if (url.includes('getPostThread')) return JSON.stringify(threadResponse);
    throw Error('unexpected url: ' + url);
  });
  assert.equal(calls.length, 2);
  assert.match(calls[0], /resolveHandle\?handle=alice\.bsky\.social/);
  assert.match(calls[1], /getPostThread\?uri=at%3A%2F%2Fdid%3Aplc%3Axyz123456789/);
  assert.equal(videos.length, 1);
  assert.equal(videos[0].format, 'm3u8');
  assert.match(videos[0].title, /Blue skies video/);

  // Direct DID post skips resolveHandle
  const didCalls = [];
  const didVideos = await fetchSocialMedia(`https://bsky.app/profile/${did}/post/3k2abcdefg`, async url => {
    didCalls.push(url);
    return JSON.stringify(threadResponse);
  });
  assert.equal(didCalls.length, 1);
  assert.equal(didVideos.length, 1);

  // expandSocialPlaylist filters foreign & separate-audio renditions
  const masterM3u8 = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sep",URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,AUDIO="sep"',
    '1080p/video-only.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720',
    'https://attacker.test/720p.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720',
    '720p/video.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x360',
    '360p/video.m3u8'
  ].join('\n');
  const expanded = await expandSocialPlaylist(videos[0], async () => masterM3u8);
  assert.equal(expanded.length, 2);
  assert.deepEqual(expanded.map(v => v.quality), [720, 360]);
  assert.ok(expanded.every(v => v.videoUrl.startsWith('https://video.bsky.app/')));
});

test('Pinterest extraction handles __PWS_INITIAL_PROPS__, PinResource videos.video_list, and story_pin_data', () => {
  const pageUrl = 'https://www.pinterest.com/pin/987654321012345/';
  const pinResource = {
    resource_response: {
      data: {
        id: '987654321012345',
        grid_title: 'DIY woodworking',
        videos: {
          video_list: {
            V_720P: {url: 'https://v1.pinimg.com/videos/mc/720p/aa/bb/clip.mp4', width: 720, height: 1280, thumbnail: 'https://i.pinimg.com/originals/aa/bb/0123456789abcdef0123456789abcdef.jpg'},
            V_EXP7: {url: 'https://v1.pinimg.com/videos/iht/expmp4/aa/bb/clip_exp.mp4', width: 720, height: 1280},
            V_HLSV4: {url: 'https://v1.pinimg.com/videos/mc/hls/aa/bb/clip.m3u8', width: 720, height: 1280},
            V_HLSV3_MOBILE: {url: 'https://v1.pinimg.com/videos/mc/hls/aa/bb/mobile.m3u8', width: 480, height: 854}
          }
        }
      }
    }
  };
  const found = extractSocialMedia(pinResource, pageUrl);
  assert.equal(found.length, 4);
  assert.equal(found.filter(v => v.format === 'mp4').length, 2);
  assert.equal(found.filter(v => v.format === 'm3u8').length, 2);
  assert.match(found[0].title, /DIY woodworking/);

  const storyPinHtml = `<html><script id="__PWS_INITIAL_PROPS__" type="application/json">${JSON.stringify({
    initialReduxState: {
      pins: {
        '987654321012345': {
          id: '987654321012345',
          title: 'Idea Pin',
          story_pin_data: {
            pages: [{blocks: [{video: {video_list: {V_720P: {url: 'https://v1.pinimg.com/videos/mc/720p/cc/dd/idea.mp4', width: 720, height: 1280}}}}]}]
          }
        }
      }
    }
  })}</script></html>`;
  const fromStoryPin = extractSocialMediaFromHtml(storyPinHtml, pageUrl);
  assert.equal(fromStoryPin.length, 1);
  assert.equal(fromStoryPin[0].quality, 720);
});

test('LinkedIn extraction handles data-sources JSON, VideoObject JSON-LD, and Voyager progressiveStreams', () => {
  const id = '7189012345678901234';
  const pageUrl = `https://www.linkedin.com/feed/update/urn:li:activity:${id}/`;

  // Voyager normalized included[] payload
  const voyager = {
    included: [
      {
        entityUrn: `urn:li:activity:${id}`,
        commentary: {text: {text: 'Product demo'}},
        content: {videoComponent: {videoPlayMetadata: 'urn:li:videoPlayMetadata:abc'}}
      },
      {
        entityUrn: 'urn:li:videoPlayMetadata:abc',
        thumbnail: 'https://media.licdn.com/dms/image/D4E05AQF123/feedshare-shrink_800/0/171234',
        progressiveStreams: [
          {width: 1280, height: 720, streamingLocations: [{url: 'https://dms.licdn.com/playlist/vid/v2/D4E05AQF123/mp4-720p-30fp-crf28/0/171234?e=999'}]},
          {width: 640, height: 360, streamingLocations: [{url: 'https://dms.licdn.com/playlist/vid/v2/D4E05AQF123/mp4-360p-30fp-crf28/0/171234?e=999'}]}
        ]
      }
    ]
  };
  const fromVoyager = extractSocialMedia(voyager, pageUrl);
  assert.equal(fromVoyager.length, 2);
  assert.deepEqual(fromVoyager.map(v => v.quality), [720, 360]);
  assert.match(fromVoyager[0].title, /Product demo/);

  // data-sources + VideoObject JSON-LD in HTML
  const dataSources = JSON.stringify([
    {src: 'https://dms.licdn.com/playlist/vid/v2/D4E05AQF123/mp4-720p-30fp-crf28/0/171234?e=1', type: 'video/mp4', 'data-bitrate': 2000000}
  ]).replace(/"/g, '&quot;');
  const ldJson = JSON.stringify({
    '@type': 'VideoObject',
    name: 'LD Video',
    contentUrl: 'https://media.licdn.com/dms/video/D4E05AQF123/mp4-1080p.mp4',
    thumbnailUrl: 'https://media.licdn.com/dms/image/D4E05AQF123/poster.jpg',
    width: 1920,
    height: 1080
  });
  const html = `<html><script type="application/ld+json">${ldJson}</script><video data-sources="${dataSources}"></video></html>`;
  const fromHtml = extractSocialMediaFromHtml(html, pageUrl);
  assert.equal(fromHtml.length, 2);
  assert.ok(fromHtml.some(v => v.quality === 1080));
  assert.ok(fromHtml.some(v => v.quality === 720));
});

test('sameSocialThumbnail matches signed CDN variants and rejects mismatched or foreign URLs', () => {
  assert.equal(
    sameSocialThumbnail(
      'https://scontent-iad3-1.cdninstagram.com/v/t51.2885-15/44556677_123456_n.jpg?oh=aaa',
      'https://scontent-lax3-2.cdninstagram.com/v/t51.2885-15/44556677_123456_n.jpg?oh=bbb'
    ),
    true
  );
  assert.equal(
    sameSocialThumbnail(
      'https://i.pinimg.com/236x/aa/bb/cc/0123456789abcdef0123456789abcdef.jpg',
      'https://i.pinimg.com/originals/aa/bb/cc/0123456789abcdef0123456789abcdef.jpg'
    ),
    true
  );
  assert.equal(
    sameSocialThumbnail(
      'https://video.bsky.app/watch/did/bafkrei1234567890abcdef/thumbnail.jpg',
      'https://cdn.bsky.app/img/feed_thumbnail/plain/did/bafkrei1234567890abcdef@jpeg'
    ),
    true
  );
  assert.equal(
    sameSocialThumbnail(
      'https://scontent.cdninstagram.com/v/111111111111_n.jpg',
      'https://scontent.cdninstagram.com/v/222222222222_n.jpg'
    ),
    false
  );
  assert.equal(sameSocialThumbnail('https://evil.test/a.jpg', 'https://evil.test/a.jpg'), false);
});

test('visibleSocialPlayers resolves feed cards, Reddit open Shadow DOM packaged-media-json, Stories pillOffset, Reels poster match, carousels, and click-shield overlayHost', () => {
  const view = makeView();

  // 1. Reddit open Shadow DOM (<shreddit-player>) with packaged-media-json
  const redditDoc = makeDocument({title: 'Reddit Feed'});
  const shredditPost = makeNode({
    tag: 'shreddit-post',
    attrs: {permalink: '/r/videos/comments/1abc23/cool_clip/', 'post-title': 'Cool Reddit Clip'},
    parent: redditDoc.body,
    ownerDocument: redditDoc
  });
  const lightWrapper = makeNode({tag: 'div', parent: shredditPost, ownerDocument: redditDoc});
  const shadowRoot = makeNode({tag: 'div', ownerDocument: redditDoc});
  const shadowVideo = makeNode({
    tag: 'video',
    attrs: {src: 'blob:https://www.reddit.com/uuid'},
    parent: shadowRoot,
    ownerDocument: redditDoc,
    extra: {currentSrc: 'blob:https://www.reddit.com/uuid', paused: false, ended: false}
  });
  makeNode({
    tag: 'shreddit-player',
    attrs: {
      'packaged-media-json': JSON.stringify({
        playbackMp4s: {
          permutations: [
            {source: {url: 'https://packaged-media.redd.it/xyz/pb/m2-res_720p.mp4', dimensions: {width: 1280, height: 720}}}
          ]
        }
      })
    },
    parent: lightWrapper,
    ownerDocument: redditDoc,
    shadowRoot
  });
  const redditPlayers = visibleSocialPlayers(redditDoc, 'https://www.reddit.com/r/videos/', view);
  assert.equal(redditPlayers.length, 1);
  assert.equal(redditPlayers[0].site, 'reddit');
  assert.equal(redditPlayers[0].element, shadowVideo);
  assert.equal(redditPlayers[0].overlayHost, lightWrapper);
  assert.equal(redditPlayers[0].postId, '1abc23');
  assert.equal(redditPlayers[0].pillOffset, null);
  assert.equal(redditPlayers[0].direct, 'https://packaged-media.redd.it/xyz/pb/m2-res_720p.mp4');
  assert.equal(redditPlayers[0].directVariants.length, 1);

  // 2. Instagram Stories -> pillOffset { top: 54, right: 12 }
  const storyDoc = makeDocument({title: 'Alice Story'});
  const storyWrap = makeNode({tag: 'div', parent: storyDoc.body, ownerDocument: storyDoc});
  makeNode({
    tag: 'video',
    attrs: {poster: 'https://scontent.cdninstagram.com/v/story_123456789.jpg'},
    parent: storyWrap,
    ownerDocument: storyDoc,
    extra: {paused: false, ended: false}
  });
  const storyPlayers = visibleSocialPlayers(storyDoc, 'https://www.instagram.com/stories/alice/3399123456789012345/', view);
  assert.equal(storyPlayers.length, 1);
  assert.deepEqual(storyPlayers[0].pillOffset, {top: 54, right: 12});
  assert.equal(storyPlayers[0].postId, '3399123456789012345');

  // 3. Vertical Reels / TikTok For You poster thumbnail match against observed posts
  const reelsDoc = makeDocument({title: 'Instagram Reels'});
  const reelOuter = makeNode({tag: 'div', parent: reelsDoc.body, ownerDocument: reelsDoc});
  const reelInner = makeNode({tag: 'div', parent: reelOuter, ownerDocument: reelsDoc});
  makeNode({tag: 'div', attrs: {role: 'button'}, parent: reelOuter, ownerDocument: reelsDoc}); // click shield sibling!
  makeNode({
    tag: 'video',
    attrs: {poster: 'https://scontent-iad3-1.cdninstagram.com/v/t51/99887766_112233_n.jpg?oh=111'},
    parent: reelInner,
    ownerDocument: reelsDoc,
    extra: {paused: false, ended: false}
  });
  const observedReels = {
    posts: [{
      site: 'instagram',
      id: 'C8reelMatch',
      code: 'C8reelMatch',
      pageUrl: 'https://www.instagram.com/reel/C8reelMatch/',
      index: 1,
      thumbnail: 'https://scontent-lax3-2.cdninstagram.com/v/t51/99887766_112233_n.jpg?oh=222',
      variants: [{videoUrl: 'https://scontent.cdninstagram.com/v/reel.mp4', quality: 1080, format: 'mp4'}]
    }]
  };
  const reelPlayers = visibleSocialPlayers(reelsDoc, 'https://www.instagram.com/reels/', view, observedReels);
  assert.equal(reelPlayers.length, 1);
  assert.equal(reelPlayers[0].postId, 'C8reelMatch');
  assert.equal(reelPlayers[0].overlayHost, reelOuter, 'overlayHost must step above click-shield sibling');

  // 4. Instagram Carousel slide index resolution
  const carDoc = makeDocument({title: 'IG Feed'});
  const article = makeNode({tag: 'article', parent: carDoc.body, ownerDocument: carDoc});
  makeNode({tag: 'a', attrs: {href: '/p/C8carou12/'}, parent: article, ownerDocument: carDoc});
  const ul = makeNode({tag: 'ul', parent: article, ownerDocument: carDoc});
  makeNode({tag: 'li', parent: ul, ownerDocument: carDoc}); // slide 1 photo
  const li2 = makeNode({tag: 'li', parent: ul, ownerDocument: carDoc}); // slide 2 video
  makeNode({
    tag: 'video',
    attrs: {src: 'https://scontent.cdninstagram.com/v/slide2.mp4'},
    parent: li2,
    ownerDocument: carDoc,
    extra: {currentSrc: 'https://scontent.cdninstagram.com/v/slide2.mp4', paused: false, ended: false}
  });
  const carPlayers = visibleSocialPlayers(carDoc, 'https://www.instagram.com/', view);
  assert.equal(carPlayers.length, 1);
  assert.equal(carPlayers[0].index, 2);
  assert.equal(carPlayers[0].pageUrl, 'https://www.instagram.com/p/C8carou12/?img_index=2');

  // 5. LinkedIn feed card with data-urn & data-sources
  const liDoc = makeDocument({title: 'LinkedIn Feed'});
  const liCard = makeNode({
    tag: 'div',
    attrs: {'data-urn': 'urn:li:activity:7189012345678901234'},
    parent: liDoc.body,
    ownerDocument: liDoc
  });
  makeNode({
    tag: 'video',
    attrs: {
      'data-sources': JSON.stringify([{src: 'https://dms.licdn.com/playlist/vid/v2/D4E/mp4-720p/0/1', type: 'video/mp4'}])
    },
    parent: liCard,
    ownerDocument: liDoc,
    extra: {paused: true, ended: false}
  });
  const liPlayers = visibleSocialPlayers(liDoc, 'https://www.linkedin.com/feed/', view);
  assert.equal(liPlayers.length, 1);
  assert.equal(liPlayers[0].site, 'linkedin');
  assert.equal(liPlayers[0].postId, '7189012345678901234');
  assert.equal(liPlayers[0].directVariants.length, 1);

  // 6. socialDetector contract check
  assert.equal(Object.isFrozen(socialDetector), true);
  assert.equal(socialDetector.id, 'social');
  assert.equal(typeof socialDetector.matches, 'function');
  assert.equal(typeof socialDetector.collect, 'function');
  assert.equal(socialDetector.install, installSocialDetection);
  assert.equal(socialDetector.matches('https://www.instagram.com/reel/C8abc123/'), true);
  assert.equal(socialDetector.matches('https://x.com/alice/status/1'), false);
  assert.equal(socialDetector.collect(liDoc, 'https://www.linkedin.com/feed/', {view}).length, 1);
});

test('src/pages/socialMain/index.js captures SSR, fetch NDJSON, XHR, history navigation, enforces LRU 96, and never leaks cookies/headers/tokens', async () => {
  const code = fs.readFileSync(path.join(repoRoot, 'src/pages/socialMain/index.js'), 'utf8');
  assert.doesNotMatch(code, /\bdocument\.cookie\b/, 'socialMain must never access document.cookie');
  assert.doesNotMatch(code, /\bsetRequestHeader\b|\bgetResponseHeader\b|\bgetAllResponseHeaders\b/, 'socialMain must never inspect XHR headers');

  const listeners = new Map();
  const dispatched = [];
  const ssrScript = {
    nodeType: 1,
    tagName: 'SCRIPT',
    id: '',
    getAttribute: name => (name === 'type' ? 'application/json' : null),
    hasAttribute: name => name === 'data-sjs',
    textContent: JSON.stringify({
      data: {
        secretToken: 'TOP_SECRET_AUTH_TOKEN',
        node: {
          id: '10000001',
          title: {text: 'SSR Video'},
          browser_native_hd_url: 'https://video.xx.fbcdn.net/v/ssr_hd.mp4'
        }
      }
    })
  };
  const doc = {
    readyState: 'complete',
    documentElement: {},
    querySelectorAll: () => [ssrScript],
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent: event => {
      dispatched.push(event);
      for (const fn of listeners.get(event.type) || []) fn(event);
      return true;
    }
  };

  class FakeXHR {
    open(method, url) { this._url = url; }
    addEventListener(type, fn) { this._onLoad = type === 'load' ? fn : this._onLoad; }
    trigger(status, text) {
      this.status = status;
      this.responseType = 'text';
      this.responseText = text;
      this._onLoad?.();
    }
  }

  const fakeFetch = async () => ({
    ok: true,
    clone: () => ({
      text: async () => [
        'for (;;);{"secret_cookie":"DO_NOT_LEAK","data":{"id":"20000002","browser_native_hd_url":"https://video.xx.fbcdn.net/v/fetch_hd.mp4"}}',
        '{"data":{"id":"20000002","browser_native_sd_url":"https://video.xx.fbcdn.net/v/fetch_sd.mp4"}}'
      ].join('\n')
    })
  });

  const historyObj = {pushState() {}, replaceState() {}};
  const sandbox = {
    location: {hostname: 'www.facebook.com', href: 'https://www.facebook.com/watch/'},
    document: doc,
    window: null,
    history: historyObj,
    XMLHttpRequest: FakeXHR,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    Event: class Event { constructor(type) { this.type = type; } },
    URL,
    atob,
    JSON,
    Map,
    Set,
    WeakSet,
    Reflect,
    Promise,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Math
  };
  sandbox.window = {fetch: fakeFetch};

  vm.runInNewContext(code, sandbox);

  // SSR capture published immediately
  const ssrEvents = dispatched.filter(e => e.type === 'mediaflow:social:media');
  assert.ok(ssrEvents.length >= 1);
  assert.ok(!ssrEvents[0].detail.includes('TOP_SECRET_AUTH_TOKEN'), 'raw tokens must never be forwarded');
  const ssrParsed = JSON.parse(ssrEvents[0].detail);
  assert.equal(ssrParsed.posts[0].id, '10000001');
  assert.equal(ssrParsed.posts[0].variants[0].videoUrl, 'https://video.xx.fbcdn.net/v/ssr_hd.mp4');

  // Fetch NDJSON capture merges HD + SD and strips secret fields
  await sandbox.window.fetch('https://www.facebook.com/api/graphql/', {headers: {Authorization: 'Bearer SECRET'}});
  await new Promise(resolve => setTimeout(resolve, 10));
  const afterFetch = dispatched.filter(e => e.type === 'mediaflow:social:media').at(-1);
  assert.ok(!afterFetch.detail.includes('DO_NOT_LEAK') && !afterFetch.detail.includes('Bearer SECRET'));
  const fetchPosts = JSON.parse(afterFetch.detail).posts;
  const fetchedRec = fetchPosts.find(p => p.id === '20000002');
  assert.ok(fetchedRec);
  assert.equal(fetchedRec.variants.length, 2);

  // XHR capture + LRU eviction (> 96 entries)
  const xhr = new FakeXHR();
  xhr.open('POST', 'https://www.facebook.com/api/graphql/');
  const many = Array.from({length: 110}, (_, i) => ({
    id: String(30000000 + i),
    browser_native_hd_url: `https://video.xx.fbcdn.net/v/vid_${i}.mp4`
  }));
  xhr.trigger(200, JSON.stringify({items: many}));

  // Request specific oldest evicted ID vs newest retained ID
  doc.dispatchEvent(new sandbox.CustomEvent('mediaflow:social:request', {
    detail: JSON.stringify({postIds: ['10000001', '30000109']})
  }));
  const afterReq = JSON.parse(dispatched.filter(e => e.type === 'mediaflow:social:media').at(-1).detail).posts;
  assert.ok(afterReq.some(p => p.id === '30000109'), 'newest LRU entry must be retained');
  assert.ok(!afterReq.some(p => p.id === '10000001'), 'evicted entry past 96 LRU cap must be dropped');

  // History navigation emits mediaflow:social:navigate
  historyObj.pushState({}, '', '/watch/?v=20000002');
  assert.ok(dispatched.some(e => e.type === 'mediaflow:social:navigate'));

  // Hostname guard: non-social host must not wrap fetch or listen
  let nonSocialFetchWrapped = false;
  const origNonSocialFetch = async () => ({ok: true});
  const nonSocialSandbox = {
    location: {hostname: 'example.com', href: 'https://example.com/'},
    document: {readyState: 'complete', addEventListener() { nonSocialFetchWrapped = true; }, querySelectorAll: () => []},
    window: {fetch: origNonSocialFetch},
    history: {pushState() {}, replaceState() {}},
    XMLHttpRequest: FakeXHR
  };
  vm.runInNewContext(code, nonSocialSandbox);
  assert.equal(nonSocialSandbox.window.fetch, origNonSocialFetch);
  assert.equal(nonSocialFetchWrapped, false);
});

test('visibleSocialPlayers supports Facebook Stories pillOffset, TikTok item cards, Pinterest pins, and shortlink HTML canonical resolution', () => {
  const view = makeView();

  // Facebook Stories pillOffset
  const fbStoryDoc = makeDocument({title: 'FB Story'});
  const fbWrap = makeNode({tag: 'div', parent: fbStoryDoc.body, ownerDocument: fbStoryDoc});
  makeNode({tag: 'video', parent: fbWrap, ownerDocument: fbStoryDoc, extra: {paused: false, ended: false}});
  const fbStories = visibleSocialPlayers(fbStoryDoc, 'https://www.facebook.com/stories/1234567890/', view);
  assert.equal(fbStories.length, 1);
  assert.deepEqual(fbStories[0].pillOffset, {top: 54, right: 12});

  // TikTok feed card [data-e2e*="item"]
  const ttDoc = makeDocument({title: 'TikTok'});
  const ttCard = makeNode({tag: 'div', attrs: {'data-e2e': 'recommend-list-item-container'}, parent: ttDoc.body, ownerDocument: ttDoc});
  makeNode({tag: 'a', attrs: {href: '/@alice/video/7350000000000000001'}, parent: ttCard, ownerDocument: ttDoc});
  makeNode({
    tag: 'video',
    attrs: {src: 'https://v16-webapp-prime.tiktokcdn.com/video/tos/useast2a/clip/?mime_type=video_mp4'},
    parent: ttCard,
    ownerDocument: ttDoc,
    extra: {currentSrc: 'https://v16-webapp-prime.tiktokcdn.com/video/tos/useast2a/clip/?mime_type=video_mp4', paused: false, ended: false}
  });
  const ttPlayers = visibleSocialPlayers(ttDoc, 'https://www.tiktok.com/foryou', view);
  assert.equal(ttPlayers.length, 1);
  assert.equal(ttPlayers[0].site, 'tiktok');
  assert.equal(ttPlayers[0].postId, '7350000000000000001');
  assert.equal(ttPlayers[0].directVariants.length, 1);

  // Pinterest card [data-test-id="pin"]
  const pinDoc = makeDocument({title: 'Pinterest'});
  const pinCard = makeNode({tag: 'div', attrs: {'data-test-id': 'pin', 'data-test-pin-id': '987654321012345'}, parent: pinDoc.body, ownerDocument: pinDoc});
  makeNode({
    tag: 'video',
    attrs: {src: 'https://v1.pinimg.com/videos/mc/720p/aa/bb/clip.mp4'},
    parent: pinCard,
    ownerDocument: pinDoc,
    extra: {currentSrc: 'https://v1.pinimg.com/videos/mc/720p/aa/bb/clip.mp4', paused: false, ended: false}
  });
  const pinPlayers = visibleSocialPlayers(pinDoc, 'https://www.pinterest.com/', view);
  assert.equal(pinPlayers.length, 1);
  assert.equal(pinPlayers[0].site, 'pinterest');
  assert.equal(pinPlayers[0].postId, '987654321012345');

  // Shortlink HTML canonical resolution (fb.watch -> /watch/?v=...)
  const shortHtml = `<html><head><link rel="canonical" href="https://www.facebook.com/watch/?v=444555666777"></head><script type="application/json" data-sjs>{"id":"444555666777","browser_native_hd_url":"https://video.xx.fbcdn.net/v/short_hd.mp4"}</script></html>`;
  const shortVideos = extractSocialMediaFromHtml(shortHtml, 'https://fb.watch/sHoRt123/');
  assert.equal(shortVideos.length, 1);
  assert.equal(shortVideos[0].videoUrl, 'https://video.xx.fbcdn.net/v/short_hd.mp4');
});

test('installSocialDetection bridges socialMain events, reports viewport snapshots, and scopes network snapshot to single-video pages', async () => {
  const prev = {
    location: Object.getOwnPropertyDescriptor(globalThis, 'location'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    chrome: Object.getOwnPropertyDescriptor(globalThis, 'chrome'),
    matchMedia: Object.getOwnPropertyDescriptor(globalThis, 'matchMedia'),
    getComputedStyle: Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle'),
    MutationObserver: Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver'),
    CustomEvent: Object.getOwnPropertyDescriptor(globalThis, 'CustomEvent')
  };

  const docListeners = new Map();
  const winListeners = new Map();
  const requests = [];
  const doc = makeDocument({title: 'Instagram Reel'});
  doc.documentElement.ownerDocument = doc;
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, []);
    docListeners.get(type).push(fn);
  };
  doc.dispatchEvent = event => {
    if (event.type === 'mediaflow:social:request') requests.push(JSON.parse(event.detail));
    for (const fn of docListeners.get(event.type) || []) fn(event);
    return true;
  };
  doc.createElement = tag => {
    const el = makeNode({tag, ownerDocument: doc});
    el.style = {
      _map: new Map(),
      getPropertyValue: k => el.style._map.get(k) || '',
      setProperty: (k, v) => el.style._map.set(k, v),
      removeProperty: k => el.style._map.delete(k)
    };
    el.classList = {
      _set: new Set(),
      add: c => el.classList._set.add(c),
      remove: c => el.classList._set.delete(c),
      contains: c => el.classList._set.has(c)
    };
    el.setAttribute = (k, v) => { el._attrs[k] = String(v); };
    el.removeAttribute = k => { delete el._attrs[k]; };
    el.toggleAttribute = (k, force) => { if (force) el._attrs[k] = ''; else delete el._attrs[k]; };
    el.append = (...nodes) => {
      for (const n of nodes) {
        if (typeof n === 'object' && n) { n.parentElement = el; el._children.push(n); }
      }
    };
    el.insertBefore = (child) => { child.parentElement = el; el._children.push(child); return child; };
    el.insertAdjacentHTML = () => {};
    el.replaceChildren = () => { el._children = []; };
    el.remove = () => {};
    el.addEventListener = () => {};
    el.hidePopover = () => {};
    return el;
  };
  doc.createElementNS = (_ns, tag) => doc.createElement(tag);
  doc.body.classList = {
    _set: new Set(),
    add: c => doc.body.classList._set.add(c),
    remove: c => doc.body.classList._set.delete(c),
    contains: c => doc.body.classList._set.has(c)
  };
  doc.body.append = (...nodes) => {
    for (const n of nodes) if (typeof n === 'object' && n) { n.parentElement = doc.body; doc.body._children.push(n); }
  };
  doc.body.insertBefore = (child) => { child.parentElement = doc.body; doc.body._children.push(child); return child; };
  doc.documentElement.append = () => {};
  doc.documentElement.querySelector = () => null;
  doc.documentElement.clientWidth = 1280;

  const wrap = makeNode({tag: 'div', parent: doc.body, ownerDocument: doc});
  wrap.classList = {
    _set: new Set(),
    add: c => wrap.classList._set.add(c),
    remove: c => wrap.classList._set.delete(c),
    contains: c => wrap.classList._set.has(c)
  };
  wrap.append = (...nodes) => {
    for (const n of nodes) if (typeof n === 'object' && n) { n.parentElement = wrap; wrap._children.push(n); }
  };
  wrap.insertBefore = (child) => { child.parentElement = wrap; wrap._children.push(child); return child; };
  wrap.clientTop = 0; wrap.clientLeft = 0; wrap.clientWidth = 640; wrap.scrollTop = 0; wrap.scrollLeft = 0;

  makeNode({
    tag: 'video',
    attrs: {poster: 'https://scontent.cdninstagram.com/v/t51/11223344_556677_n.jpg'},
    parent: wrap,
    ownerDocument: doc,
    extra: {paused: false, ended: false}
  });

  const view = makeView();
  view.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, []);
    winListeners.get(type).push(fn);
  };
  const reelUrl = 'https://www.instagram.com/reel/C8detect1/';

  try {
    Object.defineProperty(globalThis, 'location', {configurable: true, value: {href: reelUrl, hostname: 'www.instagram.com'}});
    Object.defineProperty(globalThis, 'document', {configurable: true, value: doc});
    Object.defineProperty(globalThis, 'window', {configurable: true, value: view});
    Object.defineProperty(globalThis, 'matchMedia', {configurable: true, value: () => ({matches: true})});
    Object.defineProperty(globalThis, 'getComputedStyle', {configurable: true, value: view.getComputedStyle});
    Object.defineProperty(globalThis, 'MutationObserver', {configurable: true, value: class { observe() {} disconnect() {} }});
    Object.defineProperty(globalThis, 'CustomEvent', {configurable: true, value: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }});
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime: {
          id: 'test-ext',
          onMessage: {addListener() {}},
          sendMessage: async msg => {
            if (msg.type === 'media-detection-snapshot') {
              return {
                pageUrl: reelUrl,
                videoInfos: [
                  {videoUrl: 'https://scontent.cdninstagram.com/v/t50/net_720.mp4', format: 'mp4', quality: 720},
                  {videoUrl: 'https://ads.evil.test/track.mp4', format: 'mp4', quality: 1080}
                ]
              };
            }
            return {ok: false, error: 'offline'};
          }
        },
        storage: {local: {get: async () => ({})}, onChanged: {addListener() {}}}
      }
    });

    let updates = 0;
    const detector = installSocialDetection(() => { updates++; });
    assert.ok(detector);
    assert.ok(requests.length >= 1);
    assert.deepEqual(requests[0].postIds, ['C8detect1']);

    // Feed observed socialMain payload over the bridge
    doc.dispatchEvent(new globalThis.CustomEvent('mediaflow:social:media', {
      detail: JSON.stringify({
        posts: [{
          site: 'instagram',
          id: 'C8detect1',
          code: 'C8detect1',
          pageUrl: reelUrl,
          index: 1,
          title: 'Observed Reel',
          thumbnail: 'https://scontent.cdninstagram.com/v/t51/11223344_556677_n.jpg',
          variants: [{videoUrl: 'https://scontent.cdninstagram.com/v/t50/api_1080.mp4', quality: 1080, format: 'mp4'}]
        }]
      })
    }));
    await new Promise(resolve => setTimeout(resolve, 140));

    const snap = detector.snapshot();
    assert.equal(snap.site, 'instagram');
    assert.equal(snap.viewport, true);
    assert.equal(snap.pageUrl, reelUrl);
    assert.equal(snap.videoInfos.length, 2, 'must merge observed API 1080p + single-post network 720p and reject foreign ads.evil.test');
    assert.deepEqual(snap.videoInfos.map(v => v.quality), [1080, 720]);
    assert.ok(updates >= 2);
  } finally {
    for (const [k, desc] of Object.entries(prev)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});

test('Story and Highlight URL parsing covers Instagram Highlights, username buckets, Facebook base64 cards/buckets, and TikTok Stories', () => {
  // Instagram Highlights & username-only Story buckets
  const igHighlightSlide = socialPost('https://www.instagram.com/stories/highlights/17891234567890/3399123456789012345/');
  assert.equal(igHighlightSlide.kind, 'story');
  assert.equal(igHighlightSlide.bucketId, '17891234567890');
  assert.equal(igHighlightSlide.id, '3399123456789012345');
  assert.equal(igHighlightSlide.isBucket, undefined);
  assert.equal(igHighlightSlide.key, 'instagram:story:3399123456789012345');

  const igHighlightBucket = socialPost('https://www.instagram.com/stories/highlights/17891234567890/');
  assert.equal(igHighlightBucket.kind, 'story');
  assert.equal(igHighlightBucket.bucketId, '17891234567890');
  assert.equal(igHighlightBucket.id, '17891234567890');
  assert.equal(igHighlightBucket.isBucket, true);
  assert.equal(igHighlightBucket.key, 'instagram:story:highlight:17891234567890');

  const igUserBucket = socialPost('https://www.instagram.com/stories/Studio_Creator/');
  assert.equal(igUserBucket.kind, 'story');
  assert.equal(igUserBucket.user, 'Studio_Creator');
  assert.equal(igUserBucket.id, 'studio_creator');
  assert.equal(igUserBucket.isBucket, true);
  assert.equal(igUserBucket.key, 'instagram:story:user:studio_creator');
  assert.equal(socialPost('https://www.instagram.com/stories/highlights/'), null);

  // Facebook Stories: bucket + base64 card ID (including URL-encoded = and +-)
  const fbCard = socialPost('https://www.facebook.com/stories/10001234567890/UzpfSVNDOjEwMDAxMjM0NTY3ODkwOjE%3D/');
  assert.equal(fbCard.kind, 'story');
  assert.equal(fbCard.bucketId, '10001234567890');
  assert.equal(fbCard.id, 'UzpfSVNDOjEwMDAxMjM0NTY3ODkwOjE=');
  assert.equal(fbCard.isBucket, undefined);
  assert.equal(fbCard.key, 'facebook:story:UzpfSVNDOjEwMDAxMjM0NTY3ODkwOjE=');

  const fbBucket = socialPost('https://www.facebook.com/stories/10001234567890/');
  assert.equal(fbBucket.kind, 'story');
  assert.equal(fbBucket.bucketId, '10001234567890');
  assert.equal(fbBucket.isBucket, true);
  assert.equal(fbBucket.key, 'facebook:story:bucket:10001234567890');
  assert.equal(socialPost('https://www.facebook.com/stories/create/'), null);

  // TikTok Stories
  const ttUserStory = socialPost('https://www.tiktok.com/@studio_user/story/7411223344556677889');
  assert.equal(ttUserStory.kind, 'story');
  assert.equal(ttUserStory.user, 'studio_user');
  assert.equal(ttUserStory.id, '7411223344556677889');
  assert.equal(ttUserStory.key, 'tiktok:7411223344556677889');

  const ttDirectStory = socialPost('https://www.tiktok.com/story/7411223344556677889');
  assert.equal(ttDirectStory.kind, 'story');
  assert.equal(ttDirectStory.key, 'tiktok:7411223344556677889');

  assert.equal(isStoryUrl('https://www.instagram.com/stories/highlights/1789/'), true);
  assert.equal(isStoryUrl('https://www.facebook.com/stories/1000/Uzpf123=/'), true);
  assert.equal(isStoryUrl('https://www.tiktok.com/@studio/story/7411223344556677889'), true);
  assert.equal(isStoryUrl('https://www.instagram.com/reel/C8abc123/'), false);
});

test('Instagram GraphQL xdt_api__v1__feed__reels_media__connection extracts Highlight video + photo Stories and socialMain captures bucket metadata', () => {
  const gqlHighlight = {
    data: {
      xdt_api__v1__feed__reels_media__connection: {
        edges: [
          {
            node: {
              id: 'highlight:17891234567890',
              title: 'Studio Tour',
              user: {pk: '998877', username: 'studio_creator'},
              items: [
                {
                  pk: '3399000000000000001',
                  id: '3399000000000000001_998877',
                  caption: {text: 'Highlight video slide'},
                  image_versions2: {
                    candidates: [{url: 'https://scontent.cdninstagram.com/v/t51/hl_vid_thumb.jpg', width: 1080, height: 1920}]
                  },
                  video_versions: [
                    {url: 'https://scontent.cdninstagram.com/v/t50/hl_vid_1080.mp4', width: 1080, height: 1920},
                    {url: 'https://scontent.cdninstagram.com/v/t50/hl_vid_720.mp4', width: 720, height: 1280}
                  ]
                },
                {
                  pk: '3399000000000000002',
                  id: '3399000000000000002_998877',
                  accessibility_caption: 'Highlight photo slide',
                  image_versions2: {
                    candidates: [
                      {url: 'https://scontent.cdninstagram.com/v/t51/hl_photo_640.jpg', width: 640, height: 1138},
                      {url: 'https://scontent.cdninstagram.com/v/t51/hl_photo_1080.webp', width: 1080, height: 1920}
                    ]
                  }
                }
              ]
            }
          }
        ]
      }
    }
  };

  // Concrete Highlight video slide
  const vidSlide = extractSocialMedia(gqlHighlight, 'https://www.instagram.com/stories/highlights/17891234567890/3399000000000000001/');
  assert.equal(vidSlide.length, 2);
  assert.deepEqual(vidSlide.map(v => v.quality), [1080, 720]);
  assert.equal(vidSlide[0].kind, 'story');
  assert.equal(vidSlide[0].mediaKind, 'video');
  assert.equal(vidSlide[0].bucketId, '17891234567890');
  assert.equal(vidSlide[0].slideIndex, 1);
  assert.equal(vidSlide[0].slideCount, 2);

  // Concrete Highlight photo slide picks highest-res candidate (1080 WEBP, NOT 640 JPG)
  const photoSlide = extractSocialMedia(gqlHighlight, 'https://www.instagram.com/stories/highlights/17891234567890/3399000000000000002/');
  assert.equal(photoSlide.length, 1);
  assert.equal(photoSlide[0].videoUrl, 'https://scontent.cdninstagram.com/v/t51/hl_photo_1080.webp');
  assert.equal(photoSlide[0].format, 'webp');
  assert.equal(photoSlide[0].quality, 1080);
  assert.equal(photoSlide[0].mediaKind, 'image');
  assert.equal(photoSlide[0].slideIndex, 2);

  // Highlight bucket URL extracts both slides with concrete per-slide pageUrls
  const bucketSlides = extractSocialMedia(gqlHighlight, 'https://www.instagram.com/stories/highlights/17891234567890/');
  assert.equal(bucketSlides.length, 3);
  assert.ok(bucketSlides.some(v => v.pageUrl.endsWith('/3399000000000000001/') && v.format === 'mp4'));
  assert.ok(bucketSlides.some(v => v.pageUrl.endsWith('/3399000000000000002/') && v.format === 'webp'));

  // socialMain/index.js VM harness captures GraphQL Highlights & publishes by bucketId / user
  const code = fs.readFileSync(path.join(repoRoot, 'src/pages/socialMain/index.js'), 'utf8');
  const listeners = new Map();
  const dispatched = [];
  const doc = {
    readyState: 'complete',
    documentElement: {},
    querySelectorAll: () => [{
      nodeType: 1,
      tagName: 'SCRIPT',
      id: '',
      getAttribute: n => (n === 'type' ? 'application/json' : null),
      hasAttribute: n => n === 'data-sjs',
      textContent: JSON.stringify(gqlHighlight)
    }],
    addEventListener: (t, fn) => { listeners.set(t, [...(listeners.get(t) || []), fn]); },
    dispatchEvent: ev => { dispatched.push(ev); for (const fn of listeners.get(ev.type) || []) fn(ev); return true; }
  };
  const sandbox = {
    location: {hostname: 'www.instagram.com', pathname: '/stories/highlights/17891234567890/', href: 'https://www.instagram.com/stories/highlights/17891234567890/'},
    document: doc,
    window: {fetch: async () => ({ok: true, clone: () => ({text: async () => ''})})},
    history: {pushState() {}, replaceState() {}},
    XMLHttpRequest: class { open() {} addEventListener() {} },
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    Event: class { constructor(type) { this.type = type; } },
    URL, atob, JSON, Map, Set, WeakSet, Reflect, Promise, Object, Array, Number, String, Boolean, Math
  };
  vm.runInNewContext(code, sandbox);

  doc.dispatchEvent(new sandbox.CustomEvent('mediaflow:social:request', {
    detail: JSON.stringify({postIds: ['17891234567890'], keys: ['instagram:story:highlight:17891234567890']})
  }));
  const posts = JSON.parse(dispatched.filter(e => e.type === 'mediaflow:social:media').at(-1).detail).posts;
  const vidRec = posts.find(p => p.id === '3399000000000000001');
  const imgRec = posts.find(p => p.id === '3399000000000000002');
  assert.ok(vidRec && imgRec);
  assert.equal(vidRec.bucketId, '17891234567890');
  assert.equal(vidRec.mediaKind, 'video');
  assert.equal(vidRec.pageUrl, 'https://www.instagram.com/stories/highlights/17891234567890/3399000000000000001/');
  assert.equal(imgRec.bucketId, '17891234567890');
  assert.equal(imgRec.mediaKind, 'image');
  assert.equal(imgRec.variants[0].format, 'webp');
  assert.equal(imgRec.slideIndex, 2);
  assert.equal(imgRec.slideCount, 2);
});

test('Facebook Stories unified_stories + attachments[].media extract Video and Photo cards with base64 IDs in social-media.js and socialMain', async () => {
  const bucketId = '10001234567890';
  const vidCardId = 'UzpfSVNDOjEwMDAxMjM0NTY3ODkwOjE=';
  const photoCardId = 'UzpfSVNDOjEwMDAxMjM0NTY3ODkwOjI=';
  const fbStoryPayload = {
    data: {
      bucket: {
        id: bucketId,
        story_bucket_owner: {id: bucketId, name: 'Studio Page'},
        unified_stories: {
          edges: [
            {
              node: {
                id: vidCardId,
                attachments: [
                  {
                    media: {
                      __typename: 'Video',
                      id: '776655443322',
                      width: 1080,
                      height: 1920,
                      preferred_thumbnail: {image: {uri: 'https://scontent.xx.fbcdn.net/v/t15/fb_story_vid_112233.jpg'}},
                      browser_native_hd_url: 'https://video.xx.fbcdn.net/v/t42/fb_story_hd.mp4',
                      browser_native_sd_url: 'https://video.xx.fbcdn.net/v/t42/fb_story_sd.mp4'
                    }
                  }
                ]
              }
            },
            {
              node: {
                id: photoCardId,
                attachments: [
                  {
                    media: {
                      __typename: 'Photo',
                      id: '887766554433',
                      accessibility_caption: 'Studio desk photo',
                      image: {uri: 'https://scontent.xx.fbcdn.net/v/t39/fb_story_photo_720.jpg', width: 720, height: 1280},
                      full_width_image: {uri: 'https://scontent.xx.fbcdn.net/v/t39/fb_story_photo_1080.jpg', width: 1080, height: 1920}
                    }
                  }
                ]
              }
            }
          ]
        }
      }
    }
  };

  // Video Story card
  const fbVid = extractSocialMedia(fbStoryPayload, `https://www.facebook.com/stories/${bucketId}/${vidCardId}/`);
  assert.equal(fbVid.length, 2);
  assert.equal(fbVid[0].kind, 'story');
  assert.equal(fbVid[0].mediaKind, 'video');
  assert.equal(fbVid[0].bucketId, bucketId);
  assert.ok(fbVid.some(v => v.videoUrl.endsWith('fb_story_hd.mp4')));

  // Photo Story card prefers full_width_image (1080 > 720)
  const fbPhoto = extractSocialMedia(fbStoryPayload, `https://www.facebook.com/stories/${bucketId}/${photoCardId}/`);
  assert.equal(fbPhoto.length, 1);
  assert.equal(fbPhoto[0].videoUrl, 'https://scontent.xx.fbcdn.net/v/t39/fb_story_photo_1080.jpg');
  assert.equal(fbPhoto[0].format, 'jpg');
  assert.equal(fbPhoto[0].quality, 1080);
  assert.equal(fbPhoto[0].mediaKind, 'image');

  // socialMain/index.js captures /stories/ fetch response with base64 card IDs
  const code = fs.readFileSync(path.join(repoRoot, 'src/pages/socialMain/index.js'), 'utf8');
  const listeners = new Map();
  const dispatched = [];
  const doc = {
    readyState: 'complete',
    documentElement: {},
    querySelectorAll: () => [],
    addEventListener: (t, fn) => { listeners.set(t, [...(listeners.get(t) || []), fn]); },
    dispatchEvent: ev => { dispatched.push(ev); for (const fn of listeners.get(ev.type) || []) fn(ev); return true; }
  };
  const sandbox = {
    location: {hostname: 'www.facebook.com', pathname: `/stories/${bucketId}/${vidCardId}/`, href: `https://www.facebook.com/stories/${bucketId}/${vidCardId}/`},
    document: doc,
    window: {fetch: async () => ({ok: true, clone: () => ({text: async () => `for (;;);${JSON.stringify(fbStoryPayload)}`})})},
    history: {pushState() {}, replaceState() {}},
    XMLHttpRequest: class { open() {} addEventListener() {} },
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    Event: class { constructor(type) { this.type = type; } },
    URL, atob, JSON, Map, Set, WeakSet, Reflect, Promise, Object, Array, Number, String, Boolean, Math
  };
  vm.runInNewContext(code, sandbox);
  await sandbox.window.fetch(`https://www.facebook.com/stories/${bucketId}/`);
  await new Promise(resolve => setTimeout(resolve, 10));
  const posts = JSON.parse(dispatched.filter(e => e.type === 'mediaflow:social:media').at(-1).detail).posts;
  const fbVidRec = posts.find(p => p.id === vidCardId);
  const fbPhotoRec = posts.find(p => p.id === photoCardId);
  assert.ok(fbVidRec, 'base64 Facebook Story video card must be captured');
  assert.equal(fbVidRec.mediaKind, 'video');
  assert.equal(fbVidRec.pageUrl, `https://www.facebook.com/stories/${bucketId}/${vidCardId}/`);
  assert.ok(fbPhotoRec, 'base64 Facebook Story photo card must be captured');
  assert.equal(fbPhotoRec.mediaKind, 'image');
  assert.equal(fbPhotoRec.variants[0].videoUrl, 'https://scontent.xx.fbcdn.net/v/t39/fb_story_photo_1080.jpg');
});

test('TikTok Stories extract both Video Stories and Photo Stories (imagePost.images)', () => {
  const ttVideoStoryId = '7411223344556677881';
  const ttPhotoStoryId = '7411223344556677882';
  const payload = {
    itemList: [
      {
        id: ttVideoStoryId,
        isStory: true,
        desc: 'TikTok video story',
        author: {uniqueId: 'studio'},
        video: {
          width: 720,
          height: 1280,
          playAddr: 'https://v16-webapp-prime.tiktokcdn.com/video/tos/useast2a/story_vid/?mime_type=video_mp4'
        }
      },
      {
        id: ttPhotoStoryId,
        aweme_type: 40,
        desc: 'TikTok photo story',
        author: {uniqueId: 'studio'},
        imagePost: {
          images: [
            {
              imageWidth: 1080,
              imageHeight: 1920,
              imageURL: {urlList: ['https://p16-sign-va.tiktokcdn.com/tos-useast2a-i-photomode/story_photo.jpeg']}
            }
          ]
        }
      }
    ]
  };

  const vidRes = extractSocialMedia(payload, `https://www.tiktok.com/@studio/story/${ttVideoStoryId}`);
  assert.equal(vidRes.length, 1);
  assert.equal(vidRes[0].format, 'mp4');
  assert.equal(vidRes[0].kind, 'story');

  const photoRes = extractSocialMedia(payload, `https://www.tiktok.com/story/${ttPhotoStoryId}`);
  assert.equal(photoRes.length, 1);
  assert.equal(photoRes[0].format, 'jpg');
  assert.equal(photoRes[0].mediaKind, 'image');
  assert.equal(photoRes[0].quality, 1080);

  // Regular TikTok video URL must NOT extract photo-only imagePost
  assert.deepEqual(extractSocialMedia(payload, `https://www.tiktok.com/@studio/video/${ttPhotoStoryId}`), []);
});

test('Story viewport detection handles posterless Story video stage img, progress-bar slide matching, and strict Photo Story detection', () => {
  const view = makeView({width: 1280, height: 800});

  // 1. Story <video> with no poster attribute matches prominent stage <img> (>=160px) and ignores 32px avatar
  const vidStoryDoc = makeDocument({title: 'Highlight'});
  const stage = makeNode({tag: 'div', parent: vidStoryDoc.body, ownerDocument: vidStoryDoc, rect: {left: 460, top: 80, right: 820, bottom: 720, width: 360, height: 640}});
  makeNode({
    tag: 'img',
    attrs: {src: 'https://scontent.cdninstagram.com/v/t51/11111111_avatar.jpg', alt: 'author avatar'},
    parent: stage,
    ownerDocument: vidStoryDoc,
    rect: {left: 472, top: 96, right: 504, bottom: 128, width: 32, height: 32}
  });
  makeNode({
    tag: 'img',
    attrs: {src: 'https://scontent-iad3-1.cdninstagram.com/v/t51/88990011_stage_poster.jpg?oh=1'},
    parent: stage,
    ownerDocument: vidStoryDoc,
    rect: {left: 460, top: 80, right: 820, bottom: 720, width: 360, height: 640}
  });
  makeNode({
    tag: 'video',
    attrs: {src: 'blob:https://www.instagram.com/story'},
    parent: stage,
    ownerDocument: vidStoryDoc,
    rect: {left: 460, top: 80, right: 820, bottom: 720, width: 360, height: 640},
    extra: {paused: false, ended: false}
  });
  const observedHighlight = {
    posts: [
      {
        site: 'instagram',
        kind: 'story',
        mediaKind: 'video',
        id: '3399000001',
        code: '3399000001',
        bucketId: '17891234',
        slideIndex: 1,
        slideCount: 2,
        pageUrl: 'https://www.instagram.com/stories/highlights/17891234/3399000001/',
        thumbnail: 'https://scontent.cdninstagram.com/v/t51/99999999_slide1.jpg',
        variants: [{videoUrl: 'https://scontent.cdninstagram.com/v/t50/slide1.mp4', quality: 1080, format: 'mp4'}]
      },
      {
        site: 'instagram',
        kind: 'story',
        mediaKind: 'video',
        id: '3399000002',
        code: '3399000002',
        bucketId: '17891234',
        slideIndex: 2,
        slideCount: 2,
        pageUrl: 'https://www.instagram.com/stories/highlights/17891234/3399000002/',
        thumbnail: 'https://scontent-lax3-2.cdninstagram.com/v/t51/88990011_stage_poster.jpg?oh=2',
        variants: [{videoUrl: 'https://scontent.cdninstagram.com/v/t50/slide2.mp4', quality: 1080, format: 'mp4'}]
      }
    ]
  };
  const matched = visibleSocialPlayers(vidStoryDoc, 'https://www.instagram.com/stories/highlights/17891234/', view, observedHighlight);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].pageUrl, 'https://www.instagram.com/stories/highlights/17891234/3399000002/');
  assert.deepEqual(matched[0].pillOffset, {top: 54, right: 12});

  // 2. Bucket + progress-bar active slide index match (even with no poster or stage img)
  const progDoc = makeDocument({title: 'Highlight Bucket'});
  const progStage = makeNode({tag: 'div', parent: progDoc.body, ownerDocument: progDoc, rect: {left: 460, top: 80, right: 820, bottom: 720, width: 360, height: 640}});
  makeNode({tag: 'div', attrs: {role: 'progressbar', 'aria-valuenow': '100'}, parent: progStage, ownerDocument: progDoc});
  makeNode({tag: 'div', attrs: {role: 'progressbar', 'aria-valuenow': '42'}, parent: progStage, ownerDocument: progDoc});
  makeNode({
    tag: 'video',
    attrs: {src: 'blob:https://www.instagram.com/story2'},
    parent: progStage,
    ownerDocument: progDoc,
    rect: {left: 460, top: 80, right: 820, bottom: 720, width: 360, height: 640},
    extra: {paused: false, ended: false}
  });
  const progPlayers = visibleSocialPlayers(progDoc, 'https://www.instagram.com/stories/highlights/17891234/', view, observedHighlight);
  assert.equal(progPlayers.length, 1);
  assert.equal(progPlayers[0].pageUrl, 'https://www.instagram.com/stories/highlights/17891234/3399000002/');

  // 3. Photo Story detection: detects single stage <img> (>=200x260), ignores tray/avatars, prefers captured highest-res CDN photo
  const photoDoc = makeDocument({title: 'Photo Story'});
  const tray = makeNode({tag: 'nav', attrs: {'aria-label': 'Stories tray'}, parent: photoDoc.body, ownerDocument: photoDoc});
  makeNode({
    tag: 'img',
    attrs: {src: 'https://scontent.cdninstagram.com/v/t51/tray_thumb.jpg'},
    parent: tray,
    ownerDocument: photoDoc,
    rect: {left: 20, top: 20, right: 260, bottom: 320, width: 240, height: 300}
  });
  const photoWrap = makeNode({tag: 'div', parent: photoDoc.body, ownerDocument: photoDoc, rect: {left: 460, top: 80, right: 820, bottom: 720, width: 360, height: 640}});
  makeNode({
    tag: 'img',
    attrs: {src: 'https://scontent.cdninstagram.com/v/t51/avatar_small.jpg', alt: 'profile picture'},
    parent: photoWrap,
    ownerDocument: photoDoc,
    rect: {left: 472, top: 96, right: 504, bottom: 128, width: 32, height: 32}
  });
  const stagePhotoImg = makeNode({
    tag: 'img',
    attrs: {src: 'https://scontent.cdninstagram.com/v/t51/photo_dom_720.jpg'},
    parent: photoWrap,
    ownerDocument: photoDoc,
    rect: {left: 460, top: 80, right: 820, bottom: 720, width: 360, height: 640},
    extra: {currentSrc: 'https://scontent.cdninstagram.com/v/t51/photo_dom_720.jpg', naturalWidth: 720, naturalHeight: 1280}
  });
  const observedPhoto = {
    posts: [{
      site: 'instagram',
      kind: 'story',
      mediaKind: 'image',
      id: '3399000009',
      code: '3399000009',
      user: 'studio_creator',
      slideIndex: 1,
      slideCount: 1,
      pageUrl: 'https://www.instagram.com/stories/studio_creator/3399000009/',
      thumbnail: 'https://scontent.cdninstagram.com/v/t51/photo_hi_1080.jpg',
      variants: [{videoUrl: 'https://scontent.cdninstagram.com/v/t51/photo_hi_1080.jpg', quality: 1080, format: 'jpg', mediaKind: 'image'}]
    }]
  };
  const photoPlayers = visibleSocialPlayers(photoDoc, 'https://www.instagram.com/stories/studio_creator/', view, observedPhoto);
  assert.equal(photoPlayers.length, 1);
  assert.equal(photoPlayers[0].element, stagePhotoImg);
  assert.equal(photoPlayers[0].mediaKind, 'image');
  assert.equal(photoPlayers[0].pageUrl, 'https://www.instagram.com/stories/studio_creator/3399000009/');
  assert.equal(photoPlayers[0].direct, 'https://scontent.cdninstagram.com/v/t51/photo_hi_1080.jpg');
  assert.deepEqual(photoPlayers[0].pillOffset, {top: 54, right: 12});

  // 4. Non-Story Instagram feed page MUST NOT attach buttons to photos
  assert.deepEqual(visibleSocialPlayers(photoDoc, 'https://www.instagram.com/', view, observedPhoto), []);
});

test('Security and end-to-end photo Story download pipeline enforce strict video/image isolation', async () => {
  // socialMediaUrl remains strictly video-only
  assert.equal(socialMediaUrl('https://scontent.cdninstagram.com/v/t51/story.jpg', 'instagram'), '');
  assert.equal(socialMediaUrl('https://scontent.xx.fbcdn.net/v/t39/story.png', 'facebook'), '');
  assert.equal(socialMediaUrl('https://scontent.cdninstagram.com/v/t51/story.webp', 'instagram'), '');

  // socialImageUrl validates platform HTTPS CDNs and rejects unsafe/foreign URLs
  assert.equal(socialImageUrl('https://scontent.cdninstagram.com/v/t51/story.jpg', 'instagram'), 'https://scontent.cdninstagram.com/v/t51/story.jpg');
  assert.equal(socialImageUrl('https://scontent.xx.fbcdn.net/v/t39/story.webp', 'facebook'), 'https://scontent.xx.fbcdn.net/v/t39/story.webp');
  assert.equal(socialImageUrl('https://p16-sign-va.tiktokcdn.com/tos/photo.jpeg', 'tiktok'), 'https://p16-sign-va.tiktokcdn.com/tos/photo.jpeg');
  for (const bad of [
    ['https://attacker.test/photo.jpg', 'instagram'],
    ['http://scontent.cdninstagram.com/v/t51/story.jpg', 'instagram'],
    ['https://user:pass@scontent.cdninstagram.com/v/t51/story.jpg', 'instagram'],
    ['blob:https://www.instagram.com/1234', 'instagram'],
    ['data:image/jpeg;base64,AAAA', 'instagram'],
    ['https://scontent.cdninstagram.com/v/t51/payload.svg', 'instagram'],
    ['https://scontent.cdninstagram.com/v/t51/login.html', 'instagram'],
    ['https://scontent.cdninstagram.com/v/t51/script.js', 'instagram'],
    ['https://scontent.cdninstagram.com/v/t51/clip.mp4', 'instagram'],
    ['https://scontent.cdninstagram.com/v/t51/audio.m4a', 'instagram']
  ]) {
    assert.equal(socialImageUrl(bad[0], bad[1]), '', `socialImageUrl must reject ${bad[0]}`);
  }

  assert.equal(isStoryImageFormat('jpg'), true);
  assert.equal(isStoryImageFormat('jpeg'), true);
  assert.equal(isStoryImageFormat('webp'), true);
  assert.equal(isStoryImageFormat('png'), true);
  assert.equal(isStoryImageFormat('mp4'), false);
  assert.equal(isStoryImageFormat('svg'), false);

  // media-discovery.js strictly gates image formats to Story URLs only
  const discovery = createMediaDiscovery();
  discovery.report({
    pageUrl: 'https://www.instagram.com/p/C8feedPost/',
    videoInfos: [
      {videoUrl: 'https://scontent.cdninstagram.com/v/t51/photo.jpg', format: 'jpg', quality: 1080, pageUrl: 'https://www.instagram.com/p/C8feedPost/'}
    ]
  }, {tab: {id: 10, url: 'https://www.instagram.com/p/C8feedPost/'}, url: 'https://www.instagram.com/p/C8feedPost/', frameId: 0});
  assert.deepEqual(discovery.snapshot(10), [], 'media-discovery must reject image formats on non-Story Instagram posts');

  discovery.report({
    pageUrl: 'https://example.com/watch/1',
    videoInfos: [
      {videoUrl: 'https://scontent.cdninstagram.com/v/t51/photo.jpg', format: 'jpg', quality: 1080, pageUrl: 'https://example.com/watch/1'}
    ]
  }, {tab: {id: 11, url: 'https://example.com/watch/1'}, url: 'https://example.com/watch/1', frameId: 0});
  assert.deepEqual(discovery.snapshot(11), [], 'media-discovery must reject image formats on non-social sites');

  const storyUrl = 'https://www.instagram.com/stories/studio_creator/3399000009/';
  discovery.report({
    pageUrl: storyUrl,
    videoInfos: [
      {videoUrl: 'https://scontent.cdninstagram.com/v/t51/photo.jpeg', format: 'jpeg', quality: 1080, pageUrl: storyUrl},
      {videoUrl: 'https://evil.test/photo.jpg', format: 'jpg', quality: 1080, pageUrl: storyUrl}
    ]
  }, {tab: {id: 12, url: storyUrl}, url: storyUrl, frameId: 0});
  const storySnap = discovery.snapshot(12, storyUrl);
  assert.equal(storySnap.length, 1);
  assert.equal(storySnap[0].format, 'jpg');
  assert.equal(storySnap[0].videoUrl, 'https://scontent.cdninstagram.com/v/t51/photo.jpeg');

  // bestPlayerDownload picks highest-res photo when no MP4 exists
  const picked = bestPlayerDownload([
    {videoUrl: 'https://scontent.cdninstagram.com/v/t51/p720.jpg', format: 'jpg', quality: 720},
    {videoUrl: 'https://scontent.cdninstagram.com/v/t51/p1080.webp', format: 'webp', quality: 1080}
  ]);
  assert.equal(picked.videoUrl, 'https://scontent.cdninstagram.com/v/t51/p1080.webp');

  // popup normalizeFormat preserves jpg/webp/png and normalizes jpeg -> jpg
  assert.equal(normalizeFormat('jpeg', 'https://scontent.cdninstagram.com/v/a.jpeg'), 'jpg');
  assert.equal(normalizeFormat('webp', 'https://scontent.cdninstagram.com/v/a.webp'), 'webp');
  assert.equal(normalizeFormat('png', 'https://scontent.cdninstagram.com/v/a.png'), 'png');

  // message-router enqueue normalizes image formats and forces outputFormat: 'source'
  const admitted = [];
  const routes = buildQueueRoutes({
    settingsStorage: {get: async () => ({outputFormat: 'mp4'})},
    admit: async task => { admitted.push(task); return 'task-1'; }
  });
  await routes['download-queue-enqueue']({url: 'https://scontent.cdninstagram.com/v/t51/story.jpeg', format: 'jpeg', outputFormat: 'mp4'});
  assert.equal(admitted[0].format, 'jpg');
  assert.equal(admitted[0].outputFormat, 'source');

  // file-saver maps jpg/webp/png to proper image MIME types and extensions
  const prevChrome = globalThis.chrome;
  const savedMimes = [];
  const savedNames = [];
  try {
    globalThis.chrome = {
      runtime: {
        lastError: null,
        sendMessage: async msg => {
          savedMimes.push(msg.mimeType);
          return {ok: true, blobUrl: 'blob:chrome-extension://test/img'};
        }
      },
      downloads: {
        onChanged: {addListener() {}, removeListener() {}},
        download: (opts, cb) => { savedNames.push(opts.filename); cb(1); },
        search: async () => [{id: 1, state: 'complete'}]
      }
    };
    const saver = createFileSaver({
      ensureOffscreen: async () => {},
      formatFilename: (name, ext) => `${name}.${ext}`,
      withSubdir: name => name,
      notify: async () => {}
    });
    await saver.saveFile({opfsFileName: 'a.jpg', fileName: 'Story 1', format: 'jpeg', downloadSubdir: ''});
    await saver.saveFile({opfsFileName: 'b.webp', fileName: 'Story 2', format: 'webp', downloadSubdir: ''});
    await saver.saveFile({opfsFileName: 'c.png', fileName: 'Story 3', format: 'png', downloadSubdir: ''});
    assert.deepEqual(savedMimes, ['image/jpeg', 'image/webp', 'image/png']);
    assert.deepEqual(savedNames, ['Story 1.jpg', 'Story 2.webp', 'Story 3.png']);
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('Regression tests: FB bucket avatar isolation, nested playable_video on numeric Story URLs, and query-string /stories/ non-Story rejection', async () => {
  // 1 & 2. FB bucket with owner avatar + bucket preview_image + nested playable_video with distinct numeric video ID
  const bucketId = '100012345678901';
  const cardId = 'UzpfSVNDOjEwMDAxMjM0NTY3ODkwMTo5OQ==';
  const fbBucketPayload = {
    data: {
      bucket: {
        id: bucketId,
        url: `https://www.facebook.com/stories/${bucketId}/`,
        preview_image: {uri: 'https://scontent.xx.fbcdn.net/v/t39/bucket-preview.jpg'},
        story_bucket_owner: {
          __typename: 'User',
          id: bucketId,
          name: 'Studio Owner',
          url: `https://www.facebook.com/stories/${bucketId}/`,
          image: {uri: 'https://scontent.xx.fbcdn.net/v/t39/owner-avatar.jpg'}
        },
        unified_stories: {
          edges: [
            {
              node: {
                id: cardId,
                attachments: [
                  {
                    media: {
                      __typename: 'Video',
                      id: '444555666777',
                      preferred_thumbnail: {image: {uri: 'https://scontent.xx.fbcdn.net/v/t15/video_thumb.jpg'}},
                      playable_video: {
                        id: '555666777888',
                        width: 1080,
                        height: 1920,
                        browser_native_hd_url: 'https://video.xx.fbcdn.net/v/t42/nested_playable_hd.mp4'
                      }
                    }
                  }
                ]
              }
            }
          ]
        }
      }
    }
  };

  // Bucket URL must extract ONLY the nested playable_video MP4 — never owner-avatar.jpg, bucket-preview.jpg, thumb.jpg, or double-bucket URL
  const bucketExtracted = extractSocialMedia(fbBucketPayload, `https://www.facebook.com/stories/${bucketId}/`);
  assert.equal(bucketExtracted.length, 1);
  assert.equal(bucketExtracted[0].videoUrl, 'https://video.xx.fbcdn.net/v/t42/nested_playable_hd.mp4');
  assert.equal(bucketExtracted[0].format, 'mp4');
  assert.equal(bucketExtracted[0].pageUrl, `https://www.facebook.com/stories/${bucketId}/${cardId}/`);
  assert.ok(bucketExtracted.every(v => !v.videoUrl.includes('owner-avatar') && !v.videoUrl.includes('bucket-preview') && !v.videoUrl.includes('video_thumb')));

  // Concrete numeric Story card URL must also traverse nested playable_video with a different numeric video ID
  const numericCardId = '999888777666';
  const numericCardPayload = {
    id: numericCardId,
    attachments: [{
      media: {
        __typename: 'Video',
        id: '111222333444',
        preferred_thumbnail: {image: {uri: 'https://scontent.xx.fbcdn.net/v/t15/num_thumb.jpg'}},
        playable_video: {
          id: '555666777888',
          browser_native_hd_url: 'https://video.xx.fbcdn.net/v/t42/numeric_card_hd.mp4'
        }
      }
    }]
  };
  const numericCardRes = extractSocialMedia(numericCardPayload, `https://www.facebook.com/stories/${bucketId}/${numericCardId}/`);
  assert.equal(numericCardRes.length, 1);
  assert.equal(numericCardRes[0].videoUrl, 'https://video.xx.fbcdn.net/v/t42/numeric_card_hd.mp4');
  assert.equal(numericCardRes[0].format, 'mp4');

  // socialMain/index.js must NOT capture bucket preview_image or story_bucket_owner avatar as standalone Story cards
  const code = fs.readFileSync(path.join(repoRoot, 'src/pages/socialMain/index.js'), 'utf8');
  const listeners = new Map();
  const dispatched = [];
  const doc = {
    readyState: 'complete',
    documentElement: {},
    querySelectorAll: () => [{
      nodeType: 1,
      tagName: 'SCRIPT',
      id: '',
      getAttribute: n => (n === 'type' ? 'application/json' : null),
      hasAttribute: n => n === 'data-sjs',
      textContent: JSON.stringify(fbBucketPayload)
    }],
    addEventListener: (t, fn) => { listeners.set(t, [...(listeners.get(t) || []), fn]); },
    dispatchEvent: ev => { dispatched.push(ev); for (const fn of listeners.get(ev.type) || []) fn(ev); return true; }
  };
  const sandbox = {
    location: {hostname: 'www.facebook.com', pathname: `/stories/${bucketId}/`, href: `https://www.facebook.com/stories/${bucketId}/`},
    document: doc,
    window: {fetch: async () => ({ok: true, clone: () => ({text: async () => ''})})},
    history: {pushState() {}, replaceState() {}},
    XMLHttpRequest: class { open() {} addEventListener() {} },
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    Event: class { constructor(type) { this.type = type; } },
    URL, atob, JSON, Map, Set, WeakSet, Reflect, Promise, Object, Array, Number, String, Boolean, Math
  };
  vm.runInNewContext(code, sandbox);
  const posts = JSON.parse(dispatched.filter(e => e.type === 'mediaflow:social:media').at(-1).detail).posts;
  const storyPosts = posts.filter(p => p.kind === 'story');
  assert.equal(storyPosts.length, 1, 'only the real Story card should be captured, never bucket preview or owner avatar');
  assert.equal(storyPosts[0].id, cardId);
  assert.equal(storyPosts[0].variants[0].videoUrl, 'https://video.xx.fbcdn.net/v/t42/nested_playable_hd.mp4');
  assert.ok(posts.every(p => !JSON.stringify(p).includes('owner-avatar') && !JSON.stringify(p).includes('bucket-preview')));

  // 3. isStoryUrl and Photo Story detection reject /stories/ in query strings and /stories/create/
  assert.equal(isStoryUrl('https://www.instagram.com/p/C8AbCdEfG12/?next=/stories/alice/'), false);
  assert.equal(isStoryUrl('https://www.facebook.com/watch/?v=123456&ref=/stories/1000/'), false);
  assert.equal(isStoryUrl('https://www.facebook.com/stories/create/'), false);
  assert.equal(isStoryUrl('https://www.instagram.com/stories/highlights/'), false);
  assert.equal(isStoryUrl('https://www.tiktok.com/@studio/video/7411223344556677889?from=/story/12345'), false);

  const view = makeView({width: 1280, height: 800});
  const photoPostDoc = makeDocument({title: 'Regular IG Photo Post'});
  const postWrap = makeNode({tag: 'article', parent: photoPostDoc.body, ownerDocument: photoPostDoc, rect: {left: 420, top: 80, right: 860, bottom: 700, width: 440, height: 620}});
  makeNode({
    tag: 'img',
    attrs: {src: 'https://scontent.cdninstagram.com/v/t51/regular_feed_photo.jpg'},
    parent: postWrap,
    ownerDocument: photoPostDoc,
    rect: {left: 420, top: 80, right: 860, bottom: 700, width: 440, height: 620},
    extra: {currentSrc: 'https://scontent.cdninstagram.com/v/t51/regular_feed_photo.jpg', naturalWidth: 1080, naturalHeight: 1350}
  });
  assert.deepEqual(
    visibleSocialPlayers(photoPostDoc, 'https://www.instagram.com/p/C8AbCdEfG12/?next=/stories/alice/', view),
    [],
    'regular /p/ photo post with /stories/ in query string must never get a Photo Story pill'
  );
  assert.deepEqual(
    visibleSocialPlayers(photoPostDoc, 'https://www.facebook.com/stories/create/', view),
    [],
    'Facebook /stories/create/ must never get a Photo Story pill'
  );
});

test('Regression: Bluesky video.cdn.bsky.app, TikTok webapp/HLS fields, and separate-audio social HLS', async () => {
  // 1. Bluesky video.cdn.bsky.app CDN media & thumbnail allowlist
  assert.equal(
    socialMediaUrl('https://video.cdn.bsky.app/hls/did:plc:abc/cid123/playlist.m3u8', 'bsky'),
    'https://video.cdn.bsky.app/hls/did:plc:abc/cid123/playlist.m3u8'
  );
  assert.equal(
    socialThumbnailUrl('https://video.cdn.bsky.app/hls/did:plc:abc/cid123/thumbnail.jpg', 'bsky'),
    'https://video.cdn.bsky.app/hls/did:plc:abc/cid123/thumbnail.jpg'
  );

  // 2. TikTok webapp-prime CDN and PlayAddrHls extraction
  assert.equal(
    socialMediaUrl('https://v16-webapp-prime.tiktok.com/video/tos/useast2a/master.m3u8?a=1', 'tiktok'),
    'https://v16-webapp-prime.tiktok.com/video/tos/useast2a/master.m3u8?a=1'
  );
  const ttPosts = extractSocialMedia({
    aweme_list: [{
      aweme_id: '7499999999999999999',
      desc: 'TikTok HLS Clip',
      author: {unique_id: 'creator'},
      video: {
        width: 720,
        height: 1280,
        play_addr_hls: {
          url_list: ['https://v16-webapp-prime.tiktok.com/video/tos/useast2a/hls.m3u8']
        }
      }
    }]
  }, 'https://www.tiktok.com/@creator/video/7499999999999999999');
  assert.equal(ttPosts.length, 1);
  assert.equal(ttPosts[0].format, 'm3u8');
  assert.equal(ttPosts[0].videoUrl, 'https://v16-webapp-prime.tiktok.com/video/tos/useast2a/hls.m3u8');

  // 3. Separate-audio-only HLS master playlist returns paired {videoUrl, audioUrl}
  const sepMaster = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a1",NAME="Main",DEFAULT=YES,URI="https://v.redd.it/abc/HLS_AUDIO_160_K.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,AUDIO="a1"',
    'https://v.redd.it/abc/HLS_720.m3u8'
  ].join('\n');
  const expanded = await expandSocialPlaylist(
    {videoUrl: 'https://v.redd.it/abc/HLSPlaylist.m3u8', site: 'reddit'},
    async () => sepMaster
  );
  assert.equal(expanded.length, 1);
  assert.equal(expanded[0].videoUrl, 'https://v.redd.it/abc/HLS_720.m3u8');
  assert.equal(expanded[0].audioUrl, 'https://v.redd.it/abc/HLS_AUDIO_160_K.m3u8');
});

test('Regression: chooseOverlayHost climbs past nested video wrappers and letterboxed click-shields inside Instagram modals', () => {
  const view = makeView({width: 1280, height: 800});
  const doc = makeDocument({title: 'Instagram Post Modal'});
  const dialog = makeNode({
    tag: 'div',
    attrs: {role: 'dialog'},
    parent: doc.body,
    ownerDocument: doc,
    rect: {left: 140, top: 40, right: 1140, bottom: 760, width: 1000, height: 720}
  });
  const article = makeNode({
    tag: 'article',
    parent: dialog,
    ownerDocument: doc,
    rect: {left: 140, top: 40, right: 1140, bottom: 760, width: 1000, height: 720}
  });
  makeNode({
    tag: 'a',
    attrs: {href: '/p/C9ModalReel/'},
    parent: article,
    ownerDocument: doc,
    rect: {left: 660, top: 60, right: 780, bottom: 80, width: 120, height: 20}
  });
  const modalRow = makeNode({
    tag: 'div',
    parent: article,
    ownerDocument: doc,
    rect: {left: 140, top: 40, right: 1140, bottom: 760, width: 1000, height: 720}
  });
  // Letterboxed video stage (500px wide) containing a 400px-wide video nested 3 wrappers deep
  const stage = makeNode({
    tag: 'div',
    id: 'ig-modal-stage',
    parent: modalRow,
    ownerDocument: doc,
    rect: {left: 140, top: 40, right: 640, bottom: 760, width: 500, height: 720}
  });
  const videoLayer = makeNode({
    tag: 'div',
    parent: stage,
    ownerDocument: doc,
    rect: {left: 190, top: 40, right: 590, bottom: 760, width: 400, height: 720}
  });
  const innerWrap1 = makeNode({
    tag: 'div',
    parent: videoLayer,
    ownerDocument: doc,
    rect: {left: 190, top: 40, right: 590, bottom: 760, width: 400, height: 720}
  });
  const innerWrap2 = makeNode({
    tag: 'div',
    parent: innerWrap1,
    ownerDocument: doc,
    rect: {left: 190, top: 40, right: 590, bottom: 760, width: 400, height: 720}
  });
  makeNode({
    tag: 'video',
    attrs: {poster: 'https://scontent.cdninstagram.com/v/t51.2885-15/modal_99887766.jpg'},
    parent: innerWrap2,
    ownerDocument: doc,
    rect: {left: 190, top: 40, right: 590, bottom: 760, width: 400, height: 720},
    extra: {paused: false, ended: false}
  });
  // Transparent click-shield sibling at stage level (3 levels above video.parentElement)
  makeNode({
    tag: 'div',
    id: 'ig-modal-click-shield',
    parent: stage,
    ownerDocument: doc,
    rect: {left: 140, top: 40, right: 640, bottom: 760, width: 500, height: 720}
  });
  // Non-overlapping comments sidebar to the right
  makeNode({
    tag: 'div',
    id: 'ig-modal-comments',
    parent: modalRow,
    ownerDocument: doc,
    rect: {left: 640, top: 40, right: 1140, bottom: 760, width: 500, height: 720}
  });

  const players = visibleSocialPlayers(doc, 'https://www.instagram.com/p/C9ModalReel/', view);
  assert.equal(players.length, 1);
  assert.equal(
    players[0].overlayHost,
    stage,
    'overlayHost must climb through intermediate wrappers and letterboxed parents to escape click-shield without overshooting to comments row'
  );

  // If a dialog-level overlay also covers the video above <article>, overlayHost climbs to the dialog
  makeNode({
    tag: 'div',
    attrs: {role: 'button'},
    parent: dialog,
    ownerDocument: doc,
    rect: {left: 140, top: 40, right: 640, bottom: 760, width: 500, height: 720}
  });
  const dialogPlayers = visibleSocialPlayers(doc, 'https://www.instagram.com/p/C9ModalReel/', view);
  assert.equal(dialogPlayers.length, 1);
  assert.equal(dialogPlayers[0].overlayHost, dialog, 'overlayHost must climb to dialog when a dialog sibling covers the video');
});

test('Regression: empty HLS expansion never erases detected video qualities', async () => {
  const prev = {
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    matchMedia: Object.getOwnPropertyDescriptor(globalThis, 'matchMedia'),
    getComputedStyle: Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle'),
    chrome: Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  };
  const doc = makeDocument({title: 'Bluesky Video'});
  doc.documentElement.clientWidth = 1280;
  doc.createElement = tag => {
    const el = makeNode({tag, ownerDocument: doc});
    el.style = {
      _map: new Map(),
      getPropertyValue: k => el.style._map.get(k) || '',
      setProperty: (k, v) => el.style._map.set(k, v),
      removeProperty: k => el.style._map.delete(k)
    };
    el.classList = {
      _set: new Set(),
      add: c => el.classList._set.add(c),
      remove: c => el.classList._set.delete(c),
      contains: c => el.classList._set.has(c)
    };
    el.setAttribute = (k, v) => { el._attrs[k] = String(v); };
    el.removeAttribute = k => { delete el._attrs[k]; };
    el.toggleAttribute = (k, force) => { if (force) el._attrs[k] = ''; else delete el._attrs[k]; };
    el.append = (...nodes) => { for (const n of nodes) if (typeof n === 'object' && n) { n.parentElement = el; el._children.push(n); } };
    el.insertBefore = child => { child.parentElement = el; el._children.push(child); return child; };
    el.insertAdjacentHTML = () => {};
    el.replaceChildren = (...nodes) => { el._children = []; el.append(...nodes); };
    el.remove = () => {};
    el.addEventListener = () => {};
    el.hidePopover = () => {};
    el.matches = selector => {
      if (selector === ':popover-open' || selector === ':hover,:focus-within') return false;
      return makeNode({tag, ownerDocument: doc}).matches(selector);
    };
    return el;
  };
  const host = makeNode({tag: 'div', parent: doc.body, ownerDocument: doc});
  host.classList = {_set: new Set(), add: c => host.classList._set.add(c), remove: c => host.classList._set.delete(c), contains: c => host.classList._set.has(c)};
  host.append = (...nodes) => { for (const n of nodes) if (typeof n === 'object' && n) { n.parentElement = host; host._children.push(n); } };
  host.insertBefore = child => { child.parentElement = host; host._children.push(child); return child; };
  host.isConnected = true;
  host.clientTop = 0; host.clientLeft = 0; host.clientWidth = 640; host.scrollTop = 0; host.scrollLeft = 0;
  const videoEl = makeNode({tag: 'video', parent: host, ownerDocument: doc});
  const entry = {
    element: videoEl,
    overlayHost: host,
    pageUrl: 'https://bsky.app/profile/alice.bsky.social/post/3k2empty',
    sourceKey: 'bsky:alice:3k2empty',
    title: 'Bluesky Clip'
  };
  const hlsSource = {
    videoUrl: 'https://video.bsky.app/watch/did:plc:abc/bafkreiempty/playlist.m3u8',
    quality: 'Auto',
    format: 'm3u8',
    pageUrl: entry.pageUrl,
    title: entry.title
  };
  const view = makeView();
  try {
    Object.defineProperty(globalThis, 'document', {configurable: true, value: { ...doc, addEventListener() {} }});
    Object.defineProperty(globalThis, 'window', {configurable: true, value: view});
    Object.defineProperty(globalThis, 'matchMedia', {configurable: true, value: () => ({matches: true})});
    Object.defineProperty(globalThis, 'getComputedStyle', {configurable: true, value: view.getComputedStyle});
    Object.defineProperty(globalThis, 'chrome', {configurable: true, value: {storage: {local: {get: async () => ({})}, onChanged: {addListener() {}}}}});

    let expandCalls = 0;
    const buttons = createPlayerDownloadButtons({
      variants: () => [hlsSource],
      visiblePlayers: () => [entry],
      pageScoped: true,
      expandPlaylist: async () => { expandCalls++; return []; }
    });
    buttons.sync([entry]);
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(expandCalls, 1);
    const pill = host._children.find(n => n.className === 'mediaflow-download-pill');
    assert.ok(pill);
    const trigger = pill._children[0];
    const menu = pill._children[2];
    const list = menu._children[0];
    const options = list._children[0];
    const note = list._children[1];
    assert.equal(trigger._children[0].textContent, 'Auto HLS');
    assert.equal(options._children.length, 1, 'master HLS choice must stay visible when expandPlaylist returns []');
    assert.equal(note.hidden, true, 'must not show "No downloadable qualities found."');
  } finally {
    for (const [k, desc] of Object.entries(prev)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});

test('Regression: socialMain handles chunked loading scripts, URL fetch/XHR, huge Relay boilerplate, Story with code, TikTok regional CDNs/urlList, and Meta extensionless video', async () => {
  const code = fs.readFileSync(path.join(repoRoot, 'src/pages/socialMain/index.js'), 'utf8');

  // 1. Instagram: chunked script during readyState='loading' + URL fetch + >12k boilerplate nodes + Story item with code + video_resources + extensionless video efg
  const videoEfg = Buffer.from(JSON.stringify({vencode_tag: 'xpv_progressive.INSTAGRAM.STORY.C3.720'})).toString('base64');
  const igStoryUrl = `https://scontent.cdninstagram.com/o1/v/t16/f2/m82/AQStoryNoExt?efg=${encodeURIComponent(videoEfg)}`;
  const igFeedUrl = 'https://scontent.cdninstagram.com/v/t50/feed_res_720.mp4';
  const listeners = new Map();
  const dispatched = [];
  const doc = {
    readyState: 'loading',
    documentElement: {},
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent: event => {
      dispatched.push(event);
      for (const fn of listeners.get(event.type) || []) fn(event);
      return true;
    },
    querySelectorAll: () => [scriptNode]
  };
  const scriptNode = {
    nodeType: 1,
    tagName: 'SCRIPT',
    id: '',
    getAttribute: name => (name === 'type' ? 'application/json' : null),
    hasAttribute: name => name === 'data-sjs',
    textContent: '{"data":{"incomplete":'
  };
  const bigRsrc = {};
  for (let i = 0; i < 15000; i++) bigRsrc['k' + i] = {url: 'https://static.cdninstagram.com/' + i};
  const completePayload = {
    rsrcMap: bigRsrc,
    require: [[{
      __bbox: {
        result: {
          data: {
            reel: {
              id: 'reel:998877',
              has_besties_media: false,
              user: {username: 'sunnews'},
              items: [{
                pk: '39001122334455',
                code: 'StoryCode123',
                video_versions: [{width: 720, height: 1280, url: igStoryUrl}]
              }]
            }
          }
        }
      }
    }]]
  };
  class FakeXHR {
    constructor() { this._listeners = []; }
    open(method, url) { this._method = method; this._url = url; }
    addEventListener(type, fn) { this._listeners.push({type, fn}); }
    trigger(status, text) {
      this.status = status; this.responseType = 'text'; this.responseText = text;
      for (const l of this._listeners) if (l.type === 'load') l.fn();
    }
  }
  const igSandbox = {
    location: {hostname: 'www.instagram.com', href: 'https://www.instagram.com/stories/sunnews/'},
    document: doc,
    window: {
      fetch: async () => ({
        ok: true,
        clone: () => ({
          text: async () => JSON.stringify({
            items: [{
              code: 'FeedRes01',
              video_resources: [{src: igFeedUrl, config_width: 720, config_height: 1280}]
            }]
          })
        })
      })
    },
    history: {pushState() {}, replaceState() {}},
    XMLHttpRequest: FakeXHR,
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    Event: class { constructor(type) { this.type = type; } },
    URL, atob, JSON, Map, Set, WeakSet, Reflect, Promise, Object, Array, Number, String, Boolean, Math
  };
  vm.runInNewContext(code, igSandbox);
  // Request while still loading with truncated JSON must NOT permanently lock out scriptNode
  doc.dispatchEvent(new igSandbox.CustomEvent('mediaflow:social:request', {detail: JSON.stringify({postIds: ['sunnews'], keys: []})}));
  // Complete the script and fire DOMContentLoaded
  doc.readyState = 'interactive';
  scriptNode.textContent = JSON.stringify(completePayload);
  for (const fn of listeners.get('DOMContentLoaded') || []) fn();
  let posts = JSON.parse(dispatched.filter(e => e.type === 'mediaflow:social:media').at(-1).detail).posts;
  const story = posts.find(p => p.id === '39001122334455' && p.kind === 'story');
  assert.ok(story, 'Story item with code inside Relay script past 15k rsrcMap entries must be captured after chunk completes');
  assert.equal(story.variants[0].videoUrl, igStoryUrl);

  // fetch(new URL(...)) on /ajax/ must capture video_resources
  await igSandbox.window.fetch(new URL('https://www.instagram.com/ajax/route-definition/'));
  await new Promise(resolve => setTimeout(resolve, 10));
  posts = JSON.parse(dispatched.filter(e => e.type === 'mediaflow:social:media').at(-1).detail).posts;
  assert.ok(posts.some(p => p.code === 'FeedRes01' && p.variants[0].videoUrl === igFeedUrl));

  // XHR with URL object works too
  const xhr = new FakeXHR();
  xhr.open('POST', new URL('https://www.instagram.com/graphql/query'));
  xhr.trigger(200, JSON.stringify({code: 'XhrUrl01', video_url: 'https://scontent.cdninstagram.com/v/t50/xhr_url.mp4'}));
  posts = JSON.parse(dispatched.filter(e => e.type === 'mediaflow:social:media').at(-1).detail).posts;
  assert.ok(posts.some(p => p.code === 'XhrUrl01'));

  // 2. Meta extensionless video URL allowed ONLY with video mime/efg; plain extensionless still rejected
  assert.equal(socialMediaUrl(igStoryUrl, 'instagram'), igStoryUrl);
  assert.equal(socialMediaUrl('https://video.xx.fbcdn.net/o1/v/t2/f2/m86/abc?mime_type=video_mp4', 'facebook'), 'https://video.xx.fbcdn.net/o1/v/t2/f2/m86/abc?mime_type=video_mp4');
  assert.equal(socialMediaUrl('https://scontent.cdninstagram.com/v/t51/extensionless_asset', 'instagram'), '');

  // 3. TikTok regional CDN hosts, camelCase urlList, and PlayAddrStruct
  assert.equal(
    socialMediaUrl('https://v16-webapp-prime.us.tiktok.com/video/tos/useast5/clip/?mime_type=video_mp4', 'tiktok'),
    'https://v16-webapp-prime.us.tiktok.com/video/tos/useast5/clip/?mime_type=video_mp4'
  );
  assert.equal(
    socialMediaUrl('https://v16m.tiktokv.us/video/tos/useast5/clip/?mime_type=video_mp4', 'tiktok'),
    'https://v16m.tiktokv.us/video/tos/useast5/clip/?mime_type=video_mp4'
  );
  const ttVideos = extractSocialMedia({
    id: '7511223344556677889',
    author: {uniqueId: 'regionuser'},
    video: {
      width: 720,
      height: 1280,
      PlayAddrStruct: {
        urlList: ['https://v16-webapp-prime.us.tiktok.com/video/tos/useast5/struct_clip/?mime_type=video_mp4']
      }
    }
  }, 'https://www.tiktok.com/@regionuser/video/7511223344556677889');
  assert.equal(ttVideos.length, 1);
  assert.equal(ttVideos[0].videoUrl, 'https://v16-webapp-prime.us.tiktok.com/video/tos/useast5/struct_clip/?mime_type=video_mp4');

  // 4. Facebook /reels/<id>/ route & muxed-only DASH MPD extraction (rejects video-only DASH)
  assert.equal(socialPost('https://www.facebook.com/reels/987654321012/').key, 'facebook:987654321012');
  const dashXml = [
    '<MPD>',
    '<Representation width="1080" height="1920" codecs="avc1.640028"><BaseURL>https://video.xx.fbcdn.net/v/video_only.mp4</BaseURL></Representation>',
    '<Representation width="720" height="1280" codecs="avc1.4d401f,mp4a.40.2"><BaseURL>https://video.xx.fbcdn.net/v/muxed_720.mp4?oh=1&amp;oe=2</BaseURL></Representation>',
    '</MPD>'
  ].join('');
  const fbDash = extractSocialMedia({id: '987654321012', dash_manifests: [{manifest_xml: dashXml}]}, 'https://www.facebook.com/reels/987654321012/');
  assert.equal(fbDash.length, 1);
  assert.equal(fbDash[0].videoUrl, 'https://video.xx.fbcdn.net/v/muxed_720.mp4?oh=1&oe=2');
  assert.equal(fbDash[0].quality, 720);

  // 5. Reddit shadowHost src fallback inside nested shadow DOM host
  const rdDoc = makeDocument({title: 'Reddit Lightbox'});
  const playerHost = makeNode({
    tag: 'shreddit-player',
    attrs: {src: 'https://v.redd.it/nest01/HLSPlaylist.m3u8?a=1'},
    ownerDocument: rdDoc
  });
  const playerSr = {
    querySelectorAll: selector => selector === 'video' ? [rdVideo] : []
  };
  const rdVideo = makeNode({tag: 'video', ownerDocument: rdDoc, extra: {currentSrc: 'blob:https://www.reddit.com/abc', paused: false, ended: false}});
  playerHost.shadowRoot = playerSr;
  const lightbox = makeNode({tag: 'shreddit-media-lightbox-listener', parent: rdDoc.body, ownerDocument: rdDoc});
  lightbox.shadowRoot = {
    querySelectorAll: selector => (selector === '*' || selector.includes('shreddit-player')) ? [playerHost] : []
  };
  const origQueryAll = rdDoc.body.querySelectorAll;
  rdDoc.body.querySelectorAll = selector => selector === '*' ? [lightbox, rdPost] : origQueryAll(selector);
  const rdPost = makeNode({tag: 'shreddit-post', attrs: {permalink: '/r/videos/comments/nest01/demo/'}, parent: rdDoc.body, ownerDocument: rdDoc});
  playerHost.parentElement = rdPost;
  const rdPlayers = visibleSocialPlayers(rdDoc, 'https://www.reddit.com/r/videos/comments/nest01/demo/', makeView());
  assert.equal(rdPlayers.length, 1);
  assert.equal(rdPlayers[0].direct, 'https://v.redd.it/nest01/HLSPlaylist.m3u8?a=1');

  // 6. extractSanitizedRecord sameBucket matches recPost.user when obj.user is empty
  const bucketMatches = extractSocialMedia({
    posts: [{
      site: 'instagram',
      id: '390099887766',
      code: '390099887766',
      kind: 'story',
      pageUrl: 'https://www.instagram.com/stories/sunnews/390099887766/',
      user: '',
      variants: [{videoUrl: 'https://scontent.cdninstagram.com/v/t50/bucket_user_match.mp4', quality: 720, format: 'mp4'}]
    }]
  }, 'https://www.instagram.com/stories/sunnews/');
  assert.equal(bucketMatches.length, 1);
  assert.equal(bucketMatches[0].videoUrl, 'https://scontent.cdninstagram.com/v/t50/bucket_user_match.mp4');
});

test('Regression: installSocialDetection matches media-detection-snapshot across #hash and re-requests socialMain on loadEntry', async () => {
  const prev = {
    location: Object.getOwnPropertyDescriptor(globalThis, 'location'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    chrome: Object.getOwnPropertyDescriptor(globalThis, 'chrome'),
    matchMedia: Object.getOwnPropertyDescriptor(globalThis, 'matchMedia'),
    getComputedStyle: Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle'),
    MutationObserver: Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver'),
    CustomEvent: Object.getOwnPropertyDescriptor(globalThis, 'CustomEvent')
  };
  const docListeners = new Map();
  const requests = [];
  const doc = makeDocument({title: 'IG Reel Hash'});
  doc.documentElement.ownerDocument = doc;
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, []);
    docListeners.get(type).push(fn);
  };
  doc.dispatchEvent = event => {
    if (event.type === 'mediaflow:social:request') requests.push(JSON.parse(event.detail));
    for (const fn of docListeners.get(event.type) || []) fn(event);
    return true;
  };
  doc.createElement = tag => {
    const el = makeNode({tag, ownerDocument: doc});
    el.style = {_map: new Map(), getPropertyValue: k => el.style._map.get(k) || '', setProperty: (k, v) => el.style._map.set(k, v), removeProperty: k => el.style._map.delete(k)};
    el.classList = {_set: new Set(), add: c => el.classList._set.add(c), remove: c => el.classList._set.delete(c), contains: c => el.classList._set.has(c)};
    el.setAttribute = (k, v) => { el._attrs[k] = String(v); };
    el.removeAttribute = k => { delete el._attrs[k]; };
    el.toggleAttribute = (k, force) => { if (force) el._attrs[k] = ''; else delete el._attrs[k]; };
    el.append = (...nodes) => { for (const n of nodes) if (typeof n === 'object' && n) { n.parentElement = el; el._children.push(n); } };
    el.insertBefore = child => { child.parentElement = el; el._children.push(child); return child; };
    el.insertAdjacentHTML = () => {};
    el.replaceChildren = () => { el._children = []; };
    el.remove = () => {};
    el.addEventListener = () => {};
    el.hidePopover = () => {};
    return el;
  };
  doc.documentElement.clientWidth = 1280;
  doc.body.classList = {_set: new Set(), add() {}, remove() {}, contains: () => false};
  doc.body.append = (...nodes) => { for (const n of nodes) if (typeof n === 'object' && n) { n.parentElement = doc.body; doc.body._children.push(n); } };
  doc.body.insertBefore = child => { child.parentElement = doc.body; doc.body._children.push(child); return child; };
  const wrap = makeNode({tag: 'div', parent: doc.body, ownerDocument: doc});
  wrap.classList = {_set: new Set(), add() {}, remove() {}, contains: () => false};
  wrap.append = (...nodes) => { for (const n of nodes) if (typeof n === 'object' && n) { n.parentElement = wrap; wrap._children.push(n); } };
  wrap.insertBefore = child => { child.parentElement = wrap; wrap._children.push(child); return child; };
  wrap.clientTop = 0; wrap.clientLeft = 0; wrap.clientWidth = 640; wrap.scrollTop = 0; wrap.scrollLeft = 0;
  makeNode({tag: 'video', parent: wrap, ownerDocument: doc, extra: {paused: false, ended: false}});
  const view = makeView();
  view.addEventListener = () => {};
  const baseUrl = 'https://www.instagram.com/reel/C8hash01/';
  const hashUrl = `${baseUrl}#section`;
  try {
    Object.defineProperty(globalThis, 'location', {configurable: true, value: {href: hashUrl, hostname: 'www.instagram.com'}});
    Object.defineProperty(globalThis, 'document', {configurable: true, value: doc});
    Object.defineProperty(globalThis, 'window', {configurable: true, value: view});
    Object.defineProperty(globalThis, 'matchMedia', {configurable: true, value: () => ({matches: true})});
    Object.defineProperty(globalThis, 'getComputedStyle', {configurable: true, value: view.getComputedStyle});
    Object.defineProperty(globalThis, 'MutationObserver', {configurable: true, value: class { observe() {} disconnect() {} }});
    Object.defineProperty(globalThis, 'CustomEvent', {configurable: true, value: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }});
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime: {
          id: 'test-ext',
          onMessage: {addListener() {}},
          sendMessage: async msg => msg.type === 'media-detection-snapshot'
            ? {pageUrl: baseUrl, videoInfos: [{videoUrl: 'https://scontent.cdninstagram.com/v/t50/hash_720.mp4', format: 'mp4', quality: 720}]}
            : {ok: false, error: 'offline'}
        },
        storage: {local: {get: async () => ({})}, onChanged: {addListener() {}}}
      }
    });
    const detector = installSocialDetection(() => {});
    await new Promise(resolve => setTimeout(resolve, 140));
    const snap = detector.snapshot();
    assert.equal(snap.videoInfos.length, 1, 'network snapshot must match even when location.href includes #hash');
    assert.equal(snap.videoInfos[0].videoUrl, 'https://scontent.cdninstagram.com/v/t50/hash_720.mp4');
    assert.ok(requests.length >= 2, 'loadEntry must re-dispatch mediaflow:social:request');
  } finally {
    for (const [k, desc] of Object.entries(prev)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});
