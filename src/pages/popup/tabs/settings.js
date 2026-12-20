import {icon} from '../../../../assets/js/icons.js';
import {FILE_ORG_PRESET_TEMPLATES, FILE_ORG_TOKENS, previewOrganizedPath} from '../../../../assets/js/file-organizer.js';
import {IMAGE_FORMATS} from '../../../../assets/js/image-converter.js';
import {state} from '../state.js';
import {t, escapeHtml} from '../format.js';

const VIDEO_OUTPUT_OPTIONS = [
  {value: 'mp4', label: 'MP4 preferred'},
  {value: 'source', label: 'Original format'},
  {value: 'ts', label: 'MPEG-TS (.ts)'},
  {value: 'webm', label: 'WebM (.webm)'},
  {value: 'audio', label: 'Audio only'}
];

const IMAGE_FORMAT_LABELS = {
  original: 'Original',
  jpg: 'JPG',
  png: 'PNG',
  webp: 'WebP',
  avif: 'AVIF',
  bmp: 'BMP'
};

const FILE_ORG_PRESET_OPTIONS = [
  {value: 'creator', label: 'Creator / Title'},
  {value: 'platform-creator', label: 'Platform / Creator / Title'},
  {value: 'platform-creator-type', label: 'Platform / Creator / Type / Title'},
  {value: 'date-creator', label: 'Date / Creator / Title'},
  {value: 'flat', label: 'Flat (Title only)'},
  {value: 'custom', label: 'Custom template'}
];

const SYNC_INTERVAL_OPTIONS = [
  {value: 1, label: 'Every 1 min'},
  {value: 5, label: 'Every 5 min'},
  {value: 15, label: 'Every 15 min'},
  {value: 30, label: 'Every 30 min'},
  {value: 60, label: 'Every 1 hour'}
];

function syncIntervalLabel(minutes) {
  const n = Number(minutes);
  const match = SYNC_INTERVAL_OPTIONS.find(option => option.value === n);
  return match ? match.label : 'Every 5 min';
}

function syncBackendLabel(backend) {
  if (backend === 'firebase') return 'Firebase';
  if (backend === 'http') return 'Sync server';
  return '';
}

function formatSyncTime(value) {
  try {
    return new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'}).format(new Date(value));
  } catch {
    return 'recently';
  }
}

function renderSyncStatus() {
  if (state.historySyncMessage) {
    const statusClass = state.historySyncMessageStatus === 'ok'
      ? ' is-ok'
      : state.historySyncMessageStatus === 'error'
        ? ' is-error'
        : '';
    return `<div class="setting-sync-status${statusClass}" role="status">${escapeHtml(state.historySyncMessage)}</div>`;
  }
  const syncState = state.historySyncState;
  if (syncState?.lastError) {
    return `<div class="setting-sync-status is-error" role="status">${escapeHtml(syncState.lastError)}</div>`;
  }
  if (syncState?.lastSyncedAt > 0) {
    const backendLabel = syncBackendLabel(syncState.backend || state.historySyncBackendHint) || 'Connected';
    const pending = (syncState.pendingUpserts?.length || 0) + (syncState.pendingDeletes?.length || 0) + (syncState.pendingClearAt ? 1 : 0);
    const pulled = Number(syncState.lastPulledCount) || 0;
    const pushed = Number(syncState.lastPushedCount) || 0;
    const deduped = Number(syncState.dedupedCount) || 0;
    const parts = [
      backendLabel,
      `Last synced ${formatSyncTime(syncState.lastSyncedAt)}`,
      syncIntervalLabel(state.historySyncIntervalMinutes),
      `↓${pulled} ↑${pushed}`
    ];
    if (deduped > 0) parts.push(`${deduped} deduped`);
    if (pending > 0) parts.push(`${pending} pending`);
    return `<div class="setting-sync-status is-ok" role="status">${escapeHtml(parts.join(' · '))}</div>`;
  }
  if (state.historySyncEnabled && !state.historySyncConfigured) {
    return '<div class="setting-sync-status is-error" role="status">Enter a Firebase Realtime Database URL or HTTP(S) server URL to sync history.</div>';
  }
  if (state.historySyncEnabled) {
    const modeHint = syncBackendLabel(state.historySyncBackendHint) || 'database';
    return `<div class="setting-sync-status" role="status">${escapeHtml(`Ready to sync with ${modeHint} · ${syncIntervalLabel(state.historySyncIntervalMinutes)}`)}</div>`;
  }
  return '<div class="setting-sync-status" role="status">Local browser storage only. Enable sync to link Firebase or a sync server.</div>';
}

