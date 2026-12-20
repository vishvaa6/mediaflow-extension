import {parsePlaylist, chooseVariant, compatiblePlaylists, encryptionIV} from './hls-playlist.js';
import {needsSourceRefresh,httpError,retain474OnMissingSource} from './source-refresh.js';
import {exactRequestCondition} from './media-headers.js';
import {fetchBytes,transientError,withRetry} from './network.js';
import {createMp4Remuxer,MP4_CONVERTER_VERSION} from './mp4-output.js';
import {assertMediaResponse} from './media-response.js';

const checkpointName = base => `${base}.hls.json`;
export async function removeHlsCache(base, storage = navigator.storage) {
  if (!base) return;
  const root = await storage.getDirectory();
  for await (const [name] of root.entries()) {
    if (name === base || name === base+'.converted.mp4' || name === checkpointName(base) || name.startsWith(`${base}.hls-`)) await root.removeEntry(name);
  }
}

// Each segment is an atomic OPFS file. The durable manifest is written BEFORE
// network work starts, so a new worker can rediscover committed segments even
// when the old worker died before its last progress notification.
export class HlsDownloader {
  persistent = true;
  bytesReceived = 0;
  completed = new Set();
  activeRuleIds = new Set();
  constructor({saveFile,fetcher = fetch,storage = navigator.storage,cryptoApi = globalThis.crypto,maxConcurrent = 4,timeout = 60000,retryInterval,resourceRetries,maxAttempts,headerBridge,transmuxerFactory,resolveSource,...callbacks} = {}) {
    this.saveFile = saveFile;
    this.fetcher = (url, options) => fetcher.call(globalThis,url,options);
    this.storage = storage;
    this.cryptoApi = cryptoApi;
    this.maxConcurrent = Math.max(1,Math.min(6,maxConcurrent));
    this.timeout = timeout;
    this.retryInterval = retryInterval;
    this.resourceRetries=resourceRetries;
    this.maxAttempts = maxAttempts !== undefined
      ? Math.max(1,Math.floor(Number(maxAttempts) || 1))
      : resourceRetries !== undefined
        ? Math.max(1,Math.floor(Number(resourceRetries) || 0) + 1)
        : 4;
    this.headerBridge=headerBridge;
    this.transmuxerFactory=transmuxerFactory;
    this.resolveSource = resolveSource;
    this.callbacks = callbacks;
  }
  getBytesReceived() { return this.bytesReceived; }
  start(url, options) {
    this.url = url;
    this.options = options;
    this.pauseRequested = false;
    this.destroyed = false;
    this.controller = new AbortController();
    this.completed = new Set();
    this.completedSegments = 0;
    this.totalSegments = 0;
    this.keyPromises = new Map();
    this.refreshPromise = null;
    this.urlGeneration = 0;
    this.sourceResolved = false;
    this.refreshAttempted = false;
    this.renewedAudioUrl = '';
    this.outputFile = null;
    this.fallbackReason = undefined;
    this.remuxer = null;
    this.remuxError = null;
    this.remuxNext = 0;
    this.remuxTail = Promise.resolve();
    this.remuxEnabled = false;
    this.trackStats = null;
    this.exactRangeTotalBytes = 0;
    const running = this.run();
    this.currentRun = running;
    return running.finally(() => { if (this.currentRun === running) this.currentRun = null; });
  }
  resume() { return this.start(this.url,this.options); }
  stopped() { return this.pauseRequested || this.destroyed || this.controller.signal.aborted; }
  check() { if (this.stopped()) throw this.controller.signal.reason || new DOMException('Paused','AbortError'); }
  async readFile(name) { return (await this.root.getFileHandle(name)).getFile(); }
  async writeFile(name,data) {
    const handle = await this.root.getFileHandle(name,{create:true});
    const writer = await handle.createWritable();
    try { await writer.write(data); await writer.close(); }
    catch (error) { await writer.abort().catch(() => {}); throw error; }
  }
  async saveManifest() { await this.writeFile(checkpointName(this.options.opfsFileName),JSON.stringify(this.manifest)); }
  async request(url,range) {
    this.check();
    const headers = new Headers(this.options.headers || {}), requestHeaders = [];
    for (const name of ['Origin','Referer','Cookie']) {
      if (headers.has(name)) { requestHeaders.push({operation:'set',header:name,value:headers.get(name)}); headers.delete(name); }
    }
    if (range) headers.set('Range',`bytes=${range.start}-${range.start+range.length-1}`);
    let ruleId = requestHeaders.length ? Math.ceil(Math.random()*100000000) : 0;
    try {
      if (ruleId) {
        if(this.headerBridge)ruleId=await this.headerBridge.add(url,this.options.headers || {});
        else await chrome.declarativeNetRequest.updateSessionRules({addRules:[{id:ruleId,priority:1,action:{type:'modifyHeaders',requestHeaders},condition:exactRequestCondition(url)}]});
        this.activeRuleIds.add(ruleId);
      }
      const response = await fetchBytes(url,{headers,fetcher:this.fetcher,signal:this.controller.signal,timeout:this.timeout});
      if (range) {
        const match = response.headers.get('Content-Range')?.match(/^bytes\s+(\d+)-(\d+)\//i);
        if (response.status !== 206 || !match || Number(match[1]) !== range.start || Number(match[2]) !== range.start+range.length-1) {
          await response.body?.cancel(); throw Error('The server did not honor the HLS segment byte range; cached progress is retained');
        }
      }
      // Consume the body while timeout and header rules still apply.
      const data = response.data;
      assertMediaResponse(data,{sniff:!range || range.start===0});
      this.check();
      if (range && data.length !== range.length) throw Object.assign(Error('Incomplete HLS byte-range segment'),{code:'NETWORK'});
      return {data,url:response.url || url};
    } finally {
      if (ruleId) {
        if(this.headerBridge)await this.headerBridge.remove(ruleId).catch(()=>{});
        else await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds:[ruleId]}).catch(() => {});
        this.activeRuleIds.delete(ruleId);
      }
    }
  }
  retryOptions(attempts = this.maxAttempts) {
    return {
      attempts,
      signal:this.controller.signal,
      baseDelay:this.retryInterval,
      shouldRetry:error => transientError(error) && !needsSourceRefresh(error),
      onRetry:(attempt,ms,error) => this.report({
        phase:'retrying',
        retrying:true,
        retryAt:Date.now() + ms,
        retryAttempt:attempt,
        retryMax:attempts,
        retryError:error.message
      })
    };
  }
  async loadMediaPlaylist(url, mainDefinitions = null) {
    for (let depth=0;depth<6;depth++) {
      const response = await withRetry(() => this.request(url),this.retryOptions());
      const parsed = parsePlaylist(new TextDecoder().decode(response.data),response.url,mainDefinitions);
      if (!parsed.variants) return {...parsed,playlistUrl:response.url};
      if (parsed.definitions) mainDefinitions = {...mainDefinitions,...parsed.definitions};
      url = chooseVariant(parsed.variants,this.options.quality).url;
    }
    throw Error('Too many nested HLS playlists');
  }
  async loadPlaylist(url, explicitAudioUrl = this.options.audioUrl) {
    let audioUrl = explicitAudioUrl || '';
    let mainDefinitions = null;
    let bandwidth = 0;
    for (let depth=0;depth<6;depth++) {
      const response = await withRetry(() => this.request(url),this.retryOptions());
      const parsed = parsePlaylist(new TextDecoder().decode(response.data),response.url,mainDefinitions);
      if (!parsed.variants) {
        if (!audioUrl) return {...parsed,bandwidth,playlistUrl:response.url};
        if (this.options.outputFormat !== 'mp4') throw Error('This HLS stream uses a separate audio track, which is not supported in Original format');
        const audio = await this.loadMediaPlaylist(audioUrl,mainDefinitions);
        return {
          units: [
            ...parsed.units.map(u => ({...u, track: 'main'})),
            ...audio.units.map(u => ({...u, track: 'audio'}))
          ],
          outputExtension: parsed.outputExtension,
          audioExtension: audio.outputExtension,
          hasSeparateAudio: true,
          audioPlaylistUrl: audio.playlistUrl,
          bandwidth,
          playlistUrl: response.url
        };
      }
      if (parsed.definitions) mainDefinitions = {...mainDefinitions,...parsed.definitions};
      const chosen = chooseVariant(parsed.variants,this.options.quality);
      if (!bandwidth) bandwidth = chosen.averageBandwidth || chosen.bandwidth || 0;
      if (chosen.audio && parsed.audioGroups.includes(chosen.audio)) {
        if (this.options.outputFormat !== 'mp4' || !chosen.audioUrl) {
          throw Error('This HLS stream uses a separate audio track, which is not supported');
        }
        audioUrl = chosen.audioUrl;
      }
      url = chosen.url;
    }
    throw Error('Too many nested HLS playlists');
  }
  async renewSource() {
    this.sourceResolved = true;
    const result = await this.resolveSource(this.controller.signal);
    this.check();
    const source = typeof result === 'string' ? {url:result} : result;
    if (!source?.url || (source.format && source.format !== 'm3u8')) throw Error('The original HLS format is unavailable; cached segments were kept');
    if (source.headers) this.options = {...this.options,headers:source.headers};
    this.renewedAudioUrl = source.audioUrl || '';
    return source.url;
  }
  async prepare() {
    const base = this.options.opfsFileName;
    this.root = await this.storage.getDirectory();
    let previous;
    try { previous = JSON.parse(await (await this.readFile(checkpointName(base))).text()); }
    catch (error) { if (error.name !== 'NotFoundError') throw Error('HLS checkpoint is unreadable; cached files were preserved'); }
    if (previous) {
      if (previous.version !== 1 || !Array.isArray(previous.units) || previous.sourceUrl !== this.url) throw Error('HLS checkpoint does not match this download; cached files were preserved');
      this.manifest = previous;
    } else {
      let source = this.url, playlist;
      try { playlist = await this.loadPlaylist(source); }
      catch (error) {
        if (this.stopped() || !needsSourceRefresh(error) || !this.resolveSource) throw error;
        try{source = await this.renewSource();}catch(refreshError){throw retain474OnMissingSource(error,refreshError);}
        playlist = await this.loadPlaylist(source,this.renewedAudioUrl || this.options.audioUrl);
      }
      let keyIndex = 0;
      const keys = new Map();
      const units = playlist.units.map((unit,index) => {
        if (unit.key && !keys.has(unit.key.url)) keys.set(unit.key.url,`${base}.hls-key-${keyIndex++}`);
        return {...unit,cacheName:`${base}.hls-seg-${String(index).padStart(7,'0')}`,
          key:unit.key ? {...unit.key,cacheName:keys.get(unit.key.url)} : null};
      });
      this.manifest = {
        version:1,
        sourceUrl:this.url,
        refreshSourceUrl:source,
        playlistUrl:playlist.playlistUrl,
        audioPlaylistUrl:playlist.audioPlaylistUrl || this.renewedAudioUrl || this.options.audioUrl || '',
        hasSeparateAudio:Boolean(playlist.hasSeparateAudio),
        audioExtension:playlist.audioExtension || '',
        outputExtension:playlist.outputExtension,
        bandwidth:Number(playlist.bandwidth) || 0,
        units,
        createdAt:Date.now()
      };
      await this.saveManifest();
    }
    this.bytesReceived = 0;
    this.completedSegments = 0;
    this.totalSegments = this.manifest.units.reduce((count,unit)=>count+(!unit.isMap?1:0),0);
    this.trackStats = {
      main: {totalDuration:0, totalSegCount:0, completedDuration:0, completedSegBytes:0, completedSegCount:0, mapBytes:0},
      audio: {totalDuration:0, totalSegCount:0, completedDuration:0, completedSegBytes:0, completedSegCount:0, mapBytes:0}
    };
    let allByteRange = this.manifest.units.length > 0;
    let rangeSum = 0;
    for (const unit of this.manifest.units) {
      if (unit.range && unit.range.length > 0) rangeSum += unit.range.length;
      else allByteRange = false;
      const track = unit.track === 'audio' ? this.trackStats.audio : this.trackStats.main;
      if (!unit.isMap) {
        track.totalSegCount++;
        if (unit.duration > 0) track.totalDuration += unit.duration;
      }
    }
    this.exactRangeTotalBytes = allByteRange ? rangeSum : 0;
    // A new checkpoint is persisted before any segment can be committed.
    // Only a restored checkpoint can have matching, trustworthy segment files.
    for (let i=0;previous && i<this.manifest.units.length;i++) {
      this.check();
      try {
        const file = await this.readFile(this.manifest.units[i].cacheName);
        if (file.size > 0) {
          this.completed.add(i);
          this.bytesReceived += file.size;
          if(!this.manifest.units[i].isMap)this.completedSegments++;
          this.recordUnitBytes(this.manifest.units[i], file.size);
        }
      } catch (error) { if (error.name !== 'NotFoundError') throw error; }
    }
    this.report();
  }
  recordUnitBytes(unit, byteLength) {
    if (!this.trackStats || !unit || !(byteLength > 0)) return;
    const track = unit.track === 'audio' ? this.trackStats.audio : this.trackStats.main;
    if (unit.isMap) {
      track.mapBytes += byteLength;
    } else {
      track.completedSegBytes += byteLength;
      track.completedSegCount++;
      if (unit.duration > 0) track.completedDuration += unit.duration;
    }
  }
  estimateTotalBytes() {
    const finalBytes = this.outputFile ? this.manifest?.convertedBytes : this.manifest?.outputBytes;
    if (finalBytes > 0) {
      return {totalBytes: Math.round(finalBytes), totalBytesEstimated: false};
    }
    if (this.exactRangeTotalBytes > 0) {
      return {totalBytes: Math.round(this.exactRangeTotalBytes), totalBytesEstimated: false};
    }
    if (this.trackStats) {
      let estimated = 0;
      let hasTrackEstimate = false;
      for (const track of [this.trackStats.main, this.trackStats.audio]) {
        if (track.totalSegCount <= 0 || track.completedSegCount <= 0) continue;
        if (track.totalDuration > 0 && track.completedDuration > 0) {
          estimated += track.completedSegBytes * (track.totalDuration / track.completedDuration) + track.mapBytes;
        } else {
          estimated += track.completedSegBytes * (track.totalSegCount / track.completedSegCount) + track.mapBytes;
        }
        hasTrackEstimate = true;
      }
      if (hasTrackEstimate && estimated > 0) {
        return {totalBytes: Math.max(this.bytesReceived, Math.round(estimated)), totalBytesEstimated: true};
      }
      const bw = Number(this.manifest?.bandwidth) || 0;
      const mainDur = this.trackStats.main.totalDuration || 0;
      if (bw > 0 && mainDur > 0) {
        return {totalBytes: Math.round((bw / 8) * mainDur), totalBytesEstimated: true};
      }
    }
    return {totalBytes: 0, totalBytesEstimated: false};
  }
  report(extra = {}) {
    const total = this.totalSegments || 0, done = this.completedSegments || 0;
    const estimate = this.estimateTotalBytes();
    this.callbacks.onProgress?.({bytesReceived:this.bytesReceived,finishNum:done,targetSegment:total,errorNum:0,
      progress:total ? done/total*90 : 0,isFileDownloading:false,outputExtension:this.manifest?.outputExtension,
      phase:this.remuxEnabled && !this.remuxError?'downloading-mp4':'downloading',retrying:false,
      ...(estimate.totalBytes > 0 ? {totalBytes:estimate.totalBytes,totalBytesEstimated:estimate.totalBytesEstimated} : {}),
      ...extra});
  }
  async refreshUrls(generation) {
    if (generation !== this.urlGeneration) return;
    if (!this.refreshPromise) this.refreshPromise = (async () => {
      if (this.refreshAttempted) throw Error('The media link was rejected after refresh. Cached segments were kept; open the original video page and retry.');
      this.refreshAttempted = true;
      let source = this.manifest.refreshSourceUrl || this.manifest.sourceUrl, playlist;
      const audioUrl = () => this.renewedAudioUrl || this.manifest.audioPlaylistUrl || this.options.audioUrl;
      try { playlist = await this.loadPlaylist(source,audioUrl()); }
      catch (error) {
        if (this.stopped() || !needsSourceRefresh(error) || !this.resolveSource || this.sourceResolved) throw error;
      }
      // A playlist can still return 200 while all of its signed segment URLs
      // have expired. Refresh through the page in that case too.
      const unchanged = playlist && playlist.units.every((unit,i) => unit.url === this.manifest.units[i]?.url && unit.key?.url === this.manifest.units[i]?.key?.url);
      if ((!playlist || unchanged) && this.resolveSource && !this.sourceResolved) {
        source = await this.renewSource();
        playlist = await this.loadPlaylist(source,audioUrl());
      }
      if (!compatiblePlaylists(this.manifest.units,playlist.units)) throw Error('The video playlist changed. Cached segments were preserved; the download will not restart');
      this.manifest.units = this.manifest.units.map((unit,i) => ({...unit,url:playlist.units[i].url,key:unit.key ? {...unit.key,...playlist.units[i].key} : null}));
      this.manifest.playlistUrl = playlist.playlistUrl;
      this.manifest.refreshSourceUrl = source;
      if (playlist.audioPlaylistUrl) this.manifest.audioPlaylistUrl = playlist.audioPlaylistUrl;
      else if (this.renewedAudioUrl) this.manifest.audioPlaylistUrl = this.renewedAudioUrl;
      await this.saveManifest();
      this.urlGeneration++;
    })().finally(() => { this.refreshPromise = null; });
    return this.refreshPromise;
  }
  async keyFor(key) {
    if (!this.keyPromises.has(key.cacheName)) this.keyPromises.set(key.cacheName,(async () => {
      let data;
      try { data = new Uint8Array(await (await this.readFile(key.cacheName)).arrayBuffer()); }
      catch (error) { if (error.name !== 'NotFoundError') throw error; }
      if (!data || data.length !== 16) {
        data = (await this.request(key.url)).data;
        if (data.length !== 16) throw Error('Invalid HLS AES-128 key');
        await this.writeFile(key.cacheName,data);
      }
      return this.cryptoApi.subtle.importKey('raw',data,'AES-CBC',false,['decrypt']);
    })().catch(error => { this.keyPromises.delete(key.cacheName); throw error; }));
    return this.keyPromises.get(key.cacheName);
  }
  async downloadUnit(index) {
    let renewed=false,refreshFailed=false;
    await withRetry(async () => {
      while (true) {
        this.check();
        const generation = this.urlGeneration;
        try {
          const unit = this.manifest.units[index];
          // Fetch a new AES key while the first encrypted segment is in flight.
          // keyFor shares the same promise across concurrent segments.
          const [response,key] = await Promise.all([this.request(unit.url,unit.range),unit.key ? this.keyFor(unit.key) : null]);
          let data = response.data;
          if (unit.key) {
            try { data = new Uint8Array(await this.cryptoApi.subtle.decrypt({name:'AES-CBC',iv:encryptionIV(unit.key.iv,unit.sequence)},key,data)); }
            catch (error) {
              if (error.name === 'OperationError') {
                this.keyPromises.delete(unit.key.cacheName);
                await this.root.removeEntry(unit.key.cacheName).catch(() => {});
              }
              throw error;
            }
          }
          if (!data.length) throw Object.assign(Error('Empty HLS segment'),{code:'NETWORK'});
          this.check();
          await this.writeFile(unit.cacheName,data);
          // Closing the segment, rather than a popup storage update, is the commit.
          this.completed.add(index);
          if(!unit.isMap)this.completedSegments++;
          this.bytesReceived += data.length;
          this.recordUnitBytes(unit, data.length);
          this.queueRemux();
          this.report();
          return;
        } catch (error) {
          if (this.stopped()) throw error;
          // Link renewal has its own single attempt; transient retries use
          // exponential backoff and Retry-After via withRetry.
          if(needsSourceRefresh(error)){
            if(renewed)throw Object.assign(Error('The media link was rejected after refresh. Cached segments were kept; open the original video page and retry.'),{status:error.status,code:'HTTP',needsSourceRefresh:true});
            renewed=true;try{await this.refreshUrls(generation);}catch(refreshError){refreshFailed=true;throw retain474OnMissingSource(error,refreshError);}continue;
          }
          throw error;
        }
      }
    },{
      ...this.retryOptions(),
      shouldRetry:error => !refreshFailed && transientError(error) && !needsSourceRefresh(error)
    });
  }
  async prepareRemux() {
    if(this.options.outputFormat==='mp4' && (this.manifest.outputExtension==='mp4' || this.manifest.hasSeparateAudio || this.manifest.outputExtension==='ts' && this.transmuxerFactory)){
      const converted=this.options.opfsFileName+'.converted.mp4';
      if(this.completed.size===this.manifest.units.length && this.manifest.convertedBytes && this.manifest.converterVersion===MP4_CONVERTER_VERSION){
        try {if((await this.readFile(converted)).size===this.manifest.convertedBytes){this.outputFile=converted;return;}}catch{}
      }
      this.remuxEnabled=true;
      this.queueRemux();
      this.report();
    }
  }
  queueRemux() {
    if(!this.remuxEnabled)return;
    // Serialize disk/mux work independently of the parallel network workers.
    this.remuxTail=this.remuxTail.then(async()=>{
      if(this.remuxError)return;
      while(this.remuxNext<this.manifest.units.length && this.completed.has(this.remuxNext)){
        this.check();
        this.remuxer ||= await createMp4Remuxer({
          root:this.root,
          output:this.options.opfsFileName+'.converted.mp4',
          transmuxerFactory:this.transmuxerFactory,
          fragmented:this.manifest.outputExtension==='mp4',
          audioFragmented:this.manifest.audioExtension==='mp4',
          check:()=>this.check()
        });
        await this.remuxer.append(this.manifest.units[this.remuxNext]);
        this.remuxNext++;
      }
    }).catch(error=>{this.remuxError=error;});
  }
  async assemble() {
    const output = this.options.opfsFileName;
    if(this.outputFile)return;
    if(this.remuxEnabled){
      this.report({phase:'converting',progress:90});
      try {
        await this.remuxTail;
        this.check();
        if(this.remuxError)throw this.remuxError;
        const size=await this.remuxer.finish();
        this.check();this.outputFile=output+'.converted.mp4';this.manifest.convertedBytes=size;this.manifest.converterVersion=MP4_CONVERTER_VERSION;await this.saveManifest();return;
      }catch(error){
        this.check();
        if(error.code!=='CONVERSION_UNSUPPORTED')throw error;
        if(this.manifest.hasSeparateAudio)throw Error('This separate-audio MP4 stream could not be finalized safely. Cached segments were kept. '+error.message);
        if(this.manifest.outputExtension==='mp4'){
          this.fallbackReason='Indexed MP4 conversion is unavailable for this stream; saving as fragmented MP4.';
        }else{
          this.fallbackReason='MP4 conversion is unavailable for this stream; saving the original TS format.';
        }
        this.report({fallbackReason:this.fallbackReason});
      }
    }
    if (this.manifest.outputBytes > 0) {
      try { if ((await this.readFile(output)).size === this.manifest.outputBytes) return; }
      catch (error) { if (error.name !== 'NotFoundError') throw error; }
    }
    const writer = await (await this.root.getFileHandle(output,{create:true})).createWritable();
    let length = 0;
    try {
      for (const unit of this.manifest.units) {
        this.check();
        const file = await this.readFile(unit.cacheName);
        // Pipe one file at a time; never load the whole video into RAM.
        const reader = file.stream().getReader();
        try {
          while (true) {
            this.check();
            const {done,value} = await reader.read();
            if (done) break;
            await writer.write(value); length += value.length;
          }
        } finally { await reader.cancel().catch(() => {}); }
      }
      this.check();
      await writer.close();
    } catch (error) { await writer.abort().catch(() => {}); throw error; }
    this.manifest.outputBytes = length;
    await this.saveManifest();
  }
  async run() {
    try {
      if (!this.options?.opfsFileName) throw Error('HLS cache filename is required');
      await this.prepare();
      await this.prepareRemux();
      const pending = this.manifest.units.map((_,i) => i).filter(i => !this.completed.has(i));
      let next = 0, failure;
      const worker = async () => {
        while (next<pending.length && !this.stopped() && !failure) {
          const index = pending[next++];
          try { await this.downloadUnit(index); }
          catch (error) { failure ||= error; this.controller.abort(error); }
        }
      };
      await Promise.all(Array.from({length:Math.min(this.maxConcurrent,pending.length)},worker));
      if (failure) throw failure;
      this.check();
      await this.assemble();
      this.check();
      const outputExtension = this.outputFile ? 'mp4' : this.manifest.outputExtension;
      const outputBytes=this.outputFile?this.manifest.convertedBytes:this.manifest.outputBytes;
      this.report({isFileDownloading:true,progress:94,phase:'saving',outputExtension,outputBytes,totalBytes:outputBytes,totalBytesEstimated:false,outputConverterVersion:this.outputFile?MP4_CONVERTER_VERSION:undefined,outputCacheFileName:this.outputFile || this.options.opfsFileName,fallbackReason:this.fallbackReason});
      await this.saveFile({opfsFileName:this.outputFile || this.options.opfsFileName,fileName:this.options.fileName,format:outputExtension === 'mp4' ? 'mp4' : 'm3u8',
        downloadSubdir:this.options.downloadSubdir,bytesReceived:outputBytes,outputConverterVersion:this.outputFile?MP4_CONVERTER_VERSION:undefined,onProgress:data => this.report(data)});
      if (!this.destroyed) this.callbacks.onComplete?.({fileName:this.options.fileName});
    } catch (error) {
      if (!this.pauseRequested && !this.destroyed) {
        if(this.callbacks.onFailure)this.callbacks.onFailure(error);
        else this.callbacks.onError?.(`${error.message || String(error)}${needsSourceRefresh(error) ? '. Cached segments were kept; open the original video page and retry.' : ''}`);
      }
    } finally {
      await this.remuxTail;
      await this.remuxer?.abort().catch(()=>{});
    }
  }
  async pauseSoft() {
    this.pauseRequested = true;
    this.controller?.abort();
    await this.currentRun?.catch(() => {});
    this.report();
  }
  async destroy(removeFile = true) {
    this.destroyed = true;
    this.controller?.abort();
    await this.currentRun?.catch(() => {});
    if (removeFile && this.options?.opfsFileName) await removeHlsCache(this.options.opfsFileName,this.storage);
  }
}
