import test from 'node:test';
import assert from 'node:assert/strict';
import {HlsDownloader,removeHlsCache} from '../assets/js/hls-downloader.js';
import {DirectDownloader} from '../assets/js/direct-downloader.js';
import {parsePlaylist,encryptionIV,expandHlsChoices,chooseVariant,isMasterHlsPlaylist} from '../assets/js/hls-playlist.js';
import {Mp4File} from '../assets/js/mp4-file.js';
import {MP4_CONVERTER_VERSION} from '../assets/js/mp4-output.js';
import {resolveMedia} from '../assets/js/media-resolver.js';
import {fragment,mediaPayload,initSegment,memoryRoot} from './fixtures/mp4.mjs';

function storageFixture() {
  const files = new Map();
  const missing = () => new DOMException('Missing file','NotFoundError');
  const root = {
    async getFileHandle(name,{create=false}={}) {
      if (!files.has(name)) { if (!create) throw missing(); files.set(name,new Uint8Array()); }
      return {
        async getFile() { if (!files.has(name)) throw missing(); return new Blob([files.get(name)]); },
        async createWritable({keepExistingData=false}={}) {
          let staged = keepExistingData ? files.get(name).slice() : new Uint8Array(), position=0;
          return {
            async seek(n) { position=n; },
            async write(value) {
              const data = typeof value === 'string' ? new TextEncoder().encode(value) : value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : new Uint8Array(value);
              const next = new Uint8Array(Math.max(staged.length,position+data.length)); next.set(staged); next.set(data,position); staged=next; position+=data.length;
            },
            async close() { files.set(name,staged); },async abort() {}
          };
        }
      };
    },
    async removeEntry(name) { if(!files.delete(name))throw missing(); },
    async *entries() { for(const name of [...files.keys()])yield [name,{kind:'file'}]; }
  };
  return {files,getDirectory:async()=>root};
}
const playlist = (count=4,token='') => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n'+Array.from({length:count},(_,i)=>`#EXTINF:2,\nseg-${i}.ts${token}`).join('\n')+'\n#EXT-X-ENDLIST';
const options={opfsFileName:'test.ts',fileName:'test',quality:'best'};
const source='https://video.test/list.m3u8';
const bodyFor = i => Uint8Array.of(i+1,i+11);
function fixtureFetcher(calls,text=playlist()) {
  return function(url) {
    assert.equal(this,globalThis,'fetch must retain the Window/Worker global receiver');
    calls.push(url);
    if(url.includes('.m3u8'))return Promise.resolve(new Response(text));
    return Promise.resolve(new Response(bodyFor(Number(url.match(/seg-(\d+)/)?.[1] || 0))));
  };
}

const tsPacket = marker => {const packet=new Uint8Array(188);packet[0]=0x47;packet[187]=marker;return packet;};
function recordingMux(markers,onFlush=()=>{}) {
  let listener,marker;
  return {on(event,fn){if(event==='data')listener=fn;},push(data){marker=data.at(-1);},flush(){markers.push(marker);listener(fragment(marker));onFlush(marker);},dispose(){}};
}

test('new HLS downloads start without probing missing segment files and track out-of-order progress',async()=>{
  const storage=storageFixture(),root=await storage.getDirectory(),lookup=root.getFileHandle.bind(root),probes=[],progress=[];
  root.getFileHandle=async(name,options)=>{if(name.includes('.hls-seg-') && !options?.create)probes.push(name);return lookup(name,options);};
  let firstRequest=true,saved=false,error;
  const master='#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2,\nseg-0.ts\n#EXTINF:2,\nseg-1.ts\n#EXT-X-ENDLIST';
  const engine=new HlsDownloader({storage,maxConcurrent:3,fetcher:async url=>{
    if(url===source)return new Response(master);
    if(firstRequest){firstRequest=false;assert.deepEqual(probes,[],'new downloads must not scan for nonexistent checkpoints');}
    if(url.includes('seg-0'))await new Promise(resolve=>setTimeout(resolve,15));
    return new Response(Uint8Array.of(1,2));
  },onProgress:value=>progress.push([value.finishNum,value.targetSegment]),onFailure:value=>{error=value;},saveFile:async()=>{saved=true;}});
  await engine.start(source,options);
  assert.equal(error,undefined);assert.equal(saved,true);
  assert.ok(progress.some(([done,total])=>done===0 && total===2));
  assert.ok(progress.some(([done,total])=>done===1 && total===2));
  assert.deepEqual(progress.at(-1),[2,2]);
});

test('MP4 remuxing starts before download finishes and preserves playlist order', {timeout:5000}, async()=>{
  const storage=storageFixture(),markers=[],phases=[];let release,firstConverted,saved;
  const held=new Promise(resolve=>{release=resolve;});
  const converted=new Promise(resolve=>{firstConverted=resolve;});
  const engine=new HlsDownloader({storage,maxConcurrent:3,
    fetcher:async url=>url===source?new Response(playlist(3)):url.includes('seg-1')?held:new Response(tsPacket(url.includes('seg-0')?0:2)),
    transmuxerFactory:()=>recordingMux(markers,()=>firstConverted()),onProgress:p=>phases.push(p.phase),
    saveFile:async result=>{saved=result;},onError:error=>assert.fail(error)});
  const run=engine.start(source,{...options,outputFormat:'mp4'});
  try {
    await converted;
    assert.deepEqual(markers,[0],'the first segment must convert while a later request is still pending');
    assert.equal(saved,undefined,'partial MP4 must never be offered for saving');
    assert.equal(storage.files.get('test.ts.converted.mp4').length,0,'staged MP4 must remain uncommitted');
  }finally {release(new Response(tsPacket(1)));await run;}
  assert.deepEqual(markers,[0,1,2]);
  assert.deepEqual(mediaPayload(storage.files.get('test.ts.converted.mp4')),[0,1,2]);
  assert.equal(saved.format,'mp4');assert.equal(saved.bytesReceived,storage.files.get('test.ts.converted.mp4').length);
  assert.ok(phases.includes('downloading-mp4'));
  await new HlsDownloader({storage,fetcher:()=>assert.fail('completed cache must not be fetched'),transmuxerFactory:()=>assert.fail('completed MP4 must not be remuxed'),saveFile:async result=>{saved=result;},onError:error=>assert.fail(error)}).start(source,{...options,outputFormat:'mp4'});
  assert.equal(saved.opfsFileName,'test.ts.converted.mp4');
  const manifest=JSON.parse(new TextDecoder().decode(storage.files.get('test.ts.hls.json')));
  manifest.converterVersion=1;storage.files.set('test.ts.hls.json',new TextEncoder().encode(JSON.stringify(manifest)));
  let rebuilt=0;
  await new HlsDownloader({storage,fetcher:()=>assert.fail('old conversions must rebuild from retained segments'),transmuxerFactory:()=>{rebuilt++;return recordingMux([]);},saveFile:async()=>{},onError:error=>assert.fail(error)}).start(source,{...options,outputFormat:'mp4'});
  assert.equal(rebuilt,1,'old fragmented output must not be reused after the converter update');
});

test('pausing streaming MP4 retains segments and resume rebuilds a complete output',async()=>{
  const storage=storageFixture(),markers=[],calls=[];let first;
  const fetcher=async url=>{calls.push(url);return new Response(url===source?playlist(2):tsPacket(url.includes('seg-0')?0:1));};
  first=new HlsDownloader({storage,maxConcurrent:1,fetcher,transmuxerFactory:()=>recordingMux(markers,()=>{first.pauseRequested=true;first.controller.abort();}),saveFile:async()=>assert.fail('paused conversion must not save'),onError:error=>assert.fail(error)});
  await first.start(source,{...options,outputFormat:'mp4'});
  assert.ok(first.completed.has(0));
  assert.equal(storage.files.get('test.ts.converted.mp4').length,0);
  await new HlsDownloader({storage,fetcher,transmuxerFactory:()=>recordingMux([]),saveFile:async()=>{},onError:error=>assert.fail(error)}).start(source,{...options,outputFormat:'mp4'});
  assert.equal(calls.filter(url=>url.includes('seg-0')).length,1,'the committed source must not download again');
  assert.deepEqual(mediaPayload(storage.files.get('test.ts.converted.mp4')),[0,1]);
});

