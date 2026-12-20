(() => {
  const start=(path,install,label)=>Promise.resolve()
    .then(()=>import(chrome.runtime.getURL(path)))
    .then(module=>module[install]())
    .catch(error=>{
      const msg=error?.message || '';
      if (/extension context invalidated|failed to fetch dynamically imported module/i.test(msg)) document.dispatchEvent(new Event('mediaflow:context-invalidated'));
      else console.warn(`MediaFlow ${label}:`,error);
    });
  start('assets/js/media-detection.js','installMediaDetection','detection');
  start('assets/js/download-badges.js','installDownloadBadges','status');
})();
