// XHamster on-demand MAIN-world probe executed via chrome.scripting.executeScript({world:'MAIN'}).
// Reuses the SINGLE deduplicated PRNG decipher & initials extractor from xhamster/index.js!
import {decipherXhamsterUrl, extractXhamsterInitials} from './index.js';

export function probeXhamsterMain() {
  const results = [];
  try {
    const chromecast = decipherXhamsterUrl(window.xplayer?.core?.sourceController?.chromecastSource || '');
    if (chromecast && /^(?:https?:\/\/|\/\/|\/)/i.test(chromecast)) {
      const resolved = chromecast.startsWith('//') ? `https:${chromecast}` : chromecast;
      results.push({videoUrl: resolved, quality: 0, format: 'm3u8'});
    }
    const initials = window.initials;
    if (initials && typeof initials === 'object') {
      for (const entry of extractXhamsterInitials(initials)) {
        if (!results.some(r => r.videoUrl === entry.videoUrl)) results.push(entry);
      }
    }
  } catch {}
  return {site: 'xhamster', videoInfos: results, videoTitle: document.title || ''};
}

probeXhamsterMain();
