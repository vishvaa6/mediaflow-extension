const isHttpTab = tab => Boolean(tab && /^https?:\/\//i.test(tab.url || ''));
const pickRecentHttpTab = list => [...(list || [])]
  .filter(isHttpTab)
  .sort((a, b) => (Number(b.lastAccessed) || 0) - (Number(a.lastAccessed) || 0) || (b.active ? 1 : 0) - (a.active ? 1 : 0))[0];

export function installWindowManager() {
  let sourceTabId, sourceWindowId;
  if (!chrome.tabs?.query) return {source: async () => ({}), remember: async () => null};
  const rememberSource = async tab => {
    if (!isHttpTab(tab)) return;
    sourceTabId = tab.id;
    sourceWindowId = tab.windowId;
    await chrome.storage.local.set({mediaflowSource: {tabId: sourceTabId, windowId: sourceWindowId}});
    chrome.runtime.sendMessage({type: 'mediaflow-source-changed', tabId: sourceTabId}).catch(() => {});
  };
  async function remember(tabId) {
    if (!Number.isInteger(tabId) || !chrome.tabs?.get) return null;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (isHttpTab(tab)) { await rememberSource(tab); return tab; }
    } catch {}
    return null;
  }
  async function source(requestedWindowId) {
    if (Number.isInteger(requestedWindowId)) {
      const [tab] = await chrome.tabs.query({active: true, windowId: requestedWindowId});
      if (isHttpTab(tab)) { await rememberSource(tab); return {tab}; }
    }
    if (sourceTabId == null) {
      const saved = (await chrome.storage.local.get('mediaflowSource')).mediaflowSource;
      sourceTabId = saved?.tabId;
      sourceWindowId = saved?.windowId;
    }
    if (sourceTabId != null) {
      try { const tab = await chrome.tabs.get(sourceTabId); if (isHttpTab(tab)) return {tab}; } catch {}
    }
    let tab;
    if (Number.isInteger(requestedWindowId)) {
      tab = pickRecentHttpTab(await chrome.tabs.query({windowId: requestedWindowId}));
    }
    if (!tab) {
      const normalTabs = await chrome.tabs.query({windowType: 'normal'});
      tab = pickRecentHttpTab(normalTabs.filter(item => item.windowId === sourceWindowId)) || pickRecentHttpTab(normalTabs);
    }
    await rememberSource(tab);
    return {tab};
  }
  chrome.tabs.onActivated?.addListener(async info => {
    try {
      const win = await chrome.windows.get(info.windowId);
      if (win.type === 'normal') await rememberSource(await chrome.tabs.get(info.tabId));
    } catch {}
  });
  chrome.tabs.onUpdated?.addListener((id, change, tab) => {
    if (id === sourceTabId && (change.url || change.status === 'complete')) rememberSource(tab);
  });
  chrome.tabs.onRemoved?.addListener(async id => {
    if (id !== sourceTabId) return;
    sourceTabId = undefined;
    await chrome.storage.local.set({mediaflowSource: {}});
    const next = await source();
    if (!next.tab) chrome.runtime.sendMessage({type: 'mediaflow-source-changed', tabId: null}).catch(() => {});
  });
  chrome.windows?.onFocusChanged?.addListener(async id => {
    if (id < 0) return;
    try {
      const win = await chrome.windows.get(id);
      if (win.type === 'normal') {
        const [tab] = await chrome.tabs.query({active: true, windowId: id});
        await rememberSource(tab);
      }
    } catch {}
  });
  return {source, remember};
}
