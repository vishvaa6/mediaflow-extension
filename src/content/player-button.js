import {expandHlsChoices,isMasterHlsPlaylist} from '../core/hls-playlist.js';
import {icon} from '../ui/icons.js';
import {mediaHeight} from '../core/media-types.js';
import {videoKey} from '../core/video-keys.js';
import {notifyIfContextInvalid} from './dom-utils.js';

const height=video=>mediaHeight(video?.quality);
const IMAGE_FORMATS=new Set(['jpg','jpeg','webp','png']);
const VALID_PLAYER_FORMATS=new Set(['mp4','webm','m3u8','jpg','jpeg','webp','png']);
const isImageFormat=format=>IMAGE_FORMATS.has(String(format || '').toLowerCase().trim());
const normalizeFormat=format=>{const f=String(format || '').toLowerCase().trim();return f==='jpeg'?'jpg':f;};
const validVariants=videos=>videos.filter(video=>video?.videoUrl && VALID_PLAYER_FORMATS.has(String(video.format || '').toLowerCase().trim()));

// Prefer the highest native MP4 for a one-click download; for photo Stories pick highest-res image.
export function bestPlayerDownload(videos) {
  const candidates=validVariants(videos);
  const mp4=candidates.filter(video=>normalizeFormat(video.format)==='mp4');
  if(mp4.length)return mp4.sort((a,b)=>height(b)-height(a))[0];
  const unexpandedMaster=video=>normalizeFormat(video.format)==='m3u8' && video.isMaster!==false && isMasterHlsPlaylist(video);
  return candidates.sort((a,b)=>{
    if(normalizeFormat(a.format)==='m3u8' && normalizeFormat(b.format)==='m3u8'){
      const masterDiff=Number(unexpandedMaster(b))-Number(unexpandedMaster(a));
      if(masterDiff)return masterDiff;
    }
    return height(b)-height(a);
  })[0];
}
const fileName=value=>String(value || 'Video').replace(/[<>:"/\\|?*\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim().replace(/[. ]+$/,'').slice(0,120) || 'Video';
const samePlayer=(a,b)=>!!a && !!b && a.pageUrl===b.pageUrl && a.poster===b.poster && a.sourceKey===b.sourceKey;
const qualityKey=video=>`${normalizeFormat(video.format)}:${height(video)}`;
const resolutionLabel=video=>height(video) ? `${height(video)}p` : (isImageFormat(video.format) ? 'Photo' : 'Auto');
const formatLabel=video=>{
  const f=normalizeFormat(video.format);
  if(f==='m3u8')return 'HLS';
  if(f==='webm')return 'WebM';
  if(f==='jpg')return 'JPG';
  if(f==='webp')return 'WEBP';
  if(f==='png')return 'PNG';
  return 'MP4';
};
const qualityLabel=video=>`${resolutionLabel(video)} ${formatLabel(video)}`;
const selectedVideo=(record,videos)=>videos.find(video=>video.videoUrl===record.selectedUrl) || videos.find(video=>qualityKey(video)===record.selectedQuality) || bestPlayerDownload(videos);

export async function fetchPlayerText(url,headers){
  try {
    const response=await chrome.runtime.sendMessage({type:'ext-fetch-text',url,headers});
    if(response?.ok && typeof response.text==='string')return response.text;
    if(typeof location!=='undefined' && new URL(url,location.href).origin===location.origin && /\/video\/get_media\b/i.test(url)){
      const res=await fetch(url,{credentials:'same-origin',...(headers?{headers}:{})});
      if(res.ok)return await res.text();
    }
    throw Error(response?.error || 'Unable to read video sources');
  } catch(error) { notifyIfContextInvalid(error); throw error; }
}

export function createPlayerDownloadButtons({variants,loadEntry,visiblePlayers,pageScoped=false,
  needsLoad=entry=>!variants(entry).length,expandPlaylist=video=>expandHlsChoices(video,fetchPlayerText),unavailable=()=>''}) {
  const controls=new Map(),inFlight=new Set(),recent=new Set(),selections=new Map();
  const playlists=new Map();
  const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
  let queuedPages=new Set(),queuedUrls=new Set(),latest=[],queueRevision=0,contextInvalid=false;
  const identity=(entry,video)=>pageScoped || entry.watchPage ? videoKey(video?.pageUrl || entry.pageUrl) : entry.sourceKey;
  const isQueued=(id,videos)=>queuedPages.has(id) || !pageScoped && videos.some(video=>queuedUrls.has(video.videoUrl));
  function setStyle(node,property,value){
    if(node.style.getPropertyValue(property)!==value)node.style.setProperty(property,value,'important');
  }
  function movePill(pill,parent,before=null){
    // When supported, move the existing control without closing its open menu or losing focus.
    if(pill.isConnected && parent.moveBefore)parent.moveBefore(pill,before);
    else parent.insertBefore(pill,before);
  }
  function positionMenu(record){
    const rect=record.pill.getBoundingClientRect();
    const viewportWidth=document.documentElement.clientWidth;
    const width=Math.min(174,viewportWidth-16);
    const below=window.innerHeight-rect.bottom-16,above=rect.top-16;
    const openBelow=below>=214 || below>=above;
    setStyle(record.menu,'width',`${width}px`);
    setStyle(record.menu,'left',`${Math.max(8,Math.min(rect.right,viewportWidth-8)-width)}px`);
    setStyle(record.menu,'top',openBelow?`${rect.bottom+6}px`:'auto');
    setStyle(record.menu,'bottom',openBelow?'auto':`${window.innerHeight-rect.top+6}px`);
    setStyle(record.menu,'max-height',`${Math.max(0,Math.min(292,openBelow?below:above))}px`);
    setStyle(record.menu,'transform-origin',openBelow?'top right':'bottom right');
    setStyle(record.menu,'--mf-menu-offset',openBelow?'-4px':'4px');
  }
  function expandedMasterUrls(videos){
    const covered=new Set();
    for(const video of videos){
      const entry=playlists.get(video.videoUrl);
      if(!entry?.choices?.length)continue;
      if(entry.choices.some(choice=>choice.videoUrl!==video.videoUrl)){
        for(const choice of entry.choices)covered.add(choice.videoUrl);
      }
    }
    return covered;
  }
  function loadPlaylists(videos){
    const covered=expandedMasterUrls(videos);
    const jobs=[];
    for(const video of videos){
      if(!expandPlaylist || video.format!=='m3u8' || covered.has(video.videoUrl))continue;
      const cached=playlists.get(video.videoUrl);
      if(cached){
        if(cached.pending && cached.promise)jobs.push(cached.promise);
        if(!cached.retryAfter || cached.retryAfter>Date.now())continue;
      }
      const result={pending:true};
      result.promise=expandPlaylist(video).then(choices=>{
        if(!Array.isArray(choices) || !choices.length){
          result.retryAfter=Date.now()+30000;
          return;
        }
        result.notMaster=choices.length===1 && choices[0].videoUrl===video.videoUrl && !choices[0].audioUrl;
        result.choices=choices.map(({videoUrl,audioUrl,quality,headers})=>({videoUrl,quality,...(audioUrl?{audioUrl}:{}),...(headers?{headers}:{}),...(result.notMaster?{isMaster:false}:{})}));
      },()=>{result.retryAfter=Date.now()+30000;}).finally(()=>{
        result.pending=false;
        sync(latest);
      });
      playlists.set(video.videoUrl,result);
      while(playlists.size>64)playlists.delete(playlists.keys().next().value);
      jobs.push(result.promise);
    }
    return Promise.all(jobs);
  }
  function choicesFor(videos){
    const covered=expandedMasterUrls(videos);
    const unique=new Map();
    for(const video of videos){
      const cached=playlists.get(video.videoUrl)?.choices;
      const isMaster=Boolean(cached?.some(choice=>choice.videoUrl!==video.videoUrl));
      if(!isMaster && covered.has(video.videoUrl))continue;
      const sources=cached?.length?cached.map(choice=>({...video,...choice})):[video];
      for(const source of sources){
        const key=qualityKey(source);
        if(!unique.has(key))unique.set(key,source);
      }
    }
    return [...unique.values()].sort((a,b)=>height(b)-height(a) || Number(b.format==='mp4')-Number(a.format==='mp4'));
  }
  function updateChoices(record,videos,selected){
    const signature=JSON.stringify(videos.map(video=>[video.pageUrl,video.videoUrl,qualityKey(video)]));
    if(record.optionSignature!==signature){
      const focused=record.options.contains(document.activeElement)?document.activeElement.textContent:'';
      record.options.replaceChildren();
      for(const video of videos){
        const option=document.createElement('button');
        option.type='button';option.className='mediaflow-quality-option';
        const resolution=document.createElement('span');
        resolution.className='mediaflow-quality-resolution';resolution.textContent=resolutionLabel(video);
        const format=document.createElement('span');
        format.className='mediaflow-quality-format';format.textContent=formatLabel(video);
        option.append(resolution,' ',format);option.insertAdjacentHTML('beforeend',icon('check'));
        option.addEventListener('click',event=>{
          if(!event.isTrusted)return;
          record.selectedUrl=video.videoUrl;record.selectedQuality=qualityKey(video);
          const id=identity(record.entry,video);
          if(id){
            selections.set(id,record.selectedQuality);
            while(selections.size>64)selections.delete(selections.keys().next().value);
          }
          record.menu.hidePopover();record.trigger.focus({preventScroll:true});
          sync(latest);
          if(!reducedMotion.matches){
            record.label.animate([
              {opacity:.4,transform:'translateY(3px)'},
              {opacity:1,transform:'translateY(0)'}
            ],{duration:160,easing:'cubic-bezier(0.16,1,0.3,1)'});
          }
        });
        record.options.append(option);
        if(focused && option.textContent===focused)option.focus({preventScroll:true});
      }
      record.optionSignature=signature;
    }
    for(const [index,option] of Array.from(record.options.children).entries()){
      option.setAttribute('aria-pressed',String(videos[index]===selected));
    }
  }
  function setMessage(record,value){if(contextInvalid)return;record.message.textContent=value;record.message.hidden=!value;clearTimeout(record.messageTimer);if(value)record.messageTimer=setTimeout(()=>{record.message.hidden=true;},5000);}
  function showReconnect(){
    if(contextInvalid)return;
    contextInvalid=true;
    if(queueSubscribed){
      try{chrome.storage?.onChanged?.removeListener?.(onQueueStorageChanged);}catch{}
      queueSubscribed=false;
    }
    for(const record of controls.values()){
      clearTimeout(record.messageTimer);
      record.button.disabled=true;record.trigger.disabled=true;
      if(record.menu.matches(':popover-open'))record.menu.hidePopover();
      const label=document.createElement('span');label.textContent='MediaFlow was reloaded. Refresh this page to reconnect.';
      const refresh=document.createElement('button');refresh.type='button';refresh.className='mediaflow-reconnect';refresh.textContent='Refresh page';
      for(const eventName of ['pointerdown','pointerup','mousedown','mouseup','touchstart','keydown','keyup'])refresh.addEventListener(eventName,event=>event.stopPropagation());
      refresh.addEventListener('click',event=>{event.stopPropagation();if(event.isTrusted)location.reload();});
      record.message.replaceChildren(label,refresh);record.message.hidden=false;
    }
  }
  document.addEventListener('mediaflow:context-invalidated',showReconnect);
  const isInteracting=record=>Boolean(record?.pill?.matches?.(':hover,:focus-within') || record?.menu?.matches?.(':popover-open'));
  function lowestCommonAncestor(a,b){
    if(!a || !b)return null;
    const seen=new Set();
    for(let cur=a;cur;cur=cur.parentElement)seen.add(cur);
    for(let cur=b;cur;cur=cur.parentElement)if(seen.has(cur))return cur;
    return null;
  }
  function isLegitimateOccluder(node,player){
    if(!node || node.nodeType!==1)return false;
    if(node.closest?.('.mediaflow-download-pill,.mediaflow-quality-menu,.mediaflow-download-message,[data-mediaflow-glass-panel]'))return true;
    const chrome=node.closest?.('header,nav,footer,[role="banner"],[role="navigation"],[role="menu"],[role="listbox"],[role="tooltip"]');
    if(chrome && !chrome.contains(player))return true;
    const dialog=node.closest?.('dialog,[role="dialog"],[aria-modal="true"]');
    if(dialog && !dialog.contains(player))return true;
    return false;
  }
  function isTransparentOverlay(node){
    if(!node || node.nodeType!==1)return true;
    const tag=node.tagName;
    if(tag==='IMG' || tag==='CANVAS' || tag==='IFRAME' || tag==='VIDEO')return false;
    const style=getComputedStyle(node);
    const bg=style.backgroundColor || '';
    if((style.backgroundImage || 'none')!=='none')return false;
    if(!bg || bg==='transparent')return true;
    const rgba=bg.match(/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([\d.]+)\s*\)$/i);
    return Boolean(rgba && Number(rgba[1])<0.85);
  }
  function releaseHostClass(record,host){
    if(record.positioned && host && ![...controls.values()].some(other=>other!==record && other.host===host)){
      host.classList.remove('mediaflow-download-host');
    }
  }
  function attachToHost(record,nextHost){
    if(!nextHost)return;
    const fixed=nextHost.matches('body,html');
    if(record.host!==nextHost){
      releaseHostClass(record,record.host);
      record.host=nextHost;
      record.positioned=!fixed && (nextHost.classList.contains('mediaflow-download-host') || getComputedStyle(nextHost).position==='static');
      if(record.positioned)nextHost.classList.add('mediaflow-download-host');
      if(fixed){
        if(!record.toolbarAnchor)setStyle(record.pill,'position','fixed');
        setStyle(record.message,'position','fixed');
      }else{
        record.pill.style.removeProperty('position');
        record.message.style.removeProperty('position');
      }
      record.pill.style.removeProperty('z-index');
      record.message.style.removeProperty('z-index');
      record.lastPos=null;
    }
    if(!record.toolbarAnchor && record.pill.parentElement!==nextHost)movePill(record.pill,nextHost);
    if(record.message.parentElement!==nextHost)nextHost.append(record.message);
  }
  function positionControl(record,player,entry,mediaElement){
    const host=record.host;
    if(!host)return;
    const fixed=host.matches('body,html');
    const anchor=record.toolbarAnchor;
    const offsetTop=Number.isFinite(entry.pillOffset?.top)?entry.pillOffset.top:10;
    const offsetRight=Number.isFinite(entry.pillOffset?.right)?entry.pillOffset.right:10;
    if(mediaElement){
      const rect=player.getBoundingClientRect(),parent=host.getBoundingClientRect();
      const top=Math.round(fixed?rect.top:rect.top-parent.top-host.clientTop+host.scrollTop);
      const right=Math.round(fixed?document.documentElement.clientWidth-rect.right:parent.left+host.clientLeft+host.clientWidth-rect.right-host.scrollLeft);
      const playerWidth=Math.max(0,Math.round(rect.width)-Math.max(20,offsetRight+10));
      const minorHoverShift=Boolean(
        isInteracting(record) && record.lastPos &&
        record.lastPos.offsetTop===offsetTop && record.lastPos.offsetRight===offsetRight &&
        Math.abs(top-record.lastPos.top)<=6 &&
        Math.abs(right-record.lastPos.right)<=6 &&
        Math.abs(playerWidth-record.lastPos.width)<=12
      );
      if(minorHoverShift){
        record.pendingLeaveSync=true;
      }else{
        record.lastPos={top,right,width:playerWidth,offsetTop,offsetRight};
        if(fixed)setStyle(record.message,'position','fixed');
        else record.message.style.removeProperty('position');
        if(!anchor){
          if(fixed)setStyle(record.pill,'position','fixed');
          else record.pill.style.removeProperty('position');
          setStyle(record.pill,'--mf-player-width',`${playerWidth}px`);
          setStyle(record.pill,'top',`${top+offsetTop}px`);setStyle(record.pill,'right',`${right+offsetRight}px`);
        }
        setStyle(record.message,'top',`${top+offsetTop+38}px`);setStyle(record.message,'right',`${right+offsetRight}px`);
      }
    }else if(!entry.pageButton){
      let top=0,right=0;
      if(fixed){
        const rect=player.getBoundingClientRect();
        top=Math.round(rect.top);
        right=Math.round(document.documentElement.clientWidth-rect.right);
      }else if(host!==player){
        const rect=player.getBoundingClientRect(),parent=host.getBoundingClientRect();
        top=Math.round(rect.top-parent.top-host.clientTop+host.scrollTop);
        right=Math.round(parent.left+host.clientLeft+host.clientWidth-rect.right-host.scrollLeft);
      }
      if(fixed)setStyle(record.message,'position','fixed');
      else record.message.style.removeProperty('position');
      if(!anchor){
        if(fixed)setStyle(record.pill,'position','fixed');
        else record.pill.style.removeProperty('position');
        setStyle(record.pill,'top',`${top+offsetTop}px`);setStyle(record.pill,'right',`${right+offsetRight}px`);
      }
      setStyle(record.message,'top',`${top+offsetTop+38}px`);setStyle(record.message,'right',`${right+offsetRight}px`);
    }
  }
  function ensureAccessibleHost(record,player,entry,mediaElement){
    if(record.toolbarAnchor || entry.pageButton || isInteracting(record))return;
    if(typeof document.elementsFromPoint!=='function')return;
    for(let attempt=0;attempt<4;attempt++){
      const btnRect=record.button.getBoundingClientRect();
      if(btnRect.width<8 || btnRect.height<8)return;
      const cx=btnRect.left+btnRect.width/2,cy=btnRect.top+btnRect.height/2;
      if(cx<1 || cy<1 || cx>window.innerWidth-1 || cy>window.innerHeight-1)return;
      const stack=document.elementsFromPoint(cx,cy);
      if(!stack.length || record.pill.contains(stack[0]))return;
      const pillIndex=stack.findIndex(el=>record.pill.contains(el));
      const playerIndex=stack.findIndex(el=>el===player || player.contains?.(el));
      if(pillIndex===-1 && playerIndex===-1)return;
      const blockers=pillIndex>0 ? stack.slice(0,pillIndex) : (playerIndex>0 ? stack.slice(0,playerIndex) : []);
      if(!blockers.length && pillIndex===-1){
        // Pill is clipped out of hit-testing (e.g. ancestor overflow:hidden) while player is visible.
        const parent=record.host?.parentElement;
        if(parent && parent!==document.documentElement){
          attachToHost(record,parent);
          positionControl(record,player,entry,mediaElement);
          continue;
        }
        return;
      }
      if(!blockers.length || blockers.some(el=>isLegitimateOccluder(el,player)))return;
      const topBlocker=blockers[0];
      const host=record.host;
      if(!host)return;
      const lca=lowestCommonAncestor(host,topBlocker);
      if(lca===host){
        let bumped=false;
        if(record.pill!==host.lastElementChild){
          movePill(record.pill,host);
          bumped=true;
        }
        let blockerZ=0;
        for(let cur=topBlocker;cur && cur!==host;cur=cur.parentElement){
          const z=Number(getComputedStyle(cur).zIndex);
          if(Number.isFinite(z) && z>blockerZ)blockerZ=z;
        }
        const curZ=Number(getComputedStyle(record.pill).zIndex) || 0;
        if(blockerZ>=curZ && curZ<2147483647){
          setStyle(record.pill,'z-index','2147483647');
          setStyle(record.message,'z-index','2147483647');
          bumped=true;
        }
        if(bumped)continue;
        const parent=host.parentElement;
        if(parent && parent!==document.documentElement && parent!==document.body){
          attachToHost(record,parent);
          positionControl(record,player,entry,mediaElement);
          continue;
        }
        if(document.body && host!==document.body && blockers.every(el=>isTransparentOverlay(el) || el.matches?.('[role="button"],button,[data-click-shield]') || el.classList?.contains?.('click-shield'))){
          attachToHost(record,document.body);
          positionControl(record,player,entry,mediaElement);
          continue;
        }
        return;
      }
      if(lca && lca!==document.body && lca!==document.documentElement){
        attachToHost(record,lca);
        positionControl(record,player,entry,mediaElement);
        continue;
      }
      if(document.body && host!==document.body && blockers.every(el=>isTransparentOverlay(el) || el.matches?.('[role="button"],button,[data-click-shield]') || el.classList?.contains?.('click-shield'))){
        attachToHost(record,document.body);
        positionControl(record,player,entry,mediaElement);
        continue;
      }
      return;
    }
  }
  function removeControl(player,record){
    clearTimeout(record.messageTimer);clearTimeout(record.removeTimer);record.removeTimer=0;
    record.pill.remove();record.message.remove();controls.delete(player);
    releaseHostClass(record,record.host);
  }
  function updateQueue(tasks){
    const list=(Array.isArray(tasks)?tasks:[]).filter(task=>task && task.status!=='error');
    const pages=new Set(list.map(task=>videoKey(task.pageUrl)).filter(Boolean));
    const urls=new Set(list.map(task=>task.url).filter(Boolean));
    const equal=(a,b)=>a.size===b.size && [...a].every(value=>b.has(value));
    if(equal(pages,queuedPages) && equal(urls,queuedUrls))return;
    queuedPages=pages;queuedUrls=urls;
    sync(latest);
  }
  let queueSubscribed=false;
  const onQueueStorageChanged=(changes,area)=>{
    if(area==='local' && changes.downloadQueueState){
      queueRevision++;
      updateQueue(changes.downloadQueueState.newValue?.tasks);
    }
  };
  function ensureQueueSubscription(){
    if(queueSubscribed || contextInvalid)return;
    queueSubscribed=true;
    chrome.storage?.onChanged?.addListener?.(onQueueStorageChanged);
    const revision=queueRevision;
    try{
      const result=chrome.storage?.local?.get?.(['downloadQueueState']);
      if(result && typeof result.then==='function'){
        result.then(value=>{if(queueRevision===revision)updateQueue(value?.downloadQueueState?.tasks);}).catch(()=>{});
      }
    }catch{}
  }
  function sync(entries){
    if(contextInvalid || typeof document==='undefined')return;
    latest=entries;
    if(Array.isArray(entries) && entries.length)ensureQueueSubscription();
    const present=new Set();
    for(const entry of entries){
      const player=entry.element;
      const mediaElement=player.matches('video,iframe,img');
      const requestedHost=entry.overlayHost || (mediaElement?(player.closest('a,button') || player).parentElement:player);
      if(!requestedHost)continue;
      present.add(player);let record=controls.get(player);
      if(record?.removeTimer){clearTimeout(record.removeTimer);record.removeTimer=0;}
      if(record && (record.requestedHost!==requestedHost || !record.host?.isConnected)){removeControl(player,record);record=null;}
      if(!record){
        const host=requestedHost;
        const fixed=host.matches('body,html');
        const claimed=new Set([...controls.values()].flatMap(control=>[control.pill,control.message]));
        const oldPills=[...host.children].filter(node=>node.classList.contains('mediaflow-download-pill') && !claimed.has(node));
        const oldButtons=[...host.children].filter(node=>node.classList.contains('mediaflow-download') && !claimed.has(node));
        const oldMessages=[...host.children].filter(node=>node.classList.contains('mediaflow-download-message') && !claimed.has(node));
        oldPills.shift()?.remove();oldButtons.shift()?.remove();
        const pill=document.createElement('span'),button=document.createElement('button'),message=oldMessages.shift() || document.createElement('span');
        const trigger=document.createElement('button'),label=document.createElement('span');
        const menu=document.createElement('div'),list=document.createElement('div'),options=document.createElement('div'),note=document.createElement('div');
        if(!mediaElement || host.querySelectorAll('video,iframe').length<2)for(const node of [...oldPills,...oldButtons,...oldMessages])node.remove();
        pill.className='mediaflow-download-pill';
        button.type='button';button.className='mediaflow-download';button.innerHTML=icon('download');
        const downloadLabel=document.createElement('span');
        downloadLabel.className='mediaflow-download-label';downloadLabel.textContent='Download';downloadLabel.setAttribute('aria-hidden','true');
        button.append(downloadLabel);
        trigger.type='button';trigger.className='mediaflow-download-quality';trigger.setAttribute('aria-expanded','false');
        trigger.append(label);trigger.insertAdjacentHTML('beforeend',icon('chevron-down'));
        menu.className='mediaflow-quality-menu';menu.popover='auto';menu.inert=true;
        menu.setAttribute('role','group');menu.setAttribute('aria-label','Available video qualities');
        list.className='mediaflow-quality-list';options.className='mediaflow-quality-options';
        note.className='mediaflow-quality-note';note.setAttribute('role','status');
        list.append(options,note);menu.append(list);
        trigger.popoverTargetElement=menu;
        pill.append(trigger,button,menu);
        message.className='mediaflow-download-message';message.hidden=true;message.setAttribute('role','status');
        const positioned=!fixed && (host.classList.contains('mediaflow-download-host') || getComputedStyle(host).position==='static');
        if(positioned)host.classList.add('mediaflow-download-host');
        host.append(message);
        record={pill,button,trigger,label,menu,options,note,message,host,requestedHost,positioned,entry,mediaId:'',selectedUrl:'',selectedQuality:'',optionSignature:'',removeTimer:0,lastPos:null,pendingLeaveSync:false};
        controls.set(player,record);
        const onInteractionEnd=()=>{
          if(record.pendingLeaveSync || record.removeTimer || record.entry.toolbarAnchor && !record.toolbarAnchor){
            record.pendingLeaveSync=false;
            requestAnimationFrame(()=>sync(latest));
          }
        };
        pill.addEventListener('pointerleave',onInteractionEnd);
        pill.addEventListener('focusout',onInteractionEnd);
        for(const name of ['pointerdown','pointerup','mousedown','mouseup','touchstart','touchend','click'])pill.addEventListener(name,event=>event.stopPropagation());
        for(const name of ['pointerdown','pointerup','mousedown','mouseup','touchstart','touchend','keydown','keyup'])button.addEventListener(name,event=>event.stopPropagation());
        for(const node of [trigger,menu])for(const name of ['pointerdown','pointerup','mousedown','mouseup','touchstart','touchend','click','keydown','keyup'])node.addEventListener(name,event=>event.stopPropagation());
        button.addEventListener('click',event=>{event.preventDefault();event.stopImmediatePropagation();if(event.isTrusted)download(record);});
        menu.addEventListener('beforetoggle',event=>{
          const open=event.newState==='open';
          pill.toggleAttribute('data-menu-open',open);trigger.setAttribute('aria-expanded',String(open));
          menu.inert=!open;
          if(open){
            positionMenu(record);
            loadPlaylists(validVariants(variants(record.entry)));
            sync(latest);
          }
        });
        menu.addEventListener('toggle',event=>{
          if(event.newState==='open' && loadEntry && needsLoad(record.entry)){
            record.loadingEntry=true;
            loadEntry(record.entry).finally(()=>{record.loadingEntry=false;sync(latest);});
          }
          sync(latest);
        });
      }
      let anchor=entry.toolbarAnchor?.isConnected ? entry.toolbarAnchor : null;
      if(anchor && !record.toolbarAnchor && (record.pill.matches(':hover,:focus-within') || record.menu.matches(':popover-open')))anchor=null;
      record.pill.toggleAttribute('data-player-fallback',Boolean(((!pageScoped && entry.overlayHost) || entry.watchPage || entry.pageButton) && !anchor));
      record.pill.toggleAttribute('data-page-download',Boolean(entry.pageButton));
      record.message.toggleAttribute('data-page-download',Boolean(entry.pageButton));
      if(record.toolbarAnchor!==anchor){
        record.toolbarAnchor=anchor;
        record.pill.toggleAttribute('data-toolbar',Boolean(anchor));
        if(anchor)for(const property of ['position','top','right','--mf-player-width'])record.pill.style.removeProperty(property);
      }
      if(anchor){
        if(record.pill.parentElement!==anchor.parentElement){
          const activePills=new Set([...controls.values()].map(control=>control.pill));
          for(const child of [...anchor.parentElement.children]){
            if(child.matches('.mediaflow-download-pill[data-toolbar]') && !activePills.has(child))child.remove();
          }
        }
        if(anchor.previousElementSibling!==record.pill)movePill(record.pill,anchor.parentElement,anchor);
      }else if(record.pill.parentElement!==record.host){
        movePill(record.pill,record.host);
      }
      if(record.message.parentElement!==record.host)record.host.append(record.message);
      positionControl(record,player,entry,mediaElement);
      ensureAccessibleHost(record,player,entry,mediaElement);
      if(!samePlayer(record.entry,entry)){
        record.menu.hidePopover();setMessage(record,'');record.mediaId='';record.selectedUrl='';record.selectedQuality='';
      }
      record.entry=entry;
      const sources=validVariants(variants(entry)),open=record.menu.matches(':popover-open');
      if(open || entry.watchPage || sources.length<=4)loadPlaylists(sources);
      if(open)positionMenu(record);
      const covered=expandedMasterUrls(sources);
      const videos=choicesFor(sources),mediaId=identity(entry,sources[0]);
      if(record.mediaId!==mediaId){record.mediaId=mediaId;record.selectedUrl='';record.selectedQuality=selections.get(mediaId) || '';}
      const video=selectedVideo(record,videos),id=identity(entry,video);
      updateChoices(record,videos.filter(choice=>covered.has(choice.videoUrl) || !playlists.get(choice.videoUrl)?.pending),video);
      const checking=sources.some(source=>!covered.has(source.videoUrl) && playlists.get(source.videoUrl)?.pending);
      const note=checking?'Checking HLS qualities…':record.loadingEntry?'Detecting video…':videos.length?'':unavailable(entry) || 'No downloadable qualities found.';
      if(record.note.textContent!==note)record.note.textContent=note;
      if(record.note.hidden!==!note)record.note.hidden=!note;
      const quality=video?qualityLabel(video):'Quality';
      if(record.label.textContent!==quality)record.label.textContent=quality;
      record.trigger.setAttribute('aria-label',video?`Video quality: ${quality}`:'Video quality');
      const busy=inFlight.has(id),already=isQueued(id,[...sources,...videos]) || recent.has(id);
      record.button.disabled=busy || already;
      record.trigger.disabled=busy || already;
      if(open && record.trigger.disabled)record.menu.hidePopover();
      const label=busy?'Adding video to queue':already?'Video is already in the download queue':'Download video';
      record.button.setAttribute('aria-label',label);
    }
    for(const [player,record] of controls)if(!present.has(player)){
      if(isInteracting(record) && record.host?.isConnected){
        record.pendingLeaveSync=true;
        if(!record.removeTimer){
          record.removeTimer=setTimeout(()=>{
            record.removeTimer=0;
            if(controls.get(player)===record && !latest.some(entry=>entry.element===player) && !isInteracting(record)){
              removeControl(player,record);
            }
          },250);
        }
        continue;
      }
      removeControl(player,record);
    }
  }
  async function download(record){
    const start=record.entry,sources=validVariants(variants(start)),choices=choicesFor(sources);
    const initial=selectedVideo(record,choices),initialId=identity(start,initial);
    if(!initialId || inFlight.has(initialId) || isQueued(initialId,[...sources,...choices]) || recent.has(initialId))return;
    inFlight.add(initialId);sync(latest);setMessage(record,'');let finalId='';
    try{
      if(!initial && loadEntry)await loadEntry(start);
      const current=visiblePlayers().find(entry=>entry.element===start.element);
      if(!samePlayer(current,start))throw Error('The video changed. Choose it again.');
      let currentSources=validVariants(variants(current));
      const pendingMasters=currentSources.filter(v=>isMasterHlsPlaylist(v) && !playlists.get(v.videoUrl)?.choices);
      if(pendingMasters.length){
        await loadPlaylists(pendingMasters);
        const refreshed=visiblePlayers().find(entry=>entry.element===start.element);
        if(!samePlayer(refreshed,start))throw Error('The video changed. Choose it again.');
        currentSources=validVariants(variants(refreshed));
      }
      const currentChoices=choicesFor(currentSources);
      const video=selectedVideo(record,currentChoices);if(!video)throw Error(unavailable(current) || 'No downloadable video was detected. Start playback and try again.');
      const id=identity(current,video),allSources=[...currentSources,...currentChoices];
      if(!id || isQueued(id,allSources) || recent.has(id) || id!==initialId && inFlight.has(id))throw Error('This video is already in the download queue.');
      if(id!==initialId){inFlight.add(id);finalId=id;sync(latest);}
      let settings={};try{settings=(await chrome.storage?.local?.get?.('download-settings'))?.['download-settings'] || {};}catch(error){if(notifyIfContextInvalid(error))throw error;}
      const still=visiblePlayers().find(entry=>entry.element===start.element);
      if(!samePlayer(still,start))throw Error('The video changed. Choose it again.');
      if(isQueued(id,allSources) || recent.has(id))throw Error('This video is already in the download queue.');
      const fmt=normalizeFormat(video.format);
      const outputFormat=isImageFormat(fmt)?'source':(settings.outputFormat==='source'?'source':'mp4');
      const response=await chrome.runtime.sendMessage({type:'download-queue-enqueue',url:video.videoUrl,...(video.audioUrl?{audioUrl:video.audioUrl}:{}),format:fmt,quality:String(video.quality || (isImageFormat(fmt)?'Photo':'Auto')),
        outputFormat,pageUrl:video.pageUrl,title:video.title,fileName:fileName(video.title),thumbnail:video.thumbnail || '',thumbnails:video.thumbnails || [],headers:video.headers});
      if(!response?.success)throw Error(response?.error || 'Unable to add video to the queue.');
      recent.add(id);if(controls.get(start.element)===record && samePlayer(record.entry,start))setMessage(record,'Added to download queue.');
      setTimeout(()=>{recent.delete(id);sync(latest);},2500);
    }catch(error){if(!notifyIfContextInvalid(error) && controls.get(start.element)===record && samePlayer(record.entry,start))setMessage(record,error.message || 'Unable to add video to the queue.');}
    finally{inFlight.delete(initialId);if(finalId)inFlight.delete(finalId);sync(latest);}
  }
  return {sync};
}
