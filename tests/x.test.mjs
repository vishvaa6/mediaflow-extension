import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {isXPage,xPost,xMediaUrl,extractXMedia,xSyndicationUrl,fetchXMedia} from '../assets/js/x-media.js';
import {installXDetection} from '../assets/js/x-detection.js';
import {visibleXPlayers} from '../assets/js/x-viewport.js';
import {resolveMedia} from '../assets/js/media-resolver.js';
import {videoKey,downloadedRecord} from '../assets/js/video-details.js';
import {createMediaDiscovery} from '../assets/js/media-discovery.js';
import {DirectDownloader} from '../assets/js/direct-downloader.js';
import {installQueueManager} from '../assets/js/queue-manager.js';
import {bestPlayerDownload} from '../assets/js/player-download-button.js';

const id='2050000000000000001', otherId='2050000000000000002';
const page=`https://x.com/example/status/${id}`;
const url=(quality,token='first')=>`https://video.twimg.com/amplify_video/123/vid/avc1/${quality===720?'1280x720':'640x360'}/video.mp4?tag=12&token=${token}`;
const video=(token='first')=>({type:'video',media_url_https:'https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/poster.jpg',
  video_info:{variants:[{content_type:'application/x-mpegURL',url:'https://video.twimg.com/amplify_video/123/pl/master.m3u8'},
    {content_type:'video/mp4',bitrate:832000,url:url(360,token)},{content_type:'video/mp4',bitrate:2176000,url:url(720,token)}]}});
const payload=(token='first')=>({id_str:id,text:'An X post',mediaDetails:[video(token)]});

test('X one-click downloads prefer the highest available MP4 and fall back to HLS',()=>{
  const choices=[{format:'m3u8',quality:'1080p',videoUrl:'hls'},{format:'mp4',quality:'360p',videoUrl:'low'},{format:'mp4',quality:'720p',videoUrl:'high'}];
  assert.equal(bestPlayerDownload(choices).videoUrl,'high');assert.equal(bestPlayerDownload(choices.slice(0,1)).videoUrl,'hls');
  assert.equal(bestPlayerDownload([]),undefined);
});

test('X and Twitter post URLs retain large IDs, video indices and stable history identities',()=>{
  for(const host of ['x.com','www.x.com','twitter.com','mobile.twitter.com']){
    const parsed=xPost(`https://${host}/example/status/${id}/video/2?s=20`);
    assert.equal(parsed.id,id);assert.equal(parsed.index,2);
    assert.equal(videoKey(parsed.pageUrl),videoKey(`https://${host}/example/status/${id}/video/2`));
  }
  assert.equal(videoKey(page),videoKey(`https://twitter.com/i/web/status/${id}?s=20`));
  assert.notEqual(videoKey(page),videoKey(page+'/video/2'));
  assert.ok(downloadedRecord([{pageUrl:page+'/video/2'}],`https://twitter.com/another/status/${id}/video/2`));
  assert.equal(xPost('https://x.com/home'),null);
  assert.equal(xPost(page+'/video/0'),null);assert.equal(xPost(page+'/video/5'),null);
  assert.equal(isXPage('https://x.com.attacker.test/example/status/1'),false);
});

test('X extraction reads only the requested GraphQL post and ignores quoted posts, replies and photos',()=>{
  const graph={data:{instructions:[{entries:[
    {result:{__typename:'TweetWithVisibilityResults',tweet:{rest_id:id,legacy:{full_text:'Chosen post',extended_entities:{media:[video()]},quoted_status_result:{result:{rest_id:otherId,legacy:{extended_entities:{media:[video('quoted')]}}}}}}}},
    {result:{rest_id:otherId,legacy:{extended_entities:{media:[video('reply')]}}}}
  ]}]}};
  const found=extractXMedia(graph,page);
  assert.equal(found.length,3);assert.ok(found.every(item=>!item.videoUrl.includes('quoted') && !item.videoUrl.includes('reply')));
  assert.deepEqual(found.map(item=>item.quality),['Auto',360,720]);
  assert.match(found[0].title,/Chosen post/);assert.equal(found[0].thumbnail,video().media_url_https);
  assert.deepEqual(extractXMedia(graph,'https://x.com/home'),[]);
});

