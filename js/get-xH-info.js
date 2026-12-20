(function () {
  var PURE_HEX_RE = /^[0-9a-f]{12,}$/i;
  var HEX_SEG_RE = /^\/([0-9a-f]{12,})([/,].+)$/i;
  var VALID_URL_RE = /^(?:https?:\/\/[^\s/]|\/\/[^\s/]|\/[^\s])/i;

  function createByteGenerator(algoId, seed) {
    var s = seed | 0;
    switch (algoId) {
      case 1:
        return function () {
          s = (Math.imul(s, 1664525) + 1013904223) | 0;
          return s;
        };
      case 2:
        return function () {
          s = (s ^ (s << 13)) | 0;
          s = (s ^ (s >>> 17)) | 0;
          s = (s ^ (s << 5)) | 0;
          return s;
        };
      case 3:
        return function () {
          s = (s + (0x9e3779b9 | 0)) | 0;
          var x = s ^ (s >>> 16);
          x = Math.imul(x, 0x85ebca77 | 0);
          x = x ^ (x >>> 13);
          x = Math.imul(x, 0xc2b2ae3d | 0);
          return (x ^ (x >>> 16)) | 0;
        };
      case 4:
        return function () {
          s = (s + (0x6d2b79f5 | 0)) | 0;
          var x = (s << 7) | (s >>> 25);
          x = (x + (0x9e3779b9 | 0)) | 0;
          x = x ^ (x >>> 11);
          return Math.imul(x, 0x27d4eb2d);
        };
      case 5:
        return function () {
          s = s ^ (s << 7);
          s = s ^ (s >>> 9);
          s = s ^ (s << 8);
          s = (s + (0xa5a5a5a5 | 0)) | 0;
          return s;
        };
      case 6:
        return function () {
          s = (Math.imul(s, 0x2c9277b5 | 0) + (0xac564b05 | 0)) | 0;
          var s2 = s ^ (s >>> 18);
          var shift = (s >>> 27) & 31;
          return (s2 >>> shift) | 0;
        };
      case 7:
        return function () {
          s = (s + (0x9e3779b9 | 0)) | 0;
          var e = s ^ (s << 5);
          e = Math.imul(e, 0x7feb352d | 0);
          e = e ^ (e >>> 15);
          return Math.imul(e, 0x846ca68b | 0);
        };
      default:
        return null;
    }
  }

  function decipherHex(hexString) {
    if (typeof hexString !== 'string') return '';
    var hex = hexString.trim();
    if (!PURE_HEX_RE.test(hex) || hex.length % 2 !== 0) return '';
    var algoId = parseInt(hex.slice(0, 2), 16);
    var seed =
      parseInt(hex.slice(2, 4), 16) |
      (parseInt(hex.slice(4, 6), 16) << 8) |
      (parseInt(hex.slice(6, 8), 16) << 16) |
      (parseInt(hex.slice(8, 10), 16) << 24);
    var next = createByteGenerator(algoId, seed);
    if (!next) return '';
    var out = '';
    for (var i = 10; i < hex.length; i += 2) {
      out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ (next() & 0xff));
    }
    return out;
  }

  function decipherUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    var trimmed = rawUrl.trim();
    if (!trimmed) return '';
    if (PURE_HEX_RE.test(trimmed)) {
      var decoded = decipherHex(trimmed);
      return VALID_URL_RE.test(decoded) ? decoded : '';
    }
    if (!VALID_URL_RE.test(trimmed)) return '';
    var parts = trimmed.match(/^((?:https?:)?\/\/[^/?#]+)?(\/[^?#]*)?([?#].*)?$/i);
    if (!parts || (!parts[1] && !parts[2])) return '';
    var pathPart = parts[2] || '';
    var seg = pathPart.match(HEX_SEG_RE);
    if (!seg) return trimmed;
    var deciphered = decipherHex(seg[1]);
    if (!deciphered) return '';
    return (parts[1] || '') + '/' + deciphered.replace(/^\/+/, '') + seg[2] + (parts[3] || '');
  }

  var hlsUrl = '';
  var hlsFallback = '';
  var mp4Data = [];

  function acceptHls(raw) {
    var resolved = decipherUrl(raw);
    if (!resolved || !VALID_URL_RE.test(resolved)) return;
    if (!hlsUrl) {
      hlsUrl = resolved;
    } else if (!hlsFallback && resolved !== hlsUrl) {
      hlsFallback = resolved;
    }
  }

  function collectHlsNode(node) {
    if (!node) return;
    if (typeof node === 'string') {
      acceptHls(node);
      return;
    }
    if (typeof node !== 'object') return;
    if (node.h264) collectHlsNode(node.h264);
    if (node.url) acceptHls(node.url);
    if (node.fallback) acceptHls(node.fallback);
    if (node.av1) collectHlsNode(node.av1);
    var keys = Object.keys(node);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k !== 'h264' && k !== 'url' && k !== 'fallback' && k !== 'av1') {
        collectHlsNode(node[k]);
      }
    }
  }

  try {
    acceptHls(window.xplayer?.core?.sourceController?.chromecastSource);
    var xpHls = window.initials?.xplayerSettings?.sources?.hls;
    if (xpHls) collectHlsNode(xpHls);
    var vmHls = window.initials?.videoModel?.sources?.hls;
    if (vmHls) collectHlsNode(vmHls);

    var stdHlsData = [];
    var stdMp4Data = [];
    var seenStd = {};

    function processStandardList(list, fallbackQuality) {
      if (!Array.isArray(list)) return;
      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        var q = (item && (item.quality || item.label || item.height)) || fallbackQuality || 'Auto';
        var candidates = typeof item === 'string' ? [item] : [item && item.url, item && item.fallback];
        for (var j = 0; j < candidates.length; j++) {
          var url = decipherUrl(candidates[j]);
          if (!url || !VALID_URL_RE.test(url) || seenStd[url]) continue;
          seenStd[url] = true;
          if (/\.m3u8\/?(?:[?#]|$)/i.test(url)) {
            if (!hlsUrl) {
              hlsUrl = url;
            } else if (!hlsFallback && url !== hlsUrl) {
              hlsFallback = url;
            } else {
              stdHlsData.push({ videoUrl: url, quality: q, format: 'm3u8' });
            }
          } else {
            stdMp4Data.push({ videoUrl: url, quality: q, format: 'mp4' });
          }
        }
      }
    }

    var standard = window.initials?.xplayerSettings?.sources?.standard;
    if (Array.isArray(standard)) {
      processStandardList(standard);
    } else if (standard && typeof standard === 'object') {
      var order = ['h264', 'mp4', 'av1'];
      var doneKeys = {};
      for (var oi = 0; oi < order.length; oi++) {
        var key = order[oi];
        if (Array.isArray(standard[key])) {
          doneKeys[key] = true;
          processStandardList(standard[key]);
        }
      }
      var stdKeys = Object.keys(standard);
      for (var si = 0; si < stdKeys.length; si++) {
        var sk = stdKeys[si];
        if (!doneKeys[sk] && Array.isArray(standard[sk])) {
          processStandardList(standard[sk], sk);
        }
      }
    }

    var vmMp4 = window.initials?.videoModel?.sources?.mp4;
    if (Array.isArray(vmMp4)) {
      processStandardList(vmMp4);
    } else if (vmMp4 && typeof vmMp4 === 'object') {
      var vmKeys = Object.keys(vmMp4);
      for (var vi = 0; vi < vmKeys.length; vi++) {
        var vk = vmKeys[vi];
        if (typeof vmMp4[vk] !== 'string') continue;
        var vmUrl = decipherUrl(vmMp4[vk]);
        if (!vmUrl || !VALID_URL_RE.test(vmUrl) || seenStd[vmUrl]) continue;
        seenStd[vmUrl] = true;
        if (/\.m3u8\/?(?:[?#]|$)/i.test(vmUrl)) {
          if (!hlsUrl) hlsUrl = vmUrl;
          else stdHlsData.push({ videoUrl: vmUrl, quality: vk || 'Auto', format: 'm3u8' });
        } else {
          stdMp4Data.push({ videoUrl: vmUrl, quality: vk || 'Auto', format: 'mp4' });
        }
      }
    }

    mp4Data = hlsUrl || stdHlsData.length ? stdHlsData : stdMp4Data;
  } catch (e) {}

  window.postMessage({
    type: 'main-get-xh-info',
    data: mp4Data,
    hls: hlsUrl
      ? (hlsFallback ? { url: hlsUrl, fallback: hlsFallback, format: 'm3u8' } : { url: hlsUrl, format: 'm3u8' })
      : null,
  });
})();
