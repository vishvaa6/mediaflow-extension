import {icon} from '../../../../assets/js/icons.js';
import {isStoryImageFormat} from '../../../../assets/js/social-media.js';
import {state, thumbnailCache, thumbnailHtml} from '../state.js';
import {formatBytes, escapeHtml} from '../format.js';

const HISTORY_PAGE_SIZE = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function formatHistoryDate(value) {
  try {
    return new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'}).format(new Date(value));
  } catch {
    return 'Date unavailable';
  }
}

function syncIntervalHint(minutes) {
  const n = Number(minutes);
  if (n === 60) return 'Every 1 hour';
  return `Every ${[1, 5, 15, 30].includes(n) ? n : 5} min`;
}

function historySyncSubtitle() {
  if (!state.historySyncEnabled) return 'Saved on this browser';
  if (state.historySyncBusy) return 'Syncing with database…';
  if (state.historySyncState?.lastError) return `Sync error: ${state.historySyncState.lastError}`;
  const interval = syncIntervalHint(state.historySyncIntervalMinutes);
  const backendKey = state.historySyncState?.backend || state.historySyncBackendHint;
  const backendLabel = backendKey === 'firebase' ? 'Firebase' : backendKey === 'http' ? 'server' : '';
  if (state.historySyncState?.lastSyncedAt > 0) {
    const backend = backendLabel ? ` (${backendLabel})` : '';
    return `Synced${backend} · ${formatHistoryDate(state.historySyncState.lastSyncedAt)} · ${interval}`;
  }
  if (!state.historySyncConfigured) return 'Sync enabled · Database URL required';
  return backendKey === 'firebase'
    ? `Synced with Firebase · Ready · ${interval}`
    : `Synced with server · Ready · ${interval}`;
}

