// XVideos / XNXX on-demand MAIN-world probe executed via chrome.scripting.executeScript({world:'MAIN'}).
// Replaces legacy DOM <script src="js/get-xv-info.js"> injection.

export function probeXVideosMain() {
  const videoInfos = [];
  let hls = null;
  let videoTitle = document.title || '';
  try {
    const uploader = (document.querySelector('li.main-uploader a span.name')?.innerText || '').trim();
    if (uploader && videoTitle) videoTitle = `${uploader}--${videoTitle}`;
    const player = window.html5player;
    if (player) {
      if (player.sUrlHigh) videoInfos.push({videoUrl: player.sUrlHigh, quality: 720, format: 'mp4'});
      if (player.sUrlLow) videoInfos.push({videoUrl: player.sUrlLow, quality: 480, format: 'mp4'});
      if (player.sUrlHls) {
        hls = {url: player.sUrlHls, format: 'm3u8'};
        videoInfos.push({videoUrl: player.sUrlHls, quality: 0, format: 'm3u8'});
      }
    }
  } catch {}
  return {site: 'xvideos', videoInfos, hls, videoTitle};
}

probeXVideosMain();
