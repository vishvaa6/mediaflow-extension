import test from 'node:test';
import assert from 'node:assert/strict';
import {SpeedMeter,formatSpeed} from '../assets/js/speed.js';
import {crawlProfile,httpUrl} from '../assets/js/profile-scanner.js';
import {extractMedia,resolveMedia,chooseDefinition} from '../assets/js/media-resolver.js';
import {DirectDownloader} from '../assets/js/direct-downloader.js';
import {installQueueManager} from '../assets/js/queue-manager.js';
import {videoKey,downloadedRecord,sortQualities} from '../assets/js/video-details.js';
import {selectionView,changeSelection} from '../assets/js/profile-selection.js';
import {normalizeQueueLimit,normalizePendingLimit} from '../assets/js/queue-limits.js';
import {batchProgress} from '../assets/js/batch-progress.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
async function until(fn) { for(let i=0;i<200;i++){if(await fn())return;await sleep(5);}throw Error('Condition timed out'); }
function event() { const listeners = new Set(); return {addListener:fn => listeners.add(fn),removeListener:fn => listeners.delete(fn),emit:(...args) => {for(const fn of listeners)fn(...args);},listeners}; }
function chromeMock() {
  const values = {}, changed = event(), localChanged = event();
  const local = {
    onChanged:localChanged,
    async get(keys){await sleep(1);return Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(key => [key,structuredClone(values[key])]).filter(([,v]) => v!==undefined));},
    async set(patch){await sleep(1);const changes={};for(const [key,value]of Object.entries(patch)){changes[key]={oldValue:values[key],newValue:structuredClone(value)};values[key]=structuredClone(value);}localChanged.emit(changes);changed.emit(changes,'local');}
  };
  return {runtime:{id:'unit-test',onMessage:event(),sendMessage:async()=>({ok:true})},storage:{local,onChanged:changed},offscreen:{hasDocument:async()=>true},
    downloads:{onChanged:event(),pause:async id=>{mock.paused.push(id);},resume:async id=>{mock.resumed.push(id);},cancel:async()=>{},search:async()=>[]},
    declarativeNetRequest:{updateSessionRules:async()=>{}},paused:[],resumed:[]};
}
let mock;
globalThis.chrome = mock = chromeMock();

test('speed stays numeric and formatted, and resets after pause or byte reset',()=>{
  const realNow=Date.now;let now=1000;Date.now=()=>now;
  try{
    const meter=new SpeedMeter();meter.update('x',0);now+=1000;
    assert.equal(meter.update('x',2048).speedFormatted,'2.0 KB/s');
    now+=1000;assert.equal(meter.update('x',2048).downloadSpeed,0);
    assert.equal(meter.update('x',100).downloadSpeed,0);
    assert.equal(meter.update('x',200,true).speedFormatted,'');
    assert.equal(formatSpeed(Infinity),'0 B/s');
  }finally{Date.now=realNow;}
});

test('creator scan follows all pages, starts at page one, and removes duplicates and foreign creators',async()=>{
  const seen=[],updates=[];
  const result=await crawlProfile('https://example.test/model/alex/videos?page=4',{
    fetchPage:async url=>{seen.push(url);return url;},
    parsePage:async url=>{
      const page=Number(new URL(url).searchParams.get('page')||1);
      return {profileName:'Alex',videos:[{id:'duplicate'},{id:String(page)}],nextPages:page<4?[`https://example.test/model/alex/videos?page=${page+1}`,'https://example.test/model/other/videos?page=2']:[]};
    },onProgress:async result=>updates.push(result.pagesScanned)
  });
  assert.equal(seen.length,4);assert.equal(new URL(seen[0]).search,'');
  assert.equal(result.pagesScanned,4);assert.equal(result.videos.length,5);assert.deepEqual(updates,[1,2,3,4]);
  assert.equal(httpUrl(null,'https://example.test/model/alex'),'');
  assert.equal(httpUrl('//cdn.test/a.jpg','https://example.test'),'https://cdn.test/a.jpg');
});

test('scan cancellation and page failures preserve progress without reporting a complete scan',async()=>{
  const controller=new AbortController();let count=0;
  await assert.rejects(crawlProfile('https://example.test/model/alex',{signal:controller.signal,fetchPage:async()=>'',parsePage:async()=>({videos:[],nextPages:['https://example.test/model/alex?page=2']}),onProgress:async()=>{count++;controller.abort();}}),{name:'AbortError'});
  assert.equal(count,1);
});

test('media resolver expands metadata APIs and chooses requested HLS quality with relative paths',async()=>{
  const html='var flashvars_123 = '+JSON.stringify({video_title:'Title with }; inside',mediaDefinitions:[{format:'mp4',videoUrl:'https://example.test/api/streams'},{format:'hls',quality:1080,videoUrl:'https://cdn.test/root/master.m3u8'}]})+';';
  assert.equal(extractMedia(html).title,'Title with }; inside');
  const fetcher=async url=>url.includes('/api/')?JSON.stringify([{videoUrl:'https://cdn.test/a.mp4',quality:720}]):'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100,RESOLUTION=1280x720\n../720/list.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=200,RESOLUTION=1920x1080\n1080/list.m3u8';
  assert.equal((await resolveMedia(html,'https://example.test/watch','mp4',fetcher)).url,'https://cdn.test/a.mp4');
  const resolved=await resolveMedia(html,'https://example.test/watch','1080',fetcher);
  assert.equal(resolved.url,'https://cdn.test/root/1080/list.m3u8');
  assert.equal(chooseDefinition([{quality:2160,videoUrl:'4k'},{quality:720,videoUrl:'720'}],'best').videoUrl,'4k');
  assert.equal(chooseDefinition([{quality:720,videoUrl:'720'}],'mp4'),undefined);
});

function memoryStorage(){
  const files=new Map();
  return {files,async getDirectory(){return {removeEntry:async name=>files.delete(name),getFileHandle:async(name)=>({getFile:async()=>new Blob([Uint8Array.from(files.get(name)||[])]),createWritable:async({keepExistingData}={})=>{
    let bytes=keepExistingData?[...(files.get(name)||[])]:[],position=0;
    return {seek:async n=>{position=n;},write:async chunk=>{for(const byte of chunk)bytes[position++]=byte;},close:async()=>{files.set(name,bytes);},abort:async()=>{}};
  }})};}};
}
test('direct pause commits bytes before resume, validates Range, and preserves exact file content',async()=>{
  const storage=memoryStorage(),ranges=[],saved=[];
  const downloader=new DirectDownloader({storage,saveFile:async()=>saved.push(true),fetcher:async(url,{headers})=>{
    ranges.push(headers.get('Range'));
    return ranges.length===1?new Response(new ReadableStream({start(c){c.enqueue(Uint8Array.of(1,2));c.enqueue(Uint8Array.of(3,4));c.close();}}),{headers:{'Content-Length':'4'}}):new Response(Uint8Array.of(1,2,3,4),{status:206,headers:{'Content-Range':'bytes 0-3/4','Content-Length':'4'}});
  }});
  const options={url:'https://example.test/a.mp4',fileName:'a',opfsFileName:'file',onProgress:p=>{if(p.bytesReceived===2&&!p.isFileDownloading)downloader.pauseRequested=true;}};
  await downloader.start(options);await downloader.pauseSoft();
  assert.deepEqual(storage.files.get('file'),[1,2]);assert.equal(saved.length,0);
  await downloader.start({...options,resumeFromByte:2,onProgress:()=>{}});
  assert.deepEqual(ranges,[null,'bytes=0-']);assert.deepEqual(storage.files.get('file'),[1,2,3,4]);assert.equal(saved.length,1);
});

test('servers ignoring Range retain the partial file without restarting the transfer',async()=>{
  const storage=memoryStorage();storage.files.set('file',[9,9]);
  let error;
  const downloader=new DirectDownloader({storage,saveFile:async()=>assert.fail('Must not save a mismatched response'),fetcher:async()=>new Response(Uint8Array.of(1,2,3),{headers:{'Content-Length':'3'}})});
  await downloader.start({url:'https://example.test/file.webm',opfsFileName:'file',fileName:'file',format:'webm',resumeFromByte:2,onError:e=>{error=e;}});
  assert.deepEqual(storage.files.get('file'),[9,9]);assert.match(error,/resume range.*Cached data was kept/);
});

test('a stalled direct request reports a timeout instead of staying stuck forever',async()=>{
  let error='';
  const downloader=new DirectDownloader({storage:memoryStorage(),networkTimeout:10,saveFile:async()=>{},fetcher:()=>new Promise(()=>{})});
  await downloader.start({url:'https://example.test/stalled.mp4',opfsFileName:'file',onError:message=>{error=message;}});
  assert.match(error,/timed out/);
});

test('storage serializes overlapping enqueues, updates and removals without losing tasks',async()=>{
  globalThis.chrome=mock=chromeMock();
  const {o:queue}=await import('../assets/js/downloadSettingsStorage.CsrP3JcJ.js');
  const ids=await Promise.all(Array.from({length:30},(_,i)=>queue.enqueue({url:`https://example.test/${i}.mp4`,format:'mp4'})));
  assert.equal((await queue.get()).tasks.length,30);
  await Promise.all(ids.map((id,i)=>i%2?queue.updateTask(id,{status:'paused'}):queue.removeTask(id)));
  assert.equal((await queue.get()).tasks.length,15);assert.ok((await queue.get()).tasks.every(task=>task.status==='paused'));
});