export function extractHistoryDomain(record) {
  const raw = typeof record === 'string'
    ? record
    : (record?.pageUrl || record?.url || '');
  if (!raw || typeof raw !== 'string') return '';
  try {
    const parsed = new URL(raw);
    if (!/^https?:$/i.test(parsed.protocol)) return '';
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function filterAndSortHistory(records = [], options = {}) {
  const list = Array.isArray(records) ? records : [];
  const query = String(options.query || '').trim().toLowerCase();
  const typeFilter = options.typeFilter || 'all';
  const dateFilter = options.dateFilter || 'all';
  const siteFilter = String(options.siteFilter || 'all').trim().toLowerCase();
  const folderFilter = String(options.folderFilter || 'all').trim();
  const sortBy = options.sortBy || 'newest';
  const now = Number.isFinite(options.now) ? options.now : Date.now();

  let minCompletedAt = 0;
  if (dateFilter === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    minCompletedAt = start.getTime();
  } else if (dateFilter === '7d') {
    minCompletedAt = now - 7 * DAY_MS;
  } else if (dateFilter === '30d') {
    minCompletedAt = now - 30 * DAY_MS;
  }

  return list
    .filter(record => {
      if (!record || typeof record !== 'object') return false;
      const domain = extractHistoryDomain(record);
      if (query && ![record.title, record.fileName, record.creator, record.pageUrl, domain].some(value => String(value || '').toLowerCase().includes(query))) {
        return false;
      }
      if (typeFilter === 'image' && !isStoryImageFormat(record.format)) return false;
      if (typeFilter === 'video' && isStoryImageFormat(record.format)) return false;
      if (minCompletedAt > 0 && (Number(record.completedAt) || 0) < minCompletedAt) return false;
      if (siteFilter && siteFilter !== 'all' && domain !== siteFilter) return false;
      if (folderFilter && folderFilter !== 'all' && String(record.folder || '').trim() !== folderFilter) return false;
      return true;
    })
    .sort((a, b) => {
      const timeA = Number(a.completedAt) || 0;
      const timeB = Number(b.completedAt) || 0;
      if (sortBy === 'oldest') return timeA - timeB;
      if (sortBy === 'largest') return (Number(b.bytes) || 0) - (Number(a.bytes) || 0) || timeB - timeA;
      if (sortBy === 'creator') return String(a.creator || '').localeCompare(String(b.creator || '')) || timeB - timeA;
      if (sortBy === 'title') {
        return String(a.title || a.fileName || '').localeCompare(String(b.title || b.fileName || '')) || timeB - timeA;
      }
      return timeB - timeA;
    });
}

export function summarizeHistory(records = []) {
  const list = Array.isArray(records) ? records : [];
  let videoCount = 0;
  let photoCount = 0;
  let totalBytes = 0;
  const creators = new Set();
  const sites = new Set();
  for (const record of list) {
    if (!record || typeof record !== 'object') continue;
    if (isStoryImageFormat(record.format)) photoCount += 1;
    else videoCount += 1;
    const bytes = Number(record.bytes);
    if (Number.isFinite(bytes) && bytes > 0) totalBytes += bytes;
    const creator = String(record.creator || '').trim().toLowerCase();
    if (creator) creators.add(creator);
    const domain = extractHistoryDomain(record);
    if (domain) sites.add(domain);
  }
  return {
    totalCount: list.length,
    videoCount,
    photoCount,
    totalBytes,
    uniqueCreators: creators.size,
    uniqueSites: sites.size
  };
}

function escapeCsvCell(value) {
  const text = value == null ? '' : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function historyToCsv(records = []) {
  const list = Array.isArray(records) ? records : [];
  const header = ['id', 'title', 'creator', 'domain', 'format', 'quality', 'bytes', 'completedAt', 'fileName', 'pageUrl', 'url'];
  const rows = [header.join(',')];
  for (const record of list) {
    if (!record || typeof record !== 'object') continue;
    const completedAt = Number(record.completedAt);
    const isoDate = Number.isFinite(completedAt) && completedAt > 0 ? new Date(completedAt).toISOString() : '';
    rows.push([
      record.id || '',
      record.title || '',
      record.creator || '',
      extractHistoryDomain(record),
      record.format || '',
      record.quality || '',
      Number.isFinite(Number(record.bytes)) && Number(record.bytes) > 0 ? Number(record.bytes) : '',
      isoDate,
      record.fileName || '',
      record.pageUrl || '',
      record.url || ''
    ].map(escapeCsvCell).join(','));
  }
  return rows.join('\r\n');
}

export function parseImportedHistory(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {ok: false, error: 'Invalid JSON file', records: []};
    }
  }
  const source = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.records)
      ? parsed.records
      : null;
  if (!source) {
    return {ok: false, error: 'JSON must be an array or {records: [...]}', records: []};
  }
  const now = Date.now();
  const records = [];
  for (let index = 0; index < source.length; index++) {
    const item = source[index];
    if (!item || typeof item !== 'object') continue;
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    const pageUrl = typeof item.pageUrl === 'string' ? item.pageUrl.trim() : '';
    const fileName = typeof item.fileName === 'string' ? item.fileName.trim() : '';
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!url && !pageUrl && !fileName && !title) continue;
    const parsedTime = typeof item.completedAt === 'number'
      ? item.completedAt
      : typeof item.completedAt === 'string'
        ? Date.parse(item.completedAt)
        : NaN;
    const completedAt = Number.isFinite(parsedTime) && parsedTime > 0 ? parsedTime : now;
    const parsedUpdated = typeof item.updatedAt === 'number'
      ? item.updatedAt
      : typeof item.updatedAt === 'string'
        ? Date.parse(item.updatedAt)
        : NaN;
    const updatedAt = Number.isFinite(parsedUpdated) && parsedUpdated > 0 ? parsedUpdated : completedAt;
    const bytes = Number(item.bytes);
    records.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `import-${now}-${index}`,
      fileName: fileName || title || 'Video',
      title: title || fileName || 'Video',
      url,
      ...(pageUrl ? {pageUrl} : {}),
      creator: typeof item.creator === 'string' ? item.creator.trim() : '',
      ...(item.quality != null && item.quality !== '' ? {quality: String(item.quality)} : {}),
      ...(item.format ? {format: String(item.format)} : {}),
      thumbnail: typeof item.thumbnail === 'string' ? item.thumbnail : '',
      thumbnails: Array.isArray(item.thumbnails) ? item.thumbnails.filter(v => typeof v === 'string' && v) : [],
      ...(Number.isFinite(bytes) && bytes > 0 ? {bytes} : {}),
      completedAt,
      updatedAt
    });
  }
  if (!records.length) {
    return {ok: false, error: 'No valid history records found', records: []};
  }
  return {ok: true, records};
}

