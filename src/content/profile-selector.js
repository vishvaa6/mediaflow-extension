import {parseProfileDocument,profileVideoElements} from '../core/profile-crawler.js';
import {profileKey,videoKey,downloadedRecord,createDownloadedLookup} from '../core/video-keys.js';
import {parseProfileUrl} from '../sites/registry.js';
const isSocialProfileUrl = url => Boolean(parseProfileUrl(url));
const socialProfilePlatform = url => parseProfileUrl(url)?.platform || '';
const socialProfileHandle = url => parseProfileUrl(url)?.handle || '';

const PROFILE_QUALITY_KEY = 'mediaflowProfileQuality';
const ALLOWED_QUALITIES = ['best','2160','1440','1080','720','480','360','240'];
const normalizeQuality = value => ALLOWED_QUALITIES.includes(String(value || '')) ? String(value) : 'best';
import {selectionView,rangeHint} from '../core/profile-crawler.js';
import {icon} from '../ui/icons.js';
import {batchProgress} from '../core/profile-crawler.js';
import {isSupportedPlayerHost} from '../sites/catalog.js';

function storageSignature(value) {
  const tasks=value?.tasks;
  if(!Array.isArray(tasks) || !tasks.length)return '0';
  let h1=0x811c9dc5;
  let h2=0x9e3779b9;
  for(let i=0;i<tasks.length;i++){
    const task=tasks[i];
    const entry=`${task?.id || ''}\x1f${task?.batchId || ''}\x1f${task?.status || ''}\x1f${task?.videoKey || ''}\x1f${task?.url || ''}\x1f${task?.pageUrl || ''}`;
    for(let j=0;j<entry.length;j++){
      const ch=entry.charCodeAt(j);
      h1=Math.imul(h1 ^ ch,0x01000193);
      h2=Math.imul(h2 ^ (ch+j),0x85ebca6b);
    }
  }
  return `${tasks.length}:${h1>>>0}:${h2>>>0}`;
}

function supportedHost() {
  const host=String(location.hostname || '').toLowerCase();
  if(!host)return false;
  if(host==='localhost' || host==='127.0.0.1' || host==='[::1]' || host.endsWith('.test'))return true;
  return isSupportedPlayerHost(host);
}

function supportedPath() {
  return /^\/(?:models?|pornstars?|channels?|users?|profiles?|creators?)\/[^/]+(?:\/|$)/i.test(location.pathname);
}

