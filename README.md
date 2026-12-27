# GitHub Task Tracker

A Chrome extension for tracking pull requests (PRs) and issues with private labels and notes. Add labels such as **Wait for review** or **Ready to merge** directly on GitHub, then find your tracked tasks across repositories in **My tasks**.

Your labels and notes stay in your browser. No GitHub token, backend, or cloud sync is required, and the extension does not change a repository's public labels.

![Private labels in GitHub's PR list](docs/screenshots/github-list.png)

## Install

Requires Chrome 120 or later. No build or `npm install` is needed.

1. Download or clone this repository to a permanent folder.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`.
4. Refresh any open GitHub tabs.

Keep the folder in place. After updating the source, click **Reload** on the extension's card, then refresh your GitHub tabs. Reload the existing extension to preserve your data; uninstalling removes it.

## Use

1. **Label a PR or issue.** On a repository’s **Pull requests** or **Issues** list, click **+** beside a title. On an issue or a PR’s **Conversation** page, look for **Private labels** below **Labels**. Select labels or choose **+ Create label**. Changes save immediately in this browser.
2. **Find your tasks.** Click the extension’s toolbar icon to open **My tasks**. Filter by type, label, or repository. Click a title to open it on GitHub. Only PRs have a **Files** link and a base branch. Select **Issues** to see **Last updated** in place of **Base branch**. Click the column header to sort by update time, newest first. Hover over a date for the local time. A dash means GitHub did not provide an update time.
3. **Keep a note.** In My tasks, click **Add note**, enter your text, and click **Save note**.

Click **×** beside a label to remove it from a task. To rename labels, change colors, or back up your data, open **Labels & backup** from My tasks.

![My tasks across repositories](docs/screenshots/my-tasks.png)

## More ways to work

- **Filter on GitHub:** click a private label to show matching tasks on the current GitHub page. Clear the filter to show all rows again. Other pages may contain more matches; GitHub's counts and bulk actions still include hidden rows.
- **Edit labels in My tasks:** click **+** on a row, or select tasks and click the **Private labels** column header. Check labels to add them, uncheck to remove them, then click **Apply labels**. Untouched labels keep their assignments. Selection applies only to the current page.
- **Reorder labels:** drag a label's left-hand six-dot handle in **Labels & backup** or a picker, or focus the handle and press **Alt + ↑ / ↓**. The order saves immediately and is shared across pickers.
- **Update task details:** click **Refresh** in My tasks. Unavailable tasks remain listed with a retry option.

Closed issues and closed or merged PRs stay tracked. Removing the last label removes a task from My tasks, even if it has a note. The note is kept and reappears if you label the task again. Notes support up to 2,000 characters each.

Supported pages are repository issue lists, issue detail pages, repository PR lists, personal PR lists (including assigned, mentioned, and review-requested), and PR **Conversation** pages with a Labels sidebar on `github.com`. GitHub Enterprise domains and the **Files changed**, **Commits**, and **Checks** tabs do not have label controls.

## Activity notifications

Monitoring is **off by default** for every label, including new labels. Tasks with ordinary private labels are not monitored, and no activity polling alarm runs when there are no matching tasks.

Open **Labels & backup** and enable **Notify** beside any label whose tasks you want to watch, such as **Wait for review**. Applying that label starts monitoring; removing all monitored labels from a task stops it. Label renames keep the same notification setting.

While Chrome is running, the extension checks GitHub conversations every five minutes using your existing GitHub login. For issues, it follows GitHub’s timeline pagination and deduplicates comments across pages. If GitHub reports more comments than the extension can read, the check reports an error and preserves the previous snapshot. When a comment has no exact timestamp, the first successful check records its ID without alerting. Later checks use the detection time for new comments without timestamps. For PRs, it alerts you to other people's submitted reviews, inline comments/replies, Conversation comments, and newly detected commits by other linked GitHub authors. Your own activity and recognized bots are excluded. Review comments are grouped with their review when GitHub includes their relationship in the conversation HTML. Existing feedback from before monitoring began does not trigger alerts. The first successful check establishes the commit baseline, including after upgrading to commit monitoring. New commit SHAs then trigger alerts even if their authored dates are old. Commit identity uses the primary GitHub author shown in the timeline; it does not identify who pushed the branch. Commits without a linked GitHub author are skipped because their identity cannot be compared reliably.

- **Desktop alerts:** Chrome delivers notifications through your operating system. Enable Chrome notifications in your system settings; Focus / Do Not Disturb may silence banners. Click an alert to open the feedback and mark it as read.
- **Notifications tab:** view up to 500 notifications awaiting follow-up. Filter by All, Unread, or Read. Opening feedback marks it as read and keeps it in the inbox as **Read · pending**. Use **Clear** when handled, or select notifications and choose **Clear selected**. **Select shown** applies only to the currently displayed records, up to 50 initially; changing filters clears the selection. Clearing removes inbox records and dismisses their desktop alerts, while preserving private labels, monitoring settings, and activity deduplication data. Already detected activity is not re-notified after clearing. Remaining history stays after a task stops being monitored.
- **My tasks:** Tasks with unread feedback show a **New activity** link. The Notifications tab and extension icon display an unread count.
- **Check status:** the Notifications tab shows recent checks and per-task errors. **Check now** requests another cycle, including failed tasks, but cannot bypass a GitHub rate-limit cooldown. Automatic retries start at five minutes and increase up to one hour. A 429 pauses all monitoring requests, including checks triggered by reloads or new labels. The cooldown is at least five minutes, increases after repeated rate limits, and honors a longer `Retry-After` header. The Notifications tab shows when checks can resume. If you change GitHub accounts, monitoring of previously checked tasks pauses until you switch back.

No GitHub tab needs to stay open. Browser shutdown, device sleep, offline periods, and Chrome scheduling can delay checks; the next successful check detects feedback since monitoring began. Each cycle checks up to 20 tasks one request at a time, at least two seconds apart, rotating through larger watch lists. Only feedback visible to your GitHub account can be detected; another reviewer's private pending review is not visible.

Monitoring reads GitHub HTML, including recognized timeline pagination and thread fragments. Fragment requests allow browser cache revalidation when GitHub supplies cache validators; monitoring does not skip threads based only on previously seen comments. If GitHub changes its conversation layout, checks can require an extension update. Very large conversations (more than 100 additional pages or fragments) produce an explicit error instead of advancing the saved activity snapshot. Notification settings and history stay local and are not included in JSON backups.

After updating an existing installation, reload the extension in `chrome://extensions` and accept the added permissions if Chrome asks. The new permissions are `alarms` (background checks), `notifications` (system alerts), and `offscreen` (HTML parsing without opening tabs).

## Backup and restore

Open **Labels & backup** and click **Export JSON** to save your labels, assignments, label order, and notes.

To restore, choose **Import JSON**, review the preview, and click **Replace current data**. **Import replaces your current data**, so export a backup first if you want to keep it. Invalid files leave current data unchanged.

Backups support up to 100 labels and 10,000 total PR and issue records, with a maximum import size of 5 MB.

## Privacy and storage

Labels and notes are stored locally in your Chrome profile and are not uploaded. They persist across browser restarts but are removed when you uninstall the extension. All GitHub accounts used in one Chrome profile share the same data.

My tasks reads PR and issue details from GitHub using your browser session. It caches those details separately from your labels and notes; the cache is not included in backups.

Local data and exported backups are not encrypted by the extension. Private labels and notes can appear in screenshots or be seen by anyone with access to your screen or browser profile. See the [privacy policy](PRIVACY.md) for details.

## Development

The extension uses Manifest V3 and plain JavaScript, with no runtime dependencies. Node.js 20 or later is needed for checks and packaging; packaging also requires the system `zip` command.

```sh
npm test          # Run data, messaging, and storage regression tests
npm run check     # Check the manifest, assets, and JavaScript syntax
npm run package   # Create dist/github-task-tracker-0.1.0.zip
```

### Browser tests and screenshots

Browser tests use Playwright, a temporary Chrome profile, and local GitHub fixtures. No signed-in account is required.

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
npm run test:browser
```

To reuse an existing installation, set `GTT_PLAYWRIGHT_MODULE` to its absolute module path and `GTT_CHROME_EXECUTABLE` to a Chrome for Testing executable. Test screenshots are saved to `test-results/`.

Run `npm run screenshots` with the same setup to regenerate the README images. These use fictional PRs, repositories, contributors, and placeholder avatars; external requests are blocked. Keep documentation screenshots free of real PR data and private labels.

GitHub's DOM can change, so also check the extension on GitHub before a release. If controls stop appearing, report the page URL and Chrome version, with a screenshot that contains no sensitive information.

### Source layout

```text
manifest.json        Extension registration and permissions
src/model.js         Schema, validation, and data operations
src/background.js    Serialized storage operations and tab updates
src/content.js       GitHub PR and issue list and sidebar integration
src/filter-view.js   Native PR and issue list filtering
src/label-order.js   Shared label drag and keyboard ordering
src/label-picker.js  Shared picker styles, icons, and positioning
tasks.html           My tasks page
src/tasks.js         Task filters, sorting, notes, and live updates
src/tasks.css        My tasks styles
src/pr-metadata.js   PR and issue detail extraction from GitHub HTML
notifications.html  Notification inbox
src/activity-*.js   Monitoring, local activity state, and unread badges
src/pr-activity.js  Conversation activity extraction and pagination
src/offscreen.js    Hidden HTML parser for background checks
settings.html        Label management and backup page
src/settings.js      Settings behavior
src/settings.css     Settings styles
tests/               Unit and browser regression tests
```

## License

[MIT](LICENSE). An independent project, not affiliated with GitHub.
