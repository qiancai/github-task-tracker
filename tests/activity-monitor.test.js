import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActivityMonitor } from '../src/activity-monitor.js';
import { ACTIVITY_KEY, activityState, reconcileTargets } from '../src/activity-model.js';
import { initialState } from '../src/model.js';

test('background alarms restore monitoring, dispatch desktop alerts, persist read state, and discard stale in-flight results', async () => {
  const core = initialState();
  core.pullRequests = { 'demo/project#1': ['wait-review'], 'demo/project#2': ['pending-self'] };
  const initial = activityState(); reconcileTargets(initial, core);
  const stored = { [ACTIVITY_KEY]: initial };
  const dismissed = [];
  const alarms = []; const clicks = []; const startups = []; const desktops = []; const tabs = [];
  const fetchedURLs = [];
  let clock = Date.now();
  let alarm; let offscreen = false; let requests = 0; let gate;
  let fetchStatus = 200;
  let retryHeader = null;
  const requestTimes = [];
  const cacheModes = [];
  let snapshot = { viewer: 'me', metadata: { title: 'Example change' }, events: [], fragments: [], fragmentReviews: {} };
  globalThis.fetch = async (url, options) => { requests++; requestTimes.push(clock); cacheModes.push(options.cache); fetchedURLs.push(url); if (gate) await gate; return { ok: fetchStatus === 200, status: fetchStatus, url, headers: { get: () => retryHeader }, text: async () => 'fixture' }; };
  globalThis.chrome = {
    runtime: {
      id: 'example', getURL: path => `chrome-extension://example/${path}`,
      getContexts: async () => offscreen ? [{}] : [],
      sendMessage: async message => ({ ok: true, data: message.fragment ? { events: [], fragments: [], fragmentReviews: {} } : structuredClone(snapshot) }),
      onStartup: { addListener: fn => startups.push(fn) }, onInstalled: { addListener() {} }
    },
    storage: { local: {
      get: async key => ({ [key]: structuredClone(stored[key]) }),
      set: async data => { Object.assign(stored, structuredClone(data)); }
    } },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    offscreen: { createDocument: async () => { offscreen = true; }, closeDocument: async () => { offscreen = false; } },
    alarms: { clear: async () => { alarm = undefined; }, get: async () => alarm, create: async (name, options) => { alarm = { name, ...options }; }, onAlarm: { addListener: fn => alarms.push(fn) } },
    notifications: {
      getPermissionLevel: async () => 'granted', create: async (id, options) => { desktops.push({ id, options }); },
      clear: async id => { dismissed.push(id); }, onClicked: { addListener: fn => clicks.push(fn) }
    },
    tabs: { create: async tab => tabs.push(tab) }
  };
  let queue = Promise.resolve();
  const serialize = task => { const next = queue.then(task); queue = next.catch(() => {}); return next; };
  const create = () => createActivityMonitor({ serialize, readState: async () => structuredClone(core), ensureStorageAccess: async () => {}, now: () => clock, sleep: async ms => { clock += ms; } });
  const monitor = create();
  async function until(predicate) {
    for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
    assert.fail('Background operation did not settle');
  }
  await monitor.operation({ type: 'getActivity' });
  assert.equal(requests, 0, 'Default labels must not trigger activity requests');
  assert.equal(alarm, undefined, 'No polling alarm should run without monitored PRs');
  assert.deepEqual(stored[ACTIVITY_KEY].targets, {});
  await monitor.operation({ type: 'watchLabel', labelId: 'wait-review', enabled: true });
  await until(() => stored[ACTIVITY_KEY].targets['demo/project#1']?.lastChecked && !offscreen);
  assert.deepEqual(Object.keys(stored[ACTIVITY_KEY].targets), ['demo/project#1']);
  assert.ok(fetchedURLs.every(url => url.endsWith('/pull/1')), 'Ordinary labeled PRs must not be monitored');
  assert.equal(alarm.periodInMinutes, 5);
  snapshot.events = [{ id: 'issuecomment-2', actor: 'alice', at: Date.now() + 1000, kind: 'comment', summary: 'Please clarify', url: 'https://github.com/demo/project/pull/1#issuecomment-2' }];
  clock += 5 * 60000;
  alarms[0](alarm);
  await until(() => desktops.length === 1 && !offscreen);
  assert.match(desktops[0].options.message, /alice commented/);
  const item = stored[ACTIVITY_KEY].items[0];
  clicks[0](item.id);
  await until(() => tabs.length === 1);
  assert.equal(tabs[0].url, item.url);
  assert.equal(stored[ACTIVITY_KEY].items[0].read, true);
  const before = requests;
  // A new worker restores its alarm and saved activity IDs without replaying alerts.
  alarm = { ...alarm, periodInMinutes: 2 };
  clock += 5 * 60000;
  create();
  await until(() => requests > before && !offscreen);
  assert.equal(alarm.periodInMinutes, 5); assert.equal(desktops.length, 1);
  let release;
  gate = new Promise(resolve => { release = resolve; });
  const previous = requests;
  snapshot.events.push({ ...snapshot.events[0], id: 'issuecomment-3', url: 'https://github.com/demo/project/pull/1#issuecomment-3' });
  clock += 5 * 60000;
  alarms[0](alarm);
  await until(() => requests > previous);
  await monitor.operation({ type: 'watchLabel', labelId: 'wait-review', enabled: false });
  release(); gate = undefined;
  await until(() => !offscreen);
  assert.equal(Object.keys(stored[ACTIVITY_KEY].targets).length, 0);
  assert.equal(alarm, undefined, 'Disabling the last monitored label must stop background polling');
  assert.equal(stored[ACTIVITY_KEY].items.length, 1);
  assert.equal(desktops.length, 1, 'A removed watch must not notify from an in-flight response');
  // A single rate-limited request must stop all PRs, survive restarts, and block manual retries.
  snapshot.events = [];
  core.pullRequests['demo/project#2'] = ['wait-review'];
  fetchStatus = 429; retryHeader = '600';
  const limitedBefore = requests;
  await monitor.operation({ type: 'watchLabel', labelId: 'wait-review', enabled: true });
  await until(() => stored[ACTIVITY_KEY].cooldownUntil > clock && !offscreen);
  const deadline = stored[ACTIVITY_KEY].cooldownUntil;
  assert.equal(deadline, clock + 600000, 'Retry-After must override the five-minute default');
  assert.equal(requests, limitedBefore + 1, 'The rest of the batch must stop after a 429');
  const blocked = await monitor.operation({ type: 'checkActivity' });
  assert.deepEqual(blocked, { checking: false, retryAt: deadline });
  const restarted = create();
  await restarted.operation({ type: 'getActivity' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(requests, limitedBefore + 1, 'Worker restart must not bypass cooldown');
  assert.equal(stored[ACTIVITY_KEY].cooldownUntil, deadline);
  clock = deadline - 1;
  alarms[0](alarm);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(requests, limitedBefore + 1, 'Automatic checks must respect cooldown');
  clock = deadline + 1; retryHeader = null;
  alarms[0](alarm);
  await until(() => stored[ACTIVITY_KEY].cooldownUntil > clock && !offscreen);
  assert.equal(stored[ACTIVITY_KEY].rateLimitFailures, 2);
  assert.equal(stored[ACTIVITY_KEY].cooldownUntil, clock + 600000, 'Repeated rate limits must increase the wait');
  clock = stored[ACTIVITY_KEY].cooldownUntil + 1; fetchStatus = 200;
  snapshot.fragments = ['https://github.com/demo/project/pull/1/timeline?page=2'];
  const recoveryStart = clock;
  const recoveryRequests = requests;
  alarms[0](alarm);
  await until(() => Object.values(stored[ACTIVITY_KEY].targets).every(target => target.lastChecked >= recoveryStart && !target.error) && !offscreen);
  assert.equal(stored[ACTIVITY_KEY].cooldownUntil, 0);
  assert.equal(stored[ACTIVITY_KEY].rateLimitFailures, 0);
  assert.equal(requests - recoveryRequests, 4, 'Both PRs and their fragments should recover');
  const times = requestTimes.slice(recoveryRequests);
  assert.ok(times.slice(1).every((time, index) => time - times[index] >= 2000), 'PRs and fragments must share request pacing');
  assert.deepEqual(cacheModes.slice(recoveryRequests), ['no-store', 'no-cache', 'no-store', 'no-cache']);
  const recoveredCount = requests;
  startups[0]();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(requests, recoveredCount, 'Worker startup must not poll PRs checked less than five minutes ago');

  const targetsBeforeClear = structuredClone(stored[ACTIVITY_KEY].targets);
  const historyId = stored[ACTIVITY_KEY].items[0].id;
  const cleared = await monitor.operation({ type: 'clearActivity', ids: [historyId] });
  assert.equal(cleared.items.length, 0);
  assert.deepEqual(cleared.targets, targetsBeforeClear);
  assert.ok(dismissed.includes(historyId), 'Clearing should also dismiss any remaining desktop alert');
  await assert.rejects(monitor.operation({ type: 'clearActivity', ids: [] }), /Select valid/);
  assert.deepEqual((await monitor.operation({ type: 'getActivity' })).items, []);

});
