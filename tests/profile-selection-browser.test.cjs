const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const runtime=process.env.CODEX_NODE_MODULES || 'C:/Users/vishv/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules';
const {chromium}=require(path.join(runtime,'playwright'));
const root=path.resolve(__dirname,'..');
const card=i=>`<li class="videoBox" data-video-id="${i}"><div class="thumbnail"><a href="/view_video.php?viewkey=${i}"><div class="poster">Video ${i}</div></a></div><a class="title" href="/view_video.php?viewkey=${i}"><span>Video ${i}</span></a></li>`;
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  res.setHeader('Cache-Control','no-store');
  if(url.pathname==='/background-test'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Coordinator test</title>');return;}
  if(url.pathname==='/model/creator/videos'){
    const page=Number(url.searchParams.get('page')||1);
    res.setHeader('Content-Type','text/html');
    res.end(`<!doctype html><meta charset="utf-8"><title>Creator videos</title><style>body{font:16px system-ui;background:#101827;color:#eef2ff;margin:32px}ul{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;list-style:none;padding:0}li{border:1px solid #52617a;border-radius:10px;overflow:hidden}a{color:inherit;text-decoration:none}a span{display:block;padding:12px}.poster{background:linear-gradient(140deg,#3730a3,#0e7490);height:155px;display:grid;place-items:center;font-size:24px}.pagination{display:flex;gap:22px}</style><h1 class="profileUserName">Test Creator</h1><p>Creator listing · page ${page}</p><ul class="videoUList">${Array.from({length:6},(_,i)=>card((page-1)*6+i)).join('')}</ul><nav class="pagination">${[1,2,3].map(i=>`<a href="?page=${i}">${i}</a>`).join('')}</nav><script type="module">import {installProfilePageSelector} from '/assets/js/profile-page-selector.js';import {installDownloadBadges} from '/assets/js/download-badges.js';installDownloadBadges();Promise.all([installProfilePageSelector(),installProfilePageSelector()]);</script>`);return;
  }
  if(url.pathname==='/view_video.php'){res.setHeader('Content-Type','text/html');res.end('var flashvars_123 = '+JSON.stringify({video_title:'Video '+url.searchParams.get('viewkey'),mediaDefinitions:[{format:'hls',quality:720,videoUrl:'/playlist.m3u8'}]})+';');return;}
  if(url.pathname==='/playlist.m3u8'){res.end('#EXTM3U\n#EXTINF:1,\nsegment.ts\n#EXT-X-ENDLIST');return;}
  const file=path.resolve(root,'.'+decodeURIComponent(url.pathname));
  if(!file.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
  try{res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.png')?'image/png':'text/html');res.end(fs.readFileSync(file));}catch{res.writeHead(404);res.end();}
});
let browser;
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  const context=await browser.newContext({viewport:{width:1100,height:850}});
  let background;
  await context.exposeBinding('sendToCoordinator',async(source,message)=>background.evaluate(message=>window.dispatchCommand(message),message));
  await context.addInitScript(({origin})=>{
    const changed=[],localChanged=[],runtimeListeners=[];
    const event=()=>({addListener(){},removeListener(){}});
    const values=()=>JSON.parse(localStorage.getItem('mediaflow-test-storage')||'{}');
    window.readTestValues=values;
    function notify(changes){for(const listener of localChanged)listener(changes);for(const listener of changed)listener(changes,'local');}
    const local={onChanged:{addListener:fn=>localChanged.push(fn)},async get(keys){const all=values();return Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(key=>[key,all[key]]).filter(([,value])=>value!==undefined));},async set(patch){const all=values(),changes={};for(const [key,value]of Object.entries(patch)){changes[key]={oldValue:all[key],newValue:structuredClone(value)};all[key]=value;}localStorage.setItem('mediaflow-test-storage',JSON.stringify(all));notify(changes);}};
    window.addEventListener('storage',event=>{
      if(event.key!=='mediaflow-test-storage')return;
      const previous=JSON.parse(event.oldValue||'{}'),next=JSON.parse(event.newValue||'{}'),changes={};
      for(const key of new Set([...Object.keys(previous),...Object.keys(next)]))if(JSON.stringify(previous[key])!==JSON.stringify(next[key]))changes[key]={oldValue:previous[key],newValue:next[key]};
      notify(changes);
    });
    window.testStorage=local;
    window.dispatchCommand=message=>new Promise(resolve=>{for(const listener of runtimeListeners)if(listener(message,{id:'range-test'},resolve))return;resolve({success:false,error:'Unknown command'});});
    const sendMessage=async(message,callback)=>{
      let result;
      if(message.type==='profile-parse-html'){
        const {parseProfileDocument}=await import('/assets/js/profile-scanner.js');
        result={ok:true,result:parseProfileDocument(new DOMParser().parseFromString(message.html,'text/html'),message.pageUrl)};
      }else if(['profile-scan-keepalive','download-task-error','download-task-complete','revoke-blob-url'].includes(message.type))result={ok:true};
      else if(message.type==='check-visited-videos'){
        const {videoKey}=await import('/assets/js/video-details.js');
        const stored=(await local.get('mediaflowVisitedVideos')).mediaflowVisitedVideos?.keys || [];
        const known=new Set(stored);
        result={success:true,visitedKeys:(message.urls || []).map(u=>videoKey(u)).filter(k=>k && known.has(k))};
      }
      else result=await window.sendToCoordinator(message);
      callback?.(result);return result;
    };
    window.chrome={i18n:{getMessage:()=>''},runtime:{id:'range-test',sendMessage,onMessage:{addListener:fn=>runtimeListeners.push(fn)}},storage:{local,onChanged:{addListener:fn=>changed.push(fn)}},
      offscreen:{hasDocument:async()=>true},declarativeNetRequest:{updateSessionRules:async()=>{}},downloads:{onChanged:event(),search:async()=>[],cancel:async()=>{}},
      tabs:{query:(query,cb)=>cb([{id:1,url:origin+'/model/creator/videos',title:'Creator'}]),sendMessage:(id,message,cb)=>cb({videoInfos:[]})}};
  },{origin});
  background=await context.newPage();await background.goto(origin+'/background-test');
  await background.evaluate(async({origin})=>{
    const {videoKey}=await import('/assets/js/video-details.js');
    await testStorage.set({
      'download-settings':{maxConcurrentTasks:1},
      m3u8DownloadHistory:{records:[{id:'downloaded',pageUrl:origin+'/view_video.php?viewkey=4'}]},
      mediaflowVisitedVideos:{keys:[videoKey(origin+'/view_video.php?viewkey=1')]}
    });
    const {installQueueManager}=await import('/assets/js/queue-manager.js');
    const {queueStorage,historyStorage,settingsStorage}=await import('/assets/js/storage.js');
    class PendingHls{constructor(callbacks){this.callbacks=callbacks;}start(){}getBytesReceived(){return 0;}async destroy(){}async pauseSoft(){}}
    window.manager=installQueueManager({queueStorage,historyStorage,settingsStorage,HlsDownloader:PendingHls,registerBlob(){},bindBlob(){},clearBlob(){},formatFilename:value=>value,withSubdir:value=>value});
    await manager.ready;
  },{origin});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+'/model/creator/videos');
  await page.waitForSelector('.mediaflow-pick-tick');
  await page.waitForFunction(()=>document.querySelectorAll('.mediaflow-download-status').length===2);
  assert.equal(await page.locator('[data-video-id="4"] .mediaflow-download-status').getAttribute('data-status'),'downloaded');
  assert.equal(await page.locator('[data-video-id="1"] .mediaflow-download-status').getAttribute('data-status'),'visited');
  assert.equal(await page.locator('[data-video-id="0"] .mediaflow-download-status').count(),0,'unvisited cards show no tick');
  await page.evaluate(()=>{window.originalBadgeIcon=document.querySelector('.mediaflow-download-status').firstElementChild;dispatchEvent(new Event('scroll'));});
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(()=>window.originalBadgeIcon===document.querySelector('.mediaflow-download-status').firstElementChild),true,'unchanged badges must not rebuild their SVG on every refresh');
  await page.evaluate(async()=>{
    window.queueBackup=(await testStorage.get('downloadQueueState')).downloadQueueState;
    await testStorage.set({downloadQueueState:{tasks:[{id:'progress-fixture',status:'paused',cachedBytes:0}]}});
  });
  await page.waitForTimeout(400);
  await page.evaluate(()=>{
    window.tickChanges=0;
    window.tickObserver=new MutationObserver(changes=>{tickChanges+=changes.length;});
    tickObserver.observe(document.querySelector('.mediaflow-pick-tick'),{attributes:true,attributeFilter:['aria-checked']});
  });
  await page.evaluate(async()=>{for(let i=1;i<=10;i++)await testStorage.set({downloadQueueState:{tasks:[{id:'progress-fixture',status:'paused',cachedBytes:i}]}});});
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(()=>tickChanges),0,'byte-only queue updates must not rebuild profile controls');
  await page.evaluate(async()=>{tickObserver.disconnect();await testStorage.set({downloadQueueState:queueBackup});});
  assert.equal(await page.locator('li.videoBox').evaluateAll(cards=>cards.every(card=>{
    const id=card.getAttribute('data-video-id');
    const count=card.querySelectorAll('.mediaflow-download-status').length;
    if(id==='1' || id==='4')return count===1 && Boolean(card.querySelector('.thumbnail .mediaflow-download-status'));
    return count===0 && !card.querySelector('.mediaflow-status-owner');
  })),true,'visited/downloaded videos have one status on thumbnail and unvisited have none');
  await page.evaluate(async()=>{
    window.badgeHistoryBackup=(await testStorage.get('m3u8DownloadHistory')).m3u8DownloadHistory;
    window.badgeVisitedBackup=(await testStorage.get('mediaflowVisitedVideos')).mediaflowVisitedVideos;
    const video='/view_video.php?viewkey=badge-duplicate',other='/view_video.php?viewkey=badge-other';
    document.querySelector('.videoUList').insertAdjacentHTML('beforeend',`
      <li class="videoBox" id="badge-split-1"><div data-video-id="thumb-one"><a href="${video}"><img src="/icon-34.png"></a></div><span data-video-id="title-one"><a href="${video}">First title</a></span></li>
      <li class="videoBox" id="badge-split-2"><div data-video-id="thumb-two"><a href="${video}"><picture><img src="/icon-34.png"></picture></a></div><span data-video-id="title-two"><a href="${video}">Same video elsewhere</a></span></li>
      <li class="videoBox" id="badge-nested"><div class="video-card" data-video-id="nested"><a href="${video}"><img src="/icon-34.png"></a></div><a href="${video}">Nested card title</a></li>
      <li class="videoBox" id="badge-other"><div data-video-id="other"><a href="${other}"><img src="/icon-34.png"></a></div><a href="${other}">Other video</a></li>`);
  });
  const badgeCards=['badge-split-1','badge-split-2','badge-nested'];
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(ids=>ids.every(id=>document.querySelectorAll('#'+id+' .mediaflow-download-status').length===0),[...badgeCards,'badge-other']),true,'unvisited split cards start with no badge');
  await page.evaluate(async()=>{
    const {videoKey}=await import('/assets/js/video-details.js');
    await testStorage.set({mediaflowVisitedVideos:{keys:[...(badgeVisitedBackup?.keys || []),videoKey(location.origin+'/view_video.php?viewkey=badge-duplicate')]}});
  });
  await page.waitForFunction(ids=>ids.every(id=>document.querySelector('#'+id+' .mediaflow-download-status')?.dataset.status==='visited'),badgeCards);
  assert.equal(await page.evaluate(ids=>ids.every(id=>{const card=document.getElementById(id),image=card.querySelector('img'),owner=image.parentElement.matches('picture')?image.parentElement.parentElement:image.parentElement;return owner.contains(card.querySelector('.mediaflow-download-status'));}),badgeCards),true,'the single status belongs to the thumbnail');
  assert.equal(await page.locator('#badge-other .mediaflow-download-status').count(),0,'other unvisited videos stay without a badge');
  await page.evaluate(async()=>testStorage.set({m3u8DownloadHistory:{records:[...badgeHistoryBackup.records,{id:'badge-test',pageUrl:location.origin+'/view_video.php?viewkey=badge-duplicate'}]}}));
  await page.waitForFunction(()=>['badge-split-1','badge-split-2','badge-nested'].every(id=>document.querySelector('#'+id+' .mediaflow-download-status')?.dataset.status==='downloaded' && document.querySelector('#'+id+' .mediaflow-download-status')?.dataset.downloaded==='true'));
  assert.equal(await page.locator('#badge-other .mediaflow-download-status').count(),0,'other videos keep their own unvisited status');
  await page.evaluate(async ids=>{ids.forEach(id=>document.getElementById(id).remove());await testStorage.set({m3u8DownloadHistory:badgeHistoryBackup,mediaflowVisitedVideos:badgeVisitedBackup});},[...badgeCards,'badge-other']);
  await page.evaluate(()=>document.querySelector('li.videoBox').append(document.querySelector('.mediaflow-pick-tick').cloneNode(true)));
  await page.waitForFunction(()=>document.querySelectorAll('.mediaflow-pick-tick').length===6);
  await page.evaluate(()=>document.querySelector('.videoUList').insertAdjacentHTML('beforeend','<div id="unknown-card"><div><a href="/view_video.php?viewkey=99"><img alt="" src="/icon-34.png"><span>2:30</span></a></div><a href="/view_video.php?viewkey=99">A descriptive title</a></div>'));
  await page.waitForFunction(()=>document.querySelectorAll('#unknown-card .mediaflow-pick-tick').length===1);
  assert.equal(await page.locator('#unknown-card .mediaflow-download-status').count(),0);
  assert.equal(await page.evaluate(async()=>{const {parseProfileDocument}=await import('/assets/js/profile-scanner.js');return parseProfileDocument(document,location.href).videos.find(video=>video.id==='99').title;}),'A descriptive title');
  await page.evaluate(()=>document.querySelector('#unknown-card').remove());
  const toolbar=page.locator('#mediaflow-profile-picker');
  await toolbar.locator('#range').click();
  await page.waitForFunction(()=>document.querySelector('#mediaflow-profile-picker').shadowRoot.querySelector('#range').getAttribute('aria-pressed')==='true' && !document.querySelector('.mediaflow-pick-tick').disabled);
  await page.locator('[data-video-id="2"] .poster').click();
  await page.waitForFunction(()=>document.querySelector('#mediaflow-profile-picker').shadowRoot.querySelector('#hint').textContent.includes('last video'));
  assert.match(await toolbar.locator('#hint').innerText(),/last video/);
  assert.equal(await toolbar.locator('#download').isDisabled(),true);
  assert.equal(new URL(page.url()).pathname,'/model/creator/videos','range clicks must not open video pages');
  await page.locator('.pagination a').nth(2).click();
  await page.waitForSelector('.mediaflow-pick-tick');
  await page.locator('[data-video-id="14"] .poster').click();
  await page.waitForFunction(()=>!!readTestValues().profileSelectionState?.end);
  await page.waitForFunction(()=>!document.querySelector('#mediaflow-profile-picker').shadowRoot.querySelector('#download').disabled);
  assert.equal(await background.evaluate(()=>readTestValues().profileScanState.pagesScanned),3);
  assert.match(await toolbar.locator('#hint').innerText(),/Range 3–15 · 12 new videos/);
  assert.equal(await page.locator('.mediaflow-pick-tick[aria-checked="true"]').count(),3);
  assert.match(await page.locator('[data-video-id="14"] .mediaflow-pick-tick').innerText(),/End/);
  await page.reload();await page.waitForSelector('.mediaflow-pick-tick');
  assert.equal(await page.locator('.mediaflow-pick-tick[aria-checked="true"]').count(),3,'ticks persist after navigation/reload');
  await page.evaluate(html=>document.querySelector('.videoUList').insertAdjacentHTML('beforeend',html),card(6));
  await page.waitForSelector('[data-video-id="6"] .mediaflow-pick-tick[aria-checked="true"]');
  await page.locator('.pagination a').nth(0).click();await page.waitForSelector('.mediaflow-pick-tick');
  assert.equal(await page.locator('.mediaflow-pick-tick[aria-checked="true"]').count(),3);
  assert.match(await page.locator('[data-video-id="2"] .mediaflow-pick-tick').innerText(),/Start/);
  assert.equal(await page.locator('[data-video-id="4"] .mediaflow-download-status').getAttribute('data-status'),'downloaded');
  assert.equal(await page.locator('[data-video-id="4"] .mediaflow-download-status').getAttribute('data-downloaded'),'true');
  assert.equal(await page.locator('[data-video-id="4"] .mediaflow-download-status svg path').count(),2);
  assert.equal(await page.locator('[data-video-id="1"] .mediaflow-download-status').getAttribute('data-status'),'visited');
  assert.equal(await page.locator('[data-video-id="1"] .mediaflow-download-status svg path').count(),1);
  assert.equal(await page.locator('[data-video-id="0"] .mediaflow-download-status').count(),0);
  assert.equal(await page.locator('[data-video-id="4"] .mediaflow-pick-tick').getAttribute('aria-checked'),'false');
  const popup=await context.newPage();popup.on('pageerror',error=>errors.push(error.message));
  await popup.goto(origin+'/src/pages/popup/index.html');await popup.locator('[data-tab="profile"]').click();
  assert.equal(await popup.locator('.profile-video-card.selected').count(),12);
  assert.equal(await page.locator('.mediaflow-pick-tick').count(),6,'parallel initialization must install exactly one select control per card');
  assert.match(await popup.locator('[data-role="profile-range-hint"]').innerText(),/Range 3–15/);
  // Individual adjustments in the popup update the real webpage selection.
  await popup.locator('.profile-video-card[data-video-id="3"] input').uncheck();
  await page.waitForSelector('[data-video-id="3"] .mediaflow-pick-tick[aria-checked="false"]');
  assert.match(await popup.locator('#btn-batch-download').innerText(),/11/);
  // Re-pick a cross-page range in the popup and verify labels/ticks on the page.
  await popup.locator('#btn-profile-range').click();
  await popup.locator('.profile-video-card[data-video-id="2"] input').click();
  await popup.locator('.profile-video-card[data-video-id="14"] input').click();
  await page.waitForSelector('[data-video-id="3"] .mediaflow-pick-tick[aria-checked="true"]');
  await popup.setViewportSize({width:480,height:760});
  await popup.evaluate(()=>{document.querySelector('.popup-scroll').scrollTop=0;});
  assert.equal(await popup.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'range controls must fit the extension popup');
  fs.mkdirSync(path.join(root,'test-results'),{recursive:true});
  await page.screenshot({path:path.join(root,'test-results/webpage-range-selection.png'),fullPage:true});
  await popup.screenshot({path:path.join(root,'test-results/popup-range-selection.png'),fullPage:true});
  await popup.setViewportSize({width:1000,height:760});await popup.evaluate(()=>{document.querySelector('.profile-video-grid').scrollTop=0;});
  await popup.evaluate(()=>document.fonts.ready);
  assert.equal(await popup.evaluate(()=>getComputedStyle(document.querySelector('.profile-video-grid')).gridTemplateColumns.split(' ').length),2);
  assert.equal(await popup.evaluate(()=>getComputedStyle(document.querySelector('.profile-video-grid')).maxHeight),'none');
  assert.ok(await popup.evaluate(()=>[...document.querySelectorAll('.profile-video-card')].filter(card=>card.getBoundingClientRect().top>=0 && card.getBoundingClientRect().bottom<=innerHeight).length)>=4,'the larger profile workspace must show at least four full cards');
  assert.match(await popup.evaluate(()=>getComputedStyle(document.body).fontFamily),/Segoe UI|system-ui/,'the workspace uses the platform system font');
  await popup.screenshot({path:path.join(root,'test-results/profile-workspace-1000.png'),fullPage:true});
  await popup.setViewportSize({width:1400,height:760});
  assert.equal(await popup.evaluate(()=>getComputedStyle(document.querySelector('.profile-video-grid')).gridTemplateColumns.split(' ').length),3);
  await popup.setViewportSize({width:1000,height:760});
  await page.locator('#mediaflow-profile-picker').locator('#download').click();
  await background.waitForFunction(()=>readTestValues().profileBatchState?.status==='complete');
  const queue=await background.evaluate(async()=>(await testStorage.get('downloadQueueState')).downloadQueueState.tasks);
  const batch=await background.evaluate(async()=>(await testStorage.get('profileBatchState')).profileBatchState);
  assert.equal(batch.failed,0,JSON.stringify(batch.errors));
  assert.equal(batch.enqueued,12,JSON.stringify({batch,queue,selection:await background.evaluate(async()=>(await testStorage.get('profileSelectionState')).profileSelectionState)}));
  assert.deepEqual(queue.map(task=>new URL(task.pageUrl).searchParams.get('viewkey')),Array.from({length:13},(_,i)=>i+2).filter(i=>i!==4).map(String));
  const picker=page.locator('#mediaflow-profile-picker');
  await picker.locator('#batch-pause').click();
  await background.waitForFunction(()=>readTestValues().profileBatchState?.batchPaused===true && readTestValues().downloadQueueState.tasks.every(task=>task.status==='paused' || task.status==='error'));
  await popup.waitForFunction(()=>document.querySelector('#btn-pause-profile-batch')?.textContent==='Resume batch');
  await page.waitForFunction(()=>document.querySelector('#mediaflow-profile-picker').shadowRoot.querySelector('#batch-status').textContent.includes('Batch paused'));
  assert.match(await picker.locator('#batch-status').innerText(),/Batch paused/);
  await popup.locator('#btn-pause-profile-batch').click();
  await background.waitForFunction(()=>readTestValues().profileBatchState?.batchPaused===false);
  const failedId=await background.evaluate(async()=>{
    const {queueStorage}=await import('/assets/js/storage.js');
    const task=(await queueStorage.get()).tasks.find(task=>task.status==='queued');
    await queueStorage.updateTask(task.id,{status:'error',error:'fixture',cachedBytes:42});return task.id;
  });
  await popup.waitForFunction(()=>!document.querySelector('#btn-retry-profile-batch')?.hidden);
  await popup.setViewportSize({width:480,height:760});
  assert.equal(await popup.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await popup.locator('#btn-retry-profile-batch').click();
  await background.waitForFunction(id=>readTestValues().downloadQueueState.tasks.find(task=>task.id===id)?.status==='queued',failedId);
  assert.equal(await background.evaluate(id=>readTestValues().downloadQueueState.tasks.find(task=>task.id===id).cachedBytes,failedId),42);
  await popup.setViewportSize({width:1000,height:760});
  await popup.locator('#profile-source-summary').click();
  await popup.locator('#btn-clear-profile-results').click();
  await popup.waitForFunction(()=>document.querySelectorAll('.profile-video-card').length===0);
  assert.equal(await background.evaluate(()=>readTestValues().profileScanState.status),'cleared');
  assert.equal(await background.evaluate(()=>readTestValues().downloadQueueState.tasks.length),12,'clearing results must preserve active and queued downloads');
  assert.equal(await background.evaluate(()=>readTestValues().m3u8DownloadHistory.records.length),1);
  assert.equal(await popup.locator('#btn-cancel-profile-batch').isVisible(),true,'active batch controls remain available after clearing results');
  await popup.screenshot({path:path.join(root,'test-results/profile-empty.png'),fullPage:true});
  await popup.setViewportSize({width:480,height:360});
  const emptyFooter=await popup.locator('.profile-download-bar').boundingBox();
  assert.ok(emptyFooter.y+emptyFooter.height<=360,'empty libraries preserve active-batch controls at the minimum size');
  await popup.reload();await popup.locator('[data-tab="profile"]').click();
  assert.equal(await popup.locator('.profile-video-card').count(),0);
  assert.equal(await popup.locator('#btn-clear-profile-results').isDisabled(),true);
  assert.equal(await background.evaluate(()=>readTestValues().profileScanState.status),'cleared','reopening must not automatically refetch cleared results');
  await page.waitForFunction(()=>!document.querySelector('#mediaflow-profile-picker').shadowRoot.querySelector('#cancel').hidden);
  await page.locator('#mediaflow-profile-picker').locator('#cancel').click();
  await background.waitForFunction(()=>!readTestValues().downloadQueueState?.tasks.length);
  assert.deepEqual(errors,[]);
  console.log('PASS: cross-page ranges and selected-only batches; Clear results persists across popup reopening and preserves downloads, history and batch controls.');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{await browser?.close();await new Promise(resolve=>server.close(resolve));});