test('X multi-video posts, portrait dimensions and animated GIF MP4 sources select the requested video',()=>{
  const p=payload();p.mediaDetails.push({type:'photo',media_url_https:'https://pbs.twimg.com/a.jpg'},
    {type:'animated_gif',video_info:{variants:[{url:'https://video.twimg.com/tweet_video/loop.mp4'}]}});
  const second=extractXMedia(p,page+'/video/2');
  assert.equal(second.length,1);assert.match(second[0].videoUrl,/loop\.mp4$/);
  assert.equal(second[0].pageUrl,`https://x.com/i/status/${id}/video/2`);
  assert.match(second[0].title,/Video 2$/);
  p.mediaDetails[0].video_info.variants=[{url:'https://video.twimg.com/ext_tw_video/123/pu/vid/720x1280/portrait.mp4'}];
  assert.equal(extractXMedia(p,page)[0].quality,720);
  assert.deepEqual(extractXMedia(p,page+'/video/3'),[]);
});

test('X media validation rejects non-media and foreign URLs and bounds hostile page payloads',()=>{
  for(const bad of ['javascript:alert(1)','blob:https://x.com/abc','http://video.twimg.com/a.mp4','https://video.twimg.com.evil.test/a.mp4','https://video.twimg.com/a.ts','https://user:pass@video.twimg.com/a.mp4'])assert.equal(xMediaUrl(bad),'');
  const p=payload();p.mediaDetails[0].video_info.variants.push({url:'https://attacker.test/tracking.mp4'});
  p.mediaDetails[0].video_info.variants.push(null);
  assert.equal(extractXMedia(p,page).length,3);
  const cyclic={};cyclic.self=cyclic;assert.deepEqual(extractXMedia(cyclic,page),[]);
});

test('X public metadata uses the post ID and supports MP4 quality selection and HLS expansion',async()=>{
  const endpoint=new URL(xSyndicationUrl(page));
  assert.equal(endpoint.origin,'https://cdn.syndication.twimg.com');assert.equal(endpoint.searchParams.get('id'),id);
  assert.match(endpoint.searchParams.get('token'),/^[1-9a-z]+$/);
  const calls=[];
  const fetcher=async(target,headers)=>{
    calls.push({target,headers});
    return target.includes('tweet-result')?JSON.stringify(payload()):[
      '#EXTM3U','#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="separate",URI="audio.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=3,RESOLUTION=1280x720,AUDIO="separate"','720/video-only.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1280x720','https://external.test/720.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720','720/video.m3u8',
    ].join('\n');
  };
  const direct=await resolveMedia('',page,'720',fetcher,{format:'mp4',strictQuality:true});
  assert.equal(direct.url,url(720));assert.match(direct.title,/An X post/);
  const hls=await resolveMedia('',page,'720',fetcher,{format:'m3u8',strictQuality:true});
  assert.equal(hls.url,'https://video.twimg.com/amplify_video/123/pl/720/video.m3u8');
  assert.deepEqual(direct.headers,{Origin:'https://x.com',Referer:'https://x.com/'});
  assert.ok(calls.some(call=>call.target.startsWith('https://cdn.syndication.twimg.com/')));
  await assert.rejects(fetchXMedia(page,async()=>JSON.stringify({})),/Open the post on X/);
  await assert.rejects(resolveMedia('',page,'1080',fetcher,{format:'mp4',strictQuality:true}),/quality\/format is unavailable/);
});

test('X discovery keeps post metadata and excludes stale navigation and unrelated media',()=>{
  const discovery=createMediaDiscovery(),sender={tab:{id:10,url:page},url:page,frameId:0};
  discovery.report({videoInfos:[...extractXMedia(payload(),page),{videoUrl:'https://ads.test/a.mp4',format:'mp4'}]},sender);
  const found=discovery.snapshot(10,page);assert.equal(found.length,3);assert.match(found[0].title,/An X post/);
  assert.equal(found[0].pageUrl,`https://x.com/i/status/${id}/video/1`);
  assert.equal(discovery.snapshot(10,page+'/video/2').length,0);
  discovery.report({videoInfos:extractXMedia(payload(),page)},{...sender,tab:{id:10,url:page+'/video/2'}});
  assert.equal(discovery.snapshot(10,page+'/video/2').length,3,'a visible player keeps its own source identity even when the tab URL differs');
  const timeline='https://x.com/home';
  discovery.report({videoInfos:extractXMedia(payload(),page)},{...sender,tab:{id:10,url:timeline},url:timeline});
  assert.equal(discovery.snapshot(10,timeline).length,3,'timeline viewport reports must survive background discovery');
  discovery.report({videoInfos:[]},{...sender,tab:{id:10,url:timeline},url:timeline});
  assert.equal(discovery.snapshot(10,timeline).length,0,'scrolling away clears the previous viewport');
});

