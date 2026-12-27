const { chromium } = await import(process.env.GTT_PLAYWRIGHT_MODULE || 'playwright');
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const profile = await mkdtemp(join(tmpdir(), 'gtt-issues-'));
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', executablePath: process.env.GTT_CHROME_EXECUTABLE, headless: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`], viewport: { width: 1320, height: 950 }
  });
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  const key = 'demo/project#issue-42';
  const url = 'https://github.com/demo/project/issues';
  const comment = { node: { __typename: 'IssueComment', databaseId: 77, createdAt: '2026-01-02T00:00:00Z',
    author: { login: 'sam', __typename: 'User' }, body: 'Fixed in the next release.' } };
  const issue = { number: 42, updatedAt: '2026-01-02T12:00:00Z', title: 'Fix a typo', author: { login: 'alex' }, state: 'CLOSED',
    timelineItems: { edges: [comment] }, backTimelineItems: { edges: [comment] } };
  const payload = { issueViewerRoute: { data: { repository: { issue } } } };
  const detail = `<meta name="user-login" content="viewer"><script type="application/json" data-target="react-app.embeddedData">${JSON.stringify({ payload })}</script>
    <div data-testid="sidebar-labels-section">Labels</div>`;
  const list = `<ul>${[42, 43].map(number => `<li><h3><a data-testid="issue-listitem-title-link" href="${url}/${number}">Issue ${number}</a></h3></li>`).join('')}</ul>`;
  let alternate = '<h1>Sign in</h1>';
  await context.route('https://github.com/**', route => route.fulfill({ contentType: 'text/html',
    body: route.request().url() === url + '/42' ? detail : route.request().url() === url + '/43' ? alternate : list }));
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const base = worker.url().replace('/src/background.js', '');
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForSelector(`[data-gtt="${key}"]`);
  const tasks = await context.newPage();
  await tasks.goto(base + '/tasks.html');
  const send = operation => tasks.evaluate(async operation => {
    const response = await chrome.runtime.sendMessage({ scope: 'github-task-tracker', ...operation });
    if (!response.ok) throw Error(response.error);
    return response.data;
  }, operation);
  for (const target of [key, 'demo/project#41']) {
    await send({ type: 'setLabel', key: target, labelId: 'wait-review', selected: true });
  }
  await page.goto(url + '#private-label=wait-review');
  await page.locator('li').last().waitFor({ state: 'hidden' });
  assert.ok(await page.locator('li').first().isVisible());
  await page.goto(url + '/42');
  await page.waitForSelector(`[data-testid="sidebar-labels-section"] + [data-gtt="${key}"]`);
  await tasks.selectOption('#type-filter', 'issue');
  await tasks.locator('.task-state[data-state="closed"]').waitFor();
  assert.equal(await tasks.locator('#task-rows tr').count(), 1);
  assert.equal(await tasks.locator('.task-title').textContent(), issue.title);
  assert.equal(await tasks.locator('.task-title').getAttribute('href'), url + '/42');
  assert.equal(await tasks.locator('.task-files, .task-error:visible').count(), 0);
  assert.equal(await tasks.locator('#context-sort').textContent(), 'Last updated');
  assert.match(await tasks.locator('.base-name').textContent(), /^2026-01-0[23]$/);
  await tasks.click('[data-sort="updatedAt"]');
  assert.equal(await tasks.locator('#sort-field').inputValue(), 'updatedAt');
  assert.equal(await tasks.locator('#context-column').evaluate(button => button.parentElement.ariaSort), 'descending');
  const trigger = tasks.locator('.task-add-label');
  await trigger.click();
  const before = await trigger.elementHandle();
  await send({ type: 'setLabel', key, labelId: 'pending-self', selected: true });
  await tasks.waitForFunction(button => !button.isConnected, before);
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
  assert.equal(await tasks.locator('#add-labels-target').textContent(), 'demo/project issue #42');
  await tasks.keyboard.press('Escape');
  await tasks.waitForFunction(() => document.activeElement === document.querySelector('.task-add-label'));
  await tasks.click('.task-note');
  await tasks.fill('#note-text', 'Follow up');
  await tasks.click('#save-note');
  await tasks.waitForSelector('#note-dialog', { state: 'hidden' });
  assert.equal((await send({ type: 'get' })).notes[key], 'Follow up');
  await tasks.selectOption('#type-filter', 'pr');
  assert.equal(await tasks.locator('#task-rows tr').getAttribute('data-key'), 'demo/project#41');
  assert.equal(await tasks.locator('#context-sort').textContent(), 'Base branch');
  assert.equal(await tasks.locator('#sort-field').inputValue(), 'title');
  const snapshot = await tasks.evaluate(async key => {
    const { loadPRActivity } = await import('./src/pr-activity.js');
    return loadPRActivity(key);
  }, key);
  assert.equal(snapshot.events.length, 1);
  assert.equal(snapshot.events[0].url, url + '/42#issuecomment-77');
  assert.equal(snapshot.events[0].actor, 'sam');
  await send({ type: 'setLabel', key: 'demo/project#issue-43', labelId: 'wait-review', selected: true });
  await tasks.selectOption('#type-filter', 'issue');
  const row = tasks.locator('[data-key="demo/project#issue-43"]');
  await row.locator('.task-retry').waitFor();
  assert.equal((await row.innerText()).split('#43').length, 2);
  alternate = `<script data-target="react-app.embeddedData">{}</script>
    <meta property="og:url" content="${url}/43">
    <h1><bdi data-testid="issue-title">Check links</bdi><span>#43</span></h1>
    <span data-testid="header-state" data-status="open">Backlog</span>
    <meta property="og:author:username" content="github-actions">
    <a data-testid="issue-body-header-author">GitHub Actions (bot)</a>`;
  await row.locator('.task-retry').click();
  await row.locator('.task-state[data-state="open"]').waitFor();
  assert.equal(await row.locator('.task-title').textContent(), 'Check links');
  assert.equal(await row.locator('.author-name').textContent(), 'github-actions');
  assert.equal(await row.locator('.base-name').textContent(), '—');
  assert.equal(await row.locator('.task-number').isVisible(), true);
  assert.equal(await row.locator('.task-error').isVisible(), false);
  await tasks.evaluate(async ({ alternate, issue, key }) => {
    const { parsePRMetadata } = await import('./src/pr-metadata.js');
    let rejected = false;
    try { parsePRMetadata(alternate, key); } catch (error) { rejected = error.message.includes('different issue'); }
    if (!rejected) throw Error('Accepted a different issue');
    const payload = { preloadedQueries: [{ result: { data: { repository: { issue } } } }] };
    const html = `<script data-target="react-app.embeddedData">${JSON.stringify({ payload })}</script>`;
    if (parsePRMetadata(html, key).title !== issue.title) throw Error('Missing preloaded issue');
  }, { alternate, issue, key });
  const results = await tasks.evaluate(async ({ key, issue, comment }) => {
    const { loadPRActivity, parseActivityHTML } = await import('./src/pr-activity.js');
    const { parsePRMetadata } = await import('./src/pr-metadata.js');
    const base = 'https://github.com/demo/project/issues/42';
    const viewer = '<meta name="user-login" content="viewer">';
    const next = page => `<div data-testid="timeline-crawler-pagination"><a rel="next noreferrer" href="/demo/project/issues/42?timeline_page=${page}">Next</a></div>`;
    const page = (ids, totalCommentsCount = 3) => {
      const edges = ids.map(databaseId => ({ node: { ...comment.node, databaseId } }));
      const data = { repository: { issue: { ...issue, totalCommentsCount, timelineItems: { edges }, backTimelineItems: null } } };
      return viewer + `<script data-target="react-app.embeddedData">${JSON.stringify({ payload: { issueViewerRoute: { data } } })}</script>`;
    };
    const visited = [];
    const read = pages => loadPRActivity(key, async url => {
      visited.push(url);
      return { ok: true, url, text: async () => pages[Number(new URL(url).searchParams.get('timeline_page'))] };
    });
    const snapshot = await read([page([1, 3]) + next(1), page([1, 2]) + next(2), page([2, 3])]);
    const failures = [];
    for (const pages of [
      [page([1])],
      [page([1]) + next(1), page([2]) + next(1)],
      [page([1]) + next(1), page([2, 3]).replace('content="viewer"', 'content="another"')],
      [page([1]) + next(1).replace('/demo/project/', '/other/project/')],
      [page([1]) + next(1).replace('timeline_page=1', 'timeline_page=1&extra=1')]
    ]) {
      try { await read(pages); } catch (error) { failures.push(error.message); }
    }
    const header = `<h1><span><bdi data-testid="issue-title">Fix #123</bdi></span><span> &nbsp;<!-- --><span>#42</span> </span></h1>
      <a data-testid="issue-body-header-author" href="/Tyriar">Daniel Imms (Tyriar)</a>`;
    const html = viewer + header + `<ol data-testid="issue-timeline-container"><li>
      <div data-testid="comment-viewer-outer-box-abc">
        <div data-testid="comment-header" id="issuecomment-123">
          <a data-testid="avatar-link" href="/sam">Sam (sam)</a>
          <relative-time>on Oct 3, 2026</relative-time>
        </div>
        <div data-testid="markdown-body">Hello<a rel="next" href="?timeline_page=9">link</a></div>
      </div></li></ol>`;
    const dom = parseActivityHTML(html, key);
    const states = ['issueOpened', 'issueClosed', 'issueClosedNotPlanned'].map(status =>
      parsePRMetadata(header + `<span data-testid="header-state" data-status="${status}"></span>`, key).state);
    try { parsePRMetadata(header.replace('#42', '#43'), key); } catch (error) { failures.push(error.message); }
    const empty = page([], 0).replace('"timelineItems":{"edges":[]}', '"timelineItems":null');
    return { states, failures, events: snapshot.events.map(event => event.id).sort(), visited: visited.slice(0, 3),
      base, dom, empty: parseActivityHTML(empty, key).events };
  }, { key, issue, comment });
  assert.deepEqual(results.states, ['open', 'closed', 'closed']);
  assert.deepEqual(results.events, ['issuecomment-1', 'issuecomment-2', 'issuecomment-3']);
  assert.deepEqual(results.visited, [results.base, results.base + '?timeline_page=1', results.base + '?timeline_page=2']);
  assert.deepEqual(results.empty, []);
  assert.equal(results.dom.metadata.author, 'Tyriar');
  assert.equal(results.dom.metadata.updatedAt, null);
  assert.equal(results.dom.events[0].actor, 'sam');
  assert.equal(results.dom.events[0].at, null);
  assert.deepEqual(results.dom.fragments, []);
  assert.equal(results.failures.length, 6);
  [/only 1 of 3/, /repeated/, /account changed/, /pagination link/, /pagination link/, /different issue/]
    .forEach((pattern, index) => assert.match(results.failures[index], pattern));
  assert.deepEqual(errors, []);
  console.log('PASS: issue list, filtering, sidebar, task details, notes and comment deduplication.');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