async function queueHarness(tasks,limit=1,initialHistory=[],nativeDownloads=[],pendingLimit=0,savedState={}){
  globalThis.chrome=mock=chromeMock();
  if(Object.keys(savedState).length)await mock.storage.local.set(savedState);
  if(nativeDownloads.length)mock.downloads.search=async({id})=>nativeDownloads.filter(item=>item.id===id);
  let list=structuredClone(tasks);
  const engines=[];
  class Hls {
    constructor(cb){this.cb=cb;this.tsUrlList=['segment'];this.pauses=0;this.resumes=0;engines.push(this);}
    start(){this.started=true;}
    async pauseSoft(){await sleep(5);this.pauses++;}
    resume(){this.resumes++;}
    getBytesReceived(){return 123;}
    destroy(removeFile){this.cacheDeleted=removeFile;}
  }
  let nextId=100;
  const queueListeners=[],publishQueue=()=>queueListeners.forEach(fn=>fn());
  const queueStorage={get:async()=>({tasks:structuredClone(list)}),getSnapshot:()=>({tasks:list}),subscribe:fn=>queueListeners.push(fn),enqueue:async value=>{const id=String(nextId++);list.push({...value,id,status:'queued',createdAt:Number(id),opfsCacheFileName:id});publishQueue();return id;},updateTask:async(id,value)=>{list=list.map(t=>t.id===id?{...t,...value}:t);publishQueue();},removeTask:async id=>{list=list.filter(t=>t.id!==id);publishQueue();}};
  const historyRecords=[...initialHistory],subscribers=[];
  const manager=installQueueManager({queueStorage,historyStorage:{get:async()=>({records:historyRecords.map(([fileName,url,pageUrl,metadata])=>({fileName,url,pageUrl,...metadata}))}),addRecord:async(...args)=>historyRecords.push(args)},settingsStorage:{get:async()=>({maxConcurrentTasks:limit,maxPendingTasks:pendingLimit}),subscribe:fn=>subscribers.push(fn)},HlsDownloader:Hls,registerBlob(){},bindBlob(){},clearBlob(){},formatFilename:n=>n,withSubdir:n=>n});
  await manager.ready;
  return {manager,engines,queueStorage,historyRecords,tasks:()=>list,setLimit:async value=>{limit=value;for(const fn of subscribers)fn();await manager.schedule();}};
}
const task=id=>({id,url:`https://example.test/${id}.m3u8`,format:'m3u8',status:'queued',createdAt:Number(id),opfsCacheFileName:id});

test('queue limits preserve zero, clamp old settings to twelve and persist across reads',async()=>{
  assert.equal(normalizeQueueLimit(0),0);assert.equal(normalizeQueueLimit('0'),0);
  assert.equal(normalizeQueueLimit(-1),0);assert.equal(normalizeQueueLimit(20),12);
  assert.equal(normalizeQueueLimit(2.9),2);
  for(const value of [null,undefined,'',NaN,Infinity,'invalid'])assert.equal(normalizeQueueLimit(value),6);
  const {settingsStorage}=await import('../assets/js/storage.js');
  await settingsStorage.setMaxConcurrentTasks(0);assert.equal(await settingsStorage.getMaxConcurrentTasks(),0);
  await settingsStorage.setMaxConcurrentTasks(30);assert.equal(await settingsStorage.getMaxConcurrentTasks(),12);
  await settingsStorage.setMaxConcurrentTasks(6);
  assert.equal(normalizePendingLimit(undefined),0);assert.equal(normalizePendingLimit(20000),10000);
  await settingsStorage.setMaxPendingTasks(17);assert.equal((await settingsStorage.get()).maxPendingTasks,17);
  await settingsStorage.setMaxPendingTasks(0);
});

test('zero holds new tasks; lowering the limit suspends excess engines and preserves explicit pauses',async()=>{
  const h=await queueHarness([task('1'),task('2'),task('3'),{...task('4'),status:'paused'}],0);
  assert.equal(h.engines.length,0);
  await Promise.all([h.manager.resume('1'),h.manager.resume('2')]);assert.equal(h.engines.length,0);
  await h.setLimit(3);assert.equal(h.engines.length,3);
  await h.setLimit(1);
  assert.equal(h.tasks().filter(t=>t.status==='downloading').length,1);
  assert.equal(h.engines[1].pauses,1);assert.equal(h.engines[2].pauses,1);
  await h.setLimit(0);assert.equal(h.tasks().filter(t=>t.status==='downloading').length,0);
  assert.equal(h.tasks().filter(t=>t.status==='queued').length,3);
  assert.equal(h.tasks().find(t=>t.id==='4').status,'paused');
  await h.setLimit(2);assert.equal(h.tasks().filter(t=>t.status==='downloading').length,2);
  assert.equal(h.engines.length,3,'resume must reuse caches instead of creating duplicate engines');
  for(const t of h.tasks())await h.manager.remove(t.id);
});

test('limit zero pauses an active browser save and resumes it only after capacity returns',async()=>{
  const h=await queueHarness([task('1')],1);
  h.engines[0].cb.onProgress({isFileDownloading:true,chromeDownloadId:42,bytesReceived:123});
  await h.setLimit(0);assert.deepEqual(mock.paused,[42]);assert.equal(h.tasks()[0].status,'queued');
  mock.downloads.onChanged.emit({id:42,paused:{current:true}});
  await sleep(5);assert.equal(h.tasks()[0].status,'queued','a late native pause event must retain its queue position');
  await h.manager.resume('1');assert.deepEqual(mock.resumed,[]);
  await h.setLimit(1);assert.deepEqual(mock.resumed,[42]);
  await h.manager.remove('1');
});

test('zero also holds browser saves recovered after the coordinator restarts',async()=>{
  const h=await queueHarness([{...task('1'),status:'downloading',chromeDownloadId:42,cachedBytes:123}],0,[],[{id:42,state:'in_progress',paused:false}]);
  assert.deepEqual(mock.paused,[42]);assert.equal(h.tasks()[0].status,'queued');
  await h.setLimit(1);assert.deepEqual(mock.resumed,[42]);await h.manager.remove('1');
});

test('retry rebuilds older converted MP4 files instead of exporting the stale output',async()=>{
  const h=await queueHarness([{...task('1'),status:'error',outputFormat:'mp4',outputExtension:'mp4',outputReady:true,outputCacheFileName:'old.mp4'}],1);
  await h.manager.resume('1');
  assert.equal(h.engines.length,1);assert.equal(h.engines[0].started,true);assert.equal(h.tasks()[0].outputReady,false);
  await h.manager.remove('1');
});
test('resuming a paused browser save waits behind the same global concurrency limit',async()=>{
  const h=await queueHarness([task('1'),task('2')]);
  h.engines[0].cb.onProgress({progress:95,bytesReceived:100,isFileDownloading:true,chromeDownloadId:42});
  await h.manager.pause('1');await until(()=>h.engines.length===2);
  await h.manager.resume('1');assert.deepEqual(mock.resumed,[]);
  assert.equal(h.tasks().find(task=>task.id==='1').status,'queued');
  h.engines[1].cb.onComplete();await until(()=>mock.resumed.includes(42));
  assert.equal(h.tasks().filter(task=>task.status==='downloading').length,1);await h.manager.remove('1');
});
test('a recovered paused save obeys capacity and an interrupted save releases its slot for retry',async()=>{
  const h=await queueHarness([{...task('1'),status:'paused',chromeDownloadId:42,cachedBytes:123,outputReady:true,outputExtension:'mp4',outputCacheFileName:'one.mp4'},task('2')],1,[],[{id:42,state:'in_progress',paused:true}]);
  await h.manager.resume('1');assert.deepEqual(mock.resumed,[]);
  h.engines[0].cb.onComplete();await until(()=>mock.resumed.includes(42));
  mock.downloads.onChanged.emit({id:42,state:{current:'interrupted'},error:{current:'NETWORK_FAILED'}});
  await until(()=>h.tasks().find(task=>task.id==='1')?.retryCount===1);
  assert.equal(h.manager.active.has('1'),false);
  const retry=h.tasks().find(task=>task.id==='1');assert.equal(retry.status,'queued');assert.equal(retry.outputReady,true);assert.equal(retry.outputCacheFileName,'one.mp4');
  await h.manager.remove('1');
});
test('simultaneous resumes and changing the concurrency limit cannot oversubscribe the queue',async()=>{
  const h=await queueHarness([task('1'),{...task('2'),status:'paused'},{...task('3'),status:'paused'}]);
  await Promise.all([h.manager.resume('2'),h.manager.resume('3')]);
  assert.equal(h.engines.length,1);assert.equal(h.tasks().filter(task=>task.status==='queued').length,2);
  await h.setLimit(2);await until(()=>h.engines.length===2);
  await h.setLimit(1);h.engines[0].cb.onComplete();await until(()=>h.tasks().length===2);
  await h.manager.schedule();assert.equal(h.engines.length,2);
  h.engines[1].cb.onComplete();await until(()=>h.engines.length===3);
  await h.manager.remove('3');
});
test('a transient timeout queues a bounded retry, retains identity, and frees a slot',async()=>{
  const h=await queueHarness([task('1'),task('2')]);
  h.engines[0].cb.onError(Object.assign(Error('signal timed out'),{code:'TIMEOUT'}));
  await until(()=>h.engines.length===2);
  const retry=h.tasks().find(task=>task.id==='1');
  assert.equal(retry.status,'queued');assert.equal(retry.retryCount,1);assert.ok(retry.nextRetryAt>Date.now());assert.equal(retry.opfsCacheFileName,'1');
  assert.equal(h.tasks().find(task=>task.id==='2').status,'downloading');
  await h.manager.pause('1');h.engines[1].cb.onComplete();await until(()=>h.tasks().length===1);
  await h.manager.schedule();assert.equal(h.engines.length,2);await h.manager.remove('1');
});
test('HTTP 474 keeps retrying beyond three attempts, preserving progress and allowing Retry now',async()=>{
  const h=await queueHarness([{...task('1'),cachedBytes:123,retryCount:5}]);
  h.engines[0].cb.onError(Object.assign(Error('HTTP 474: unable to fetch video'),{status:474,code:'HTTP'}));
  await until(()=>h.tasks()[0].retryCount===6);
  const retry=h.tasks()[0];assert.equal(retry.status,'queued');assert.equal(retry.errorStatus,474);
  assert.equal(retry.cachedBytes,123);assert.ok(retry.nextRetryAt>Date.now() && retry.nextRetryAt<=Date.now()+120000);
  await h.manager.resume('1');await until(()=>h.engines.length===2);
  h.engines[1].cb.onError(Object.assign(Error('HTTP 403: access denied'),{status:403,code:'HTTP'}));
  await until(()=>h.tasks()[0].status==='error');assert.equal(h.tasks()[0].cachedBytes,123);
  await h.manager.remove('1');
});
test('previous HTTP 474 and exhausted network errors recover on restart without resuming paused or permanent failures',async()=>{
  const h=await queueHarness([
    {...task('1'),status:'error',error:'HTTP 474: unable to fetch video',errorCode:'HTTP',cachedBytes:42},
    {...task('2'),status:'error',errorCode:'NETWORK',retryCount:3,cachedBytes:99},
    {...task('3'),status:'paused',errorCode:'NETWORK',retryCount:3},
    {...task('4'),status:'error',error:'HTTP 403: forbidden',errorCode:'HTTP',retryCount:3},
    {...task('5'),status:'error',error:'HTTP 474: rejected. Link refresh failed: HTTP 403: forbidden',errorCode:'HTTP'}
  ],0);
  assert.equal(h.tasks().find(t=>t.id==='1').status,'queued');assert.equal(h.tasks().find(t=>t.id==='1').cachedBytes,42);
  assert.equal(h.tasks().find(t=>t.id==='2').status,'queued');assert.equal(h.tasks().find(t=>t.id==='2').cachedBytes,99);
  assert.equal(h.tasks().find(t=>t.id==='3').status,'paused');
  assert.equal(h.tasks().find(t=>t.id==='4').status,'error');assert.equal(h.tasks().find(t=>t.id==='5').status,'error');
});
test('pause releases a slot; resume waits for capacity and reuses the paused engine',async()=>{
  const h=await queueHarness([task('1'),task('2')]);
  assert.equal(h.engines.length,1);
  await h.manager.pause('1');await until(()=>h.engines.length===2);
  await h.manager.resume('1');assert.equal(h.tasks().find(t=>t.id==='1').status,'queued');
  h.engines[1].cb.onComplete();
  await until(()=>h.engines[0].resumes===1);
  assert.equal(h.engines.length,2);assert.equal(h.tasks()[0].status,'downloading');
  await h.manager.remove('1');
});