test('an expired X direct URL renews the same post and quality, verifies its partial bytes and finishes',async()=>{
  const bytes=new Map([['partial',Uint8Array.of(1,2)]]);let saved=false,refreshed;
  const storage={getDirectory:async()=>({getFileHandle:async name=>({
    getFile:async()=>new Blob([bytes.get(name) || new Uint8Array()]),
    createWritable:async()=>{let data=[...bytes.get(name)],position=0;return {seek:async n=>{position=n;},write:async b=>{for(const value of b)data[position++]=value;},close:async()=>bytes.set(name,Uint8Array.from(data)),abort:async()=>{}};}
  })})};
  const requests=[];
  const downloader=new DirectDownloader({storage,saveFile:async()=>{saved=true},
    resolveSource:async()=>resolveMedia('',page,'720',async()=>JSON.stringify(payload('renewed')),{format:'mp4',strictQuality:true}),
    onSourceRefreshed:async source=>{refreshed=source;},fetcher:async(target,{headers})=>{
      requests.push({target,range:headers.get('Range')});
      return target.includes('renewed')?new Response(Uint8Array.of(1,2,3,4),{status:206,headers:{'Content-Range':'bytes 0-3/4','Content-Length':'4'}}):new Response('',{status:403});
    }});
  globalThis.chrome={declarativeNetRequest:{updateSessionRules:async()=>{}}};
  await downloader.start({url:url(720),format:'mp4',opfsFileName:'partial',onError:error=>assert.fail(error)});
  assert.equal(saved,true);assert.equal(refreshed.url,url(720,'renewed'));
  assert.deepEqual([...bytes.get('partial')],[1,2,3,4]);assert.equal(requests[1].range,'bytes=0-');
});

test('the real queue renews an expired X MP4 without fetching the login page and records the saved video',async()=>{
  const bytes=new Map([['x-cache',Uint8Array.of(1,2)]]),requests=[],history=[];
  let tasks=[{id:'x-task',url:url(720),format:'mp4',quality:'720',pageUrl:page,fileName:'X post',title:'X post',status:'queued',createdAt:1,opfsCacheFileName:'x-cache'}],saved;
  const originalFetch=globalThis.fetch,originalChrome=globalThis.chrome;
  const previousStorage=Object.getOwnPropertyDescriptor(navigator,'storage');
  const listeners=new Set();
  const storage={getDirectory:async()=>({removeEntry:async name=>bytes.delete(name),getFileHandle:async name=>({
    getFile:async()=>new Blob([bytes.get(name) || new Uint8Array()]),
    createWritable:async()=>{let data=[...bytes.get(name)],position=0;return {seek:async n=>{position=n},write:async b=>{for(const value of b)data[position++]=value},close:async()=>bytes.set(name,Uint8Array.from(data)),abort:async()=>{}};}
  })})};
  Object.defineProperty(navigator,'storage',{configurable:true,value:storage});
  globalThis.chrome={runtime:{id:'x-queue',onMessage:{addListener(){}},sendMessage:async message=>{
    if(message.type==='OPFS_TO_BLOB_URL'){saved=[...bytes.get(message.filename)];return {ok:true,blobUrl:'blob:x-cache'};}
    return {};
  }},storage:{local:{get:async()=>({}),set:async()=>{}}},offscreen:{hasDocument:async()=>true},
  declarativeNetRequest:{updateSessionRules:async()=>{}},downloads:{onChanged:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)},
    download:(_,callback)=>callback(42),search:async()=>[{id:42,state:'complete'}]}};
  globalThis.fetch=async target=>{
    requests.push(target);
    if(target.includes('tweet-result'))return new Response(JSON.stringify(payload('renewed')));
    if(target.includes('renewed'))return new Response(Uint8Array.of(1,2,3,4),{status:206,headers:{'Content-Range':'bytes 0-3/4','Content-Length':'4'}});
    assert.equal(target,url(720),'the queue must not request an X HTML/login page to renew a video');
    return new Response('',{status:403});
  };
  try{
    const manager=installQueueManager({
      queueStorage:{get:async()=>({tasks:structuredClone(tasks)}),updateTask:async(id,patch)=>{tasks=tasks.map(task=>task.id===id?{...task,...patch}:task)},removeTask:async id=>{tasks=tasks.filter(task=>task.id!==id)}},
      historyStorage:{get:async()=>({records:[]}),addRecord:async(...args)=>history.push(args)},
      settingsStorage:{get:async()=>({maxConcurrentTasks:1}),subscribe(){}},registerBlob(){},bindBlob(){},clearBlob(){},formatFilename:name=>name,withSubdir:name=>name
    });
    await manager.ready;
    for(let i=0;i<100 && (!history.length || tasks.length);i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(tasks.length,0);assert.deepEqual(saved,[1,2,3,4]);
    assert.equal(history.length,1);assert.equal(history[0][1],url(720,'renewed'));assert.equal(history[0][3].downloadId,42);
    assert.ok(requests.some(target=>target.includes('tweet-result')));
  }finally{
    globalThis.fetch=originalFetch;globalThis.chrome=originalChrome;
    if(previousStorage)Object.defineProperty(navigator,'storage',previousStorage);else delete navigator.storage;
  }
});

