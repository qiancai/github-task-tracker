import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryAfterTime, rateLimitError, cooldownDeadline } from '../src/activity-rate-limit.js';

test('Retry-After handles seconds, dates, missing and malformed values', () => {
  const now = Date.parse('2026-12-09T00:00:00Z');
  assert.equal(retryAfterTime('120', now), now + 120000);
  assert.equal(retryAfterTime('Wed, 09 Dec 2026 00:10:00 GMT', now), now + 600000);
  assert.equal(retryAfterTime('Tue, 08 Dec 2026 00:00:00 GMT', now), now);
  assert.equal(retryAfterTime(null, now), 0);
  assert.equal(retryAfterTime('invalid', now), 0);
});

test('429 always triggers cooldown; 403 only does so with a retry header', () => {
  const response = (status, header) => ({ status, headers: { get: () => header } });
  assert.equal(rateLimitError(response(429, null), 1000).rateLimited, true);
  assert.equal(rateLimitError(response(403, '600'), 1000).retryAt, 601000);
  assert.equal(rateLimitError(response(403, null)), null);
  assert.equal(rateLimitError(response(200, '600')), null);
});

test('cooldowns increase from five minutes to one hour and never shorten Retry-After', () => {
  assert.equal(cooldownDeadline(0, 0, 1000), 301000);
  assert.equal(cooldownDeadline(1, 0, 1000), 601000);
  assert.equal(cooldownDeadline(10, 0, 1000), 3601000);
  assert.equal(cooldownDeadline(10, 7201000, 1000), 7201000);
});
