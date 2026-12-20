import {icon} from '../../../../assets/js/icons.js';
import {rangeHint} from '../../../../assets/js/profile-selection.js';
import {batchProgress} from '../../../../assets/js/batch-progress.js';
import {
  state,
  profileVideoDownloaded,
  currentProfileSelection,
  profileSelectionView,
  profileSelectionNote,
  profileSelectionModeLabel,
  thumbnailHtml,
  downloadedLabel
} from '../state.js';
import {escapeHtml} from '../format.js';
import {outputFormatControl} from './queue.js';

export const PROFILE_PAGE_SIZE = 60;

export function filterProfileVideos(videos = state.profileVideos, query = state.profileSearchQuery, {hideDownloaded = state.profileHideDownloaded, mediaFilter = state.profileMediaFilter} = {}) {
  const normalized = String(query || '').trim().toLocaleLowerCase();
  const normalizedMedia = mediaFilter === 'video' || mediaFilter === 'image' ? mediaFilter : 'all';
  return videos.filter(video => {
    if (hideDownloaded && profileVideoDownloaded(video)) return false;
    if (normalizedMedia === 'image' && video.kind !== 'image' && video.kind !== 'carousel') return false;
    if (normalizedMedia === 'video' && (video.kind === 'image' || video.kind === 'carousel')) return false;
    if (normalized && !String(video.title || '').toLocaleLowerCase().includes(normalized)) return false;
    return true;
  });
}

function parseDurationSeconds(value) {
  const parts = String(value || '').trim().split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  return parts.reduce((acc, part) => acc * 60 + part, 0);
}

function parseViewsCount(value) {
  const raw = String(value || '').trim().replace(/,/g, '').toUpperCase();
  const match = raw.match(/([\d.]+)\s*([KMB])?/);
  if (!match) return 0;
  const num = Number(match[1]) || 0;
  const mult = match[2] === 'B' ? 1e9 : match[2] === 'M' ? 1e6 : match[2] === 'K' ? 1e3 : 1;
  return num * mult;
}

function sortProfileVideos(videos, sortBy = state.profileSort) {
  if (!sortBy || sortBy === 'default') return videos;
  const copy = [...videos];
  if (sortBy === 'duration') return copy.sort((a, b) => parseDurationSeconds(b.duration) - parseDurationSeconds(a.duration));
  if (sortBy === 'views') return copy.sort((a, b) => parseViewsCount(b.views) - parseViewsCount(a.views));
  if (sortBy === 'title') return copy.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
  return copy;
}

const PLATFORM_LABELS = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  threads: 'Threads',
  tiktok: 'TikTok',
  reddit: 'Reddit',
  bsky: 'Bluesky',
  pinterest: 'Pinterest',
  linkedin: 'LinkedIn',
  x: 'X'
};

function renderCardBadges(video) {
  const badges = [];
  if (video.platform) {
    const key = String(video.platform).toLowerCase();
    badges.push(`<span class="profile-platform-badge">${escapeHtml(PLATFORM_LABELS[key] || video.platform)}</span>`);
  }
  if (video.kind === 'carousel') {
    const count = Number(video.mediaCount) || 0;
    badges.push(`<span class="profile-slide-badge">${count > 1 ? `${escapeHtml(String(count))} slides` : 'Carousel'}</span>`);
  } else if (video.kind === 'image') {
    badges.push('<span class="profile-slide-badge">Photos</span>');
  }
  return badges.length ? `<span class="profile-card-badges">${badges.join('')}</span>` : '';
}

function renderProfileVideoCard(video) {
  const selected = state.selectedIds.has(video.id);
  const caption = video.title || 'Untitled video';
  return `<div class="profile-video-card ${selected ? 'selected' : ''}" data-video-id="${escapeHtml(video.id)}">
    <input type="checkbox" class="profile-video-checkbox" aria-label="Select ${escapeHtml(caption)}" data-video-id="${escapeHtml(video.id)}" ${selected ? 'checked' : ''} ${state.isBatchEnqueuing || profileVideoDownloaded(video) ? 'disabled' : ''}>
    ${state.showThumbnails ? `<div class="profile-thumb-wrapper">${thumbnailHtml(video, 'profile-thumb-img')}${video.duration ? `<span class="profile-duration-badge">${escapeHtml(video.duration)}</span>` : ''}</div>` : ''}
    <div class="profile-video-details"><div class="profile-video-title" title="${escapeHtml(caption)}">${escapeHtml(caption)}</div>
      <div class="profile-video-footer">${downloadedLabel(video.url)}${renderCardBadges(video)}<span class="profile-range-boundary" hidden></span>${video.views ? `<span class="profile-video-views">${icon('eye')}${escapeHtml(video.views)}</span>` : ''}</div>
    </div>
  </div>`;
}