test('an unsupported later segment aborts partial MP4 and saves the complete original',async()=>{
  const storage=storageFixture(),supported=tsPacket(0),unsupported=tsPacket(1),updates=[];let saved;
  unsupported[1]=0x40;unsupported[3]=0x10;unsupported[5]=2;unsupported[6]=0xb0;unsupported[7]=18;unsupported[15]=0xf0;unsupported[17]=0x24;
  const engine=new HlsDownloader({storage,maxConcurrent:1,
    fetcher:async url=>new Response(url===source?playlist(2):url.includes('seg-0')?supported:unsupported),
    transmuxerFactory:()=>recordingMux([]),onProgress:p=>updates.push(p),saveFile:async output=>{saved=output;},onError:error=>assert.fail(error)});
  await engine.start(source,{...options,outputFormat:'mp4'});
  assert.equal(saved.format,'m3u8');assert.equal(saved.opfsFileName,'test.ts');
  assert.deepEqual(storage.files.get('test.ts'),new Uint8Array([...supported,...unsupported]));
  assert.equal(storage.files.get('test.ts.converted.mp4').length,0);
  assert.ok(updates.some(update=>/original TS/.test(update.fallbackReason)));
});

test('native fetch receiver is preserved for direct downloads',async()=>{
  const storage=storageFixture();let saved=false,error;
  const engine=new DirectDownloader({storage,fetcher:function(){assert.equal(this,globalThis);return Promise.resolve(new Response(Uint8Array.of(1,2)));},saveFile:async()=>{saved=true;}});
  await engine.start({url:'https://video.test/file.mp4',opfsFileName:'direct',fileName:'direct',onError:e=>{error=e;}});
  assert.equal(error,undefined);assert.equal(saved,true);
});

test('direct downloads renew a successful HTTP response containing a split verification page without losing cached bytes',async()=>{
  const storage=storageFixture(),calls=[];storage.files.set('direct',Uint8Array.of(1,2));
  let saved,error,renewals=0;
  const engine=new DirectDownloader({storage,saveFile:async()=>{saved=true;},resolveSource:async()=>{renewals++;return {url:'https://cdn.test/fresh.mp4',format:'mp4'};},
    fetcher:async url=>{calls.push(url);if(url.endsWith('old.mp4'))return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('<!DOC'));c.enqueue(new TextEncoder().encode('TYPE html><html>Verify</html>'));c.close();}}),{headers:{'Content-Type':'application/octet-stream'}});
      return new Response(Uint8Array.of(1,2,3,4),{status:206,headers:{'Content-Range':'bytes 0-3/4','Content-Type':'text/html'}});
    }});
  await engine.start({url:'https://cdn.test/old.mp4',opfsFileName:'direct',totalBytes:4,onFailure:e=>{error=e;}});
  assert.equal(error,undefined);assert.equal(saved,true);assert.equal(renewals,1);
  assert.deepEqual(calls,['https://cdn.test/old.mp4','https://cdn.test/fresh.mp4']);assert.deepEqual([...storage.files.get('direct')],[1,2,3,4]);
});

test('direct downloads never save JSON or empty HTTP-success responses as video',async()=>{
  for(const body of ['{"error":"sign in required"}','{"code":403,"msg":"Access denied"}','']){
    const storage=storageFixture();let error,saved=false;
    const engine=new DirectDownloader({storage,saveFile:async()=>{saved=true;},fetcher:async()=>new Response(body,{headers:{'Content-Type':'application/octet-stream'}})});
    await engine.start({url:'https://cdn.test/file.mp4',opfsFileName:'direct',onFailure:e=>{error=e;}});
    assert.equal(saved,false);assert.equal(error?.code,body?'INVALID_MEDIA_RESPONSE':'NETWORK');
    assert.equal(storage.files.get('direct')?.length || 0,0);
  }
});

test('an HTML access page instead of a resumed range triggers renewal without discarding the larger cache',async()=>{
  const storage=storageFixture(),data=Uint8Array.from({length:70020},(_,i)=>i%251),offset=70000;
  storage.files.set('direct',data.slice(0,offset));let saved,error;
  const engine=new DirectDownloader({storage,saveFile:async()=>{saved=true;},resolveSource:async()=>({url:'https://cdn.test/fresh.mp4',format:'mp4'}),
    fetcher:async(url,{headers})=>{if(url.endsWith('old.mp4'))return new Response('<html>Sign in</html>');
      const start=Number(headers.get('Range').match(/=(\d+)/)[1]);return new Response(data.slice(start),{status:206,headers:{'Content-Range':`bytes ${start}-${data.length-1}/${data.length}`}});
    }});
  await engine.start({url:'https://cdn.test/old.mp4',opfsFileName:'direct',totalBytes:data.length,onFailure:e=>{error=e;}});
  assert.equal(error,undefined);assert.equal(saved,true);assert.deepEqual(storage.files.get('direct'),data);
});

test('HLS master playlists with only separate audio fail before a silent video can be saved',async()=>{
  const storage=storageFixture(),calls=[];let error;
  const text='#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=100,RESOLUTION=1280x720,AUDIO="audio"\nvideo.m3u8';
  const engine=new HlsDownloader({storage,fetcher:async url=>{calls.push(url);return new Response(text);},saveFile:async()=>assert.fail('The video-only stream must not be saved'),onFailure:e=>{error=e;}});
  await engine.start(source,options);
  assert.match(error?.message,/separate audio track/i);assert.deepEqual(calls,[source]);
});

test('HLS renews after a segment returns a verification page and retains completed segments',async()=>{
  const storage=storageFixture(),calls=[];let saved,error,renewals=0;
  const engine=new HlsDownloader({storage,maxConcurrent:1,resourceRetries:0,saveFile:async()=>{saved=true;},onFailure:e=>{error=e;},
    resolveSource:async()=>{renewals++;return 'https://video.test/fresh.m3u8';},
    fetcher:async url=>{calls.push(url);if(url===source)return new Response(playlist(2,'?old'));if(url.endsWith('fresh.m3u8'))return new Response(playlist(2,'?new'));
      if(url.includes('seg-1.ts?old'))return new Response('<html><body>Verify your session</body></html>',{headers:{'Content-Type':'application/octet-stream'}});
      return new Response(bodyFor(url.includes('seg-1')?1:0),{headers:{'Content-Type':'text/html'}});
    }});
  await engine.start(source,options);
  assert.equal(error,undefined);assert.equal(saved,true);assert.equal(renewals,1);
  assert.equal(calls.filter(url=>url.includes('seg-0')).length,1,'committed segments must not be fetched again');
  assert.deepEqual([...storage.files.get('test.ts')],[1,11,2,12]);
});

test('a fresh HLS engine resumes only missing segments from durable OPFS files',async()=>{
  const storage=storageFixture(),calls=[],errors=[];
  let first;
  first=new HlsDownloader({storage,maxConcurrent:1,fetcher:fixtureFetcher(calls),saveFile:async()=>assert.fail('Paused download must not save'),onError:e=>errors.push(e),onProgress:p=>{if(p.finishNum===2){first.pauseRequested=true;first.controller.abort();}}});
  await first.start(source,options);await first.pauseSoft();
  assert.equal(first.completed.size,2);
  const before=calls.length;let saved;
  const second=new HlsDownloader({storage,maxConcurrent:1,fetcher:fixtureFetcher(calls),saveFile:async result=>{saved=result;},onError:e=>errors.push(e)});
  await second.start(source,options);
  assert.deepEqual(calls.slice(before),['https://video.test/seg-2.ts','https://video.test/seg-3.ts']);
  assert.deepEqual([...storage.files.get('test.ts')],[1,11,2,12,3,13,4,14]);
  assert.equal(saved.bytesReceived,8);assert.deepEqual(errors,[]);
  await second.destroy(true);assert.equal(storage.files.size,0);
});

