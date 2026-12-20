import {icon} from '../../../../assets/js/icons.js';
import {isXPage} from '../../../../assets/js/x-media.js';
import {isMissavPage} from '../../../../assets/js/missav-media.js';
import {isViewportManagedSite, isStoryImageFormat, socialPlatform, socialPlatformLabel, socialPost} from '../../../../assets/js/social-media.js';
import {IMAGE_FORMATS, isAnyImageFormat} from '../../../../assets/js/image-converter.js';
import {SUPPORTED_FRAME_RATES} from '../../../../assets/js/frame-extractor.js';
import {
  state,
  queuePageSize,
  filterQueueTasks,
  visibleQueueTasks,
  currentVideoThumbnail,
  thumbnailHtml,
  downloadedLabel
} from '../state.js';
import {
  t,
  formatBytes,
  cleanFileName,
  escapeHtml,
  normalizeFormat,
  isSourceRefreshError,
  hasOpenablePageUrl,
  getTaskSourceUrl,
  getSourceDomain,
  taskStatusLabel,
  taskProgressNumsHtml,
  summarizeQueueMetrics,
  queueTotalsBarHtml
} from '../format.js';

const VIDEO_FORMAT_OPTIONS = [
  ['mp4', 'MP4 (fast)'],
  ['source', 'Original format'],
  ['ts', 'MPEG-TS (.ts)'],
  ['webm', 'WebM (.webm)'],
  ['audio', 'Audio only']
];

const IMAGE_FORMAT_LABELS = {
  original: 'Original',
  jpg: 'JPG',
  png: 'PNG',
  webp: 'WebP',
  avif: 'AVIF',
  bmp: 'BMP'
};

const isImageFmt = fmt => isStoryImageFormat(fmt) || isAnyImageFormat(fmt);

function outputFormatHint(format) {
  if (format === 'mp4') return 'Compatible HLS converts during download without losing quality. WebM and unsupported codecs keep their original format.';
  if (format === 'ts') return 'Saves the raw MPEG-TS stream without remuxing to MP4.';
  if (format === 'webm') return 'Prefers a native WebM stream when available.';
  if (format === 'audio') return 'Downloads an audio-only stream when available.';
  return 'Save the original format without conversion.';
}

