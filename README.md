# Instagram Unfollower Finder

A Chrome extension that tells you **who quietly unfollowed you** on Instagram, and **who doesn't follow you back**.

Everything runs in your own browser with your own Instagram login. There is no server, no account and no tracking. Your data never leaves your computer.

> Not affiliated with, endorsed by or connected to Instagram or Meta.

## What it shows

| List                   | Meaning                                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Unfollowed**         | Accounts that followed at one scan and were gone at the next. This also catches people who blocked you or deleted/deactivated their account. |
| **Not following back** | Accounts you follow that don't follow you.                                                                                                   |
| **Fans**               | Followers you don't follow back.                                                                                                             |
| **History**            | Every follow and unfollow detected between scans.                                                                                            |

Unfollows can only be detected **from your second scan on**.

It scans the account you are logged in with.

## Install

The extension is not in the Chrome Web Store, so you install it in developer mode.

1. Download the `.zip` file from the **[latest release](https://github.com/StackOverflowIsBetterThanAnyAI/instagram-unfollower-finder/releases/latest)** (under **Assets**).
2. Extract the zip and move the extracted folder to a place where it can stay, for example `Documents\instagram-unfollower-finder`. Chrome loads the extension from this folder every time it starts, so don't delete or move it later.
3. Open `chrome://extensions` in Chrome.
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked** and select the extracted folder. It is the folder that directly contains `manifest.json`; if the zip created a folder inside a folder, pick the inner one.

Works in Chrome 120+ and other Chromium browsers (Edge, Brave, Arc).

## Usage

1. Log in to [instagram.com](https://www.instagram.com) in the same browser.
2. Click the extension icon. The dashboard opens.
3. Click **Start scan** and keep the dashboard and the Instagram tab open until it finishes. The extension finds your account through your login; there is nothing to type.

An account with 1,500 followers and 1,500 following takes roughly **5 to 8 minutes**.

## Keeping your account safe

Instagram limits how fast its API may be used. If you push too hard, it temporarily blocks requests or asks you to verify your account. The extension is built to stay well below that:

- **Human pace:** 2.5 to 5 seconds between requests, plus a 25 to 45 second break every 10 requests.
- **Backs off when told to:** if Instagram says "please wait", the extension waits 1.5, then 4, then 10 minutes, and runs at half speed for the rest of the scan. After the last wait it stops instead of pushing on.
- **Only the requests instagram.com itself makes** when you open your follower and following lists. Nothing else.
- **Never retries a checkpoint:** if Instagram asks you to confirm your account, the scan stops right away.
- **Hard cap** of 200 requests per scan.
- **Read-only:** it never follows, unfollows, likes or changes anything.

Recommended: scan at most a few times a day. Very large accounts (10k+) are not a target for this tool.

## Detecting API changes

Instagram can change its internal API at any time. The extension notices on the next scan:

- **Every response is validated** (`src/core/schema.js`). If a field the extension needs is missing or has changed type, the scan stops with "Instagram probably changed its internal API" instead of showing wrong results.
- **Errors explain themselves.** A removed endpoint, a login page instead of data or a rate limit each get their own message. The browser console (F12 on the dashboard) shows Instagram's raw answer, which is what you need to fix the extension.

The unit tests in `ci.yml` run on every push against synthetic fixtures. They prove the logic is right, but they cannot notice an Instagram change.

## Limitations

- Needs you to be logged in to Instagram in the browser.
- Only the logged-in account can be scanned.
- Instagram sometimes hides a few accounts from follower lists (for example restricted or deactivated accounts), so counts can differ slightly from the profile.
- "Unfollowed" cannot tell an unfollow apart from a block or a deleted account.
- Automated access is against Instagram's terms of use. This tool is read-only and slow on purpose, but use it at your own risk.
- Instagram's internal API can change without notice. The extension then stops with a clear message instead of showing wrong results.
