import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityState, reconcileTargets, ingestActivity, clearActivityItems } from '../src/activity-model.js';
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


test('clearing read or unread notifications preserves monitoring and prevents replay', () => {
  const { activity } = setup();
  const events = [event('issuecomment-1'), event('issuecomment-2')];
  ingestActivity(activity, 'demo/project#1', snapshot(events));
  activity.items[0].read = true;
  const targets = structuredClone(activity.targets);
  activity.items = clearActivityItems(activity, [activity.items[0].id, 'already-cleared']);
  assert.equal(activity.items.length, 1);
  assert.equal(activity.items[0].read, false);
  activity.items = clearActivityItems(activity, [activity.items[0].id]);
  assert.equal(activity.items.length, 0);
  assert.deepEqual(activity.targets, targets);
  assert.deepEqual(activity.labelIds, ['wait-review', 'pending-engineer']);
  assert.equal(ingestActivity(JSON.parse(JSON.stringify(activity)), 'demo/project#1', snapshot(events)).length, 0);
  assert.equal(ingestActivity(activity, 'demo/project#1', snapshot([...events, event('issuecomment-3', 1200)])).length, 1);
});

test('invalid clear selections fail without changing notification history', () => {
  const { activity } = setup();
  ingestActivity(activity, 'demo/project#1', snapshot([event('issuecomment-1')]));
  const before = structuredClone(activity);
  for (const ids of [undefined, [], [null], [''], ['x', 1], Array(501).fill('x')]) {
    assert.throws(() => clearActivityItems(activity, ids), /Select valid notifications/);
    assert.deepEqual(activity, before);
  }
});

test('issues sharing a monitored PR label receive independent comment alerts', () => {
  const { activity, state } = setup();
  const key = 'demo/project#issue-42';
  state.pullRequests[key] = ['wait-review'];
  reconcileTargets(activity, state, 1000);
  const url = 'https://github.com/demo/project/issues/42#issuecomment-7';
  const update = snapshot([event('issuecomment-7', 1100, { url })]);
  const [alert] = ingestActivity(activity, key, update);
  assert.equal(alert.key, key);
  assert.equal(alert.url, url);
  assert.deepEqual(ingestActivity(activity, key, update), []);
  delete state.pullRequests[key];
  reconcileTargets(activity, state);
  assert.deepEqual(Object.keys(activity.targets), ['demo/project#1']);
});

test('undated HTML issue comments start quietly and only new IDs alert, even after clearing', () => {
  const { state, activity } = setup();
  const key = 'demo/project#issue-42';
  state.pullRequests[key] = ['wait-review'];
  reconcileTargets(activity, state, 1000);
  const history = [event('issuecomment-1', null)];
  assert.deepEqual(ingestActivity(activity, key, snapshot(history), 1200), []);
  const current = [...history, event('issuecomment-2', null), event('issuecomment-3', null, { actor: 'me' }),
    event('issuecomment-4', null, { bot: true })];
  const added = ingestActivity(activity, key, snapshot(current), 1300);
  assert.equal(added.length, 1);
  assert.equal(added[0].at, 1300);
  activity.items = clearActivityItems(activity, [added[0].id]);
  assert.deepEqual(ingestActivity(activity, key, snapshot(current), 1400), []);
});

test('undated comments do not replay after pruning a long issue history', () => {
  const { state, activity } = setup();
  const key = 'demo/project#issue-42';
  state.pullRequests[key] = ['wait-review'];
  reconcileTargets(activity, state, 1000);
  const history = Array.from({ length: 5001 }, (_, index) => event('issuecomment-' + (index + 1), null));
  assert.deepEqual(ingestActivity(activity, key, snapshot(history), 1200), []);
  assert.deepEqual(ingestActivity(activity, key, snapshot(history), 1300), []);
  history.push(event('issuecomment-5002', null));
  assert.equal(ingestActivity(activity, key, snapshot(history), 1400).length, 1);
});
