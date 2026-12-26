import {Mp4File,sameMp4TrackConfig} from './mp4-file.js';
export const MP4_CONVERTER_VERSION=3;

// Refuse media codecs mux.js would otherwise silently drop from the output.
export function checkTsCodecs(data, {videoOnly = false} = {}){
  for(let offset=0;offset+188<=data.length;offset+=188){
    if(data[offset]!==0x47)throw Object.assign(Error('This input is not MPEG-TS'),{code:'CONVERSION_UNSUPPORTED'});
    if(!(data[offset+1]&0x40))continue;
    const control=(data[offset+3]>>4)&3;if(control===0 || control===2)continue;
    let start=offset+4;if(control===3)start+=1+data[start];
    if(start>=offset+188)continue;start+=1+data[start];
    if(data[start]!==2 || start+12>offset+188)continue;
    const end=Math.min(start+3+((data[start+1]&15)<<8 | data[start+2])-4,offset+188);
    let entry=start+12+((data[start+10]&15)<<8 | data[start+11]);
    while(entry+5<=end){
      const type=data[entry];
      const allowed=videoOnly?[0x1b,0x0f,0x15,0x86,0x03,0x04,0x11,0x81,0x87]:[0x1b,0x0f,0x15,0x86];
      if(!allowed.includes(type))throw Object.assign(Error('The stream contains a codec that cannot be remuxed to MP4'),{code:'CONVERSION_UNSUPPORTED'});
      entry+=5+((data[entry+3]&15)<<8 | data[entry+4]);
    }
  }
}
function isAdtsAudio(data){
  if(!data || data.length<7)return false;
  let offset=0;
  // Skip optional ID3v2 tag header prepended to HLS ADTS audio segments.
  if(data.length>=10 && data[0]===0x49 && data[1]===0x44 && data[2]===0x33){
    const id3Size=((data[6]&0x7f)<<21) | ((data[7]&0x7f)<<14) | ((data[8]&0x7f)<<7) | (data[9]&0x7f);
    offset=10+id3Size;
  }
  return offset+7<=data.length && data[offset]===0xff && (data[offset+1]&0xf6)===0xf0;
}
// Append committed segments in playlist order while later segments download.
// The output is committed only after every segment has been processed.
export async function createMp4Remuxer({root,output,transmuxerFactory,fragmented=false,audioFragmented=false,videoOnly=false,check=()=>{}}) {
  check();
  const writer=await (await root.getFileHandle(output,{create:true})).createWritable();
  const mp4=new Mp4File(writer);
  const stateByTrack={
    main:{mux:null,initWritten:false,initialSegment:null,pending:[],muxError:null,elapsed:0,lastDiscontinuity:undefined},
    audio:{mux:null,initWritten:false,initialSegment:null,pending:[],muxError:null,elapsed:0,lastDiscontinuity:undefined}
  };
  let closed=false;
  const createMux=(trackKey)=>{
    if(!transmuxerFactory)throw Object.assign(Error('MP4 transmuxer is unavailable'),{code:'CONVERSION_UNSUPPORTED'});
    const st=stateByTrack[trackKey];
    const instance=transmuxerFactory();
    const baseSec=Math.max(st.elapsed,trackKey==='main'?mp4.maxEndSeconds():st.elapsed);
    instance.setBaseMediaDecodeTime?.(Math.round(baseSec*90000));
    instance.on('data',event=>{
      if(trackKey==='main' && event.type==='audio')st.muxError=Object.assign(Error('MP4 conversion did not retain the video track'),{code:'CONVERSION_UNSUPPORTED'});
      if(!st.initWritten){st.initialSegment=event.initSegment;st.initWritten=true;}
      else if(!sameMp4TrackConfig(st.initialSegment,event.initSegment))st.muxError=Object.assign(Error('The video changes its codec configuration; the original format is required'),{code:'CONVERSION_UNSUPPORTED'});
      st.pending.push(event);
    });
    instance.on('error',error=>{st.muxError=Object.assign(Error(error.message || 'MP4 conversion is unsupported'),{code:'CONVERSION_UNSUPPORTED'});});
    return instance;
  };
  const abort=async()=>{
    if(closed)return;
    closed=true;
    for(const st of Object.values(stateByTrack)){st.pending=[];st.mux?.dispose?.();st.mux=null;}
    mp4.dispose();
    await writer.abort();
  };
  return {
    async append(unit){
      if(closed)throw Error('MP4 converter is closed');
      try {
        check();
        const trackKey=unit.track==='audio'?'audio':'main';
        const st=stateByTrack[trackKey];
        const isFrag=trackKey==='audio'?audioFragmented:fragmented;
        if(isFrag){
          const file=await (await root.getFileHandle(unit.cacheName)).getFile();
          const data=new Uint8Array(await file.arrayBuffer());check();
          if(unit.isMap){
            if(st.initialSegment && !sameMp4TrackConfig(st.initialSegment,data))throw Object.assign(Error('MP4 track configuration changes at a discontinuity'),{code:'CONVERSION_UNSUPPORTED'});
            st.initialSegment=data;st.initWritten=true;return;
          }
          if(!st.initialSegment)throw Object.assign(Error('MP4 initialization is missing'),{code:'CONVERSION_UNSUPPORTED'});
          await mp4.append({initSegment:st.initialSegment,data,sourceKey:trackKey,discontinuity:unit.discontinuity});
          st.elapsed+=Number(unit.duration)||0;
          return;
        }
        if(unit.isMap)return;
        const file=await (await root.getFileHandle(unit.cacheName)).getFile();
        const probe=new Uint8Array(await file.slice(0,188*512).arrayBuffer());
        if(trackKey==='audio' && probe[0]!==0x47 && isAdtsAudio(probe)){
          const data=new Uint8Array(await file.arrayBuffer());check();
          await mp4.appendAdts(data,{sourceKey:'audio',discontinuity:unit.discontinuity});
          st.initWritten=true;
          st.elapsed+=Number(unit.duration)||0;
          return;
        }
        if(!st.mux || unit.discontinuity!==st.lastDiscontinuity){st.mux?.dispose?.();st.lastDiscontinuity=unit.discontinuity;st.mux=createMux(trackKey);}
        checkTsCodecs(probe, {videoOnly});
        const reader=file.stream().getReader();
        try {while(true){check();const {done,value}=await reader.read();if(done)break;st.mux.push(value);}}
        finally {await reader.cancel().catch(()=>{});}
        st.mux.flush();
        if(st.muxError)throw st.muxError;
        for(const event of st.pending){check();await mp4.append({...event,sourceKey:trackKey});}
        st.pending=[];st.elapsed+=Number(unit.duration)||0;
      }catch(error){await abort().catch(()=>{});throw error;}
    },
    async finish(){
      if(closed)throw Error('MP4 converter is closed');
      try {
        check();
        if(!stateByTrack.main.initWritten)throw Object.assign(Error('This stream uses a codec that cannot be remuxed to MP4'),{code:'CONVERSION_UNSUPPORTED'});
        const bytes=await mp4.finish();check();
        await writer.close();closed=true;
        for(const st of Object.values(stateByTrack)){st.mux?.dispose?.();st.mux=null;}
        mp4.dispose();return bytes;
      }catch(error){await abort().catch(()=>{});throw error;}
    },
    abort
  };
}

// Retain the complete-cache entry point for callers outside the downloader.
export async function remuxToMp4({units,onProgress=()=>{},...options}) {
  const remuxer=await createMp4Remuxer(options);
  try {
    for(let index=0;index<units.length;index++){
      await remuxer.append(units[index]);onProgress((index+1)/units.length);
    }
    return await remuxer.finish();
  }finally {await remuxer.abort().catch(()=>{});}
}
