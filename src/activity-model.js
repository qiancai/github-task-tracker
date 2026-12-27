import { isIssue } from './model.js';

export const ACTIVITY_KEY = 'githubTaskTrackerActivity';
export const MAX_NOTIFICATIONS = 500;
export const activityState = () => ({ version: 1, labelIds: [], targets: {}, items: [], lastRun: 0, notificationError: '', cooldownUntil: 0, rateLimitFailures: 0, nextRequestAt: 0 });

export function reconcileTargets(activity, state, now = Date.now()) {
  activity.labelIds = activity.labelIds.filter(id => state.labels.some(label => label.id === id));
  const keys = new Set(Object.keys(state.pullRequests).filter(key => state.pullRequests[key].some(id => activity.labelIds.includes(id))));
  for (const key of Object.keys(activity.targets)) if (!keys.has(key)) delete activity.targets[key];
  for (const key of keys) if (!activity.targets[key]) {
    activity.targets[key] = { token: crypto.randomUUID(), since: now, seen: {}, viewer: '', lastChecked: 0, error: '', failures: 0, nextCheck: 0 };
  }
  return activity;
}

export const actionText = (kind, key = '') => ({ approved: 'approved the PR', changes_requested: 'requested changes', review: 'submitted a review', reply: 'added an inline comment or reply', comment: isIssue(key) ? 'commented on the issue' : 'commented on the PR', commit: 'added a commit' })[kind] || 'added feedback';

export function ingestActivity(activity, key, snapshot, now = Date.now()) {
  const target = activity.targets[key];
  if (!target) return [];
  if (target.viewer && target.viewer.toLowerCase() !== snapshot.viewer.toLowerCase()) {
    throw new Error(`Monitoring is paused: sign back in as ${target.viewer} (currently ${snapshot.viewer}).`);
  }
  // HTML-only comments can lack an exact timestamp. Establish their IDs before alerting.
  const issue = isIssue(key);
  const hadBaseline = target.issueBaseline;
  if (issue) target.issueBaseline = true;
  target.viewer = snapshot.viewer;
  const reviews = new Map(snapshot.events.filter(event => event.id.startsWith('pullrequestreview-')).map(event => [event.id, event]));
  const publishedAt = event => Math.max(event.at, reviews.get(event.reviewId)?.at || 0);
  const knownCommits = new Set(target.commitIds || []);
  const candidates = snapshot.events.filter(event => {
    if (!event.actor || event.bot || event.actor.toLowerCase() === snapshot.viewer.toLowerCase()) return false;
    if (Object.hasOwn(target.seen, event.id) && event.kind !== 'commit') return false;
    if (issue && event.at === null) {
      return hadBaseline && Number(event.id.slice('issuecomment-'.length)) > (target.prunedCommentId || 0);
    }
    return event.kind === 'commit'
      ? Array.isArray(target.commitIds) && !knownCommits.has(event.id)
      : publishedAt(event) >= target.since;
  });
  // Commit dates can predate their arrival on a PR (for example, cherry-picks).
  // Establish a separate baseline so existing commits never alert after enabling or upgrading.
  target.commitIds = [...new Set([...(target.commitIds || []), ...snapshot.events.filter(event => event.kind === 'commit').map(event => event.id)])].slice(-5000);
  const candidateIds = new Set(candidates.map(event => event.id));
  const groups = new Map();
  for (const event of candidates) {
    const groupId = event.reviewId || event.id;
    // Replies posted after an earlier review remain separate notifications.
    const review = reviews.get(event.reviewId);
    const group = review && candidateIds.has(review.id) && review.actor.toLowerCase() === event.actor.toLowerCase() ? groupId : event.id;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(event);
  }
  const created = [];
  for (const [group, events] of groups) {
    const event = events.find(item => item.id === group) || events[0];
    const item = { id: `${key}:${target.token}:${group}`, key, title: snapshot.title, actor: event.actor, kind: event.kind,
      at: event.kind === 'commit' || event.at === null ? now : Math.max(...events.map(item => item.at)), summary: event.summary, url: event.url,
      count: events.filter(item => item.kind === 'reply').length, read: false, receivedAt: now };
    created.push(item);
  }
  for (const event of snapshot.events) target.seen[event.id] = event.at === null ? target.seen[event.id] ?? now : publishedAt(event);
  // Bound persistent deduplication data without replaying old history after pruning.
  const seen = Object.entries(target.seen).sort((a, b) => b[1] - a[1]);
  if (seen.length > 5000) {
    // Undated comments cannot use the timestamp cutoff to suppress pruned history.
    if (issue) {
      for (const [id] of seen.slice(5000)) {
        target.prunedCommentId = Math.max(target.prunedCommentId || 0, Number(id.slice('issuecomment-'.length)));
      }
    }
    target.seen = Object.fromEntries(seen.slice(0, 5000));
    target.since = Math.max(target.since, seen[4999][1] + 1);
  }
  target.lastChecked = now;
  target.error = '';
  target.failures = 0;
  target.nextCheck = 0;
  activity.items = [...created, ...activity.items].sort((a, b) => b.at - a.at).slice(0, MAX_NOTIFICATIONS);
  return created;
}

// Clearing inbox records must preserve activity IDs used to prevent duplicate alerts.
export function clearActivityItems(activity, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_NOTIFICATIONS
    || ids.some(id => typeof id !== 'string' || !id.length || id.length > 2000)) {
    throw new Error('Select valid notifications to clear.');
  }
  const selected = new Set(ids);
  return activity.items.filter(item => !selected.has(item.id));
}