export function outputFormatControl(id, label = 'Save as') {
  return `<label class="profile-quality-label output-format-control" for="${id}"><span>${label}</span><select id="${id}" class="profile-quality-select" data-output-format aria-label="${label}" title="Choose the preferred container or audio-only output format.">${VIDEO_FORMAT_OPTIONS.map(([value, text]) => `<option value="${value}" ${state.outputFormat === value ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`;
}

function renderFramesExtractorPanel() {
  const framesMode = ['fps', 'current', 'interval', 'count', 'range'].includes(state.framesMode) ? state.framesMode : 'interval';
  const framesFormat = ['png', 'jpg', 'webp'].includes(state.framesFormat) ? state.framesFormat : 'png';
  const framesFps = SUPPORTED_FRAME_RATES.includes(Number(state.framesFps)) ? Number(state.framesFps) : 24;
  const panelOpen = Boolean(state.framesPanelOpen);
  const zipChecked = state.framesZip !== false;
  return `<div class="frames-toggle-row">
    <button type="button" class="btn-pill-action frames-toggle-btn" id="btn-toggle-frames-panel" aria-expanded="${panelOpen}" aria-controls="frames-extractor-panel">${icon('image')}Extract frames</button>
  </div>
  <div class="frames-panel" id="frames-extractor-panel" ${panelOpen ? '' : 'hidden'}>
    <div class="frames-grid">
      <label class="profile-quality-label frames-field"><span>Mode</span>
        <select id="frames-mode-select" class="profile-quality-select" aria-label="Frame extraction mode">
          <option value="fps" ${framesMode === 'fps' ? 'selected' : ''}>Full video (FPS)</option>
          <option value="current" ${framesMode === 'current' ? 'selected' : ''}>Current frame</option>
          <option value="interval" ${framesMode === 'interval' ? 'selected' : ''}>Every N sec</option>
          <option value="count" ${framesMode === 'count' ? 'selected' : ''}>Fixed count</option>
          <option value="range" ${framesMode === 'range' ? 'selected' : ''}>Time range</option>
        </select>
      </label>
      <label class="profile-quality-label frames-field"><span>Format</span>
        <select id="frames-format-select" class="profile-quality-select" aria-label="Frame image format">
          <option value="png" ${framesFormat === 'png' ? 'selected' : ''}>PNG</option>
          <option value="jpg" ${framesFormat === 'jpg' ? 'selected' : ''}>JPG</option>
          <option value="webp" ${framesFormat === 'webp' ? 'selected' : ''}>WebP</option>
        </select>
      </label>
      ${framesMode === 'fps' ? `<label class="profile-quality-label frames-field"><span>FPS</span>
        <select id="frames-fps-select" class="profile-quality-select" aria-label="Frames per second">
          ${SUPPORTED_FRAME_RATES.map(rate => `<option value="${rate}" ${framesFps === rate ? 'selected' : ''}>${rate} fps</option>`).join('')}
        </select>
      </label>` : ''}
      ${framesMode === 'interval' || framesMode === 'range' ? `<label class="profile-quality-label frames-field"><span>Every (sec)</span><input type="number" id="frames-interval-input" class="modern-input" min="0.25" max="3600" step="0.25" value="${escapeHtml(String(state.framesIntervalSec ?? 2))}" aria-label="Interval in seconds"></label>` : ''}
      ${framesMode === 'count' ? `<label class="profile-quality-label frames-field"><span>Frames</span><input type="number" id="frames-count-input" class="modern-input" min="1" max="300" step="1" value="${escapeHtml(String(state.framesCount ?? 10))}" aria-label="Number of frames"></label>` : ''}
      ${framesMode === 'range' || framesMode === 'fps' ? `<label class="profile-quality-label frames-field"><span>Start (sec)</span><input type="number" id="frames-start-input" class="modern-input" min="0" step="0.5" value="${escapeHtml(String(state.framesStartSec ?? 0))}" aria-label="Start time in seconds"></label><label class="profile-quality-label frames-field"><span>End (0 = full)</span><input type="number" id="frames-end-input" class="modern-input" min="0" step="0.5" value="${escapeHtml(String(state.framesEndSec ?? 0))}" placeholder="Full" aria-label="End time in seconds, 0 for full video"></label>` : ''}
    </div>
    <div class="frames-actions-row">
      <label class="frames-zip-label"><input type="checkbox" id="frames-zip-toggle" ${zipChecked ? 'checked' : ''}><span>Save as ZIP archive</span></label>
      <button type="button" class="btn-download-action" id="btn-extract-frames" ${state.framesBusy ? 'disabled' : ''}>${icon(state.framesBusy ? 'loader-circle' : 'image')}${state.framesBusy ? 'Extracting…' : 'Extract frames'}</button>
    </div>
    <p class="frames-status" data-role="frames-status" role="status" ${state.framesStatus ? '' : 'hidden'}>${escapeHtml(state.framesStatus || '')}</p>
  </div>`;
}

export function queueLimitControl() {
  return `<label class="profile-quality-label" for="queue-limit"><span>Download limit</span><select id="queue-limit" class="profile-quality-select" data-queue-limit aria-label="Download limit" title="Simultaneous downloads. 0 holds the queue; lower limits use less RAM.">${Array.from({length: 13}, (_, n) => `<option value="${n}" ${state.maxConcurrentTasks === n ? 'selected' : ''}>${n === 0 ? '0 — Hold' : n}</option>`).join('')}</select></label>`;
}

export function renderTaskCard(task, fallbackSpeed = 0) {
  const isDownloading = task.status === 'downloading';
  const isRetrying = task.status === 'retrying';
  const isActive = isDownloading || isRetrying;
  const isPaused = task.status === 'paused';
  const isError = task.status === 'error';
  const canOpenSource = isError && isSourceRefreshError(task) && hasOpenablePageUrl(task);
  const sourceUrl = getTaskSourceUrl(task);
  const sourceDomain = getSourceDomain(sourceUrl);
  const progress = Math.max(0, Math.min(100, Math.round(task.progress || 0)));
  const removeLabel = isActive ? 'Cancel download' : 'Remove from queue';
  const taskIsImage = isStoryImageFormat(task.outputExtension || task.format);
  const formatLabel = (
    task.outputReady
      ? task.outputExtension || task.format
      : taskIsImage
        ? (String(task.format || '').toLowerCase() === 'jpeg' ? 'jpg' : task.format)
        : task.outputFormat === 'mp4'
          ? 'MP4 preferred'
          : task.format === 'pending'
            ? 'Source'
            : task.format || 'Source'
  ).toUpperCase();

  return `
    <div class="task-card-modern status-${escapeHtml(task.status)}" data-task-id="${escapeHtml(task.id)}"${sourceUrl ? ` data-source-url="${escapeHtml(sourceUrl)}" data-source-domain="${escapeHtml(sourceDomain)}" tabindex="0"` : ''}>
      <div class="task-row-top">
        <div class="task-title-group">
          <span class="task-title"${sourceUrl ? '' : ` title="${escapeHtml(task.fileName)}"`}>${escapeHtml(cleanFileName(task.fileName, false) || 'video')}</span>
          ${sourceUrl && sourceDomain ? `<button type="button" class="task-source-chip" data-action="open-source" data-id="${escapeHtml(task.id)}" aria-label="Visit source page on ${escapeHtml(sourceDomain)}">${icon('arrow-up-right')}<span>${escapeHtml(sourceDomain)}</span></button>` : ''}
        </div>
        <span class="task-status-pill ${escapeHtml(task.status)}" data-role="status">
          ${escapeHtml(taskStatusLabel(task))}
        </span>
      </div>

      <div class="task-meta-row">
        <div class="task-progress-nums" data-role="nums">
          ${taskProgressNumsHtml(task, {fallbackSpeed})}
        </div>
        <span class="task-output-format">${escapeHtml(formatLabel)}</span>
        <div class="task-actions">
          ${(isActive || task.status === 'queued') && task.kind !== 'frames' ? `
            <button type="button" class="btn-icon-btn" data-action="pause" data-id="${escapeHtml(task.id)}" title="Pause download" aria-label="Pause download">${icon('pause')}</button>
            ${task.status === 'queued' && task.nextRetryAt > Date.now() ? `<button type="button" class="btn-icon-btn" data-action="retry" data-id="${escapeHtml(task.id)}" title="Retry now" aria-label="Retry now">${icon('rotate-cw')}</button>` : ''}
          ` : isPaused ? `
            <button type="button" class="btn-icon-btn" data-action="resume" data-id="${escapeHtml(task.id)}" title="Resume download" aria-label="Resume download">${icon('play')}</button>
          ` : isError ? `
            <button type="button" class="btn-icon-btn" data-action="retry" data-id="${escapeHtml(task.id)}" title="Retry download" aria-label="Retry download" style="color:var(--primary);">${icon('rotate-cw')}</button>
          ` : ''}
          <button type="button" class="btn-icon-btn" data-action="delete" data-id="${escapeHtml(task.id)}" title="${removeLabel}" aria-label="${removeLabel}">${icon('x')}</button>
        </div>
      </div>

      ${isError ? `
        <div class="task-error" role="alert">
          <span class="task-error-message">
            ${icon('triangle-alert')}
            <span>${escapeHtml(task.error || 'Download interrupted or connection dropped')}</span>
          </span>
          <div class="task-error-actions">
            ${canOpenSource ? `
              <button type="button" class="btn-error-primary" data-action="open-source" data-id="${escapeHtml(task.id)}">
                ${icon('arrow-up-right')} Open source page
              </button>
              <button type="button" class="btn-pill-action btn-error-secondary" data-action="retry" data-id="${escapeHtml(task.id)}">
                ${icon('rotate-cw')} Retry
              </button>
            ` : `
              <button type="button" class="btn-error-primary" data-action="retry" data-id="${escapeHtml(task.id)}">
                ${icon('rotate-cw')} Retry
              </button>
            `}
          </div>
        </div>
      ` : ''}
      ${isRetrying && task.retryError ? `<div class="task-recovery-note task-retry-note" role="status">${icon('rotate-cw')}<span>${escapeHtml(task.retryError)}</span></div>` : ''}
      ${task.nextRetryAt > Date.now() ? `<div class="task-recovery-note" role="status">${icon('rotate-cw')}Connection or server issue. Retry ${task.retryCount} is scheduled; cached progress is retained.</div>` : ''}
      ${task.fallbackReason ? `<div class="task-recovery-note">${icon('info')}${escapeHtml(task.fallbackReason)}</div>` : ''}

      <div class="task-progress-bar-bg" role="progressbar" aria-label="Download progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}">
        <div class="task-progress-bar-fill" data-role="bar" style="width: ${progress}%;"></div>
      </div>
    </div>
  `;
}

const FORMAT_GROUP_ORDER = Object.freeze(['mp4', 'm3u8', 'webm', 'ts', 'jpg', 'png', 'webp', 'avif', 'gif', 'bmp']);
const FORMAT_GROUP_LABELS = Object.freeze({
  mp4: 'MP4',
  m3u8: 'HLS (M3U8)',
  webm: 'WebM',
  ts: 'MPEG-TS',
  jpg: 'JPG',
  png: 'PNG',
  webp: 'WebP',
  avif: 'AVIF',
  gif: 'GIF',
  bmp: 'BMP'
});

function resolutionSortScore(video) {
  const raw = Array.isArray(video?.quality) ? video.quality[0] : video?.quality;
  const text = String(raw || '').trim().toLowerCase();
  if (text === '4k' || text === 'uhd') return 2160;
  if (text === '2k' || text === 'qhd') return 1440;
  if (text === 'fhd') return 1080;
  if (text === 'hd') return 720;
  const match = text.match(/\d+/);
  return match ? Number(match[0]) : -1;
}

export function groupDetectedByFormat(videos = []) {
  const byFormat = new Map();
  (Array.isArray(videos) ? videos : []).forEach((video, idx) => {
    const fmt = normalizeFormat(video?.format, video?.videoUrl);
    let bucket = byFormat.get(fmt);
    if (!bucket) {
      bucket = {format: fmt, label: FORMAT_GROUP_LABELS[fmt] || fmt.toUpperCase(), items: []};
      byFormat.set(fmt, bucket);
    }
    bucket.items.push({video, idx, fmt});
  });
  const formatRank = fmt => {
    const pos = FORMAT_GROUP_ORDER.indexOf(fmt);
    return pos === -1 ? FORMAT_GROUP_ORDER.length : pos;
  };
  const groups = [...byFormat.values()].sort(
    (a, b) => formatRank(a.format) - formatRank(b.format) || a.format.localeCompare(b.format)
  );
  for (const group of groups) {
    group.items.sort((a, b) => {
      const scoreDiff = resolutionSortScore(b.video) - resolutionSortScore(a.video);
      if (scoreDiff !== 0) return scoreDiff;
      const bytesDiff = (Number(b.video?.totalBytes) || 0) - (Number(a.video?.totalBytes) || 0);
      if (bytesDiff !== 0) return bytesDiff;
      return a.idx - b.idx;
    });
  }
  return groups;
}

function groupDetectedVideos(videos) {
  const groups = [];
  const byPage = new Map();
  videos.forEach((video, idx) => {
    const key = video.pageUrl || state.activePageUrl || `__item_${idx}`;
    let group = byPage.get(key);
    if (!group) {
      group = {pageUrl: video.pageUrl || state.activePageUrl, site: video.site, title: video.title, items: []};
      byPage.set(key, group);
      groups.push(group);
    }
    group.items.push({video, idx});
  });
  return groups;
}

function formatDetectedOptionLabel(video) {
  const fmtDisplay = normalizeFormat(video.format, video.videoUrl);
  const isImage = isStoryImageFormat(fmtDisplay);
  const rawQual = Array.isArray(video.quality) ? video.quality[0] : video.quality;
  const qualDisplay = rawQual && rawQual !== 'Auto' ? rawQual : (isImage ? 'Photo' : 'Auto');
  const sizePart = video.totalBytes > 0 ? ` · ${formatBytes(video.totalBytes)}` : '';
  return `${qualDisplay} (${fmtDisplay.toUpperCase()})${sizePart}`;
}

function renderDetectedView(queuedUrls, {isTabSurface = false} = {}) {
  const socialSite = socialPlatform(state.activePageUrl);
  const socialLabel = socialSite ? socialPlatformLabel(socialSite) : '';
  const isStoryPage = Boolean(socialSite && socialPost(state.activePageUrl)?.kind === 'story');
  const sectionTitle = isXPage(state.activePageUrl)
    ? 'Visible X videos'
    : isMissavPage(state.activePageUrl)
      ? 'Visible MissAV videos'
      : socialLabel
        ? (isStoryPage ? `Visible ${socialLabel} stories` : `Visible ${socialLabel} videos`)
        : (isTabSurface ? 'Detected Media' : 'Detected video');
  const groups = groupDetectedVideos(state.detectedVideos);
  const useGroupedGrid = groups.length > 1 || (state.detectedVideos.length > 0 && isViewportManagedSite(state.detectedVideos[0]?.site));
  const downloadableGroups = groups.filter(group => group.items.some(({video}) => !queuedUrls.has(video.videoUrl)));
  const hasVideoItem = state.detectedVideos.some(video => !isImageFmt(normalizeFormat(video.format, video.videoUrl)));

  return `
    ${isTabSurface ? `
      <div class="detected-pane-header">
        <h2>Detected Media</h2>
        <button type="button" class="btn-icon-btn" data-refresh-detection title="Refresh detection" aria-label="Refresh detection">${icon('rotate-cw')}</button>
      </div>
    ` : ''}
    ${isXPage(state.activePageUrl) && !state.detectedVideos.length ? '<p class="profile-scan-status">Scroll a video into view on X. Visible videos are detected automatically.</p>' : ''}
    ${isMissavPage(state.activePageUrl) && !state.detectedVideos.length ? '<p class="profile-scan-status">Visible MissAV videos are detected automatically. Scroll a video card or the player into view.</p>' : ''}
    ${socialLabel && !state.detectedVideos.length ? `<p class="profile-scan-status">Scroll a video into view on ${escapeHtml(socialLabel)}. Visible videos are detected automatically.</p>` : ''}
    ${state.detectionStatus ? `<p class="profile-scan-status" role="status">${escapeHtml(state.detectionStatus)}</p>` : ''}
    ${state.detectionError ? `<p class="profile-scan-status" role="status">${escapeHtml(state.detectionError)}</p>` : ''}
    ${state.detectedVideos.length ? `
      <div class="video-detected-box">
        <div class="section-header-row">
          <div class="section-title">${icon('video')} ${escapeHtml(sectionTitle)}</div>
          <div class="detected-header-right">
            <span class="section-caption">${useGroupedGrid ? `${groups.length} ${groups.length === 1 ? 'item' : 'items'}` : `${state.detectedVideos.length} quality options`}</span>
            ${useGroupedGrid && downloadableGroups.length > 1 ? `<button type="button" class="btn-pill-action btn-download-all-detected" id="btn-download-all-detected">${icon('download')} Download all (${downloadableGroups.length})</button>` : ''}
          </div>
        </div>
        ${useGroupedGrid ? `
          <div class="download-format-options">${outputFormatControl('download-output-format')}<p class="download-format-hint">${escapeHtml(outputFormatHint(state.outputFormat))}</p></div>
          <div class="detected-media-grid">
            ${groups.map(group => {
              const firstAvailable = group.items.find(({video}) => !queuedUrls.has(video.videoUrl)) || group.items[0];
              const primary = firstAvailable.video;
              const isAlreadyQueued = queuedUrls.has(primary.videoUrl);
              const fmtDisplay = normalizeFormat(primary.format, primary.videoUrl);
              const isImage = isImageFmt(fmtDisplay);
              const itemTitle = group.title || primary.title || (isImage ? 'Photo Story' : 'Video');
              const selectedImageFmt = primary.imageOutputFormat || state.imageOutputFormat || 'original';
              return `
                <article class="detected-item-card" data-video-page="${escapeHtml(group.pageUrl)}" ${primary.site === 'x' ? `data-x-video-page="${escapeHtml(group.pageUrl)}"` : ''}>
                  ${state.showThumbnails ? `<div class="detected-item-thumb-wrap">${thumbnailHtml({...primary, id: 'det:' + firstAvailable.idx, url: group.pageUrl}, 'detected-item-thumb')}<span class="detected-kind-badge">${isImage ? 'Photo' : escapeHtml(fmtDisplay.toUpperCase())}</span></div>` : ''}
                  <div class="detected-item-body">
                    <div class="detected-item-title-row">
                      <span class="detected-item-title" title="${escapeHtml(itemTitle)}">${escapeHtml(itemTitle)}</span>
                      ${downloadedLabel(group.pageUrl, primary.videoUrl)}
                    </div>
                    <div class="detected-item-controls">
                      ${group.items.length > 1 ? `
                        <select class="profile-quality-select detected-item-select" aria-label="Select quality for ${escapeHtml(itemTitle)}">
                          ${group.items.map(({video, idx}) => `<option value="${idx}" ${idx === firstAvailable.idx ? 'selected' : ''}>${escapeHtml(formatDetectedOptionLabel(video))}</option>`).join('')}
                        </select>
                      ` : `<span class="quality-badge">${escapeHtml(formatDetectedOptionLabel(primary))}</span>`}
                      ${isImage ? `<select class="profile-quality-select detected-item-image-format" data-image-format-select="${firstAvailable.idx}" aria-label="Image format for ${escapeHtml(itemTitle)}">${IMAGE_FORMATS.map(value => `<option value="${value}" ${selectedImageFmt === value ? 'selected' : ''}>${IMAGE_FORMAT_LABELS[value] || value.toUpperCase()}</option>`).join('')}</select>` : ''}
                      <button type="button" class="btn-download-action" data-download-index="${firstAvailable.idx}" ${isAlreadyQueued ? 'disabled' : ''}>
                        ${isAlreadyQueued ? icon('check') + ' In Queue' : icon('download') + ' ' + t('popupActionDownload')}
                      </button>
                    </div>
                  </div>
                </article>
              `;
            }).join('')}
          </div>
          ${hasVideoItem ? renderFramesExtractorPanel() : ''}
        ` : `
        <div class="detected-media-summary">
        ${state.showThumbnails ? `<div class="current-video-thumbnail">${thumbnailHtml(currentVideoThumbnail(), 'current-thumbnail-img')}</div>` : ''}
        <div class="detected-media-copy">${downloadedLabel(state.detectedVideos[0]?.pageUrl || state.activePageUrl, state.detectedVideos[0]?.videoUrl)}
        <div class="video-detected-title" title="${escapeHtml(state.customFilename || state.activePageTitle)}">
          ${escapeHtml(state.customFilename || state.activePageTitle || 'Video detected')}
        </div>
        </div></div>
        <label class="video-detected-filename-row"><span>File name</span>
          <input type="text" class="filename-input" id="filename-editor-input"
                 value="${escapeHtml(state.customFilename)}" placeholder="${t('popupFilenamePlaceholder')}" />
        </label>
        <div class="download-format-options">${outputFormatControl('download-output-format')}<p class="download-format-hint">${escapeHtml(outputFormatHint(state.outputFormat))}</p></div>
        <div class="qualities-list">
          ${groupDetectedByFormat(state.detectedVideos).map(group => `
            <section class="quality-format-group" data-format-group="${escapeHtml(group.format)}" aria-label="${escapeHtml(group.label)} qualities">
              <div class="quality-format-heading">
                <span class="quality-format-title">${escapeHtml(group.label)}</span>
                <span class="quality-format-count">${group.items.length} ${group.items.length === 1 ? 'option' : 'options'}</span>
              </div>
              <div class="quality-format-rows">
                ${group.items.map(({video, idx, fmt: fmtDisplay}) => {
                  const isAlreadyQueued = queuedUrls.has(video.videoUrl);
                  const isImage = isImageFmt(fmtDisplay);
                  const rawQual = Array.isArray(video.quality) ? video.quality[0] : video.quality;
                  const rawText = rawQual && rawQual !== 'Auto' ? String(rawQual).trim() : (isImage ? 'Photo' : 'Auto');
                  const qualDisplay = /^\d+$/.test(rawText) && Number(rawText) >= 100 ? `${rawText}p` : rawText;
                  const badgeText = fmtDisplay.toUpperCase();
                  const actionFormat = isImage
                    ? fmtDisplay.toUpperCase()
                    : (state.outputFormat === 'mp4' ? (fmtDisplay === 'webm' ? 'WebM' : 'MP4') : state.outputFormat === 'ts' ? 'TS' : state.outputFormat === 'webm' ? 'WebM' : state.outputFormat === 'audio' ? 'Audio' : '');
                  return `
                    <div class="quality-row">
                      <div class="quality-info">
                        <span class="quality-badge">${escapeHtml(qualDisplay)}</span>
                        <span class="format-badge">${escapeHtml(badgeText)}</span>
                        ${video.totalBytes > 0 ? `<span class="size-badge">${escapeHtml(formatBytes(video.totalBytes))}</span>` : ''}
                      </div>
                      <button type="button" class="btn-download-action" data-download-index="${idx}" ${isAlreadyQueued ? 'disabled' : ''}>
                        ${isAlreadyQueued ? icon('check') + ' In Queue' : icon('download') + ' ' + t('popupActionDownload') + (actionFormat ? ' ' + actionFormat : '')}
                      </button>
                    </div>
                  `;
                }).join('')}
              </div>
            </section>
          `).join('')}
        </div>
        ${hasVideoItem ? renderFramesExtractorPanel() : ''}
        `}
      </div>
    ` : `
      <div class="card-section">
        <div class="empty-state-box">
          <div class="empty-state-icon">${icon('video')}</div>
          <div class="empty-state-text">
            Start video playback, then refresh detection. HTML5 MP4/WebM, HLS and supported embedded players can be detected. DRM-protected streams are not supported.
          </div>
        </div>
      </div>
    `}
  `;
}

export function renderVideoQueueTab() {
  const isTabSurface = typeof document !== 'undefined' && document.documentElement?.dataset?.surface === 'tab';
  const activeCount = state.tasks.filter(task => task.status === 'downloading' || task.status === 'retrying').length;
  const queuedCount = state.tasks.filter(task => task.status === 'queued').length;
  const pausedCount = state.tasks.filter(task => task.status === 'paused').length;
  const erroredCount = state.tasks.filter(task => task.status === 'error').length;
  const filteredTasks = filterQueueTasks(state.tasks);
  const visibleTasks = visibleQueueTasks(state.tasks);
  const start = state.queuePage * queuePageSize;
  const queuedUrls = new Set(state.tasks.filter(task => task.status !== 'error').map(task => task.url));
  const metrics = summarizeQueueMetrics(state.tasks);
  const totalsHtml = queueTotalsBarHtml(metrics);

  const queueTitleText = isTabSurface ? 'Download Queue' : t('queueTitle');

  const queueSectionHtml = `
    <!-- Download Queue Section -->
    <section class="card-section queue-section" data-pane="queue" aria-label="Download queue">
      <div class="section-header-row">
        <div class="section-title">
          ${icon('list-video')}
          <span>${escapeHtml(queueTitleText)}</span>
          <span class="queue-summary">${activeCount} active · ${queuedCount} waiting${erroredCount ? ' · ' + erroredCount + ' need attention' : ''}</span>
        </div>
        <div class="queue-header-actions">
          ${queueLimitControl()}
          ${queuedCount > 0 ? `<button type="button" class="btn-text-sm" id="btn-clear-queued">${t('queueActionClearQueued')}</button>` : ''}
          ${erroredCount > 0 ? `<button type="button" class="btn-text-sm" id="btn-clear-errors" style="color:var(--accent-rose);font-weight:600;">Clear ${erroredCount} Errors</button>` : ''}
        </div>
      </div>

      ${state.tasks.length ? `
        <div class="queue-totals-bar" data-role="queue-totals"${totalsHtml ? '' : ' hidden'}>${totalsHtml}</div>
        <div class="queue-command-bar" role="toolbar" aria-label="Queue filters and bulk actions">
          <div class="queue-filter-pills">
            <button type="button" class="filter-chip ${state.queueFilter === 'all' ? 'active' : ''}" data-queue-filter="all" aria-pressed="${state.queueFilter === 'all'}">All <span>${state.tasks.length}</span></button>
            <button type="button" class="filter-chip ${state.queueFilter === 'active' ? 'active' : ''}" data-queue-filter="active" aria-pressed="${state.queueFilter === 'active'}">Active <span>${activeCount + queuedCount}</span></button>
            ${pausedCount > 0 || state.queueFilter === 'paused' ? `<button type="button" class="filter-chip ${state.queueFilter === 'paused' ? 'active' : ''}" data-queue-filter="paused" aria-pressed="${state.queueFilter === 'paused'}">Paused <span>${pausedCount}</span></button>` : ''}
            ${erroredCount > 0 || state.queueFilter === 'error' ? `<button type="button" class="filter-chip ${state.queueFilter === 'error' ? 'active' : ''}" data-queue-filter="error" aria-pressed="${state.queueFilter === 'error'}">Errors <span>${erroredCount}</span></button>` : ''}
          </div>
          <div class="queue-bulk-actions">
            ${activeCount + queuedCount > 0 ? `<button type="button" class="btn-pill-action" id="btn-pause-all-queue" title="Pause all active and queued downloads">${icon('pause')} Pause all</button>` : ''}
            ${pausedCount > 0 ? `<button type="button" class="btn-pill-action" id="btn-resume-all-queue" title="Resume all paused downloads">${icon('play')} Resume all</button>` : ''}
            ${erroredCount > 0 ? `<button type="button" class="btn-pill-action" id="btn-retry-all-errors" title="Retry all failed downloads">${icon('rotate-cw')} Retry all</button>` : ''}
          </div>
        </div>
        ${filteredTasks.length > queuePageSize ? `<nav class="queue-pagination" aria-label="Download queue pages"><button type="button" class="btn-page" id="queue-prev" aria-label="Previous downloads" title="Previous downloads" ${state.queuePage === 0 ? 'disabled' : ''}>${icon('chevron-left')}</button><span>Showing ${start + 1}–${Math.min(start + queuePageSize, filteredTasks.length)} of ${filteredTasks.length}</span><button type="button" class="btn-page" id="queue-next" aria-label="Next downloads" title="Next downloads" ${start + queuePageSize >= filteredTasks.length ? 'disabled' : ''}>${icon('chevron-right')}</button></nav>` : ''}
        <div class="queue-items-list">
          ${visibleTasks.map(task => renderTaskCard(task, metrics.avgActiveSpeed)).join('') || `<div class="queue-filter-empty"><span>No downloads match this filter.</span><button type="button" class="btn-pill-action" data-queue-filter="all">Show all</button></div>`}
        </div>
      ` : `
        <div class="queue-empty">
          <div class="queue-empty-icon">${icon('list-video')}</div>
          <div class="queue-empty-copy">
            <strong>No downloads in queue</strong>
            <span>Pick a video from your current tab or batch-select videos in your creator library to start downloading.</span>
          </div>
          <div class="empty-state-actions">
            <button type="button" class="btn-pill-action" id="btn-queue-empty-detected" data-empty-action="detected">${icon('video')} Detected videos</button>
            <button type="button" class="btn-pill-action" id="btn-queue-empty-library" data-empty-action="profile">${icon('user')} Open library</button>
            ${isTabSurface && state.history.length ? '<button type="button" class="btn-pill-action history-shortcut" id="btn-view-history">View download history (' + state.history.length + ')</button>' : ''}
          </div>
        </div>
      `}
      ${isTabSurface && state.tasks.length && state.history.length ? '<button type="button" class="btn-pill-action history-shortcut" id="btn-view-history">View download history (' + state.history.length + ')</button>' : ''}
    </section>
  `;

  return `
    <!-- Current Video Detection -->
    <div class="view-heading"><div><h1>Downloads</h1><p>${state.downloadView === 'detected' ? 'Choose a video from your current tab.' : 'Keep track of your downloads.'}</p></div>${state.downloadView === 'detected' ? `<button type="button" class="btn-pill-action" id="btn-refresh-detection">${icon('rotate-cw')}Refresh detection</button>` : ''}</div>
    <nav class="download-switcher" aria-label="Download views">
      <button type="button" data-download-view="detected" aria-pressed="${state.downloadView === 'detected'}">${icon('video')} Detected videos <span>${state.detectedVideos.length}</span></button>
      <button type="button" data-download-view="queue" aria-pressed="${state.downloadView === 'queue'}">${icon('list-video')} Download queue <span data-role="queue-count">${state.tasks.length}</span></button>
    </nav>
    <div class="downloads-workspace"${isTabSurface ? ` data-active-view="${escapeHtml(state.downloadView)}"` : ''}>
    ${isTabSurface
      ? `<aside class="detected-pane" data-pane="detected" aria-label="Detected media">${renderDetectedView(queuedUrls, {isTabSurface: true})}</aside>${queueSectionHtml}`
      : `${state.downloadView === 'detected' ? renderDetectedView(queuedUrls) : ''}${state.downloadView === 'queue' ? queueSectionHtml : ''}`}
    </div>

    ${!isTabSurface && state.downloadView === 'queue' && state.history.length ? '<button type="button" class="btn-pill-action history-shortcut" id="btn-view-history">View download history (' + state.history.length + ')</button>' : ''}
  `;
}
