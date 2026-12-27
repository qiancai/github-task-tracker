import { taskInfo } from './model.js';

export function parsePRMetadata(html, key) {
  return readTaskDocument(new DOMParser().parseFromString(html, 'text/html'), key).metadata;
}

// GitHub sometimes renders a display name followed by the login in parentheses.
export function githubLogin(link) {
  const href = link?.getAttribute('href') || '';
  const profile = href.match(/^(?:https:\/\/github\.com)?\/(?:apps\/)?([\w-]+)\/?$/i);
  if (profile) return profile[1];
  const text = link?.textContent.trim() || '';
  return text.match(/\(([\w-]+)\)$/)?.[1] || text;
}

function readIssueDocument(doc, { number, url }) {
  let data;
  for (const script of doc.querySelectorAll('script[data-target="react-app.embeddedData"]')) {
    let payload;
    try { payload = JSON.parse(script.textContent)?.payload; }
    catch { continue; }
    const route = payload?.issueViewerRoute;
    const queries = route?.preloadedQueries ?? payload?.preloadedQueries;
    const candidates = [route?.data?.repository?.issue, payload?.data?.repository?.issue];
    if (Array.isArray(queries)) {
      for (const query of queries) candidates.push(query?.result?.data?.repository?.issue);
    }
    data = candidates.find(item => Number(item?.number) === Number(number));
    if (data) break;
    if (candidates.some(item => item?.number)) throw new Error('GitHub returned a different issue.');
  }

  // The signed-in page can render the issue header without the same embedded payload.
  const canonical = doc.querySelector('meta[property="og:url"]')?.content?.replace(/\/$/, '').toLowerCase();
  const header = doc.querySelector('[data-testid="issue-title"]');
  const heading = header?.closest('h1')?.cloneNode(true);
  heading?.querySelector('[data-testid="issue-title"]')?.remove();
  const headerNumber = (heading || header?.nextElementSibling)?.textContent.match(/#\s*(\d+)\b/)?.[1];
  if ((canonical && canonical !== url) || (headerNumber && headerNumber !== number)) {
    throw new Error('GitHub returned a different issue.');
  }
  const ogTitle = doc.querySelector('meta[property="og:title"]')?.content;
  const marker = ` · Issue #${number} · `;
  const title = data?.title?.trim() || header?.textContent.trim()
    || (ogTitle?.includes(marker) ? ogTitle.slice(0, ogTitle.lastIndexOf(marker)).trim() : '');
  if (!title) throw new Error('Issue details are unavailable. Check access and retry.');
  const author = data?.author?.login || doc.querySelector('meta[property="og:author:username"]')?.content
    || githubLogin(doc.querySelector('[data-testid="issue-body-header-author"]'));
  const badge = doc.querySelector('[data-testid="header-state"]');
  const status = (data?.state || badge?.dataset.status || badge?.textContent || '').trim().toLowerCase();
  const state = ['open', 'issueopened'].includes(status) ? 'open'
    : ['closed', 'issueclosed', 'issueclosednotplanned'].includes(status) ? 'closed' : 'unknown';
  // Creation and comment times are not reliable substitutes for an issue's last update.
  const updatedAt = Date.parse(data?.updatedAt || doc.querySelector('meta[property="article:modified_time"]')?.content);
  return { issue: data || {}, metadata: {
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : null,
    title: title.slice(0, 500), author: author.trim().slice(0, 100), base: '',
    state
  } };
}

export function readTaskDocument(doc, key) {
  const info = taskInfo(key);
  if (info.issue) return readIssueDocument(doc, info);
  const { number } = info;
  let data;
  const embedded = doc.querySelector('script[data-target="react-app.embeddedData"]');
  if (embedded) {
    try {
      data = JSON.parse(embedded.textContent).payload?.pullRequestsLayoutRoute?.pullRequest;
    } catch { /* Legacy pages can still provide the visible header fields. */ }
  }
  if (data && Number(data.number) !== Number(number)) throw new Error('GitHub returned a different PR.');
  const title = typeof data?.title === 'string' ? data.title : doc.querySelector('.js-issue-title')?.textContent;
  if (!title?.trim()) throw new Error('PR details are unavailable. Open the PR to check access, then retry.');
  const author = typeof data?.author?.login === 'string' ? data.author.login
    : doc.querySelector('meta[property="og:author:username"]')?.content || doc.querySelector('.gh-header-meta .author')?.textContent;
  // Base is the merge target, not the contributor's head/source branch.
  const base = typeof data?.baseBranch === 'string' ? data.baseBranch
    : doc.querySelector('.base-ref .css-truncate-target, .base-ref')?.textContent;
  let state = typeof data?.state === 'string' ? data.state.toLowerCase() : 'unknown';
  if (!data) for (const value of ['merged', 'closed', 'open', 'draft']) {
    if (doc.querySelector(`.gh-header-meta .State--${value}`)) { state = value; break; }
  }
  if (!['open', 'closed', 'merged', 'draft'].includes(state)) state = 'unknown';
  return { metadata: {
    title: title.trim().slice(0, 500),
    author: typeof author === 'string' ? author.trim().slice(0, 100) : '',
    base: typeof base === 'string' ? base.trim().slice(0, 255) : '',
    state
  } };
}

export async function loadPRMetadata(key, signal) {
  const url = new URL(taskInfo(key).url);
  const response = await fetch(url.href, {
    credentials: 'include', headers: { Accept: 'text/html' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
  });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}. Check access or retry.`);
  const final = new URL(response.url);
  if (final.origin !== url.origin || final.pathname.replace(/\/$/, '').toLowerCase() !== url.pathname) {
    throw new Error('GitHub redirected this request. Open it to check access, then retry.');
  }
  return parsePRMetadata(await response.text(), key);
}