test('network errors keep completed segments and retry does not reset the cache',async()=>{
  const storage=storageFixture(),calls=[];let error;
  const normal=fixtureFetcher(calls);
  const first=new HlsDownloader({storage,maxConcurrent:1,retryInterval:0,fetcher:function(url){if(url.includes('seg-2'))return Promise.resolve(new Response('',{status:503}));return normal.call(this,url);},saveFile:async()=>{},onError:e=>{error=e;}});
  await first.start(source,options);assert.match(error,/503/);
  await first.destroy(false);
  const before=calls.length;
  const resumed=new HlsDownloader({storage,maxConcurrent:1,fetcher:fixtureFetcher(calls),saveFile:async()=>{}});
  await resumed.start(source,options);
  assert.deepEqual(calls.slice(before),['https://video.test/seg-2.ts','https://video.test/seg-3.ts']);
});

test('an empty file left by interruption is not counted as a completed segment',async()=>{
  const storage=storageFixture(),calls=[];let first;
  first=new HlsDownloader({storage,maxConcurrent:1,fetcher:fixtureFetcher(calls),saveFile:async()=>{},onProgress:p=>{if(p.finishNum===1){first.pauseRequested=true;first.controller.abort();}}});
  await first.start(source,options);
  storage.files.set('test.ts.hls-seg-0000001',new Uint8Array());
  const before=calls.length;
  await new HlsDownloader({storage,maxConcurrent:1,fetcher:fixtureFetcher(calls),saveFile:async()=>{}}).start(source,options);
  assert.equal(calls.slice(before).length,3);assert.ok(!calls.slice(before).some(url=>url.includes('seg-0')));
});

test('AES-128 IV/key state survives a new downloader without downloading the key again',async()=>{
  const storage=storageFixture(),calls=[];
  const rawKey=Uint8Array.from({length:16},(_,i)=>i+1);
  const key=await crypto.subtle.importKey('raw',rawKey,'AES-CBC',false,['encrypt']);
  const encrypted=await Promise.all([0,1].map(async i=>new Uint8Array(await crypto.subtle.encrypt({name:'AES-CBC',iv:encryptionIV('',50+i)},key,bodyFor(i)))));
  const text='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:50\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:2,\nseg-0.ts\n#EXTINF:2,\nseg-1.ts\n#EXT-X-ENDLIST';
  const fetcher=function(url){assert.equal(this,globalThis);calls.push(url);return Promise.resolve(new Response(url.endsWith('key.bin')?rawKey:url.endsWith('.m3u8')?text:encrypted[Number(url.match(/seg-(\d+)/)[1])]));};
  let first;
  first=new HlsDownloader({storage,maxConcurrent:1,fetcher,saveFile:async()=>{},onProgress:p=>{if(p.finishNum===1){first.pauseRequested=true;first.controller.abort();}}});
  await first.start(source,options);
  const errors=[];
  await new HlsDownloader({storage,maxConcurrent:1,fetcher,saveFile:async()=>{},onError:e=>errors.push(e)}).start(source,options);
  assert.deepEqual(errors,[]);assert.deepEqual([...storage.files.get('test.ts')],[1,11,2,12]);
  assert.equal(calls.filter(url=>url.endsWith('key.bin')).length,1);
});

test('encrypted HLS starts fetching its key before the first segment finishes', {timeout:5000}, async()=>{
  const storage=storageFixture(),rawKey=Uint8Array.from({length:16},(_,i)=>i+1);
  const key=await crypto.subtle.importKey('raw',rawKey,'AES-CBC',false,['encrypt']);
  const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-CBC',iv:encryptionIV('',0)},key,bodyFor(0)));
  const text='#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:2,\nseg-0.ts\n#EXT-X-ENDLIST';
  let release,seenKey,segmentStarted=false,saved=false,error;
  const segment=new Promise(resolve=>{release=resolve;}),keyRequested=new Promise(resolve=>{seenKey=resolve;});
  const engine=new HlsDownloader({storage,maxConcurrent:1,fetcher:async url=>{
    if(url===source)return new Response(text);
    if(url.endsWith('key.bin')){seenKey();return new Response(rawKey);}
    segmentStarted=true;return segment;
  },saveFile:async()=>{saved=true;},onFailure:value=>{error=value;}});
  const running=engine.start(source,options);
  try{await keyRequested;assert.equal(segmentStarted,true);}finally{release(new Response(encrypted));await running;}
  assert.equal(error,undefined);assert.equal(saved,true);assert.deepEqual([...storage.files.get('test.ts')],[1,11]);
});

test('an expired encrypted HLS key refreshes alongside the segment without losing the download',async()=>{
  const storage=storageFixture(),rawKey=Uint8Array.from({length:16},(_,i)=>i+1),calls=[];
  const key=await crypto.subtle.importKey('raw',rawKey,'AES-CBC',false,['encrypt']);
  const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-CBC',iv:encryptionIV('',0)},key,bodyFor(0)));
  const list=token=>`#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin?${token}"\n#EXTINF:2,\nseg-0.ts?${token}\n#EXT-X-ENDLIST`;
  let saved=false,error;
  const engine=new HlsDownloader({storage,maxConcurrent:1,resourceRetries:0,resolveSource:async()=> 'https://video.test/fresh.m3u8',
    fetcher:async url=>{calls.push(url);if(url===source)return new Response(list('old'));if(url.endsWith('fresh.m3u8'))return new Response(list('new'));if(url.includes('key.bin?old'))return new Response('',{status:472});if(url.includes('key.bin?new'))return new Response(rawKey);return new Response(encrypted);},
    saveFile:async()=>{saved=true;},onFailure:value=>{error=value;}});
  await engine.start(source,options);
  assert.equal(error,undefined);assert.equal(saved,true);assert.deepEqual([...storage.files.get('test.ts')],[1,11]);
  assert.ok(calls.some(url=>url.includes('key.bin?new')));
});

test('initialization fragments and byte-range segments assemble once in MP4 order',async()=>{
  const storage=storageFixture(),ranges=[];let saved;
  const text='#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2,\n#EXT-X-BYTERANGE:2@0\nvideo.bin\n#EXTINF:2,\n#EXT-X-BYTERANGE:2\nvideo.bin\n#EXT-X-ENDLIST';
  const errors=[];
  const engine=new HlsDownloader({storage,maxConcurrent:1,fetcher:function(url,{headers}){
    if(url.endsWith('.m3u8'))return Promise.resolve(new Response(text));
    if(url.endsWith('init.mp4'))return Promise.resolve(new Response(Uint8Array.of(9,8)));
    const range=headers.get('Range');ranges.push(range);const start=Number(range.match(/=(\d+)/)[1]);
    return Promise.resolve(new Response(Uint8Array.of(start+1,start+2),{status:206,headers:{'Content-Range':`bytes ${start}-${start+1}/4`}}));
  },saveFile:async result=>{saved=result;},onError:e=>errors.push(e)});
  await engine.start(source,options);
  assert.deepEqual(errors,[]);assert.deepEqual(ranges,['bytes=0-1','bytes=2-3']);
  assert.deepEqual([...storage.files.get('test.ts')],[9,8,1,2,3,4]);assert.equal(saved.format,'mp4');
});

