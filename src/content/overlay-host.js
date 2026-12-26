// Precision Studio solid framed in-page overlay host synced to download-settings.theme.
(() => {
  if (globalThis.__mediaflowOverlayHostInstalled) return;
  globalThis.__mediaflowOverlayHostInstalled = true;
  document.querySelectorAll('[data-mediaflow-glass-panel],[data-mediaflow-glass-defs="overlay"]').forEach(node => node.remove());

  let host, frame, finish, preferredSize = {width: 900, height: 750}, resized = false, themePreference = 'dark';
  const systemDarkQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
  const normalizeTheme = value => (value === 'light' || value === 'system' ? value : 'dark');
  const resolveTheme = value => {
    const pref = normalizeTheme(value);
    if (pref === 'system') return systemDarkQuery?.matches === false ? 'light' : 'dark';
    return pref;
  };
  function applyHostTheme(value = themePreference) {
    themePreference = normalizeTheme(value);
    if (host) host.dataset.theme = resolveTheme(themePreference);
  }
  systemDarkQuery?.addEventListener?.('change', () => {
    if (host && themePreference === 'system') applyHostTheme('system');
  });

  const localStorageOnChanged = chrome.storage?.local?.onChanged;
  const globalStorageOnChanged = !localStorageOnChanged ? chrome.storage?.onChanged : null;
  const storageOnChanged = localStorageOnChanged || globalStorageOnChanged;
  const onStorageThemeChange = (changes, area) => {
    if (globalStorageOnChanged && area !== 'local') return;
    if (!chrome.runtime?.id) {
      storageOnChanged?.removeListener?.(onStorageThemeChange);
      return;
    }
    if (changes?.['download-settings']) applyHostTheme(changes['download-settings'].newValue?.theme);
  };
  storageOnChanged?.addListener?.(onStorageThemeChange);

  function applySize(value) {
    if (!host) return;
    const maxWidth = Math.max(1, innerWidth - 16), maxHeight = Math.max(1, innerHeight - 16);
    const width = Math.min(maxWidth, Math.max(Math.min(320, maxWidth), Math.round(Number(value.width) || 900)));
    const height = Math.min(maxHeight, Math.max(Math.min(300, maxHeight), Math.round(Number(value.height) || 750)));
    host.style.width = width + 'px';
    host.style.height = height + 'px';
  }
  function saveSize() { chrome.storage.local.set({mediaflowOverlaySize: preferredSize}).catch(() => {}); }
  const close = () => {
    if (frame) { try { frame.src = 'about:blank'; } catch {} }
    host?.remove();
    host = frame = null;
    finish?.({success: false});
    finish = null;
  };

  window.addEventListener('resize', () => applySize(preferredSize));
  window.addEventListener('message', event => {
    if (!frame || event.source !== frame.contentWindow) return;
    if (event.data?.type === 'mediaflow-overlay-close') close();
    if (event.data?.type === 'mediaflow-overlay-theme' && host) {
      if (event.data.theme === 'dark' || event.data.theme === 'light') host.dataset.theme = event.data.theme;
    }
    if (event.data?.type === 'mediaflow-overlay-resize' && host) {
      if (event.data.reset) { preferredSize = {width: 900, height: 750}; }
      else {
        const {dx, dy} = event.data;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
        const bounds = host.getBoundingClientRect();
        preferredSize = {width: bounds.width - dx, height: bounds.height + dy};
      }
      resized = true;
      applySize(preferredSize);
      preferredSize = {width: host.getBoundingClientRect().width, height: host.getBoundingClientRect().height};
      if (event.data.commit) saveSize();
    }
    if (event.data?.type === 'mediaflow-overlay-ready') {
      host.style.visibility = 'visible';
      finish?.({success: true});
      finish = null;
    }
  });

  document.addEventListener('keydown', event => { if (host && event.key === 'Escape') close(); }, true);
  document.addEventListener('pointerdown', event => { if (host && !event.composedPath().includes(host)) close(); }, true);

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== 'mediaflow-overlay-toggle' || sender.id !== chrome.runtime.id) return;
    if (host) { close(); sendResponse({success: true}); return; }
    if (typeof message.token !== 'string' || !document.documentElement) { sendResponse({success: false}); return; }
    host = document.createElement('div');
    host.dataset.mediaflowGlassPanel = '';
    host.dataset.theme = resolveTheme(themePreference);
    host.style.cssText = 'position:fixed;z-index:2147483647;top:8px;right:8px;width:min(900px, calc(100vw - 16px));height:min(750px, calc(100vh - 16px));visibility:hidden;';
    preferredSize = {width: 900, height: 750};
    resized = false;
    const currentHost = host;
    chrome.storage.local.get(['mediaflowOverlaySize', 'download-settings']).then(saved => {
      if (host !== currentHost) return;
      applyHostTheme(saved?.['download-settings']?.theme);
      if (resized) return;
      preferredSize = saved?.mediaflowOverlaySize || preferredSize;
      applySize(preferredSize);
    }).catch(() => {});

    const shadow = host.attachShadow({mode: 'closed'});
    const css = `:host{all:initial;border-radius:14px;overflow:hidden;background:#09090b;box-shadow:0 24px 64px rgba(0,0,0,.5),0 0 0 1px rgba(255,255,255,.12)} :host([data-theme="light"]){background:#f8f8fa;box-shadow:0 20px 50px rgba(0,0,0,.18),0 0 0 1px #d4d4d8} iframe{display:block;width:100%;height:100%;border:0;background:#09090b} :host([data-theme="light"]) iframe{background:#f8f8fa}`;
    try { const sheet = new CSSStyleSheet(); sheet.replaceSync(css); shadow.adoptedStyleSheets = [sheet]; }
    catch { const style = document.createElement('style'); style.textContent = css; shadow.append(style); }

    frame = document.createElement('iframe');
    frame.title = 'MediaFlow Pro';
    frame.src = chrome.runtime.getURL('ui/overlay.html?surface=overlay');
    frame.addEventListener('load', () => {
      frame?.contentWindow?.postMessage({type: 'mediaflow-overlay-grant', token: message.token}, chrome.runtime.getURL('').slice(0, -1));
    }, {once: true});
    shadow.append(frame);
    document.documentElement.append(host);
    const timeout = setTimeout(() => { if (finish) close(); }, 4500);
    finish = result => { clearTimeout(timeout); sendResponse(result); };
    return true;
  });
})();
