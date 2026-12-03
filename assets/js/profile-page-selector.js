import {parseProfileDocument,profileVideoElements} from './profile-scanner.js';
import {profileKey,videoKey,downloadedRecord} from './video-details.js';
import {selectionView,rangeHint} from './profile-selection.js';
import {icon} from './icons.js';
import {batchProgress} from './batch-progress.js';

// Isolated-world UI: no page scripts run and no page global is trusted.
export async function installProfilePageSelector() {
  if (window.top !== window || document.getElementById('mediaflow-profile-picker')) return;
  if(window.__mediaflowProfilePickerInstalling)return;
  window.__mediaflowProfilePickerInstalling=true;
  if (document.readyState === 'loading') await new Promise(resolve => document.addEventListener('DOMContentLoaded',resolve,{once:true}));
  if(document.getElementById('mediaflow-profile-picker'))return;
  const host=document.createElement('div');host.id='mediaflow-profile-picker';host.hidden=true;
  const shadow=host.attachShadow({mode:'open'});
  shadow.innerHTML=`<style>
    :host{all:initial;position:fixed;bottom:16px;right:16px;z-index:2147483647;font:12px/1.45 Inter,-apple-system,BlinkMacSystemFont,'Segoe UI Variable','Segoe UI',system-ui,sans-serif;color:#fafafa;color-scheme:dark;-webkit-font-smoothing:antialiased;width:360px;max-width:calc(100vw - 32px)}
    *{box-sizing:border-box}.mf-icon{width:14px;height:14px;vertical-align:middle;flex-shrink:0}
    section{background:#0f0f12;border:1px solid rgba(255,255,255,0.14);border-radius:10px;padding:12px 14px;box-shadow:0 16px 40px rgba(0,0,0,0.55),0 2px 8px rgba(0,0,0,0.32)}
    header{display:flex;align-items:center;justify-content:space-between;gap:12px}
    .toolbar-brand{display:flex;align-items:center;gap:9px}
    .toolbar-brand>.mf-icon{width:26px;height:26px;padding:5px;background:#18181d;border:1px solid rgba(255,255,255,0.10);border-radius:6px;color:#818cf8}
    .toolbar-brand>span{display:flex;flex-direction:column}
    .toolbar-brand strong{font-size:13px;font-weight:600;line-height:17px;letter-spacing:-0.015em;color:#fafafa}
    .toolbar-brand small{font-size:10px;color:#a1a1aa;line-height:13px}
    button,select{font:inherit;color:#fafafa;background:#18181d;border:1px solid rgba(255,255,255,0.12);border-radius:6px;padding:4px 9px;cursor:pointer;min-height:28px;transition:background-color 140ms ease,border-color 140ms ease}
    button:hover:not(:disabled),select:hover:not(:disabled){background:#202027;border-color:rgba(255,255,255,0.20)}
    button:focus-visible,select:focus-visible{outline:2px solid #818cf8;outline-offset:2px}
    button:disabled,select:disabled{opacity:.45;cursor:default}
    select{background:#0c0c0f;color:#fafafa}
    select option{background:#121216;color:#fafafa}
    .toolbar-status{padding:9px 0 8px}
    .toolbar-status p{margin:0;font-size:11px;line-height:16px;color:#fafafa}
    .toolbar-status small{display:block;color:#a1a1aa;font-size:10px;margin-top:3px;font-variant-numeric:tabular-nums}
    .batch-actions{margin-top:6px}.batch-actions button{font-size:11px}
    .row{display:flex;flex-wrap:wrap;gap:6px}
    .toolbar-selection{padding-bottom:10px}.toolbar-selection button{font-size:11px;background:#18181d}
    .toolbar-download{border-top:1px solid rgba(255,255,255,0.08);padding-top:10px;align-items:center;justify-content:space-between}
    .quality-label{display:flex;align-items:center;gap:7px;font-size:11px;color:#a1a1aa}.quality-label select{font-size:11px;max-width:130px}
    .primary{background:#5b5bd6;border-color:#6e6ee8;color:#ffffff;font-size:11px;font-weight:500;min-height:30px}
    .primary:hover:not(:disabled){background:#6e6ee8;border-color:#818cf8}
    button[aria-pressed=true]{border-color:rgba(129,140,248,0.55);color:#e0e7ff;background:rgba(99,102,241,0.22)}
    #error{color:#f87171;margin:8px 0 0;font-size:11px;overflow-wrap:anywhere}
    #cancel{flex-basis:100%;background:rgba(248,113,113,0.10);border-color:rgba(248,113,113,0.32);color:#f87171;font-size:11px}
    #cancel:hover:not(:disabled){background:rgba(248,113,113,0.18);border-color:rgba(248,113,113,0.48)}
    #close{display:grid;place-items:center;width:26px;height:26px;min-height:26px;padding:4px;background:transparent;border-color:transparent;color:#a1a1aa}
    #close:hover{background:#18181d;border-color:rgba(255,255,255,0.10);color:#fafafa}
    @media(prefers-contrast:more){section{border-color:#ffffff}button,select{border-color:#a1a1aa}}
    @media(prefers-reduced-motion:reduce){button,select{transition:none}}
    :host([hidden]),[hidden]{display:none!important}
  </style><section aria-label="MediaFlow batch video selection"><header><span class="toolbar-brand">${icon('list-video')}<span><strong>MediaFlow</strong><small>Profile selection</small></span></span><button id="close" aria-label="Minimize video selection" aria-expanded="true"></button></header>
    <div id="body"><div class="toolbar-status"><p id="hint" role="status"></p><small id="count"></small><small id="batch-status" role="status" hidden></small><div class="row batch-actions"><button id="batch-pause" hidden>Pause batch</button><button id="batch-retry" hidden>Retry failed</button></div></div><div class="row toolbar-selection"><button id="range">Select range</button><button id="new">Select new</button><button id="clear">Clear</button></div>
    <div class="row toolbar-download"><label class="quality-label">Quality<select id="quality" aria-label="Download quality"><option value="240">240p</option><option value="480">480p</option><option value="720">720p</option><option value="1080">1080p</option><option value="best" selected>Best available</option></select></label><button id="download" class="primary">Batch download</button><button id="cancel" hidden>Cancel batch & downloads</button></div><p id="error" role="alert" hidden></p></div></section>`;
  const style=document.createElement('style');style.id='mediaflow-selection-style';
  style.textContent=`.mediaflow-pick-card{position:relative!important}.mediaflow-pick-selected{outline:none!important;box-shadow:0 0 0 2px #5b5bd6!important;background-color:rgba(91,91,214,0.08)!important}.mediaflow-pick-tick{all:initial!important;box-sizing:border-box!important;display:inline-flex!important;align-items:center!important;gap:5px!important;position:absolute!important;top:8px!important;left:8px!important;z-index:1000!important;padding:5px 8px!important;border-radius:6px!important;background:rgba(12,12,15,0.88)!important;color:#fafafa!important;border:1px solid rgba(255,255,255,0.16)!important;font:600 11px/1.3 Inter,-apple-system,BlinkMacSystemFont,'Segoe UI Variable','Segoe UI',system-ui,sans-serif!important;-webkit-font-smoothing:antialiased!important;backdrop-filter:blur(8px)!important;-webkit-backdrop-filter:blur(8px)!important;cursor:pointer!important;box-shadow:0 3px 10px rgba(0,0,0,0.40)!important}.mediaflow-pick-tick .mf-icon{width:14px!important;height:14px!important;pointer-events:none!important;flex-shrink:0!important}.mediaflow-pick-tick:hover:not(:disabled){background:rgba(24,24,29,0.95)!important;border-color:rgba(255,255,255,0.28)!important}.mediaflow-pick-tick[aria-checked=true]{background:#5b5bd6!important;border-color:#818cf8!important;color:#ffffff!important}.mediaflow-pick-tick:focus-visible{outline:2px solid #818cf8!important;outline-offset:2px!important}.mediaflow-pick-tick:disabled{opacity:0.55!important;cursor:default!important}@media(prefers-reduced-transparency:reduce){.mediaflow-pick-tick{background:#0f0f12!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}.mediaflow-pick-tick[aria-checked=true]{background:#5b5bd6!important}}@media(prefers-contrast:more){.mediaflow-pick-tick{background:#09090b!important;border-color:#ffffff!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}.mediaflow-pick-tick[aria-checked=true]{background:#4f46e5!important;border-color:#ffffff!important}}`;
  document.documentElement.append(style);document.body.append(host);
  let saved=await chrome.storage.local.get(['profileScanState','profileSelectionState','m3u8DownloadHistory','profileBatchState','downloadQueueState']);
  let cards=new Map(),profile,selection,view,pending=0,refreshTimer,scanRequest=false;
  const text=(id,value)=>{const node=shadow.getElementById(id);if(node.textContent!==value)node.textContent=value;};
  const error=message=>{text('error',message);shadow.getElementById('error').hidden=!message;};
  const supported=()=>/^\/(?:models?|pornstar|channels?|users?|profiles?|creators?)\/[^/]+(?:\/|$)/i.test(location.pathname);
  async function send(message) {
    const response=await chrome.runtime.sendMessage(message);
    if(!response?.success)throw Error(response?.error || 'Unable to update batch selection');
    return response;
  }
  async function ensureScan() {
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
  function refresh() {
    clearTimeout(refreshTimer);
    host.hidden=!supported();
    if(host.hidden){for(const [card,button]of cards){card.classList.remove('mediaflow-pick-card','mediaflow-pick-selected');button.remove();}cards.clear();return;}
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
    text('hint',rangeHint(selection,view));
    text('count',`${view.videos.length} selected · ${scanning?'Scanning all pages…':sameScan?`${scan.pagesScanned || 0} pages scanned`:'Choose videos to scan all pages'}`);
    for(const id of ['range','new','clear'])shadow.getElementById(id).disabled=!!pending;
    shadow.getElementById('range').setAttribute('aria-pressed',String(selection?.mode==='range' && !selection.end));
    const batch=saved.profileBatchState,batchHere=batch?.profileKey===key;
    const running=batch && (['running','cancelling'].includes(batch.status) || !!batch.batchPaused);
    const tasks=saved.downloadQueueState?.tasks || [],batchTasks=batchHere?tasks.filter(task=>task.batchId===batch.id).length:0;
    const summary=batchHere?batchProgress(batch,tasks,history):null;
    const batchStatus=shadow.getElementById('batch-status');batchStatus.hidden=!summary;if(summary)text('batch-status',summary.text);
    const controllable=batchHere && !['cancelled','cancelling'].includes(batch.status);
    const pauseButton=shadow.getElementById('batch-pause');pauseButton.hidden=!controllable || !(batch.batchPaused || summary?.counts.remaining || summary?.counts.waiting || summary?.counts.active);pauseButton.disabled=!!pending;text('batch-pause',batch?.batchPaused?'Resume batch':'Pause batch');
    const retryButton=shadow.getElementById('batch-retry');retryButton.hidden=!controllable || !summary?.counts.failed;retryButton.disabled=!!pending || !!batch?.batchPaused;
    shadow.getElementById('download').disabled=!!pending || !view.complete || !view.videos.length || !sameScan || scan.status!=='complete' || running;
    text('download',`Batch download (${view.videos.length})`);
    shadow.getElementById('cancel').hidden=!batchTasks && !(batchHere && running);
    text('cancel',`Cancel batch & downloads${batchTasks?' ('+batchTasks+')':''}`);
    shadow.getElementById('cancel').disabled=!!pending || batch?.status==='cancelling';
  }
  shadow.getElementById('close').innerHTML=icon('chevron-down');
  shadow.getElementById('close').onclick=()=>{const body=shadow.getElementById('body');body.hidden=!body.hidden;shadow.getElementById('close').innerHTML=icon(body.hidden?'chevron-left':'chevron-down');shadow.getElementById('close').setAttribute('aria-expanded',String(!body.hidden));};
  for(const type of ['range','new','clear'])shadow.getElementById(type).onclick=()=>select({type});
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
  for(const [id,action] of [['batch-pause',()=>saved.profileBatchState?.batchPaused?'resume':'pause'],['batch-retry',()=> 'retry-failed']])shadow.getElementById(id).onclick=async()=>{
    pending++;refresh();error('');
    try{await send({type:'profile-batch-'+action(),batchId:saved.profileBatchState?.id});}
    catch(e){error(e.message);}finally{pending--;refresh();}
  };
  document.addEventListener('click',event=>{
    if(event.composedPath().includes(host))return;
    const target=event.target instanceof Element ? event.target : event.target.parentElement;
    const entry=[...cards].find(([card])=>card.contains(target));if(!entry)return;
    const [card,button]=entry;
    const picking=selection?.mode==='range' && !selection.end;
    if(!picking && !target.closest('.mediaflow-pick-tick'))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(pending || button.disabled)return;
    const video=profile.videos.find(video=>videoKey(video.url)===button.dataset.videoKey);
    if(video)select({type:picking?'pick':'toggle',key:videoKey(video.url)},video);
  },true);
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area!=='local')return;
    let changed=false;
    for(const key of ['profileScanState','profileSelectionState','m3u8DownloadHistory','profileBatchState'])if(changes[key]){saved[key]=changes[key].newValue;changed=true;}
    if(changes.downloadQueueState){
      const shape=value=>JSON.stringify((value?.tasks || []).map(task=>[task.id,task.batchId,task.status]));
      const next=changes.downloadQueueState.newValue;
      if(shape(saved.downloadQueueState)!==shape(next))changed=true;
      saved.downloadQueueState=next;
    }
    if(changed)refresh();
  });
  const observer=new MutationObserver(changes=>{
    if(changes.every(change=>host.contains(change.target) || change.target.closest?.('.mediaflow-pick-tick')))return;
    clearTimeout(refreshTimer);refreshTimer=setTimeout(refresh,150);
  });
  observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['href']});
  window.addEventListener('popstate',refresh);
  refresh();
}