test('expired signed URLs refresh without re-fetching completed segments',async()=>{
  const storage=storageFixture(),calls=[];let first;
  first=new HlsDownloader({storage,maxConcurrent:1,fetcher:fixtureFetcher(calls,playlist(2,'?old')),saveFile:async()=>{},onProgress:p=>{if(p.finishNum===1){first.pauseRequested=true;first.controller.abort();}}});
  await first.start(source,options);
  const fresh='https://video.test/fresh.m3u8';let error;
  const engine=new HlsDownloader({storage,maxConcurrent:1,resolveSource:async()=>fresh,fetcher:function(url){calls.push(url);if(url===source||url.includes('?old'))return Promise.resolve(new Response('',{status:403}));return Promise.resolve(new Response(url===fresh?playlist(2,'?new'):bodyFor(1)));},saveFile:async()=>{},onError:e=>{error=e;}});
  await engine.start(source,options);
  assert.equal(error,undefined);assert.equal(calls.filter(url=>url.includes('seg-0')).length,1);
  assert.ok(calls.includes('https://video.test/seg-1.ts?new'));
  assert.deepEqual([...storage.files.get('test.ts')],[1,11,2,12]);
});

test('a changed playlist reports an error and retains all previous cached progress',async()=>{
  const storage=storageFixture(),calls=[];let first;
  first=new HlsDownloader({storage,maxConcurrent:1,fetcher:fixtureFetcher(calls,playlist(2,'?old')),saveFile:async()=>{},onProgress:p=>{if(p.finishNum===1){first.pauseRequested=true;first.controller.abort();}}});
  await first.start(source,options);let error;
  const engine=new HlsDownloader({storage,maxConcurrent:1,fetcher:url=>Promise.resolve(new Response(url===source?playlist(3):'',url===source?{}:{status:403})),saveFile:async()=>assert.fail('Changed playlist must not save'),onError:e=>{error=e;}});
  await engine.start(source,options);
  assert.match(error,/playlist changed/);assert.ok(storage.files.get('test.ts.hls-seg-0000000').length>0);
});

test('a failed final save retries entirely from cache with no network requests',async()=>{
  const storage=storageFixture(),calls=[];
  await new HlsDownloader({storage,maxConcurrent:1,fetcher:fixtureFetcher(calls),saveFile:async()=>{throw Error('Interrupted save');}}).start(source,options);
  let saved=false,error;
  await new HlsDownloader({storage,fetcher:()=>assert.fail('Completed download must not use the network'),saveFile:async()=>{saved=true;},onError:e=>{error=e;}}).start(source,options);
  assert.equal(error,undefined);assert.equal(saved,true);
  await removeHlsCache('test.ts',storage);assert.equal(storage.files.size,0);
});

test('master playlist selection and AES IV parsing are deterministic',()=>{
  const parsed=parsePlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100,RESOLUTION=1280x720\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=200,RESOLUTION=1920x1080\nhigh.m3u8',source);
  assert.equal(parsed.variants.length,2);
  assert.equal(encryptionIV('0x1',0)[15],1);assert.equal(encryptionIV('',258)[14],1);assert.equal(encryptionIV('',258)[15],2);
});

test('direct HTTP 472 refreshes the page source and verifies overlap after a new engine starts',async()=>{
  const storage=storageFixture(),size=160000,offset=100000;
  const data=Uint8Array.from({length:size},(_,i)=>i%251);
  storage.files.set('direct',data.slice(0,offset));
  const calls=[],updates=[];let saved,error,resolutions=0;
  const engine=new DirectDownloader({storage,resolveSource:async signal=>{assert.equal(signal.aborted,false);resolutions++;return {url:'https://cdn.test/fresh.mp4',format:'mp4'};},
    onSourceRefreshed:async source=>updates.push(source.url),saveFile:async()=>{saved=true;},fetcher:async(url,options)=>{
      calls.push([url,options.headers.get('Range')]);assert.equal(options.cache,'no-store');assert.equal(options.credentials,'include');
      if(url.includes('old'))return new Response('',{status:472});
      const start=Number(options.headers.get('Range').match(/=(\d+)/)[1]);
      return new Response(new ReadableStream({start(c){for(let i=start;i<size;i+=7777)c.enqueue(data.slice(i,Math.min(i+7777,size)));c.close();}}),{status:206,headers:{'Content-Range':`bytes ${start}-${size-1}/${size}`}});
    }});
  // The saved queue byte count may lag OPFS after an abrupt browser close.
  await engine.start({url:'https://cdn.test/old.mp4',opfsFileName:'direct',totalBytes:size,resumeFromByte:0,onError:e=>{error=e;}});
  assert.equal(error,undefined);assert.equal(saved,true);assert.equal(resolutions,1);
  assert.deepEqual(calls,[['https://cdn.test/old.mp4','bytes=34464-'],['https://cdn.test/fresh.mp4','bytes=34464-']]);
  assert.deepEqual(updates,['https://cdn.test/fresh.mp4']);assert.deepEqual(storage.files.get('direct'),data);
});
test('HTTP 474 renews direct and HLS sources without discarding committed bytes',async()=>{
  const storage=storageFixture();storage.files.set('direct',Uint8Array.of(1,2));let directSaved=false,directError,resolutions=0;
  const direct=new DirectDownloader({storage,resolveSource:async()=>{resolutions++;return {url:'https://cdn.test/fresh.mp4',format:'mp4'};},saveFile:async()=>{directSaved=true;},fetcher:async url=>url.includes('old')?new Response('',{status:474}):new Response(Uint8Array.of(1,2,3),{status:206,headers:{'Content-Range':'bytes 0-2/3'}})});
  await direct.start({url:'https://cdn.test/old.mp4',opfsFileName:'direct',onFailure:error=>{directError=error;}});
  assert.equal(directError,undefined);assert.equal(directSaved,true);assert.equal(resolutions,1);assert.deepEqual([...storage.files.get('direct')],[1,2,3]);
  const calls=[];let first;
  first=new HlsDownloader({storage,maxConcurrent:1,fetcher:fixtureFetcher(calls,playlist(2,'?old')),saveFile:async()=>{},onProgress:p=>{if(p.finishNum===1){first.pauseRequested=true;first.controller.abort();}}});
  await first.start(source,options);
  let renewed=0,hlsError;
  const hls=new HlsDownloader({storage,maxConcurrent:1,resolveSource:async()=>{renewed++;return 'https://video.test/fresh.m3u8';},fetcher:async url=>{calls.push(url);if(url.includes('?old'))return new Response('',{status:474});return new Response(url===source?playlist(2,'?old'):url.includes('.m3u8')?playlist(2,'?new'):bodyFor(Number(url.match(/seg-(\d+)/)[1])));},saveFile:async()=>{},onFailure:error=>{hlsError=error;}});
  await hls.start(source,options);
  assert.equal(hlsError,undefined);assert.equal(renewed,1);assert.equal(calls.filter(url=>url.includes('seg-0')).length,1);assert.deepEqual([...storage.files.get('test.ts')],[1,11,2,12]);
  let noRefreshError;
  await new DirectDownloader({storage,fetcher:async()=>new Response('',{status:474}),saveFile:async()=>assert.fail()}).start({url:'https://cdn.test/no-refresh.mp4',opfsFileName:'other',onFailure:error=>{noRefreshError=error;}});
  assert.equal(noRefreshError.status,474);assert.equal(noRefreshError.code,'HTTP');
  let missingDirect,missingHls;
  const unavailable=async()=>{throw Error('The original video quality/format is unavailable. Cached data was kept; retry when it is available.');};
  await new DirectDownloader({storage,resolveSource:unavailable,fetcher:async()=>new Response('',{status:474}),saveFile:async()=>assert.fail()}).start({url:'https://cdn.test/old.mp4',opfsFileName:'other',onFailure:error=>{missingDirect=error;}});
  await new HlsDownloader({storage,resolveSource:unavailable,fetcher:async()=>new Response('',{status:474}),saveFile:async()=>assert.fail(),onFailure:error=>{missingHls=error;}}).start(source,{...options,opfsFileName:'missing.ts'});
  assert.equal(missingDirect.status,474);assert.equal(missingHls.status,474);
});

