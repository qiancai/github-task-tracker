import { ACTIVITY_KEY, actionText } from './activity-model.js';
const $ = selector => document.querySelector(selector);
let activity;
let unreadOnly = false;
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
    ? `Watching ${entries.length} PR${entries.length === 1 ? '' : 's'} · ${activity.labelIds.length} label${activity.labelIds.length === 1 ? '' : 's'} · ${latest ? `Last checked: ${date(latest)}` : 'Waiting for the first check'}`
    : 'No PRs are being monitored. Enable Notify for a label, then apply it to a PR.';
  updateCooldown();
  $('#notification-permission').textContent = activity.notificationError;
  const errors = entries.filter(([, target]) => target.error);
  $('#monitor-errors').hidden = !errors.length;
  $('#monitor-error-summary').textContent = `${errors.length} PR${errors.length === 1 ? '' : 's'} could not be checked`;
  $('#monitor-error-list').replaceChildren(...errors.map(([key, target]) => {
    const li = node('li');
    const link = node('a', key); const [repo, number] = key.split('#');
    link.href = `https://github.com/${repo}/pull/${number}`; link.target = '_blank'; link.rel = 'noreferrer';
    li.append(link, ` — ${target.error}${target.nextCheck > Date.now() ? ` Next automatic retry no earlier than ${date(target.nextCheck)}.` : ''}`); return li;
  }));
  const key = new URLSearchParams(location.hash.slice(1)).get('pr');
  $('#clear-pr').hidden = !key;
  const filtered = activity.items.filter(item => (!unreadOnly || !item.read) && (!key || item.key === key));
  $('#notification-summary').textContent = `${filtered.length} notification${filtered.length === 1 ? '' : 's'}${key ? ` for ${key}` : ''}`;
  $('#mark-all-read').disabled = !activity.items.some(item => !item.read);
  $('#notification-empty').hidden = Boolean(filtered.length);
  $('#notification-empty').textContent = unreadOnly ? 'You’re all caught up.' : 'No notifications yet. New feedback will appear here after you enable monitoring.';
  $('#notification-list').replaceChildren(...filtered.slice(0, limit).map(item => {
    const article = node('article', '', `notification-item${item.read ? '' : ' unread'}`); article.dataset.id = item.id;
    const content = node('div');
    const link = node('a', item.title, 'notification-title'); link.href = item.url; link.target = '_blank'; link.rel = 'noreferrer';
    link.addEventListener('click', event => {
      // Preserve ordinary link navigation while recording the read independently.
      if (event.button === 0) void request({ type: 'readActivity', id: item.id }).catch(report);
    });
    link.addEventListener('auxclick', event => { if (event.button === 1) void request({ type: 'readActivity', id: item.id }).catch(report); });
    const meta = node('p', `${item.key} · ${item.actor} ${actionText(item.kind)}${item.count ? ` · ${item.count} inline comment${item.count === 1 ? '' : 's'}` : ''}`);
    const time = node('time', date(item.at)); time.dateTime = new Date(item.at).toISOString();
    content.append(link, meta, time);
    if (item.summary) content.append(node('p', item.summary, 'notification-excerpt'));
    article.append(content);
    if (!item.read) {
      const button = node('button', 'Mark as read'); button.type = 'button';
      button.addEventListener('click', () => { void request({ type: 'readActivity', id: item.id }).catch(report); }); article.append(button);
    }
    return article;
  }));
  $('#show-more').hidden = filtered.length <= limit;
}
const guide = $('#notification-guide');
$('#show-notification-guide').addEventListener('click', () => { if (!guide.open) guide.showModal(); });
guide.addEventListener('click', event => {
  if (event.target !== guide) return;
  const bounds = guide.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) guide.close();
});
$('#filter-all').addEventListener('click', () => { unreadOnly = false; updateFilter(); });
$('#filter-unread').addEventListener('click', () => { unreadOnly = true; updateFilter(); });
function updateFilter() { limit = 50; $('#filter-all').setAttribute('aria-pressed', String(!unreadOnly)); $('#filter-unread').setAttribute('aria-pressed', String(unreadOnly)); render(); }
$('#mark-all-read').addEventListener('click', () => { void request({ type: 'readActivity' }).catch(report); });
$('#check-now').addEventListener('click', async () => {
  $('#check-now').disabled = true;
  try {
    const result = await request({ type: 'checkActivity' });
    $('#notice').className = '';
    $('#notice').textContent = result.retryAt ? `GitHub cooldown is active until ${date(result.retryAt)}. No requests were sent.` : 'Check requested. Results update here as PRs are checked. Requests are spaced apart to reduce rate limiting.';
  }
  catch (error) { report(error); }
  finally { render(); }
});
$('#show-more').addEventListener('click', () => { limit += 50; render(); });
window.addEventListener('hashchange', () => { limit = 50; render(); });
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes[ACTIVITY_KEY]?.newValue) { activity = changes[ACTIVITY_KEY].newValue; render(); } });
request({ type: 'getActivity' }).then(data => { activity = data; render(); }).catch(report);
chrome.notifications.getPermissionLevel().then(level => {
  if (level !== 'granted') $('#notice').textContent = 'Desktop notifications are disabled. You can still read all feedback here. Enable Chrome notifications in your system settings for alerts.';
}).catch(report);

setInterval(updateCooldown, 15000);