test('extractXMedia reads unified_card, player_stream_url, media_results and >10k graphs without leaking quoted cards',()=>{
  const cardId='2050000000000000101',quotedCardId='2050000000000000102';
  const unifiedCard=JSON.stringify({
    type:'video_website',
    component_objects:{media_1:{type:'media',data:{id:'13_1'}}},
    media_entities:{
      '13_1':{
        type:'video',
        media_url_https:'https://pbs.twimg.com/amplify_video_thumb/131/img/card.jpg',
        video_info:{variants:[
          {url:'https://video.twimg.com/amplify_video/131/vid/avc1/1280x720/card.mp4'},
          {url:'https://attacker.test/card.mp4'}
        ]}
      }
    }
  });
  const quotedUnifiedCard=JSON.stringify({
    media_entities:{
      '13_2':{
        type:'video',
        video_info:{variants:[{url:'https://video.twimg.com/amplify_video/999/vid/avc1/1280x720/quoted.mp4'}]}
      }
    }
  });
  const noise=Array.from({length:12000},(_,i)=>({n:i}));
  const graph={
    noise,
    data:{
      result:{
        rest_id:cardId,
        legacy:{
          id_str:cardId,
          full_text:'Card video',
          entities:{media:[{type:'photo',media_url_https:'https://pbs.twimg.com/media/photo.jpg'}]},
          quoted_status_result:{result:{rest_id:quotedCardId,card:{legacy:{binding_values:[{key:'unified_card',value:{string_value:quotedUnifiedCard}}]}}}}
        },
        card:{legacy:{binding_values:[{key:'unified_card',value:{string_value:unifiedCard}}]}}
      }
    }
  };
  const found=extractXMedia(graph,`https://x.com/brand/status/${cardId}`);
  assert.equal(found.length,1);
  assert.equal(found[0].videoUrl,'https://video.twimg.com/amplify_video/131/vid/avc1/1280x720/card.mp4');
  assert.equal(found[0].quality,720);
  assert.equal(found[0].thumbnail,'https://pbs.twimg.com/amplify_video_thumb/131/img/card.jpg');

  const streamCard={
    rest_id:cardId,
    legacy:{id_str:cardId,full_text:'Player stream'},
    card:{binding_values:{
      player_stream_url:{string_value:'https://video.twimg.com/amplify_video/132/pl/master.m3u8'},
      player_image_large:{image_value:{url:'https://pbs.twimg.com/amplify_video_thumb/132/img/thumb.jpg'}}
    }}
  };
  const streamFound=extractXMedia(streamCard,`https://x.com/brand/status/${cardId}`);
  assert.equal(streamFound.length,1);
  assert.equal(streamFound[0].format,'m3u8');
  assert.equal(streamFound[0].thumbnail,'https://pbs.twimg.com/amplify_video_thumb/132/img/thumb.jpg');

  const wrappedMedia={
    rest_id:cardId,
    legacy:{id_str:cardId,full_text:'Wrapped',extended_entities:{media:[{media_results:{result:video('wrapped')}}]}}
  };
  assert.equal(extractXMedia(wrappedMedia,`https://x.com/brand/status/${cardId}`).length,3);
});

