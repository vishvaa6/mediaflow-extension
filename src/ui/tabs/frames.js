import {icon} from '../icons.js';
import {isStoryImageFormat} from '../../sites/registry.js';
import {isAnyImageFormat} from '../../offscreen/image-converter.js';
import {SUPPORTED_FRAME_RATES, planFrameTimestamps} from '../../offscreen/frame-extractor.js';
import {state, currentVideoThumbnail, thumbnailHtml} from '../state.js';
import {escapeHtml, formatBytes, formatDuration, normalizeFormat} from '../format.js';

const isImageFmt = fmt => isStoryImageFormat(fmt) || isAnyImageFormat(fmt);

function qualityScore(video) {
  const raw = Array.isArray(video?.quality) ? video.quality[0] : video?.quality;
  const text = String(raw || '').trim().toLowerCase();
  if (text === '4k' || text === 'uhd') return 2160;
  if (text === '2k' || text === 'qhd') return 1440;
  if (text === 'fhd') return 1080;
  if (text === 'hd') return 720;
  const match = text.match(/\d+/);
  return match ? Number(match[0]) : -1;
}

export function getFrameCandidateVideos(videos = state.detectedVideos) {
  return (Array.isArray(videos) ? videos : [])
    .map((video, idx) => {
      const fmt = normalizeFormat(video?.format, video?.videoUrl);
      return {video, idx, fmt, isDirect: Boolean(video?.videoUrl) && !isImageFmt(fmt)};
    })
    .filter(item => item.video?.videoUrl && !isImageFmt(item.fmt))
    .sort((a, b) => {
      const qDiff = qualityScore(b.video) - qualityScore(a.video);
      if (qDiff !== 0) return qDiff;
      const mp4Diff = (b.fmt === 'mp4' ? 1 : 0) - (a.fmt === 'mp4' ? 1 : 0);
      if (mp4Diff !== 0) return mp4Diff;
      const bytesDiff = (Number(b.video?.totalBytes) || 0) - (Number(a.video?.totalBytes) || 0);
      if (bytesDiff !== 0) return bytesDiff;
      return a.idx - b.idx;
    });
}

export function getSelectedFrameVideo(videos = state.detectedVideos) {
  const candidates = getFrameCandidateVideos(videos);
  if (!candidates.length) return null;
  if (state.framesVideoIndex != null) {
    const preferredIdx = Number(state.framesVideoIndex);
    if (Number.isInteger(preferredIdx)) {
      const match = candidates.find(item => item.idx === preferredIdx);
      if (match) return match;
    }
  }
  return candidates[0];
}

export function activeFramesTask(tasks = state.tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  return (
    list.find(task => task?.kind === 'frames' && (task.status === 'downloading' || task.status === 'retrying')) ||
    list.find(task => task?.kind === 'frames' && task.status === 'error') ||
    null
  );
}

export function framesProgressSnapshot({tasks = state.tasks, selected = getSelectedFrameVideo()} = {}) {
  const task = activeFramesTask(tasks);
  const local = state.framesProgress || {};
  if (task && (task.status === 'downloading' || task.status === 'retrying')) {
    const percent = Math.max(0, Math.min(100, Math.round(Number(task.progress) || 0)));
    const done = Math.max(0, Math.round(Number(task.finishNum) || 0));
    const total = Math.max(0, Math.round(Number(task.targetSegment) || 0));
    const phase = task.phase || 'extracting';
    const statusText = phase === 'loading'
      ? 'Loading video…'
      : phase === 'saving'
        ? 'Saving frames…'
        : 'Extracting frames…';
    return {
      percent,
      done,
      total,
      phase,
      statusText,
      stateClass: 'is-extracting',
      indeterminate: phase === 'loading' && percent === 0,
      taskId: task.id
    };
  }
  if (state.framesBusy) {
    const percent = Math.max(0, Math.min(100, Math.round(Number(local.percent) || 0)));
    const done = Math.max(0, Math.round(Number(local.done) || 0));
    const total = Math.max(0, Math.round(Number(local.total) || 0));
    const phase = local.phase || 'loading';
    const statusText = phase === 'loading'
      ? 'Loading video…'
      : phase === 'saving'
        ? 'Saving frames…'
        : 'Extracting frames…';
    return {
      percent,
      done,
      total,
      phase,
      statusText,
      stateClass: 'is-extracting',
      indeterminate: phase === 'loading' && percent === 0,
      taskId: local.taskId || ''
    };
  }
  if (task && task.status === 'error') {
    return {
      percent: Math.max(0, Math.min(100, Math.round(Number(task.progress) || 0))),
      done: Math.max(0, Math.round(Number(task.finishNum) || 0)),
      total: Math.max(0, Math.round(Number(task.targetSegment) || 0)),
      phase: 'error',
      statusText: task.error || state.framesStatus || 'Frame extraction failed',
      stateClass: 'is-error',
      indeterminate: false,
      taskId: task.id
    };
  }
  if (local.phase === 'error') {
    return {
      percent: 0,
      done: 0,
      total: 0,
      phase: 'error',
      statusText: state.framesStatus || 'Frame extraction failed',
      stateClass: 'is-error',
      indeterminate: false,
      taskId: ''
    };
  }
  if (local.phase === 'done') {
    const count = Math.max(0, Math.round(Number(local.done || local.total) || 0));
    return {
      percent: 100,
      done: count,
      total: count,
      phase: 'done',
      statusText: state.framesStatus || (count ? `Saved ${count} frame${count === 1 ? '' : 's'}` : 'Extraction complete'),
      stateClass: 'is-done',
      indeterminate: false,
      taskId: ''
    };
  }
  return {
    percent: 0,
    done: 0,
    total: 0,
    phase: 'idle',
    statusText: 'Ready to extract frames',
    stateClass: 'is-idle',
    indeterminate: false,
    taskId: ''
  };
}

