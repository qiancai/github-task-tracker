import { normalizeKey } from './model.js';
import { parsePRMetadata } from './pr-metadata.js';

export function prURL(key) {
  const [repo, number] = normalizeKey(key).split('#');
  return `https://github.com/${repo}/pull/${number}`;
}

// Only follow GitHub's read-only timeline/thread fragments for this repository.
export function activityFragmentURL(value, key) {
  const base = prURL(key);
  const [repo, number] = normalizeKey(key).split('#');
  const url = new URL(value, base);
  if (url.origin !== 'https://github.com' || url.username || url.password || url.hash) return null;
  const pathname = url.pathname.toLowerCase();
  const allowed = pathname === `/${repo}/pull/${number}/timeline`
    || pathname === `/${repo}/issues/${number}/timeline`
    || pathname === `/${repo}/timeline`
    || (pathname.startsWith(`/${repo}/pull/${number}/reviews/`)
      && /^\d+\/more_threads$/.test(pathname.slice(`/${repo}/pull/${number}/reviews/`.length)))
    || (pathname.startsWith(`/${repo}/pull/${number}/threads/`)
      && /^\d+$/.test(pathname.slice(`/${repo}/pull/${number}/threads/`.length)));
  return allowed ? url.href : null;
}

export function parseActivityHTML(html, key, fragment = false) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let metadata;
  let viewer;
  if (!fragment) {
    viewer = doc.querySelector('meta[name="user-login"]')?.content?.trim();
    if (!viewer) throw new Error('Sign in to GitHub in this Chrome profile, then check again.');
    metadata = parsePRMetadata(html, key);
    if (!doc.querySelector('.js-discussion, .discussion-timeline, .js-timeline-item, #js-timeline-progressive-loader, rails-partial[data-partial-name*="Timeline"]')) {
      throw new Error('GitHub’s conversation layout was not recognized. Monitoring needs an extension update.');
    }
  }
  if (fragment && !doc.querySelector('.js-timeline-item, .TimelineItem, .js-comment, review-thread-collapsible, turbo-frame')) {
    throw new Error('A GitHub conversation fragment could not be read completely. Open the PR to check access.');
  }
  const events = new Map();
  for (const element of doc.querySelectorAll('[id^="issuecomment-"], [id^="pullrequestreview-"], [id^="discussion_r"]')) {
    const id = element.id;
    if (!/^(issuecomment-\d+|pullrequestreview-\d+|discussion_r\d+)$/.test(id) || events.has(id)) continue;
    // Do not treat anchors, quoted links, or edit forms as activities.
    const author = element.querySelector('a.author');
    const time = element.querySelector(`a[href$="#${id}"] relative-time, a[href="#${id}"] relative-time, relative-time`);
    if (!author || !time) continue;
    const actor = author.textContent.trim();
    const at = Date.parse(time.getAttribute('datetime'));
    if (!actor || !Number.isFinite(at)) throw new Error('A GitHub activity is missing its author or timestamp.');
    const bot = author.getAttribute('href')?.startsWith('/apps/') || /\[bot\]$/i.test(actor)
      || /\[bot\]/i.test(element.querySelector('img.avatar, .TimelineItem-avatar img')?.alt || '')
      || [...(author.parentElement?.querySelectorAll('.Label') || [])].some(label => label.textContent.trim() === 'Bot');
    const review = id.startsWith('pullrequestreview-');
    const header = element.querySelector('.TimelineItem-body')?.textContent || '';
    const kind = review ? (/approved/i.test(header) ? 'approved' : /requested changes/i.test(header) ? 'changes_requested' : 'review')
      : id.startsWith('discussion_r') ? 'reply' : 'comment';
    const body = element.querySelector('.comment-body, .js-comment-body');
    const parentReview = element.parentElement?.closest('[id^="pullrequestreview-"]')?.id;
    events.set(id, { id, actor, at, bot: Boolean(bot), kind, reviewId: parentReview || (review ? id : null),
      summary: (body?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 350), url: `${prURL(key)}#${id}` });
  }
  const [repo, number] = normalizeKey(key).split('#');
  for (const item of doc.querySelectorAll('.TimelineItem')) {
    if (!item.querySelector('.TimelineItem-badge .octicon-git-commit')) continue;
    const link = [...item.querySelectorAll('a.markdown-title[href]')].find(anchor => {
      const url = new URL(anchor.getAttribute('href'), prURL(key));
      return url.origin === 'https://github.com' && url.pathname.toLowerCase().startsWith(`/${repo}/pull/${number}/commits/`);
    });
    if (!link) continue;
    const url = new URL(link.getAttribute('href'), prURL(key));
    const sha = url.pathname.split('/').pop();
    if (!/^[a-f0-9]{40,64}$/i.test(sha)) continue;
    // GitHub's first linked avatar identifies the primary commit author, not the person who pushed it.
    const author = item.querySelector('[data-test-selector="commits-avatar-stack-avatar-link"]');
    const actorPath = author?.getAttribute('href') || '';
    const actor = /^\/[a-zA-Z0-9-]+$/.test(actorPath) ? actorPath.slice(1) : '';
    const bot = actorPath.startsWith('/apps/') || /\[bot\]/i.test(author?.querySelector('img')?.alt || '');
    const at = Date.parse(item.querySelector('relative-time')?.getAttribute('datetime'));
    const id = `commit-${sha.toLowerCase()}`;
    events.set(id, { id, actor, bot, kind: 'commit', at: Number.isFinite(at) ? at : 0,
      summary: (link.getAttribute('title') || link.textContent).replace(/\s+/g, ' ').trim().slice(0, 350), url: url.href, reviewId: null });
  }
  const fragments = new Set();
  const fragmentReviews = {};
  for (const node of doc.querySelectorAll('include-fragment[src], .ajax-pagination-btn[href], .js-timeline-load-more[href], form.ajax-pagination-form[action], form.js-timeline-load-more[action], review-thread-collapsible[data-deferred-content-url]')) {
    let value = node.getAttribute('src') || node.getAttribute('href') || node.getAttribute('action') || node.getAttribute('data-deferred-content-url');
    if (node.tagName === 'FORM') {
      if ((node.getAttribute('method') || 'get').toLowerCase() !== 'get') throw new Error('GitHub’s conversation pagination no longer uses read-only requests.');
      const formURL = new URL(value, prURL(key));
      for (const input of node.querySelectorAll('input[type="hidden"][name]')) {
        if (input.name !== 'authenticity_token') formURL.searchParams.set(input.name, input.value);
      }
      value = formURL.href;
    }
    const url = activityFragmentURL(value, key);
    if (url) {
      fragments.add(url);
      const review = node.closest('[id^="pullrequestreview-"]')?.id;
      const reviewNumber = new URL(url).pathname.match(/\/reviews\/(\d+)\/more_threads$/)?.[1];
      if (review || reviewNumber) fragmentReviews[url] = review || `pullrequestreview-${reviewNumber}`;
    }
  }
  return { metadata, viewer, events: [...events.values()], fragments: [...fragments], fragmentReviews };
}