test('xMain accepts api.x.com/graphql URLs, XSSI prefixes, >10k nodes, >32 cached posts, and unified_card without leaking secrets',async()=>{
  const source=fs.readFileSync(new URL('../src/pages/xMain/index.js',import.meta.url),'utf8');
  const listeners=new Map();
  const dispatched=[];
  class FakeEvent{constructor(type){this.type=type;}}
  class FakeCustomEvent extends FakeEvent{constructor(type,init={}){super(type);this.detail=init.detail;}}
  const document={
    addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn);},
    dispatchEvent(event){dispatched.push(event);for(const fn of listeners.get(event.type)||[])fn(event);}
  };
  const location={hostname:'x.com',pathname:'/home',href:'https://x.com/home'};
  const cardId='2050000000000000500';
  const batchPosts=Array.from({length:40},(_,i)=>{
    const postId=String(2050000000000000200n+BigInt(i));
    return {rest_id:postId,legacy:{id_str:postId,full_text:`Post ${i}`,extended_entities:{media:[{
      type:'video',
      media_url_https:`https://pbs.twimg.com/ext_tw_video_thumb/${i}/img/p.jpg`,
      video_info:{variants:[{url:`https://video.twimg.com/amplify_video/${i}/vid/avc1/1280x720/v.mp4`}]}
    }]}}};
  });
  const cardPayload={
    cookie:'must-not-leak',
    noise:Array.from({length:12000},(_,i)=>({k:i})),
    cardTweet:{
      rest_id:cardId,
      legacy:{id_str:cardId,full_text:'Promo card'},
      card:{legacy:{binding_values:[{key:'unified_card',value:{string_value:JSON.stringify({
        media_entities:{'13_9':{type:'video',media_url_https:'https://pbs.twimg.com/amplify_video_thumb/9/img/c.jpg',
          video_info:{variants:[{url:'https://video.twimg.com/amplify_video/9/vid/avc1/1280x720/c.mp4'},{url:'https://evil.test/x.mp4'}]}}}
      })}}]}}
    },
    batchPosts
  };
  const windowObj={
    fetch:async()=>({ok:true,clone(){return {text:async()=>`for (;;);${JSON.stringify(cardPayload)}`};}})
  };
  class FakeXHR{
    constructor(){this._listeners={};this.status=200;this.responseType='';this.responseText='';}
    open(){}
    addEventListener(type,fn){if(!this._listeners[type])this._listeners[type]=[];this._listeners[type].push(fn);}
    send(){for(const fn of this._listeners.load||[])fn.call(this);}
  }
  const context=vm.createContext({
    location,document,window:windowObj,history:{pushState(){},replaceState(){}},
    URL,CustomEvent:FakeCustomEvent,Event:FakeEvent,XMLHttpRequest:FakeXHR,
    Map,Set,WeakSet,Object,Array,String,JSON,Reflect
  });
  vm.runInContext(source,context);

  // Trigger fetch using a URL object targeting api.x.com/graphql/...
  await windowObj.fetch(new URL('https://api.x.com/graphql/abc/HomeTimeline'));
  await new Promise(resolve=>setTimeout(resolve,10));

  // Request earliest cached post (id ...200) and unified_card post (...500) to confirm LRU > 32.
  const firstBatchId='2050000000000000200';
  document.dispatchEvent(new FakeCustomEvent('mediaflow:x:request',{detail:JSON.stringify({postIds:[firstBatchId,cardId]})}));
  const last=dispatched.filter(e=>e.type==='mediaflow:x:media').at(-1);
  assert.ok(last,'xMain must publish mediaflow:x:media');
  assert.equal(last.detail.includes('must-not-leak'),false);
  assert.equal(last.detail.includes('evil.test'),false);
  const parsed=JSON.parse(last.detail);
  assert.deepEqual(parsed.posts.map(p=>p.id_str),[firstBatchId,cardId]);
  assert.equal(parsed.posts[1].mediaDetails[0].video_info.variants[0].url,'https://video.twimg.com/amplify_video/9/vid/avc1/1280x720/c.mp4');

  // Verify XHR also accepts api.twitter.com/graphql/...
  const xhrId='2050000000000000900';
  const xhr=new FakeXHR();
  xhr.open('GET','https://api.twitter.com/graphql/xyz/TweetDetail');
  xhr.responseText=JSON.stringify({rest_id:xhrId,legacy:{id_str:xhrId,full_text:'XHR video',extended_entities:{media:[video('xhr')]}}});
  xhr.send();
  document.dispatchEvent(new FakeCustomEvent('mediaflow:x:request',{detail:JSON.stringify({postIds:[xhrId]})}));
  const xhrLast=JSON.parse(dispatched.filter(e=>e.type==='mediaflow:x:media').at(-1).detail);
  assert.equal(xhrLast.posts.length,1);
  assert.equal(xhrLast.posts[0].id_str,xhrId);
});