export function renderProfileTab() {
  const selectedCount = state.selectedIds.size;
  const totalCount = state.profileVideos.length;
  if (!totalCount) state.profileDetailsCollapsed = false;
  const newCount = state.profileVideos.filter(video => !profileVideoDownloaded(video)).length;
  const query = state.profileSearchQuery.trim().toLocaleLowerCase();
  const mediaFilter = state.profileMediaFilter === 'video' || state.profileMediaFilter === 'image' ? state.profileMediaFilter : 'all';
  const matches = sortProfileVideos(filterProfileVideos(state.profileVideos, query, {mediaFilter}), state.profileSort);
  const pageCount = Math.max(1, Math.ceil(matches.length / PROFILE_PAGE_SIZE));
  state.profileGridPage = Math.min(state.profileGridPage, pageCount - 1);
  const visibleVideos = matches.slice(state.profileGridPage * PROFILE_PAGE_SIZE, (state.profileGridPage + 1) * PROFILE_PAGE_SIZE);
  const sourceOpen = state.profileSourceOpen || !totalCount || !!state.profileScanError;
  const selection = currentProfileSelection();
  const selectionViewData = profileSelectionView();
  const rangeActive = selection?.mode === 'range';
  const pickingRange = rangeActive && !selection.end;
  const modeLabel = profileSelectionModeLabel(selection, selectionViewData);
  const progressPercent = totalCount ? Math.round((totalCount - newCount) / totalCount * 100) : 0;
  const batchSummary = state.profileBatch ? batchProgress(state.profileBatch, state.tasks, state.history) : null;
  const batchTotal = Number(state.profileBatch?.total) || 0;
  const batchCompleted = batchSummary ? Number(batchSummary.counts.completed) || 0 : 0;
  const batchPercent = batchTotal > 0 ? Math.max(0, Math.min(100, Math.round(batchCompleted / batchTotal * 100))) : 0;

  return `<section class="profile-workspace" aria-label="Creator video library">
    <div class="profile-library-details ${state.profileDetailsCollapsed ? 'is-collapsed' : ''}" id="profile-library-details" aria-hidden="${state.profileDetailsCollapsed}" ${state.profileDetailsCollapsed ? 'inert' : ''}>
    <div class="profile-library-details-content">
    <details class="profile-source-panel" id="profile-source-details" ${sourceOpen ? 'open' : ''}>
      <summary class="profile-source-summary" id="profile-source-summary">
        <span class="profile-creator">
          <span class="profile-avatar-circle">${state.showThumbnails && state.profileAvatar ? `<img src="${escapeHtml(state.profileAvatar)}" class="profile-avatar-img" alt="" referrerpolicy="no-referrer" data-avatar-fallback>` : icon('user')}</span>
          <span class="profile-info"><span class="profile-name-text">${escapeHtml(state.profileName || 'Creator library')}</span>
          <span class="profile-stats-text">${totalCount ? `${totalCount} videos · ${newCount} new · ${totalCount - newCount} downloaded` : 'Add a creator profile to load videos'}</span></span>
        </span>
        <span class="profile-source-meta"><span class="profile-source-affordance">Source ${icon('chevron-down')}</span></span>
      </summary>
      <div class="profile-source-content">
        <span class="profile-scan-status" role="status">${state.isScanningProfile ? 'Scanning…' : state.profilePagesScanned ? state.profilePagesScanned + ' pages scanned' : 'Choose a creator profile'}</span>
        <div class="profile-search-row">
          <input type="url" class="profile-search-input" id="profile-url-input" value="${escapeHtml(state.profileInputUrl || state.profileUrl || '')}" aria-label="Creator profile URL" placeholder="Paste a creator profile URL">
          <button type="button" class="btn-fetch-profile" id="btn-fetch-profile-videos" ${state.isScanningProfile || state.isBatchEnqueuing || state.isClearingProfile ? 'disabled' : ''}>${icon(state.isScanningProfile ? 'loader-circle' : 'search')}${state.isScanningProfile ? 'Scanning…' : 'Fetch videos'}</button>
          <button type="button" class="btn-pill-action" id="btn-clear-profile-results" ${state.isClearingProfile || !(totalCount || state.isScanningProfile || state.profileName || state.profileScanError) ? 'disabled' : ''}>${state.isClearingProfile ? 'Clearing…' : 'Clear results'}</button>
        </div>
        ${state.profileScanError ? `<p class="profile-scan-error" role="alert">${escapeHtml(state.profileScanError)} — Videos found so far are retained.</p>` : '<p class="profile-source-help">All linked pages are scanned. Completed downloads are excluded from new selections.</p>'}
        ${state.recentCreators.length ? `
          <div class="recent-creators-row" aria-label="Recent creators">
            <span class="recent-creators-label">Recent:</span>
            ${state.recentCreators.map(creator => `<button type="button" class="recent-creator-chip" data-recent-creator-url="${escapeHtml(creator.url)}" title="${escapeHtml(creator.url)}">${escapeHtml(creator.name)}${creator.count ? ` <span>${creator.count}</span>` : ''}</button>`).join('')}
          </div>
        ` : ''}
      </div>
    </details>
    ${state.isScanningProfile ? '<div class="profile-notice" role="status"><span>Loading videos from linked pages…</span><button type="button" class="btn-text-sm" id="btn-stop-profile-scan">Stop scan</button></div>' : ''}
    ${state.batchProgress ? `<div class="profile-batch-panel ${state.profileBatchStatus === 'error' ? 'notice-error' : ''}"><div class="profile-notice" role="status"><span data-role="batch-progress" title="${escapeHtml(state.batchProgress)}">${escapeHtml(state.batchProgress)}</span></div><div class="profile-batch-actions"><button type="button" class="btn-pill-action" id="btn-pause-profile-batch" hidden>Pause batch</button><button type="button" class="btn-pill-action" id="btn-retry-profile-batch" hidden>Retry failed</button><button type="button" class="btn-pill-action" id="btn-profile-open-queue">${icon('download')}View queue</button></div><div class="profile-batch-progress" role="progressbar" aria-label="Batch download progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${batchPercent}" style="--batch-progress:${batchPercent}%"><span></span></div></div>` : ''}
    ${totalCount ? `
      <div class="library-overview" aria-label="Library download progress">
        <div class="library-overview-copy"><span class="library-eyebrow">YOUR COLLECTION</span><strong>Download progress</strong><span>Based on videos found in this library</span></div>
        <div class="library-overview-stats"><div><strong data-role="library-downloaded">${totalCount - newCount}</strong><span>Downloaded</span></div><div><strong data-role="library-remaining">${newCount}</strong><span>To download</span></div></div>
        <div class="library-progress" data-role="library-progress" role="progressbar" aria-label="Library videos downloaded" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progressPercent}" style="--library-progress:${progressPercent}%"><span></span></div>
      </div>` : ''}
    </div></div>
    ${totalCount ? `
      <div class="profile-selection-toolbar" aria-label="Video selection tools">
        <div class="profile-selection-actions"><button type="button" class="btn-pill-action profile-details-toggle" id="btn-show-library-details" aria-controls="profile-library-details" aria-expanded="false" ${state.profileDetailsCollapsed ? '' : 'hidden'}>Details</button><button type="button" class="btn-pill-action" id="btn-profile-select-all" title="Select all videos not downloaded yet" ${!newCount || state.isBatchEnqueuing ? 'disabled' : ''}>${icon('check-check')}All new</button><button type="button" class="btn-pill-action" id="btn-profile-range" aria-pressed="${pickingRange}" title="${pickingRange ? 'Exit range selection' : 'Select a range between two videos'}" ${state.isBatchEnqueuing ? 'disabled' : ''}>${pickingRange ? `${icon('x')}Cancel range` : `${icon('list-video')}Pick range`}</button><button type="button" class="btn-pill-action" id="btn-profile-clear-selection" title="Clear current selection" ${selectedCount === 0 || state.isBatchEnqueuing ? 'disabled' : ''}>${icon('x')}Clear</button><span class="profile-mode-pill">${escapeHtml(modeLabel)}</span></div>
        <div class="profile-download-options"><label class="profile-quality-label"><span>Quality</span><select class="profile-quality-select" id="profile-quality-select" aria-label="Download quality">${[['best', 'Best available'], ['2160', '2160p (4K)'], ['1440', '1440p (2K)'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p'], ['240', '240p']].map(([value, label]) => `<option value="${value}" ${state.profileQuality === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>${outputFormatControl('profile-output-format')}</div>
      </div>
      <div class="profile-range-banner" ${rangeActive ? '' : 'hidden'}>${icon('info')}<p class="profile-range-hint" data-role="profile-range-hint" role="status">${escapeHtml(rangeHint(selection, selectionViewData))}</p><button type="button" class="btn-text-sm" id="btn-profile-cancel-range">Cancel</button></div>
      <div class="profile-results-heading">
        <div class="profile-results-filters">
          <label class="search-field profile-filter">${icon('search')}<input type="search" id="profile-filter-input" value="${escapeHtml(state.profileSearchQuery)}" aria-label="Search loaded profile videos" placeholder="Search loaded videos"></label>
          <div class="profile-media-filter-pills" role="group" aria-label="Filter library by media type">
            <button type="button" class="filter-chip ${mediaFilter === 'all' ? 'active' : ''}" data-profile-media-filter="all" aria-pressed="${mediaFilter === 'all'}">All</button>
            <button type="button" class="filter-chip ${mediaFilter === 'video' ? 'active' : ''}" data-profile-media-filter="video" aria-pressed="${mediaFilter === 'video'}">Videos</button>
            <button type="button" class="filter-chip ${mediaFilter === 'image' ? 'active' : ''}" data-profile-media-filter="image" aria-pressed="${mediaFilter === 'image'}">Photos</button>
          </div>
          <button type="button" class="filter-chip ${state.profileHideDownloaded ? 'active' : ''}" id="btn-profile-hide-downloaded" aria-pressed="${state.profileHideDownloaded}" title="Hide already downloaded videos">New only</button>
          <select id="profile-sort-select" class="profile-quality-select profile-sort-select" aria-label="Sort loaded profile videos">
            <option value="default" ${state.profileSort === 'default' ? 'selected' : ''}>Order: Default</option>
            <option value="duration" ${state.profileSort === 'duration' ? 'selected' : ''}>Longest</option>
            <option value="views" ${state.profileSort === 'views' ? 'selected' : ''}>Most viewed</option>
            <option value="title" ${state.profileSort === 'title' ? 'selected' : ''}>Title A–Z</option>
          </select>
        </div>
        <nav class="profile-grid-pagination" aria-label="Profile video pages"><button type="button" class="btn-page" id="profile-grid-prev" aria-label="Previous videos" title="Previous videos" ${state.profileGridPage === 0 ? 'disabled' : ''}>${icon('chevron-left')}</button><span>${matches.length ? 'Showing ' + (state.profileGridPage * PROFILE_PAGE_SIZE + 1) + '–' + Math.min((state.profileGridPage + 1) * PROFILE_PAGE_SIZE, matches.length) + ' of ' + matches.length : 'No matches'}</span><button type="button" class="btn-page" id="profile-grid-next" aria-label="Next videos" title="Next videos" ${state.profileGridPage + 1 >= pageCount ? 'disabled' : ''}>${icon('chevron-right')}</button></nav></div>
      <div class="profile-video-grid ${state.showThumbnails ? '' : 'thumbnails-hidden'}" aria-label="Loaded profile videos" tabindex="0">
        ${visibleVideos.map(renderProfileVideoCard).join('') || '<div class="profile-filter-empty">' + icon('search') + '<strong>No matching videos</strong><span>Try another title. Your library selection is unchanged.</span></div>'}
      </div>
    ` : `<div class="profile-empty-state"><div class="profile-empty-icon">${icon('list-video')}</div><h2>${state.isScanningProfile ? 'Loading your library' : 'Your creator library'}</h2><p>${state.isScanningProfile ? 'Videos will appear here as pages are scanned.' : 'Paste a creator profile above and fetch its videos to start selecting.'}</p></div>`}
    <footer class="profile-download-bar">
      <div class="profile-selection-summary"><strong data-role="profile-selection-count">${selectedCount} / ${totalCount} selected</strong><span data-role="profile-selection-note" title="${query ? 'Search hides videos without changing your selection.' : ''}">${escapeHtml(profileSelectionNote())}</span></div>
      <div class="profile-download-actions"><button type="button" class="btn-cancel-batch" id="btn-cancel-profile-batch" title="Cancel this batch and its pending downloads" hidden>Cancel batch</button>${totalCount ? `<button type="button" class="btn-batch-download" id="btn-batch-download" ${!selectedCount || state.isBatchEnqueuing || state.isScanningProfile ? 'disabled' : ''}>${icon('download')} Download (${selectedCount})</button>` : ''}</div>
    </footer>
  </section>`;
}
