// Finalize mux.js fragments as a conventional, indexed MP4. Encoded samples
// stream straight to disk; only sample sizes/timing and chunk offsets stay in RAM.
const unsupported = message => Object.assign(Error(message),{code:'CONVERSION_UNSUPPORTED'});
const view = data => new DataView(data.buffer,data.byteOffset,data.byteLength);
const u32 = (data,offset=0) => {if(offset<0 || offset+4>data.length)throw unsupported('Truncated MP4 field');return view(data).getUint32(offset);};
const i32 = (data,offset=0) => {if(offset<0 || offset+4>data.length)throw unsupported('Truncated MP4 field');return view(data).getInt32(offset);};
const u64 = (data,offset=0) => {if(offset<0 || offset+8>data.length)throw unsupported('Truncated MP4 field');const n=Number(view(data).getBigUint64(offset));if(!Number.isSafeInteger(n))throw unsupported('MP4 offset is too large');return n;};
const word = n => {const data=new Uint8Array(4);view(data).setUint32(0,n);return data;};
const wide = n => {const data=new Uint8Array(8);view(data).setBigUint64(0,BigInt(n));return data;};
function words(values) {const data=new Uint8Array(values.length*4),v=view(data);values.forEach((n,i)=>v.setUint32(i*4,n));return data;}
const text = value => new TextEncoder().encode(value);
function join(parts) {const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let offset=0;for(const p of parts){out.set(p,offset);offset+=p.length;}return out;}
const box = (type,...parts) => {const body=join(parts);return join([word(body.length+8),text(type),body]);};
const full = (type,flags,...parts) => box(type,word(flags),...parts);
function boxes(data,start=0,end=data.length) {
  const result=[];
  while(start<end){
    if(end-start<8)throw unsupported('Truncated MP4 box');
    let size=u32(data,start),header=8;
    if(size===1){if(end-start<16)throw unsupported('Truncated MP4 box');size=u64(data,start+8);header=16;}
    if(size===0)size=end-start;
    if(size<header || start+size>end)throw unsupported('Invalid MP4 box size');
    result.push({type:String.fromCharCode(...data.subarray(start+4,start+8)),start,end:start+size,body:start+header,data:data.subarray(start,start+size)});
    start+=size;
  }
  return result;
}
const children = b => boxes(b.data,b.body-b.start);
const child = (b,type) => {const result=children(b).find(x=>x.type===type);if(!result)throw unsupported('Missing MP4 '+type);return result;};
const payload = b => b.data.subarray(b.body-b.start);
function durationBox(b,duration,timescale,trackIdOverride) {
  const p=payload(b),version=p[0],isTrack=b.type==='tkhd';
  // Version 1 supports long videos without overflowing a 32-bit duration.
  let head=isTrack?p.subarray(version?20:12,version?28:20):word(timescale);
  if(isTrack && trackIdOverride!=null){
    head=head.slice();
    view(head).setUint32(0,trackIdOverride);
  }
  const rest=p.subarray(isTrack?(version?36:24):(version?32:20));
  const epoch=Math.floor(Date.now()/1000)+2082844800;
  return box(b.type,Uint8Array.of(1,p[1],p[2],p[3]),wide(epoch),wide(epoch),head,wide(duration),rest);
}
function addRun(runs,value,count=1) {const last=runs.at(-1);if(last?.[1]===value)last[0]+=count;else runs.push([count,value]);}
const table = (type,rows,version=0) => full(type,version<<24,word(rows.length),words(rows.flat()));
function trimLastRun(runs,delta) {
  const last=runs.at(-1);
  if(!last || last[1]+delta<1)return false;
  last[0]--;
  if(!last[0])runs.pop();
  addRun(runs,last[1]+delta);
  return true;
}

export function sameMp4TrackConfig(firstInit, secondInit) {
  if (!firstInit || !secondInit) return false;
  if (firstInit.length === secondInit.length && firstInit.every((n, i) => n === secondInit[i])) return true;
  try {
    const readConfigs = data => {
      const moov = boxes(data).find(b => b.type === 'moov');
      if (!moov) return null;
      return children(moov).filter(b => b.type === 'trak').map(trak => {
        const mdia = child(trak, 'mdia');
        const hdlr = String.fromCharCode(...payload(child(mdia, 'hdlr')).subarray(8, 12));
        const stsd = child(child(mdia, 'minf'), 'stbl');
        return {hdlr, stsd: child(stsd, 'stsd').data};
      });
    };
    const a = readConfigs(firstInit), b = readConfigs(secondInit);
    if (!a || !b || a.length !== b.length) return false;
    return a.every((item, i) => item.hdlr === b[i].hdlr && item.stsd.length === b[i].stsd.length && item.stsd.every((v, j) => v === b[i].stsd[j]));
  } catch {
    return false;
  }
}

