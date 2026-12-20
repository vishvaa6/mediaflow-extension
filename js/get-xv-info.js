(function () {
  var data = [];
  var hls = null;
  try {
    var player = window['html5player'];
    if (player) {
      if (player.sUrlHigh) data.push({ videoUrl: player.sUrlHigh, quality: 'high', format: 'mp4' });
      if (player.sUrlLow) data.push({ videoUrl: player.sUrlLow, quality: 'low', format: 'mp4' });
      if (player.sUrlHls) hls = { url: player.sUrlHls, format: 'm3u8' };
    }
  } catch (e) {}
  window.postMessage({
    type: 'main-get-xv-info',
    data: data,
    hls: hls,
  });
})();