test('x-detection preserves variants on poster mismatch, matches #hash snapshots, and re-requests on menu load',async()=>{
  const prev={
    location:globalThis.location,document:globalThis.document,window:globalThis.window,
    chrome:globalThis.chrome,MutationObserver:globalThis.MutationObserver,
    CustomEvent:globalThis.CustomEvent,Event:globalThis.Event,matchMedia:globalThis.matchMedia,
    getComputedStyle:globalThis.getComputedStyle
  };
  const docListeners=new Map(),winListeners=new Map(),requests=[];
  const runtimeMessages=[];
  class FakeEvent{constructor(type){this.type=type;}}
  class FakeCustomEvent extends FakeEvent{constructor(type,init={}){super(type);this.detail=init.detail;}}
  const makeEl=tag=>{
    const classes=new Set();
    const el={
      tagName:tag.toUpperCase(),children:[],style:{getPropertyValue:()=>'',setProperty(){},removeProperty(){}},
      classList:{
        add:c=>classes.add(c),remove:c=>classes.delete(c),contains:c=>classes.has(c)
      },
      _classes:classes,
      get className(){return [...classes].join(' ');},
      set className(v){classes.clear();for(const c of String(v).split(/\s+/).filter(Boolean))classes.add(c);},
      attributes:new Map(),isConnected:true,parentElement:null,
      setAttribute(k,v){this.attributes.set(k,String(v));},
      getAttribute(k){return this.attributes.get(k) ?? null;},
      toggleAttribute(k,force){const has=this.attributes.has(k);const next=force==null?!has:Boolean(force);if(next)this.attributes.set(k,'');else this.attributes.delete(k);},
      append(...nodes){for(const n of nodes)if(n && typeof n==='object'){n.parentElement=this;this.children.push(n);}},
      replaceChildren(...nodes){this.children=[];this.append(...nodes);},
      insertBefore(n){this.append(n);},
      insertAdjacentHTML(){},
      remove(){},
      contains:node=>node===el,
      matches:sel=>sel.includes(':popover-open')?false:sel.split(',').some(s=>s.trim()===tag),
      querySelector:()=>null,
      querySelectorAll:()=>[],
      closest:()=>null,
      getBoundingClientRect:()=>({left:0,top:0,right:400,bottom:300,width:400,height:300}),
      addEventListener(type,fn){if(!this._ev)this._ev=new Map();if(!this._ev.has(type))this._ev.set(type,[]);this._ev.get(type).push(fn);},
      emit(type,ev){for(const fn of this._ev?.get(type)||[])fn(ev);}
    };
    return el;
  };
  const statusUrl=`https://x.com/example/status/${id}#t=12`;
  const host=makeEl('div');
  const videoEl=makeEl('video');
  videoEl.parentElement=host;
  videoEl.getAttribute=k=>k==='poster'?'https://pbs.twimg.com/media/avatar-mismatch.jpg':null;
  const article=makeEl('article');
  const link=makeEl('a');
  link.getAttribute=k=>k==='href'?`/example/status/${id}`:null;
  link.querySelector=sel=>sel==='time'?{}:null;
  link.closest=()=>article;
  videoEl.closest=sel=>sel==='[data-testid="videoPlayer"]'?host:sel.includes('article')?article:null;
  host.closest=sel=>sel.includes('article')?article:null;
  host.querySelector=sel=>sel==='video'?videoEl:null;
  article.querySelectorAll=sel=>sel==='a[href]'?[link]:sel.includes('videoPlayer')?[host]:[];
  article.querySelector=()=>null;
  const doc={
    title:'X test',
    documentElement:makeEl('html'),
    body:makeEl('body'),
    activeElement:null,
    createElement:makeEl,
    querySelectorAll:sel=>sel.includes('videoPlayer')?[host]:[],
    addEventListener(type,fn){if(!docListeners.has(type))docListeners.set(type,[]);docListeners.get(type).push(fn);},
    dispatchEvent(event){
      if(event.type==='mediaflow:x:request')requests.push(JSON.parse(event.detail));
      for(const fn of docListeners.get(event.type)||[])fn(event);
    }
  };
  globalThis.location={href:statusUrl,hostname:'x.com',pathname:`/example/status/${id}`};
  globalThis.document=doc;
  const computed=()=>({position:'relative',display:'block',visibility:'visible',opacity:'1',overflow:'visible',overflowX:'visible',overflowY:'visible'});
  globalThis.window={
    innerWidth:1280,innerHeight:800,
    getComputedStyle:computed,
    addEventListener(type,fn){if(!winListeners.has(type))winListeners.set(type,[]);winListeners.get(type).push(fn);}
  };
  globalThis.CustomEvent=FakeCustomEvent;
  globalThis.Event=FakeEvent;
  globalThis.matchMedia=()=>({matches:true});
  globalThis.getComputedStyle=computed;
  globalThis.MutationObserver=class{observe(){}disconnect(){}};
  globalThis.chrome={
    runtime:{
      id:'x-det-test',
      onMessage:{addListener(){}},
      sendMessage:async message=>{
        runtimeMessages.push(message);
        if(message.type==='media-detection-snapshot'){
          return {
            pageUrl:`https://x.com/example/status/${id}`,
            videoInfos:[{videoUrl:url(720,'hashsnap'),format:'mp4',quality:720}]
          };
        }
        return {ok:false};
      }
    },
    storage:{local:{get:async()=>({})},onChanged:{addListener(){}}}
  };
  try{
    const controller=installXDetection(()=>{});
    await new Promise(resolve=>setTimeout(resolve,10));
    // #hash snapshot must be accepted and produce video variants.
    const hashSnap=controller.snapshot();
    assert.equal(hashSnap.videoInfos.length,1);
    assert.equal(hashSnap.videoInfos[0].videoUrl,url(720,'hashsnap'));

    // Observed tweet whose thumbnail does NOT match entry.poster must NOT be wiped to [].
    doc.dispatchEvent(new FakeCustomEvent('mediaflow:x:media',{detail:JSON.stringify({posts:[payload('keepme')]})}));
    const kept=controller.snapshot();
    assert.equal(kept.videoInfos.length,3);
    assert.ok(kept.videoInfos.every(v=>v.videoUrl.includes('keepme') || v.videoUrl.endsWith('.m3u8')));

    // Verify visibleXPlayers ignores malformed href and prefers video thumb img over generic img.
    const badLink={getAttribute:()=>'http://[invalid',querySelector:()=>null,closest:()=>cardOwner};
    const goodLink={getAttribute:()=>`/example/status/${id}`,querySelector:()=>({}),closest:()=>cardOwner};
    const thumbImg={getAttribute:()=>'https://pbs.twimg.com/amplify_video_thumb/77/img/real.jpg'};
    const logoImg={getAttribute:()=>'https://pbs.twimg.com/profile_images/logo.png'};
    const cardOwner={
      querySelectorAll:sel=>sel==='a[href]'?[badLink,goodLink]:sel.includes('videoPlayer')?[cardPlayer]:[],
      querySelector:()=>null
    };
    const cardPlayer={
      closest:sel=>sel==='[data-testid="videoPlayer"]'?cardPlayer:sel.includes('article')?cardOwner:null,
      matches:()=>false,
      querySelector:sel=>sel==='video'?null:sel.includes('amplify_video_thumb')?thumbImg:sel==='img'?logoImg:null,
      getBoundingClientRect:()=>({left:0,top:0,right:400,bottom:300,width:400,height:300})
    };
    const collected=visibleXPlayers({querySelectorAll:()=>[cardPlayer]},'https://x.com/home',{innerWidth:1280,innerHeight:800,getComputedStyle:computed});
    assert.equal(collected.length,1);
    assert.equal(collected[0].poster,'https://pbs.twimg.com/amplify_video_thumb/77/img/real.jpg');
    assert.ok(requests.length>=2,'refresh and loadEntry both dispatch mediaflow:x:request');
    assert.ok(runtimeMessages.filter(m=>m.type==='media-detection-snapshot').length>=2,'initial check and loadEntry query media-detection-snapshot');
    await new Promise(resolve=>setTimeout(resolve,150));
  }finally{
    for(const [k,v] of Object.entries(prev)){if(v===undefined)delete globalThis[k];else globalThis[k]=v;}
  }
});
