import {videoKey,recognizedVideoPage} from './video-details.js';
import {xPost,isXPage} from './x-media.js';
import {isSocialPage,socialPost} from './social-media.js';
import {cardOwner} from './profile-scanner.js';
import {icon} from './icons.js';
import {visibleXPlayers} from './x-viewport.js';
import {visibleSocialPlayers} from './social-viewport.js';
import {affectsPage} from './extension-mutations.js';

export {recognizedVideoPage};
export async function installDownloadBadges(){
  if(window.top!==window || window.__mediaflowDownloadBadges)return;
  window.__mediaflowDownloadBadges=true;
  if(document.readyState==='loading')await new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true}));
  let records=(await chrome.storage.local.get('m3u8DownloadHistory')).m3u8DownloadHistory?.records || [],timer;
  let pageKeys=new Set(),streamUrls=new Set();
  const indexHistory=()=>{
    pageKeys=new Set(records.map(record=>record.pageUrl && videoKey(record.pageUrl)).filter(Boolean));
    streamUrls=new Set(records.map(record=>record.url).filter(Boolean));
  };
  indexHistory();
  let owners=new Map();
  const style=document.createElement('style');style.id='mediaflow-download-status-style';
  style.textContent=`.mediaflow-status-owner{position:relative!important}.mediaflow-download-status{all:initial!important;box-sizing:border-box!important;display:inline-flex!important;align-items:center!important;gap:4px!important;position:absolute!important;bottom:8px!important;left:8px!important;z-index:998!important;padding:4px 7px!important;border-radius:6px!important;background:rgba(12,12,15,0.88)!important;border:1px solid rgba(255,255,255,0.14)!important;color:#e4e4e7!important;font:500 10px/1.3 Inter,-apple-system,BlinkMacSystemFont,'Segoe UI Variable','Segoe UI',system-ui,sans-serif!important;letter-spacing:0.01em!important;-webkit-font-smoothing:antialiased!important;backdrop-filter:blur(8px)!important;-webkit-backdrop-filter:blur(8px)!important;pointer-events:none!important;box-shadow:0 2px 8px rgba(0,0,0,0.36)!important}.mediaflow-download-status[data-downloaded=true]{color:#34d399!important;border-color:rgba(52,211,153,0.32)!important;background:rgba(12,12,15,0.92)!important}.mediaflow-download-status .mf-icon{width:12px!important;height:12px!important;flex-shrink:0!important}@media(prefers-reduced-transparency:reduce){.mediaflow-download-status{background:#0f0f12!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}}@media(prefers-contrast:more){.mediaflow-download-status{border-color:#ffffff!important;background:#09090b!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}.mediaflow-download-status[data-downloaded=true]{border-color:#34d399!important}}`;
  document.documentElement.append(style);
  const refresh=()=>{
    clearTimeout(timer);const targets=new Map();
    for(const player of isXPage(location.href)?visibleXPlayers():[]){
      const owner=player.element.matches('video')?player.element.parentElement:player.element;
      if(owner)targets.set(owner,{pageUrl:player.pageUrl,key:videoKey(player.pageUrl)});
    }
    for(const player of isSocialPage(location.href)?visibleSocialPlayers():[]){
      const owner=player.overlayHost || (player.element.matches('video,img')?player.element.parentElement:player.element);
      if(owner)targets.set(owner,{pageUrl:player.pageUrl,key:videoKey(player.pageUrl)});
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
      const {owner,pageUrl,key}=entry;if(!targets.has(owner))targets.set(owner,{pageUrl,key});
    }
    for(const video of document.querySelectorAll('video,iframe.player__frame,iframe[src*="javplayer.cc/e/"]')){
      if([...cards.keys(),...targets.keys()].some(owner=>owner.contains(video)))continue;
      const source=video.currentSrc || video.src;
      if(!recognizedVideoPage(location.href) && !/^https?:/.test(source))continue;
      const owner=video.parentElement;if(!owner || targets.has(owner))continue;
      targets.set(owner,{pageUrl:recognizedVideoPage(location.href)?location.href:'',streamUrl:source,key:recognizedVideoPage(location.href)?videoKey(location.href):source});
    }
    const next=new Map();
    for(const [owner,video]of targets){
      let badge=owners.get(owner) || [...owner.children].find(node=>node.classList.contains('mediaflow-download-status'));
      if(!badge){badge=document.createElement('span');badge.className='mediaflow-download-status';owner.append(badge);}
      owner.classList.add('mediaflow-status-owner');
      const downloaded=!!(video.pageUrl && pageKeys.has(videoKey(video.pageUrl)) || video.streamUrl && streamUrls.has(video.streamUrl));
      const html=icon(downloaded?'check-check':'circle')+'<span>'+(downloaded?'Downloaded':'Not downloaded')+'</span>';
      if(badge.dataset.downloaded!==String(downloaded) || !badge.firstElementChild)badge.innerHTML=html;
      badge.dataset.downloaded=String(downloaded);badge.dataset.videoKey=video.key;
      next.set(owner,badge);
    }
    for(const [owner,badge]of owners)if(!next.has(owner)){badge.remove();owner.classList.remove('mediaflow-status-owner');}
    owners=next;
  };
  const schedule=()=>{clearTimeout(timer);timer=setTimeout(refresh,150);};
  chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local' && changes.m3u8DownloadHistory){records=changes.m3u8DownloadHistory.newValue?.records || [];indexHistory();schedule();}});
  const observer=new MutationObserver(changes=>{if(changes.some(affectsPage))schedule();});
  observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['href','src']});
  for(const event of ['popstate','loadedmetadata','play','scroll','resize'])window.addEventListener(event,schedule,true);
  refresh();
}