test('rapid pause/resume commands serialize and saving uses browser download controls',async()=>{
  const h=await queueHarness([task('1')]);
  await Promise.all([h.manager.pause('1'),h.manager.resume('1'),h.manager.pause('1')]);
  assert.equal(h.engines[0].pauses,2);assert.equal(h.tasks()[0].status,'paused');
  await h.manager.resume('1');
  h.engines[0].cb.onProgress({progress:95,bytesReceived:100,isFileDownloading:true,chromeDownloadId:42});
  await h.manager.pause('1');await h.manager.resume('1');
  assert.deepEqual(mock.paused,[42]);assert.deepEqual(mock.resumed,[42]);assert.equal(h.engines[0].pauses,2);
  await h.manager.remove('1');
});

test('queued tasks can be paused before they start',async()=>{
  const h=await queueHarness([task('1'),task('2')]);
  await h.manager.pause('2');assert.equal(h.tasks()[1].status,'paused');
  h.engines[0].cb.onComplete();await sleep(20);assert.equal(h.engines.length,1);
  await h.manager.resume('2');await until(()=>h.engines.length===2);await h.manager.remove('2');
});

test('an unresumable browser save exports the cached video again',async()=>{
  const h=await queueHarness([task('1')]);
  h.engines[0].cb.onProgress({progress:95,bytesReceived:123,isFileDownloading:true,chromeDownloadId:42});
  await h.manager.pause('1');
  mock.downloads.resume=async()=>{throw Error('Download is not resumable');};
  mock.runtime.sendMessage=async message=>message.type==='OPFS_TO_BLOB_URL'?{ok:true,blobUrl:'blob:test-cache'}:{};
  mock.downloads.download=(options,callback)=>callback(43);
  mock.downloads.search=async()=>[{id:43,state:'in_progress'}];
  await h.manager.resume('1');
  await until(()=>h.tasks()[0]?.chromeDownloadId===43);
  assert.equal(h.tasks()[0].status,'downloading');
  mock.downloads.onChanged.emit({id:43,state:{current:'complete'}});
  await until(()=>h.tasks().length===0);
});

test('Retry keeps the original task ID and cache after a failed HLS download',async()=>{
  const h=await queueHarness([task('1')]);
  h.engines[0].cb.onError('Connection interrupted');
  await until(()=>h.tasks()[0]?.status==='error');
  await until(()=>h.engines[0].cacheDeleted===false);
  assert.equal((await command({type:'download-queue-retry',taskId:'1'})).success,true);
  await until(()=>h.engines.length===2);
  assert.equal(h.tasks()[0].id,'1');assert.equal(h.tasks()[0].opfsCacheFileName,'1');
  assert.equal(h.engines[0].cacheDeleted,false);
  await h.manager.remove('1');
});

test('queue Retry renews a Pornhub direct source in the same task and records the renewed URL',async()=>{
  const originalFetch=globalThis.fetch,storageDescriptor=Object.getOwnPropertyDescriptor(navigator,'storage');
  const storage=memoryStorage();storage.files.set('kept-cache',[1,2]);
  Object.defineProperty(navigator,'storage',{configurable:true,value:storage});
  const pageUrl='https://www.pornhub.org/view_video.php?viewkey=test';
  const html='var flashvars_123 = '+JSON.stringify({mediaDefinitions:[{format:'mp4',quality:720,videoUrl:'https://cdn.test/fresh.mp4'},{format:'hls',quality:720,videoUrl:'https://cdn.test/other.m3u8'}]})+';';
  const requests=[];
  globalThis.fetch=async(url,options)=>{
    requests.push(url);assert.equal(options.cache,'no-store');
    if(url===pageUrl)return new Response(html);
    if(url.includes('old'))return new Response('',{status:472});
    assert.equal(options.headers.get('Range'),'bytes=0-');
    return new Response(Uint8Array.of(1,2,3,4),{status:206,headers:{'Content-Range':'bytes 0-3/4'}});
  };
  try{
    const h=await queueHarness([{id:'kept-id',url:'https://cdn.test/old.mp4',pageUrl,quality:'720',format:'mp4',status:'error',cachedBytes:2,totalBytes:4,opfsCacheFileName:'kept-cache'}]);
    mock.runtime.sendMessage=async message=>message.type==='OPFS_TO_BLOB_URL'?{ok:true,blobUrl:'blob:test-cache'}:{};
    mock.downloads.download=(options,callback)=>callback(44);
    mock.downloads.search=async()=>[{id:44,state:'in_progress'}];
    await h.manager.resume('kept-id');
    await until(()=>h.tasks()[0]?.chromeDownloadId===44);
    assert.equal(h.tasks()[0].id,'kept-id');assert.equal(h.tasks()[0].opfsCacheFileName,'kept-cache');
    assert.equal(h.tasks()[0].url,'https://cdn.test/fresh.mp4');assert.deepEqual(storage.files.get('kept-cache'),[1,2,3,4]);
    assert.deepEqual(requests,['https://cdn.test/old.mp4',pageUrl,'https://cdn.test/fresh.mp4']);
    mock.downloads.onChanged.emit({id:44,state:{current:'complete'}});
    await until(()=>h.tasks().length===0);assert.equal(h.historyRecords[0][1],'https://cdn.test/fresh.mp4');
    assert.equal(h.historyRecords[0][2],pageUrl);
  }finally{
    globalThis.fetch=originalFetch;
    if(storageDescriptor)Object.defineProperty(navigator,'storage',storageDescriptor);else delete navigator.storage;
  }
});

function command(message){return new Promise(resolve=>{for(const listener of mock.runtime.onMessage.listeners)listener(message,{id:mock.runtime.id},resolve);});}

test('pending queue limit serializes admissions and profile batches wait for room',async()=>{
  const h=await queueHarness([],0,[],[],1);
  const results=await Promise.all([1,2].map(i=>command({type:'download-queue-enqueue',url:`https://example.test/${i}.mp4`})));
  assert.equal(results.filter(result=>result.success).length,1);
  assert.match(results.find(result=>!result.success).error,/Pending queue is full/);
  const started=await command({type:'profile-batch-start',profileName:'Creator',videos:[{title:'One',url:'https://example.test/one'},{title:'Two',url:'https://example.test/two'}]});
  assert.equal(started.success,true);
  await sleep(300);assert.equal(h.tasks().length,1);
  await h.manager.remove(h.tasks()[0].id);
  await until(()=>h.tasks().some(task=>task.batchId));
  assert.equal(h.tasks().length,1);
  await h.manager.remove(h.tasks()[0].id);
  await until(()=>h.tasks().some(task=>task.title==='Two'));
  await until(async()=>(await chrome.storage.local.get('profileBatchState')).profileBatchState?.status==='complete');
});