function detectCodecHint(url = '') {
  const u = String(url || '').toLowerCase();
  if (/(?:^|[/_.-])av1(?:[/_.-]|$)/i.test(u)) return 'AV1';
  if (/(?:^|[/_.-])(?:h265|hevc)(?:[/_.-]|$)/i.test(u)) return 'HEVC';
  if (/(?:^|[/_.-])vp9(?:[/_.-]|$)/i.test(u)) return 'VP9';
  if (/(?:^|[/_.-])(?:h264|avc)(?:[/_.-]|$)/i.test(u)) return 'H.264';
  return '';
}

function formatVideoOptionLabel({video, fmt}) {
  const rawQual = Array.isArray(video.quality) ? video.quality[0] : video.quality;
  const rawText = rawQual && rawQual !== 'Auto' ? String(rawQual).trim() : 'Auto';
  const qualDisplay = /^\d+$/.test(rawText) && Number(rawText) >= 100 ? `${rawText}p` : rawText;
  const codec = detectCodecHint(video.videoUrl);
  const fmtPart = codec ? `${fmt.toUpperCase()} · ${codec}` : fmt.toUpperCase();
  const sizePart = video.totalBytes > 0 ? ` · ${formatBytes(video.totalBytes)}` : '';
  return `${qualDisplay} (${fmtPart})${sizePart}`;
}

function estimatePlannedFrames() {
  const duration = Number(state.framesVideoMeta?.duration) || 0;
  if (!(duration > 0)) return 0;
  const mode = ['fps', 'current', 'interval', 'count', 'range'].includes(state.framesMode) ? state.framesMode : 'interval';
  const useRange = mode === 'range' || mode === 'fps';
  return planFrameTimestamps({
    duration,
    mode,
    intervalSec: Math.max(0.1, Number(state.framesIntervalSec) || 2),
    frameCount: Math.max(1, Math.min(300, Math.round(Number(state.framesCount) || 10))),
    fps: Math.max(0.5, Math.min(60, Number(state.framesFps) || 24)),
    startSec: useRange ? Math.max(0, Number(state.framesStartSec) || 0) : 0,
    endSec: useRange ? Math.max(0, Number(state.framesEndSec) || 0) : 0
  }).length;
}

