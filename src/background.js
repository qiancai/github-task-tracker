import { createActivityMonitor } from './activity-monitor.js';
import { STORAGE_KEY, initialState, validateState, applyOperation } from './model.js';

// Serialize every read/write so simultaneous tabs cannot overwrite each other.
let queue = Promise.resolve();
let accessReady;
function ensureStorageAccess() {
  // Cache successful initialization, but let a later request retry a transient failure.
  if (!accessReady) {
    accessReady = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(error => {
      accessReady = undefined;
      throw new Error(`Could not initialize private storage. Try again or reload the extension. Details: ${error.message}`);
    });
  }
  return accessReady;
}
function serialize(task) {
  const pending = queue.then(task);
  queue = pending.catch(() => {});
  return pending;
}
async function readState() {
  const stored = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
  return stored === undefined ? initialState() : validateState(stored);
}
const monitor = chrome.alarms && chrome.offscreen
  ? createActivityMonitor({ serialize, readState, ensureStorageAccess }) : null;
const activityOperations = new Set(['getActivity', 'watchLabel', 'readActivity', 'clearActivity', 'checkActivity']);
const subscribers = new Set();
async function openTasks() {
  await chrome.tabs.create({ url: chrome.runtime.getURL('tasks.html') });
}
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'github-task-tracker' || port.sender?.id !== chrome.runtime.id) return;
  subscribers.add(port);
  port.onDisconnect.addListener(() => {
    // Chrome can close the channel when a tab enters the back/forward cache.
    void chrome.runtime.lastError;
    subscribers.delete(port);
  });
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message?.scope !== 'github-task-tracker') return;
  if (activityOperations.has(message.type)) {
    // Activity settings and history are available only to extension pages.
    if (!sender.url?.startsWith(chrome.runtime.getURL('')) || !monitor) {
      respond({ ok: false, error: 'Open the extension page to manage notifications.' });
      return;
    }
    monitor.operation(message).then(data => respond({ ok: true, data }), error => respond({ ok: false, error: error.message }));
    return true;
  }
  const task = serialize(async () => {
    if (message.type === 'openSettings') {
      await chrome.runtime.openOptionsPage();
      return null;
    }
    if (message.type === 'openTasks') {
      await openTasks();
      return null;
    }
    await ensureStorageAccess();
    const stored = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
    const current = stored === undefined ? initialState() : validateState(stored);
    if (message.type === 'get') return current;
    const next = applyOperation(current, message);
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
    if (monitor) await monitor.reconcile(next).catch(error => { console.warn('Activity monitoring could not reconcile labels:', error.message); });
    for (const port of subscribers) {
      try { port.postMessage(next); } catch { subscribers.delete(port); }
    }
    return next;
  });
  task.then(data => respond({ ok: true, data }), error => respond({ ok: false, error: error.message }));
  return true;
});

chrome.action.onClicked.addListener(openTasks);
