// Pornhub on-demand MAIN-world probe executed via chrome.scripting.executeScript({world:'MAIN'}).
// Replaces legacy DOM <script src="js/get-ph-flashvars.js"> injection (CSP-safe, returns directly).
import {extractPornhubJsonShorties} from './index.js';

export async function probePornhubMain() {
  const CACHE_MAX = 50;
  const cache = (window.__PH_SHORTIES_CACHE__ = window.__PH_SHORTIES_CACHE__ || {map: {}, keys: []});

  const setShortiesCache = (vkey, mediaDefinitions) => {
    if (!vkey || !mediaDefinitions || cache.map[vkey]) return;
    while (cache.keys.length >= CACHE_MAX) {
      const old = cache.keys.shift();
      delete cache.map[old];
    }
    cache.map[vkey] = mediaDefinitions;
    cache.keys.push(vkey);
  };

  const getShortiesVkey = url => String(url || '').match(/\/shorties\/([^/?#]+)\/?$/)?.[1] || '';

  const getJsonShortiesArray = () => {
    const raw = window.JSON_SHORTIES;
    if (!raw) return null;
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
    return null;
  };

  const findItemByVkey = (list, vkey) => {
    if (!Array.isArray(list) || !vkey) return null;
    return list.find(it => it?.vkey === vkey) ||
      list.find(it => String(it?.linkUrl || '').includes(vkey) || String(it?.shortieUrl || '').includes(vkey)) ||
      null;
  };

  const vkey = getShortiesVkey(window.location?.href);
  if (vkey) {
    if (cache.map[vkey]) return {site: 'pornhub', mediaDefinitions: cache.map[vkey], videoTitle: document.title || ''};
    const item = findItemByVkey(getJsonShortiesArray(), vkey);
    if (item?.mediaDefinitions) {
      setShortiesCache(vkey, item.mediaDefinitions);
      return {site: 'pornhub', mediaDefinitions: item.mediaDefinitions, videoTitle: item.video_title || document.title || ''};
    }
    try {
      const html = await fetch(window.location.href, {credentials: 'same-origin'}).then(r => r.text());
      const fetchedItem = findItemByVkey(extractPornhubJsonShorties(html), vkey);
      if (fetchedItem?.mediaDefinitions) {
        setShortiesCache(vkey, fetchedItem.mediaDefinitions);
        return {site: 'pornhub', mediaDefinitions: fetchedItem.mediaDefinitions, videoTitle: fetchedItem.video_title || document.title || ''};
      }
    } catch {}
    return {site: 'pornhub', mediaDefinitions: [], videoTitle: document.title || ''};
  }

  let flashvarsName = '';
  const knownScript = (
    document.querySelector('#mobileContainer > script:nth-child(1)') ||
    document.querySelector('#player > script:nth-child(1)')
  )?.innerHTML;
  flashvarsName = knownScript?.match(/flashvars_[0-9]+/)?.[0] || '';
  if (!flashvarsName) {
    for (const script of document.querySelectorAll('script')) {
      const m = (script.innerHTML || script.textContent || '').match(/flashvars_[0-9]+/);
      if (m?.[0]) { flashvarsName = m[0]; break; }
    }
  }
  if (!flashvarsName) {
    for (const prop in window) {
      if (/^flashvars_[0-9]+$/.test(prop)) { flashvarsName = prop; break; }
    }
  }

  try {
    const fv = flashvarsName ? window[flashvarsName] : null;
    if (fv?.mediaDefinitions) {
      return {site: 'pornhub', mediaDefinitions: fv.mediaDefinitions, videoTitle: fv.video_title || document.title || ''};
    }
  } catch {}
  return {site: 'pornhub', mediaDefinitions: [], videoTitle: document.title || ''};
}

// When executed directly via chrome.scripting.executeScript({files: ['probes/pornhub.js']}),
// Chrome resolves the final expression's Promise as the script execution result.
probePornhubMain();