export async function loadPRActivity(key, fetcher = fetch, parser = parseActivityHTML) {
  const base = prURL(key);
  async function read(url, fragment) {
    const response = await fetcher(url, { credentials: 'include', cache: fragment ? 'no-cache' : 'no-store', headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}. Open the PR to check access, then retry.`);
    const final = new URL(response.url || url);
    const expected = new URL(url);
    if (final.origin !== expected.origin || final.pathname.replace(/\/$/, '').toLowerCase() !== expected.pathname.toLowerCase() || final.search !== expected.search) throw new Error('GitHub redirected the activity request. Open the PR to check your login and access.');
    const result = await parser(await response.text(), key, fragment);
    return result;
  }
  const first = await read(base, false);
  const events = new Map(first.events.map(event => [event.id, event]));
  const pending = first.fragments.map(url => ({ url, reviewId: first.fragmentReviews[url] }));
  const visited = new Set();
  while (pending.length) {
    const { url, reviewId } = pending.shift();
    if (visited.has(url)) continue;
    if (visited.size >= 100) throw new Error('This PR has too many conversation pages to check completely. Monitoring has not advanced.');
    visited.add(url);
    const part = await read(url, true);
    for (const event of part.events) {
      if (!event.reviewId && event.kind === 'reply' && reviewId) event.reviewId = reviewId;
      if (!events.has(event.id)) events.set(event.id, event);
    }
    pending.push(...part.fragments.filter(next => !visited.has(next)).map(next => ({ url: next, reviewId: part.fragmentReviews[next] || reviewId })));
    // Keep the worker alive while a long conversation is being paginated.
    if (globalThis.chrome?.runtime) await chrome.runtime.sendMessage({ scope: 'github-task-tracker-activity-progress' }).catch(() => {});
  }
  return { viewer: first.viewer, title: first.metadata.title, events: [...events.values()] };
}
