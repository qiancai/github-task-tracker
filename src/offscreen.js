import { parseActivityHTML } from './pr-activity.js';

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('src/background.js')
    || message?.scope !== 'github-task-tracker-activity-reader') return;
  try { respond({ ok: true, data: parseActivityHTML(message.html, message.key, message.fragment) }); }
  catch (error) { respond({ ok: false, error: error.message }); }
  return true;
});
