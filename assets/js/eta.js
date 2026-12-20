const MAX_ETA_SECONDS = 99 * 86400;

/**
 * Formats a duration in seconds into a compact, fixed-width-friendly string.
 * Examples: '< 1s', '42s', '3m 05s', '1h 12m', '2d 4h'.
 * Returns '' for invalid, non-positive, or > 99 day values.
 */
export function formatDuration(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0 || s > MAX_ETA_SECONDS) return '';
  if (s < 1) return '< 1s';
  const total = Math.round(s);
  if (total < 60) return `${total}s`;
  if (total < 3600) {
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  if (total < 86400) {
    const hours = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  return `${days}d ${hours}h`;
}

/**
 * Resolves byte progress metadata for a download task.
 * Never reports downloadedBytes > totalBytes.
 */
export function taskBytesInfo(task) {
  if (!task || typeof task !== 'object') {
    return {downloadedBytes: 0, totalBytes: 0, estimated: false, remainingBytes: 0};
  }
  const fetched = Math.max(0, Number(task.fetchedBytes) || 0);
  const cached = Math.max(0, Number(task.cachedBytes) || 0);
  let downloadedBytes = fetched > 0 ? fetched : cached;

  const outputBytes = Math.max(0, Number(task.outputBytes) || 0);
  const rawTotalBytes = Math.max(0, Number(task.totalBytes) || 0);
  const finishNum = Math.max(0, Number(task.finishNum) || 0);
  const targetSegment = Math.max(0, Number(task.targetSegment) || 0);

  let totalBytes = 0;
  let estimated = false;

  if (outputBytes > 0) {
    totalBytes = Math.round(outputBytes);
    estimated = false;
    if (task.outputReady || task.phase === 'saving' || task.isFileDownloading) {
      downloadedBytes = totalBytes;
    }
  } else if (rawTotalBytes > 0) {
    totalBytes = Math.round(rawTotalBytes);
    estimated = Boolean(task.totalBytesEstimated);
  } else if (downloadedBytes > 0 && finishNum > 0 && targetSegment > 0 && (task.format === 'm3u8' || targetSegment > 1)) {
    totalBytes = Math.round(downloadedBytes * (targetSegment / finishNum));
    estimated = true;
  }

  if (totalBytes > 0 && downloadedBytes > totalBytes) {
    downloadedBytes = totalBytes;
  }

  const remainingBytes = totalBytes > 0 ? Math.max(0, totalBytes - downloadedBytes) : 0;
  return {downloadedBytes, totalBytes, estimated, remainingBytes};
}

function effectiveRemainingBytes(task, info) {
  if (info.remainingBytes > 0) {
    return {remaining: info.remainingBytes, estimated: info.estimated};
  }
  const finishNum = Math.max(0, Number(task.finishNum) || 0);
  const targetSegment = Math.max(0, Number(task.targetSegment) || 0);
  if (info.downloadedBytes > 0 && finishNum > 0 && targetSegment > finishNum) {
    const avgSegBytes = info.downloadedBytes / finishNum;
    return {remaining: avgSegBytes * (targetSegment - finishNum), estimated: true};
  }
  return {remaining: 0, estimated: info.estimated};
}

/**
 * Estimates remaining time for a single download task.
 * Returns null for error, retrying, saving, converting, or isFileDownloading tasks.
 */
export function estimateTaskEta(task, {fallbackSpeed = 0} = {}) {
  if (!task || typeof task !== 'object') return null;
  const status = task.status || '';
  const phase = task.phase || '';
  if (
    status === 'error' ||
    status === 'retrying' ||
    phase === 'saving' ||
    phase === 'converting' ||
    phase === 'retrying' ||
    task.isFileDownloading ||
    task.outputReady
  ) {
    return null;
  }

  const info = taskBytesInfo(task);

  if (status === 'downloading') {
    const speed = Number(task.downloadSpeed) || 0;
    if (speed <= 0) return null;
    const {remaining, estimated} = effectiveRemainingBytes(task, info);
    if (remaining <= 0) return null;
    const seconds = remaining / speed;
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_ETA_SECONDS) return null;
    return {seconds, estimated, basedOnQueueSpeed: false};
  }

  if (status === 'queued' || status === 'paused') {
    const speed = Number(fallbackSpeed) || 0;
    if (speed <= 0 || info.totalBytes <= 0 || info.remainingBytes <= 0) return null;
    const seconds = info.remainingBytes / speed;
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_ETA_SECONDS) return null;
    return {seconds, estimated: true, basedOnQueueSpeed: true};
  }

  return null;
}

