import {extractMedia,mediaFormat,mediaHeight} from './media-extraction.js';
import {mediaHeaders} from './media-headers.js';
import {getVideoMetadata} from './video-details.js';
import {collectMediaSources} from './media-resolver.js';
import {fetchPlayerText} from './player-download-button.js';
import {expandHlsChoices,isMasterHlsPlaylist} from './hls-playlist.js';
import {xDetector} from './x-detection.js';
import {missavDetector} from './missav-detection.js';
import {socialDetector} from './social-detection.js';
import {genericPlayerDetector,extractRelevantDocumentMarkup} from './generic-player-detection.js';
export {extractRelevantDocumentMarkup};
import {notifyIfContextInvalid} from './extension-context.js';
import {is91PornPage,is91PornWatchPage,find91PornPlayer} from './porn91-media.js';

const videoResource=/\.(?:m3u8|mp4|webm)(?:[?#]|$)/i;
const MAX_OBSERVED_RESOURCES=64;

export function createDetector({id,matches,collect,install}) {
  if(typeof id!=='string' || !id.trim())throw TypeError('Detector id must be a non-empty string');
  if(typeof matches!=='function')throw TypeError(`Detector "${id}" must define matches(url)`);
  if(typeof collect!=='function')throw TypeError(`Detector "${id}" must define collect(doc)`);
  const detector={
    id:id.trim(),
    matches(url=globalThis.location?.href || ''){
      try{return Boolean(matches(url));}catch{return false;}
    },
    collect(doc=globalThis.document,url=globalThis.location?.href || '',context){
      return collect(doc,url,context);
    }
  };
  if(typeof install==='function')detector.install=install;
  return Object.freeze(detector);
}

export function runDetectors(detectors=SITE_DETECTORS,{doc=globalThis.document,url=globalThis.location?.href || '',context,firstOnly=false}={}) {
  const results=[];
  for(const detector of detectors){
    if(!detector?.matches?.(url))continue;
    results.push({id:detector.id,detector,items:detector.collect(doc,url,context)});
    if(firstOnly)break;
  }
  return results;
}

export function detectDocumentMedia(doc=document,baseUrl=location.href,timing=performance,extraResources=null) {
  const found=new Map();
  const add=(value,quality=0,type='',headers,audioUrl='')=>{
    try{
      const url=new URL(value,baseUrl);
      if(!/^https?:$/.test(url.protocol))return;
      const video={
        videoUrl:url.href,
        quality:mediaHeight(quality) || 'Auto',
        format:mediaFormat(url.href,type),
        headers:mediaHeaders(headers,baseUrl),
        ...(audioUrl ? {audioUrl} : {})
      };
      const old=found.get(url.href);
      if(!old || old.quality==='Auto'){
        found.set(url.href,old ? {...old,...video,audioUrl:video.audioUrl || old.audioUrl} : video);
      }else if(audioUrl && !old.audioUrl){
        found.set(url.href,{...old,audioUrl});
      }
    }catch{}
  };
  if(is91PornPage(baseUrl)){
    const player=is91PornWatchPage(baseUrl) ? find91PornPlayer(doc) : null;
    if(player){
      if(player.currentSrc || player.getAttribute('src'))add(player.currentSrc || player.getAttribute('src'),player.videoHeight,player.getAttribute('type'));
      for(const source of player.querySelectorAll('source[src]'))add(source.getAttribute('src'),source.getAttribute('size') || source.getAttribute('label'),source.getAttribute('type'));
    }
    return {pageUrl:baseUrl,...getVideoMetadata(doc,baseUrl),videoInfos:[...found.values()]};
  }
  for(const video of doc.querySelectorAll('video'))if(video.currentSrc || video.getAttribute('src'))add(video.currentSrc || video.getAttribute('src'),video.videoHeight,video.getAttribute('type'));
  for(const definition of extractMedia(extractRelevantDocumentMarkup(doc)).definitions)if(!definition.isMetadata)add(definition.videoUrl,definition.quality,definition.format,definition.headers,definition.audioUrl);
  for(const entry of timing?.getEntriesByType?.('resource') || []){
    if(videoResource.test(entry.name))add(entry.name,entry.name.match(/(?:[/_.-])(\d{3,4})p?(?:[/_.-])/)?.[1]);
  }
  if(extraResources){
    for(const item of extraResources){
      if(typeof item==='string'){
        if(videoResource.test(item))add(item,item.match(/(?:[/_.-])(\d{3,4})p?(?:[/_.-])/)?.[1]);
      }else if(item?.videoUrl){
        add(item.videoUrl,item.quality,item.format,item.headers,item.audioUrl);
      }
    }
  }
  return {pageUrl:baseUrl,...getVideoMetadata(doc,baseUrl),videoInfos:[...found.values()].slice(-64)};
}

export const documentDetector=createDetector({
  id:'document',
  matches:url=>{try{return /^https?:$/.test(new URL(url).protocol);}catch{return false;}},
  collect:(doc,url,context)=>detectDocumentMedia(doc,url,context?.timing)
});

export const SITE_DETECTORS=Object.freeze([
  createDetector(xDetector),
  createDetector(missavDetector),
  createDetector(socialDetector)
]);

export const DETECTORS=Object.freeze([
  ...SITE_DETECTORS,
  createDetector(genericPlayerDetector),
  documentDetector
]);

export function installMediaDetection() {
  let timer,last='',currentPage=location.href,siteDetection,genericPlayers;
  const observedResources=new Set();
  let resolvedPage={pageUrl:'',items:[],expandedUrls:new Set()},resolvingPage='';
  const rememberResource=name=>{
    if(!name || !videoResource.test(name))return false;
    if(observedResources.has(name))return false;
    observedResources.add(name);
    while(observedResources.size>MAX_OBSERVED_RESOURCES)observedResources.delete(observedResources.values().next().value);
    return true;
  };
  const extraForPage=pageUrl=>{
    const resolvedItems=resolvedPage.pageUrl===pageUrl ? resolvedPage.items : [];
    return [...observedResources,...resolvedItems];
  };
  const snapshot=()=>{
    if(siteDetection)return siteDetection.snapshot();
    const result=detectDocumentMedia(document,location.href,performance,extraForPage(location.href));
    if(resolvedPage.pageUrl===location.href && resolvedPage.expandedUrls?.size){
      result.videoInfos=result.videoInfos.filter(item=>!resolvedPage.expandedUrls.has(item.videoUrl));
    }
    return result;
  };
  const resolvePageMedia=async(pageUrl,force=false)=>{
    if(typeof document==='undefined' || typeof location==='undefined' || typeof window==='undefined')return;
    if(siteDetection || window.top!==window || is91PornPage(pageUrl))return;
    if(!force && (resolvedPage.pageUrl===pageUrl || resolvingPage===pageUrl))return;
    resolvingPage=pageUrl;
    try{
      const html=extractRelevantDocumentMarkup(document);
      const {definitions=[]}=await collectMediaSources(html,pageUrl,fetchPlayerText);
      if(location.href!==pageUrl)return;
      let networkItems=[];
      try{
        const send=globalThis.chrome?.runtime?.sendMessage;
        if(typeof send==='function'){
          let timerId;
          const snap=await Promise.race([
            Promise.resolve().then(()=>send({type:'media-detection-snapshot'})),
            new Promise(resolve=>{timerId=setTimeout(resolve,1500);})
          ]);
          clearTimeout(timerId);
          if(snap && Array.isArray(snap.videoInfos) && (!snap.pageUrl || snap.pageUrl.split('#')[0]===pageUrl.split('#')[0])){
            networkItems=snap.videoInfos;
          }
        }
      }catch{}
      if(location.href!==pageUrl)return;
      const candidateMap=new Map();
      const addCandidate=item=>{
        if(!item)return;
        const rawUrl=typeof item==='string' ? item : item.videoUrl;
        if(!rawUrl || !/^https?:/i.test(rawUrl))return;
        try{
          const url=new URL(rawUrl,pageUrl).href;
          const format=mediaFormat(url,typeof item==='string' ? '' : item.format);
          const quality=mediaHeight(typeof item==='string' ? url.match(/(?:[/_.-])(\d{3,4})p?(?:[/_.-])/)?.[1] : item.quality) || 'Auto';
          const headers=mediaHeaders(typeof item==='string' ? undefined : item.headers,pageUrl);
          const audioUrl=typeof item==='string' ? '' : (item.audioUrl || '');
          const old=candidateMap.get(url);
          if(!old){
            candidateMap.set(url,{videoUrl:url,quality,format,headers,...(audioUrl ? {audioUrl} : {})});
          }else{
            candidateMap.set(url,{
              ...old,
              quality:old.quality==='Auto' ? quality : old.quality,
              headers:{...headers,...old.headers},
              ...(old.audioUrl || audioUrl ? {audioUrl:old.audioUrl || audioUrl} : {})
            });
          }
        }catch{}
      };
      for(const item of definitions)addCandidate(item);
      for(const item of observedResources)addCandidate(item);
      for(const item of networkItems)addCandidate(item);
      const expanded=[];
      const hlsCandidates=[...candidateMap.values()]
        .filter(item=>item.format==='m3u8')
        .sort((a,b)=>Number(isMasterHlsPlaylist(b))-Number(isMasterHlsPlaylist(a)))
        .slice(0,8);
      const expandedUrls=new Set();
      const coveredUrls=new Set();
      for(const item of hlsCandidates){
        if(coveredUrls.has(item.videoUrl))continue;
        try{
          const choices=await expandHlsChoices(
            {...item,format:'m3u8',headers:mediaHeaders(item.headers,pageUrl)},
            fetchPlayerText
          );
          if(location.href!==pageUrl)return;
          if(choices.length && (choices.length>1 || choices[0].videoUrl!==item.videoUrl || choices[0].audioUrl)){
            expandedUrls.add(item.videoUrl);
            for(const choice of choices){
              coveredUrls.add(choice.videoUrl);
              expanded.push({
                videoUrl:choice.videoUrl,
                quality:choice.quality || item.quality || 'Auto',
                format:'m3u8',
                headers:mediaHeaders(item.headers,pageUrl),
                ...(choice.audioUrl ? {audioUrl:choice.audioUrl} : {})
              });
            }
          }
        }catch{}
      }
      const items=[
        ...[...candidateMap.values()].filter(item=>item?.videoUrl && !expandedUrls.has(item.videoUrl) && !coveredUrls.has(item.videoUrl)),
        ...expanded
      ];
      if(location.href!==pageUrl)return;
      resolvedPage={pageUrl,items,expandedUrls};
      if(items.length)schedule();
    }catch{}finally{
      if(resolvingPage===pageUrl)resolvingPage='';
    }
  };
  const report=()=>{
    clearTimeout(timer);
    timer=null;
    if(typeof document==='undefined' || typeof location==='undefined')return;
    if(location.href!==currentPage){
      currentPage=location.href;
      last='';
      observedResources.clear();
      resolvedPage={pageUrl:'',items:[],expandedUrls:new Set()};
    }
    const result=snapshot(),key=JSON.stringify([currentPage,result.videoInfos,result.detectionError,result.detectionStatus,result.pageTitle,result.thumbnail,result.thumbnails]);
    if(key===last)return;last=key;
    genericPlayers?.update(result);
    try{Promise.resolve(chrome.runtime.sendMessage({type:'media-detection-report',...result})).catch(notifyIfContextInvalid);}
    catch(error){notifyIfContextInvalid(error);}
    if(!siteDetection && window.top===window && document.readyState!=='loading'){
      resolvePageMedia(currentPage);
    }
  };
  const schedule=()=>{if(siteDetection){if(!timer)timer=setTimeout(report,150);}else{clearTimeout(timer);timer=setTimeout(report,250);}};
  const matchedSite=SITE_DETECTORS.find(detector=>detector.matches(currentPage));
  siteDetection=matchedSite?.install?.(schedule) || null;
  if(!siteDetection && genericPlayerDetector.matches(currentPage))genericPlayers=genericPlayerDetector.install();
  chrome.runtime.onMessage.addListener((message,sender,respond)=>{
    if(sender.id && sender.id!==chrome.runtime.id)return false;
    if(message.command==='get_generic_video_info' && window.top===window){
      if(siteDetection && message.refresh)siteDetection.refresh(true);
      else if(!siteDetection && message.refresh)resolvePageMedia(location.href,true);
      respond(snapshot());return false;
    }
    return false;
  });
  document.addEventListener('loadedmetadata',schedule,true);
  document.addEventListener('play',schedule,true);
  window.addEventListener('popstate',schedule);
  if(!siteDetection && typeof PerformanceObserver!=='undefined'){
    const observer=new PerformanceObserver(list=>{
      let added=false;
      for(const entry of list.getEntries()){
        if(rememberResource(entry.name))added=true;
      }
      if(added)schedule();
    });
    try{observer.observe({type:'resource',buffered:true});}catch{}
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',schedule,{once:true});else schedule();
}