test('large profile batches stay bounded, can be cancelled while waiting, and resume after a worker restart',async()=>{
  const videos=Array.from({length:50},(_,i)=>({title:`Video ${i}`,url:`https://example.test/video-${i}`}));
  let h=await queueHarness([],0,[],[],2);
  const started=await command({type:'profile-batch-start',profileName:'Creator',videos});
  await until(async()=>(await mock.storage.local.get('profileBatchState')).profileBatchState?.waitingForQueue);
  assert.equal(h.tasks().length,2);
  assert.equal((await command({type:'profile-batch-cancel',batchId:started.batchId})).success,true);
  assert.equal(h.tasks().length,0);
  assert.equal((await mock.storage.local.get('profileBatchPlan')).profileBatchPlan,null);

  const state={id:'restored',profileKey:'creator',profileName:'Creator',status:'running',total:3,processed:1,enqueued:1,skipped:0,failed:0,errors:[],waitingForQueue:true};
  h=await queueHarness([{...task('1'),batchId:'restored',pageUrl:videos[0].url}],0,[],[],1,{profileBatchState:state,profileBatchPlan:{id:'restored',message:{profileName:'Creator',videos:videos.slice(0,3)}}});
  await until(async()=>(await mock.storage.local.get('profileBatchState')).profileBatchState?.waitingForQueue);
  assert.equal(h.tasks().length,1);
  await h.manager.remove('1');
  await until(()=>h.tasks().some(task=>task.title==='Video 1'));
  await h.manager.remove(h.tasks()[0].id);
  await until(()=>h.tasks().some(task=>task.title==='Video 2'));
  await until(async()=>(await mock.storage.local.get('profileBatchState')).profileBatchState?.status==='complete');
});
test('batch pause and retry affect only its tasks and preserve individual pauses and cached bytes',async()=>{
  const batch={id:'batch-a',profileKey:'creator',status:'complete',total:4,processed:4,enqueued:4,skipped:0,failed:0};
  const h=await queueHarness([
    {...task('1'),batchId:'batch-a'}, {...task('2'),batchId:'batch-a'},
    {...task('3'),batchId:'batch-a',status:'paused'}, {...task('4'),batchId:'batch-a',status:'error',cachedBytes:81},
    {...task('5'),batchId:'batch-b',status:'error',cachedBytes:42}
  ],1,[],[],0,{profileBatchState:batch});
  await until(()=>h.tasks().find(t=>t.id==='1')?.status==='downloading');
  assert.equal((await command({type:'profile-batch-pause',batchId:'batch-a'})).success,true);
  assert.equal(h.tasks().find(t=>t.id==='1').status,'paused');
  assert.equal(h.tasks().find(t=>t.id==='2').status,'paused');
  assert.equal(h.tasks().find(t=>t.id==='3').batchPausedBy,undefined);
  assert.equal(h.tasks().find(t=>t.id==='4').status,'error');
  assert.equal((await command({type:'profile-batch-start',profileName:'Other',videos:[{title:'Other',url:'https://example.test/other'}]})).success,false);
  assert.equal((await command({type:'profile-batch-retry-failed',batchId:'batch-a'})).success,false);
  assert.equal((await command({type:'profile-batch-resume',batchId:'batch-a'})).success,true);
  await until(()=>h.tasks().find(t=>t.id==='1')?.status==='downloading');
  assert.equal(h.tasks().find(t=>t.id==='3').status,'paused');
  const retried=await command({type:'profile-batch-retry-failed',batchId:'batch-a'});
  assert.equal(retried.retried,1);assert.equal(h.tasks().find(t=>t.id==='4').cachedBytes,81);
  assert.equal(h.tasks().find(t=>t.id==='4').status,'queued');
  assert.equal(h.tasks().find(t=>t.id==='5').status,'error');
});

test('paused batch persists during backpressure and is restored before queue scheduling',async()=>{
  const videos=Array.from({length:4},(_,i)=>({title:`Video ${i}`,url:`https://example.test/video-${i}`}));
  let h=await queueHarness([],0,[],[],1);
  const started=await command({type:'profile-batch-start',profileName:'Creator',videos});
  await until(async()=>(await mock.storage.local.get('profileBatchState')).profileBatchState?.waitingForQueue);
  assert.equal((await command({type:'profile-batch-pause',batchId:started.batchId})).success,true);
  const saved=await mock.storage.local.get(['profileBatchState','profileBatchPlan']);
  assert.equal(saved.profileBatchState.batchPaused,true);
  assert.ok(h.tasks().every(t=>t.status==='paused'));
  const tasks=structuredClone(h.tasks());
  await command({type:'profile-batch-cancel',batchId:started.batchId});
  h=await queueHarness(tasks,1,[],[],1,saved);
  await sleep(50);assert.ok(h.tasks().every(t=>t.status==='paused'));assert.equal(h.engines.length,0);
  assert.equal((await command({type:'profile-batch-resume',batchId:started.batchId})).success,true);
  await until(()=>h.tasks().some(t=>t.status==='downloading' || t.status==='queued'));
  await command({type:'profile-batch-cancel',batchId:started.batchId});
});

test('batch progress distinguishes queued work, skipped videos and completed downloads',()=>{
  const batch={id:'x',status:'complete',total:4,processed:4,skipped:1,failed:0};
  let summary=batchProgress(batch,[{id:'a',batchId:'x',status:'queued'},{id:'b',batchId:'x',status:'error'}],[{id:'c',batchId:'x'}]);
  assert.equal(summary.label,'Finished adding videos');assert.deepEqual(summary.counts,{remaining:0,waiting:1,active:0,paused:0,completed:1,failed:1});
  summary=batchProgress(batch,[],[{id:'a',batchId:'x'},{id:'b',batchId:'x'},{id:'c',batchId:'x'}]);
  assert.equal(summary.label,'All downloads completed');
});
test('batch pause and resume use browser save controls without changing other batches',async()=>{
  const batch={id:'a',profileKey:'same',status:'complete',total:1,processed:1,skipped:0,failed:0};
  const h=await queueHarness([{...task('1'),batchId:'a',status:'downloading',chromeDownloadId:42},{...task('2'),batchId:'b',batchProfileKey:'same',status:'paused'}],1,[],[{id:42,state:'in_progress',paused:false}],0,{profileBatchState:batch});
  assert.equal((await command({type:'profile-batch-pause',batchId:'a'})).success,true);
  assert.ok(mock.paused.includes(42));assert.equal(h.tasks().find(t=>t.id==='1').status,'paused');
  assert.equal((await command({type:'profile-batch-resume',batchId:'a'})).success,true);
  await until(()=>mock.resumed.includes(42));
  assert.equal(h.tasks().find(t=>t.id==='2').status,'paused');
  assert.equal((await command({type:'profile-batch-cancel',batchId:'a',profileKey:'same'})).success,true);
  assert.deepEqual(h.tasks().map(t=>t.id),['2']);
});
test('pausing a batch interrupts stalled page resolution and keeps the task resumable',async()=>{
  const originalFetch=globalThis.fetch,h=await queueHarness([],1);
  let started=false,aborted=false;
  globalThis.fetch=(_url,{signal})=>new Promise((_resolve,reject)=>{started=true;signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason);},{once:true});});
  try{
    const batch=await command({type:'profile-batch-start',profileName:'Creator',videos:[{title:'Pending',url:'https://example.test/pending'}]});
    await until(()=>started);
    assert.equal((await command({type:'profile-batch-pause',batchId:batch.batchId})).success,true);
    assert.equal(aborted,true);assert.equal(h.tasks()[0].status,'paused');assert.equal(h.tasks()[0].batchPausedBy,batch.batchId);
    await command({type:'profile-batch-cancel',batchId:batch.batchId});
  }finally{globalThis.fetch=originalFetch;}
});
test('background scan persists all pages without a popup and Stop cancels a pending fetch',async()=>{
  const originalFetch=globalThis.fetch;
  const h=await queueHarness([]);
  globalThis.fetch=async url=>new Response(String(new URL(url).searchParams.get('page')||1));
  mock.runtime.sendMessage=async message=>{
    if(message.type==='profile-parse-html'){
      const page=Number(message.html);
      return {ok:true,result:{profileName:'Creator',videos:[{id:String(page)}],nextPages:page<3?[`https://example.test/model/creator/videos?page=${page+1}`]:[]}};
    }
    return {};
  };
  try{
    assert.equal((await command({type:'profile-scan-start',url:'https://example.test/model/creator/videos'})).success,true);
    await until(async()=>((await mock.storage.local.get('profileScanState')).profileScanState?.status==='complete'));
    const scan=(await mock.storage.local.get('profileScanState')).profileScanState;
    assert.equal(scan.pagesScanned,3);assert.equal(scan.videos.length,3);
    let aborted=false;
    globalThis.fetch=(url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason);},{once:true}));
    await command({type:'profile-scan-start',url:'https://example.test/model/creator/videos'});
    await sleep(20);
    await command({type:'profile-scan-stop'});
    await until(async()=>((await mock.storage.local.get('profileScanState')).profileScanState?.status==='stopped'));
    assert.equal(aborted,true);
  }finally{globalThis.fetch=originalFetch;}
});

