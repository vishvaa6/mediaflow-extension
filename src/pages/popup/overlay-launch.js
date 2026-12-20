// Try the rounded panel on the active page; use the extension popup as fallback.
export async function openPageOverlay(tab) {
  if(!chrome.storage?.session || !globalThis.crypto?.randomUUID || tab?.id==null || !/^https?:/i.test(tab.url || '')) return false;
  const token=crypto.randomUUID();
  const key='mediaflowOverlayGrant:'+token;
  try {
    await chrome.storage.session.set({[key]:Date.now()+10000});
    const send=()=>new Promise(resolve=>{
      const timeout=setTimeout(()=>resolve(null),1500);
      chrome.tabs.sendMessage(tab.id,{type:'mediaflow-overlay-toggle',token},result=>{
        clearTimeout(timeout);
        if(chrome.runtime.lastError)resolve({missingHost:true});else resolve(result);
      });
    });
    let response=await send();
    if(response?.missingHost && chrome.scripting?.executeScript){
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['src/pages/overlay-host.js']});
      response=await send();
    }
    return !!response?.success;
  } catch {return false;} finally {
    try{await chrome.storage.session.remove(key);}catch{}
  }
}

const POPUP_PAGE_PATH = 'src/pages/popup/index.html';
const TAB_PAGE_PATH = `${POPUP_PAGE_PATH}?surface=tab`;
const OPEN_POPUP_TIMEOUT_MS = 1000;
const BLANK_NEWTAB_RE = /^(?:(?:chrome|brave|edge|vivaldi|opera):\/\/newtab\/?(?:[?#].*)?|opera:\/\/startpage\/?(?:[?#].*)?|(?:chrome|brave|edge):\/\/new-tab-page(?:-third-party)?\/?(?:[?#].*)?|chrome-search:\/\/local-ntp.*|about:(?:newtab|blank)(?:[?#].*)?)$/i;
const HTTP_URL_RE = /^https?:\/\//i;

export function isBlankNewTabUrl(url) {
  return BLANK_NEWTAB_RE.test(String(url || '').trim());
}

function callTabsApi(fn, ...args) {
  if (typeof fn !== 'function') return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value);
    };
    try {
      const maybePromise = fn(...args, result => {
        const lastErr = chrome.runtime?.lastError;
        if (lastErr) finish(new Error(lastErr.message || String(lastErr)));
        else finish(null, result);
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(val => finish(null, val), err => finish(err));
      } else if (maybePromise !== undefined) {
        finish(null, maybePromise);
      }
    } catch (err) {
      finish(err);
    }
  });
}

function isOwnExtensionTabUrl(url, baseUrl) {
  const value = String(url || '').trim();
  if (!value || !baseUrl) return false;
  return value === baseUrl || value.startsWith(`${baseUrl}?`) || value.startsWith(`${baseUrl}#`);
}

export async function resolveActionTab(tab) {
  if (!tab || tab.id == null) return tab;
  if (tab.url || tab.pendingUrl || !chrome.tabs?.get) return tab;
  try {
    const fresh = await callTabsApi(chrome.tabs.get.bind(chrome.tabs), tab.id);
    return fresh || tab;
  } catch {
    return tab;
  }
}

async function focusTab(tabId, windowId) {
  if (tabId != null && chrome.tabs?.update) {
    try {
      await callTabsApi(chrome.tabs.update.bind(chrome.tabs), tabId, {active: true});
    } catch {}
  }
  if (windowId != null && chrome.windows?.update) {
    try {
      await chrome.windows.update(windowId, {focused: true});
    } catch {}
  }
}

async function openFallbackTab(tab) {
  if (!chrome.runtime?.getURL) return false;
  const baseUrl = chrome.runtime.getURL(POPUP_PAGE_PATH);
  const tabUrl = chrome.runtime.getURL(TAB_PAGE_PATH);
  const rawUrl = String(tab?.url || tab?.pendingUrl || '').trim();
  if (isOwnExtensionTabUrl(rawUrl, baseUrl)) {
    await focusTab(tab?.id, tab?.windowId);
    return true;
  }
  if (tab?.id != null && (rawUrl === '' || isBlankNewTabUrl(rawUrl)) && chrome.tabs?.update) {
    try {
      await callTabsApi(chrome.tabs.update.bind(chrome.tabs), tab.id, {url: tabUrl, active: true});
      return true;
    } catch {}
  }
  if (chrome.tabs?.query && chrome.tabs?.update) {
    try {
      const query = tab?.windowId != null ? {windowId: tab.windowId} : {};
      const tabs = await callTabsApi(chrome.tabs.query.bind(chrome.tabs), query);
      const existing = Array.isArray(tabs)
        ? tabs.find(candidate => candidate?.id != null && isOwnExtensionTabUrl(candidate.url || candidate.pendingUrl, baseUrl))
        : null;
      if (existing) {
        await focusTab(existing.id, existing.windowId ?? tab?.windowId);
        return true;
      }
    } catch {}
  }
  if (chrome.tabs?.create) {
    await callTabsApi(chrome.tabs.create.bind(chrome.tabs), {url: tabUrl, active: true});
    return true;
  }
  return false;
}

export async function handleOverlayAction(tab) {
  const resolved = await resolveActionTab(tab);
  const rawUrl = String(resolved?.url || resolved?.pendingUrl || '').trim();
  const canUpdateInPlace = resolved?.id != null && (rawUrl === '' || isBlankNewTabUrl(rawUrl)) && Boolean(chrome.tabs?.update);
  const hasTabFallback = Boolean(chrome.runtime?.getURL && (chrome.tabs?.create || canUpdateInPlace));

  if (!HTTP_URL_RE.test(rawUrl)) {
    if ((chrome.tabs?.update || chrome.tabs?.create) && chrome.runtime?.getURL) {
      try {
        if (await openFallbackTab(resolved)) return 'tab';
      } catch {}
    }
    if (resolved?.id == null || !chrome.action?.setPopup) return 'unavailable';
  } else {
    if (await openPageOverlay(resolved)) return 'overlay';
    if (resolved?.id == null || !chrome.action?.setPopup) {
      if (hasTabFallback) {
        try {
          if (await openFallbackTab(resolved)) return 'tab';
        } catch {}
      }
      return 'unavailable';
    }
  }

  const popup = `${POPUP_PAGE_PATH}?surface=popup`;
  await chrome.action.setPopup({tabId: resolved.id, popup});
  let timeoutId;
  try {
    await Promise.race([
      chrome.action.openPopup({windowId: resolved.windowId}),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Popup open timed out')), OPEN_POPUP_TIMEOUT_MS);
      })
    ]);
    if (chrome.runtime?.getContexts) {
      const contexts = await chrome.runtime.getContexts({contextTypes: ['POPUP']});
      if (!contexts?.length) throw Error('Popup context did not open');
    }
    await chrome.action.setPopup({tabId: resolved.id, popup: ''});
    return 'popup';
  } catch {
    if (hasTabFallback) {
      try {
        await chrome.action.setPopup({tabId: resolved.id, popup: ''}).catch(() => {});
        if (await openFallbackTab(resolved)) return 'tab';
      } catch {}
    }
    // Older Chrome versions can open the configured popup on the next click.
    return 'popup-on-next-click';
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

export function installOverlayAction() {
  const pending=new Set();
  chrome.action?.onClicked?.addListener(async tab=>{
    const key=tab?.id ?? 'active';
    if(pending.has(key))return;
    pending.add(key);
    try {await handleOverlayAction(tab);} catch {} finally {pending.delete(key);}
  });
}