test('direct refreshed content, size and invalid ranges never overwrite the partial file',async()=>{
  for(const scenario of ['content','size','range','short']){
    const storage=storageFixture();storage.files.set('direct',Uint8Array.of(1,2));let error;
    const body=scenario==='content'?Uint8Array.of(8,8,3,4):scenario==='short'?Uint8Array.of(1):Uint8Array.of(1,2,3,4);
    const range=scenario==='size'?'bytes 0-4/5':scenario==='range'?'bytes 2-3/4':'bytes 0-3/4';
    const engine=new DirectDownloader({storage,saveFile:async()=>assert.fail('Invalid source must not save'),fetcher:async()=>new Response(body,{status:206,headers:{'Content-Range':range}})});
    await engine.start({url:'https://cdn.test/video.mp4',opfsFileName:'direct',totalBytes:4,onError:e=>{error=e;}});
    assert.ok(error,scenario);assert.match(error,/Cached data was kept/i);assert.deepEqual([...storage.files.get('direct')],[1,2]);assert.equal(engine.getBytesReceived(),2);
  }
});

test('direct refresh fails once and keeps its cached bytes when the renewed URL is still rejected',async()=>{
  const storage=storageFixture();storage.files.set('direct',Uint8Array.of(1,2));let error,resolutions=0,requests=0;
  const engine=new DirectDownloader({storage,resolveSource:async()=>{resolutions++;return 'https://cdn.test/fresh.mp4';},saveFile:async()=>assert.fail(),fetcher:async()=>{requests++;return new Response('',{status:472});}});
  await engine.start({url:'https://cdn.test/old.mp4',opfsFileName:'direct',onError:e=>{error=e;}});
  assert.match(error,/472.*Link refresh failed.*Cached data was kept/);assert.equal(resolutions,1);assert.equal(requests,2);assert.deepEqual([...storage.files.get('direct')],[1,2]);
});

test('pause during direct source renewal aborts the request and retains the cache',async()=>{
  const storage=storageFixture();storage.files.set('direct',Uint8Array.of(1,2));let resolving;
  const ready=new Promise(resolve=>{resolving=resolve;});
  const engine=new DirectDownloader({storage,saveFile:async()=>assert.fail(),fetcher:async()=>new Response('',{status:472}),resolveSource:signal=>new Promise((resolve,reject)=>{resolving();signal.addEventListener('abort',()=>reject(signal.reason),{once:true});})});
  const run=engine.start({url:'https://cdn.test/old.mp4',opfsFileName:'direct',onError:()=>assert.fail('Pause is not an error')});
  await ready;await engine.pauseSoft();await run;assert.deepEqual([...storage.files.get('direct')],[1,2]);
});

test('source renewal keeps the exact quality and format when Pornhub metadata offers both MP4 and HLS',async()=>{
  const html='var flashvars_123 = '+JSON.stringify({mediaDefinitions:[{format:'mp4',videoUrl:'https://cdn.test/file.mp4',quality:720},{format:'hls',videoUrl:'https://cdn.test/master.m3u8',quality:720}]})+';';
  const fetcher=async()=> '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n720.m3u8';
  assert.equal((await resolveMedia(html,'https://www.pornhub.org/view_video.php?viewkey=test','720',fetcher,{format:'m3u8',strictQuality:true})).format,'m3u8');
  assert.equal((await resolveMedia(html,'https://www.pornhub.org/view_video.php?viewkey=test','720',fetcher,{format:'mp4',strictQuality:true})).format,'mp4');
  await assert.rejects(resolveMedia(html,'https://www.pornhub.org/view_video.php?viewkey=test','1080',fetcher,{format:'mp4',strictQuality:true}),/original video quality/);
});

test('HLS HTTP 472 refreshes even when the old playlist is readable and never re-fetches committed segments',async()=>{
  const storage=storageFixture(),calls=[];let first;
  first=new HlsDownloader({storage,maxConcurrent:1,fetcher:fixtureFetcher(calls,playlist(3,'?old')),saveFile:async()=>{},onProgress:p=>{if(p.finishNum===1){first.pauseRequested=true;first.controller.abort();}}});
  await first.start(source,options);
  let resolutions=0,error;
  const engine=new HlsDownloader({storage,maxConcurrent:2,resolveSource:async signal=>{assert.equal(signal.aborted,false);resolutions++;return {url:'https://video.test/fresh.m3u8',format:'m3u8'};},fetcher:async url=>{
    calls.push(url);
    if(url.includes('?old'))return new Response('',{status:472});
    return new Response(url===source?playlist(3,'?old'):url.includes('.m3u8')?playlist(3,'?new'):bodyFor(Number(url.match(/seg-(\d+)/)[1])));
  },saveFile:async()=>{},onError:e=>{error=e;}});
  await engine.start(source,options);
  assert.equal(error,undefined);assert.equal(resolutions,1);assert.equal(calls.filter(url=>url.includes('seg-0')).length,1);
  assert.deepEqual([...storage.files.get('test.ts')],[1,11,2,12,3,13]);
  const manifest=JSON.parse(new TextDecoder().decode(storage.files.get('test.ts.hls.json')));
  assert.equal(manifest.sourceUrl,source);assert.equal(manifest.refreshSourceUrl,'https://video.test/fresh.m3u8');
});

test('HLS can renew an expired initial playlist and bounds repeated 472 responses',async()=>{
  for(const rejectSegments of [false,true]){
    const storage=storageFixture();let error,resolutions=0,requests=0;
    const engine=new HlsDownloader({storage,maxConcurrent:1,resolveSource:async()=>{resolutions++;return 'https://video.test/fresh.m3u8';},fetcher:async url=>{
      requests++;
      if(url===source || (rejectSegments && !url.includes('.m3u8')))return new Response('',{status:472});
      return new Response(url.includes('.m3u8')?playlist(1):bodyFor(0));
    },saveFile:async()=>{},onError:e=>{error=e;}});
    await engine.start(source,options);
    assert.equal(resolutions,1);assert.ok(requests<=6);
    if(rejectSegments){assert.ok(error);assert.ok(storage.files.has('test.ts.hls.json'));}else{assert.equal(error,undefined);assert.deepEqual([...storage.files.get('test.ts')],[1,11]);}
  }
});

