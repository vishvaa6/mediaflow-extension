const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const runtime = process.env.CODEX_NODE_MODULES || 'C:/Users/vishv/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules';
const {chromium} = require(path.join(runtime, 'playwright'));
const root = path.resolve(__dirname, '..');
const screenshotDir = process.env.SOCIAL_SCREENSHOT_DIR || path.join(root, 'test-results');

const playerCssLink = '<link rel="stylesheet" href="/assets/css/player-download.css">';

const makePosterSvg = (title, c1, c2, portrait = false) => Buffer.from(
  portrait
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="600" viewBox="0 0 360 600">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${c1}"/>
        <stop offset="100%" stop-color="${c2}"/>
      </linearGradient>
    </defs>
    <rect width="360" height="600" fill="url(#g)"/>
    <circle cx="290" cy="140" r="110" fill="rgba(255,255,255,0.08)"/>
    <circle cx="70" cy="460" r="140" fill="rgba(0,0,0,0.22)"/>
    <text x="180" y="510" text-anchor="middle" fill="rgba(255,255,255,0.92)" font-family="Inter,Segoe UI,sans-serif" font-size="22" font-weight="600">${title}</text>
  </svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="480" viewBox="0 0 720 480">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${c1}"/>
        <stop offset="100%" stop-color="${c2}"/>
      </linearGradient>
    </defs>
    <rect width="720" height="480" fill="url(#g)"/>
    <circle cx="560" cy="110" r="140" fill="rgba(255,255,255,0.08)"/>
    <circle cx="160" cy="390" r="180" fill="rgba(0,0,0,0.22)"/>
    <text x="42" y="420" fill="rgba(255,255,255,0.9)" font-family="Inter,Segoe UI,sans-serif" font-size="28" font-weight="600">${title}</text>
  </svg>`
);

const IG_FEED_CODE = 'C9FeedClip1';
const IG_CAROUSEL_CODE = 'C9Carou0002';
const IG_REEL_CODE = 'C9ReelClip3';
const IG_STORY_ID = '334455667788';
const IG_HIGHLIGHT_ID = '17891234567890';
const IG_HIGHLIGHT_VID_ID = '334455667791';
const IG_HIGHLIGHT_PHOTO_ID = '334455667793';
const IG_PHOTO_STORY_ID = '334455667792';
const FB_WATCH_ID = '556677889900';
const FB_STORY_BUCKET_ID = '10001234567890';
const FB_STORY_VID_CARD_ID = 'UzpfSVNDOjEwMDAxMjM0NTY3ODkwOjE=';
const FB_STORY_PHOTO_CARD_ID = 'UzpfSVNDOjEwMDAxMjM0NTY3ODkwOjI=';
const TT_VIDEO_ID = '7400112233445566778';
const TT_STORY_VID_ID = '7400112233445566799';
const TT_STORY_PHOTO_ID = '7400112233445566800';
const REDDIT_POST_ID = 'rd7788';
const BSKY_RKEY = '3kbsky001';

const IG_FEED_POSTER = 'https://scontent.cdninstagram.com/v/t51.2885-15/feed_poster.jpg';
const IG_CAROUSEL_POSTER_1 = 'https://scontent.cdninstagram.com/v/t51.2885-15/carousel_slide_1.jpg';
const IG_CAROUSEL_POSTER_2 = 'https://scontent.cdninstagram.com/v/t51.2885-15/carousel_slide_2.jpg';
const IG_REEL_POSTER = 'https://scontent.cdninstagram.com/v/t51.2885-15/reel_poster.jpg';
const IG_STORY_POSTER = 'https://scontent.cdninstagram.com/v/t51.2885-15/story_poster.jpg';
const IG_HIGHLIGHT_POSTER = 'https://scontent.cdninstagram.com/v/t51.2885-15/highlight_11223344_poster.jpg';
const IG_PHOTO_STORY_720 = 'https://scontent.cdninstagram.com/v/t51.2885-15/photo_story_55667788_720.jpg';
const IG_PHOTO_STORY_1080 = 'https://scontent.cdninstagram.com/v/t51.2885-15/photo_story_55667788_1080.jpg';
const IG_AVATAR = 'https://scontent.cdninstagram.com/v/t51.2885-19/avatar_studio.jpg';
const FB_POSTER = 'https://scontent.fbcdn.net/v/t15.5256-10/fb_poster.jpg';
const FB_STORY_VID_POSTER = 'https://scontent.xx.fbcdn.net/v/t15.5256-10/fb_story_vid_poster_778899.jpg';
const FB_STORY_PHOTO_720 = 'https://scontent.xx.fbcdn.net/v/t39.30808-6/fb_story_photo_720.jpg';
const FB_STORY_PHOTO_1080 = 'https://scontent.xx.fbcdn.net/v/t39.30808-6/fb_story_photo_1080.jpg';
const TT_POSTER = 'https://p16-sign.tiktokcdn.com/obj/tos-useast2a-p-0037/tt_poster.jpg';
const TT_STORY_PHOTO_1080 = 'https://p16-sign-va.tiktokcdn.com/tos-useast2a-i-photomode/tt_story_photo_1080.jpeg';
const REDDIT_POSTER = 'https://preview.redd.it/shadow_demo_poster.jpg';
const BSKY_POSTER = 'https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:studio123/thumb.jpg';

const IG_FEED_1080 = 'https://scontent.cdninstagram.com/v/t50.2886-16/ig_feed_1080.mp4';
const IG_FEED_720 = 'https://scontent.cdninstagram.com/v/t50.2886-16/ig_feed_720.mp4';
const IG_CAROUSEL_SLIDE1 = 'https://scontent.cdninstagram.com/v/t50.2886-16/ig_carou_slide1_720.mp4';
const IG_CAROUSEL_SLIDE2 = 'https://scontent.cdninstagram.com/v/t50.2886-16/ig_carou_slide2_1080.mp4';
const IG_REEL_1080 = 'https://scontent.cdninstagram.com/v/t50.2886-16/ig_reel_1080.mp4';
const IG_STORY_720 = 'https://scontent.cdninstagram.com/v/t50.2886-16/ig_story_720.mp4';
const IG_HIGHLIGHT_1080 = 'https://scontent.cdninstagram.com/v/t50.2886-16/ig_highlight_1080.mp4';
const IG_HIGHLIGHT_720 = 'https://scontent.cdninstagram.com/v/t50.2886-16/ig_highlight_720.mp4';
const FB_HD = 'https://video.xx.fbcdn.net/v/t42.1790-2/fb_watch_hd.mp4';
const FB_SD = 'https://video.xx.fbcdn.net/v/t42.1790-2/fb_watch_sd.mp4';
const FB_STORY_HD = 'https://video.xx.fbcdn.net/v/t42.1790-2/fb_story_hd.mp4';
const FB_STORY_SD = 'https://video.xx.fbcdn.net/v/t42.1790-2/fb_story_sd.mp4';
const TT_1080 = 'https://v16-webapp.tiktokcdn.com/video/tos/useast2a/tiktok_1080.mp4';
const TT_540 = 'https://v16-webapp.tiktokcdn.com/video/tos/useast2a/tiktok_540.mp4';
const TT_STORY_1080 = 'https://v16-webapp.tiktokcdn.com/video/tos/useast2a/tiktok_story_1080.mp4';
const REDDIT_MUXED_720 = 'https://packaged-media.redd.it/rd7788/pb/m2-res_720p.mp4';
const REDDIT_DASH_ONLY_1080 = 'https://v.redd.it/rd7788/DASH_1080.mp4';
const BSKY_MASTER = 'https://video.bsky.app/watch/did:plc:studio123/bafkreidemo/playlist.m3u8';

const igGraphPayload = {
  data: {
    feed_items: [
      {
        code: IG_FEED_CODE,
        caption: {text: 'Precision Studio Timelapse'},
        image_versions2: {candidates: [{url: IG_FEED_POSTER}]},
        video_versions: [
          {width: 1080, height: 1920, url: IG_FEED_1080},
          {width: 720, height: 1280, url: IG_FEED_720}
        ]
      },
      {
        code: IG_CAROUSEL_CODE,
        caption: {text: 'Design Reel Carousel'},
        carousel_media: [
          {
            image_versions2: {candidates: [{url: IG_CAROUSEL_POSTER_1}]},
            video_versions: [{width: 720, height: 1280, url: IG_CAROUSEL_SLIDE1}]
          },
          {
            image_versions2: {candidates: [{url: IG_CAROUSEL_POSTER_2}]},
            video_versions: [{width: 1080, height: 1920, url: IG_CAROUSEL_SLIDE2}]
          }
        ]
      },
      {
        code: IG_REEL_CODE,
        product_type: 'clips',
        caption: {text: 'Vertical Studio Reel'},
        image_versions2: {candidates: [{url: IG_REEL_POSTER}]},
        video_versions: [{width: 1080, height: 1920, url: IG_REEL_1080}]
      }
    ],
    reels_media: [
      {
        reel_type: 'user_reel',
        user: {username: 'studio_creator'},
        items: [
          {
            pk: IG_STORY_ID,
            caption: {text: 'Behind the Scenes Story'},
            image_versions2: {candidates: [{url: IG_STORY_POSTER}]},
            video_versions: [{width: 720, height: 1280, url: IG_STORY_720}]
          }
        ]
      }
    ],
    xdt_api__v1__feed__reels_media__connection: {
      edges: [
        {
          node: {
            id: `highlight:${IG_HIGHLIGHT_ID}`,
            title: 'Studio Highlights',
            user: {pk: '998877', username: 'studio_creator'},
            items: [
              {
                pk: IG_HIGHLIGHT_VID_ID,
                caption: {text: 'Highlight Studio Walkthrough'},
                image_versions2: {candidates: [{url: IG_HIGHLIGHT_POSTER, width: 1080, height: 1920}]},
                video_versions: [
                  {width: 1080, height: 1920, url: IG_HIGHLIGHT_1080},
                  {width: 720, height: 1280, url: IG_HIGHLIGHT_720}
                ]
              },
              {
                pk: IG_HIGHLIGHT_PHOTO_ID,
                accessibility_caption: 'Highlight Studio Photo Card',
                image_versions2: {
                  candidates: [
                    {width: 720, height: 1280, url: 'https://scontent.cdninstagram.com/v/t51.2885-15/hl_photo_720.jpg'},
                    {width: 1080, height: 1920, url: 'https://scontent.cdninstagram.com/v/t51.2885-15/hl_photo_1080.jpg'}
                  ]
                }
              }
            ]
          }
        },
        {
          node: {
            id: '55443322',
            user: {pk: '55443322', username: 'photo_artist'},
            items: [
              {
                pk: IG_PHOTO_STORY_ID,
                accessibility_caption: 'Golden Hour Photo Story',
                image_versions2: {
                  candidates: [
                    {width: 720, height: 1280, url: IG_PHOTO_STORY_720},
                    {width: 1080, height: 1920, url: IG_PHOTO_STORY_1080}
                  ]
                }
              }
            ]
          }
        }
      ]
    }
  },
  private_session: {
    cookie: 'sessionid=secret-must-never-cross',
    authorization: 'Bearer secret-token-must-never-cross'
  }
};

const fbStoriesRelayBody = 'for (;;);' + JSON.stringify({
  data: {
    bucket: {
      id: FB_STORY_BUCKET_ID,
      story_bucket_owner: {id: FB_STORY_BUCKET_ID, name: 'Studio Page'},
      unified_stories: {
        edges: [
          {
            node: {
              id: FB_STORY_VID_CARD_ID,
              attachments: [
                {
                  media: {
                    __typename: 'Video',
                    id: '991122334455',
                    width: 1080,
                    height: 1920,
                    preferred_thumbnail: {image: {uri: FB_STORY_VID_POSTER}},
                    browser_native_hd_url: FB_STORY_HD,
                    browser_native_sd_url: FB_STORY_SD
                  }
                }
              ]
            }
          },
          {
            node: {
              id: FB_STORY_PHOTO_CARD_ID,
              attachments: [
                {
                  media: {
                    __typename: 'Photo',
                    id: '991122334456',
                    accessibility_caption: 'Facebook Studio Photo Story',
                    image: {uri: FB_STORY_PHOTO_720, width: 720, height: 1280},
                    full_width_image: {uri: FB_STORY_PHOTO_1080, width: 1080, height: 1920}
                  }
                }
              ]
            }
          }
        ]
      }
    }
  },
  secret_cookie: 'c_user=secret-fb-story-cookie'
});

const tiktokVideoStoryPayload = {
  __DEFAULT_SCOPE__: {
    'webapp.video-detail': {
      itemInfo: {
        itemStruct: {
          id: TT_STORY_VID_ID,
          isStory: true,
          desc: 'TikTok Studio Story Clip',
          author: {uniqueId: 'studio'},
          video: {
            width: 1080,
            height: 1920,
            cover: TT_POSTER,
            bitrateInfo: [
              {GearName: 'adapt_1080_1', PlayAddr: {Width: 1080, Height: 1920, UrlList: [TT_STORY_1080]}}
            ]
          }
        }
      }
    }
  }
};

const tiktokPhotoStoryPayload = {
  __DEFAULT_SCOPE__: {
    'webapp.video-detail': {
      itemInfo: {
        itemStruct: {
          id: TT_STORY_PHOTO_ID,
          aweme_type: 40,
          desc: 'TikTok Studio Photo Story',
          author: {uniqueId: 'studio'},
          imagePost: {
            images: [
              {
                imageWidth: 1080,
                imageHeight: 1920,
                imageURL: {urlList: [TT_STORY_PHOTO_1080]}
              }
            ]
          }
        }
      }
    }
  }
};

const fbNdjsonBody = [
  'for (;;);',
  JSON.stringify({
    data: {
      node: {
        video_id: FB_WATCH_ID,
        title: {text: 'Facebook Watch Studio Cut'},
        preferred_thumbnail: {image: {uri: FB_POSTER}},
        browser_native_sd_url: FB_SD
      }
    },
    secret_cookie: 'c_user=secret-fb-cookie'
  }),
  JSON.stringify({
    data: {
      videoDeliveryResponseFragment: {
        video_id: FB_WATCH_ID,
        browser_native_hd_url: FB_HD
      }
    },
    fb_dtsg: 'secret-fb-token'
  })
].join('\n');

const tiktokSsrPayload = {
  __DEFAULT_SCOPE__: {
    'webapp.video-detail': {
      itemInfo: {
        itemStruct: {
          id: TT_VIDEO_ID,
          desc: 'TikTok For You Studio Clip',
          author: {uniqueId: 'studio'},
          video: {
            width: 1080,
            height: 1920,
            cover: TT_POSTER,
            bitrateInfo: [
              {GearName: 'adapt_1080_1', PlayAddr: {Width: 1080, Height: 1920, UrlList: [TT_1080]}},
              {GearName: 'normal_540_0', PlayAddr: {Width: 540, Height: 960, UrlList: [TT_540]}}
            ]
          }
        }
      }
    }
  },
  tt_csrf_token: 'secret-tiktok-token'
};

const bskyThreadPayload = {
  thread: {
    post: {
      uri: `at://did:plc:studio123/app.bsky.feed.post/${BSKY_RKEY}`,
      author: {handle: 'studio.bsky.social', did: 'did:plc:studio123'},
      record: {text: 'Bluesky Studio HLS Clip'},
      embed: {
        $type: 'app.bsky.embed.video#view',
        playlist: BSKY_MASTER,
        thumbnail: BSKY_POSTER
      }
    }
  },
  accessJwt: 'secret-bsky-jwt'
};

