export const POLL_MINUTES = 5;
export const REQUEST_GAP_MS = 2000;

export function retryAfterTime(value, now = Date.now()) {
  if (!value?.trim()) return 0;
  const text = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const deadline = now + Number(text) * 1000;
    return Number.isFinite(deadline) ? deadline : 0;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? Math.max(now, parsed) : 0;
}

export function rateLimitError(response, now = Date.now()) {
  const retryAfter = response.headers?.get('Retry-After');
  if (response.status !== 429 && !(response.status === 403 && retryAfter)) return null;
  const error = new Error(`GitHub temporarily rate-limited activity checks (HTTP ${response.status}).`);
  error.rateLimited = true;
  error.retryAt = retryAfterTime(retryAfter, now);
  return error;
}

export function cooldownDeadline(previousFailures, retryAt, now = Date.now()) {
  const minutes = Math.min(60, POLL_MINUTES * 2 ** Math.min(previousFailures || 0, 4));
  return Math.max(retryAt || 0, now + minutes * 60000);
}
