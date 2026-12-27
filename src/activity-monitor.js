import { taskReference } from './model.js';
import { loadPRActivity } from './pr-activity.js';
import { ACTIVITY_KEY, activityState, reconcileTargets, ingestActivity, actionText, clearActivityItems } from './activity-model.js';

import { POLL_MINUTES, REQUEST_GAP_MS, rateLimitError, cooldownDeadline } from './activity-rate-limit.js';

const ALARM = 'github-task-tracker-activity';

export function createActivityMonitor({ serialize, readState, ensureStorageAccess, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let running;
  let creating;
  const read = async () => ({ ...activityState(), ...(await chrome.storage.local.get(ACTIVITY_KEY))[ACTIVITY_KEY] });
  const save = async data => {
    await chrome.storage.local.set({ [ACTIVITY_KEY]: data });
    const unread = data.items.filter(item => !item.read).length;
    await chrome.action.setBadgeText({ text: unread ? String(unread) : '' }).catch(() => {});
    await chrome.action.setBadgeBackgroundColor({ color: '#0969da' }).catch(() => {});
  };
  async function syncAlarm(data) {
    if (!Object.keys(data.targets).length) {
      await chrome.alarms.clear(ALARM);
    } else if ((await chrome.alarms.get(ALARM))?.periodInMinutes !== POLL_MINUTES) {
      await chrome.alarms.create(ALARM, { periodInMinutes: POLL_MINUTES });
    }
  }
  async function reconcile(state) {
    const data = reconcileTargets(await read(), state);
    await save(data);
    await syncAlarm(data);
  }
  async function reader(key, token) {
    if (!creating) creating = (async () => {
      const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [chrome.runtime.getURL('offscreen.html')] });
      if (!contexts.length) await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['DOM_PARSER'], justification: 'Read GitHub PR and issue conversation HTML for locally enabled activity notifications.' });
    })().finally(() => { creating = undefined; });
    await creating;
    const throttledFetch = async (url, options) => {
      const delay = await serialize(async () => {
        const data = await read();
        if (data.cooldownUntil > now()) {
          const error = new Error('Activity checks are paused while GitHub’s rate limit cools down.');
          error.coolingDown = true;
          throw error;
        }
        const delay = Math.max(0, data.nextRequestAt - now());
        data.nextRequestAt = now() + delay + REQUEST_GAP_MS;
        await save(data);
        return delay;
      });
      if (delay) await sleep(delay);
      // Check again after waiting: label settings may have changed in another tab.
      const active = await serialize(async () => (await read()).targets[key]?.token === token);
      if (!active) {
        const error = new Error('This task is no longer monitored.');
        error.canceled = true;
        throw error;
      }
      const response = await fetch(url, options);
      const limited = rateLimitError(response, now());
      if (limited) throw limited;
      return response;
    };
    return loadPRActivity(key, throttledFetch, async (html, key, fragment) => {
      const response = await chrome.runtime.sendMessage({ scope: 'github-task-tracker-activity-reader', html, key, fragment });
      if (!response?.ok) throw new Error(response?.error || 'The background activity reader did not respond. Retry the check.');
      return response.data;
    });
  }
  async function desktopNotification(item) {
    try {
      if (await chrome.notifications.getPermissionLevel() !== 'granted') throw new Error('System notifications are disabled. Enable Chrome notifications in your system settings.');
      await chrome.notifications.create(item.id, { type: 'basic', iconUrl: 'icons/icon-128.png',
        title: `${taskReference(item.key)} · ${item.kind === 'commit' ? 'New commit' : 'New feedback'}`,
        message: `${item.actor} ${actionText(item.kind, item.key)}${item.count ? ` (${item.count} inline comment${item.count === 1 ? '' : 's'})` : ''}.\n${item.title}` });
    } catch (error) {
      await serialize(async () => { const data = await read(); data.notificationError = error.message; await save(data); });
    }
  }
  async function run(force) {
    const jobs = await serialize(async () => {
      await ensureStorageAccess();
      const data = reconcileTargets(await read(), await readState());
      await syncAlarm(data);
      if (data.cooldownUntil > now()) return [];
      data.lastRun = now();
      data.notificationError = '';
      await save(data);
      // Rotate large watch lists fairly, and back off failed or rate-limited requests.
      return Object.entries(data.targets).filter(([, target]) => force || Math.max(target.nextCheck, target.lastChecked ? target.lastChecked + POLL_MINUTES * 60000 : 0) <= now())
        .sort((a, b) => a[1].lastChecked - b[1].lastChecked).slice(0, 20).map(([key, target]) => ({ key, token: target.token }));
    });
    const work = [...jobs];
    let rateLimited = false;
    let succeeded = false;
    async function worker() {
      while (work.length) {
        const { key, token } = work.shift();
        try {
          // A label can be disabled while this PR is waiting in the current batch.
          const active = await serialize(async () => (await read()).targets[key]?.token === token);
          if (!active) continue;
          const snapshot = await reader(key, token);
          const created = await serialize(async () => {
            const data = reconcileTargets(await read(), await readState());
            if (data.targets[key]?.token !== token) return [];
            const items = ingestActivity(data, key, snapshot, now());
            await save(data);
            return items;
          });
          // Persist first, so a worker restart never replays an already detected activity.
          succeeded = true;
          for (const item of created) await desktopNotification(item);
        } catch (error) {
          if (error.canceled) continue;
          if (error.coolingDown) return;
          await serialize(async () => {
            const data = await read();
            if (error.rateLimited) {
              rateLimited = true;
              data.cooldownUntil = Math.max(data.cooldownUntil, cooldownDeadline(data.rateLimitFailures, error.retryAt, now()));
              data.rateLimitFailures++;
            }
            const target = data.targets[key];
            if (target?.token === token) {
              target.error = error.message;
              target.lastChecked = now();
              target.failures++;
              target.nextCheck = error.rateLimited ? data.cooldownUntil : now() + Math.min(60, POLL_MINUTES * 2 ** Math.min(target.failures - 1, 4)) * 60000;
            }
            await save(data);
          });
          if (error.rateLimited) return;
        }
      }
    }
    try {
      // Serialize both PRs and fragments so a single 429 stops the entire batch.
      await worker();
      if (succeeded && !rateLimited) await serialize(async () => {
        const data = await read(); data.rateLimitFailures = 0; data.cooldownUntil = 0; await save(data);
      });
    }
    finally {
      const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [chrome.runtime.getURL('offscreen.html')] });
      if (contexts.length) await chrome.offscreen.closeDocument();
    }
  }
  function check(force = false) {
    if (!running) running = run(force).finally(() => { running = undefined; });
    return running;
  }
  async function operation(message) {
    if (message.type === 'checkActivity') {
      const data = await serialize(async () => { await ensureStorageAccess(); return read(); });
      if (data.cooldownUntil > now()) return { checking: false, retryAt: data.cooldownUntil };
      // Let the page stay responsive and observe progress through storage changes.
      void check(true).catch(reportFailure);
      return { checking: true };
    }
    return serialize(async () => {
      await ensureStorageAccess();
      const data = await read();
      if (message.type === 'getActivity') return data;
      let clearedIds = [];
      if (message.type === 'watchLabel') {
        const state = await readState();
        if (!state.labels.some(label => label.id === message.labelId) || typeof message.enabled !== 'boolean') throw new Error('Choose an existing label and a valid notification setting.');
        data.labelIds = data.labelIds.filter(id => id !== message.labelId);
        if (message.enabled) data.labelIds.push(message.labelId);
        reconcileTargets(data, state);
      } else if (message.type === 'readActivity') {
        if (message.id !== undefined && typeof message.id !== 'string') throw new Error('Invalid notification.');
        for (const item of data.items) if (message.id === undefined || item.id === message.id) item.read = true;
      } else if (message.type === 'clearActivity') {
        const remaining = clearActivityItems(data, message.ids);
        const kept = new Set(remaining.map(item => item.id));
        clearedIds = data.items.filter(item => !kept.has(item.id)).map(item => item.id);
        data.items = remaining;
      } else throw new Error('Unknown activity operation.');
      await save(data);
      await Promise.all(clearedIds.map(id => chrome.notifications.clear(id).catch(() => {})));
      if (message.type === 'watchLabel') await syncAlarm(data);
      if (message.type === 'watchLabel' && message.enabled) setTimeout(() => { void check().catch(reportFailure); }, 0);
      return data;
    });
  }
  async function reportFailure(error) {
    await serialize(async () => { await ensureStorageAccess(); const data = await read(); data.notificationError = `Background check failed: ${error.message}`; await save(data); }).catch(() => {});
  }
  async function start() {
    await serialize(async () => { await ensureStorageAccess(); await reconcile(await readState()); });
    await check();
  }
  chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === ALARM) void check().catch(reportFailure); });
  chrome.runtime.onStartup.addListener(() => { void start().catch(reportFailure); });
  chrome.runtime.onInstalled.addListener(() => { void start().catch(reportFailure); });
  chrome.notifications.onClicked.addListener(id => {
    void serialize(async () => {
      await ensureStorageAccess();
      const data = await read();
      const item = data.items.find(item => item.id === id);
      if (!item) return;
      item.read = true;
      await save(data);
      await chrome.tabs.create({ url: item.url });
      await chrome.notifications.clear(id);
    }).catch(reportFailure);
  });
  // Recreate missing alarms after extension updates or worker restarts.
  void start().catch(reportFailure);
  return { operation, reconcile };
}