const bskyMasterPlaylist = [
  '#EXTM3U',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",URI="audio.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,AUDIO="aud"',
  '1080p/video.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720',
  '720p/video.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x360',
  '360p/video.m3u8'
].join('\n');

function createChromeMockInitScript() {
  window.messages = [];
  window.runtimeListeners = [];
  window.bridgeEvents = [];
  window.hlsPlaylists = {};
  window.fixtureStorage = {
    'download-settings': {outputFormat: 'mp4', theme: 'dark'},
    downloadQueueState: {tasks: []},
    m3u8DownloadHistory: {records: []},
    mediaflowVisitedVideos: {keys: []}
  };
  const changes = [];
  const local = {
    get: async keys => {
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter(k => k in window.fixtureStorage).map(k => [k, structuredClone(window.fixtureStorage[k])]));
    },
    set: async patch => {
      const delta = {};
      for (const [k, v] of Object.entries(patch)) {
        delta[k] = {oldValue: window.fixtureStorage[k], newValue: structuredClone(v)};
        window.fixtureStorage[k] = structuredClone(v);
      }
      for (const fn of changes) fn(delta, 'local');
    }
  };
  document.addEventListener('mediaflow:social:media', event => window.bridgeEvents.push(event.detail));
  window.chrome = {
    storage: {local, onChanged: {addListener: fn => changes.push(fn)}},
    runtime: {
      id: 'social-e2e-test',
      onMessage: {addListener: fn => window.runtimeListeners.push(fn)},
      sendMessage: async message => {
        window.messages.push(message);
        if (message.type === 'download-queue-enqueue') {
          await local.set({
            downloadQueueState: {
              tasks: [...window.fixtureStorage.downloadQueueState.tasks, {id: String(window.messages.length), pageUrl: message.pageUrl, url: message.url, status: 'queued'}]
            }
          });
          return {success: true};
        }
        if (message.type === 'ext-fetch-text') {
          if (message.url in window.hlsPlaylists) return {ok: true, text: window.hlsPlaylists[message.url]};
          return {ok: false, error: 'Fixture not found: ' + message.url};
        }
        if (message.type === 'media-detection-snapshot') {
          return {videoInfos: [], pageUrl: location.href};
        }
        if (message.type === 'check-visited-videos') {
          const {videoKey} = await import('/assets/js/video-details.js');
          const known = new Set(window.fixtureStorage.mediaflowVisitedVideos?.keys || []);
          const visitedKeys = (message.urls || []).map(url => videoKey(url)).filter(key => key && known.has(key));
          return {visitedKeys};
        }
        return {success: true};
      }
    }
  };
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true
  });
  try {
    const context = await browser.newContext();
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));

    // Strictly mock every route; zero external network requests.
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.hostname.endsWith('cdninstagram.com') || url.hostname.endsWith('fbcdn.net') ||
          url.hostname.endsWith('tiktokcdn.com') || url.hostname === 'preview.redd.it' ||
          url.hostname === 'cdn.bsky.app') {
        const label = url.pathname.includes('fb_story_photo')
          ? 'Facebook Photo Story'
          : url.pathname.includes('fb_story_vid')
            ? 'Facebook Video Story'
            : url.pathname.includes('photo_story')
              ? 'Instagram Photo Story'
              : url.pathname.includes('highlight')
                ? 'Instagram Highlight'
                : url.pathname.includes('story')
                  ? 'Instagram Story'
                  : url.pathname.includes('reel')
                    ? 'Instagram Reel'
                    : url.pathname.includes('carousel')
                      ? 'Carousel Slide 2'
                      : 'Precision Studio Feed';
        const c1 = url.pathname.includes('fb_story')
          ? '#0f4c81'
          : url.pathname.includes('photo_story')
            ? '#4c1d95'
            : url.pathname.includes('story') || url.pathname.includes('highlight')
              ? '#312e81'
              : '#18181b';
        const c2 = url.pathname.includes('fb_story')
          ? '#09192b'
          : url.pathname.includes('photo_story')
            ? '#0f172a'
            : url.pathname.includes('story') || url.pathname.includes('highlight')
              ? '#0f172a'
              : '#2e1065';
        const isPortraitStory = url.pathname.includes('story') || url.pathname.includes('highlight');
        return route.fulfill({contentType: 'image/svg+xml', body: makePosterSvg(label, c1, c2, isPortraitStory)});
      }

      if (url.hostname === 'www.instagram.com' && url.pathname === '/api/graphql') {
        return route.fulfill({contentType: 'application/json', body: JSON.stringify(igGraphPayload)});
      }
      if (url.hostname === 'www.facebook.com' && url.pathname === '/api/graphql/') {
        return route.fulfill({contentType: 'text/plain; charset=utf-8', body: fbNdjsonBody});
      }
      if (url.hostname === 'www.facebook.com' && url.pathname === '/stories/graphql/') {
        return route.fulfill({contentType: 'text/plain; charset=utf-8', body: fbStoriesRelayBody});
      }
      if (url.hostname === 'bsky.app' && url.pathname.startsWith('/xrpc/app.bsky.feed.getPostThread')) {
        return route.fulfill({contentType: 'application/json', body: JSON.stringify(bskyThreadPayload)});
      }

      if (url.hostname === 'www.instagram.com' && url.pathname === '/') {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Instagram</title>${playerCssLink}
            <style>
              * { box-sizing: border-box; }
              body { margin: 0; padding: 24px; background: #09090b; color: #fafafa; font-family: Inter, -apple-system, Segoe UI, sans-serif; display: flex; gap: 24px; align-items: flex-start; }
              .ig-card { width: 480px; background: #121216; border: 1px solid rgba(255,255,255,0.1); border-radius: 12px; overflow: hidden; }
              .ig-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; font-size: 13px; font-weight: 600; border-bottom: 1px solid rgba(255,255,255,0.08); }
              .ig-head a { color: #a1a1aa; text-decoration: none; font-weight: 500; font-size: 12px; }
              .ig-stage { position: relative; width: 480px; height: 360px; background: #000; }
              .ig-stage video { width: 100%; height: 100%; object-fit: cover; display: block; }
              .click-shield { position: absolute; inset: 0; z-index: 5; cursor: pointer; }
              .ig-story-card { width: 300px; background: #121216; border: 1px solid rgba(255,255,255,0.1); border-radius: 14px; overflow: hidden; }
              .ig-story-stage { position: relative; width: 300px; height: 480px; background: #09090b; }
              .ig-story-stage video { width: 100%; height: 100%; object-fit: cover; display: block; }
              .story-chrome { position: absolute; top: 0; left: 0; right: 0; height: 48px; padding: 10px 12px; background: linear-gradient(to bottom, rgba(0,0,0,0.65), transparent); z-index: 6; display: flex; flex-direction: column; gap: 6px; pointer-events: none; }
              .story-progress { height: 2px; background: rgba(255,255,255,0.3); border-radius: 2px; overflow: hidden; }
              .story-progress > span { display: block; width: 58%; height: 100%; background: #fff; }
              .story-meta { display: flex; justify-content: space-between; font-size: 12px; font-weight: 600; color: #fff; }
              .ig-carousel-card { width: 420px; background: #121216; border: 1px solid rgba(255,255,255,0.1); border-radius: 12px; overflow: hidden; display: none; }
            </style>
            <script src="/src/pages/socialMain/index.js"></script>
          </head><body>
            <article id="ig-feed-card" class="ig-card">
              <div class="ig-head"><span>@studio_creator</span><a href="/p/${IG_FEED_CODE}/">2h · Precision Studio Timelapse</a></div>
              <div id="ig-feed-stage" class="ig-stage">
                <video id="ig-feed-video" poster="${IG_FEED_POSTER}" src="blob:https://www.instagram.com/feed-clip"></video>
                <div id="ig-feed-shield" class="click-shield" data-click-shield="true" role="button" tabindex="0" aria-label="Toggle mute"></div>
              </div>
            </article>
            <article id="ig-story-card" class="ig-story-card">
              <div id="ig-story-stage" class="ig-story-stage">
                <div class="story-chrome">
                  <div class="story-progress"><span></span></div>
                  <div class="story-meta"><span>studio_creator · 14m</span><span>✕</span></div>
                </div>
                <a href="/stories/studio_creator/${IG_STORY_ID}/" style="position:absolute;opacity:0;pointer-events:none">Story</a>
                <video id="ig-story-video" poster="${IG_STORY_POSTER}" src="blob:https://www.instagram.com/story-clip"></video>
                <div class="click-shield" data-click-shield="true"></div>
              </div>
            </article>
            <article id="ig-carousel-card" class="ig-carousel-card">
              <div class="ig-head"><span>@studio_creator</span><a href="/p/${IG_CAROUSEL_CODE}/">Carousel</a></div>
              <div class="ig-stage" style="width:420px;height:280px">
                <video id="ig-carousel-video" poster="${IG_CAROUSEL_POSTER_2}" src="blob:https://www.instagram.com/carou-slide2"></video>
              </div>
            </article>
          </body></html>`
        });
      }

      if (url.hostname === 'www.instagram.com' && url.pathname === `/reel/${IG_REEL_CODE}/`) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html><head><title>Reel</title>${playerCssLink}<script src="/src/pages/socialMain/index.js"></script></head>
            <body style="margin:0;background:#000"><div id="reel-wrap" style="position:relative;width:360px;height:640px">
              <video id="ig-reel-video" style="width:100%;height:100%" poster="${IG_REEL_POSTER}" src="blob:https://www.instagram.com/reel-clip"></video>
            </div></body></html>`
        });
      }

      if (url.hostname === 'www.instagram.com' && url.pathname === `/stories/studio_creator/${IG_STORY_ID}/`) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html><head><title>Story</title>${playerCssLink}<script src="/src/pages/socialMain/index.js"></script></head>
            <body style="margin:0;background:#000"><div id="story-wrap" style="position:relative;width:360px;height:640px">
              <video id="standalone-story-video" style="width:100%;height:100%" poster="${IG_STORY_POSTER}" src="blob:https://www.instagram.com/story-standalone"></video>
            </div></body></html>`
        });
      }

      if (url.hostname === 'www.instagram.com' && url.pathname === `/stories/highlights/${IG_HIGHLIGHT_ID}/`) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Instagram Highlight</title>${playerCssLink}<script src="/src/pages/socialMain/index.js"></script></head>
            <body style="margin:0;background:#09090b;display:flex;justify-content:center;align-items:center;height:100vh">
              <div id="ig-highlight-stage" style="position:relative;width:340px;height:600px;border-radius:14px;overflow:hidden;background:#111">
                <div style="position:absolute;top:0;left:0;right:0;padding:12px;z-index:6;display:flex;flex-direction:column;gap:8px;background:linear-gradient(to bottom,rgba(0,0,0,0.7),transparent)">
                  <div style="display:flex;gap:4px">
                    <div role="progressbar" aria-valuenow="55" style="flex:1;height:2px;background:rgba(255,255,255,0.3)"><span style="display:block;width:55%;height:100%;background:#fff"></span></div>
                    <div role="progressbar" aria-valuenow="0" style="flex:1;height:2px;background:rgba(255,255,255,0.3)"><span style="display:block;width:0%;height:100%;background:#fff"></span></div>
                  </div>
                  <div style="display:flex;align-items:center;gap:8px;color:#fff;font:600 12px Inter,sans-serif">
                    <img alt="studio_creator profile picture" src="${IG_AVATAR}" style="width:32px;height:32px;border-radius:50%">
                    <span>Studio Highlights · 1/2</span>
                  </div>
                </div>
                <img id="highlight-backdrop" src="${IG_HIGHLIGHT_POSTER}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">
                <video id="highlight-video" style="position:relative;width:100%;height:100%;object-fit:cover" src="blob:https://www.instagram.com/highlight-clip"></video>
              </div>
            </body></html>`
        });
      }

      if (url.hostname === 'www.instagram.com' && url.pathname === '/stories/photo_artist/') {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Instagram Photo Story</title>${playerCssLink}
            <style>
              * { box-sizing: border-box; }
              body { margin: 0; padding: 24px; background: #09090b; color: #fafafa; font-family: Inter, -apple-system, Segoe UI, sans-serif; display: flex; gap: 28px; align-items: center; justify-content: center; min-height: 100vh; }
              .tray { display: flex; flex-direction: column; gap: 14px; padding: 14px; background: #121216; border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; width: 200px; }
              .tray-title { font-size: 12px; font-weight: 600; color: #a1a1aa; text-transform: uppercase; letter-spacing: 0.04em; }
              .tray-row { display: flex; align-items: center; gap: 10px; font-size: 13px; color: #e4e4e7; }
              .tray-row img { width: 44px; height: 44px; border-radius: 50%; object-fit: cover; border: 2px solid #818cf8; }
              .preview-card { width: 150px; height: 220px; border-radius: 10px; overflow: hidden; opacity: 0.55; position: relative; }
              .preview-card img { width: 100%; height: 100%; object-fit: cover; display: block; }
              .stage-wrap { position: relative; width: 340px; height: 580px; border-radius: 14px; overflow: hidden; border: 1px solid rgba(255,255,255,0.12); background: #121216; box-shadow: 0 20px 50px rgba(0,0,0,0.55); }
              .stage-wrap > img.story-photo { width: 100%; height: 100%; object-fit: cover; display: block; }
              .chrome { position: absolute; top: 0; left: 0; right: 0; height: 50px; padding: 10px 12px; background: linear-gradient(to bottom, rgba(0,0,0,0.72), transparent); z-index: 6; display: flex; flex-direction: column; gap: 7px; pointer-events: none; }
              .bars { display: flex; gap: 4px; }
              .bar { flex: 1; height: 2px; background: rgba(255,255,255,0.28); border-radius: 2px; overflow: hidden; }
              .bar > span { display: block; height: 100%; background: #fff; }
              .hdr { display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 600; }
              .hdr-left { display: flex; align-items: center; gap: 8px; }
              .hdr-left img { width: 24px; height: 24px; border-radius: 50%; object-fit: cover; }
            </style>
            <script src="/src/pages/socialMain/index.js"></script>
          </head><body>
            <nav class="tray" aria-label="Stories tray">
              <div class="tray-title">Stories Tray</div>
              <div class="tray-row"><img class="avatar" alt="photo_artist avatar" src="${IG_AVATAR}"><span>@photo_artist</span></div>
              <div class="tray-row"><img class="avatar" alt="studio_creator avatar" src="${IG_AVATAR}"><span>@studio_creator</span></div>
              <a class="preview-card" href="/stories/studio_creator/${IG_STORY_ID}/"><img src="${IG_STORY_POSTER}" alt="next story preview"></a>
            </nav>
            <div id="ig-photo-story-stage" class="stage-wrap">
              <div class="chrome">
                <div class="bars">
                  <div class="bar" role="progressbar" aria-valuenow="64"><span style="width:64%"></span></div>
                </div>
                <div class="hdr">
                  <div class="hdr-left"><img alt="photo_artist profile picture" src="${IG_AVATAR}"><span>photo_artist · 4m</span></div>
                  <span>✕</span>
                </div>
              </div>
              <img id="ig-photo-story-img" class="story-photo" src="${IG_PHOTO_STORY_720}" alt="Golden Hour Photo Story">
            </div>
          </body></html>`
        });
      }

      if (url.hostname === 'www.facebook.com' && url.pathname === `/stories/${FB_STORY_BUCKET_ID}/${FB_STORY_VID_CARD_ID}/`) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html><head><title>Facebook Video Story</title>${playerCssLink}<script src="/src/pages/socialMain/index.js"></script></head>
            <body style="margin:0;background:#09090b;display:flex;justify-content:center;align-items:center;height:100vh">
              <div id="fb-story-vid-stage" style="position:relative;width:340px;height:580px;border-radius:14px;overflow:hidden;background:#111">
                <video id="fb-story-video" style="width:100%;height:100%;object-fit:cover" poster="${FB_STORY_VID_POSTER}" src="blob:https://www.facebook.com/fb-story-vid"></video>
              </div>
            </body></html>`
        });
      }

      if (url.hostname === 'www.facebook.com' && url.pathname === `/stories/${FB_STORY_BUCKET_ID}/${FB_STORY_PHOTO_CARD_ID}/`) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Facebook Photo Story</title>${playerCssLink}
            <style>
              * { box-sizing: border-box; }
              body { margin: 0; padding: 24px; background: #09090b; color: #fafafa; font-family: Inter, -apple-system, Segoe UI, sans-serif; display: flex; gap: 24px; align-items: center; justify-content: center; min-height: 100vh; }
              .fb-rail { width: 190px; padding: 14px; border-radius: 14px; background: #121216; border: 1px solid rgba(255,255,255,0.08); display: flex; flex-direction: column; gap: 12px; }
              .fb-rail-item { display: flex; align-items: center; gap: 10px; font-size: 13px; color: #e4e4e7; }
              .fb-rail-item img { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; border: 2px solid #38bdf8; }
              .fb-stage { position: relative; width: 340px; height: 580px; border-radius: 14px; overflow: hidden; border: 1px solid rgba(255,255,255,0.12); background: #0b1622; box-shadow: 0 20px 50px rgba(0,0,0,0.55); }
              .fb-stage > img.fb-photo { width: 100%; height: 100%; object-fit: cover; display: block; }
              .fb-chrome { position: absolute; top: 0; left: 0; right: 0; height: 50px; padding: 10px 12px; background: linear-gradient(to bottom, rgba(0,0,0,0.72), transparent); z-index: 6; display: flex; flex-direction: column; gap: 7px; pointer-events: none; }
              .fb-bars { display: flex; gap: 4px; }
              .fb-bar { flex: 1; height: 2px; background: rgba(255,255,255,0.28); border-radius: 2px; overflow: hidden; }
              .fb-bar > span { display: block; height: 100%; background: #fff; }
              .fb-hdr { display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 600; }
            </style>
            <script src="/src/pages/socialMain/index.js"></script>
          </head><body>
            <nav class="fb-rail" aria-label="Stories tray">
              <div style="font-size:12px;font-weight:600;color:#a1a1aa;text-transform:uppercase">Facebook Stories</div>
              <div class="fb-rail-item"><img alt="Studio Page avatar" src="${FB_POSTER}"><span>Studio Page</span></div>
            </nav>
            <div id="fb-story-photo-stage" class="fb-stage">
              <div class="fb-chrome">
                <div class="fb-bars">
                  <div class="fb-bar" role="progressbar" aria-valuenow="100"><span style="width:100%"></span></div>
                  <div class="fb-bar" role="progressbar" aria-valuenow="52"><span style="width:52%"></span></div>
                </div>
                <div class="fb-hdr"><span>Studio Page · 2/2</span><span>✕</span></div>
              </div>
              <img id="fb-story-photo-img" class="fb-photo" src="${FB_STORY_PHOTO_720}" alt="Facebook Studio Photo Story">
            </div>
          </body></html>`
        });
      }

      if (url.hostname === 'www.tiktok.com' && url.pathname === `/@studio/story/${TT_STORY_VID_ID}`) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html><head><title>TikTok Story</title>${playerCssLink}
            <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(tiktokVideoStoryPayload)}</script>
            <script src="/src/pages/socialMain/index.js"></script></head>
            <body style="margin:0;background:#000"><div id="tt-story-wrap" style="position:relative;width:360px;height:640px">
              <video id="tt-story-video" style="width:100%;height:100%" poster="${TT_POSTER}" src="blob:https://www.tiktok.com/story-clip"></video>
            </div></body></html>`
        });
      }

      if (url.hostname === 'www.tiktok.com' && url.pathname === `/@studio/story/${TT_STORY_PHOTO_ID}`) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html><head><title>TikTok Photo Story</title>${playerCssLink}
            <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(tiktokPhotoStoryPayload)}</script>
            <script src="/src/pages/socialMain/index.js"></script></head>
            <body style="margin:0;background:#000"><div id="tt-photo-story-wrap" style="position:relative;width:360px;height:640px">
              <img id="tt-photo-story-img" style="width:100%;height:100%;object-fit:cover" src="${TT_STORY_PHOTO_1080}" alt="TikTok Photo Story">
            </div></body></html>`
        });
      }

      if (url.hostname === 'www.facebook.com' && url.pathname === '/watch/') {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html><head><title>Facebook Watch</title>${playerCssLink}<script src="/src/pages/socialMain/index.js"></script></head>
            <body style="margin:0;background:#111"><article id="fb-card" style="position:relative;width:540px;height:320px">
              <a href="/watch/?v=${FB_WATCH_ID}">Facebook Watch Studio Cut</a>
              <video id="fb-video" style="width:100%;height:100%" poster="${FB_POSTER}" src="blob:https://www.facebook.com/watch-clip"></video>
            </article></body></html>`
        });
      }

      if (url.hostname === 'www.tiktok.com' && url.pathname === `/@studio/video/${TT_VIDEO_ID}`) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html><head><title>TikTok</title>${playerCssLink}
            <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(tiktokSsrPayload)}</script>
            <script src="/src/pages/socialMain/index.js"></script></head>
            <body style="margin:0;background:#000"><div id="tt-wrap" style="position:relative;width:360px;height:640px">
              <video id="tt-video" style="width:100%;height:100%" poster="${TT_POSTER}" src="blob:https://www.tiktok.com/fyp-clip"></video>
            </div></body></html>`
        });
      }

      if (url.hostname === 'www.reddit.com' && url.pathname.startsWith(`/r/videos/comments/${REDDIT_POST_ID}/`)) {
        const pkgJson = JSON.stringify({
          playbackMp4s: {
            permutations: [
              {source: {url: REDDIT_MUXED_720, dimensions: {width: 1280, height: 720}}}
            ]
          }
        });
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html><head><title>Reddit Video</title>${playerCssLink}<script src="/src/pages/socialMain/index.js"></script></head>
            <body style="margin:20px;background:#0e1113">
              <shreddit-post permalink="/r/videos/comments/${REDDIT_POST_ID}/shadow_demo/" post-title="Reddit Shadow Demo">
                <div id="reddit-light-host" style="position:relative;width:540px;height:320px">
                  <shreddit-player id="reddit-player" style="display:block;width:540px;height:320px" packaged-media-json='${pkgJson}'></shreddit-player>
                </div>
              </shreddit-post>
              <script>
                const player = document.getElementById('reddit-player');
                const sr = player.attachShadow({mode: 'open'});
                sr.innerHTML = '<video id="shadow-video" style="width:540px;height:320px;display:block" poster="${REDDIT_POSTER}" src="${REDDIT_DASH_ONLY_1080}"></video>';
              </script>
            </body></html>`
        });
      }

      if (url.hostname === 'bsky.app' && url.pathname === `/profile/studio.bsky.social/post/${BSKY_RKEY}`) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html><head><title>Bluesky</title>${playerCssLink}<script src="/src/pages/socialMain/index.js"></script></head>
            <body style="margin:20px;background:#0b1016"><div id="bsky-wrap" style="position:relative;width:480px;height:300px">
              <video id="bsky-video" style="width:100%;height:100%" poster="${BSKY_POSTER}" src="blob:https://bsky.app/hls-clip"></video>
            </div></body></html>`
        });
      }

      const file = path.resolve(root, '.' + url.pathname);
      if (!file.startsWith(root + path.sep)) return route.abort();
      try {
        const ext = path.extname(file);
        const type = ext === '.js' ? 'text/javascript' : ext === '.css' ? 'text/css' : ext === '.png' ? 'image/png' : ext === '.woff2' ? 'font/woff2' : 'text/html';
        return await route.fulfill({contentType: type, body: fs.readFileSync(file)});
      } catch {
        return route.fulfill({status: 404, body: ''});
      }
    });

    await context.addInitScript(createChromeMockInitScript);

    // 1. Instagram Feed + Story (with pillOffset top:54) + Carousel + Click-shield + Badges
    const igPage = await context.newPage();
    await igPage.setViewportSize({width: 860, height: 560});
    await igPage.goto('https://www.instagram.com/');

    // Capture GraphQL over fetch before isolated-world detection mounts; verify zero secret leakage.
    const rawIg = await igPage.evaluate(async () => (await fetch('/api/graphql')).json());
    assert.equal(rawIg.private_session.cookie, 'sessionid=secret-must-never-cross');
    await igPage.waitForFunction(() => window.bridgeEvents.length > 0);
    const leaked = await igPage.evaluate(() => window.bridgeEvents.join(''));
    assert.equal(leaked.includes('secret-must-never-cross'), false, 'cookies must never cross socialMain bridge');
    assert.equal(leaked.includes('secret-token-must-never-cross'), false, 'tokens must never cross socialMain bridge');

    await igPage.evaluate(async () => {
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      const {installDownloadBadges} = await import('/assets/js/download-badges.js');
      installMediaDetection();
      await installDownloadBadges();
    });

    const feedPill = igPage.locator('#ig-feed-card .mediaflow-download-pill');
    const feedButton = igPage.locator('#ig-feed-card .mediaflow-download');
    const feedQuality = igPage.locator('#ig-feed-card .mediaflow-download-quality');
    const feedMenu = feedPill.locator('.mediaflow-quality-menu');
    const storyPill = igPage.locator('#ig-story-card .mediaflow-download-pill');

    await feedButton.waitFor();
    await storyPill.waitFor();

    // Verify compact 36px footprint (NOT data-player-fallback!) on BOTH feed and Story pills.
    assert.equal(await feedPill.getAttribute('data-player-fallback'), null, 'social feed pill must not render as fallback pill');
    assert.equal(await storyPill.getAttribute('data-player-fallback'), null, 'social story pill must not render as fallback pill');
    const feedCompactBox = await feedPill.boundingBox();
    const storyCompactBox = await storyPill.boundingBox();
    assert.ok(feedCompactBox.width <= 37, `feed pill should start compact (got ${feedCompactBox.width})`);
    assert.ok(storyCompactBox.width <= 37, `story pill should start compact (got ${storyCompactBox.width})`);

    // Verify Story pillOffset places pill at top: 54px (right: 12px) clearing Story progress bar.
    const storyTop = await storyPill.evaluate(node => parseFloat(getComputedStyle(node).top));
    assert.equal(storyTop, 54, 'Instagram Story pill must honor pillOffset top: 54px');

    // Verify Matte Carbon styles and zero glass glint / SVG refraction filters.
    assert.equal(await igPage.locator('.mediaflow-glint, svg[data-mediaflow-glass-defs]').count(), 0);
    const pillStyle = await feedPill.evaluate(node => {
      const s = getComputedStyle(node);
      const m = getComputedStyle(node.querySelector('.mediaflow-quality-menu'));
      return {bg: s.backgroundColor, radius: parseFloat(s.borderRadius), z: Number(s.zIndex), menuBg: m.backgroundColor};
    });
    assert.match(pillStyle.bg, /rgba\(\s*12,\s*12,\s*15,\s*0\.9\s*\)/);
    assert.match(pillStyle.menuBg, /rgba\(\s*15,\s*15,\s*19,\s*0\.96\s*\)/);
    assert.ok(pillStyle.radius >= 6 && pillStyle.radius <= 9 && pillStyle.z >= 2147483640);

    // Attach click-shield listeners and verify zero tap-to-mute/play propagation.
    await igPage.evaluate(() => {
      window.shieldHits = 0;
      for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click']) {
        document.getElementById('ig-feed-stage').addEventListener(type, () => { window.shieldHits++; });
        document.getElementById('ig-feed-shield').addEventListener(type, () => { window.shieldHits++; });
      }
    });

    // Hover expands pill smoothly, click quality trigger opens menu with 1080p MP4 & 720p MP4.
    const btnBefore = await feedButton.boundingBox();
    await feedButton.hover();
    await igPage.waitForFunction(() => document.querySelector('#ig-feed-card .mediaflow-download-pill').getBoundingClientRect().width > 120);
    const btnAfter = await feedButton.boundingBox();
    assert.ok(Math.abs(btnBefore.x - btnAfter.x) < 2, 'download icon stays anchored while expanding left');

    await feedQuality.click();
    await feedMenu.waitFor();
    const options = (await feedMenu.getByRole('button').allTextContents()).map(s => s.trim());
    assert.deepEqual(options, ['1080p MP4', '720p MP4']);

    // Verify 3-state tick badge: unvisited (absent) -> visited (single tick) -> downloaded (green double tick).
    const feedBadge = igPage.locator('#ig-feed-card .mediaflow-download-status');
    assert.equal(await feedBadge.count(), 0, 'unvisited feed card must not render a badge');
    await igPage.evaluate(async ({pageUrl}) => {
      const {videoKey} = await import('/assets/js/video-details.js');
      await chrome.storage.local.set({
        mediaflowVisitedVideos: {keys: [videoKey(pageUrl)]}
      });
    }, {pageUrl: `https://www.instagram.com/p/${IG_FEED_CODE}/`});
    await feedBadge.waitFor();
    assert.equal(await feedBadge.getAttribute('data-status'), 'visited');
    assert.equal(await feedBadge.getAttribute('data-downloaded'), 'false');
    assert.equal(await feedBadge.locator('svg path').count(), 1);
    await igPage.evaluate(async ({pageUrl, streamUrl}) => {
      await chrome.storage.local.set({
        m3u8DownloadHistory: {
          records: [{id: 'ig-hist-1', pageUrl, url: streamUrl, title: 'Precision Studio Timelapse'}]
        }
      });
    }, {pageUrl: `https://www.instagram.com/p/${IG_FEED_CODE}/`, streamUrl: IG_FEED_1080});
    await igPage.waitForFunction(() => document.querySelector('#ig-feed-card .mediaflow-download-status')?.getAttribute('data-status') === 'downloaded');
    assert.equal(await feedBadge.getAttribute('data-downloaded'), 'true');
    assert.equal(await feedBadge.locator('svg path').count(), 2);

    // Capture Screenshot 1: Instagram feed video (expanded Matte Carbon pill + open quality menu + emerald Downloaded badge) + Story card (top: 54px pillOffset).
    fs.mkdirSync(screenshotDir, {recursive: true});
    await igPage.screenshot({path: path.join(screenshotDir, 'social-feed-button-and-menu.png'), animations: 'disabled'});

    // Pick 720p MP4 and click Download; verify enqueue + zero click-shield propagation.
    await feedMenu.getByRole('button', {name: '720p MP4'}).click();
    await feedButton.click();
    await igPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    assert.equal(await igPage.evaluate(() => window.shieldHits), 0, 'click-shield must receive zero pointer/click events');
    const igEnqueued = await igPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'));
    assert.equal(igEnqueued.url, IG_FEED_720);
    assert.equal(igEnqueued.pageUrl, `https://www.instagram.com/p/${IG_FEED_CODE}/`);
    assert.equal(igEnqueued.quality, '720');

    // Capture Instagram multi-video snapshot for Popup E2E test below.
    const igSnapshot = await igPage.evaluate(() => new Promise(resolve => {
      for (const fn of window.runtimeListeners) fn({command: 'get_generic_video_info'}, {id: 'social-e2e-test'}, resolve);
    }));
    assert.equal(igSnapshot.site, 'instagram');
    assert.ok(igSnapshot.videoInfos.length >= 3, 'snapshot includes both feed variants and story video');

    // Verify Instagram Carousel slide 2 detection via poster matching.
    await igPage.evaluate(() => {
      document.getElementById('ig-carousel-card').style.display = 'block';
    });
    const carouselBtn = igPage.locator('#ig-carousel-card .mediaflow-download');
    await carouselBtn.waitFor();
    await carouselBtn.click();
    await igPage.waitForFunction(() => window.messages.filter(m => m.type === 'download-queue-enqueue').length === 2);
    const carouEnqueued = await igPage.evaluate(() => window.messages.filter(m => m.type === 'download-queue-enqueue')[1]);
    assert.equal(carouEnqueued.url, IG_CAROUSEL_SLIDE2);
    assert.equal(carouEnqueued.pageUrl, `https://www.instagram.com/p/${IG_CAROUSEL_CODE}/?img_index=2`);

    // 2. Instagram Reels + standalone Story
    const reelPage = await context.newPage();
    await reelPage.setViewportSize({width: 420, height: 700});
    await reelPage.goto(`https://www.instagram.com/reel/${IG_REEL_CODE}/`);
    await reelPage.evaluate(async () => {
      await (await fetch('/api/graphql')).json();
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      installMediaDetection();
    });
    await reelPage.locator('.mediaflow-download').waitFor();
    await reelPage.locator('.mediaflow-download').click();
    await reelPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    assert.equal((await reelPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'))).url, IG_REEL_1080);

    const storyPage = await context.newPage();
    await storyPage.setViewportSize({width: 420, height: 700});
    await storyPage.goto(`https://www.instagram.com/stories/studio_creator/${IG_STORY_ID}/`);
    await storyPage.evaluate(async () => {
      await (await fetch('/api/graphql')).json();
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      installMediaDetection();
    });
    await storyPage.locator('.mediaflow-download-pill').waitFor();
    assert.equal(await storyPage.locator('.mediaflow-download-pill').evaluate(n => parseFloat(getComputedStyle(n).top)), 54);

    // 3. Facebook Watch + Meta NDJSON (both fetch AND XMLHttpRequest)
    const fbPage = await context.newPage();
    await fbPage.setViewportSize({width: 640, height: 480});
    await fbPage.goto(`https://www.facebook.com/watch/?v=${FB_WATCH_ID}`);
    await fbPage.evaluate(async () => {
      await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/graphql/');
        xhr.onload = resolve;
        xhr.onerror = reject;
        xhr.send('doc_id=1');
      });
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      installMediaDetection();
    });
    await fbPage.waitForFunction(() => window.bridgeEvents.length > 0);
    const fbBridge = await fbPage.evaluate(() => window.bridgeEvents.join(''));
    assert.equal(fbBridge.includes('secret-fb-cookie'), false);
    assert.equal(fbBridge.includes('secret-fb-token'), false);
    await fbPage.locator('.mediaflow-download').waitFor();
    await fbPage.locator('.mediaflow-download').click();
    await fbPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    assert.equal((await fbPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'))).url, FB_HD);

    // 4. TikTok For You SSR (__UNIVERSAL_DATA_FOR_REHYDRATION__)
    const ttPage = await context.newPage();
    await ttPage.setViewportSize({width: 420, height: 700});
    await ttPage.goto(`https://www.tiktok.com/@studio/video/${TT_VIDEO_ID}`);
    await ttPage.evaluate(async () => {
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      installMediaDetection();
    });
    const ttBridge = await ttPage.evaluate(() => window.bridgeEvents.join(''));
    assert.equal(ttBridge.includes('secret-tiktok-token'), false);
    await ttPage.locator('.mediaflow-download').waitFor();
    await ttPage.locator('.mediaflow-download').click();
    await ttPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    assert.equal((await ttPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'))).url, TT_1080);

    // 5. Reddit <shreddit-player> open Shadow DOM + packaged-media-json
    const redditPage = await context.newPage();
    await redditPage.setViewportSize({width: 640, height: 480});
    await redditPage.goto(`https://www.reddit.com/r/videos/comments/${REDDIT_POST_ID}/shadow_demo/`);
    await redditPage.evaluate(async () => {
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      const {installDownloadBadges} = await import('/assets/js/download-badges.js');
      installMediaDetection();
      await installDownloadBadges();
    });
    const redditPill = redditPage.locator('#reddit-light-host > .mediaflow-download-pill');
    const redditBadge = redditPage.locator('#reddit-light-host > .mediaflow-download-status');
    await redditPill.waitFor();
    assert.equal(await redditBadge.count(), 0, 'unvisited Reddit card shows no badge');
    assert.equal(await redditPill.getAttribute('data-player-fallback'), null);
    assert.equal(await redditPage.evaluate(() => document.getElementById('reddit-player').shadowRoot.querySelector('.mediaflow-download-pill')), null, 'pill must be hosted in light DOM outside shadowRoot');
    await redditPill.locator('.mediaflow-download').click();
    await redditPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    const redditEnqueued = await redditPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'));
    assert.equal(redditEnqueued.url, REDDIT_MUXED_720, 'muxed packaged-media.redd.it MP4 must override video-only DASH');

    // 6. Bluesky HLS playlist expansion via expandSocialPlaylist
    const bskyPage = await context.newPage();
    await bskyPage.setViewportSize({width: 600, height: 420});
    await bskyPage.goto(`https://bsky.app/profile/studio.bsky.social/post/${BSKY_RKEY}`);
    await bskyPage.evaluate(async ({masterUrl, masterBody}) => {
      window.hlsPlaylists[masterUrl] = masterBody;
      await (await fetch(`/xrpc/app.bsky.feed.getPostThread?uri=at://did:plc:studio123/app.bsky.feed.post/${encodeURIComponent('3kbsky001')}`)).json();
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      installMediaDetection();
    }, {masterUrl: BSKY_MASTER, masterBody: bskyMasterPlaylist});
    assert.equal((await bskyPage.evaluate(() => window.bridgeEvents.join(''))).includes('secret-bsky-jwt'), false);
    const bskyBtn = bskyPage.locator('.mediaflow-download');
    const bskyQuality = bskyPage.locator('.mediaflow-download-quality');
    const bskyMenu = bskyPage.getByRole('group', {name: 'Available video qualities'});
    await bskyBtn.waitFor();
    await bskyBtn.hover();
    await bskyQuality.click();
    await bskyMenu.getByRole('button', {name: '720p HLS'}).waitFor();
    const bskyOptions = (await bskyMenu.getByRole('button').allTextContents()).map(s => s.trim());
    assert.deepEqual(bskyOptions, ['720p HLS', '360p HLS'], 'separate-audio HLS rendition must be excluded');
    await bskyMenu.getByRole('button', {name: '360p HLS'}).click();
    await bskyBtn.click();
    await bskyPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    const bskyEnqueued = await bskyPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'));
    assert.equal(bskyEnqueued.url, new URL('360p/video.m3u8', BSKY_MASTER).href);
    assert.equal(bskyEnqueued.format, 'm3u8');
    assert.equal(bskyEnqueued.quality, '360');

    // 7. Real Popup (Studio Dark) against Instagram multi-video snapshot
    const popup = await context.newPage();
    await popup.setViewportSize({width: 720, height: 600});
    await popup.addInitScript(({snapshot}) => {
      const changed = [];
      const values = {
        'download-settings': {outputFormat: 'mp4', theme: 'dark', showThumbnails: true},
        downloadQueueState: {tasks: []},
        m3u8DownloadHistory: {records: [{id: 'ig-hist-1', pageUrl: snapshot.videoInfos[0].pageUrl, url: snapshot.videoInfos[0].videoUrl, title: snapshot.videoInfos[0].title}]}
      };
      const local = {
        onChanged: {addListener: fn => changed.push(fn)},
        get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, structuredClone(values[k])])),
        set: async patch => {
          Object.assign(values, patch);
          for (const fn of changed) fn(Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, {newValue: v}])), 'local');
        }
      };
      window.socialSnapshot = snapshot;
      window.popupEnqueues = [];
      window.popupRuntimeListeners = [];
      window.chrome = {
        i18n: {getMessage: () => ''},
        storage: {local, onChanged: {addListener: fn => changed.push(fn)}},
        runtime: {
          id: 'social-popup-test',
          onMessage: {addListener: fn => window.popupRuntimeListeners.push(fn)},
          sendMessage(message, callback) {
            if (message.type === 'download-queue-enqueue') window.popupEnqueues.push(message);
            const result = message.type === 'media-detection-snapshot'
              ? {site: 'instagram', pageUrl: window.socialSnapshot.pageUrl, videoInfos: []}
              : {success: true, state: {tasks: []}};
            callback?.(result);
            return Promise.resolve(result);
          }
        },
        tabs: {
          query: (_, callback) => callback([{id: 1, url: snapshot.pageUrl, title: 'Instagram'}]),
          sendMessage: (_, message, callback) => {
            if (message.command === 'get_generic_video_info') callback(structuredClone(window.socialSnapshot));
            else callback({videoInfos: []});
          }
        }
      };
    }, {snapshot: igSnapshot});

    await popup.goto('https://www.instagram.com/src/pages/popup/index.html');
    await popup.waitForSelector('.qualities-list .quality-row');
    assert.equal(await popup.evaluate(() => document.documentElement.dataset.theme), 'dark');
    assert.match(await popup.locator('.video-detected-box .section-title').innerText(), /Visible Instagram videos/);
    assert.equal(await popup.locator('[data-video-page]').count(), 2);
    assert.equal(await popup.locator('[data-x-video-page]').count(), 0);

    // Capture Screenshot 2: Studio Dark Popup listing visible Instagram videos.
    await popup.screenshot({path: path.join(screenshotDir, 'social-popup-studio-dark.png')});

    await popup.locator('.btn-download-action').nth(1).click();
    const popupQueued = await popup.evaluate(() => window.popupEnqueues[0]);
    assert.equal(popupQueued.url, IG_FEED_1080);
    assert.equal(popupQueued.pageUrl, `https://www.instagram.com/p/${IG_FEED_CODE}/`);
    assert.deepEqual(popupQueued.headers, {Origin: 'https://www.instagram.com', Referer: 'https://www.instagram.com/'});

    // Empty state shows platform-specific Instagram hint.
    await popup.evaluate(() => {
      window.socialSnapshot = {site: 'instagram', pageUrl: 'https://www.instagram.com/', videoInfos: []};
      for (const fn of window.popupRuntimeListeners) fn({type: 'media-detection-updated', tabId: 1});
    });
    await popup.waitForFunction(() => document.querySelectorAll('.qualities-list .quality-row').length === 0);
    assert.match(await popup.locator('.profile-scan-status').innerText(), /Scroll a video into view on Instagram\. Visible videos are detected automatically\./);

    // 8. Instagram Highlight video Story (/stories/highlights/<hid>/) via GraphQL xdt_api__v1__feed__reels_media__connection
    const hlPage = await context.newPage();
    await hlPage.setViewportSize({width: 480, height: 680});
    await hlPage.goto(`https://www.instagram.com/stories/highlights/${IG_HIGHLIGHT_ID}/`);
    await hlPage.evaluate(async () => {
      await (await fetch('/api/graphql')).json();
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      installMediaDetection();
    });
    const hlPill = hlPage.locator('#ig-highlight-stage .mediaflow-download-pill');
    await hlPill.waitFor();
    assert.equal(await hlPill.evaluate(n => parseFloat(getComputedStyle(n).top)), 54, 'Highlight Story pill must clear progress bar at top: 54px');
    await hlPill.locator('.mediaflow-download').click();
    await hlPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    const hlEnqueued = await hlPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'));
    assert.equal(hlEnqueued.url, IG_HIGHLIGHT_1080);
    assert.equal(hlEnqueued.format, 'mp4');
    assert.equal(hlEnqueued.pageUrl, `https://www.instagram.com/stories/highlights/${IG_HIGHLIGHT_ID}/${IG_HIGHLIGHT_VID_ID}/`);

    // 9. Instagram Photo Story (/stories/photo_artist/) -> single stage pill at top: 54px, tray avatars ignored, JPG download queued
    const igPhotoPage = await context.newPage();
    await igPhotoPage.setViewportSize({width: 720, height: 640});
    await igPhotoPage.goto('https://www.instagram.com/stories/photo_artist/');
    await igPhotoPage.evaluate(async () => {
      await (await fetch('/api/graphql')).json();
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      const {installDownloadBadges} = await import('/assets/js/download-badges.js');
      installMediaDetection();
      await installDownloadBadges();
    });
    const igPhotoPill = igPhotoPage.locator('#ig-photo-story-stage .mediaflow-download-pill');
    const igPhotoBtn = igPhotoPill.locator('.mediaflow-download');
    const igPhotoQuality = igPhotoPill.locator('.mediaflow-download-quality');
    const igPhotoMenu = igPhotoPill.locator('.mediaflow-quality-menu');
    await igPhotoPill.waitFor();
    assert.equal(await igPhotoPage.locator('.mediaflow-download-pill').count(), 1, 'Story tray avatars and preview cards must never receive download buttons');
    assert.equal(await igPhotoPill.getAttribute('data-player-fallback'), null);
    assert.equal(await igPhotoPill.evaluate(n => parseFloat(getComputedStyle(n).top)), 54, 'Instagram Photo Story pill must sit at top: 54px');
    await igPhotoBtn.hover();
    await igPhotoPage.waitForFunction(() => document.querySelector('#ig-photo-story-stage .mediaflow-download-pill').getBoundingClientRect().width > 120);
    await igPhotoQuality.click();
    await igPhotoMenu.waitFor();
    const igPhotoOpts = (await igPhotoMenu.getByRole('button').allTextContents()).map(s => s.trim());
    assert.deepEqual(igPhotoOpts, ['1080p JPG']);

    // Capture Screenshot: Instagram Photo Story viewer with tray avatars ignored & 1080p JPG menu open at top: 54px.
    await igPhotoPage.screenshot({path: path.join(screenshotDir, 'story-ig-photo-viewer.png'), animations: 'disabled'});

    // Capture snapshot for Studio Dark Popup Photo Story check below
    const igPhotoSnapshot = await igPhotoPage.evaluate(() => new Promise(resolve => {
      for (const fn of window.runtimeListeners) fn({command: 'get_generic_video_info'}, {id: 'social-e2e-test'}, resolve);
    }));
    assert.equal(igPhotoSnapshot.site, 'instagram');
    assert.equal(igPhotoSnapshot.videoInfos.length, 1);
    assert.equal(igPhotoSnapshot.videoInfos[0].format, 'jpg');

    await igPhotoMenu.getByRole('button', {name: '1080p JPG'}).click();
    await igPhotoBtn.click();
    await igPhotoPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    const igPhotoEnqueued = await igPhotoPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'));
    assert.equal(igPhotoEnqueued.url, IG_PHOTO_STORY_1080, 'Photo Story must prefer highest-res captured CDN candidate (1080p over DOM 720p)');
    assert.equal(igPhotoEnqueued.format, 'jpg');
    assert.equal(igPhotoEnqueued.outputFormat, 'source');
    assert.equal(igPhotoEnqueued.pageUrl, `https://www.instagram.com/stories/photo_artist/${IG_PHOTO_STORY_ID}/`);

    // 10. Facebook Stories with base64 card IDs — BOTH Video Story AND Photo Story
    const fbStoryVidPage = await context.newPage();
    await fbStoryVidPage.setViewportSize({width: 480, height: 660});
    await fbStoryVidPage.goto(`https://www.facebook.com/stories/${FB_STORY_BUCKET_ID}/${FB_STORY_VID_CARD_ID}/`);
    await fbStoryVidPage.evaluate(async () => {
      await (await fetch('/stories/graphql/')).text();
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      installMediaDetection();
    });
    assert.equal((await fbStoryVidPage.evaluate(() => window.bridgeEvents.join(''))).includes('secret-fb-story-cookie'), false);
    const fbStoryVidPill = fbStoryVidPage.locator('#fb-story-vid-stage .mediaflow-download-pill');
    await fbStoryVidPill.waitFor();
    assert.equal(await fbStoryVidPill.evaluate(n => parseFloat(getComputedStyle(n).top)), 54);
    await fbStoryVidPill.locator('.mediaflow-download').click();
    await fbStoryVidPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    const fbStoryVidEnqueued = await fbStoryVidPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'));
    assert.equal(fbStoryVidEnqueued.url, FB_STORY_HD);
    assert.equal(fbStoryVidEnqueued.format, 'mp4');
    assert.equal(fbStoryVidEnqueued.pageUrl, `https://www.facebook.com/stories/${FB_STORY_BUCKET_ID}/${FB_STORY_VID_CARD_ID}/`);

    const fbStoryPhotoPage = await context.newPage();
    await fbStoryPhotoPage.setViewportSize({width: 700, height: 640});
    await fbStoryPhotoPage.goto(`https://www.facebook.com/stories/${FB_STORY_BUCKET_ID}/${FB_STORY_PHOTO_CARD_ID}/`);
    await fbStoryPhotoPage.evaluate(async () => {
      await (await fetch('/stories/graphql/')).text();
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      installMediaDetection();
    });
    const fbStoryPhotoPill = fbStoryPhotoPage.locator('#fb-story-photo-stage .mediaflow-download-pill');
    const fbStoryPhotoBtn = fbStoryPhotoPill.locator('.mediaflow-download');
    const fbStoryPhotoQuality = fbStoryPhotoPill.locator('.mediaflow-download-quality');
    const fbStoryPhotoMenu = fbStoryPhotoPill.locator('.mediaflow-quality-menu');
    await fbStoryPhotoPill.waitFor();
    assert.equal(await fbStoryPhotoPage.locator('.mediaflow-download-pill').count(), 1, 'Facebook Story rail avatars must never receive download buttons');
    assert.equal(await fbStoryPhotoPill.evaluate(n => parseFloat(getComputedStyle(n).top)), 54);
    await fbStoryPhotoBtn.hover();
    await fbStoryPhotoPage.waitForFunction(() => document.querySelector('#fb-story-photo-stage .mediaflow-download-pill').getBoundingClientRect().width > 120);
    await fbStoryPhotoQuality.click();
    await fbStoryPhotoMenu.waitFor();
    assert.deepEqual((await fbStoryPhotoMenu.getByRole('button').allTextContents()).map(s => s.trim()), ['1080p JPG']);

    // Capture Screenshot: Facebook base64 Photo Story viewer with 1080p JPG menu at top: 54px.
    await fbStoryPhotoPage.screenshot({path: path.join(screenshotDir, 'story-fb-base64-photo.png'), animations: 'disabled'});

    await fbStoryPhotoMenu.getByRole('button', {name: '1080p JPG'}).click();
    await fbStoryPhotoBtn.click();
    await fbStoryPhotoPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    const fbStoryPhotoEnqueued = await fbStoryPhotoPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'));
    assert.equal(fbStoryPhotoEnqueued.url, FB_STORY_PHOTO_1080);
    assert.equal(fbStoryPhotoEnqueued.format, 'jpg');
    assert.equal(fbStoryPhotoEnqueued.outputFormat, 'source');
    assert.equal(fbStoryPhotoEnqueued.pageUrl, `https://www.facebook.com/stories/${FB_STORY_BUCKET_ID}/${FB_STORY_PHOTO_CARD_ID}/`);

    // 11. TikTok Stories (/@studio/story/<id>) — both Video Story and Photo Story
    const ttStoryPage = await context.newPage();
    await ttStoryPage.setViewportSize({width: 420, height: 700});
    await ttStoryPage.goto(`https://www.tiktok.com/@studio/story/${TT_STORY_VID_ID}`);
    await ttStoryPage.evaluate(async () => {
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      installMediaDetection();
    });
    const ttStoryPill = ttStoryPage.locator('#tt-story-wrap .mediaflow-download-pill');
    await ttStoryPill.waitFor();
    assert.equal(await ttStoryPill.evaluate(n => parseFloat(getComputedStyle(n).top)), 54, 'TikTok Story pill must sit at top: 54px');
    await ttStoryPill.locator('.mediaflow-download').click();
    await ttStoryPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    const ttStoryEnqueued = await ttStoryPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'));
    assert.equal(ttStoryEnqueued.url, TT_STORY_1080);
    assert.equal(ttStoryEnqueued.format, 'mp4');

    const ttPhotoStoryPage = await context.newPage();
    await ttPhotoStoryPage.setViewportSize({width: 420, height: 700});
    await ttPhotoStoryPage.goto(`https://www.tiktok.com/@studio/story/${TT_STORY_PHOTO_ID}`);
    await ttPhotoStoryPage.evaluate(async () => {
      const {installMediaDetection} = await import('/assets/js/media-detection.js');
      installMediaDetection();
    });
    const ttPhotoPill = ttPhotoStoryPage.locator('#tt-photo-story-wrap .mediaflow-download-pill');
    await ttPhotoPill.waitFor();
    assert.equal(await ttPhotoPill.evaluate(n => parseFloat(getComputedStyle(n).top)), 54);
    await ttPhotoPill.locator('.mediaflow-download').click();
    await ttPhotoStoryPage.waitForFunction(() => window.messages.some(m => m.type === 'download-queue-enqueue'));
    const ttPhotoEnqueued = await ttPhotoStoryPage.evaluate(() => window.messages.find(m => m.type === 'download-queue-enqueue'));
    assert.equal(ttPhotoEnqueued.url, TT_STORY_PHOTO_1080);
    assert.equal(ttPhotoEnqueued.format, 'jpg');
    assert.equal(ttPhotoEnqueued.outputFormat, 'source');

    // 12. Real Popup rendering Photo Story snapshot (Visible Instagram stories, JPG badge, Download JPG)
    await popup.evaluate(photoSnap => {
      window.popupEnqueues = [];
      window.socialSnapshot = photoSnap;
      chrome.tabs.query = (_, cb) => cb([{id: 1, url: photoSnap.pageUrl, title: 'Instagram Photo Story'}]);
      for (const fn of window.popupRuntimeListeners) fn({type: 'media-detection-updated', tabId: 1});
    }, igPhotoSnapshot);
    await popup.waitForSelector('.qualities-list .quality-row');
    assert.match(await popup.locator('.video-detected-box .section-title').innerText(), /Visible Instagram stories/);
    assert.equal((await popup.locator('.format-badge').first().innerText()).trim().toUpperCase(), 'JPG');
    assert.match(await popup.locator('.btn-download-action').first().innerText(), /Download JPG/);
    await popup.locator('.btn-download-action').first().click();
    const popupPhotoQueued = await popup.evaluate(() => window.popupEnqueues[0]);
    assert.equal(popupPhotoQueued.url, IG_PHOTO_STORY_1080);
    assert.equal(popupPhotoQueued.format, 'jpg');
    assert.equal(popupPhotoQueued.outputFormat, 'source');

    assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('; ')}`);
    console.log('PASS: Social E2E pipeline (Instagram feed/Reels/Carousel/Stories/Highlights/Photo Story, Facebook NDJSON & base64 Video/Photo Stories, TikTok SSR & Video/Photo Stories, Reddit Shadow DOM, Bluesky HLS, Matte Carbon pills/badges, Studio Dark Popup).');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
