# Privacy

GitHub Task Tracker has no server, telemetry, analytics, advertisements, account, or GitHub token. It never modifies GitHub's public labels, issues, PRs, comments, or projects.

## What is stored

- Your label definitions (ID, name, and color).
- Notification label preferences, activity identifiers and timestamps used to avoid duplicate alerts, and the GitHub username used for each monitored task.
- Up to 500 notifications awaiting follow-up, including PR and issue titles, actor usernames, comment excerpts, activity URLs, and read status.
- Repository names, PR and issue numbers, and the IDs of labels you assign to them.
- Private plain-text notes, up to 2,000 characters per task, including for tasks with no remaining labels. Tasks without labels are hidden from My tasks; their notes reappear if a label is added again. Notes are included in JSON backups and never sent to GitHub.

The extension reads PR and issue links in GitHub's native PR and issue lists and the URL of individual PR Conversation and issue detail pages to match them to your assignments. It adds a separate private section below the public Labels section in the sidebar. It stores data in `chrome.storage.local` in your current browser profile. Extension pages and the service worker access storage; content scripts request data through internal extension messaging. No data is synchronized by this extension to other devices.

## Native task filtering

The private filter only hides nonmatching task rows already rendered by GitHub. It does not request or cache additional PR and issue titles, authors, avatars, or states. Clicking GitHub's ordinary pagination links loads the next GitHub page normally and retains the private filter.

Private label definitions and assignments are not uploaded. The filter ID is stored in a URL fragment (`#private-label=…`), which is not sent in HTTP requests. No third-party backend or GitHub API is used. Filtering on personal lists also includes the clicked task's repository in that local fragment.

## My tasks details

Opening **My tasks** reads GitHub HTML pages for the locally tracked PRs and issues on the currently displayed task page (or all matching tasks for metadata sorting), using your browser session. Those read-only requests obtain the title, author username, and status, plus the target branch for PRs or the last update time for issues. They do not send private label names or assignments to GitHub. Up to four requests run concurrently. Details are considered fresh for five minutes; older details stay visible while background updates run. Up to 500 tracked task details are also kept in that tab's session storage to support reloads and discarded-tab recovery. This session cache is separate from permanent label storage and is not included in JSON backups. Closing the tab normally ends its cache session; browser session/tab restoration may restore it. Cached details are never uploaded by the extension. Failed or inaccessible tasks remain in the index by repository and number, with a loading error and retry option.

My tasks loads these details for its index. Opt-in activity monitoring also reads PR and issue titles as described below. Native task lists and individual task label controls do not fetch task metadata. All locally tracked tasks in the current browser profile are eligible for the task index; current GitHub access determines whether details can be read.

## Activity notifications

Enabling **Notify** for a private label lets the background worker read GitHub conversation HTML for tasks carrying that label, using your current browser login. It checks every five minutes while Chrome runs, with one request at a time, at least two seconds apart, and up to 20 tasks per cycle. For PRs, it may also request GitHub timeline or review thread fragments. Failed checks back off for up to one hour. A 429 (or a 403 with a Retry-After header) pauses the entire activity monitor for at least five minutes and honors any longer server-requested wait. The cooldown and request pacing timestamps persist locally across worker and browser restarts; manual checks cannot bypass the cooldown. Thread and timeline fragment requests permit the browser to revalidate its HTTP cache when supported by GitHub. No private label names, notes, or notification preferences are sent to GitHub. No token, GitHub API, or third-party server is used.

For issues, the extension reads comments from the issue HTML and follows GitHub’s Next links for additional timeline pages of the same issue. It stores comment IDs locally to avoid duplicate notifications. If exact comment times are missing, the first successful check records existing IDs without alerting.

A hidden extension document parses the returned HTML with DOMParser. GitHub scripts are never executed and returned markup is not inserted into the extension's visible pages. Other people's visible reviews, comments, and newly detected commits produce local notifications; recognized bots and the signed-in user's own activity are filtered out. Commit monitoring stores commit SHAs for deduplication and compares the primary linked GitHub author, rather than the push operator. Commits without a linked author are skipped. Private pending reviews by other users cannot be read. Changing GitHub accounts pauses previously established monitoring for those tasks until the original account is restored.

Task activity snapshots, notification preferences, and notification history are stored separately from labels and notes and are excluded from JSON backups. Removing a monitored label stops future checks for tasks with no other monitored labels; already received notifications remain. The Notifications tab keeps up to 500 inbox records awaiting follow-up. Reading a record retains it. Clear and Clear selected remove the chosen inbox records and dismiss corresponding desktop alerts without changing private labels or monitoring settings. Activity identifiers used for deduplication are retained so cleared activity does not trigger another notification. Uninstalling removes this local data.

Desktop alerts display the repository, task number, title, and actor username through Chrome's system notification integration. These details may appear on screen or in the operating system's notification center according to your system settings. The extension also keeps an unread badge and in-app history when banners are silenced.

## What “private” means

Labels and notes are not published to GitHub or shared with collaborators. Labels displayed in a page may be visible to someone viewing your screen, screenshots, or other software able to read your browser's rendered page. Local storage and exported JSON backups are not encrypted by this extension. Someone with access to your browser profile can access the data.

This version does not separate data by signed-in GitHub account: all GitHub accounts used in the same browser profile share the same local labels. Use separate Chrome profiles if you need separate data.

## Backup and deletion

Use **Export JSON** to download your own backup. Backups include repository names and PR and issue numbers. **Import JSON** validates the file and previews its contents before you explicitly replace existing data. Removing a label also removes its assignments. Uninstalling the extension removes its local storage. Reloading or updating the same installed extension preserves data; loading a copy from a new folder may give it a different identity and separate storage.

## Permissions

- `storage`: saves your private label definitions, assignments, notes, notification preferences, activity snapshots, and notification history.
- `alarms`: schedules background activity checks.
- `notifications`: delivers system notifications and opens the matching feedback when clicked.
- `offscreen`: parses GitHub HTML in a hidden extension document without requiring an open GitHub tab.
- Host access to `https://github.com/*`: allows My tasks to read PR and issue HTML for the title, author, status, and PR base branch, and opt-in monitoring to read issue pages and their timeline pagination, PR conversations, and PR timeline and review thread fragments. No GitHub API or other host is contacted for these details.
- A content script on `https://github.com/*`: reads PR and issue links and the current PR or issue URL, and displays label controls in supported lists and PR Conversation and issue detail sidebars. The broad page match lets the extension follow GitHub's navigation without requiring a page reload. It only adds controls to these supported routes.

No GitHub API, additional hosts, clipboard access, history access, or remote code are used.
