// 91Porn DOM player finder & player markup isolator (pure helpers taking doc/html).

export function find91PornPlayer(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  for (const selector of ['#player_one_html5_api', '.video-js video', 'video.vjs-tech', 'video']) {
    const video = [...doc.querySelectorAll(selector)].find(node =>
      node.matches('video') &&
      !node.matches('.preview,[id^="preview-"]') &&
      !node.closest('.videoBox,.pcVideoListItem,.thumb-block,.thumb-list__item,.video-card,.preview,[class*="advert" i]')
    );
    if (video) return video;
  }
  return null;
}

export function extract91PornPlayerMarkup(html) {
  for (const match of String(html || '').matchAll(/<video\b[^>]*>[\s\S]*?<\/video\s*>/gi)) {
    const tag = match[0].slice(0, match[0].indexOf('>') + 1);
    if (/(?:^|\s)id\s*=\s*["']player_one_html5_api["']/i.test(tag) || /(?:^|\s)class\s*=\s*["'][^"']*\bvjs-tech\b/i.test(tag)) {
      return match[0];
    }
  }
  return '';
}
