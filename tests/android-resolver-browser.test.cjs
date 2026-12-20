const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const runtime=process.env.CODEX_NODE_MODULES || 'C:/Users/vishv/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules';
const {chromium}=require(path.join(runtime,'playwright'));
const root=path.resolve(__dirname,'..');
const responses={
  'https://example.test/watch/1':{text:'<video src="/media/video.mp4" type="video/mp4"></video>'},
  'https://example.test/master.m3u8':{url:'https://cdn.example.test/stream/master.m3u8',text:'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=640x360\nplaylist.m3u8'},
  'https://cdn.example.test/stream/playlist.m3u8':{text:'#EXTM3U\n#EXTINF:2,\nsegment.ts\n#EXT-X-ENDLIST'},
  'https://example.test/audio.m3u8':{text:'#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1000,AUDIO="audio"\nvideo.m3u8'},
  'https://example.test/live.m3u8':{text:'#EXTM3U\n#EXTINF:2,\nsegment.ts'},

  // Bluesky public XRPC + HLS master & child playlists (HTML shell must NOT be fetched)
  'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=alice.bsky.social':{
    text:JSON.stringify({did:'did:plc:alice123456'})
  },
  'https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=at%3A%2F%2Fdid%3Aplc%3Aalice123456%2Fapp.bsky.feed.post%2F3ktest123&depth=0&parentHeight=0':{
    text:JSON.stringify({
      thread:{
        post:{
          uri:'at://did:plc:alice123456/app.bsky.feed.post/3ktest123',
          author:{handle:'alice.bsky.social',did:'did:plc:alice123456'},
          record:{text:'Bluesky clip'},
          embed:{
            $type:'app.bsky.embed.video#view',
            playlist:'https://video.bsky.app/watch/did:plc:alice123456/bafkreitest/playlist.m3u8',
            thumbnail:'https://video.bsky.app/watch/did:plc:alice123456/bafkreitest/thumbnail.jpg'
          }
        }
      }
    })
  },
  'https://video.bsky.app/watch/did:plc:alice123456/bafkreitest/playlist.m3u8':{
    text:'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720\n720p/video.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x360\n360p/video.m3u8'
  },
  'https://video.bsky.app/watch/did:plc:alice123456/bafkreitest/720p/video.m3u8':{
    text:'#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n#EXT-X-ENDLIST'
  },

  // Instagram embed fallback (empty main shell -> /embed/captioned/) & SSR reel
  'https://www.instagram.com/p/C9igEmbed01/':{
    text:'<!doctype html><html><body><div id="root"></div></body></html>'
  },
  'https://www.instagram.com/p/C9igEmbed01/embed/captioned/':{
    text:`<!doctype html><meta property="og:title" content="IG Embed Clip"><script>window.__additionalDataLoaded('extra',{"shortcode_media":{"shortcode":"C9igEmbed01","video_url":"https://scontent.cdninstagram.com/v/t50.2886-16/ig_embed_720.mp4","dimensions":{"width":720,"height":1280}}});</script>`
  },
  'https://www.instagram.com/reel/C9igSsr002/':{
    text:`<!doctype html><script type="application/json" data-sjs>${JSON.stringify({code:'C9igSsr002',caption:{text:'IG SSR Reel'},video_versions:[{width:1080,height:1920,url:'https://scontent.cdninstagram.com/v/t50.2886-16/ig_ssr_1080.mp4'}]})}</script>`
  },

  // Facebook SSR
  'https://www.facebook.com/watch/?v=9876543210123':{
    text:`<!doctype html><script type="application/json" data-sjs>${JSON.stringify({video_id:'9876543210123',title:{text:'FB Watch Clip'},browser_native_hd_url:'https://video.xx.fbcdn.net/v/t42.1790-2/fb_hd.mp4',browser_native_sd_url:'https://video.xx.fbcdn.net/v/t42.1790-2/fb_sd.mp4'})}</script>`
  },

  // Threads SSR
  'https://www.threads.net/@creator/post/C9thrPost1':{
    text:`<!doctype html><script type="application/json" data-sjs>${JSON.stringify({code:'C9thrPost1',caption:{text:'Threads Demo'},video_versions:[{width:720,height:1280,url:'https://scontent.cdninstagram.com/v/t50.2886-16/threads_720.mp4'}]})}</script>`
  },

  // TikTok SSR
  'https://www.tiktok.com/@creator/video/7345678901234567890':{
    text:`<!doctype html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({__DEFAULT_SCOPE__:{'webapp.video-detail':{itemInfo:{itemStruct:{id:'7345678901234567890',desc:'TikTok Clip',video:{width:576,height:1024,bitrateInfo:[{GearName:'normal_720_0',PlayAddr:{Width:720,Height:1280,UrlList:['https://v16-webapp.tiktokcdn.com/video/tos/useast2a/tiktok_720.mp4']}}]}}}}}})}</script>`
  },

  // Reddit packaged-media-json HTML + JSON fallback
  'https://www.reddit.com/r/videos/comments/ab12cd/demo_clip/':{
    text:`<!doctype html><meta property="og:title" content="Reddit Packaged Clip"><shreddit-player packaged-media-json='${JSON.stringify({playbackMp4s:{permutations:[{source:{url:'https://packaged-media.redd.it/demo/pb/m2-res_720p.mp4',dimensions:{width:1280,height:720}}}]}})}'></shreddit-player>`
  },
  'https://www.reddit.com/comments/ef34gh/':{
    text:'<!doctype html><html><body>shell</body></html>'
  },
  'https://www.reddit.com/comments/ef34gh.json?raw_json=1':{
    text:JSON.stringify([{data:{children:[{data:{id:'ef34gh',title:'Reddit JSON HLS',secure_media:{reddit_video:{hls_url:'https://v.redd.it/ef34gh/HLSPlaylist.m3u8',fallback_url:'https://v.redd.it/ef34gh/DASH_720.mp4',width:1280,height:720}}}}]}}])
  },
  'https://v.redd.it/ef34gh/HLSPlaylist.m3u8':{
    text:'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=1280x720\nHLS_720.m3u8'
  },
  'https://v.redd.it/ef34gh/HLS_720.m3u8':{
    text:'#EXTM3U\n#EXTINF:3.0,\nseg0.ts\n#EXT-X-ENDLIST'
  },

  // Pinterest SSR
  'https://www.pinterest.com/pin/123456789012345678/':{
    text:`<!doctype html><script id="__PWS_INITIAL_PROPS__" type="application/json">${JSON.stringify({props:{pin:{id:'123456789012345678',title:'Pin Idea',videos:{video_list:{V_720P:{url:'https://v1.pinimg.com/videos/mc/720p/pin_video.mp4',width:720,height:1280}}}}}})}</script>`
  },

  // LinkedIn SSR
  'https://www.linkedin.com/feed/update/urn:li:activity:7123456789012345678/':{
    text:`<!doctype html><meta property="og:title" content="LinkedIn Demo"><video data-sources='${JSON.stringify([{src:'https://dms.licdn.com/playlist/vid/v2/demo/mp4-720p-30fp-crf28/0/clip.mp4',type:'video/mp4'}])}'></video>`
  }
};
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try {
    const page=await browser.newPage();
    await page.addInitScript(responses=>{
      window.MediaFlowNative={ready(){window.resolverReady=true;},fetchText(url){
        const result=responses[url] || (url.startsWith('https://cdn.syndication.twimg.com/') ? {text:JSON.stringify({id_str:'1234567890123456789',text:'Example post',mediaDetails:[{type:'video',video_info:{variants:[{content_type:'video/mp4',bitrate:100000,url:'https://video.twimg.com/vid/640x360/video.mp4'}]}}]})} : null);
        return JSON.stringify(result ? {ok:true,url,...result} : {ok:false,error:'Fixture not found: '+url});
      },finish(value){window.resolverResult=JSON.parse(value);}};
    },responses);
    await page.route('https://mediaflow.local/**',route=>{
      const name=new URL(route.request().url()).pathname.slice(1);
      const file=name==='resolver.html'?path.join(root,'android/app/src/main/assets/resolver.html'):path.join(root,'assets/js',name);
      if(!/^[\w.-]+\.(?:html|js)$/.test(name) || !fs.existsSync(file))return route.abort();
      return route.fulfill({status:200,contentType:name.endsWith('.js')?'text/javascript':'text/html',body:fs.readFileSync(file)});
    });
    await page.goto('https://mediaflow.local/resolver.html');
    await page.waitForFunction(()=>window.resolverReady);
    const resolve=async url=>page.evaluate(async url=>{window.resolverResult=null;await window.resolveSharedLink(url);return window.resolverResult;},url);
    let result=await resolve('https://example.test/direct.mp4?token=1');
    assert.equal(result.ok,true);assert.equal(result.media.url,'https://example.test/direct.mp4?token=1');
    result=await resolve('https://example.test/watch/1');assert.equal(result.ok,true);assert.equal(result.media.url,'https://example.test/media/video.mp4');
    result=await resolve('https://x.com/example/status/1234567890123456789');assert.equal(result.ok,true);assert.match(result.media.url,/video\.twimg\.com/);
    result=await resolve('https://example.test/master.m3u8');assert.equal(result.ok,true);assert.equal(result.media.outputExtension,'ts');assert.equal(result.media.units[0].url,'https://cdn.example.test/stream/segment.ts');
    result=await resolve('https://example.test/audio.m3u8');assert.equal(result.ok,false);assert.match(result.error,/separate audio/i);
    result=await resolve('https://example.test/live.m3u8');assert.equal(result.ok,false);assert.match(result.error,/live/i);
    result=await resolve('https://user:password@example.test/video.mp4');assert.equal(result.ok,false);

    // Public social link resolution across all 8 platforms
    result=await resolve('https://bsky.app/profile/alice.bsky.social/post/3ktest123');
    assert.equal(result.ok,true);assert.equal(result.media.format,'m3u8');assert.equal(result.media.quality,'720');
    assert.equal(result.media.units[0].url,'https://video.bsky.app/watch/did:plc:alice123456/bafkreitest/720p/seg0.ts');

    result=await resolve('https://www.instagram.com/p/C9igEmbed01/');
    assert.equal(result.ok,true);assert.equal(result.media.url,'https://scontent.cdninstagram.com/v/t50.2886-16/ig_embed_720.mp4');

    result=await resolve('https://www.instagram.com/reel/C9igSsr002/');
    assert.equal(result.ok,true);assert.equal(result.media.url,'https://scontent.cdninstagram.com/v/t50.2886-16/ig_ssr_1080.mp4');

    result=await resolve('https://www.facebook.com/watch/?v=9876543210123');
    assert.equal(result.ok,true);assert.equal(result.media.url,'https://video.xx.fbcdn.net/v/t42.1790-2/fb_hd.mp4');

    result=await resolve('https://www.threads.net/@creator/post/C9thrPost1');
    assert.equal(result.ok,true);assert.equal(result.media.url,'https://scontent.cdninstagram.com/v/t50.2886-16/threads_720.mp4');

    result=await resolve('https://www.tiktok.com/@creator/video/7345678901234567890');
    assert.equal(result.ok,true);assert.equal(result.media.url,'https://v16-webapp.tiktokcdn.com/video/tos/useast2a/tiktok_720.mp4');

    result=await resolve('https://www.reddit.com/r/videos/comments/ab12cd/demo_clip/');
    assert.equal(result.ok,true);assert.equal(result.media.url,'https://packaged-media.redd.it/demo/pb/m2-res_720p.mp4');

    result=await resolve('https://www.reddit.com/comments/ef34gh/');
    assert.equal(result.ok,true);assert.equal(result.media.format,'m3u8');assert.equal(result.media.units[0].url,'https://v.redd.it/ef34gh/seg0.ts');

    result=await resolve('https://www.pinterest.com/pin/123456789012345678/');
    assert.equal(result.ok,true);assert.equal(result.media.url,'https://v1.pinimg.com/videos/mc/720p/pin_video.mp4');

    result=await resolve('https://www.linkedin.com/feed/update/urn:li:activity:7123456789012345678/');
    assert.equal(result.ok,true);assert.equal(result.media.url,'https://dms.licdn.com/playlist/vid/v2/demo/mp4-720p-30fp-crf28/0/clip.mp4');

    console.log('PASS: Android resolver handles direct links, site pages, public X + all 8 social platforms, redirected HLS, and rejects unsupported live/separate-audio streams.');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
