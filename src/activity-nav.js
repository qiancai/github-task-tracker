import { ACTIVITY_KEY } from './activity-model.js';

let activity;
function render() {
  if (!activity) return;
  const unread = activity.items.filter(item => !item.read);
  for (const badge of document.querySelectorAll('.notification-count')) {
    badge.textContent = String(unread.length);
    badge.hidden = !unread.length;
    badge.setAttribute('aria-label', `${unread.length} unread notifications`);
  }
  for (const row of document.querySelectorAll('#task-rows tr[data-key]')) {
    const key = row.dataset.key;
    const count = unread.filter(item => item.key === key).length;
    let link = row.querySelector('.task-new-activity');
    if (!count) { link?.remove(); continue; }
    if (!link) {
      link = document.createElement('a');
      link.className = 'task-new-activity';
      row.querySelector('.task-pr-cell').append(link);
    }
    link.href = `notifications.html#${new URLSearchParams({ pr: key })}`;
    link.textContent = `New activity · ${count}`;
  }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[ACTIVITY_KEY]?.newValue) { activity = changes[ACTIVITY_KEY].newValue; render(); }
});
const rows = document.querySelector('#task-rows');
if (rows) new MutationObserver(render).observe(rows, { childList: true });
chrome.runtime.sendMessage({ scope: 'github-task-tracker', type: 'getActivity' }).then(response => {
  if (response?.ok) { activity = response.data; render(); }
}).catch(() => {});
