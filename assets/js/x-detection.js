import {isXPage,xPost,xMediaUrl,extractXMedia,fetchXMedia,expandXPlaylist} from './x-media.js';
import {visibleXPlayers,sameXThumbnail} from './x-viewport.js';
import {createPlayerDownloadButtons,fetchPlayerText} from './player-download-button.js';
import {affectsPage} from './extension-mutations.js';

export function installXDetection(onUpdate) {
  if(!xDetector.matches(location.href))return null;
  let observed={},networkSnapshot=null,snapshotFetch=null,timer,lastRequest='',lastPageUrl=location.href;
  const publicCache=new Map(),pending=new Map(),watched=new Set();
  const stripHash=url=>String(url || '').split('#')[0];
  const samePageUrl=(a,b)=>stripHash(a)===stripHash(b);
  const key=entry=>entry.postId+':'+entry.index;
  async function queryDetectionSnapshot(targetUrl,{force=false}={}) {
    const send=globalThis.chrome?.runtime?.sendMessage;
    if(typeof send!=='function' || !isXPage(targetUrl))return null;
    if(snapshotFetch && !force)return snapshotFetch;
    const job=(async()=>{
      let timeout;
      try{
        const result=await Promise.race([
          Promise.resolve().then(()=>send({type:'media-detection-snapshot',pageUrl:targetUrl})),
          new Promise(resolve=>{timeout=setTimeout(resolve,2000);})
        ]);
        if(!samePageUrl(location.href,targetUrl))return null;
        if(result && Array.isArray(result.videoInfos) && (!result.pageUrl || samePageUrl(result.pageUrl,targetUrl))){
          networkSnapshot={pageUrl:targetUrl,videoInfos:result.videoInfos};
          schedule();
          return result.videoInfos;
        }
      }catch{}finally{
        clearTimeout(timeout);
        if(snapshotFetch===job)snapshotFetch=null;
      }
      return null;
    })();
    snapshotFetch=job;
    return job;
  }
  function networkVariants(entry){
    if(!networkSnapshot || !samePageUrl(networkSnapshot.pageUrl,location.href))return [];
    const activePost=xPost(location.href);
    const entryPost=xPost(entry.pageUrl);
    if(!activePost || !entryPost || activePost.id!==entryPost.id)return [];
    const out=[];
    for(const stream of networkSnapshot.videoInfos || []){
      const valid=xMediaUrl(stream?.videoUrl);
      if(!valid)continue;
      const dimensions=new URL(valid).pathname.match(/\/(\d{2,5})x(\d{2,5})\//);
      out.push({
        videoUrl:valid,
        ...(stream.audioUrl?{audioUrl:stream.audioUrl}:{}),
        quality:stream.quality && stream.quality!=='Auto'?stream.quality:(dimensions?Math.min(Number(dimensions[1]),Number(dimensions[2])):'Auto'),
        format:/\.m3u8(?:[?#]|$)/i.test(valid)?'m3u8':'mp4',
        site:'x',
        pageUrl:entry.pageUrl,
        title:`X ${entry.postId} - ${entry.title || 'Video'}`,
        thumbnail:entry.poster || '',
        thumbnails:entry.poster?[entry.poster]:[],
        headers:stream.headers || {Origin:'https://x.com',Referer:'https://x.com/'}
      });
    }
    return out;
  }
  function variants(entry){
    let videos=extractXMedia(observed,entry.pageUrl);
    // A virtualized card may show just one of a post's multiple videos. Match
    // its poster to the API media before relying on the DOM order.
    if(entry.poster && videos.length && !videos.some(video=>sameXThumbnail(entry.poster,video.thumbnail))){
      for(let index=1;index<=4;index++){
        const candidate=extractXMedia(observed,`https://x.com/i/status/${entry.postId}/video/${index}`);
        if(candidate.some(video=>sameXThumbnail(entry.poster,video.thumbnail))){videos=candidate;break;}
      }
    }
    if(!videos.length)videos=publicCache.get(key(entry)) || [];
    if(!videos.length)videos=networkVariants(entry);
    if(!videos.length && entry.direct){
      const dimensions=new URL(entry.direct).pathname.match(/\/(\d{2,5})x(\d{2,5})\//);
      videos=[{videoUrl:entry.direct,quality:dimensions?Math.min(Number(dimensions[1]),Number(dimensions[2])):'Auto',
        format:/\.m3u8(?:[?#]|$)/i.test(entry.direct)?'m3u8':'mp4',site:'x',pageUrl:entry.pageUrl,
        title:`X ${entry.postId} - ${entry.title || 'Video'}`,thumbnail:entry.poster,thumbnails:entry.poster?[entry.poster]:[],
        headers:{Origin:'https://x.com',Referer:'https://x.com/'}}];
    }
    return videos;
  }
  function snapshot(){
    const videos=new Map();
    for(const entry of xDetector.collect())for(const video of variants(entry))videos.set(video.pageUrl+'|'+video.videoUrl,video);
    const videoInfos=[...videos.values()].slice(0,64);
    return {site:'x',viewport:true,pageUrl:location.href,pageTitle:videoInfos[0]?.title || document.title,
      thumbnail:videoInfos[0]?.thumbnail || '',thumbnails:videoInfos[0]?.thumbnails || [],videoInfos};
  }
  function schedule(){if(!timer)timer=setTimeout(()=>{timer=null;refresh();},100);}
  const intersection=typeof IntersectionObserver!=='undefined'?new IntersectionObserver(schedule,{threshold:[0,0.01,0.25,0.5,1]}):null;
  const buttons=createPlayerDownloadButtons({variants,loadEntry,visiblePlayers:()=>xDetector.collect(),pageScoped:true,
    expandPlaylist:video=>expandXPlaylist(video,fetchPlayerText)});
  function loadEntry(entry){
    const cacheKey=key(entry);
    if(pending.has(cacheKey))return pending.get(cacheKey);
    if(typeof document?.dispatchEvent==='function' && typeof CustomEvent==='function'){
      document.dispatchEvent(new CustomEvent('mediaflow:x:request',{detail:JSON.stringify({postIds:[entry.postId].filter(Boolean)})}));
    }
    const job=Promise.resolve().then(async()=>{
      try{
        const videos=await fetchXMedia(entry.pageUrl,fetchPlayerText);
        publicCache.set(cacheKey,videos);
      }catch{publicCache.set(cacheKey,[]);}
      if(xPost(location.href))await queryDetectionSnapshot(location.href,{force:true});
    }).finally(()=>{
      while(publicCache.size>32)publicCache.delete(publicCache.keys().next().value);
      pending.delete(cacheKey);onUpdate();schedule();
    });
    pending.set(cacheKey,job);return job;
  }
  function refresh(force=false){
    if(!samePageUrl(location.href,lastPageUrl)){lastPageUrl=location.href;networkSnapshot=null;if(xPost(lastPageUrl))queryDetectionSnapshot(lastPageUrl,{force:true});}
    const entries=xDetector.collect(),elements=new Set(entries.map(entry=>entry.element));
    for(const element of watched)if(!elements.has(element)){intersection?.unobserve(element);watched.delete(element);}
    for(const element of elements)if(!watched.has(element)){watched.add(element);intersection?.observe(element);}
    const postIds=[...new Set(entries.map(entry=>entry.postId))];
    const request=JSON.stringify([location.href,postIds]);
    if(force || request!==lastRequest){lastRequest=request;document.dispatchEvent(new CustomEvent('mediaflow:x:request',{detail:JSON.stringify({postIds})}));}
    buttons.sync(entries);
    onUpdate();
    const work=[];
    for(const entry of entries){
      const cacheKey=key(entry);
      if(variants(entry).length || !force && publicCache.has(cacheKey))continue;
      if(pending.has(cacheKey)){work.push(pending.get(cacheKey));continue;}
      if(pending.size>=2)continue;
      work.push(loadEntry(entry));
    }
    return Promise.all(work);
  }
  document.addEventListener('mediaflow:x:media',event=>{
    if(typeof event.detail!=='string' || event.detail.length>512*1024)return;
    try{observed=JSON.parse(event.detail);buttons.sync(xDetector.collect());onUpdate();}catch{}
  });
  document.addEventListener('mediaflow:x:navigate',()=>{networkSnapshot=null;schedule();});
  for(const type of ['play','pause','loadedmetadata','fullscreenchange'])document.addEventListener(type,schedule,true);
  window.addEventListener('popstate',()=>{networkSnapshot=null;schedule();});
  window.addEventListener('scroll',schedule,{passive:true,capture:true});
  window.addEventListener('resize',schedule,{passive:true});
  globalThis.chrome?.runtime?.onMessage?.addListener?.((message,sender)=>{
    if(sender?.id && globalThis.chrome?.runtime?.id && sender.id!==globalThis.chrome.runtime.id)return false;
    if(message?.type==='media-detection-updated' && xPost(location.href)){
      queryDetectionSnapshot(location.href,{force:true});
    }
    return false;
  });
  const mutations=new MutationObserver(changes=>{if(changes.some(affectsPage))schedule();});
  mutations.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['src','poster','href','style','class','hidden']});
  if(xPost(location.href))queryDetectionSnapshot(location.href);
  refresh();
  return {snapshot,refresh};
}

export const xDetector = Object.freeze({
  id: 'x',
  matches: isXPage,
  collect: (doc = globalThis.document, url = globalThis.location?.href || '', context) =>
    visibleXPlayers(doc, url, context?.view ?? (context?.innerWidth != null ? context : globalThis.window)),
  install: installXDetection
});