export function renderFramesTab() {
  const candidates = getFrameCandidateVideos(state.detectedVideos);
  const selected = getSelectedFrameVideo(state.detectedVideos);
  const prog = framesProgressSnapshot({tasks: state.tasks, selected});
  const framesMode = ['fps', 'current', 'interval', 'count', 'range'].includes(state.framesMode) ? state.framesMode : 'interval';
  const framesFormat = ['png', 'jpg', 'webp'].includes(state.framesFormat) ? state.framesFormat : 'png';
  const framesFps = SUPPORTED_FRAME_RATES.includes(Number(state.framesFps)) ? Number(state.framesFps) : 24;
  const zipChecked = state.framesZip !== false;
  const isBusy = state.framesBusy || prog.stateClass === 'is-extracting';
  const canExtract = Boolean(selected) && !isBusy;
  const meta = state.framesVideoMeta || null;
  const durationText = meta?.duration > 0 ? formatDuration(meta.duration) : '';
  const currentTimeText = Number.isFinite(meta?.currentTime) && meta.currentTime > 0 ? formatDuration(meta.currentTime) : '';
  const estimatedCount = estimatePlannedFrames();

  const countsText = prog.total > 0
    ? `${prog.done}/${prog.total} frame${prog.total === 1 ? '' : 's'}`
    : (estimatedCount > 0 && prog.phase === 'idle' ? `~${estimatedCount} frame${estimatedCount === 1 ? '' : 's'}` : '');

  const videoTitle = selected
    ? (state.customFilename || selected.video.title || state.activePageTitle || 'Detected video')
    : '';
  const thumbSource = selected
    ? {
        id: 'frames:' + selected.idx,
        url: selected.video.pageUrl || state.activePageUrl,
        title: videoTitle,
        thumbnail: selected.video.thumbnail || currentVideoThumbnail().thumbnail,
        thumbnails: selected.video.thumbnails || currentVideoThumbnail().thumbnails
      }
    : null;

  return `
    <div class="view-heading">
      <div>
        <h1>Extract Frames</h1>
        <p>Capture still images from the detected video on your active tab.</p>
      </div>
      <button type="button" class="btn-pill-action" id="btn-refresh-detection">${icon('rotate-cw')}Refresh detection</button>
    </div>

    ${selected ? `
      <section class="card-section frames-video-card" aria-label="Detected video for frame extraction">
        <div class="frames-video-summary">
          ${state.showThumbnails && thumbSource ? `<div class="frames-video-thumb">${thumbnailHtml(thumbSource, 'frames-video-thumb-img')}</div>` : ''}
          <div class="frames-video-copy">
            <div class="frames-video-title" title="${escapeHtml(videoTitle)}">${escapeHtml(videoTitle)}</div>
            <div class="frames-video-meta">
              <span class="format-badge">${escapeHtml(selected.fmt.toUpperCase())}</span>
              ${selected.video.totalBytes > 0 ? `<span class="size-badge">${escapeHtml(formatBytes(selected.video.totalBytes))}</span>` : ''}
              ${durationText ? `<span class="size-badge">${icon('clock')} ${escapeHtml(durationText)}</span>` : ''}
              ${framesMode === 'current' && currentTimeText ? `<span class="size-badge">@ ${escapeHtml(currentTimeText)}</span>` : ''}
            </div>
            ${candidates.length > 1 ? `
              <label class="frames-source-select-row">
                <span>Source</span>
                <select id="frames-video-select" class="profile-quality-select" aria-label="Select detected video source" ${isBusy ? 'disabled' : ''}>
                  ${candidates.map(item => `<option value="${item.idx}" ${item.idx === selected.idx ? 'selected' : ''}>${escapeHtml(formatVideoOptionLabel(item))}</option>`).join('')}
                </select>
              </label>
            ` : ''}
          </div>
        </div>

        <div class="frames-progress-section ${prog.stateClass}${prog.indeterminate ? ' is-indeterminate' : ''}" data-role="frames-progress-section">
          <div class="frames-progress-header">
            <span class="frames-progress-label" data-role="frames-progress-label" role="status">${escapeHtml(prog.statusText)}</span>
            <div class="frames-progress-nums">
              <span class="frames-progress-counts" data-role="frames-progress-counts"${countsText ? '' : ' hidden'}>${escapeHtml(countsText)}</span>
              <span class="frames-progress-percent" data-role="frames-progress-percent">${prog.percent}%</span>
            </div>
          </div>
          <div class="frames-progress-bar-bg" data-role="frames-progress-track" role="progressbar" aria-label="Detected video frame extraction progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${prog.percent}">
            <div class="frames-progress-bar-fill" data-role="frames-progress-bar" style="width: ${prog.percent}%;"></div>
          </div>
        </div>
      </section>

      <section class="frames-panel" id="frames-extractor-panel" aria-label="Frame extraction settings">
        <div class="frames-grid">
          <label class="profile-quality-label frames-field"><span>Mode</span>
            <select id="frames-mode-select" class="profile-quality-select" aria-label="Frame extraction mode" ${isBusy ? 'disabled' : ''}>
              <option value="fps" ${framesMode === 'fps' ? 'selected' : ''}>Full video (FPS)</option>
              <option value="current" ${framesMode === 'current' ? 'selected' : ''}>Current frame</option>
              <option value="interval" ${framesMode === 'interval' ? 'selected' : ''}>Every N sec</option>
              <option value="count" ${framesMode === 'count' ? 'selected' : ''}>Fixed count</option>
              <option value="range" ${framesMode === 'range' ? 'selected' : ''}>Time range</option>
            </select>
          </label>
          <label class="profile-quality-label frames-field"><span>Format</span>
            <select id="frames-format-select" class="profile-quality-select" aria-label="Frame image format" ${isBusy ? 'disabled' : ''}>
              <option value="png" ${framesFormat === 'png' ? 'selected' : ''}>PNG</option>
              <option value="jpg" ${framesFormat === 'jpg' ? 'selected' : ''}>JPG</option>
              <option value="webp" ${framesFormat === 'webp' ? 'selected' : ''}>WebP</option>
            </select>
          </label>
          ${framesMode === 'fps' ? `<label class="profile-quality-label frames-field"><span>FPS</span>
            <select id="frames-fps-select" class="profile-quality-select" aria-label="Frames per second" ${isBusy ? 'disabled' : ''}>
              ${SUPPORTED_FRAME_RATES.map(rate => `<option value="${rate}" ${framesFps === rate ? 'selected' : ''}>${rate} fps</option>`).join('')}
            </select>
          </label>` : ''}
          ${framesMode === 'interval' || framesMode === 'range' ? `<label class="profile-quality-label frames-field"><span>Every (sec)</span><input type="number" id="frames-interval-input" class="modern-input" min="0.25" max="3600" step="0.25" value="${escapeHtml(String(state.framesIntervalSec ?? 2))}" aria-label="Interval in seconds" ${isBusy ? 'disabled' : ''}></label>` : ''}
          ${framesMode === 'count' ? `<label class="profile-quality-label frames-field"><span>Frames</span><input type="number" id="frames-count-input" class="modern-input" min="1" max="300" step="1" value="${escapeHtml(String(state.framesCount ?? 10))}" aria-label="Number of frames" ${isBusy ? 'disabled' : ''}></label>` : ''}
          ${framesMode === 'range' || framesMode === 'fps' ? `<label class="profile-quality-label frames-field"><span>Start (sec)</span><input type="number" id="frames-start-input" class="modern-input" min="0" step="0.5" value="${escapeHtml(String(state.framesStartSec ?? 0))}" aria-label="Start time in seconds" ${isBusy ? 'disabled' : ''}></label><label class="profile-quality-label frames-field"><span>End (0 = full)</span><input type="number" id="frames-end-input" class="modern-input" min="0" step="0.5" value="${escapeHtml(String(state.framesEndSec ?? 0))}" placeholder="Full" aria-label="End time in seconds, 0 for full video" ${isBusy ? 'disabled' : ''}></label>` : ''}
        </div>
        <div class="frames-actions-row">
          <label class="frames-zip-label"><input type="checkbox" id="frames-zip-toggle" ${zipChecked ? 'checked' : ''} ${isBusy ? 'disabled' : ''}><span>Save as ZIP archive</span></label>
          <button type="button" class="btn-download-action" id="btn-extract-frames" data-video-index="${selected.idx}" ${canExtract ? '' : 'disabled'}>${icon(isBusy ? 'loader-circle' : 'image')}${isBusy ? 'Extracting…' : 'Extract frames'}</button>
        </div>
        <p class="frames-save-hint">${icon('folder')} Saves to <strong>Downloads${state.downloadSubdir ? '/' + escapeHtml(String(state.downloadSubdir).replace(/^\/+|\/+$/g, '')) : ''}</strong></p>
        <p class="frames-status" data-role="frames-status" role="status" ${state.framesStatus ? '' : 'hidden'}>${escapeHtml(state.framesStatus || '')}</p>
      </section>
    ` : `
      <div class="card-section">
        <div class="empty-state-box">
          <div class="empty-state-icon">${icon('image')}</div>
          <div class="empty-state-text">
            No video detected on the active tab yet. Start playback on an MP4, WebM, or HLS video, then click Refresh detection.
          </div>
          <div class="empty-state-actions">
            <button type="button" class="btn-pill-action" id="btn-frames-empty-refresh" data-refresh-detection>${icon('rotate-cw')} Refresh detection</button>
          </div>
        </div>
      </div>
    `}
  `;
}