// Isolated-world UI: no page scripts run and no page global is trusted.
export async function installProfilePageSelector() {
  const isSocialProfile=()=>isSocialProfileUrl(location.href);
  if (window.top !== window || (!supportedHost() && !isSocialProfile())) return;
  if (window.__mediaflowProfilePickerInstalled) return;
  window.__mediaflowProfilePickerInstalled = true;

  const supported=()=>isSocialProfile() || (supportedHost() && supportedPath());
  let mounted=false,mounting=null,host=null,shadow=null,style=null,observer=null;
  let saved={},cards=new Map(),profile=null,selection=null,view=null,pending=0,refreshTimer=0,scanRequest=false,autoScrollTimer=0;

  function stopAutoScroll() {
    if(!autoScrollTimer)return;
    clearInterval(autoScrollTimer);
    autoScrollTimer=0;
  }

  function toggleAutoScroll() {
    if(autoScrollTimer){
      stopAutoScroll();
    }else if(isSocialProfile()){
      autoScrollTimer=setInterval(()=>{
        if(!mounted || !isSocialProfile()){stopAutoScroll();refresh();return;}
        window.scrollBy({top:Math.max(520,Math.round((window.innerHeight || 800)*0.78)),behavior:'smooth'});
      },1200);
    }
    refresh();
  }

  const text=(id,value)=>{const node=shadow?.getElementById(id);if(node && node.textContent!==value)node.textContent=value;};
  const setButtonContent=(id,iconName,label)=>{
    const node=shadow?.getElementById(id);
    if(!node)return;
    const key=`${iconName}:${label}`;
    if(node.dataset.btnMarkup===key && node.firstElementChild)return;
    node.innerHTML=`${icon(iconName)}<span>${label}</span>`;
    node.dataset.btnMarkup=key;
  };
  const setBadge=(id,label,tone)=>{
    const node=shadow?.getElementById(id);
    if(!node)return;
    if(node.textContent!==label)node.textContent=label;
    if(tone && node.dataset.state!==tone)node.dataset.state=tone;
    else if(!tone)delete node.dataset.state;
  };
  const error=message=>{text('error',message);const node=shadow?.getElementById('error');if(node)node.hidden=!message;};
  async function send(message) {
    const response=await chrome.runtime.sendMessage(message);
    if(!response?.success)throw Error(response?.error || 'Unable to update batch selection');
    return response;
  }
  async function ensureScan() {
    if(isSocialProfile() && !['bsky','reddit'].includes(socialProfilePlatform(location.href)))return;
    const scan=saved.profileScanState;
    if(scan && profileKey(scan.profileUrl)===profileKey(location.href) && ['scanning','complete'].includes(scan.status))return;
    if(scanRequest)return;
    scanRequest=true;
    try{await send({type:'profile-scan-start',url:location.href});}finally{scanRequest=false;}
  }
  async function select(action,video) {
    pending++;refresh();error('');
    try{
      const response=await send({type:'profile-selection-update',profileUrl:location.href,action,video});
      saved.profileSelectionState=response.selection;
      if(action.type!=='clear')await ensureScan();
    }catch(e){error(e.message);}finally{pending--;refresh();}
  }
  function clearCards() {
    for(const [card,button]of cards){card.classList.remove('mediaflow-pick-card','mediaflow-pick-selected');button.remove();}
    cards.clear();
  }
  function refresh() {
    if(!mounted || !host || !shadow)return;
    clearTimeout(refreshTimer);
    if(!supported()){unmount();return;}
    host.hidden=false;
    profile=parseProfileDocument(document,location.href);
    const key=profileKey(location.href),scan=saved.profileScanState,history=saved.m3u8DownloadHistory?.records || [];
    const sameScan=scan && profileKey(scan.profileUrl)===key;
    const inventory=sameScan && scan.videos?.length ? scan.videos : profile.videos;
    selection=saved.profileSelectionState?.profileKey===key ? saved.profileSelectionState : null;
    view=selectionView(inventory,selection,history);
    const present=new Map();
    for(const {card,url}of profileVideoElements(document,location.href)){
      if(present.has(card))continue;
      const video=profile.videos.find(video=>videoKey(video.url)===videoKey(url));if(!video)continue;
      let button=cards.get(card);
      const owned=[...card.querySelectorAll('.mediaflow-pick-tick')];
      if(!button || !button.isConnected)button=owned.shift();
      for(const duplicate of owned)if(duplicate!==button)duplicate.remove();
      if(!button){button=document.createElement('button');button.type='button';button.className='mediaflow-pick-tick';button.setAttribute('role','checkbox');card.append(button);card.classList.add('mediaflow-pick-card');}
      button.dataset.videoKey=videoKey(url);
      const checked=view.keys.has(videoKey(url)),downloaded=!!downloadedRecord(history,url,video.videoUrl);
      const boundary=selection?.mode==='range' ? [selection.start===videoKey(url)?'Start':'',selection.end===videoKey(url)?'End':''].filter(Boolean).join(' / ') : '';
      const label=(checked?'Selected':'Select')+(boundary?' · '+boundary:'');
      const markup=icon(checked?'check':'circle')+'<span>'+label+'</span>';
      if(button.dataset.selectionMarkup!==label || !button.firstElementChild){button.innerHTML=markup;button.dataset.selectionMarkup=label;}
      button.setAttribute('aria-checked',String(checked));button.setAttribute('aria-label',label+': '+video.title);
      button.disabled=!!pending || downloaded && !(selection?.mode==='range' && !selection.end);
      card.classList.toggle('mediaflow-pick-selected',checked);present.set(card,button);
    }
    for(const [card,button]of cards)if(!present.has(card)){card.classList.remove('mediaflow-pick-card','mediaflow-pick-selected');button.remove();}
    cards=present;
    const scanning=sameScan && scan.status==='scanning';
    const picking=selection?.mode==='range' && !selection.end;
    const downloadedLookup=createDownloadedLookup(history);
    let downloadedCount=0;
    for(const item of inventory){
      if(downloadedLookup(item.url,item.videoUrl))downloadedCount++;
    }
    const pagesCount=sameScan?(scan.pagesScanned || 0):0;
    const totalCount=inventory.length;
    const batch=saved.profileBatchState,batchHere=batch?.profileKey===key;
    const running=batch && (['running','cancelling'].includes(batch.status) || !!batch.batchPaused);
    const tasks=saved.downloadQueueState?.tasks || [],batchTasks=batchHere?tasks.filter(task=>task.batchId===batch.id).length:0;
    const summary=batchHere?batchProgress(batch,tasks,history):null;
    const totalBatch=Math.max(batch?.total || 0,summary?.counts.completed || 0);
    const batchPct=totalBatch>0?Math.min(100,Math.round(((summary?.counts.completed || 0)/totalBatch)*100)):0;

    let stateLabel='Idle',stateTone='idle',headerLabel=`${view.videos.length} selected`;
    if(batchHere && summary){
      if(batch.status==='cancelling'){stateLabel='Cancelling';stateTone='warning';headerLabel='Cancelling…';}
      else if(batch.batchPaused){stateLabel='Paused';stateTone='warning';headerLabel='Paused';}
      else if(summary.finished){stateLabel='Done';stateTone='done';headerLabel=`Done ${summary.counts.completed}/${totalBatch}`;}
      else if(batch.waitingForQueue){stateLabel='Waiting';stateTone='waiting';headerLabel=`Waiting ${summary.counts.completed}/${totalBatch}`;}
      else if(summary.counts.remaining || summary.counts.waiting || summary.counts.active || running){
        stateLabel='Downloading';stateTone='active';headerLabel=`Downloading ${summary.counts.completed}/${totalBatch}`;
      }else if(summary.counts.failed){stateLabel='Done';stateTone='warning';headerLabel=`${summary.counts.failed} failed`;}
      else{stateLabel='Done';stateTone='done';headerLabel=`Done ${summary.counts.completed}/${totalBatch}`;}
    }else if(scanning){
      stateLabel='Scanning';stateTone='active';headerLabel='Scanning…';
    }else if(picking){
      stateLabel=selection.start?'Pick end':'Pick start';stateTone='picking';headerLabel=stateLabel;
    }else if(view.videos.length>0){
      stateLabel='Ready';stateTone='ready';headerLabel=`${view.videos.length} selected`;
    }

    setBadge('header-pill',headerLabel,stateTone);
    setBadge('state-badge',stateLabel,stateTone);
    text('hint',rangeHint(selection,view));
    const pagesText=sameScan?`${pagesCount} page${pagesCount===1?'':'s'}`:'Not scanned';
    text('count',`${totalCount} video${totalCount===1?'':'s'} · ${downloadedCount} downloaded · ${pagesText}`);

    const kindBadge=shadow.getElementById('kind-badge');
    if(kindBadge){
      if(isSocialProfile() && inventory.length){
        const videoCount=inventory.filter(item=>!item?.kind || item.kind==='video').length;
        const photoCount=inventory.filter(item=>item?.kind==='image').length;
        const carouselCount=inventory.filter(item=>item?.kind==='carousel').length;
        const parts=[];
        if(videoCount)parts.push(`${videoCount} Video`);
        if(photoCount)parts.push(`${photoCount} Photo`);
        if(carouselCount)parts.push(`${carouselCount} Carousel`);
        kindBadge.hidden=!parts.length;
        kindBadge.textContent=parts.join(' · ');
      }else{
        kindBadge.hidden=true;
        kindBadge.textContent='';
      }
    }

    const autoScrollBtn=shadow.getElementById('auto-scroll');
    if(autoScrollBtn){
      const social=isSocialProfile();
      autoScrollBtn.hidden=!social;
      const active=social && Boolean(autoScrollTimer);
      autoScrollBtn.setAttribute('aria-pressed',String(active));
      autoScrollBtn.title=active?'Stop auto-scrolling the feed':'Smoothly scroll down to load more posts hands-free';
      setButtonContent('auto-scroll',active?'pause':'chevron-down',active?'Stop auto-scroll':'Start auto-scroll');
    }

    const progressBar=shadow.getElementById('progress-bar');
    const progressFill=shadow.getElementById('progress-fill');
    if(progressBar && progressFill){
      if(batchHere && summary && !summary.finished && (running || summary.counts.remaining || summary.counts.waiting || summary.counts.active)){
        progressBar.hidden=false;
        progressBar.classList.remove('is-indeterminate');
        progressBar.setAttribute('aria-valuenow',String(batchPct));
        progressBar.setAttribute('aria-valuemin','0');
        progressBar.setAttribute('aria-valuemax','100');
        progressFill.style.width=`${batchPct}%`;
      }else if(scanning){
        progressBar.hidden=false;
        progressBar.classList.add('is-indeterminate');
        progressBar.removeAttribute('aria-valuenow');
        progressFill.style.width='38%';
      }else{
        progressBar.hidden=true;
        progressBar.classList.remove('is-indeterminate');
        progressFill.style.width='0%';
      }
    }

    const rangeBtn=shadow.getElementById('range');
    rangeBtn.disabled=!!pending;
    rangeBtn.setAttribute('aria-pressed',String(picking));
    rangeBtn.title=picking?'Cancel range selection':'Pick a start and end video across pages';
    setButtonContent('range',picking?'x':'list-video',picking?'Cancel range':'Pick range');

    const newBtn=shadow.getElementById('new');
    newBtn.disabled=!!pending;
    newBtn.title='Select all videos not downloaded yet (skips already downloaded)';
    setButtonContent('new','check-check','All new');

    const clearBtn=shadow.getElementById('clear');
    clearBtn.disabled=!!pending || !view.videos.length;
    clearBtn.title='Clear selected videos';
    setButtonContent('clear','x','Clear');

    const qualitySelect=shadow.getElementById('quality');
    const desiredQuality=normalizeQuality(saved[PROFILE_QUALITY_KEY]);
    if(qualitySelect && qualitySelect.value!==desiredQuality && document.activeElement!==qualitySelect && shadow.activeElement!==qualitySelect){
      qualitySelect.value=desiredQuality;
    }

    const batchStatus=shadow.getElementById('batch-status');batchStatus.hidden=!summary;if(summary)text('batch-status',summary.text);
    const controllable=batchHere && !['cancelled','cancelling'].includes(batch.status);
    const pauseButton=shadow.getElementById('batch-pause');
    pauseButton.hidden=!controllable || !(batch.batchPaused || summary?.counts.remaining || summary?.counts.waiting || summary?.counts.active);
    pauseButton.disabled=!!pending;
    setButtonContent('batch-pause',batch?.batchPaused?'play':'pause',batch?.batchPaused?'Resume batch':'Pause batch');
    const retryButton=shadow.getElementById('batch-retry');
    retryButton.hidden=!controllable || !summary?.counts.failed;
    retryButton.disabled=!!pending || !!batch?.batchPaused;
    setButtonContent('batch-retry','rotate-cw','Retry failed');

    const downloadBtn=shadow.getElementById('download');
    downloadBtn.disabled=!!pending || !view.complete || !view.videos.length || !sameScan || scan.status!=='complete' || running;
    const downloadLabel=scanning
      ? 'Scanning pages…'
      : picking
        ? 'Finish range'
        : !view.videos.length
          ? 'Select videos'
          : `Download ${view.videos.length} video${view.videos.length===1?'':'s'}`;
    setButtonContent('download','download',downloadLabel);

    const cancelBtn=shadow.getElementById('cancel');
    cancelBtn.hidden=!batchTasks && !(batchHere && running);
    setButtonContent('cancel','trash-2',`Cancel batch & downloads${batchTasks?' ('+batchTasks+')':''}`);
    cancelBtn.disabled=!!pending || batch?.status==='cancelling';
  }

  const onDocumentClick=event=>{
    if(!mounted || !host || event.composedPath().includes(host))return;
    const target=event.target instanceof Element ? event.target : event.target?.parentElement;
    if(!target)return;
    const entry=[...cards].find(([card])=>card.contains(target));if(!entry)return;
    const [,button]=entry;
    const picking=selection?.mode==='range' && !selection.end;
    if(!picking && !target.closest('.mediaflow-pick-tick'))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(pending || button.disabled)return;
    const video=profile?.videos?.find(video=>videoKey(video.url)===button.dataset.videoKey);
    if(video)select({type:picking?'pick':'toggle',key:videoKey(video.url)},video);
  };

  const onStorageChanged=(changes,area)=>{
    if(area!=='local' || !mounted)return;
    let changed=false;
    for(const key of ['profileScanState','profileSelectionState','m3u8DownloadHistory','profileBatchState',PROFILE_QUALITY_KEY])if(changes[key]){saved[key]=changes[key].newValue;changed=true;}
    if(changes.downloadQueueState){
      const next=changes.downloadQueueState.newValue;
      if(storageSignature(saved.downloadQueueState)!==storageSignature(next))changed=true;
      saved.downloadQueueState=next;
    }
    if(changed)refresh();
  };

  const onSocialItems=event=>{
    if(!mounted || !isSocialProfile())return;
    const detail=event?.detail;
    if(!detail || !Array.isArray(detail.items) || !detail.items.length)return;
    chrome.runtime?.sendMessage?.({
      type:'profile-social-append',
      profileUrl:detail.profileUrl || location.href,
      profileName:detail.profileName || socialProfileHandle(location.href),
      platform:detail.platform || socialProfilePlatform(location.href),
      items:detail.items
    })?.catch?.(()=>{});
  };

  function unmount() {
    clearTimeout(refreshTimer);refreshTimer=0;
    stopAutoScroll();
    observer?.disconnect();observer=null;
    document.removeEventListener('click',onDocumentClick,true);
    document.removeEventListener('mediaflow-social-profile-items',onSocialItems);
    try{chrome.storage?.onChanged?.removeListener?.(onStorageChanged);}catch{}
    clearCards();
    host?.remove();host=null;shadow=null;
    style?.remove();style=null;
    saved={};profile=null;selection=null;view=null;
    mounted=false;
  }

  async function mount() {
    if(mounted || !supported())return;
    if(mounting)return mounting;
    mounting=(async()=>{
      if(document.readyState==='loading')await new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true}));
      if(!supported() || mounted || document.getElementById('mediaflow-profile-picker'))return;
      const loaded=await chrome.storage.local.get(['profileScanState','profileSelectionState','m3u8DownloadHistory','profileBatchState','downloadQueueState',PROFILE_QUALITY_KEY]);
      if(!supported() || mounted || document.getElementById('mediaflow-profile-picker'))return;
      saved=loaded || {};
      host=document.createElement('div');host.id='mediaflow-profile-picker';host.hidden=true;
      shadow=host.attachShadow({mode:'open'});
      shadow.innerHTML=`<style>
        :host{all:initial;position:fixed;bottom:16px;right:16px;z-index:2147483647;font:12px/1.45 Inter,-apple-system,BlinkMacSystemFont,'Segoe UI Variable','Segoe UI',system-ui,sans-serif;color:#fafafa;color-scheme:dark;-webkit-font-smoothing:antialiased;width:368px;max-width:calc(100vw - 32px)}
        *{box-sizing:border-box}.mf-icon{width:14px;height:14px;vertical-align:middle;flex-shrink:0}
        section{background:#0f0f12;border:1px solid rgba(255,255,255,0.14);border-radius:10px;padding:12px 14px;box-shadow:0 16px 40px rgba(0,0,0,0.55),0 2px 8px rgba(0,0,0,0.32)}
        header{display:flex;align-items:center;justify-content:space-between;gap:8px}
        .toolbar-brand{display:flex;align-items:center;gap:9px;min-width:0}
        .toolbar-brand>.mf-icon{width:26px;height:26px;padding:5px;background:#18181d;border:1px solid rgba(255,255,255,0.10);border-radius:6px;color:#818cf8}
        .toolbar-brand>span{display:flex;flex-direction:column;min-width:0}
        .toolbar-brand strong{font-size:13px;font-weight:600;line-height:17px;letter-spacing:-0.015em;color:#fafafa}
        .toolbar-brand small{font-size:10px;color:#a1a1aa;line-height:13px;white-space:nowrap}
        .header-actions{display:flex;align-items:center;gap:5px;flex-shrink:0}
        .status-pill{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:600;line-height:14px;white-space:nowrap;border:1px solid rgba(255,255,255,0.12);background:#18181d;color:#d4d4d8;font-variant-numeric:tabular-nums}
        .status-pill[data-state=active]{border-color:rgba(129,140,248,0.45);background:rgba(99,102,241,0.18);color:#c7d2fe}
        .status-pill[data-state=ready]{border-color:rgba(52,211,153,0.4);background:rgba(16,185,129,0.14);color:#6ee7b7}
        .status-pill[data-state=done]{border-color:rgba(52,211,153,0.4);background:rgba(16,185,129,0.16);color:#a7f3d0}
        .status-pill[data-state=picking]{border-color:rgba(251,191,36,0.45);background:rgba(245,158,11,0.16);color:#fde68a}
        .status-pill[data-state=warning]{border-color:rgba(251,191,36,0.42);background:rgba(245,158,11,0.14);color:#fcd34d}
        .status-pill[data-state=waiting]{border-color:rgba(148,163,184,0.35);background:rgba(148,163,184,0.12);color:#cbd5e1}
        button,select{font:inherit;display:inline-flex;align-items:center;justify-content:center;gap:5px;color:#fafafa;background:#18181d;border:1px solid rgba(255,255,255,0.12);border-radius:6px;padding:4px 9px;cursor:pointer;min-height:28px;transition:background-color 140ms ease,border-color 140ms ease}
        button:hover:not(:disabled),select:hover:not(:disabled){background:#202027;border-color:rgba(255,255,255,0.20)}
        button:focus-visible,select:focus-visible{outline:2px solid #818cf8;outline-offset:2px}
        button:disabled,select:disabled{opacity:.45;cursor:default}
        select{background:#0c0c0f;color:#fafafa}
        select option{background:#121216;color:#fafafa}
        .toolbar-status{margin:10px 0 9px;padding:8px 10px;border-radius:8px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.07)}
        .status-top{display:flex;align-items:center;gap:7px;min-width:0}
        .toolbar-status p{margin:0;font-size:11px;line-height:15px;color:#fafafa;min-width:0;flex:1}
        .toolbar-status small{display:block;color:#a1a1aa;font-size:10px;margin-top:4px;font-variant-numeric:tabular-nums}
        .progress-bar{position:relative;height:3px;border-radius:999px;background:rgba(255,255,255,0.09);overflow:hidden;margin-top:7px}
        .progress-fill{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,#6366f1,#818cf8);transition:width 180ms ease}
        .progress-bar.is-indeterminate .progress-fill{position:absolute;top:0;left:0;width:38%;animation:mf-indeterminate 1.25s ease-in-out infinite}
        @keyframes mf-indeterminate{0%{transform:translateX(-110%)}100%{transform:translateX(280%)}}
        .batch-actions{margin-top:7px}.batch-actions button{font-size:11px}
        .row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
        .row-label{font-size:10px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:#71717a;margin-right:2px}
        .toolbar-selection{padding-bottom:10px}.toolbar-selection button{font-size:11px;background:#18181d}
        .toolbar-download{border-top:1px solid rgba(255,255,255,0.08);padding-top:10px;align-items:center;justify-content:space-between}
        .quality-label{display:flex;align-items:center;gap:7px;font-size:11px;color:#a1a1aa}.quality-label select{font-size:11px;max-width:132px}
        .primary{background:#5b5bd6;border-color:#6e6ee8;color:#ffffff;font-size:11px;font-weight:500;min-height:30px}
        .primary:hover:not(:disabled){background:#6e6ee8;border-color:#818cf8}
        button[aria-pressed=true]{border-color:rgba(129,140,248,0.55);color:#e0e7ff;background:rgba(99,102,241,0.22)}
        #error{color:#f87171;margin:8px 0 0;font-size:11px;overflow-wrap:anywhere}
        #cancel{flex-basis:100%;background:rgba(248,113,113,0.10);border-color:rgba(248,113,113,0.32);color:#f87171;font-size:11px}
        #cancel:hover:not(:disabled){background:rgba(248,113,113,0.18);border-color:rgba(248,113,113,0.48)}
        .icon-btn{display:grid;place-items:center;width:26px;height:26px;min-height:26px;padding:4px;background:transparent;border-color:transparent;color:#a1a1aa}
        .icon-btn:hover{background:#18181d;border-color:rgba(255,255,255,0.10);color:#fafafa}
        @media(prefers-contrast:more){section{border-color:#ffffff}button,select{border-color:#a1a1aa}}
        @media(prefers-reduced-motion:reduce){button,select,.progress-fill{transition:none}.progress-bar.is-indeterminate .progress-fill{animation:none;width:100%;opacity:0.65}}
        :host([hidden]),[hidden]{display:none!important}
      </style><section aria-label="MediaFlow batch video selection"><header><span class="toolbar-brand">${icon('list-video')}<span><strong>MediaFlow</strong><small>Creator batch download</small></span></span><div class="header-actions"><span id="header-pill" class="status-pill" data-state="idle">0 selected</span><button id="open-library" class="icon-btn" type="button" title="Open full Library view" aria-label="Open full Library view"></button><button id="close" class="icon-btn" type="button" aria-label="Minimize video selection" aria-expanded="true"></button></div></header>
        <div id="body"><div class="toolbar-status"><div class="status-top"><span id="state-badge" class="status-pill" data-state="idle">Idle</span><p id="hint" role="status"></p></div><small id="count"></small><small id="kind-badge" hidden></small><div id="progress-bar" class="progress-bar" role="progressbar" aria-label="Batch progress" hidden><span id="progress-fill" class="progress-fill"></span></div><small id="batch-status" role="status" hidden></small><div class="row batch-actions"><button id="batch-pause" type="button" hidden>Pause batch</button><button id="batch-retry" type="button" hidden>Retry failed</button></div></div><div class="row toolbar-selection"><span class="row-label">Selection</span><button id="range" type="button">Pick range</button><button id="new" type="button">All new</button><button id="clear" type="button">Clear</button><button id="auto-scroll" type="button" aria-pressed="false" hidden>Start auto-scroll</button></div>
        <div class="row toolbar-download"><label class="quality-label">Quality<select id="quality" aria-label="Download quality"><option value="240">240p</option><option value="360">360p</option><option value="480">480p</option><option value="720">720p</option><option value="1080">1080p</option><option value="1440">1440p (2K)</option><option value="2160">2160p (4K)</option><option value="best" selected>Best available</option></select></label><button id="download" type="button" class="primary">Select videos</button><button id="cancel" type="button" hidden>Cancel batch & downloads</button></div><p id="error" role="alert" hidden></p></div></section>`;
      style=document.createElement('style');style.id='mediaflow-selection-style';
      style.textContent=`.mediaflow-pick-card{position:relative!important}.mediaflow-pick-selected{outline:none!important;box-shadow:0 0 0 2px #5b5bd6!important;background-color:rgba(91,91,214,0.08)!important}.mediaflow-pick-tick{all:initial!important;box-sizing:border-box!important;display:inline-flex!important;align-items:center!important;gap:5px!important;position:absolute!important;top:8px!important;left:8px!important;z-index:1000!important;padding:5px 8px!important;border-radius:6px!important;background:rgba(12,12,15,0.88)!important;color:#fafafa!important;border:1px solid rgba(255,255,255,0.16)!important;font:600 11px/1.3 Inter,-apple-system,BlinkMacSystemFont,'Segoe UI Variable','Segoe UI',system-ui,sans-serif!important;-webkit-font-smoothing:antialiased!important;backdrop-filter:blur(8px)!important;-webkit-backdrop-filter:blur(8px)!important;cursor:pointer!important;box-shadow:0 3px 10px rgba(0,0,0,0.40)!important}.mediaflow-pick-tick .mf-icon{width:14px!important;height:14px!important;pointer-events:none!important;flex-shrink:0!important}.mediaflow-pick-tick:hover:not(:disabled){background:rgba(24,24,29,0.95)!important;border-color:rgba(255,255,255,0.28)!important}.mediaflow-pick-tick[aria-checked=true]{background:#5b5bd6!important;border-color:#818cf8!important;color:#ffffff!important}.mediaflow-pick-tick:focus-visible{outline:2px solid #818cf8!important;outline-offset:2px!important}.mediaflow-pick-tick:disabled{opacity:0.55!important;cursor:default!important}@media(prefers-reduced-transparency:reduce){.mediaflow-pick-tick{background:#0f0f12!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}.mediaflow-pick-tick[aria-checked=true]{background:#5b5bd6!important}}@media(prefers-contrast:more){.mediaflow-pick-tick{background:#09090b!important;border-color:#ffffff!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}.mediaflow-pick-tick[aria-checked=true]{background:#4f46e5!important;border-color:#ffffff!important}}`;
      document.documentElement.append(style);
      (document.body || document.documentElement).append(host);
      shadow.getElementById('open-library').innerHTML=icon('arrow-up-right');
      shadow.getElementById('open-library').onclick=()=>{
        chrome.runtime.sendMessage({type:'open-mediaflow-library'}).catch(()=>{});
      };
      shadow.getElementById('close').innerHTML=icon('chevron-down');
      shadow.getElementById('close').onclick=()=>{const body=shadow.getElementById('body');body.hidden=!body.hidden;shadow.getElementById('close').innerHTML=icon(body.hidden?'chevron-left':'chevron-down');shadow.getElementById('close').setAttribute('aria-expanded',String(!body.hidden));};
      shadow.getElementById('range').onclick=()=>{
        const picking=selection?.mode==='range' && !selection.end;
        select({type:picking?'clear':'range'});
      };
      for(const type of ['new','clear'])shadow.getElementById(type).onclick=()=>select({type});
      shadow.getElementById('auto-scroll').onclick=toggleAutoScroll;
      const qualitySelect=shadow.getElementById('quality');
      qualitySelect.value=normalizeQuality(saved[PROFILE_QUALITY_KEY]);
      qualitySelect.onchange=()=>{
        const next=normalizeQuality(qualitySelect.value);
        saved[PROFILE_QUALITY_KEY]=next;
        chrome.storage?.local?.set?.({[PROFILE_QUALITY_KEY]:next})?.catch?.(()=>{});
      };
      shadow.getElementById('download').onclick=async()=>{
        pending++;refresh();error('');
        try{await send({type:'profile-batch-selected',profileUrl:location.href,quality:shadow.getElementById('quality').value});}
        catch(e){error(e.message);}finally{pending--;refresh();}
      };
      shadow.getElementById('cancel').onclick=async()=>{
        pending++;refresh();
        try{await send({type:'profile-batch-cancel',profileKey:profileKey(location.href),batchId:saved.profileBatchState?.id});}
        catch(e){error(e.message);}finally{pending--;refresh();}
      };
      for(const [id,action] of [['batch-pause',()=>saved.profileBatchState?.batchPaused?'resume':'pause'],['batch-retry',()=>'retry-failed']])shadow.getElementById(id).onclick=async()=>{
        pending++;refresh();error('');
        try{await send({type:'profile-batch-'+action(),batchId:saved.profileBatchState?.id});}
        catch(e){error(e.message);}finally{pending--;refresh();}
      };
      document.addEventListener('click',onDocumentClick,true);
      document.addEventListener('mediaflow-social-profile-items',onSocialItems);
      chrome.storage?.onChanged?.addListener?.(onStorageChanged);
      observer=new MutationObserver(changes=>{
        if(changes.every(change=>host?.contains(change.target) || change.target.closest?.('.mediaflow-pick-tick')))return;
        clearTimeout(refreshTimer);refreshTimer=setTimeout(refresh,150);
      });
      if(document.body)observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['href']});
      mounted=true;
      refresh();
    })().finally(()=>{mounting=null;});
    return mounting;
  }

  function syncRoute() {
    if(supported()){
      if(mounted)refresh();
      else return mount();
    }else if(mounted){
      unmount();
    }
    return undefined;
  }

  window.addEventListener('popstate',syncRoute);
  window.addEventListener('hashchange',syncRoute);
  window.navigation?.addEventListener?.('currententrychange',syncRoute);
  document.addEventListener('yt-navigate-finish',syncRoute);
  if(supported())await mount();
}
