// MAIN-world observer: use responses the page already receives. Never read or
// forward request headers, cookies, credentials, or an entire API response.
(() => {
  if(!/^(?:(?:www|m|mobile)\.)?(?:x|twitter)\.com$/i.test(location.hostname))return;
  const cache=new Map(), responseEvent='mediaflow:x:media';
  const MAX_CACHE=256, MAX_VISITED=50000, MAX_DEPTH=32, MAX_TEXT_BYTES=16*1024*1024, MAX_PUBLISH_BYTES=480*1024;
  let requestedIds=null;
  const mediaUrl=value=>{
    try{const url=new URL(value);return url.protocol==='https:' && url.hostname==='video.twimg.com' && !url.username && !url.password && /\.(?:mp4|m3u8)$/i.test(url.pathname)?url.href:'';}catch{return '';}
  };
  const parseJsonText=text=>{
    if(typeof text!=='string' || !text || text.length>MAX_TEXT_BYTES)return null;
    try{return JSON.parse(text.replace(/^\s*(?:for\s*\(;;\);|\)\]\}'\s*\n?)/,''));}catch{return null;}
  };
  const bindingValue=(bindings,key)=>{
    if(!bindings)return '';
    if(Array.isArray(bindings)){
      const entry=bindings.find(item=>item?.key===key);
      return entry?.value?.string_value ?? entry?.value?.image_value?.url ?? '';
    }
    if(typeof bindings==='object'){
      const entry=bindings[key];
      return typeof entry==='string'?entry:(entry?.string_value ?? entry?.image_value?.url ?? '');
    }
    return '';
  };
  const cardMedia=value=>{
    const card=value?.card;
    if(!card || typeof card!=='object')return [];
    const bindings=card.legacy?.binding_values || card.binding_values;
    if(!bindings)return [];
    const unified=bindingValue(bindings,'unified_card');
    if(typeof unified==='string' && unified){
      const parsed=parseJsonText(unified);
      const entities=parsed?.media_entities;
      if(entities && typeof entities==='object'){
        const ordered=[];
        const seenIds=new Set();
        const components=parsed.component_objects;
        if(components && typeof components==='object'){
          for(const [compKey,comp] of Object.entries(components)){
            const mediaId=comp?.data?.id==null?'':String(comp.data.id);
            if(/^media(?:_|$)/i.test(compKey) && mediaId && Object.prototype.hasOwnProperty.call(entities,mediaId) && !seenIds.has(mediaId)){
              seenIds.add(mediaId);
              ordered.push(entities[mediaId]);
            }
          }
        }
        for(const [mediaId,entity] of Object.entries(entities)){
          if(!seenIds.has(mediaId))ordered.push(entity);
        }
        const videos=ordered.filter(item=>['video','animated_gif'].includes(item?.type));
        if(videos.length)return videos;
      }
    }
    const streamUrl=mediaUrl(bindingValue(bindings,'player_stream_url'));
    if(streamUrl){
      const thumb=bindingValue(bindings,'player_image_original') || bindingValue(bindings,'player_image_large') || bindingValue(bindings,'player_image') || bindingValue(bindings,'thumbnail_image_original') || '';
      return [{type:'video',media_url_https:thumb,video_info:{variants:[{url:streamUrl}]}}];
    }
    return [];
  };
  const sanitizeDetails=media=>{
    const list=(Array.isArray(media)?media:[]).map(item=>item?.media_results?.result || item);
    return list.slice(0,4).filter(item=>['video','animated_gif'].includes(item?.type)).map(item=>{
      const variants=item.video_info?.variants || item.video?.variants || item.media_info?.variants;
      return {type:item.type,media_url_https:String(item.media_url_https || item.poster || item.media_url || '').slice(0,2048),
        video_info:{variants:(Array.isArray(variants)?variants:[]).slice(0,16)
          .map(variant=>({url:mediaUrl(variant?.url || variant?.src)})).filter(variant=>variant.url)}};
    }).filter(item=>item.video_info.variants.length);
  };
  function publish(){
    const id=location.pathname.match(/\/(?:status|statuses|tweet)\/(\d+)/)?.[1];
    const ids=requestedIds || (id?[id]:[]);
    const posts=ids.map(postId=>cache.get(postId)).filter(Boolean);
    let detail=JSON.stringify({posts});
    while(posts.length>1 && detail.length>MAX_PUBLISH_BYTES){
      posts.pop();
      detail=JSON.stringify({posts});
    }
    if(detail.length<=MAX_PUBLISH_BYTES)document.dispatchEvent(new CustomEvent(responseEvent,{detail}));
  }
  function capture(payload){
    const pending=[{value:payload,depth:0}],seen=new WeakSet();let visited=0,changed=false;
    while(pending.length && visited++<MAX_VISITED){
      const {value,depth}=pending.pop();
      if(!value || typeof value!=='object' || depth>MAX_DEPTH || seen.has(value))continue;
      seen.add(value);
      const legacy=value.legacy || value,id=String(value.rest_id || value.id_str || legacy.id_str || '');
      if(/^\d+$/.test(id)){
        const media=[legacy.extended_entities?.media,value.mediaDetails,legacy.entities?.media].find(arr=>Array.isArray(arr) && arr.length);
        let details=sanitizeDetails(media);
        if(!details.length)details=sanitizeDetails(cardMedia(value));
        if(details.length){
          cache.delete(id);
          cache.set(id,{id_str:id,text:String(legacy.full_text || value.text || '').slice(0,300),mediaDetails:details});
          while(cache.size>MAX_CACHE)cache.delete(cache.keys().next().value);
          changed=true;
        }
      }
      for(const child of Object.values(value))if(child && typeof child==='object')pending.push({value:child,depth:depth+1});
    }
    if(changed)publish();
  }
  function apiUrl(value){
    try{
      const raw=typeof value==='string'?value:(value?.url || value?.href || '');
      if(!raw)return false;
      const url=new URL(raw,location.href);
      return /^(?:(?:api|www|m|mobile)\.)?(?:x|twitter)\.com$/i.test(url.hostname) && /^\/(?:i\/api\/|graphql\/|1\.1\/|2\/)/i.test(url.pathname);
    }catch{return false;}
  }
  const originalFetch=window.fetch;
  window.fetch=function(...args){
    const result=Reflect.apply(originalFetch,this,args);
    if(result && typeof result.then==='function'){
      result.then(response=>{
        if(!response?.ok || !apiUrl(args[0]))return;
        response.clone().text().then(text=>{
          const parsed=parseJsonText(text);
          if(parsed)capture(parsed);
        }).catch(()=>{});
      }).catch(()=>{});
    }
    return result;
  };
  const originalOpen=XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open=function(...args){
    if(apiUrl(args[1]))this.addEventListener('load',()=>{
      if(this.status<200 || this.status>=300)return;
      try{
        if(this.responseType==='json'){if(this.response)capture(this.response);}
        else if(!this.responseType || this.responseType==='text'){const parsed=parseJsonText(this.responseText);if(parsed)capture(parsed);}
      }catch{}
    },{once:true});
    return Reflect.apply(originalOpen,this,args);
  };
  document.addEventListener('mediaflow:x:request',event=>{
    if(typeof event.detail==='string' && event.detail.length<4096){
      try{const ids=JSON.parse(event.detail).postIds;if(Array.isArray(ids))requestedIds=ids.filter(id=>typeof id==='string' && /^\d+$/.test(id)).slice(0,32);}catch{}
    }
    publish();
  });
  for(const method of ['pushState','replaceState']){
    const original=history[method];
    history[method]=function(...args){
      const result=Reflect.apply(original,this,args);
      document.dispatchEvent(new Event('mediaflow:x:navigate'));
      return result;
    };
  }
})();
