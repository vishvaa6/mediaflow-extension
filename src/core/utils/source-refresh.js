export const needsSourceRefresh = error =>
  error?.code === 'INVALID_MEDIA_RESPONSE' || [401, 403, 404, 410, 472, 474].includes(error?.status);

export function retain474OnMissingSource(original, refreshError) {
  if (
    original?.status === 474 &&
    !refreshError?.code &&
    refreshError?.status == null &&
    /no supported video stream found|original video quality\/format is unavailable|original hls format is unavailable|media link was rejected after refresh/i.test(refreshError?.message || '')
  ) {
    return Object.assign(refreshError, {status: 474, code: 'HTTP'});
  }
  return refreshError;
}

export function httpError(status, resource = 'video') {
  const error = Error(`HTTP ${status}: unable to fetch ${resource}`);
  error.status = status;
  return error;
}