test('123av 403 recovery applies iframe headers to playlists and every segment and cleans request rules',async()=>{
  const previousChrome=globalThis.chrome,rules=new Map(),storage=storageFixture(),requests=[];
  globalThis.chrome={declarativeNetRequest:{updateSessionRules:async({addRules=[],removeRuleIds=[]})=>{for(const rule of addRules)rules.set(rule.id,rule);for(const id of removeRuleIds)rules.delete(id);}}};
  let saved=false,error;
  const page='https://123av.com/en/v/example',html='<iframe class="player__frame" src="https://javplayer.cc/e/example?token=valid"></iframe>';
  const textFor=(url,headers)=>{
    assert.equal(headers.Origin,'https://javplayer.cc');
    if(url.includes('/stream?')){assert.match(headers.Referer,/\/e\/example/);return JSON.stringify({media:{stream:'https://cdn.test/fresh.m3u8'}});}
    assert.equal(headers.Referer,'https://javplayer.cc/');
    return '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n720/list.m3u8';
  };
  const engine=new HlsDownloader({storage,maxConcurrent:2,
    resolveSource:async()=>resolveMedia(html,page,'720p',async(url,headers)=>textFor(url,headers),{format:'m3u8',strictQuality:true}),
    fetcher:async(url,{headers})=>{
      const effective=Object.fromEntries(headers.entries());
      for(const rule of rules.values())if(new RegExp(rule.condition.regexFilter).test(url))for(const header of rule.action.requestHeaders)effective[header.header.toLowerCase()]=header.value;
      requests.push({url,headers:effective});
      if(effective.origin!=='https://javplayer.cc' || effective.referer!=='https://javplayer.cc/')return new Response('',{status:403});
      if(url.includes('.m3u8'))return new Response(playlist(2));
      return new Response(bodyFor(Number(url.match(/seg-(\d+)/)[1])));
    },saveFile:async()=>{saved=true;},onError:e=>{error=e;}});
  try{
    await engine.start('https://cdn.test/old.m3u8',{...options,quality:'720p',headers:{Origin:'https://123av.com',Referer:page}});
    assert.equal(error,undefined);assert.equal(saved,true);assert.equal(requests[0].headers.origin,'https://123av.com');
    for(const request of requests.slice(1)){assert.equal(request.headers.origin,'https://javplayer.cc');assert.equal(request.headers.referer,'https://javplayer.cc/');}
    assert.deepEqual([...storage.files.get('test.ts')],[1,11,2,12]);assert.equal(rules.size,0);
  }finally{if(previousChrome===undefined)delete globalThis.chrome;else globalThis.chrome=previousChrome;}
});

test('Mp4File handles 23998-tick tfdt overlap, tfdt=0 resets, and discontinuities without throwing',async()=>{
  assert.equal(MP4_CONVERTER_VERSION,3);
  const w=n=>{const d=new Uint8Array(4);new DataView(d.buffer).setUint32(0,n);return d;};
  const tx=s=>new TextEncoder().encode(s);
  const bx=(type,...parts)=>{const sz=8+parts.reduce((n,p)=>n+p.length,0),d=new Uint8Array(sz);d.set(w(sz));d.set(tx(type),4);let i=8;for(const p of parts){d.set(p,i);i+=p.length;}return d;};
  const full=(type,...p)=>bx(type,w(0),...p);
  const makeFrag=(trackId,decodeTime,duration,count,fill)=>{
    const make=offset=>bx('moof',bx('traf',bx('tfhd',w(0x38),w(trackId),w(duration),w(8),w(0)),full('tfdt',w(decodeTime)),bx('trun',w(1),w(count),w(offset))));
    const moof=make(make(0).length+8),mdat=bx('mdat',new Uint8Array(count*8).fill(fill));
    const data=new Uint8Array(moof.length+mdat.length);data.set(moof);data.set(mdat,moof.length);return data;
  };
  const files=new Map();
  const root=memoryRoot(files);
  const handle=await root.getFileHandle('overlap.mp4',{create:true});
  const writer=await handle.createWritable();
  const mp4=new Mp4File(writer);
  await mp4.initialize(initSegment);
  // Segment 0: tfdt=0, 10 samples * 3000 = 30000 ticks
  await mp4.append({data:makeFrag(1,0,3000,10,1)});
  // Segment 1: overlaps by 23998 ticks (decodeTime=6002 < 30000) — exact user-reported failure
  await mp4.append({data:makeFrag(1,6002,3000,10,2)});
  // Segment 2: tfdt resets to 0 across a discontinuity
  await mp4.append({data:makeFrag(1,0,3000,5,3)},{discontinuity:1});
  await mp4.finish();
  await writer.close();
  assert.ok(files.get('overlap.mp4').length>200,'output MP4 should finalize cleanly');
});

test('single-stream fMP4 falls back to fragmented MP4 when indexed conversion is unsupported',async()=>{
  const storage=storageFixture();
  const fmp4Playlist='#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2,\nseg-0.m4s\n#EXT-X-ENDLIST';
  // Minimal non-moov init box triggers CONVERSION_UNSUPPORTED during indexed remux
  const bogusInit=new Uint8Array([0,0,0,16,0x66,0x74,0x79,0x70,0x69,0x73,0x6f,0x6d,0,0,0,0]);
  const bogusSeg=new Uint8Array([0,0,0,8,0x66,0x72,0x65,0x65]);
  let savedArg=null,lastProgress=null,error;
  const engine=new HlsDownloader({
    storage,
    maxConcurrent:1,
    fetcher:async url=>{
      if(url.endsWith('.m3u8'))return new Response(fmp4Playlist);
      if(url.endsWith('init.mp4'))return new Response(bogusInit);
      return new Response(bogusSeg);
    },
    onProgress:p=>{lastProgress=p;},
    saveFile:async arg=>{savedArg=arg;},
    onError:e=>{error=e;}
  });
  await engine.start('https://video.test/fmp4.m3u8',{opfsFileName:'fallback.mp4',fileName:'fallback',quality:'720p',outputFormat:'mp4'});
  assert.equal(error,undefined,'single-stream fMP4 must not hard-fail at 90%');
  assert.equal(savedArg?.format,'mp4');
  assert.match(lastProgress?.fallbackReason || '',/fragmented MP4/i);
  assert.equal(storage.files.get('fallback.mp4').length,bogusInit.length+bogusSeg.length);
});

test('separate-audio HLS expands paired variants and muxes video + audio into MP4',async()=>{
  const master=[
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,AUDIO="aud"',
    'video.m3u8'
  ].join('\n');
  const choices=await expandHlsChoices(
    {videoUrl:'https://video.test/master.m3u8',format:'m3u8'},
    async()=>master
  );
  assert.equal(choices.length,1);
  assert.equal(choices[0].videoUrl,'https://video.test/video.m3u8');
  assert.equal(choices[0].audioUrl,'https://video.test/audio.m3u8');

  const w=n=>{const d=new Uint8Array(4);new DataView(d.buffer).setUint32(0,n);return d;};
  const tx=s=>new TextEncoder().encode(s);
  const bx=(type,...parts)=>{const sz=8+parts.reduce((n,p)=>n+p.length,0),d=new Uint8Array(sz);d.set(w(sz));d.set(tx(type),4);let i=8;for(const p of parts){d.set(p,i);i+=p.length;}return d;};
  const full=(type,...p)=>bx(type,w(0),...p);
  const makeInit=(handler,timescale)=>{
    const tk=new Uint8Array(84);tk.set(w(1),12);
    const md=new Uint8Array(24);md.set(w(timescale),12);
    const mv=new Uint8Array(100);mv.set(w(1000),12);
    const hd=new Uint8Array(24);hd.set(tx(handler),8);
    return bx('moov',bx('mvhd',mv),bx('trak',bx('tkhd',tk),bx('mdia',bx('mdhd',md),bx('hdlr',hd),bx('minf',bx('stbl',full('stsd',w(0)))))));
  };
  const makeFrag=(duration,fill)=>{
    const make=offset=>bx('moof',bx('traf',bx('tfhd',w(0x38),w(1),w(duration),w(12),w(0)),full('tfdt',w(0)),bx('trun',w(1),w(1),w(offset))));
    const moof=make(make(0).length+8),mdat=bx('mdat',new Uint8Array(12).fill(fill));
    const data=new Uint8Array(moof.length+mdat.length);data.set(moof);data.set(mdat,moof.length);return data;
  };
  const storage=storageFixture();
  const vInit=makeInit('vide',90000);
  const aInit=makeInit('soun',48000);
  const vSeg=makeFrag(90000,1);
  const aSeg=makeFrag(48000,2);
  const vPlaylist='#EXTM3U\n#EXT-X-MAP:URI="v-init.mp4"\n#EXTINF:1,\nv-0.m4s\n#EXT-X-ENDLIST';
  const aPlaylist='#EXTM3U\n#EXT-X-MAP:URI="a-init.mp4"\n#EXTINF:1,\na-0.m4s\n#EXT-X-ENDLIST';
  let savedArg=null,error;
  const engine=new HlsDownloader({
    storage,
    maxConcurrent:2,
    fetcher:async url=>{
      if(url.endsWith('video.m3u8'))return new Response(vPlaylist);
      if(url.endsWith('audio.m3u8'))return new Response(aPlaylist);
      if(url.endsWith('v-init.mp4'))return new Response(vInit);
      if(url.endsWith('a-init.mp4'))return new Response(aInit);
      if(url.endsWith('v-0.m4s'))return new Response(vSeg);
      if(url.endsWith('a-0.m4s'))return new Response(aSeg);
      return new Response('',{status:404});
    },
    saveFile:async arg=>{savedArg=arg;},
    onError:e=>{error=e;}
  });
  await engine.start('https://video.test/video.m3u8',{
    opfsFileName:'muxed.mp4',
    fileName:'muxed',
    quality:'720p',
    outputFormat:'mp4',
    audioUrl:'https://video.test/audio.m3u8'
  });
  assert.equal(error,undefined);
  assert.equal(savedArg?.format,'mp4');
  assert.ok(storage.files.get('muxed.mp4.converted.mp4').length>200);
});