test('Clear results waits for a late scanned page, resets saved results and selection, and preserves downloads and history',async()=>{
  const originalFetch=globalThis.fetch,h=await queueHarness([task('1')],1,[['Saved','stream','https://example.test/watch',{}]]);
  let releaseParse,enteredParse;
  const parsing=new Promise(resolve=>{enteredParse=resolve;});
  globalThis.fetch=async()=>new Response('page');
  mock.runtime.sendMessage=async message=>{
    if(message.type==='profile-parse-html'){enteredParse();return new Promise(resolve=>{releaseParse=resolve;});}
    return {};
  };
  try{
    await command({type:'profile-scan-start',url:'https://example.test/model/creator/videos'});
    await parsing;
    await command({type:'profile-selection-update',profileUrl:'https://example.test/model/creator/videos',action:{type:'range'}});
    const clearing=command({type:'profile-results-clear'});
    await sleep(5);
    releaseParse({ok:true,result:{profileName:'Late creator',videos:[{id:'late',url:'https://example.test/view_video.php?viewkey=late'}],nextPages:[]}});
    assert.equal((await clearing).success,true);
    const saved=await mock.storage.local.get(['profileScanState','profileSelectionState']);
    assert.equal(saved.profileScanState.status,'cleared');assert.deepEqual(saved.profileScanState.videos,[]);
    assert.equal(saved.profileScanState.profileName,'');assert.equal(saved.profileScanState.pagesScanned,0);
    assert.deepEqual(saved.profileSelectionState.keys,[]);assert.equal(saved.profileSelectionState.mode,'manual');
    assert.equal(h.tasks().length,1);assert.equal(h.tasks()[0].id,'1');assert.equal(h.engines[0].cacheDeleted,undefined);assert.equal(h.historyRecords.length,1);
  }finally{globalThis.fetch=originalFetch;await h.manager.remove('1');}
});

test('profile batch queues unresolved pages immediately and exposes per-task resolution errors only after a slot opens',async()=>{
  const originalFetch=globalThis.fetch;
  const h=await queueHarness([]);
  const html='var flashvars_123 = '+JSON.stringify({video_title:'Batch title',mediaDefinitions:[{format:'hls',quality:1080,videoUrl:'https://cdn.test/playlist.m3u8'}]})+';';
  globalThis.fetch=async url=>new Response(url.includes('missing')?'no video':url.includes('.m3u8')?'#EXTM3U\n#EXTINF:1,\nsegment.ts\n#EXT-X-ENDLIST':html);
  try{
    const response=await command({type:'profile-batch-start',profileName:'Creator',quality:'best',useChannelFolder:true,videos:[{title:'One',url:'https://example.test/one'},{title:'Missing',url:'https://example.test/missing'}]});
    assert.equal(response.success,true);
    await until(async()=>((await mock.storage.local.get('profileBatchState')).profileBatchState?.status==='complete'));
    const batch=(await mock.storage.local.get('profileBatchState')).profileBatchState;
    assert.equal(batch.enqueued,2);assert.equal(batch.failed,0);assert.equal(batch.processed,2);
    await until(()=>h.engines.length===1);
    assert.match(h.tasks()[0].fileName,/Creator\/One/);
    assert.equal(h.tasks()[1].url,'');assert.equal(h.tasks()[1].status,'queued');
    h.engines[0].cb.onComplete();
    await until(()=>h.tasks().some(task=>task.status==='error'));
    assert.match(h.tasks()[0].error,/No supported/);
    for(const task of h.tasks())await h.manager.remove(task.id);
  }finally{globalThis.fetch=originalFetch;}
});

test('quality sorting is globally ascending across MP4/HLS and leaves unknown quality last',()=>{
  const sorted=sortQualities([{quality:1080,format:'hls'},{quality:240,format:'mp4'},{quality:480,format:'mp4'},{quality:240,format:'hls'},{quality:'Auto',format:'mp4'}]);
  assert.deepEqual(sorted.map(video=>video.quality),[240,240,480,1080,'Auto']);
  assert.equal(sorted[0].format,'mp4');
});
test('download labels match stable video pages and never conflate different /videos/ pages',()=>{
  const records=[{pageUrl:'https://www.example.test/view_video.php?viewkey=one&ref=old',url:'old-signed-stream'}];
  assert.ok(downloadedRecord(records,'https://example.test/view_video.php?viewkey=one&ref=new','new-signed-stream'));
  assert.equal(downloadedRecord(records,'https://example.test/view_video.php?viewkey=two'),undefined);
  assert.notEqual(videoKey('https://example.test/videos/first-123'),videoKey('https://example.test/videos/second-456'));
  assert.equal(videoKey('https://example.test/video.abcd/old-slug'),videoKey('https://example.test/video.abcd/new-slug'));
});
test('history preserves legacy records and detailed completions; thumbnail preference persists',async()=>{
  globalThis.chrome=mock=chromeMock();
  const {s:history,t:settings}=await import('../assets/js/downloadSettingsStorage.CsrP3JcJ.js');
  await mock.storage.local.set({m3u8DownloadHistory:{records:[{id:'legacy',fileName:'old video',completedAt:1}]}});
  await history.addRecord('Creator/New video','stream','https://example.test/watch?id=1',{taskId:'completed',batchId:'saved-batch',title:'New video',creator:'Creator',quality:'720',format:'mp4',thumbnail:'https://example.test/thumb.jpg',bytes:100,downloadId:42});
  const records=(await history.get()).records;
  assert.equal(records.length,2);assert.equal(records[1].id,'legacy');assert.equal(records[0].downloadId,42);assert.equal(records[0].title,'New video');assert.equal(records[0].bytes,100);assert.equal(records[0].batchId,'saved-batch');
  for(let i=0;i<51;i++)await history.addRecord('Video '+i,'stream'+i,'https://example.test/watch?id='+i);
  assert.equal((await history.get()).records.length,52,'history must deduplicate identical videoKey and retain all distinct downloads beyond 50 records');
  await settings.setShowThumbnails(false);assert.equal((await settings.get()).showThumbnails,false);
  await settings.setShowThumbnails(true);assert.equal((await settings.get()).showThumbnails,true);
});
test('completion records video metadata and browser download ID only after success',async()=>{
  const h=await queueHarness([{...task('1'),batchId:'saved-batch',title:'Saved title',creator:'Creator',quality:'720',thumbnail:'https://example.test/thumb.jpg'}]);
  assert.equal(h.historyRecords.length,0);
  h.engines[0].cb.onProgress({progress:95,bytesReceived:123,isFileDownloading:true,chromeDownloadId:42});
  h.engines[0].cb.onComplete();await until(()=>h.historyRecords.length===1);
  assert.equal(h.historyRecords[0][3].title,'Saved title');assert.equal(h.historyRecords[0][3].downloadId,42);assert.equal(h.historyRecords[0][3].bytes,123);assert.equal(h.historyRecords[0][3].batchId,'saved-batch');
});
test('Cancel aborts resolution, removes active and queued creator batch tasks, and preserves unrelated downloads',async()=>{
  const originalFetch=globalThis.fetch,h=await queueHarness([task('1')],2);
  let pending=false,aborted=false;
  const html='var flashvars_1 = '+JSON.stringify({mediaDefinitions:[{format:'hls',quality:720,videoUrl:'https://cdn.test/video.m3u8'}]})+';';
  globalThis.fetch=(url,{signal})=>{
    if(url.includes('pending')){pending=true;return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason);},{once:true}));}
    return Promise.resolve(new Response(url.includes('.m3u8')?'#EXTM3U\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST':html));
  };
  try{
    const started=await command({type:'profile-batch-start',profileUrl:'https://example.test/model/alex/videos',profileName:'Alex',quality:'best',videos:[{title:'Pending',url:'https://example.test/pending'},{title:'One',url:'https://example.test/one'},{title:'Two',url:'https://example.test/two'}]});
    await until(()=>pending);await until(()=>h.tasks().filter(task=>task.batchId).length===3);
    const result=await command({type:'profile-batch-cancel',batchId:started.batchId,profileKey:'example.test/model/alex'});
    assert.equal(result.success,true);assert.equal(result.cancelled,3);assert.equal(aborted,true);
    assert.deepEqual(h.tasks().map(task=>task.id),['1']);assert.equal(h.engines[0].cacheDeleted,undefined);assert.equal(h.engines.length,1);assert.equal(h.historyRecords.length,0);
    assert.equal((await mock.storage.local.get('profileBatchState')).profileBatchState.status,'cancelled');
    await h.manager.remove('1');
  }finally{globalThis.fetch=originalFetch;}
});
test('Cancel fences an enqueue already in progress so no late batch download survives',async()=>{
  const originalFetch=globalThis.fetch,h=await queueHarness([]);
  let release,entered=false;
  const baseEnqueue=h.queueStorage.enqueue;
  h.queueStorage.enqueue=async value=>{entered=true;await new Promise(resolve=>{release=resolve;});return baseEnqueue(value);};
  const html='var flashvars_1 = '+JSON.stringify({mediaDefinitions:[{format:'hls',quality:720,videoUrl:'https://cdn.test/video.m3u8'}]})+';';
  globalThis.fetch=async url=>new Response(url.includes('.m3u8')?'#EXTM3U\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST':html);
  try{
    const started=await command({type:'profile-batch-start',profileUrl:'https://example.test/model/alex',profileName:'Alex',videos:[{title:'One',url:'https://example.test/one'}]});
    await until(()=>entered);
    const cancellation=command({type:'profile-batch-cancel',batchId:started.batchId,profileKey:'example.test/model/alex'});
    await sleep(10);release();
    assert.equal((await cancellation).success,true);assert.equal(h.tasks().length,0);assert.equal(h.engines.length,0);
  }finally{globalThis.fetch=originalFetch;}
});

test('Cancel also stops a browser file save after batch resolution is finished',async()=>{
  const h=await queueHarness([{...task('1'),batchId:'finished-batch',batchProfileKey:'example.test/model/alex'},task('2')],2);
  await mock.storage.local.set({profileBatchState:{id:'finished-batch',profileKey:'example.test/model/alex',status:'complete'}});
  h.engines[0].cb.onProgress({progress:95,bytesReceived:123,isFileDownloading:true,chromeDownloadId:42});
  const cancelled=[];mock.downloads.cancel=async id=>cancelled.push(id);
  const response=await command({type:'profile-batch-cancel',batchId:'finished-batch',profileKey:'example.test/model/alex'});
  assert.equal(response.success,true);assert.deepEqual(cancelled,[42]);assert.deepEqual(h.tasks().map(task=>task.id),['2']);assert.equal(h.historyRecords.length,0);
  await h.manager.remove('2');
});

