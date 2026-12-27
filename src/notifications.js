import { taskReference, taskInfo } from './model.js';
import { ACTIVITY_KEY, actionText } from './activity-model.js';
const $ = selector => document.querySelector(selector);
let activity;
let activeFilter = 'all';
let clearing = false;
let shownIds = [];
const selectedIds = new Set();
let limit = 50;
async function request(operation) {
  const response = await chrome.runtime.sendMessage({ scope: 'github-task-tracker', ...operation });
  if (!response?.ok) throw new Error(response?.error || 'Extension unavailable. Reload this page.');
  return response.data;
}
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function report(error) { $('#notice').textContent = error.message; $('#notice').className = 'error'; }
const date = time => new Date(time).toLocaleString();
function updateCooldown() {
  if (!activity) return;
  const coolingDown = activity.cooldownUntil > Date.now();
  $('#check-now').disabled = !Object.keys(activity.targets).length || coolingDown;
  $('#monitor-cooldown').hidden = !coolingDown;
  $('#monitor-cooldown').textContent = coolingDown ? `GitHub is limiting requests. All activity checks are paused until ${date(activity.cooldownUntil)}. Check now is unavailable during this cooldown.` : '';
}
function render() {
  if (!activity) return;
  const entries = Object.entries(activity.targets);
  const checked = entries.filter(([, target]) => target.lastChecked);
  const latest = checked.length ? Math.max(...checked.map(([, target]) => target.lastChecked)) : 0;
  $('#monitor-status').textContent = entries.length
    ? `Watching ${entries.length} task${entries.length === 1 ? '' : 's'} · ${activity.labelIds.length} label${activity.labelIds.length === 1 ? '' : 's'} · ${latest ? `Last checked: ${date(latest)}` : 'Waiting for the first check'}`
    : 'No tasks are being monitored. Enable Notify for a label, then apply it to a PR or issue.';
  updateCooldown();
  $('#notification-permission').textContent = activity.notificationError;
  const errors = entries.filter(([, target]) => target.error);
  $('#monitor-errors').hidden = !errors.length;
  $('#monitor-error-summary').textContent = `${errors.length} task${errors.length === 1 ? '' : 's'} could not be checked`;
  $('#monitor-error-list').replaceChildren(...errors.map(([key, target]) => {
    const li = node('li');
    const link = node('a', taskReference(key));
    link.href = taskInfo(key).url; link.target = '_blank'; link.rel = 'noreferrer';
    li.append(link, ` — ${target.error}${target.nextCheck > Date.now() ? ` Next automatic retry no earlier than ${date(target.nextCheck)}.` : ''}`); return li;
  }));
  const key = new URLSearchParams(location.hash.slice(1)).get('pr');
  $('#clear-pr').hidden = !key;
  const filtered = activity.items.filter(item => (activeFilter === 'all' || (activeFilter === 'unread' ? !item.read : item.read)) && (!key || item.key === key));
  const shown = filtered.slice(0, limit);
  shownIds = shown.map(item => item.id);
  for (const id of selectedIds) if (!shownIds.includes(id)) selectedIds.delete(id);
  $('#notification-selection').hidden = !shown.length;
  $('#notification-summary').textContent = `${filtered.length} notification${filtered.length === 1 ? '' : 's'}${key ? ` for ${taskReference(key)}` : ''}`;
  $('#mark-all-read').disabled = !activity.items.some(item => !item.read);
  $('#notification-empty').hidden = Boolean(filtered.length);
  $('#notification-empty').textContent = activeFilter === 'unread' ? 'You’re all caught up.' : activeFilter === 'read' ? 'No read notifications waiting for follow-up.' : 'No notifications to follow up on. New activity will appear here for the tasks you monitor.';
  $('#notification-list').replaceChildren(...shown.map(item => {
    const article = node('article', '', `notification-item${item.read ? '' : ' unread'}`); article.dataset.id = item.id;
    const select = node('input'); select.type = 'checkbox'; select.className = 'notification-select';
    select.checked = selectedIds.has(item.id); select.disabled = clearing;
    select.setAttribute('aria-label', `Select notification for ${taskReference(item.key)} from ${item.actor}`);
    select.addEventListener('change', () => {
      if (select.checked) selectedIds.add(item.id); else selectedIds.delete(item.id);
      updateSelection();
    });
    article.append(select);
    const content = node('div', '', 'notification-content');
    const link = node('a', item.title, 'notification-title'); link.href = item.url; link.target = '_blank'; link.rel = 'noreferrer';
    link.addEventListener('click', event => {
      // Preserve ordinary link navigation while recording the read independently.
      if (event.button === 0) void request({ type: 'readActivity', id: item.id }).catch(report);
    });
    link.addEventListener('auxclick', event => { if (event.button === 1) void request({ type: 'readActivity', id: item.id }).catch(report); });
    const meta = node('p', `${taskReference(item.key)} · ${item.actor} ${actionText(item.kind, item.key)}${item.count ? ` · ${item.count} inline comment${item.count === 1 ? '' : 's'}` : ''}`);
    const time = node('time', date(item.at)); time.dateTime = new Date(item.at).toISOString();
    const details = node('div', '', 'notification-meta-line');
    details.append(time, node('span', item.read ? 'Read · pending' : 'Unread', 'notification-status'));
    content.append(link, meta, details);
    if (item.summary) content.append(node('p', item.summary, 'notification-excerpt'));
    article.append(content);
    const actions = node('div', '', 'notification-item-actions');
    if (!item.read) {
      const button = node('button', 'Mark as read'); button.type = 'button';
      button.addEventListener('click', () => { void request({ type: 'readActivity', id: item.id }).catch(report); }); actions.append(button);
    }
    const clear = node('button', 'Clear'); clear.type = 'button'; clear.disabled = clearing;
    clear.title = 'Handled — remove this notification from your inbox';
    clear.addEventListener('click', () => { void clearNotifications([item.id]); });
    actions.append(clear); article.append(actions);
    return article;
  }));
  $('#show-more').hidden = filtered.length <= limit;
  updateSelection();
}
const guide = $('#notification-guide');
$('#show-notification-guide').addEventListener('click', () => { if (!guide.open) guide.showModal(); });
guide.addEventListener('click', event => {
  if (event.target !== guide) return;
  const bounds = guide.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) guide.close();
});
function updateSelection() {
  $('#notification-selected-count').textContent = `${selectedIds.size} selected`;
  $('#clear-selected').disabled = clearing || !selectedIds.size;
  $('#select-shown').disabled = clearing || !shownIds.length;
  $('#select-shown').checked = Boolean(shownIds.length && shownIds.every(id => selectedIds.has(id)));
  $('#select-shown').indeterminate = Boolean(selectedIds.size && !$('#select-shown').checked);
}
async function clearNotifications(ids) {
  if (clearing || !ids.length) return;
  clearing = true; render();
  try {
    await request({ type: 'clearActivity', ids });
    for (const id of ids) selectedIds.delete(id);
    $('#notice').className = '';
    $('#notice').textContent = `${ids.length === 1 ? 'Notification' : `${ids.length} notifications`} cleared.`;
  } catch (error) { report(error); }
  finally { clearing = false; render(); }
}
$('#select-shown').addEventListener('change', event => {
  for (const id of shownIds) {
    if (event.target.checked) selectedIds.add(id); else selectedIds.delete(id);
  }
  for (const select of document.querySelectorAll('.notification-select')) select.checked = event.target.checked;
  updateSelection();
});
$('#clear-selected').addEventListener('click', () => { void clearNotifications([...selectedIds]); });
for (const filter of ['all', 'unread', 'read']) {
  $(`#filter-${filter}`).addEventListener('click', () => {
    activeFilter = filter; limit = 50; selectedIds.clear();
    for (const value of ['all', 'unread', 'read']) $(`#filter-${value}`).setAttribute('aria-pressed', String(value === filter));
    render();
  });
}
$('#mark-all-read').addEventListener('click', () => { void request({ type: 'readActivity' }).catch(report); });
$('#check-now').addEventListener('click', async () => {
  $('#check-now').disabled = true;
  try {
    const result = await request({ type: 'checkActivity' });
    $('#notice').className = '';
    $('#notice').textContent = result.retryAt ? `GitHub cooldown is active until ${date(result.retryAt)}. No requests were sent.` : 'Check requested. Results update here as tasks are checked. Requests are spaced apart to reduce rate limiting.';
  }
  catch (error) { report(error); }
  finally { render(); }
});
$('#show-more').addEventListener('click', () => { limit += 50; render(); });
window.addEventListener('hashchange', () => { limit = 50; selectedIds.clear(); render(); });
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes[ACTIVITY_KEY]?.newValue) { activity = changes[ACTIVITY_KEY].newValue; render(); } });
request({ type: 'getActivity' }).then(data => { activity = data; render(); }).catch(report);
chrome.notifications.getPermissionLevel().then(level => {
  if (level !== 'granted') $('#notice').textContent = 'Desktop notifications are disabled. You can still read all feedback here. Enable Chrome notifications in your system settings for alerts.';
}).catch(report);

setInterval(updateCooldown, 15000);
