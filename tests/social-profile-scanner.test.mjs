import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SOCIAL_PROFILE_PLATFORMS,
  isSocialProfileUrl,
  socialProfilePlatform,
  socialProfileHandle,
  normalizeSocialLibraryItem,
  crawlBlueskyProfile,
  crawlRedditProfile
} from '../assets/js/social-profile-scanner.js';

test('social-profile-scanner detects all 9 social profile URLs and rejects single-post/watch routes', () => {
  assert.deepEqual(
    SOCIAL_PROFILE_PLATFORMS,
    ['instagram', 'facebook', 'threads', 'tiktok', 'reddit', 'bsky', 'pinterest', 'linkedin', 'x']
  );

  const positives = [
    ['https://www.instagram.com/natgeo/', 'instagram', 'natgeo'],
    ['https://www.instagram.com/natgeo/reels/', 'instagram', 'natgeo'],
    ['https://x.com/nasa/media', 'x', 'nasa'],
    ['https://twitter.com/openai', 'x', 'openai'],
    ['https://www.tiktok.com/@creator_name', 'tiktok', 'creator_name'],
    ['https://www.facebook.com/mycreator/videos', 'facebook', 'mycreator'],
    ['https://www.facebook.com/profile.php?id=100012345678', 'facebook', '100012345678'],
    ['https://www.threads.net/@threader/media', 'threads', 'threader'],
    ['https://www.reddit.com/user/alice_smith', 'reddit', 'alice_smith'],
    ['https://www.reddit.com/u/bob_jones/submitted', 'reddit', 'bob_jones'],
    ['https://www.reddit.com/r/nature', 'reddit', 'nature'],
    ['https://bsky.app/profile/alice.bsky.social', 'bsky', 'alice.bsky.social'],
    ['https://www.pinterest.com/designstudio/', 'pinterest', 'designstudio'],
    ['https://www.linkedin.com/in/jane-doe', 'linkedin', 'jane-doe'],
    ['https://www.linkedin.com/company/acme-corp', 'linkedin', 'acme-corp']
  ];

  for (const [url, expectedPlatform, expectedHandle] of positives) {
    assert.equal(isSocialProfileUrl(url), true, `expected profile URL: ${url}`);
    assert.equal(socialProfilePlatform(url), expectedPlatform, `platform mismatch for ${url}`);
    assert.equal(socialProfileHandle(url), expectedHandle, `handle mismatch for ${url}`);
  }

  const negatives = [
    'https://www.instagram.com/p/C12345/',
    'https://www.instagram.com/reel/C12345/',
    'https://www.instagram.com/stories/natgeo/123/',
    'https://www.instagram.com/explore/',
    'https://x.com/nasa/status/1234567890',
    'https://x.com/home',
    'https://x.com/explore',
    'https://www.tiktok.com/@creator/video/12345',
    'https://www.tiktok.com/@creator/photo/12345',
    'https://www.facebook.com/watch/?v=123',
    'https://www.facebook.com/reel/123',
    'https://www.facebook.com/stories/123',
    'https://www.facebook.com/groups/abc',
    'https://www.threads.net/@threader/post/ABC123',
    'https://www.reddit.com/r/nature/comments/abc123/title/',
    'https://www.reddit.com/gallery/abc123',
    'https://bsky.app/profile/alice.bsky.social/post/3abc',
    'https://www.pinterest.com/pin/12345/',
    'https://www.pinterest.com/search/pins/?q=cats',
    'https://www.linkedin.com/feed/',
    'https://www.linkedin.com/posts/jane_activity-123'
  ];

  for (const url of negatives) {
    assert.equal(isSocialProfileUrl(url), false, `expected NON-profile URL: ${url}`);
  }
});

test('normalizeSocialLibraryItem unifies video, photo, and carousel variants cleanly', () => {
  const carousel = normalizeSocialLibraryItem({
    id: 'ig-1',
    url: 'https://www.instagram.com/p/ABC/',
    title: 'Sunset Set',
    mediaVariants: [
      {url: 'https://cdn.test/1.jpg', format: 'jpg'},
      {url: 'https://cdn.test/2.webp', format: 'webp'},
      {url: 'https://cdn.test/1.jpg', format: 'jpg'} // duplicate stripped
    ]
  }, 'instagram', 'natgeo');

  assert.equal(carousel.id, 'ig-1');
  assert.equal(carousel.platform, 'instagram');
  assert.equal(carousel.creator, 'natgeo');
  assert.equal(carousel.kind, 'carousel');
  assert.equal(carousel.mediaCount, 2);
  assert.equal(carousel.mediaVariants.length, 2);
});