function getExtensionVersion() {
  try {
    return globalThis.chrome?.runtime?.getManifest?.()?.version || '1.3.0';
  } catch {
    return '1.3.0';
  }
}

export function renderSettingsTab() {
  const imageFormat = IMAGE_FORMATS.includes(state.imageOutputFormat) ? state.imageOutputFormat : 'original';
  const imageQualityPct = Math.max(60, Math.min(100, Math.round((Number(state.imageQuality) || 0.92) * 100)));
  const orgPreset = FILE_ORG_PRESET_OPTIONS.some(opt => opt.value === state.fileOrgPreset) ? state.fileOrgPreset : 'creator';
  const orgTemplate = state.fileOrgTemplate || FILE_ORG_PRESET_TEMPLATES[orgPreset] || '{creator}/{title}';
  const orgPreview = previewOrganizedPath(orgTemplate, state.downloadSubdir || '');

  return `<div class="view-heading"><div><h1>Settings</h1><p>Choose how your videos are saved. Changes save automatically.</p></div><span class="settings-version">v${escapeHtml(getExtensionVersion())}</span></div>
    <div class="settings-group">
      <section class="settings-section" aria-labelledby="settings-downloads-title"><div class="settings-section-heading">${icon('download')}<h2 id="settings-downloads-title">Download behavior</h2></div>
        <div class="settings-panel">
          <div class="setting-card-row"><div class="setting-label-col"><label class="setting-title" for="output-format-select">Download format</label><span class="setting-desc">Prefer MP4, MPEG-TS, WebM, audio-only, or original format.</span></div><select id="output-format-select" class="profile-quality-select" aria-label="Download format">${VIDEO_OUTPUT_OPTIONS.map(option => `<option value="${option.value}" ${state.outputFormat === option.value ? 'selected' : ''}>${option.label}</option>`).join('')}</select></div>
          <div class="setting-card-row"><div class="setting-label-col"><label class="setting-title" for="image-output-format-select">Image output format</label><span class="setting-desc">Convert downloaded photos automatically or keep the original file.</span></div><select id="image-output-format-select" class="profile-quality-select" aria-label="Image output format">${IMAGE_FORMATS.map(value => `<option value="${value}" ${imageFormat === value ? 'selected' : ''}>${IMAGE_FORMAT_LABELS[value] || value.toUpperCase()}</option>`).join('')}</select></div>
          <div class="setting-card-row setting-image-quality"><div class="setting-label-col"><label class="setting-title" for="image-quality-range">Image quality</label><span class="setting-desc">Compression quality used when converting to JPG, WebP, or AVIF.</span></div><div class="image-quality-control"><input type="range" id="image-quality-range" min="60" max="100" step="2" value="${imageQualityPct}" aria-label="Image conversion quality"><span class="image-quality-val" data-role="image-quality-value">${imageQualityPct}%</span></div></div>
          <div class="setting-card-row"><div class="setting-label-col"><span class="setting-title">${t('settingsMaxConcurrent')}</span><span class="setting-desc">0-12 simultaneous downloads. 0 holds the queue. Lower limits use less RAM; excess downloads keep their progress.</span></div><div class="concurrency-stepper"><button type="button" class="btn-stepper" id="btn-concurrency-minus" aria-label="Decrease queue concurrency" ${state.maxConcurrentTasks <= 0 ? 'disabled' : ''}>-</button><span class="concurrency-val">${state.maxConcurrentTasks}</span><button type="button" class="btn-stepper" id="btn-concurrency-plus" aria-label="Increase queue concurrency" ${state.maxConcurrentTasks >= 12 ? 'disabled' : ''}>+</button></div></div>
          <div class="setting-card-row setting-pending"><div class="setting-label-col"><label class="setting-title" for="settings-pending-limit">Queue limit</label><span class="setting-desc">Maximum videos waiting to download. 0 means unlimited. Profile batches wait for space; existing downloads are kept.</span></div><input type="number" class="modern-input" id="settings-pending-limit" min="0" max="10000" step="1" value="${state.maxPendingTasks}"></div>
          <div class="setting-card-row"><div class="setting-label-col"><span class="setting-title">Auto-resume paused</span><span class="setting-desc">Resume the next paused download automatically after a download finishes.</span></div><button type="button" class="modern-switch ${state.autoResumePaused ? 'checked' : ''}" id="toggle-auto-resume-paused" role="switch" aria-checked="${state.autoResumePaused}" aria-label="Auto-resume paused"><span class="modern-switch-thumb"></span></button></div>
        </div>
      </section>
      <section class="settings-section" aria-labelledby="settings-files-title"><div class="settings-section-heading">${icon('folder')}<h2 id="settings-files-title">Files and folders</h2></div>
        <div class="settings-panel">
          <div class="setting-card-row setting-destination"><div class="setting-label-col"><label class="setting-title" for="settings-subdir-input">${t('downloadSubdirLabel')}</label><span class="setting-desc">A subfolder inside your browser's Downloads folder.</span></div><input type="text" class="modern-input" id="settings-subdir-input" value="${escapeHtml(state.downloadSubdir)}" placeholder="MediaFlow/"></div>
          <div class="setting-card-row"><div class="setting-label-col"><span class="setting-title">Creator folders</span><span class="setting-desc">Keep each creator's videos together in a subfolder.</span></div><button type="button" class="modern-switch ${state.useChannelFolder ? 'checked' : ''}" id="toggle-channel-folder" role="switch" aria-checked="${state.useChannelFolder}" aria-label="Creator folders"><span class="modern-switch-thumb"></span></button></div>
          <div class="setting-card-row"><div class="setting-label-col"><label class="setting-title" for="file-org-preset-select">Folder organization</label><span class="setting-desc">Choose how saved files are grouped inside your Downloads folder.</span></div><select id="file-org-preset-select" class="profile-quality-select" aria-label="Folder organization preset">${FILE_ORG_PRESET_OPTIONS.map(option => `<option value="${option.value}" ${orgPreset === option.value ? 'selected' : ''}>${option.label}</option>`).join('')}</select></div>
          <div class="setting-card-row setting-org-fields">
            <div class="setting-label-col">
              <label class="setting-title" for="file-org-template-input">Path template</label>
              <input type="text" class="modern-input" id="file-org-template-input" value="${escapeHtml(orgTemplate)}" placeholder="{creator}/{title}" spellcheck="false" autocomplete="off">
            </div>
            <div class="org-token-row" aria-label="Template tokens">${FILE_ORG_TOKENS.map(token => `<button type="button" class="org-token-chip" data-org-token="${escapeHtml(token)}" title="Insert ${escapeHtml(token)}">${escapeHtml(token)}</button>`).join('')}</div>
            <div class="org-preview-box" data-role="file-org-preview" aria-label="Organized path preview">${escapeHtml(orgPreview)}</div>
          </div>
          <div class="setting-card-row"><div class="setting-label-col"><span class="setting-title">Downloads folder</span><span class="setting-desc">Find files saved by your browser.</span></div><button type="button" class="btn-pill-action" id="btn-open-downloads-folder">${icon('folder')}Open folder</button></div>
        </div>
      </section>
      <section class="settings-section" aria-labelledby="settings-display-title"><div class="settings-section-heading">${icon('image')}<h2 id="settings-display-title">Display</h2></div>
        <div class="settings-panel">
          <div class="setting-card-row"><div class="setting-label-col"><label class="setting-title" for="theme-select">Theme</label><span class="setting-desc">Switch between Dark, Light, or follow your system appearance.</span></div><select id="theme-select" class="profile-quality-select" aria-label="Theme"><option value="dark" ${state.theme === 'dark' ? 'selected' : ''}>Dark</option><option value="light" ${state.theme === 'light' ? 'selected' : ''}>Light</option><option value="system" ${state.theme === 'system' ? 'selected' : ''}>System</option></select></div>
          <div class="setting-card-row"><div class="setting-label-col"><span class="setting-title">Video thumbnails</span><span class="setting-desc">Show previews in downloads, your library and history.</span></div><button type="button" class="modern-switch ${state.showThumbnails ? 'checked' : ''}" id="toggle-thumbnails" role="switch" aria-checked="${state.showThumbnails}" aria-label="Show thumbnails"><span class="modern-switch-thumb"></span></button></div>
        </div>
      </section>
      <section class="settings-section" aria-labelledby="settings-history-sync-title"><div class="settings-section-heading">${icon('hard-drive')}<h2 id="settings-history-sync-title">History sync</h2></div>
        <div class="settings-panel">
          <div class="setting-card-row"><div class="setting-label-col"><span class="setting-title">Sync history to database</span><span class="setting-desc">Back up and sync download history directly with Firebase Realtime Database (no script or server needed) or a custom sync server.</span></div><button type="button" class="modern-switch ${state.historySyncEnabled ? 'checked' : ''}" id="toggle-history-sync" role="switch" aria-checked="${state.historySyncEnabled}" aria-label="Sync history to server"><span class="modern-switch-thumb"></span></button></div>
          <div class="setting-card-row"><div class="setting-label-col"><label class="setting-title" for="settings-history-sync-interval">Sync interval</label><span class="setting-desc">How often MediaFlow automatically checks for updates in the background.</span></div><select id="settings-history-sync-interval" class="profile-quality-select" aria-label="Sync interval">${SYNC_INTERVAL_OPTIONS.map(option => `<option value="${option.value}" ${Number(state.historySyncIntervalMinutes) === option.value ? 'selected' : ''}>${option.label}</option>`).join('')}</select></div>
          <div class="setting-card-row setting-sync-fields">
            ${state.historySyncConfigured && !state.historySyncEditingUrl
              ? `<div class="setting-label-col">
                  <span class="setting-title">Sync destination</span>
                  <div class="setting-sync-status is-ok" role="status">${icon('check')} Saved · ${escapeHtml(state.historySyncMaskedUrl || 'Configured')}${state.historySyncHasToken ? ' · Token saved' : ''}</div>
                  <span class="setting-desc">Your database URL and token stay inside the background worker and are never loaded into this page.</span>
                  <div class="setting-sync-actions">
                    <button type="button" class="btn-pill-action" id="btn-replace-history-sync-url" ${state.historySyncBusy ? 'disabled' : ''}>Replace</button>
                    <button type="button" class="btn-pill-action danger-text" id="btn-clear-history-sync-url" ${state.historySyncBusy ? 'disabled' : ''}>Clear</button>
                  </div>
                </div>`
              : `<div class="setting-label-col">
                  <label class="setting-title" for="settings-history-sync-url">Firebase Database URL or Server URL</label>
                  <input type="password" class="modern-input" id="settings-history-sync-url" value="${escapeHtml(state.historySyncUrlDraft)}" placeholder="https://your-project-default-rtdb.firebaseio.com" spellcheck="false" autocomplete="off">
                  <span class="setting-desc">Paste your Firebase Realtime Database URL or custom HTTP(S) sync server URL. Credentials are saved in the background worker and masked immediately after saving.</span>
                </div>
                <div class="setting-label-col">
                  <label class="setting-title" for="settings-history-sync-token">Database secret / API token (optional)</label>
                  <input type="password" class="modern-input" id="settings-history-sync-token" value="${escapeHtml(state.historySyncTokenDraft)}" placeholder="${state.historySyncHasToken ? 'Leave blank to keep saved token' : 'Firebase database secret, ID token, or server token'}" autocomplete="off">
                </div>
                <div class="setting-sync-actions">
                  <button type="button" class="btn-pill-action" id="btn-save-history-sync" ${state.historySyncBusy ? 'disabled' : ''}>${icon('check')}Save</button>
                  ${state.historySyncConfigured ? `<button type="button" class="btn-pill-action" id="btn-cancel-history-sync-edit" ${state.historySyncBusy ? 'disabled' : ''}>Cancel</button>` : ''}
                </div>`}
            <div class="setting-sync-actions">
              <button type="button" class="btn-pill-action" id="btn-test-history-sync" ${state.historySyncBusy ? 'disabled' : ''}>${icon('check')}Test connection</button>
              <button type="button" class="btn-pill-action" id="btn-sync-history-now" ${state.historySyncBusy ? 'disabled' : ''}>${icon(state.historySyncBusy ? 'loader-circle' : 'rotate-cw')}${state.historySyncBusy ? 'Syncing…' : 'Sync now'}</button>
            </div>
            ${renderSyncStatus()}
          </div>
        </div>
      </section>
    </div>`;
}
