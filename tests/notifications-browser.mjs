const { chromium } = await import(process.env.GTT_PLAYWRIGHT_MODULE || 'playwright');
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const profile = await mkdtemp(join(tmpdir(), 'gtt-notifications-'));
let context;
try {
  context = await chromium.launchPersistentContext(profile, { channel: 'chromium', executablePath: process.env.GTT_CHROME_EXECUTABLE, headless: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`], viewport: { width: 1320, height: 950 } });
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  let events = '';
  let status = 200;
  let viewer = 'demo-me';
  let pagination = false;
  const requests = [];
  const at = () => new Date(Date.now() + 1000).toISOString();
  const comment = (id, actor, { kind = 'comment', time = at(), body = 'Please clarify this step.', children = '' } = {}) => {
    const anchor = kind === 'review' ? `pullrequestreview-${id}` : kind === 'reply' ? `discussion_r${id}` : `issuecomment-${id}`;
    return `<div id="${anchor}" class="js-comment"><div class="TimelineItem-body"><a class="author" href="/${actor}">${actor}</a> ${kind === 'review' ? 'approved these changes' : 'commented'} <a href="#${anchor}"><relative-time datetime="${time}"></relative-time></a></div><div class="comment-body">${body}</div>${children}</div>`;
  };
  const html = () => `<meta name="user-login" content="${viewer}"><script data-target="react-app.embeddedData" type="application/json">${JSON.stringify({ payload: { pullRequestsLayoutRoute: { pullRequest: { number: 101, title: 'Clarify configuration limits', author: { login: 'demo-author' }, baseBranch: 'main', state: 'OPEN' } } } })}</script><div class="discussion-timeline">${events}${pagination ? '<include-fragment src="/demo-org/project/pull/101/timeline?page=2"></include-fragment>' : ''}</div>`;
  await context.route('https://github.com/**', async route => {
    requests.push(route.request().url());
    if (route.request().url().includes('/timeline?')) return route.fulfill({ contentType: 'text/html', body: `<div class="js-timeline-item">${comment(999, 'demo-sam')}</div>` });
    return route.fulfill({ status, contentType: 'text/html', body: html() });
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const base = worker.url().replace('/src/background.js', '');
  const page = await context.newPage(); await page.goto(base + '/settings.html'); await page.waitForSelector('.label-row');
  const syncFixture = () => worker.evaluate(fixture => { globalThis.activityFixture = fixture; }, { html: html(), status, part: `<div class="js-timeline-item">${comment(999, 'demo-sam')}</div>` });
  const send = async operation => {
    await syncFixture();
    return page.evaluate(async operation => {
    const response = await chrome.runtime.sendMessage({ scope: 'github-task-tracker', ...operation });
    if (!response?.ok) throw new Error(response?.error); return response.data;
    }, operation);
  };
  async function until(predicate, message) {
    for (let i = 0; i < 150; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 60)); }
    throw new Error(message + ': ' + JSON.stringify(await send({ type: 'getActivity' })));
  }
  await worker.evaluate(() => {
    globalThis.activityRequests = [];
    globalThis.fetch = async url => {
      globalThis.activityRequests.push(url);
      const fixture = globalThis.activityFixture;
      return { ok: fixture.status === 200, status: fixture.status, url, text: async () => url.includes('/timeline?') ? fixture.part : fixture.html };
    };
    globalThis.desktopAlerts = [];
    chrome.notifications.create = async (id, options) => { globalThis.desktopAlerts.push({ id, options }); return id; };
    chrome.notifications.getPermissionLevel = async () => 'granted';
  });
  const parserChecks = await page.evaluate(async source => {
    const { parseActivityHTML, activityFragmentURL } = await import('./src/pr-activity.js');
    const key = 'demo-org/project#101';
    const review = '<div id="pullrequestreview-90" class="js-comment"><div class="TimelineItem-body"><a class="author" href="/alice">alice</a> requested changes <a href="#pullrequestreview-90"><relative-time datetime="2026-01-01T00:00:00Z"></relative-time></a></div><review-thread-collapsible data-deferred-content-url="/demo-org/project/pull/101/threads/7?rendering_on_files_tab=false"></review-thread-collapsible><form class="ajax-pagination-form" action="/demo-org/project/pull/101/reviews/90/more_threads?after=7" method="get"><input type="hidden" name="before" value="9"></form></div>';
    const result = parseActivityHTML(source.replace('</div>', review + '</div>'), key);
    const forbidden = ['https://example.com/demo-org/project/pull/101/threads/7', '/other/repo/pull/101/threads/7', '/demo-org/project/pull/999/threads/7', '/demo-org/project/pull/101/threads/7/delete'];
    let failedLogin = false;
    try { parseActivityHTML(source.replace('content="demo-me"', 'content=""'), key); } catch { failedLogin = true; }
    let failedFragment = false;
    try { parseActivityHTML('<h1>Sign in</h1>', key, true); } catch { failedFragment = true; }
    return { fragments: result.fragments, associations: Object.values(result.fragmentReviews), kind: result.events.find(event => event.id === 'pullrequestreview-90')?.kind,
      forbidden: forbidden.map(url => activityFragmentURL(url, key)), failedLogin, failedFragment };
  }, html());
  assert.equal(parserChecks.fragments.length, 2);
  assert.deepEqual(parserChecks.associations, ['pullrequestreview-90', 'pullrequestreview-90']);
  assert.equal(parserChecks.kind, 'changes_requested');
  assert.deepEqual(parserChecks.forbidden, [null, null, null, null]);
  assert.equal(parserChecks.failedLogin, true); assert.equal(parserChecks.failedFragment, true);
  await send({ type: 'setLabel', key: 'demo-org/project#101', labelId: 'wait-review', selected: true });
  events = comment(1, 'demo-alex', { time: '2020-01-01T00:00:00Z' });
  await syncFixture();
  await page.locator('[data-watch-label="wait-review"]').check();
  await until(async () => (await send({ type: 'getActivity' })).targets['demo-org/project#101']?.lastChecked, 'First check never completed');
  let activity = await send({ type: 'getActivity' });
  assert.equal(activity.targets['demo-org/project#101'].error, '');
  assert.equal(activity.items.length, 0, 'Old history must not notify');
  events += comment(2, 'demo-alex', { kind: 'review', children: comment(3, 'demo-alex', { kind: 'reply' }) });
  events += comment(4, 'demo-me') + comment(5, 'helper[bot]');
  await send({ type: 'checkActivity' });
  await until(async () => (await send({ type: 'getActivity' })).items.length === 1, 'New review was not detected');
  activity = await send({ type: 'getActivity' });
  assert.equal(activity.items[0].kind, 'approved'); assert.equal(activity.items[0].count, 1);
  await until(async () => (await worker.evaluate(() => globalThis.desktopAlerts.length)) === 1, 'Desktop notification was not called');
  await page.goto(base + '/notifications.html');
  await page.waitForSelector('.notification-item.unread');
  assert.match(await page.locator('.notification-count').textContent(), /1/);
  assert.match(await page.locator('.notification-title').getAttribute('href'), /#pullrequestreview-2$/);
  await send({ type: 'checkActivity' });
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await send({ type: 'getActivity' })).items.length, 1, 'Repeat poll duplicated notification');
  await page.getByRole('button', { name: 'Mark as read', exact: true }).click();
  await until(async () => await page.locator('.notification-item.unread').count() === 0, 'Read did not persist');
  assert.deepEqual((await send({ type: 'get' })).pullRequests['demo-org/project#101'], ['wait-review']);
  events += comment(6, 'demo-sam', { kind: 'reply' }); pagination = true;
  await send({ type: 'checkActivity' });
  await until(async () => (await send({ type: 'getActivity' })).items.length === 3, 'Reply or paginated comment missing');
  assert.ok((await worker.evaluate(() => globalThis.activityRequests)).some(url => url.includes('/timeline?')));
  await page.goto(base + '/tasks.html'); await page.waitForSelector('.task-new-activity');
  assert.equal(await page.locator('.task-new-activity').textContent(), 'New activity · 2');
  await page.goto(base + '/notifications.html'); await page.waitForSelector('.notification-item');
  await page.getByRole('button', { name: 'Unread', exact: true }).click();
  assert.equal(await page.locator('.notification-item').count(), 2);
  await page.getByRole('button', { name: 'Mark all as read', exact: true }).click();
  await until(async () => await page.locator('.notification-item').count() === 0, 'Mark all read did not update filter');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  status = 403;
  await send({ type: 'checkActivity' });
  await until(async () => (await send({ type: 'getActivity' })).targets['demo-org/project#101'].error.includes('403'), 'Request failure was hidden');
  assert.equal((await send({ type: 'getActivity' })).items.length, 3);
  assert.equal(await page.locator('#monitor-errors').isVisible(), true);
  const beforeRetry = (await send({ type: 'getActivity' })).targets['demo-org/project#101'];
  assert.ok(beforeRetry.nextCheck > Date.now(), 'Failed requests must back off');
  status = 200;
  await send({ type: 'checkActivity' });
  await until(async () => !(await send({ type: 'getActivity' })).targets['demo-org/project#101'].error, 'Manual retry did not bypass the delay');
  assert.equal((await send({ type: 'getActivity' })).items.length, 3, 'Recovery duplicated notifications');
  assert.equal(await page.locator('#show-more').isVisible(), false);
  const commit = (sha, actor) => `<div class="TimelineItem"><div class="TimelineItem-badge"><svg class="octicon octicon-git-commit"></svg></div><div class="TimelineItem-body">${actor ? `<a data-test-selector="commits-avatar-stack-avatar-link" href="/${actor}"><img alt="@${actor}"></a>` : ''}<a class="markdown-title" title="Clarify retry behavior" href="/demo-org/project/pull/101/commits/${sha}">Clarify retry behavior</a><relative-time datetime="2020-01-01T00:00:00Z"></relative-time></div></div>`;
  events += commit('a'.repeat(40), 'demo-alex') + commit('b'.repeat(40), 'DEMO-ME') + commit('c'.repeat(40), '') + commit('d'.repeat(40), 'apps/helper');
  await send({ type: 'checkActivity' });
  await until(async () => (await send({ type: 'getActivity' })).items.length === 4, 'Other author’s commit was not detected');
  activity = await send({ type: 'getActivity' });
  const commits = activity.items.filter(item => item.kind === 'commit');
  assert.equal(commits.length, 1); assert.equal(commits[0].actor, 'demo-alex');
  assert.ok(commits[0].url.endsWith('/commits/' + 'a'.repeat(40)));
  assert.equal(commits[0].summary, 'Clarify retry behavior');
  assert.ok(commits[0].at > Date.now() - 60000, 'Old authored dates must not hide newly arrived commits');
  await until(async () => (await worker.evaluate(() => globalThis.desktopAlerts)).some(alert => alert.options.title.includes('New commit')), 'Commit desktop alert was not dispatched');
  await send({ type: 'checkActivity' });
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await send({ type: 'getActivity' })).items.length, 4, 'Commit polling duplicated alerts');
  status = 429;
  await send({ type: 'checkActivity' });
  await until(async () => (await send({ type: 'getActivity' })).cooldownUntil > Date.now(), '429 did not start a global cooldown');
  assert.equal(await page.locator('#monitor-cooldown').isVisible(), true);
  assert.match(await page.locator('#monitor-cooldown').textContent(), /All activity checks are paused until/);
  assert.equal(await page.locator('#check-now').isDisabled(), true);
  assert.match((await send({ type: 'getActivity' })).targets['demo-org/project#101'].error, /rate-limited/);
  const countBeforeCooldownRetry = (await worker.evaluate(() => globalThis.activityRequests)).length;
  const blocked = await send({ type: 'checkActivity' });
  assert.equal(blocked.checking, false); assert.ok(blocked.retryAt > Date.now());
  assert.equal((await worker.evaluate(() => globalThis.activityRequests)).length, countBeforeCooldownRetry);
  await page.reload(); await page.locator('#monitor-cooldown:not([hidden])').waitFor();
  assert.equal(await page.locator('#check-now').isDisabled(), true);
  assert.equal((await send({ type: 'getActivity' })).items.length, 4, 'Rate limiting must preserve existing notifications');
  await mkdir(join(root, 'test-results'), { recursive: true });
  await page.screenshot({ path: join(root, 'test-results/notifications.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Notification actions overflow on mobile');
  await page.screenshot({ path: join(root, 'test-results/notifications-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1320, height: 950 });
  const mirror = await context.newPage(); await mirror.goto(base + '/notifications.html');
  await mirror.waitForSelector('.notification-item');
  const requestsBeforeClear = (await worker.evaluate(() => globalThis.activityRequests)).length;
  const readRow = page.locator('.notification-item:not(.unread)').first();
  const removedId = await readRow.getAttribute('data-id');
  await readRow.getByRole('button', { name: 'Clear', exact: true }).click();
  await until(async () => (await send({ type: 'getActivity' })).items.length === 3, 'Single clear failed');
  assert.equal((await send({ type: 'getActivity' })).items.some(item => item.id === removedId), false);
  await until(async () => await mirror.locator('.notification-item').count() === 3, 'Clear did not sync to another tab');
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  assert.equal(await page.locator('.notification-item').count(), 2);
  assert.equal(await page.locator('.notification-status').first().textContent(), 'Read · pending');
  await page.getByLabel('Select shown', { exact: true }).check();
  assert.equal(await page.locator('#notification-selected-count').textContent(), '2 selected');
  await page.screenshot({ path: join(root, 'test-results/notifications-selection.png'), fullPage: true });
  // A failed save must keep the records and selection available for retry.
  await page.evaluate(() => {
    globalThis.originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = message => message.type === 'clearActivity'
      ? Promise.resolve({ ok: false, error: 'Fixture clear failed' }) : globalThis.originalSendMessage(message);
  });
  await page.getByRole('button', { name: 'Clear selected', exact: true }).click();
  await page.getByText('Fixture clear failed', { exact: true }).waitFor();
  assert.equal(await page.locator('.notification-item').count(), 2);
  assert.equal(await page.locator('.notification-select:checked').count(), 2);
  await page.evaluate(() => { chrome.runtime.sendMessage = globalThis.originalSendMessage; });
  await page.getByRole('button', { name: 'Clear selected', exact: true }).click();
  await until(async () => (await send({ type: 'getActivity' })).items.length === 1, 'Bulk clear failed');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.locator('.notification-item.unread').waitFor();
  assert.equal(await page.locator('.notification-item').count(), 1, 'Clearing read records must preserve the unread notification');
  await page.locator('.notification-item.unread').getByRole('button', { name: 'Clear', exact: true }).click();
  await until(async () => (await send({ type: 'getActivity' })).items.length === 0, 'Unread clear failed');
  assert.equal(await page.locator('.notification-count').isVisible(), false);
  assert.equal(await page.locator('#notification-selection').isVisible(), false);
  assert.deepEqual((await send({ type: 'get' })).pullRequests['demo-org/project#101'], ['wait-review']);
  assert.equal(Object.keys((await send({ type: 'getActivity' })).targets).length, 1, 'Clearing must preserve monitoring');
  assert.equal((await worker.evaluate(() => globalThis.activityRequests)).length, requestsBeforeClear, 'Clearing must not request GitHub');
  await page.reload(); await page.locator('#notification-empty:not([hidden])').waitFor();
  assert.equal(await page.locator('.notification-item').count(), 0, 'Cleared records returned after reload');
  await mirror.close();
  // Bulk clearing is limited to visible records and the active PR filter.
  const seeded = await send({ type: 'getActivity' });
  seeded.items = Array.from({ length: 55 }, (_, index) => ({ id: `fixture-${index}`, key: index < 52 ? 'demo-org/project#101' : 'demo-org/other#9',
    title: `Example notification ${index}`, actor: 'demo-alex', kind: 'comment', at: Date.now() - index * 1000,
    url: `https://github.com/demo-org/project/pull/101#issuecomment-${index}`, summary: 'Example feedback', count: 0, read: index % 2 === 0 }));
  await worker.evaluate(data => chrome.storage.local.set({ githubTaskTrackerActivity: data }), seeded);
  await until(async () => await page.locator('.notification-item').count() === 50, 'Initial page must show only 50 notifications');
  await page.getByLabel('Select shown', { exact: true }).check();
  assert.equal(await page.locator('#notification-selected-count').textContent(), '50 selected');
  await page.getByRole('button', { name: 'Unread', exact: true }).click();
  assert.equal(await page.locator('#notification-selected-count').textContent(), '0 selected', 'Changing filters must reset the selection');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByLabel('Select shown', { exact: true }).check();
  await page.getByRole('button', { name: 'Clear selected', exact: true }).click();
  await until(async () => (await send({ type: 'getActivity' })).items.length === 5, 'Bulk clear removed records beyond the visible page');
  await page.evaluate(() => { location.hash = new URLSearchParams({ pr: 'demo-org/project#101' }).toString(); });
  await until(async () => await page.locator('.notification-item').count() === 2, 'PR filter did not apply');
  await page.getByLabel('Select shown', { exact: true }).check();
  await page.getByRole('button', { name: 'Clear selected', exact: true }).click();
  await until(async () => (await send({ type: 'getActivity' })).items.length === 3, 'PR-scoped clear failed');
  assert.ok((await send({ type: 'getActivity' })).items.every(item => item.key === 'demo-org/other#9'), 'PR-scoped clear affected another PR');
  await page.locator('#clear-pr').click();
  await page.waitForSelector('.notification-item');
  await page.getByLabel('Select shown', { exact: true }).check();
  await page.getByRole('button', { name: 'Clear selected', exact: true }).click();
  await until(async () => (await send({ type: 'getActivity' })).items.length === 0, 'Final batch clear failed');

  await page.screenshot({ path: join(root, 'test-results/notifications-empty.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Mobile page overflows');
  await send({ type: 'setLabel', key: 'demo-org/project#101', labelId: 'wait-review', selected: false });
  assert.equal(Object.keys((await send({ type: 'getActivity' })).targets).length, 0);
  assert.equal((await send({ type: 'getActivity' })).items.length, 0, 'Untracking restored cleared history');
  assert.deepEqual(errors, []);
  console.log('Notifications: opt-in baseline, review grouping, bot/self filtering, desktop dispatch, deduplication, unread state, pagination, error reporting, task markers, global 429 cooldown, single/bulk clearing, failure recovery, cross-tab sync and responsive layout passed.');
} finally { await context?.close(); await rm(profile, { recursive: true, force: true }); }