const ADTS_SAMPLE_RATES = [96000,88200,64000,48000,44100,32000,24000,22050,16000,12000,11025,8000,7350];
function buildAdtsAudioInit(sampleRate, freqIndex, channelCount, audioObjectType, trackId = 2) {
  const esds = full('esds', 0, Uint8Array.of(
    3, 25, 0, 0, 0, 4, 17, 64, 21, 0, 6, 0, 0, 0, 218, 192, 0, 0, 218, 192,
    5, 2, (audioObjectType << 3) | (freqIndex >>> 1), ((freqIndex & 1) << 7) | (channelCount << 3),
    6, 1, 2
  ));
  const mp4aHead = new Uint8Array(28);
  const mv = view(mp4aHead);
  mv.setUint16(6, 1);
  mv.setUint16(16, channelCount || 2);
  mv.setUint16(18, 16);
  mv.setUint16(24, sampleRate & 0xffff);
  const stsd = full('stsd', 0, word(1), box('mp4a', mp4aHead, esds));
  const stbl = box('stbl', stsd, full('stts', 0, word(0)), full('stsc', 0, word(0)), full('stsz', 0, word(0), word(0)), full('stco', 0, word(0)));
  const dref = full('dref', 0, word(1), full('url ', 1));
  const minf = box('minf', full('smhd', 0, word(0)), box('dinf', dref), stbl);
  const mdhd = full('mdhd', 0, word(0), word(0), word(sampleRate), word(0), Uint8Array.of(0x55, 0xc4, 0, 0));
  const hdlr = full('hdlr', 0, word(0), text('soun'), new Uint8Array(12), text('SoundHandler\0'));
  const tkhd = full('tkhd', 7, word(0), word(0), word(trackId), word(0), word(0), new Uint8Array(8),
    Uint8Array.of(0, 0, 0, 0, 1, 0, 0, 0),
    Uint8Array.of(0,1,0,0,0,0,0,0,0,0,0,0, 0,0,0,0,0,1,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,0x40,0,0,0),
    word(0), word(0));
  const mvhd = full('mvhd', 0, word(0), word(0), word(1000), word(0), word(0x00010000), Uint8Array.of(1,0,0,0,0,0,0,0,0,0,0,0),
    Uint8Array.of(0,1,0,0,0,0,0,0,0,0,0,0, 0,0,0,0,0,1,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,0x40,0,0,0),
    new Uint8Array(24), word(trackId + 1));
  return box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr, minf)));
}