function renderLightbox(record) {
  if (!record) return '';
  const thumbUrl = thumbnailCache.get('history:' + record.id) || record.thumbnail || record.thumbnails?.[0] || '';
  const domain = extractHistoryDomain(record);
  return `<div class="mf-lightbox-backdrop" data-lightbox-close="backdrop">
    <div class="mf-lightbox-dialog" role="dialog" aria-modal="true" aria-label="Thumbnail preview">
      <div class="mf-lightbox-header">
        <div class="mf-lightbox-title" title="${escapeHtml(record.title || record.fileName || 'Video')}">${escapeHtml(record.title || record.fileName || 'Video')}</div>
        <button type="button" class="btn-icon-btn" id="btn-history-lightbox-close" title="Close preview" aria-label="Close preview">${icon('x')}</button>
      </div>
      <div class="mf-lightbox-media">
        ${thumbUrl
          ? `<img src="${escapeHtml(thumbUrl)}" alt="${escapeHtml(record.title || '')}" referrerpolicy="no-referrer" />`
          : '<span class="thumbnail-placeholder">Thumbnail unavailable</span>'}
      </div>
      <div class="mf-lightbox-meta">
        ${record.creator ? `<span>${escapeHtml(record.creator)}</span>` : ''}
        ${domain ? `<span>${escapeHtml(domain)}</span>` : ''}
        <time>${escapeHtml(formatHistoryDate(record.completedAt))}</time>
        ${record.quality ? `<span>${escapeHtml(record.quality)}${/^\d+$/.test(String(record.quality)) ? 'p' : ''}</span>` : ''}
        ${record.format ? `<span>${escapeHtml(String(record.format).toUpperCase())}</span>` : ''}
        ${record.bytes > 0 ? `<span>${formatBytes(record.bytes)}</span>` : ''}
      </div>
      <div class="mf-lightbox-footer">
        <button type="button" class="btn-pill-action" data-history-action="show" data-id="${escapeHtml(record.id)}">${icon('folder')}Show file</button>
        ${record.pageUrl ? `<button type="button" class="btn-pill-action" data-history-action="source" data-id="${escapeHtml(record.id)}">${icon('arrow-up-right')}Source</button>` : ''}
        ${record.pageUrl || record.url ? `<button type="button" class="btn-pill-action" data-history-action="copy" data-id="${escapeHtml(record.id)}">${icon('copy')}Copy URL</button>` : ''}
        ${record.url ? `<button type="button" class="btn-pill-action" data-history-action="redownload" data-id="${escapeHtml(record.id)}">${icon('download')}Re-download</button>` : ''}
      </div>
    </div>
  </div>`;
}

