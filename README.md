# Instagram Unfollower Finder

A small Chrome extension that tells you **who quietly unfollowed you** on Instagram, and **who doesn't follow you back**.

Everything runs in your own browser with your own Instagram login. There is no server, no account and no tracking. Your data never leaves your computer.

> Not affiliated with, endorsed by or connected to Instagram or Meta.

## What it shows

| List                   | Meaning                                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Unfollowed**         | Accounts that followed at one scan and were gone at the next. This also catches people who blocked you or deleted/deactivated their account. |
| **Not following back** | Accounts you follow that don't follow you.                                                                                                   |
| **Fans**               | Followers you don't follow back.                                                                                                             |
| **History**            | Every follow and unfollow detected between scans, with the date.                                                                             |

Unfollows can only be detected **from your second scan on**, because the first scan is the baseline. Scan, say, once a day or once a week, and you will see everyone who left in between.

It scans the account you are logged in with. Scanning other accounts is not supported at the moment, because Instagram no longer answers the profile lookup it would need (see [How it works](#how-it-works)).

## Install (developer mode)

The extension is not in the Chrome Web Store. Load it unpacked:

1. Download or clone this repository.
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the repository folder (the one containing `manifest.json`).
5. Pin the extension and click its icon to open the dashboard.

Works in Chrome 120+ and other Chromium browsers (Edge, Brave, Arc).

## Usage

1. Log in to [instagram.com](https://www.instagram.com) in the same browser.
2. Click the extension icon. The dashboard opens.
3. Click **Start scan** and keep the dashboard and the Instagram tab open until it finishes. The extension finds your account through your login; there is nothing to type.

An account with 1,500 followers and 1,500 following takes roughly **5 to 8 minutes**. That is deliberate (see below).

## Keeping your account safe

Instagram limits how fast its API may be used. If you push too hard, it temporarily blocks requests or asks you to verify your account. The extension is built to stay well below that:

- **Human pace:** 2.5 to 5 seconds between requests, plus a 25 to 45 second break every 10 requests.
- **Backs off when told to:** if Instagram says "please wait", the extension waits 1.5, then 4, then 10 minutes, and runs at half speed for the rest of the scan. After the last wait it stops instead of pushing on.
- **No hanging:** a request that gets no answer within 30 seconds is treated like a "please wait".
- **Stops on "Try Again Later" blocks** right away, because retrying only extends them.
- **Only the requests instagram.com itself makes** when you open your follower and following lists. Nothing else.
- **Never retries a checkpoint:** if Instagram asks you to confirm your account, the scan stops right away.
- **Hard cap** of 200 requests per scan. A 1,500/1,500 account needs about 60.
- **Re-scan warning** if you scan the same account again within an hour.
- **Read-only:** it never follows, unfollows, likes or changes anything.

Recommended: scan at most a few times a day. Very large accounts (10k+) are not a target for this tool.

### No false alarms

A partial follower list would make people look like unfollowers who never left. So a scan is **not** used for unfollow detection when:

- Instagram stopped the list before saying "no more pages", or
- more than 15% of your followers (and at least 25 accounts) seem to have left at once, which almost always means an incomplete list rather than a mass exodus.

In both cases the old baseline is kept and a warning is shown. Just scan again later.

## How it works

```
dashboard (extension page)                 instagram.com tab
  scan loop, pacing, retries   ── message ──▶  content script
  stores results locally       ◀── JSON ─────  same-origin GET /api/v1/...
```

- The dashboard runs the scan logic. For every request it asks a tiny content script in an open instagram.com tab to do the actual `GET`, so the request carries your normal Instagram session, just like the website's own requests do. If no Instagram tab is open, one is opened in the background.
- Your account id comes from the `ds_user_id` cookie of your Instagram login.
- The content script only allows the two read-only endpoints below.
- Results are stored in `chrome.storage.local` on your machine, keyed by your account id. **Delete saved data** removes them.

Endpoints used (Instagram's internal web API, not an official API). These are the same requests instagram.com makes when you open your follower and following lists:

| Purpose            | Endpoint                                                    |
| ------------------ | ----------------------------------------------------------- |
| Lists, 50 per page | `GET /api/v1/friendships/<id>/following/` and `/followers/` |

Endpoints that stopped working for web requests (checked December 2026), and are therefore not used: `users/web_profile_info/` (answers with a 404 page) and `users/<id>/info/` (answers 429). Because of that there is no profile lookup, so other accounts can't be scanned, and list sizes are only known from your previous scan.

Permissions: `storage` (save results), `scripting` (inject the content script into the Instagram tab), and host access to `https://www.instagram.com/*` only.

## Project layout

```
manifest.json
src/
  background.js          opens/focuses the dashboard on icon click
  content/content.js     request proxy inside the instagram.com tab
  core/                  plain scripts shared by extension, tests and canary
    errors.js            typed errors (rate limit, auth, checkpoint, API changed, ...)
    schema.js            validates every Instagram response
    api.js               API client, maps HTTP responses to errors
    pacing.js            delays, bursts, back-off
    scan.js              the scan flow (fully dependency-injected)
    diff.js              not-following-back, unfollow detection, history
  dashboard/             the UI
test/                    node:test unit tests and synthetic fixtures
scripts/
  check-extension.mjs    static checks (manifest, files, icons, MV3 rules)
  canary.mjs             live check against the real API
.github/workflows/
  ci.yml                 tests + checks on every push and PR
  api-canary.yml         daily live API check
```

No build step and no dependencies. You only need Node 22+ for the tests.

```bash
npm test         # unit tests
npm run check    # extension structure checks
```

## Detecting API changes (CI)

Instagram can change its internal API at any time. Two layers catch that:

1. **Every response is validated** (`src/core/schema.js`). If a field the extension needs is missing or has changed type, the scan stops with "Instagram probably changed its internal API" instead of showing wrong results.
2. **Daily live canary** (`.github/workflows/api-canary.yml`) makes 2 requests to the real API with a session cookie and runs the same validators. If it fails, GitHub emails you about the failed workflow.

The unit tests in `ci.yml` run against synthetic fixtures. They prove the logic is right, but they cannot notice an Instagram change. Only the canary can.

### Setting up the canary

The canary needs a logged-in Instagram session. **Use a secondary account, not your main one.** Logins from GitHub's data-center IPs can look suspicious to Instagram and may trigger a security check on that account.

1. Log in to instagram.com with the secondary account.
2. Open DevTools → Application → Cookies → `https://www.instagram.com`, and copy the values of `sessionid`, `ds_user_id` and `csrftoken`.
3. In your GitHub repository: **Settings → Secrets and variables → Actions → New repository secret**
    - Name: `IG_COOKIE`
    - Value: `sessionid=…; ds_user_id=…; csrftoken=…`
4. Make sure the secondary account has at least one follower and follows at least one account. The canary reads the first page of both lists of that account.
5. Run the workflow once by hand: **Actions → Instagram API canary → Run workflow**.

Without the secret, the canary is skipped with a notice and never fails.

When the canary fails, the log says why:

- `Instagram API changed: …` → the extension needs an update (see `schema.js` / `api.js`).
- `The IG_COOKIE session is not accepted` → log in again and update the secret. The API itself may be fine.
- `Rate limited` → run it again later.

Secrets are not exposed to pull requests from forks, and scheduled workflows only run on the default branch.

## Limitations

- Needs you to be logged in to Instagram in the browser.
- Only the logged-in account can be scanned.
- Instagram sometimes hides a few accounts from follower lists (for example restricted or deactivated accounts), so counts can differ slightly from the profile.
- "Unfollowed" cannot tell an unfollow apart from a block or a deleted account.
- Automated access is against Instagram's terms of use. This tool is read-only and slow on purpose, but use it at your own risk.
- Instagram's internal API can change without notice. The canary tells you when it does.

## License

[MIT](LICENSE)