export class Mp4File {
  constructor(writer){
    this.writer=writer;
    this.tracks=new Map();
    this.sourceInits=new Set();
    this.discontinuityAnchors=new Map();
    this.nextTrackId=1;
    this.position=0;
    this.started=false;
    this.hasHevc=false;
  }
  maxEndSeconds() {
    let max=0;
    for(const t of this.tracks.values()){
      if(t.timescale>0 && t.duration>0)max=Math.max(max,t.duration/t.timescale);
    }
    return max;
  }
  async ensureStarted() {
    if(this.started)return;
    const brand=this.hasHevc?'isomiso2hvc1mp41':'isomiso2avc1mp41';
    const ftyp=box('ftyp',text('isom'),word(512),text(brand));
    await this.writer.write(ftyp);this.mdatPosition=ftyp.length;
    await this.writer.write(join([word(1),text('mdat'),wide(16)]));
    this.position=ftyp.length+16;this.started=true;
  }
  async initialize(init,sourceKey='main') {
    if(this.sourceInits.has(sourceKey))return;
    const top=boxes(init);const moov=top.find(b=>b.type==='moov');
    if(!moov)throw unsupported('MP4 initialization is missing');
    if(!this.moov)this.moov=moov;
    const defaults=new Map();
    for(const b of children(moov).filter(b=>b.type==='mvex').flatMap(children).filter(b=>b.type==='trex')){
      const p=payload(b);if(u32(p,8)!==1)throw unsupported('Multiple MP4 sample descriptions are unsupported');defaults.set(u32(p,4),{duration:u32(p,12),size:u32(p,16),flags:u32(p,20)});
    }
    const usedIds=new Set([...this.tracks.values()].map(t=>t.outId));
    for(const trak of children(moov).filter(b=>b.type==='trak')){
      const tkhd=child(trak,'tkhd'),mdia=child(trak,'mdia'),mdhd=child(mdia,'mdhd'),minf=child(mdia,'minf'),stbl=child(minf,'stbl');
      const tp=payload(tkhd),mp=payload(mdhd),rawId=u32(tp,tp[0]?20:12),timescale=u32(mp,mp[0]?20:12);
      if(!timescale)throw unsupported('Invalid MP4 track timescale');
      const type=String.fromCharCode(...payload(child(mdia,'hdlr')).subarray(8,12));
      const stsd=child(stbl,'stsd').data;
      if(type==='vide' && /hvc1|hev1/.test(String.fromCharCode(...stsd.subarray(0,Math.min(stsd.length,64)))))this.hasHevc=true;
      let outId=rawId;
      while(!outId || usedIds.has(outId))outId=this.nextTrackId++;
      usedIds.add(outId);
      this.nextTrackId=Math.max(this.nextTrackId,outId+1);
      const trackKey=`${sourceKey}:${rawId}`;
      this.tracks.set(trackKey,{id:outId,outId,rawId,sourceKey,timescale,type,trak,tkhd,mdia,mdhd,minf,stsd,defaults:defaults.get(rawId)||{},sizes:[],times:[],cts:[],sync:[],chunks:[],duration:0,presentationEnd:0,discontinuityOffset:0,lastDiscontinuity:null});
    }
    this.sourceInits.add(sourceKey);
    await this.ensureStarted();
  }
  async appendAdts(data,{sourceKey='audio',discontinuity=0}={}) {
    if(!data?.length)return;
    const frames=[];
    let i=0,sampleRate=0,freqIndex=0,channelCount=0,audioObjectType=2;
    while(i+7<=data.length){
      if(data[i]!==0xff || (data[i+1]&0xf6)!==0xf0){i++;continue;}
      const hasCrc=!(data[i+1]&1);
      const headerLen=hasCrc?9:7;
      const frameLen=((data[i+3]&3)<<11) | (data[i+4]<<3) | ((data[i+5]&0xe0)>>>5);
      if(frameLen<headerLen || i+frameLen>data.length)break;
      const fi=(data[i+2]&0x3c)>>>2;
      if(fi>=ADTS_SAMPLE_RATES.length)throw unsupported('Unsupported ADTS sample rate');
      if(!sampleRate){
        freqIndex=fi;
        sampleRate=ADTS_SAMPLE_RATES[fi];
        audioObjectType=((data[i+2]>>>6)&3)+1;
        channelCount=((data[i+2]&1)<<2) | ((data[i+3]&0xc0)>>>6);
      }
      const payloadData=data.subarray(i+headerLen,i+frameLen);
      if(payloadData.length)frames.push(payloadData);
      i+=frameLen;
    }
    if(!frames.length || !sampleRate)throw unsupported('ADTS audio segment contains no frames');
    if(!this.sourceInits.has(sourceKey)){
      const init=buildAdtsAudioInit(sampleRate,freqIndex,channelCount,audioObjectType,this.nextTrackId);
      await this.initialize(init,sourceKey);
    }
    const track=[...this.tracks.values()].find(t=>t.sourceKey===sourceKey && t.type==='soun');
    if(!track)throw unsupported('ADTS audio track initialization failed');
    if(track.start==null)track.start=0;
    track.lastDiscontinuity=discontinuity;
    const total=frames.reduce((n,f)=>n+f.length,0);
    const merged=join(frames);
    track.chunks.push({offset:this.position,count:frames.length});
    for(const f of frames){
      track.sizes.push(f.length);
      addRun(track.times,1024);
      addRun(track.cts,0);
      track.presentationEnd=Math.max(track.presentationEnd,track.duration+1024);
      track.duration+=1024;
    }
    await this.writer.write(merged);
    this.position+=total;
  }
  async append(event) {
    const sourceKey=event.sourceKey || 'main';
    if(!this.sourceInits.has(sourceKey))await this.initialize(event.initSegment,sourceKey);
    const data=event.data,top=boxes(data),media=top.filter(b=>b.type==='mdat');
    const eventDisc=event.discontinuity;
    for(const moof of top.filter(b=>b.type==='moof')){
      for(const traf of children(moof).filter(b=>b.type==='traf')){
        const hp=payload(child(traf,'tfhd')),flags=u32(hp)&0xffffff,rawId=u32(hp,4);
        const track=this.tracks.get(`${sourceKey}:${rawId}`);
        if(!track)throw unsupported('MP4 contains an unknown track');
        let cursor=8,base=moof.start,defaults={...track.defaults};
        if(flags&1){base=u64(hp,cursor);cursor+=8;}
        if(flags&2){if(u32(hp,cursor)!==1)throw unsupported('MP4 sample description changes are unsupported');cursor+=4;}
        for(const [flag,key] of [[8,'duration'],[16,'size'],[32,'flags']])if(flags&flag){defaults[key]=u32(hp,cursor);cursor+=4;}
        const tfdtBox=children(traf).find(b=>b.type==='tfdt');
        let decodeTime;
        if(tfdtBox){
          const dp=payload(tfdtBox);
          decodeTime=dp[0]?u64(dp,4):u32(dp,4);
        }else{
          decodeTime=track.start!=null ? (track.start+track.duration-track.discontinuityOffset) : 0;
        }
        if(eventDisc!=null && track.lastDiscontinuity!=null && eventDisc!==track.lastDiscontinuity){
          if(!this.discontinuityAnchors.has(eventDisc))this.discontinuityAnchors.set(eventDisc,this.maxEndSeconds());
          const anchorSec=this.discontinuityAnchors.get(eventDisc);
          const anchorTicks=(track.start||0)+Math.round(anchorSec*track.timescale);
          const expectedEnd=(track.start||0)+track.duration;
          track.discontinuityOffset=Math.max(expectedEnd,anchorTicks)-decodeTime;
        }
        if(eventDisc!=null)track.lastDiscontinuity=eventDisc;
        let dataOffset;
        for(const trun of children(traf).filter(b=>b.type==='trun')){
          const p=payload(trun),f=u32(p)&0xffffff,count=u32(p,4);let c=8,firstFlags;
          if(f&1){dataOffset=base+i32(p,c);c+=4;}
          if(f&4){firstFlags=u32(p,c);c+=4;}
          if(dataOffset==null){
            if(media.length===1)dataOffset=media[0].body;
            else throw unsupported('MP4 sample offset is missing');
          }
          const samples=[];let total=0;
          for(let i=0;i<count;i++){
            const sample={duration:defaults.duration,size:defaults.size,flags:i===0 && firstFlags!=null?firstFlags:defaults.flags,cts:0};
            for(const [flag,key] of [[256,'duration'],[512,'size'],[1024,'flags'],[2048,'cts']])if(f&flag){
              if(key==='cts'){
                const raw=p[0]===1?i32(p,c):u32(p,c);
                sample[key]=p[0]===0 && raw>0x7fffffff ? (raw|0) : raw;
              }else{
                sample[key]=u32(p,c);
              }
              c+=4;
            }
            if(!sample.duration || !sample.size)throw unsupported('MP4 has an empty sample');
            total+=sample.size;samples.push(sample);
          }
          if(!media.some(b=>dataOffset>=b.body && dataOffset+total<=b.end))throw unsupported('MP4 samples exceed their media box');
          let effectiveTime=decodeTime+track.discontinuityOffset;
          if(track.start==null)track.start=effectiveTime;
          // Audio encoders can repeat priming packets across a discontinuity.
          // Drop only complete duplicate audio samples; retain video keyframes.
          while(samples.length && track.type==='soun' && effectiveTime<track.start+track.duration-2){
            const s=samples.shift();dataOffset+=s.size;total-=s.size;decodeTime+=s.duration;effectiveTime+=s.duration;
          }
          if(samples.length){
            let delta=effectiveTime-(track.start+track.duration);
            if(delta<-2){
              if(track.type==='vide'){
                // Check if an explicit later sync keyframe aligns cleanly with the current timeline.
                let dropCount=0,dropBytes=0,dropDur=0,foundSync=false;
                for(let k=0;k<samples.length;k++){
                  if(k>0 && !(samples[k].flags&0x10000) && effectiveTime+dropDur>=track.start+track.duration-2){
                    dropCount=k;foundSync=true;break;
                  }
                  dropBytes+=samples[k].size;dropDur+=samples[k].duration;
                }
                if(foundSync && dropCount>0){
                  samples.splice(0,dropCount);
                  dataOffset+=dropBytes;total-=dropBytes;decodeTime+=dropDur;effectiveTime+=dropDur;
                  delta=effectiveTime-(track.start+track.duration);
                }else if(decodeTime===0 && track.sizes.length){
                  // Packager resets tfdt to 0 per segment: continue contiguously.
                  track.discontinuityOffset=(track.start+track.duration)-decodeTime;
                  delta=0;
                }else if(track.times.length && trimLastRun(track.times,delta)){
                  // Previous sample's duration slightly overshot next tfdt: trim it cleanly.
                  track.duration+=delta;
                  delta=0;
                }else{
                  // Unmarked discontinuity or muxer tfdt drift: rebase contiguously to preserve all GOP frames.
                  track.discontinuityOffset+=-delta;
                  delta=0;
                }
              }else{
                track.discontinuityOffset+=-delta;
                delta=0;
              }
            }
            if(delta>2 && track.sizes.length){
              if(delta>track.timescale*30){
                // Unmarked large clock jump: rebase contiguously rather than corrupting duration.
                track.discontinuityOffset-=delta;
              }else{
                const last=track.times.at(-1);last[0]--;if(!last[0])track.times.pop();addRun(track.times,last[1]+delta);track.duration+=delta;
              }
            }
            track.chunks.push({offset:this.position,count:samples.length});
            for(const s of samples){
              track.sizes.push(s.size);addRun(track.times,s.duration);addRun(track.cts,s.cts);
              if(!(s.flags&0x10000))track.sync.push(track.sizes.length);
              track.presentationEnd=Math.max(track.presentationEnd,track.duration+s.duration+s.cts);
              track.duration+=s.duration;
              decodeTime+=s.duration;
            }
            await this.writer.write(data.subarray(dataOffset,dataOffset+total));this.position+=total;
          }
          dataOffset+=total;
        }
      }
    }
  }
  async finish() {
    const tracks=[...this.tracks.values()];
    if(!this.started || !tracks.some(t=>t.type==='vide') || tracks.some(t=>!t.sizes.length))throw unsupported('MP4 conversion produced an empty track');
    const movieScale=1000,origin=Math.min(...tracks.map(t=>t.start/t.timescale));
    let movieDuration=0;
    const traks=tracks.map(t=>{
      const delay=Math.max(0,Math.round((t.start/t.timescale-origin)*movieScale));
      const duration=Math.ceil(t.presentationEnd/t.timescale*movieScale),total=duration+delay;movieDuration=Math.max(movieDuration,total);
      const stsc=[];t.chunks.forEach((chunk,i)=>{if(!i || chunk.count!==t.chunks[i-1].count)stsc.push([i+1,chunk.count,1]);});
      const offsets=t.chunks.some(c=>c.offset>0xffffffff)?full('co64',0,word(t.chunks.length),join(t.chunks.map(c=>wide(c.offset)))):full('stco',0,word(t.chunks.length),words(t.chunks.map(c=>c.offset)));
      const stbl=box('stbl',t.stsd,table('stts',t.times),...(t.cts.some(r=>r[1]!==0)?[table('ctts',t.cts,t.cts.some(r=>r[1]<0)?1:0)]:[]),table('stsc',stsc),full('stsz',0,word(0),word(t.sizes.length),words(t.sizes)),offsets,...(t.type==='vide'?[table('stss',t.sync.map(n=>[n]))]:[]));
      const minf=box('minf',...children(t.minf).filter(b=>b.type!=='stbl').map(b=>b.data),stbl);
      const mdia=box('mdia',...children(t.mdia).map(b=>b.type==='mdhd'?durationBox(b,t.duration,t.timescale):b.type==='minf'?minf:b.data));
      const edits=delay?[[delay,0xffffffff,0x10000],[duration,0,0x10000]]:[[duration,0,0x10000]];
      return box('trak',durationBox(t.tkhd,total,undefined,t.outId),box('edts',table('elst',edits)),...children(t.trak).filter(b=>!['tkhd','mdia','edts'].includes(b.type)).map(b=>b.data),mdia);
    });
    const moov=box('moov',durationBox(child(this.moov,'mvhd'),movieDuration,movieScale),...traks);
    await this.writer.write(moov);const bytes=this.position+moov.length;
    await this.writer.seek(this.mdatPosition+8);await this.writer.write(wide(this.position-this.mdatPosition));
    return bytes;
  }
  dispose(){this.tracks.clear();this.sourceInits.clear();this.discontinuityAnchors.clear();this.moov=null;}
}
