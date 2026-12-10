import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityState, reconcileTargets, ingestActivity } from '../src/activity-model.js';
import { initialState } from '../src/model.js';

function setup() {
  const state = initialState(); state.pullRequests['demo/project#1'] = ['wait-review', 'pending-engineer'];
  const activity = activityState(); activity.labelIds = ['wait-review', 'pending-engineer'];
  reconcileTargets(activity, state, 1000);
  return { state, activity };
}
const event = (id, at = 1100, extra = {}) => ({ id, at, actor: 'alice', bot: false, kind: 'comment', reviewId: null, summary: 'Feedback', url: 'https://github.com/demo/project/pull/1#' + id, ...extra });
const snapshot = events => ({ viewer: 'me', title: 'Example change', events });

test('monitoring starts at opt-in, filters self/bots, persists deduplication and keeps unread history', () => {
  const { activity } = setup();
  const events = [event('issuecomment-1', 999), event('issuecomment-2'), event('issuecomment-3', 1100, { actor: 'ME' }), event('issuecomment-4', 1100, { bot: true })];
  assert.equal(ingestActivity(activity, 'demo/project#1', snapshot(events)).length, 1);
  assert.equal(activity.items[0].actor, 'alice');
  assert.equal(activity.items[0].read, false);
  const restored = JSON.parse(JSON.stringify(activity));
  assert.equal(ingestActivity(restored, 'demo/project#1', snapshot(events)).length, 0);
  assert.equal(restored.items.length, 1);
});

test('reviews group their inline comments but later replies create a fresh notification', () => {
  const { activity } = setup();
  const review = event('pullrequestreview-1', 1200, { kind: 'approved', reviewId: 'pullrequestreview-1' });
  const inline = event('discussion_r1', 1100, { kind: 'reply', reviewId: review.id });
  const created = ingestActivity(activity, 'demo/project#1', snapshot([inline, review]));
  assert.equal(created.length, 1); assert.equal(created[0].kind, 'approved'); assert.equal(created[0].count, 1);
  const reply = event('discussion_r2', 1300, { kind: 'reply', reviewId: review.id, actor: 'bob' });
  const later = ingestActivity(activity, 'demo/project#1', snapshot([inline, review, reply]));
  assert.equal(later.length, 1); assert.equal(later[0].actor, 'bob'); assert.match(later[0].url, /discussion_r2/);
});

test('removing the last watched label stops monitoring, preserves history and gives a new baseline on re-add', () => {
  const { state, activity } = setup();
  ingestActivity(activity, 'demo/project#1', snapshot([event('issuecomment-1')]));
  const token = activity.targets['demo/project#1'].token;
  state.pullRequests['demo/project#1'] = ['pending-engineer']; reconcileTargets(activity, state, 1500);
  assert.equal(activity.targets['demo/project#1'].token, token);
  state.pullRequests = {}; reconcileTargets(activity, state, 1600);
  assert.equal(Object.keys(activity.targets).length, 0); assert.equal(activity.items.length, 1);
  state.pullRequests['demo/project#1'] = ['wait-review']; reconcileTargets(activity, state, 2000);
  assert.notEqual(activity.targets['demo/project#1'].token, token);
  assert.equal(ingestActivity(activity, 'demo/project#1', snapshot([event('issuecomment-1')])).length, 0);
  state.labels = state.labels.filter(label => label.id !== 'wait-review'); reconcileTargets(activity, state);
  assert.equal(Object.keys(activity.targets).length, 0);
});

test('switching accounts does not consume events or notify for the wrong identity', () => {
  const { activity } = setup();
  ingestActivity(activity, 'demo/project#1', snapshot([]));
  assert.throws(() => ingestActivity(activity, 'demo/project#1', { ...snapshot([event('issuecomment-2')]), viewer: 'other' }), /sign back in as me/);
  assert.equal(activity.targets['demo/project#1'].seen['issuecomment-2'], undefined);
});


test('a newly submitted review includes comments drafted before monitoring and separates another reviewer’s reply', () => {
  const { activity } = setup();
  const review = event('pullrequestreview-9', 1200, { kind: 'review', reviewId: 'pullrequestreview-9' });
  const inline = event('discussion_r9', 900, { kind: 'reply', reviewId: review.id });
  const reply = event('discussion_r10', 1300, { kind: 'reply', reviewId: review.id, actor: 'bob' });
  const created = ingestActivity(activity, 'demo/project#1', snapshot([review, inline, reply]));
  assert.equal(created.length, 2);
  assert.equal(created.find(item => item.kind === 'review').count, 1);
  assert.equal(created.find(item => item.actor === 'bob').kind, 'reply');
});

test('commit baseline suppresses history, then detects other authors regardless of authored date', () => {
  const { activity } = setup();
  const commit = (id, actor = 'alice') => event(id, 100, { kind: 'commit', actor });
  ingestActivity(activity, 'demo/project#1', snapshot([commit('commit-old')]));
  assert.equal(activity.items.length, 0);
  const events = [commit('commit-old'), commit('commit-new'), commit('commit-self', 'ME'), commit('commit-unknown', ''), commit('commit-bot')];
  events[4].bot = true;
  const created = ingestActivity(activity, 'demo/project#1', snapshot(events), 2000);
  assert.equal(created.length, 1); assert.equal(created[0].kind, 'commit'); assert.equal(created[0].at, 2000);
  assert.equal(ingestActivity(JSON.parse(JSON.stringify(activity)), 'demo/project#1', snapshot(events)).length, 0);
});
