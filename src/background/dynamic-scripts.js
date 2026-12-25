// Dynamic MV3 MAIN-world content script registration via chrome.scripting.registerContentScripts.
// Enables runtime-updatable mirror domains (e.g. rotating Huangdou / MissAV / XHamster mirrors)
// without editing manifest.json or waiting on Web Store review.

const DYNAMIC_MIRROR_STORAGE_KEY = 'mediaflowDynamicSiteMirrors';

export async function syncDynamicMainScripts({
  scriptingApi = globalThis.chrome?.scripting,
  storageApi = globalThis.chrome?.storage?.local
} = {}) {
  if (typeof scriptingApi?.registerContentScripts !== 'function') return {registered: 0};
  let mirrors = {};
  try {
    const saved = await storageApi?.get?.(DYNAMIC_MIRROR_STORAGE_KEY);
    mirrors = saved?.[DYNAMIC_MIRROR_STORAGE_KEY] || {};
  } catch {
    mirrors = {};
  }

  const desired = [];
  for (const [siteId, entry] of Object.entries(mirrors)) {
    if (!entry || !Array.isArray(entry.matches) || !entry.matches.length || !entry.script) continue;
    const cleanMatches = entry.matches.filter(m => typeof m === 'string' && /^https?:\/\//.test(m));
    if (!cleanMatches.length) continue;
    desired.push({
      id: `mf-mirror-${siteId}`,
      matches: cleanMatches,
      js: [entry.script],
      runAt: 'document_start',
      world: 'MAIN',
      persistAcrossSessions: true
    });
  }

  try {
    const existing = await scriptingApi.getRegisteredContentScripts?.() || [];
    const existingIds = existing
      .map(s => s.id)
      .filter(id => typeof id === 'string' && id.startsWith('mf-mirror-'));
    if (existingIds.length) {
      await scriptingApi.unregisterContentScripts({ids: existingIds}).catch(() => {});
    }
    if (desired.length) {
      await scriptingApi.registerContentScripts(desired);
    }
    return {registered: desired.length};
  } catch (error) {
    return {registered: 0, error: error?.message || String(error)};
  }
}
