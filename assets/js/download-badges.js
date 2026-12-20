import {videoKey,recognizedVideoPage} from './video-details.js';
import {xPost,isXPage} from './x-media.js';
import {isSocialPage,socialPost} from './social-media.js';
import {cardOwner} from './profile-scanner.js';
import {icon} from './icons.js';
import {visibleXPlayers} from './x-viewport.js';
import {visibleSocialPlayers} from './social-viewport.js';
import {affectsPage} from './extension-mutations.js';

const MAX_CHECKED_URLS=5000;
const MAX_VISITED_KEYS=25000;
const PLAYER_CONTAINER_SELECTOR='.mgp_player,.mhp1138_player,.video-element-wrapper-js,[id^="playerDiv"],#player,.fp-player,.fluid_video_wrapper,#kt_player,.jwplayer,.video-js,.plyr,#player-container,#video-player-bg,.artplayer-app,.dplayer,.clappr-player,.shaka-video-container,.hls-player,media-controller,[data-player]';

function isPlayerOwner(owner){
  if(!owner)return false;
  if(owner.matches?.(PLAYER_CONTAINER_SELECTOR))return true;
  const live=owner.querySelector?.('video[controls],iframe.player__frame,iframe[src*="javplayer.cc/e/"]');
  if(!live)return false;
  const width=owner.getBoundingClientRect?.().width || 0;
  return width>=280 || Boolean(owner.closest?.(PLAYER_CONTAINER_SELECTOR));
}

function addBounded(set,value,limit){
  if(!value || set.has(value))return false;
  set.add(value);
  while(set.size>limit)set.delete(set.values().next().value);
  return true;
}

function buildVisitedSet(keys){
  const set=new Set();
  if(!Array.isArray(keys))return set;
  const start=keys.length>MAX_VISITED_KEYS ? keys.length-MAX_VISITED_KEYS : 0;
  for(let i=start;i<keys.length;i++){
    const key=keys[i];
    if(key)addBounded(set,key,MAX_VISITED_KEYS);
  }
  return set;
}