/**
 * Computes queue-wide speed, size, and parallel-aware total ETA metrics in a single O(n) pass.
 * Paused and errored tasks are excluded from live total ETA calculations.
 */
export function summarizeQueueMetrics(tasks = []) {
  let aggregateSpeed = 0;
  let activeTransferCount = 0;
  let totalDownloadedBytes = 0;
  let totalKnownBytes = 0;
  let totalBytesEstimated = false;
  let totalBytesPartial = false;
  let totalEtaEstimated = false;
  let totalEtaPartial = false;
  let sizedCount = 0;
  let unsizedCount = 0;

  let etaRemainingBytes = 0;
  let slowestActiveEta = 0;

  if (Array.isArray(tasks)) {
    for (const task of tasks) {
      if (!task || typeof task !== 'object') continue;
      const status = task.status || '';
      const phase = task.phase || '';
      const isError = status === 'error';
      const isPaused = status === 'paused';
      const isFinalizing = phase === 'saving' || phase === 'converting' || Boolean(task.isFileDownloading) || Boolean(task.outputReady);
      const isActiveTransfer = status === 'downloading' && !isFinalizing;
      const speed = Number(task.downloadSpeed) || 0;

      if (isActiveTransfer && speed > 0) {
        aggregateSpeed += speed;
        activeTransferCount++;
      }

      const info = taskBytesInfo(task);

      if (!isError) {
        totalDownloadedBytes += info.downloadedBytes;
        if (info.totalBytes > 0) {
          totalKnownBytes += info.totalBytes;
          sizedCount++;
          if (info.estimated) totalBytesEstimated = true;
        } else {
          unsizedCount++;
          totalBytesPartial = true;
        }
      }

      if (!isError && !isPaused) {
        if (info.totalBytes > 0) {
          const {remaining, estimated} = isActiveTransfer
            ? effectiveRemainingBytes(task, info)
            : {remaining: info.remainingBytes, estimated: info.estimated};
          if (remaining > 0) {
            etaRemainingBytes += remaining;
            if (estimated || status === 'queued' || status === 'retrying') {
              totalEtaEstimated = true;
            }
            if (isActiveTransfer && speed > 0) {
              const taskEta = remaining / speed;
              if (Number.isFinite(taskEta) && taskEta > slowestActiveEta) {
                slowestActiveEta = taskEta;
              }
            }
          }
        } else if (!isFinalizing) {
          totalEtaPartial = true;
          totalEtaEstimated = true;
        }
      }
    }
  }

  const avgActiveSpeed = activeTransferCount > 0 ? aggregateSpeed / activeTransferCount : 0;
  let totalEtaSeconds = null;
  if (aggregateSpeed > 0 && etaRemainingBytes > 0) {
    const candidate = Math.max(slowestActiveEta, etaRemainingBytes / aggregateSpeed);
    if (Number.isFinite(candidate) && candidate > 0 && candidate <= MAX_ETA_SECONDS) {
      totalEtaSeconds = candidate;
    }
  } else if (slowestActiveEta > 0 && slowestActiveEta <= MAX_ETA_SECONDS) {
    totalEtaSeconds = slowestActiveEta;
  }

  return {
    aggregateSpeed,
    avgActiveSpeed,
    activeTransferCount,
    totalDownloadedBytes,
    totalKnownBytes,
    totalBytesEstimated,
    totalBytesPartial,
    totalEtaSeconds,
    totalEtaEstimated,
    totalEtaPartial,
    sizedCount,
    unsizedCount
  };
}