test('profile batches skip downloaded pages before fetching, even when submitted with a new quality',async()=>{
  const originalFetch=globalThis.fetch;
  const h=await queueHarness([],1,[['Old video','expired-stream','https://www.example.test/view_video.php?viewkey=old&ref=history',{quality:'240'}]]);
  const requests=[];
  const html='var flashvars_1 = '+JSON.stringify({mediaDefinitions:[{format:'hls',quality:1080,videoUrl:'https://cdn.test/video.m3u8'}]})+';';
  globalThis.fetch=async url=>{requests.push(url);return new Response(url.includes('.m3u8')?'#EXTM3U\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST':html);};
  try {
    await command({type:'profile-batch-start',profileName:'Creator',quality:'1080',videos:[{title:'Old video',url:'https://example.test/view_video.php?viewkey=old&ref=profile'},{title:'New video',url:'https://example.test/view_video.php?viewkey=new'}]});
    await until(async()=>((await mock.storage.local.get('profileBatchState')).profileBatchState?.status==='complete'));
    const batch=(await mock.storage.local.get('profileBatchState')).profileBatchState;
    assert.equal(batch.skipped,1);assert.equal(batch.enqueued,1);assert.equal(batch.processed,2);assert.equal(batch.failed,0);
    assert.ok(requests.every(url=>!url.includes('viewkey=old')));
    assert.equal(h.tasks().length,1);assert.ok(h.tasks()[0].pageUrl.includes('viewkey=new'));
    for(const task of h.tasks())await h.manager.remove(task.id);
  } finally {globalThis.fetch=originalFetch;}
});

test('a completion during queued page resolution is rechecked before starting a transfer',async()=>{
  const originalFetch=globalThis.fetch,h=await queueHarness([]);
  const page='https://example.test/view_video.php?viewkey=race';
  const html='var flashvars_1 = '+JSON.stringify({mediaDefinitions:[{format:'hls',quality:720,videoUrl:'https://cdn.test/video.m3u8'}]})+';';
  globalThis.fetch=async url=>{
    if(url===page)h.historyRecords.push(['Finished elsewhere','another-stream',page,{}]);
    return new Response(url.includes('.m3u8')?'#EXTM3U\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST':html);
  };
  try {
    await command({type:'profile-batch-start',profileName:'Creator',videos:[{title:'Race video',url:page}]});
    await until(async()=>((await mock.storage.local.get('profileBatchState')).profileBatchState?.status==='complete'));
    const batch=(await mock.storage.local.get('profileBatchState')).profileBatchState;
    assert.equal(batch.enqueued,1);assert.equal(batch.processed,1);
    await until(()=>h.tasks().length===0);
    assert.equal(h.tasks().length,0);assert.equal(h.engines.length,0);
  } finally {globalThis.fetch=originalFetch;}
});

test('queued batch items that are already downloaded are removed before starting',async()=>{
  const page='https://example.test/view_video.php?viewkey=done';
  const h=await queueHarness([{...task('1'),batchId:'old-batch',pageUrl:page}],1,[['Done','different-signed-stream',page,{}]]);
  assert.equal(h.tasks().length,0);assert.equal(h.engines.length,0);
});

test('range selection includes both endpoints in listing order, skips history and supports reverse and single-video ranges',()=>{
  const videos=Array.from({length:8},(_,i)=>({id:String(i),url:`https://example.test/view_video.php?viewkey=${i}`}));
  const history=[{pageUrl:videos[3].url}],keys=videos.map(video=>videoKey(video.url));
  for(const [start,end,expected]of [[1,5,['1','2','4','5']],[5,1,['1','2','4','5']],[2,2,['2']]]){
    let selection=changeSelection(null,{type:'range'},videos,history);
    selection=changeSelection(selection,{type:'pick',key:keys[start]},videos,history);
    assert.equal(selectionView(videos,selection,history).complete,false);
    selection=changeSelection(selection,{type:'pick',key:keys[end]},videos,history);
    const restored=JSON.parse(JSON.stringify(selection));
    assert.deepEqual(selectionView(videos,restored,history).videos.map(video=>video.id),expected);
    assert.equal(selectionView(videos,restored,history).complete,true);
  }
});

test('range endpoints survive scanning additional pages without selecting outside the range',()=>{
  const videos=Array.from({length:10},(_,i)=>({id:String(i),url:`https://example.test/view_video.php?viewkey=${i}`}));
  const selection={mode:'range',start:videoKey(videos[2].url),end:videoKey(videos[7].url)};
  assert.equal(selectionView(videos.slice(0,5),selection).complete,false);
  assert.deepEqual(selectionView(videos,selection).videos.map(video=>video.id),['2','3','4','5','6','7']);
  const manual=changeSelection(selection,{type:'toggle',key:videoKey(videos[4].url)},videos);
  assert.deepEqual(selectionView(videos,manual).videos.map(video=>video.id),['2','3','5','6','7']);
  assert.equal(selectionView(videos,changeSelection(manual,{type:'clear'},videos)).videos.length,0);
  assert.equal(selectionView(videos,changeSelection(manual,{type:'new'},videos)).videos.length,10);
});

test('default selection remembers deselections while adding newly scanned videos',()=>{
  const videos=[{url:'https://example.test/view_video.php?viewkey=one'},{url:'https://example.test/view_video.php?viewkey=two'}];
  const selection=changeSelection(null,{type:'toggle',key:videoKey(videos[0].url)},videos.slice(0,1));
  assert.deepEqual(selectionView(videos,selection).videos,[videos[1]]);
});

test('shared webpage range mutations serialize and the background batches only that completed range',async()=>{
  const originalFetch=globalThis.fetch;
  const videos=Array.from({length:7},(_,i)=>({id:String(i),url:`https://example.test/view_video.php?viewkey=${i}`,title:'Video '+i}));
  const h=await queueHarness([],1,[['Downloaded','old',videos[3].url,{}]]);
  const profileUrl='https://example.test/model/creator/videos';
  const scan={profileUrl,profileName:'Creator',status:'scanning',videos,pagesScanned:3};
  await mock.storage.local.set({profileScanState:scan});
  await command({type:'profile-selection-update',profileUrl,action:{type:'range'}});
  await Promise.all([1,5].map(i=>command({type:'profile-selection-update',profileUrl,action:{type:'pick',key:videoKey(videos[i].url)},video:videos[i]})));
  const saved=(await mock.storage.local.get('profileSelectionState')).profileSelectionState;
  assert.equal(saved.start,videoKey(videos[1].url));assert.equal(saved.end,videoKey(videos[5].url));
  const early=await command({type:'profile-batch-selected',profileUrl,quality:'720'});
  assert.equal(early.success,false);assert.match(early.error,/Finish scanning/);
  await mock.storage.local.set({profileScanState:{...scan,status:'complete'}});
  const html='var flashvars_123 = '+JSON.stringify({mediaDefinitions:[{format:'hls',quality:720,videoUrl:'https://cdn.test/stream.m3u8'}]})+';';
  globalThis.fetch=async url=>new Response(url.includes('.m3u8')?'#EXTM3U\n#EXTINF:1,\nsegment.ts\n#EXT-X-ENDLIST':html);
  try{
    assert.equal((await command({type:'profile-batch-selected',profileUrl,quality:'720'})).success,true);
    await until(async()=>((await mock.storage.local.get('profileBatchState')).profileBatchState?.status==='complete'));
    assert.deepEqual(h.tasks().map(task=>task.pageUrl),[1,2,4,5].map(i=>videos[i].url));
    for(const task of h.tasks())await h.manager.remove(task.id);
    const other=await command({type:'profile-batch-selected',profileUrl:'https://example.test/model/other/videos'});
    assert.equal(other.success,false);
  }finally{globalThis.fetch=originalFetch;}
});

test('DirectDownloader avoids duplicate "Cached data was kept" and double punctuation on refresh failure', async () => {
  const storage = memoryStorage();
  storage.files.set('file', [1, 2]);
  let attempts = 0;
  let error = '';
  const downloader = new DirectDownloader({
    storage,
    saveFile: async () => assert.fail('Should not save on 403 refresh failure'),
    resolveSource: async () => {
      throw Error('Source expired. Cached data was kept.');
    },
    fetcher: async () => {
      attempts++;
      return new Response('Forbidden', {status: 403});
    }
  });
  await downloader.start({
    url: 'https://example.test/expired.mp4',
    opfsFileName: 'file',
    fileName: 'file',
    format: 'mp4',
    resumeFromByte: 2,
    onError: message => { error = message; }
  });
  assert.equal(attempts, 1);
  assert.equal((error.match(/cached data was kept/gi) || []).length, 1, error);
  assert.doesNotMatch(error, /\.\./, error);
});