export function renderHistoryTab() {
  const query = state.historyQuery.trim().toLowerCase();
  const typeFilter = state.historyTypeFilter || 'all';
  const dateFilter = state.historyDateFilter || 'all';
  const siteFilter = state.historySiteFilter || 'all';
  const folderFilter = state.historyFolderFilter || 'all';
  const folders = Array.isArray(state.historyFolders) ? state.historyFolders.filter(Boolean) : [];
  const sortBy = state.historySort || 'newest';
  const viewMode = state.historyViewMode === 'grid' ? 'grid' : 'list';
  const selectedIds = state.historySelectedIds instanceof Set ? state.historySelectedIds : (state.historySelectedIds = new Set());

  const existingIds = new Set(state.history.map(item => item.id));
  for (const id of [...selectedIds]) {
    if (!existingIds.has(id)) selectedIds.delete(id);
  }

  const sites = [...new Set(state.history.map(extractHistoryDomain).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (siteFilter !== 'all' && !sites.includes(siteFilter)) {
    sites.unshift(siteFilter);
  }

  const records = filterAndSortHistory(state.history, {
    query: state.historyQuery,
    typeFilter,
    dateFilter,
    siteFilter,
    folderFilter,
    sortBy
  });
  const allSummary = summarizeHistory(state.history);
  const hasActiveFilters = Boolean(query || typeFilter !== 'all' || dateFilter !== 'all' || siteFilter !== 'all' || folderFilter !== 'all');

  const pageCount = Math.max(1, Math.ceil(records.length / HISTORY_PAGE_SIZE));
  state.historyPage = Math.min(state.historyPage, pageCount - 1);
  const visible = records.slice(state.historyPage * HISTORY_PAGE_SIZE, (state.historyPage + 1) * HISTORY_PAGE_SIZE);
  const lightboxRecord = state.historyLightboxId
    ? state.history.find(item => item.id === state.historyLightboxId) || null
    : null;

  const emptyMarkup = hasActiveFilters
    ? `<div class="history-empty">
        <div class="profile-empty-icon">${icon('search')}</div>
        <h2>No matching downloads</h2>
        <p>Try another title, creator, site, or date range, or reset your active filters.</p>
        <div class="empty-state-actions">
          <button type="button" class="btn-pill-action" id="btn-clear-history-search" data-empty-action="clear-history-search">Clear filters</button>
        </div>
      </div>`
    : `<div class="history-empty">
        <div class="profile-empty-icon">${icon('history')}</div>
        <h2>No completed downloads yet</h2>
        <p>Completed downloads will appear here with quick actions to open the saved file or revisit its source page.</p>
        <div class="empty-state-actions">
          <button type="button" class="btn-pill-action" id="btn-history-empty-downloads" data-empty-action="downloads">${icon('download')} Browse downloads</button>
        </div>
      </div>`;

  const clearControlMarkup = state.historyConfirmClear && state.history.length
    ? `<div class="history-clear-confirm" role="alertdialog" aria-label="Confirm clear history">
        <span>Clear all ${state.history.length}?</span>
        <button type="button" class="btn-pill-action btn-danger-solid" id="btn-confirm-clear-history">Confirm clear</button>
        <button type="button" class="btn-pill-action" id="btn-cancel-clear-history">Cancel</button>
      </div>`
    : `<button type="button" class="btn-text-sm danger-text" id="btn-clear-history" ${state.history.length ? '' : 'disabled'}>${icon('trash-2')}Clear history</button>`;

  const statsMarkup = state.history.length
    ? `<div class="history-stats-bar" aria-label="History summary">
        <span class="history-stat-item">${icon('hard-drive')}${formatBytes(allSummary.totalBytes)}</span>
        <span class="history-stat-item">${icon('video')}${allSummary.videoCount} videos</span>
        <span class="history-stat-item">${icon('image')}${allSummary.photoCount} photos</span>
        <span class="history-stat-item">${icon('user')}${allSummary.uniqueCreators} creators</span>
        ${hasActiveFilters ? `<span class="history-stat-filtered">Showing ${records.length} of ${state.history.length}</span><button type="button" class="btn-text-sm" id="btn-history-reset-filters">Reset filters</button>` : ''}
      </div>`
    : '';

  const foldersBarMarkup = `<div class="history-folders-bar" role="toolbar" aria-label="History collections">
    <button type="button" class="history-folder-chip ${folderFilter === 'all' ? 'active' : ''}" data-history-folder-filter="all" aria-pressed="${folderFilter === 'all'}">${icon('folder')}All</button>
    ${folders.map(name => `<button type="button" class="history-folder-chip ${folderFilter === name ? 'active' : ''}" data-history-folder-filter="${escapeHtml(name)}" aria-pressed="${folderFilter === name}">${icon('folder')}${escapeHtml(name)}</button>`).join('')}
    ${state.historyAddingFolder
      ? '<input type="text" id="history-new-folder-input" class="modern-input history-new-folder-input" placeholder="Folder name…" maxlength="60" aria-label="New folder name" />'
      : '<button type="button" class="history-folder-chip history-folder-add" id="btn-history-add-folder" title="Create collection folder">+ Folder</button>'}
  </div>`;

  const bulkBarMarkup = selectedIds.size
    ? `<div class="history-bulk-bar" role="region" aria-label="Bulk history actions">
        <span class="history-bulk-count">${selectedIds.size} selected</span>
        <div class="history-bulk-actions">
          <select id="history-bulk-folder-select" class="profile-quality-select history-filter-select" aria-label="Move selected to folder"><option value="">Move to folder…</option><option value="__none__">No folder</option>${folders.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('')}</select>
          <button type="button" class="btn-pill-action" id="btn-history-select-page">Select page</button>
          <button type="button" class="btn-pill-action" id="btn-history-clear-selection">Clear selection</button>
          <button type="button" class="btn-pill-action" id="btn-history-bulk-redownload">${icon('download')}Re-download</button>
          <button type="button" class="btn-pill-action danger-text" id="btn-history-bulk-delete">${icon('trash-2')}Delete selected (${selectedIds.size})</button>
        </div>
      </div>`
    : '';

  return `<div class="view-heading"><div><h1>History</h1><p>${state.history.length} completed downloads · ${escapeHtml(historySyncSubtitle())}</p></div><div class="queue-header-actions">${state.historySyncEnabled ? `<button type="button" class="btn-pill-action" id="btn-history-sync-now" ${state.historySyncBusy ? 'disabled' : ''}>${icon(state.historySyncBusy ? 'loader-circle' : 'rotate-cw')}${state.historySyncBusy ? 'Syncing…' : 'Sync'}</button>` : ''}${clearControlMarkup}</div></div>
    <section class="history-workspace" aria-label="Download history">
      ${statsMarkup}
      ${foldersBarMarkup}
      <div class="history-toolbar">
        <label class="search-field history-search-field">${icon('search')}<input id="history-search" type="search" aria-label="Search download history" placeholder="Search title, creator, site, or filename" value="${escapeHtml(state.historyQuery)}"></label>
        <div class="history-toolbar-controls">
          <div class="history-filter-pills" role="group" aria-label="Filter history by type">
            <button type="button" class="filter-chip ${typeFilter === 'all' ? 'active' : ''}" data-history-type-filter="all" aria-pressed="${typeFilter === 'all'}">All</button>
            <button type="button" class="filter-chip ${typeFilter === 'video' ? 'active' : ''}" data-history-type-filter="video" aria-pressed="${typeFilter === 'video'}">Videos</button>
            <button type="button" class="filter-chip ${typeFilter === 'image' ? 'active' : ''}" data-history-type-filter="image" aria-pressed="${typeFilter === 'image'}">Photos</button>
          </div>
          <select id="history-date-filter" class="profile-quality-select history-filter-select" aria-label="Filter history by date">
            <option value="all" ${dateFilter === 'all' ? 'selected' : ''}>All time</option>
            <option value="today" ${dateFilter === 'today' ? 'selected' : ''}>Today</option>
            <option value="7d" ${dateFilter === '7d' ? 'selected' : ''}>Last 7 days</option>
            <option value="30d" ${dateFilter === '30d' ? 'selected' : ''}>Last 30 days</option>
          </select>
          <select id="history-site-filter" class="profile-quality-select history-filter-select" aria-label="Filter history by site">
            <option value="all" ${siteFilter === 'all' ? 'selected' : ''}>All sites</option>
            ${sites.map(domain => `<option value="${escapeHtml(domain)}" ${siteFilter === domain ? 'selected' : ''}>${escapeHtml(domain)}</option>`).join('')}
          </select>
          <select id="history-sort-select" class="profile-quality-select history-sort-select" aria-label="Sort download history">
            <option value="newest" ${sortBy === 'newest' ? 'selected' : ''}>Newest</option>
            <option value="oldest" ${sortBy === 'oldest' ? 'selected' : ''}>Oldest</option>
            <option value="largest" ${sortBy === 'largest' ? 'selected' : ''}>Largest</option>
            <option value="creator" ${sortBy === 'creator' ? 'selected' : ''}>Creator</option>
            <option value="title" ${sortBy === 'title' ? 'selected' : ''}>Title A–Z</option>
          </select>
          <button type="button" class="btn-pill-action" id="btn-history-view-mode" aria-pressed="${viewMode === 'grid'}" title="Toggle list or grid view">${viewMode === 'grid' ? 'List view' : 'Grid view'}</button>
        </div>
        <div class="history-io-actions">
          <button type="button" class="btn-pill-action" id="btn-history-export-json" ${records.length ? '' : 'disabled'}>Export JSON</button>
          <button type="button" class="btn-pill-action" id="btn-history-export-csv" ${records.length ? '' : 'disabled'}>Export CSV</button>
          <button type="button" class="btn-pill-action" id="btn-history-import-json">Import JSON</button>
          <input type="file" id="history-import-input" accept=".json,application/json" hidden />
        </div>
      </div>
      ${bulkBarMarkup}
      <div class="history-records${viewMode === 'grid' ? ' is-grid' : ''}">${visible.map(record => {
        const isSelected = selectedIds.has(record.id);
        const domain = extractHistoryDomain(record);
        return `<article class="history-record${isSelected ? ' is-selected' : ''}" data-history-id="${escapeHtml(record.id)}">
        <input type="checkbox" class="history-select-checkbox" data-history-select="${escapeHtml(record.id)}" aria-label="Select ${escapeHtml(record.title || record.fileName || 'download')}" ${isSelected ? 'checked' : ''} />
        ${state.showThumbnails ? `<div class="history-thumbnail" data-history-preview="${escapeHtml(record.id)}" role="button" tabindex="0" title="Preview thumbnail" aria-label="Preview thumbnail">${thumbnailHtml({...record, id: 'history:' + record.id, url: record.pageUrl || record.url}, 'history-thumbnail-img')}</div>` : ''}
        <div class="history-record-details"><div class="history-record-heading"><div class="history-record-title" title="${escapeHtml(record.title || record.fileName)}">${escapeHtml(record.title || record.fileName || 'Video')}</div><span class="history-saved">${icon('check-check')}Saved</span></div>
        <div class="history-record-meta">${record.creator ? `<button type="button" class="history-creator-btn" data-history-creator="${escapeHtml(record.creator)}" title="Filter by ${escapeHtml(record.creator)}">${escapeHtml(record.creator)}</button>` : ''}${record.folder ? `<span class="history-folder-badge">${icon('folder')}${escapeHtml(record.folder)}</span>` : ''}${domain ? `<span>${escapeHtml(domain)}</span>` : ''}<time>${escapeHtml(formatHistoryDate(record.completedAt))}</time>${record.quality ? `<span>${escapeHtml(record.quality)}${/^\d+$/.test(String(record.quality)) ? 'p' : ''}</span>` : ''}${record.format ? `<span>${escapeHtml(String(record.format).toUpperCase())}</span>` : ''}${record.bytes > 0 ? `<span>${formatBytes(record.bytes)}</span>` : ''}</div>
        <div class="history-record-actions"><button type="button" class="btn-pill-action" data-history-action="show" data-id="${escapeHtml(record.id)}">${icon('folder')}Show file</button>${record.pageUrl ? `<button type="button" class="btn-pill-action" data-history-action="source" data-id="${escapeHtml(record.id)}">${icon('arrow-up-right')}Source</button>` : ''}${record.pageUrl || record.url ? `<button type="button" class="btn-pill-action" data-history-action="copy" data-id="${escapeHtml(record.id)}">${icon('copy')}Copy URL</button>` : ''}${record.url ? `<button type="button" class="btn-pill-action" data-history-action="redownload" data-id="${escapeHtml(record.id)}">${icon('download')}Re-download</button>` : ''}<select class="profile-quality-select history-folder-select" data-history-folder-assign="${escapeHtml(record.id)}" aria-label="Folder for ${escapeHtml(record.title || record.fileName || 'download')}"><option value="" ${!record.folder ? 'selected' : ''}>No folder</option>${folders.map(name => `<option value="${escapeHtml(name)}" ${record.folder === name ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}</select><details class="history-file-details"><summary>File details</summary><p>${escapeHtml(record.fileName || 'File name unavailable')}</p></details><button type="button" class="btn-icon-btn history-remove" data-action="delete-history" data-id="${escapeHtml(record.id)}" title="Remove from history" aria-label="Remove from history">${icon('trash-2')}</button></div></div>
      </article>`;
      }).join('') || emptyMarkup}</div>
      ${records.length > HISTORY_PAGE_SIZE ? `<nav class="history-pagination" aria-label="History pages"><button type="button" class="btn-pill-action" id="history-prev" ${state.historyPage === 0 ? 'disabled' : ''}>${icon('chevron-left')}Previous</button><span>${state.historyPage * HISTORY_PAGE_SIZE + 1}–${Math.min((state.historyPage + 1) * HISTORY_PAGE_SIZE, records.length)} of ${records.length}</span><button type="button" class="btn-pill-action" id="history-next" ${state.historyPage + 1 >= pageCount ? 'disabled' : ''}>Next${icon('chevron-right')}</button></nav>` : ''}
      ${renderLightbox(lightboxRecord)}
    </section>`;
}
