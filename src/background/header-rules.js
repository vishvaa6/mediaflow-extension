import {exactRequestCondition} from '../core/media-headers.js';

export const HEADER_RULE_MIN = 600000000;
export const HEADER_RULE_MAX = 1000000000;

const RESTRICTED_HEADER_RE = /^(Origin|Referer|Cookie)$/i;

export function stripRestrictedHeaders(headers = {}) {
  const clean = new Headers(headers);
  for (const key of ['Origin', 'Referer', 'Cookie']) clean.delete(key);
  return clean;
}

export function extractHeaderRules(headers = {}) {
  const entries = headers instanceof Headers ? [...headers.entries()] : Object.entries(headers || {});
  return entries
    .filter(([key, value]) => RESTRICTED_HEADER_RE.test(key) && typeof value === 'string' && value && !/[\r\n]/.test(value))
    .map(([header, value]) => ({operation: 'set', header, value}));
}

/**
 * Task-scoped declarativeNetRequest session rule manager.
 * Rules are indexed by both ruleId and optional taskId so task cancellation/completion
 * releases every rule atomically without leaking session rules.
 */
export function createHeaderRules({dnr} = {}) {
  const activeIds = new Set();
  const taskRules = new Map(); // taskId -> Set<ruleId>
  const getDnr = () => dnr ?? globalThis.chrome?.declarativeNetRequest;

  function allocateRuleId() {
    let id;
    do {
      id = HEADER_RULE_MIN + Math.floor(Math.random() * (HEADER_RULE_MAX - HEADER_RULE_MIN));
    } while (activeIds.has(id));
    return id;
  }

  async function addHeaders(url, headers = {}, {taskId = ''} = {}) {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw Error('Invalid request URL');
    const requestHeaders = extractHeaderRules(headers);
    if (!requestHeaders.length) return 0;
    const api = getDnr();
    if (!api?.updateSessionRules) return 0;
    const id = allocateRuleId();
    await api.updateSessionRules({
      addRules: [{id, priority: 1, action: {type: 'modifyHeaders', requestHeaders}, condition: exactRequestCondition(parsed.href)}]
    });
    activeIds.add(id);
    if (taskId) {
      let set = taskRules.get(taskId);
      if (!set) { set = new Set(); taskRules.set(taskId, set); }
      set.add(id);
    }
    return id;
  }

  async function releaseHeaders(id) {
    if (!id || !activeIds.has(id)) return;
    const api = getDnr();
    try {
      if (api?.updateSessionRules) await api.updateSessionRules({removeRuleIds: [id]});
    } finally {
      activeIds.delete(id);
      for (const [tid, set] of taskRules) {
        if (set.delete(id) && set.size === 0) taskRules.delete(tid);
      }
    }
  }

  async function releaseTaskHeaders(taskId) {
    const set = taskRules.get(taskId);
    if (!set || !set.size) return 0;
    const ids = [...set];
    taskRules.delete(taskId);
    for (const id of ids) activeIds.delete(id);
    const api = getDnr();
    if (api?.updateSessionRules && ids.length) {
      await api.updateSessionRules({removeRuleIds: ids}).catch(() => {});
    }
    return ids.length;
  }

  function adopt(ids = []) {
    for (const id of ids) {
      if (Number.isInteger(id)) activeIds.add(id);
    }
  }

  async function sweepOrphanRules(extraKeepIds = []) {
    const api = getDnr();
    if (!api?.getSessionRules || !api?.updateSessionRules) return [];
    const keep = new Set(activeIds);
    for (const id of extraKeepIds) keep.add(id);
    const rules = (await api.getSessionRules()) || [];
    const orphaned = rules
      .filter(rule => rule.id >= HEADER_RULE_MIN && rule.id < HEADER_RULE_MAX && !keep.has(rule.id))
      .map(rule => rule.id);
    if (orphaned.length) await api.updateSessionRules({removeRuleIds: orphaned});
    return orphaned;
  }

  async function withHeaders(url, headers, fn, opts = {}) {
    const cleanHeaders = stripRestrictedHeaders(headers);
    const ruleId = await addHeaders(url, headers, opts);
    try {
      return await fn(cleanHeaders, ruleId);
    } finally {
      if (ruleId) await releaseHeaders(ruleId).catch(() => {});
    }
  }

  return {
    activeIds,
    allocateRuleId,
    addHeaders,
    releaseHeaders,
    releaseTaskHeaders,
    adopt,
    sweepOrphanRules,
    withHeaders
  };
}