test('Popup/Overlay state & events support unblessed chrome.tabs === undefined messaging, open-extension-tab, and bounded master .m3u8 expansion', async () => {
  const prevChrome = globalThis.chrome;
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  const sentMessages = [];
  const postedToParent = [];
  const masterPlaylist = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720',
    '720/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1920x1080',
    '1080/index.m3u8'
  ].join('\n');

  globalThis.chrome = {
    runtime: {
      id: 'popup-unit',
      sendMessage: (msg, cb) => {
        sentMessages.push(msg);
        let res = {success: true};
        if (msg.type === 'mf-tab-get') res = {success: true, tab: {id: msg.tabId, url: 'https://video.test/watch'}};
        else if (msg.type === 'mf-tab-send') res = {success: true, result: {videoInfos: [{videoUrl: 'https://cdn.test/v.mp4', format: 'mp4', quality: 720}]}};
        else if (msg.type === 'ext-fetch-text') {
          res = msg.url === 'https://cdn.test/master.m3u8'
            ? {ok: true, text: masterPlaylist}
            : {ok: false, error: 'HTTP 404'};
        }
        cb?.(res);
        return Promise.resolve(res);
      }
    },
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
        onChanged: {addListener() {}}
      },
      onChanged: {addListener() {}}
    }
  };
  globalThis.window = {
    parent: {postMessage: (msg, target) => postedToParent.push({msg, target})}
  };
  globalThis.document = {
    documentElement: {dataset: {surface: 'overlay'}},
    querySelectorAll: () => [],
    querySelector: () => null
  };

  try {
    const {state, getTabById, sendTabMessage, mergeDetectedVideos, setRenderHandler} = await import('../src/pages/popup/state.js');
    const {bindEvents} = await import('../src/pages/popup/events.js');

    let renders = 0;
    setRenderHandler(() => { renders++; });

    // Unblessed iframe helpers (chrome.tabs is undefined)
    const tab = await getTabById(42);
    assert.equal(tab.url, 'https://video.test/watch');
    const tabReply = await sendTabMessage(42, {command: 'get_video_info'});
    assert.equal(tabReply.videoInfos[0].videoUrl, 'https://cdn.test/v.mp4');
    assert.equal(sentMessages.some(m => m.type === 'mf-tab-get' && m.tabId === 42), true);
    assert.equal(sentMessages.some(m => m.type === 'mf-tab-send' && m.tabId === 42 && m.payload.command === 'get_video_info'), true);

    // Master .m3u8 expansion replaces expanded master while preserving failed master
    state.activeBrowserTabId = 42;
    state.activePageUrl = 'https://video.test/watch';
    state.activeTab = 'video';
    state.detectedVideos = [];
    state.hasSiteDetection = false;
    mergeDetectedVideos([
      {videoUrl: 'https://cdn.test/master.m3u8', format: 'm3u8', quality: 'Auto', pageUrl: 'https://video.test/watch'},
      {videoUrl: 'https://cdn.test/broken-master.m3u8', format: 'm3u8', quality: 'Auto', pageUrl: 'https://video.test/watch'}
    ], true, false);
    await until(() => state.detectedVideos.some(v => v.videoUrl === 'https://cdn.test/1080/index.m3u8'));
    assert.deepEqual(
      state.detectedVideos.map(v => [v.videoUrl, v.quality]),
      [
        ['https://cdn.test/720/index.m3u8', 720],
        ['https://cdn.test/1080/index.m3u8', 1080],
        ['https://cdn.test/broken-master.m3u8', 'Auto']
      ]
    );
    assert.ok(renders >= 1);

    // #btn-open-browser-tab inside unblessed overlay sends open-extension-tab + closes overlay
    const listeners = new Map();
    const fakeApp = {
      querySelectorAll: () => [],
      querySelector: () => ({
        addEventListener() {},
        scrollTop: 0
      }),
      addEventListener: (type, fn) => listeners.set(type, fn)
    };
    bindEvents(fakeApp);
    const openBtn = {closest: sel => (sel === '#btn-open-browser-tab' ? openBtn : null)};
    await listeners.get('click')({target: openBtn});
    assert.equal(sentMessages.some(m => m.type === 'open-extension-tab' && m.sourceTabId === 42), true);
    assert.deepEqual(postedToParent, [{msg: {type: 'mediaflow-overlay-close'}, target: '*'}]);
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

test('storage exports visitedStorage, historySyncStateStorage, setAutoResumePaused, and validates historySyncConfig', async () => {
  globalThis.chrome = mock = chromeMock();
  const {
    visitedStorage,
    historySyncStateStorage,
    settingsStorage,
    validateHistorySyncUrl
  } = await import('../assets/js/storage.js');

  const initialSettings = await settingsStorage.get();
  assert.equal(initialSettings.autoResumePaused, false);
  assert.equal(initialSettings.historySyncEnabled, false);
  assert.equal(initialSettings.historySyncUrl, '');
  assert.equal(initialSettings.historySyncToken, '');

  assert.equal(await settingsStorage.setAutoResumePaused(true), true);
  assert.equal((await settingsStorage.get()).autoResumePaused, true);
  assert.equal(await settingsStorage.setAutoResumePaused(false), false);

  assert.equal(validateHistorySyncUrl('http://127.0.0.1:4789/'), 'http://127.0.0.1:4789');
  assert.equal(validateHistorySyncUrl('https://demo-default-rtdb.firebaseio.com/.json'), 'https://demo-default-rtdb.firebaseio.com');
  assert.equal(validateHistorySyncUrl(''), '');
  assert.throws(() => validateHistorySyncUrl('mongodb+srv://cluster/db'), /server\/history-server\.mjs/);

  const savedSync = await settingsStorage.setHistorySyncConfig({
    enabled: true,
    url: 'https://sync.example.com/path/',
    token: 'tok-1'
  });
  assert.deepEqual(savedSync, {
    historySyncEnabled: true,
    historySyncUrl: 'https://sync.example.com/path',
    historySyncToken: 'tok-1'
  });

  await visitedStorage.set({keys: ['pornhub:viewkey:v1']});
  assert.deepEqual((await visitedStorage.get()).keys, ['pornhub:viewkey:v1']);

  const syncState = await historySyncStateStorage.get();
  assert.deepEqual(syncState, {
    lastSyncedAt: 0,
    lastError: '',
    backend: '',
    lastPulledCount: 0,
    lastPushedCount: 0,
    dedupedCount: 0,
    nextSyncAt: 0,
    pendingUpserts: [],
    pendingDeletes: [],
    pendingClearAt: 0
  });
});

test('visited-index warms from history, matches canonical mirrors, caps LRU size, and falls back to getVisits', async () => {
  globalThis.chrome = mock = chromeMock();
  const {visitedStorage} = await import('../assets/js/storage.js');
  const {createVisitedIndex} = await import('../assets/js/visited-index.js');

  await visitedStorage.set({keys: []});
  const messages = [];
  let now = 1000;
  const searchCalls = [];
  const visitCalls = [];

  const historyApi = {
    onVisited: event(),
    async search(query) {
      searchCalls.push(query);
      return [
        {url: 'https://xhamster42.desi/videos/mirror-clip-998877'},
        {url: 'https://news.example.com/not-a-video'}
      ];
    },
    async getVisits({url}) {
      visitCalls.push(url);
      if (url.includes('viewkey=visited_older')) return [{visitId: '1', visitTime: 500}];
      return [];
    }
  };
  const tabsApi = {onUpdated: event()};
  const runtimeApi = {sendMessage: async msg => { messages.push(msg); return {ok: true}; }};

  const index = createVisitedIndex({
    visitedStorage,
    historyApi,
    tabsApi,
    runtimeApi,
    maxKeys: 3,
    warmThrottleMs: 10_000,
    now: () => now
  });
  index.attachListeners();

  // warmVisitedIndex indexes recognized video pages and throttles repeat calls.
  await index.warmVisitedIndex();
  await index.warmVisitedIndex();
  assert.equal(searchCalls.length, 1);

  // Mirror domain check matches xhamster42.desi against xhamster.com.
  const mirrorCheck = await index.checkVisitedVideos([
    'https://xhamster.com/videos/mirror-clip-998877',
    'https://www.pornhub.com/view_video.php?viewkey=visited_older',
    'https://www.pornhub.com/view_video.php?viewkey=never_visited'
  ]);
  assert.deepEqual(mirrorCheck.visitedKeys.sort(), [
    'pornhub:viewkey:visited_older',
    'xhamster/videos/mirror-clip-998877'
  ]);
  assert.equal(visitCalls.length, 2);

  // recordVisitedUrl broadcasts new keys and ignores non-video URLs.
  assert.equal(await index.recordVisitedUrl('https://example.test/about'), '');
  const recordedKey = await index.recordVisitedUrl('https://www.pornhub.com/view_video.php?viewkey=fresh1');
  assert.equal(recordedKey, 'pornhub:viewkey:fresh1');
  assert.ok(messages.some(m => m.type === 'mediaflow-visited-updated' && m.keys.includes('pornhub:viewkey:fresh1')));

  // LRU maxKeys=3 evicts oldest key when 4th key is added.
  await index.recordVisitedUrl('https://www.pornhub.com/view_video.php?viewkey=fresh2');
  assert.equal(index.size(), 3);
  assert.equal(index.hasKey('xhamster/videos/mirror-clip-998877'), false);
  assert.deepEqual((await visitedStorage.get()).keys.length, 3);
});

test('eta.js formats durations, resolves byte info, estimates task ETAs, and summarizes parallel queue metrics', async () => {
  const {
    formatDuration,
    taskBytesInfo,
    estimateTaskEta,
    summarizeQueueMetrics
  } = await import('../assets/js/eta.js');

  // formatDuration edge cases
  assert.equal(formatDuration(0), '');
  assert.equal(formatDuration(-5), '');
  assert.equal(formatDuration(0.4), '< 1s');
  assert.equal(formatDuration(42), '42s');
  assert.equal(formatDuration(125), '2m 05s');
  assert.equal(formatDuration(3661), '1h 01m');
  assert.equal(formatDuration(90000), '1d 1h');
  assert.equal(formatDuration(NaN), '');
  assert.equal(formatDuration(Infinity), '');
  assert.equal(formatDuration(100 * 86400), '');

  // taskBytesInfo: exact direct, HLS estimated, clamping, outputBytes locking, legacy segment fallback
  assert.deepEqual(
    taskBytesInfo({fetchedBytes: 500, totalBytes: 2000, totalBytesEstimated: false}),
    {downloadedBytes: 500, totalBytes: 2000, estimated: false, remainingBytes: 1500}
  );
  assert.deepEqual(
    taskBytesInfo({fetchedBytes: 500, totalBytes: 2000, totalBytesEstimated: true}),
    {downloadedBytes: 500, totalBytes: 2000, estimated: true, remainingBytes: 1500}
  );
  assert.deepEqual(
    taskBytesInfo({fetchedBytes: 2500, totalBytes: 2000, totalBytesEstimated: false}),
    {downloadedBytes: 2000, totalBytes: 2000, estimated: false, remainingBytes: 0}
  );
  assert.deepEqual(
    taskBytesInfo({fetchedBytes: 1800, totalBytes: 2000, totalBytesEstimated: true, outputBytes: 1950, outputReady: true}),
    {downloadedBytes: 1950, totalBytes: 1950, estimated: false, remainingBytes: 0}
  );
  assert.deepEqual(
    taskBytesInfo({fetchedBytes: 1000, format: 'm3u8', finishNum: 2, targetSegment: 10}),
    {downloadedBytes: 1000, totalBytes: 5000, estimated: true, remainingBytes: 4000}
  );

  // estimateTaskEta
  const activeEta = estimateTaskEta({status: 'downloading', fetchedBytes: 1000, totalBytes: 5000, downloadSpeed: 1000});
  assert.deepEqual(activeEta, {seconds: 4, estimated: false, basedOnQueueSpeed: false});
  const queuedEta = estimateTaskEta({status: 'queued', totalBytes: 6000}, {fallbackSpeed: 1500});
  assert.deepEqual(queuedEta, {seconds: 4, estimated: true, basedOnQueueSpeed: true});
  const pausedEta = estimateTaskEta({status: 'paused', cachedBytes: 1000, totalBytes: 5000}, {fallbackSpeed: 1000});
  assert.deepEqual(pausedEta, {seconds: 4, estimated: true, basedOnQueueSpeed: true});
  assert.equal(estimateTaskEta({status: 'downloading', fetchedBytes: 1000, totalBytes: 5000, downloadSpeed: 0}), null);
  assert.equal(estimateTaskEta({status: 'error', totalBytes: 5000}, {fallbackSpeed: 1000}), null);
  assert.equal(estimateTaskEta({status: 'retrying', totalBytes: 5000, downloadSpeed: 1000}), null);
  assert.equal(estimateTaskEta({status: 'downloading', phase: 'saving', totalBytes: 5000, downloadSpeed: 1000}), null);
  assert.equal(estimateTaskEta({status: 'downloading', phase: 'converting', totalBytes: 5000, downloadSpeed: 1000}), null);
  assert.equal(estimateTaskEta({status: 'downloading', isFileDownloading: true, totalBytes: 5000, downloadSpeed: 1000}), null);

  // summarizeQueueMetrics: parallel max(slowestActive, totalRemaining / aggSpeed) + paused exclusion + partial flag
  const parallel = summarizeQueueMetrics([
    {status: 'downloading', fetchedBytes: 0, totalBytes: 10000, downloadSpeed: 100}, // 100s slow file
    {status: 'downloading', fetchedBytes: 0, totalBytes: 9000, downloadSpeed: 900}, // 10s fast file
    {status: 'queued', totalBytes: 10000}, // 10k queued
    {status: 'paused', totalBytes: 50000}, // excluded from ETA
    {status: 'queued'} // unsized -> partial flag
  ]);
  assert.equal(parallel.aggregateSpeed, 1000);
  assert.equal(parallel.avgActiveSpeed, 500);
  assert.equal(parallel.activeTransferCount, 2);
  assert.equal(parallel.totalEtaSeconds, 100); // max(100, (10000+9000+10000)/1000 = 29)
  assert.equal(parallel.totalEtaPartial, true);
  assert.equal(parallel.totalBytesPartial, true);
  assert.equal(parallel.sizedCount, 4);
  assert.equal(parallel.unsizedCount, 1);
});

test('popup source URL helpers, task cards, and split-pane tab rendering preserve invariants', async () => {
  const prevDocument = globalThis.document;
  try {
    const {
      getTaskSourceUrl,
      getSourceDomain,
      hasOpenablePageUrl,
      taskProgressNumsHtml,
      queueTotalsBarHtml
    } = await import('../src/pages/popup/format.js');
    const {state} = await import('../src/pages/popup/state.js');
    const {renderTaskCard, renderVideoQueueTab} = await import('../src/pages/popup/tabs/queue.js');

    // getTaskSourceUrl & getSourceDomain
    assert.equal(
      getTaskSourceUrl({pageUrl: 'https://www.vimeo.com/12345', url: 'https://cdn.vimeo.com/a.mp4'}),
      'https://www.vimeo.com/12345'
    );
    assert.equal(
      getTaskSourceUrl({pageUrl: 'javascript:alert(1)', url: 'https://cdn.example.com/clip.mp4'}),
      'https://cdn.example.com/clip.mp4'
    );
    assert.equal(getTaskSourceUrl({pageUrl: 'blob:https://example.com/abc', url: 'chrome-extension://abc/x'}), '');
    assert.equal(getSourceDomain('https://www.dailymotion.com/video/x8abcde'), 'dailymotion.com');
    assert.equal(getSourceDomain('not-a-url'), '');
    assert.equal(hasOpenablePageUrl({url: 'https://cdn.example.com/a.mp4'}), false);
    assert.equal(hasOpenablePageUrl({pageUrl: 'https://example.com/watch'}), true);

    // renderTaskCard: source chip, data-source-url, no title overlap, speed badge & ETA/size
    const activeTask = {
      id: 't1',
      fileName: 'Aerial Iceland 4K.mp4',
      status: 'downloading',
      progress: 50,
      fetchedBytes: 50 * 1024 * 1024,
      totalBytes: 100 * 1024 * 1024,
      downloadSpeed: 2 * 1024 * 1024,
      format: 'mp4',
      outputFormat: 'mp4',
      pageUrl: 'https://www.vimeo.com/999',
      url: 'https://cdn.vimeo.com/999.mp4'
    };
    const cardHtml = renderTaskCard(activeTask, 2 * 1024 * 1024);
    assert.match(cardHtml, /data-source-url="https:\/\/www\.vimeo\.com\/999"/);
    assert.match(cardHtml, /data-source-domain="vimeo\.com"/);
    assert.match(cardHtml, /class="task-source-chip"/);
    assert.doesNotMatch(cardHtml, /class="task-title" title=/);
    assert.match(cardHtml, /2\.0 MB\/s/);
    assert.match(cardHtml, /50\.0 MB \/ 100\.0 MB/);
    assert.match(cardHtml, /class="task-eta-badge"/);

    // taskProgressNumsHtml preserves .task-speed-badge format
    assert.match(taskProgressNumsHtml(activeTask), /task-speed-badge[\s\S]*2\.0 MB\/s/);
    assert.match(queueTotalsBarHtml({
      aggregateSpeed: 2 * 1024 * 1024,
      activeTransferCount: 1,
      totalDownloadedBytes: 50 * 1024 * 1024,
      totalKnownBytes: 100 * 1024 * 1024,
      totalBytesEstimated: false,
      totalBytesPartial: false,
      totalEtaSeconds: 25,
      totalEtaEstimated: false,
      totalEtaPartial: false
    }), /Total ETA[\s\S]*25s[\s\S]*Total size[\s\S]*50\.0 MB \/ 100\.0 MB/);

    // renderVideoQueueTab: tab dual-pane vs popup single-pane + .queue-summary + .size-badge
    state.downloadView = 'detected';
    state.detectedVideos = [
      {videoUrl: 'https://cdn.test/720.mp4', format: 'mp4', quality: '720p', totalBytes: 25 * 1024 * 1024}
    ];
    state.tasks = [
      activeTask,
      {id: 'e1', fileName: 'Err1', status: 'error', error: 'Fail 1'},
      {id: 'e2', fileName: 'Err2', status: 'error', error: 'Fail 2'},
      {id: 'e3', fileName: 'Err3', status: 'error', error: 'Fail 3'},
      {id: 'e4', fileName: 'Err4', status: 'error', error: 'Fail 4'}
    ];

    globalThis.document = {documentElement: {dataset: {surface: 'tab'}}};
    const tabHtml = renderVideoQueueTab();
    assert.match(tabHtml, /class="detected-pane"/);
    assert.match(tabHtml, /data-pane="detected"/);
    assert.match(tabHtml, /data-pane="queue"/);
    assert.match(tabHtml, /class="size-badge"[^>]*>25\.0 MB</);
    assert.match(tabHtml, /1 active · 0 waiting · 4 need attention/);
    assert.match(tabHtml, /data-role="queue-totals"/);

    globalThis.document = {documentElement: {dataset: {surface: 'popup'}}};
    const popupDetectedHtml = renderVideoQueueTab();
    assert.doesNotMatch(popupDetectedHtml, /class="detected-pane"/);
    assert.doesNotMatch(popupDetectedHtml, /data-pane="queue"/);
    assert.match(popupDetectedHtml, /class="size-badge"[^>]*>25\.0 MB</);

    state.downloadView = 'queue';
    const popupQueueHtml = renderVideoQueueTab();
    assert.match(popupQueueHtml, /data-pane="queue"/);
    assert.match(popupQueueHtml, /1 active · 0 waiting · 4 need attention/);
    assert.match(popupQueueHtml, /data-role="queue-totals"/);
  } finally {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});