test('isMasterHlsPlaylist classifies _tpl_, .urlset/, /multi=, and multi-res paths while excluding chunklists', () => {
  assert.equal(isMasterHlsPlaylist({format: 'm3u8', videoUrl: 'https://cdn.xh.test/key=abc/multi=256x144:144p:,1920x1080:1080p:/_TPL_.h264.mp4.m3u8', quality: 144}), true);
  assert.equal(isMasterHlsPlaylist({format: 'm3u8', videoUrl: 'https://cdn.test/v/,240P_400K,720P_2000K,.mp4.urlset/master.m3u8', quality: 240}), true);
  assert.equal(isMasterHlsPlaylist({format: 'm3u8', videoUrl: 'https://cdn.test/720p/master.m3u8', quality: 720}), true);
  assert.equal(isMasterHlsPlaylist({format: 'm3u8', videoUrl: 'https://cdn.test/720p/chunklist.m3u8', quality: 720}), false);
  assert.equal(isMasterHlsPlaylist({format: 'mp4', videoUrl: 'https://cdn.test/master.mp4', quality: 'Auto'}), false);
});

test('parsePlaylist handles leading blank lines, #EXT-X-DEFINE, portrait 1080x1920, and NAME/urlHeightHint', () => {
  const master = [
    '',
    '  #EXTM3U # comment',
    '#EXT-X-DEFINE:NAME="cdnHost",VALUE="https://edge.test"',
    '#EXT-X-DEFINE:QUERYPARAM="sig"',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1080x1920,CODECS="avc1.640028"',
    '{$cdnHost}/portrait/video.m3u8?s={$sig}',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,NAME="720p"',
    'fallback/stream.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000',
    'clips/480p.h264.mp4.m3u8'
  ].join('\n');
  const parsed = parsePlaylist(master, 'https://origin.test/master.m3u8?sig=fresh123');
  assert.equal(parsed.variants.length, 3);
  assert.deepEqual(parsed.variants.map(v => [v.url, v.height, v.codecs]), [
    ['https://edge.test/portrait/video.m3u8?s=fresh123', 1080, 'avc1.640028'],
    ['https://origin.test/fallback/stream.m3u8', 720, ''],
    ['https://origin.test/clips/480p.h264.mp4.m3u8', 480, '']
  ]);

  const child = [
    '#EXTM3U',
    '#EXT-X-DEFINE:IMPORT="cdnHost"',
    '#EXTINF:2,',
    '{$cdnHost}/seg-0.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');
  const childParsed = parsePlaylist(child, 'https://origin.test/child.m3u8', parsed.definitions);
  assert.equal(childParsed.units[0].url, 'https://edge.test/seg-0.ts');
});

test('expandHlsChoices and chooseVariant prefer H.264 (avc1) over AV1/HEVC at equal height', async () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="av01.0.08M.08"',
    '1080-av1.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="hvc1.1.6.L120"',
    '1080-hevc.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
    '1080-avc1.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,CODECS="avc1.4d401f"',
    '720-avc1.m3u8'
  ].join('\n');
  const choices = await expandHlsChoices({videoUrl: 'https://cdn.test/master.m3u8', format: 'm3u8'}, async () => master);
  assert.equal(choices[0].videoUrl, 'https://cdn.test/1080-avc1.m3u8');
  const parsed = parsePlaylist(master, 'https://cdn.test/master.m3u8');
  assert.equal(chooseVariant(parsed.variants, '1080').url, 'https://cdn.test/1080-avc1.m3u8');
});

test('resolveMedia with preferMp4 + strictQuality retains separate audioUrl and HlsDownloader refreshes audioPlaylistUrl on 403', async () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="audio.m3u8?tok=old"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,AUDIO="aud"',
    'video-720.m3u8?tok=old'
  ].join('\n');
  const resolved = await resolveMedia(
    '<video src="https://cdn.test/master.m3u8"></video>',
    'https://example.test/watch',
    '720',
    async () => master,
    {preferMp4: true, strictQuality: true}
  );
  assert.equal(resolved.url, 'https://cdn.test/video-720.m3u8?tok=old');
  assert.equal(resolved.audioUrl, 'https://cdn.test/audio.m3u8?tok=old');

  const w = n => { const d = new Uint8Array(4); new DataView(d.buffer).setUint32(0, n); return d; };
  const tx = s => new TextEncoder().encode(s);
  const bx = (type, ...parts) => { const sz = 8 + parts.reduce((n, p) => n + p.length, 0), d = new Uint8Array(sz); d.set(w(sz)); d.set(tx(type), 4); let i = 8; for (const p of parts) { d.set(p, i); i += p.length; } return d; };
  const full = (type, ...p) => bx(type, w(0), ...p);
  const makeInit = (handler, timescale) => {
    const tk = new Uint8Array(84); tk.set(w(1), 12);
    const md = new Uint8Array(24); md.set(w(timescale), 12);
    const mv = new Uint8Array(100); mv.set(w(1000), 12);
    const hd = new Uint8Array(24); hd.set(tx(handler), 8);
    return bx('moov', bx('mvhd', mv), bx('trak', bx('tkhd', tk), bx('mdia', bx('mdhd', md), bx('hdlr', hd), bx('minf', bx('stbl', full('stsd', w(0)))))));
  };
  const makeFrag = (duration, fill) => {
    const make = offset => bx('moof', bx('traf', bx('tfhd', w(0x38), w(1), w(duration), w(12), w(0)), full('tfdt', w(0)), bx('trun', w(1), w(1), w(offset))));
    const moof = make(make(0).length + 8), mdat = bx('mdat', new Uint8Array(12).fill(fill));
    const data = new Uint8Array(moof.length + mdat.length); data.set(moof); data.set(mdat, moof.length); return data;
  };

  const storage = storageFixture();
  const vInit = makeInit('vide', 90000);
  const aInit = makeInit('soun', 48000);
  const vSeg = makeFrag(90000, 1);
  const aSeg = makeFrag(48000, 2);
  let renewedCalls = 0;
  let savedArg = null;
  let error;
  const requestedUrls = [];
  const engine = new HlsDownloader({
    storage,
    maxConcurrent: 1,
    resolveSource: async () => {
      renewedCalls++;
      return {
        url: 'https://cdn.test/video-720.m3u8?tok=fresh',
        audioUrl: 'https://cdn.test/audio.m3u8?tok=fresh',
        format: 'm3u8'
      };
    },
    fetcher: async url => {
      requestedUrls.push(url);
      if (url.includes('video-720.m3u8')) {
        const tok = url.includes('tok=fresh') ? 'fresh' : 'old';
        return new Response(`#EXTM3U\n#EXT-X-MAP:URI="v-init.mp4?tok=${tok}"\n#EXTINF:1,\nv-0.m4s?tok=${tok}\n#EXT-X-ENDLIST`);
      }
      if (url.includes('audio.m3u8')) {
        const tok = url.includes('tok=fresh') ? 'fresh' : 'old';
        return new Response(`#EXTM3U\n#EXT-X-MAP:URI="a-init.mp4?tok=${tok}"\n#EXTINF:1,\na-0.m4s?tok=${tok}\n#EXT-X-ENDLIST`);
      }
      if (!url.includes('tok=fresh')) return new Response('Expired', {status: 403});
      if (url.includes('v-init.mp4')) return new Response(vInit);
      if (url.includes('a-init.mp4')) return new Response(aInit);
      if (url.includes('v-0.m4s')) return new Response(vSeg);
      if (url.includes('a-0.m4s')) return new Response(aSeg);
      return new Response('', {status: 404});
    },
    saveFile: async arg => { savedArg = arg; },
    onError: e => { error = e; }
  });
  await engine.start('https://cdn.test/video-720.m3u8?tok=old', {
    opfsFileName: 'renew-mux.mp4',
    fileName: 'renew-mux',
    quality: '720p',
    outputFormat: 'mp4',
    audioUrl: 'https://cdn.test/audio.m3u8?tok=old'
  });
  assert.equal(error, undefined);
  assert.equal(renewedCalls, 1);
  assert.equal(savedArg?.format, 'mp4');
  assert.ok(requestedUrls.some(u => u.includes('audio.m3u8?tok=fresh')), 'renewed audio playlist must be fetched');
  assert.ok(requestedUrls.some(u => u.includes('a-0.m4s?tok=fresh')), 'renewed audio segment must be fetched');
});