test('crawlBlueskyProfile paginates public API and extracts video + image/carousel posts', async () => {
  const calls = [];
  const pages = [
    {
      cursor: 'page-2',
      feed: [
        {
          post: {
            uri: 'at://did:plc:123/app.bsky.feed.post/post1',
            author: {handle: 'alice.bsky.social', displayName: 'Alice'},
            record: {text: 'Check out this clip'},
            embed: {
              $type: 'app.bsky.embed.video#view',
              playlist: 'https://video.bsky.app/watch/post1/playlist.m3u8',
              thumbnail: 'https://video.cdn.bsky.app/post1.jpg'
            }
          }
        }
      ]
    },
    {
      feed: [
        {
          post: {
            uri: 'at://did:plc:123/app.bsky.feed.post/post2',
            author: {handle: 'alice.bsky.social', displayName: 'Alice'},
            record: {text: 'Photo set'},
            embed: {
              $type: 'app.bsky.embed.images#view',
              images: [
                {fullsize: 'https://cdn.bsky.app/img1.jpg', thumb: 'https://cdn.bsky.app/img1_t.jpg'},
                {fullsize: 'https://cdn.bsky.app/img2.jpg', thumb: 'https://cdn.bsky.app/img2_t.jpg'}
              ]
            }
          }
        }
      ]
    }
  ];

  const progress = [];
  const result = await crawlBlueskyProfile('https://bsky.app/profile/alice.bsky.social', {
    maxPages: 5,
    onProgress: info => progress.push(info),
    fetchJson: async url => {
      calls.push(url);
      return pages[calls.length - 1];
    }
  });

  assert.equal(calls.length, 2);
  assert.match(calls[0], /public\.api\.bsky\.app\/xrpc\/app\.bsky\.feed\.getAuthorFeed\?actor=alice\.bsky\.social/);
  assert.match(calls[1], /cursor=page-2/);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].kind, 'video');
  assert.equal(result.items[1].kind, 'carousel');
  assert.equal(result.items[1].mediaCount, 2);
  assert.equal(progress.length, 2);
});

test('crawlRedditProfile paginates user & subreddit JSON feeds for video and gallery posts', async () => {
  const calls = [];
  const pages = [
    {
      data: {
        after: 't3_next',
        children: [
          {
            data: {
              id: 'abc1',
              title: 'Cool Video',
              author: 'alice',
              permalink: '/r/nature/comments/abc1/cool_video/',
              is_video: true,
              media: {
                reddit_video: {
                  fallback_url: 'https://v.redd.it/abc1/DASH_720.mp4',
                  hls_url: 'https://v.redd.it/abc1/HLSPlaylist.m3u8',
                  duration: 15
                }
              },
              thumbnail: 'https://preview.redd.it/abc1.jpg'
            }
          }
        ]
      }
    },
    {
      data: {
        after: null,
        children: [
          {
            data: {
              id: 'gal2',
              title: 'Album Post',
              author: 'alice',
              permalink: '/r/nature/comments/gal2/album_post/',
              is_gallery: true,
              gallery_data: {items: [{media_id: 'm1'}, {media_id: 'm2'}]},
              media_metadata: {
                m1: {status: 'valid', m: 'image/jpeg', s: {u: 'https://i.redd.it/m1.jpg'}},
                m2: {status: 'valid', m: 'image/png', s: {u: 'https://i.redd.it/m2.png'}}
              }
            }
          }
        ]
      }
    }
  ];

  const result = await crawlRedditProfile('https://www.reddit.com/user/alice', {
    maxPages: 5,
    fetchJson: async url => {
      calls.push(url);
      return pages[calls.length - 1];
    }
  });

  assert.equal(calls.length, 2);
  assert.match(calls[0], /reddit\.com\/user\/alice\/submitted\.json/);
  assert.match(calls[1], /after=t3_next/);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].kind, 'video');
  assert.equal(result.items[1].kind, 'carousel');
  assert.equal(result.items[1].mediaCount, 2);
});