export {recognizedVideoPage};
export async function installDownloadBadges(){
  if(window.top!==window || window.__mediaflowDownloadBadges)return;
  window.__mediaflowDownloadBadges=true;
  if(document.readyState==='loading')await new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true}));
  const initial=await chrome.storage.local.get(['m3u8DownloadHistory','mediaflowVisitedVideos']);
  let timer;
  let visitedKeys=buildVisitedSet(initial.mediaflowVisitedVideos?.keys);
  let pageKeys=new Set(),streamUrls=new Set();
  const checkedUrls=new Set();
  const indexHistory=records=>{
    const nextPages=new Set(),nextStreams=new Set();
    if(Array.isArray(records)){
      for(const record of records){
        if(!record)continue;
        if(record.pageUrl){
          const key=videoKey(record.pageUrl);
          if(key)nextPages.add(key);
        }
        if(record.url)nextStreams.add(record.url);
      }
    }
    pageKeys=nextPages;
    streamUrls=nextStreams;
  };
  indexHistory(initial.m3u8DownloadHistory?.records);
  let owners=new Map();
  const style=document.createElement('style');style.id='mediaflow-download-status-style';
  style.textContent=`.mediaflow-status-owner{position:relative!important}.mediaflow-download-status{all:initial!important;box-sizing:border-box!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;position:absolute!important;bottom:8px!important;left:8px!important;top:auto!important;z-index:998!important;width:22px!important;height:22px!important;padding:0!important;border-radius:6px!important;background:rgba(12,12,15,0.88)!important;border:1px solid rgba(255,255,255,0.18)!important;color:#e4e4e7!important;font:500 10px/1 Inter,-apple-system,BlinkMacSystemFont,'Segoe UI Variable','Segoe UI',system-ui,sans-serif!important;-webkit-font-smoothing:antialiased!important;backdrop-filter:blur(8px)!important;-webkit-backdrop-filter:blur(8px)!important;pointer-events:none!important;box-shadow:0 2px 8px rgba(0,0,0,0.36)!important}.mediaflow-download-status[data-placement="player"]{top:10px!important;left:10px!important;bottom:auto!important;pointer-events:none!important}.mediaflow-download-status[data-placement="story-player"]{top:54px!important;left:12px!important;bottom:auto!important;pointer-events:none!important}.mediaflow-download-status[data-status="visited"]{color:#e4e4e7!important;border-color:rgba(255,255,255,0.20)!important;background:rgba(12,12,15,0.86)!important}.mediaflow-download-status[data-downloaded=true],.mediaflow-download-status[data-status="downloaded"]{color:#34d399!important;border-color:rgba(52,211,153,0.38)!important;background:rgba(12,12,15,0.92)!important}.mediaflow-download-status .mf-icon{width:13px!important;height:13px!important;flex-shrink:0!important}@media(prefers-reduced-transparency:reduce){.mediaflow-download-status{background:#0f0f12!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}}@media(prefers-contrast:more){.mediaflow-download-status{border-color:#ffffff!important;background:#09090b!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}.mediaflow-download-status[data-downloaded=true],.mediaflow-download-status[data-status="downloaded"]{border-color:#34d399!important}}`;
  document.documentElement.append(style);
  const sendVisitedCheck=urls=>new Promise(resolve=>{
    try{
      let settled=false;
      const done=value=>{if(!settled){settled=true;resolve(value);}};
      const maybePromise=chrome.runtime.sendMessage({type:'check-visited-videos',urls},response=>{
        if(chrome.runtime?.lastError)done(null);
        else done(response);
      });
      if(maybePromise && typeof maybePromise.then==='function')maybePromise.then(done,()=>done(null));
    }catch{resolve(null);}
  });
  const queryVisitedUrls=urls=>{
    const fresh=[];
    for(const url of urls){
      if(!url || !/^https?:\/\//i.test(url) || checkedUrls.has(url))continue;
      addBounded(checkedUrls,url,MAX_CHECKED_URLS);
      fresh.push(url);
    }
    if(!fresh.length || typeof chrome?.runtime?.sendMessage!=='function')return;
    sendVisitedCheck(fresh).then(response=>{
      const keys=response?.visitedKeys;
      if(!Array.isArray(keys) || !keys.length)return;
      let changed=false;
      for(const key of keys)if(addBounded(visitedKeys,key,MAX_VISITED_KEYS))changed=true;
      if(changed)schedule();
    }).catch(()=>{});
  };
  const refresh=()=>{
    clearTimeout(timer);const targets=new Map();
    for(const player of isXPage(location.href)?visibleXPlayers():[]){
      const owner=player.element.matches('video')?player.element.parentElement:player.element;
      if(owner)targets.set(owner,{pageUrl:player.pageUrl,key:videoKey(player.pageUrl),placement:'player'});
    }
    for(const player of isSocialPage(location.href)?visibleSocialPlayers():[]){
      const owner=player.overlayHost || (player.element.matches('video,img')?player.element.parentElement:player.element);
      const placement=player.pillOffset?.top>=40 ? 'story-player' : 'player';
      if(owner)targets.set(owner,{pageUrl:player.pageUrl,key:videoKey(player.pageUrl),placement});
    }
    const cards=new Map();
    for(const link of document.querySelectorAll('a[href]')){
      const url=link.href;if(!recognizedVideoPage(url))continue;
      if(xPost(url) || socialPost(url))continue;
      // A thumbnail and its title can have different nested data-video-id
      // attributes. Prefer their shared visual card over those inner nodes.
      const card=link.closest('.videoBox,.pcVideoListItem,.thumb-block,.thumb-list__item,.videoUList > li,.video-card,.video-item') || cardOwner(link);
      const visual=card && (card.matches('.thumbnail,li.videoBox,.pcVideoListItem,.thumb-block,.thumb-list__item,[data-video-id],.video-card,.video-item') || card.querySelector('img,video'));
      if(visual && !cards.has(card)){
        const preview=card.querySelector('img,video');
        const previewOwner=preview?.parentElement?.matches('picture')?preview.parentElement.parentElement:preview?.parentElement;
        const owner=card.matches('.thumbnail')?card:card.querySelector('.thumbnail') || previewOwner || card;
        cards.set(card,{owner,pageUrl:url,key:videoKey(url)});
      }
    }
    // Some layouts nest multiple recognized card types for the same video.
    // Keep the innermost card in that case, but never merge separate cards
    // merely because they happen to link to the same video.
    const byVideo=new Map();
    for(const [card,video]of cards){if(!byVideo.has(video.key))byVideo.set(video.key,[]);byVideo.get(video.key).push({card,...video});}
    for(const group of byVideo.values())for(const entry of group){
      if(group.some(other=>other.card!==entry.card && entry.card.contains(other.card)))continue;
      const {owner,pageUrl,key}=entry;
      if(!targets.has(owner))targets.set(owner,{pageUrl,key,placement:isPlayerOwner(owner)?'player':'card'});
    }
    for(const video of document.querySelectorAll('video,iframe.player__frame,iframe[src*="javplayer.cc/e/"]')){
      if([...cards.keys(),...targets.keys()].some(owner=>owner.contains(video)))continue;
      const source=video.currentSrc || video.src;
      if(!recognizedVideoPage(location.href) && !/^https?:/.test(source))continue;
      const owner=video.parentElement;if(!owner || targets.has(owner))continue;
      targets.set(owner,{pageUrl:recognizedVideoPage(location.href)?location.href:'',streamUrl:source,key:recognizedVideoPage(location.href)?videoKey(location.href):source,placement:'player'});
    }
    const next=new Map(),urlsToCheck=[];
    for(const [owner,video]of targets){
      const key=video.pageUrl?videoKey(video.pageUrl):'';
      const downloaded=!!((key && pageKeys.has(key)) || (video.streamUrl && streamUrls.has(video.streamUrl)));
      const visited=!downloaded && Boolean(key && visitedKeys.has(key));
      const status=downloaded?'downloaded':visited?'visited':'unvisited';
      if(status==='unvisited'){
        const existing=owners.get(owner) || [...owner.children].find(node=>node.classList.contains('mediaflow-download-status'));
        if(existing)existing.remove();
        owner.classList.remove('mediaflow-status-owner');
        if(video.pageUrl && /^https?:\/\//i.test(video.pageUrl))urlsToCheck.push(video.pageUrl);
        continue;
      }
      let badge=owners.get(owner) || [...owner.children].find(node=>node.classList.contains('mediaflow-download-status'));
      if(!badge){badge=document.createElement('span');badge.className='mediaflow-download-status';owner.append(badge);}
      owner.classList.add('mediaflow-status-owner');
      const html=icon(status==='downloaded'?'check-check':'check');
      if(badge.dataset.status!==status || !badge.firstElementChild)badge.innerHTML=html;
      badge.dataset.status=status;
      badge.dataset.downloaded=String(downloaded);
      badge.dataset.videoKey=video.key;
      badge.dataset.placement=video.placement || 'card';
      badge.title=downloaded?'Downloaded':'Visited · Not downloaded';
      badge.setAttribute('aria-label',downloaded?'Downloaded':'Visited, not downloaded');
      next.set(owner,badge);
    }
    for(const [owner,badge]of owners)if(!next.has(owner)){badge.remove();owner.classList.remove('mediaflow-status-owner');}
    owners=next;
    if(urlsToCheck.length)queryVisitedUrls(urlsToCheck);
  };
  const schedule=()=>{clearTimeout(timer);timer=setTimeout(refresh,150);};
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area!=='local')return;
    let dirty=false;
    if(changes.m3u8DownloadHistory){indexHistory(changes.m3u8DownloadHistory.newValue?.records);dirty=true;}
    if(changes.mediaflowVisitedVideos){visitedKeys=buildVisitedSet(changes.mediaflowVisitedVideos.newValue?.keys);dirty=true;}
    if(dirty)schedule();
  });
  chrome.runtime?.onMessage?.addListener?.(message=>{
    if(message?.type==='mediaflow-visited-updated' && Array.isArray(message.keys)){
      let added=false;
      for(const key of message.keys)if(addBounded(visitedKeys,key,MAX_VISITED_KEYS))added=true;
      if(added)schedule();
    }
  });
  const observer=new MutationObserver(changes=>{if(changes.some(affectsPage))schedule();});
  const observeRoot=document.body || document.documentElement;
  if(observeRoot)observer.observe(observeRoot,{childList:true,subtree:true,attributes:true,attributeFilter:['href','src']});
  for(const event of ['popstate','loadedmetadata','play'])window.addEventListener(event,schedule,true);
  for(const event of ['scroll','resize'])window.addEventListener(event,schedule,{capture:true,passive:true});
  refresh();
}