test('HlsDownloader emits exact totalBytes for #EXT-X-BYTERANGE playlists', async () => {
  const storage = storageFixture();
  const updates = [];
  const initData = Uint8Array.from({length: 100}, (_, i) => i % 251);
  const seg0Data = Uint8Array.from({length: 250}, (_, i) => (i + 1) % 251);
  const seg1Data = Uint8Array.from({length: 350}, (_, i) => (i + 2) % 251);
  const fullMedia = new Uint8Array(700);
  fullMedia.set(initData, 0);
  fullMedia.set(seg0Data, 100);
  fullMedia.set(seg1Data, 350);

  const rangePlaylist = [
    '#EXTM3U',
    '#EXT-X-MAP:URI="media.mp4",BYTERANGE="100@0"',
    '#EXTINF:4,',
    '#EXT-X-BYTERANGE:250@100',
    'media.mp4',
    '#EXTINF:6,',
    '#EXT-X-BYTERANGE:350@350',
    'media.mp4',
    '#EXT-X-ENDLIST'
  ].join('\n');

  let error;
  const engine = new HlsDownloader({
    storage,
    maxConcurrent: 1,
    fetcher: async (url, init) => {
      if (url.endsWith('.m3u8')) return new Response(rangePlaylist);
      const range = init?.headers?.get('Range') || '';
      const m = range.match(/^bytes=(\d+)-(\d+)$/);
      const start = Number(m[1]), end = Number(m[2]);
      return new Response(fullMedia.slice(start, end + 1), {
        status: 206,
        headers: {'Content-Range': `bytes ${start}-${end}/${fullMedia.length}`}
      });
    },
    onProgress: p => updates.push(p),
    saveFile: async () => {},
    onError: e => { error = e; }
  });
  await engine.start('https://video.test/range.m3u8', {opfsFileName: 'range.mp4', fileName: 'range', quality: 'best', outputFormat: 'source'});
  assert.equal(error, undefined);
  assert.ok(updates.length >= 2);
  // First progress right after prepare() already knows exact byte-range total (700 bytes).
  assert.equal(updates[0].totalBytes, 700);
  assert.equal(updates[0].totalBytesEstimated, false);
  const saving = updates.find(u => u.phase === 'saving');
  assert.equal(saving?.totalBytes, 700);
  assert.equal(saving?.totalBytesEstimated, false);
});

test('HlsDownloader estimates totalBytes from AVERAGE-BANDWIDTH, refines by duration-weighted segments, and locks exact outputBytes on save', async () => {
  const storage = storageFixture();
  const updates = [];
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=1600000,AVERAGE-BANDWIDTH=800000,RESOLUTION=1280x720',
    'media.m3u8'
  ].join('\n');
  // Total duration = 2 + 8 = 10s. AVERAGE-BANDWIDTH = 800000 bps = 100000 B/s -> initial estimate = 1,000,000 B.
  const media = [
    '#EXTM3U',
    '#EXTINF:2,',
    'seg-0.ts',
    '#EXTINF:8,',
    'seg-1.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');
  const seg0 = Uint8Array.from({length: 1000}, () => 0x47);
  const seg1 = Uint8Array.from({length: 4000}, () => 0x47);

  let error;
  const engine = new HlsDownloader({
    storage,
    maxConcurrent: 1,
    fetcher: async url => {
      if (url.endsWith('master.m3u8')) return new Response(master);
      if (url.endsWith('media.m3u8')) return new Response(media);
      if (url.endsWith('seg-0.ts')) return new Response(seg0);
      return new Response(seg1);
    },
    onProgress: p => updates.push(p),
    saveFile: async () => {},
    onError: e => { error = e; }
  });
  await engine.start('https://video.test/master.m3u8', {opfsFileName: 'est.ts', fileName: 'est', quality: '720p', outputFormat: 'source'});
  assert.equal(error, undefined);

  // Initial progress after prepare(): 0 segments done -> bandwidth-based estimate (800000 / 8 * 10 = 1000000).
  assert.equal(updates[0].finishNum, 0);
  assert.equal(updates[0].totalBytes, 1000000);
  assert.equal(updates[0].totalBytesEstimated, true);

  // After seg-0 (1000 bytes, 2s of 10s total): duration-weighted estimate = 1000 * (10 / 2) = 5000.
  const afterSeg0 = updates.find(u => u.finishNum === 1);
  assert.equal(afterSeg0?.totalBytes, 5000);
  assert.equal(afterSeg0?.totalBytesEstimated, true);

  // On save: locked exact outputBytes = 5000, totalBytesEstimated = false.
  const saving = updates.find(u => u.phase === 'saving');
  assert.equal(saving?.totalBytes, 5000);
  assert.equal(saving?.outputBytes, 5000);
  assert.equal(saving?.totalBytesEstimated, false);
});

test('DirectDownloader emits authoritative totalBytes and totalBytesEstimated: false on progress and save', async () => {
  const storage = storageFixture();
  const updates = [];
  const payload = Uint8Array.from({length: 2048}, (_, i) => i % 251);
  let error, saved = false;
  const engine = new DirectDownloader({
    storage,
    fetcher: async () => new Response(payload, {headers: {'Content-Length': String(payload.length)}}),
    saveFile: async () => { saved = true; }
  });
  await engine.start({
    url: 'https://video.test/direct.mp4',
    opfsFileName: 'direct-size.mp4',
    fileName: 'direct-size',
    onProgress: p => updates.push(p),
    onError: e => { error = e; }
  });
  assert.equal(error, undefined);
  assert.equal(saved, true);
  assert.ok(updates.length >= 2);
  for (const u of updates) {
    assert.equal(u.totalBytes, 2048);
    assert.equal(u.totalBytesEstimated, false);
  }
  const saving = updates.find(u => u.phase === 'saving');
  assert.equal(saving?.totalBytes, 2048);
  assert.equal(saving?.totalBytesEstimated, false);
});
