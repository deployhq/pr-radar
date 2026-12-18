---
tags:
  - pull request
  - CI/CD
  - code review
  - notifications
  - deployment
companies:
  - DeployHQ
platforms:
  - GitHub
  - GitLab
  - Bitbucket
  - Chrome
  - Firefox
frameworks:
  - React
  - TypeScript
  - Tailwind CSS
  - Vite
technologies:
  - TypeScript
  - React
  - Tailwind CSS
  - Vite
  - GraphQL
---
# PR Radar

[![GitHub stars](https://img.shields.io/github/stars/deployhq/pr-radar?style=social)](https://github.com/deployhq/pr-radar)
[![Featured on Chrome Web Store](https://img.shields.io/badge/Chrome%20Web%20Store-Featured-4285F4?logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/hkombgibegjffiadmekpiabdakkoidmh)
[![Chrome Web Store](https://img.shields.io/chrome-web-store/users/hkombgibegjffiadmekpiabdakkoidmh?label=Chrome%20users)](https://chromewebstore.google.com/detail/hkombgibegjffiadmekpiabdakkoidmh)
[![Firefox Add-on](https://img.shields.io/amo/users/pr-radar-by-deployhq?label=Firefox%20users)](https://addons.mozilla.org/en-US/firefox/addon/pr-radar-by-deployhq/)
[![License: MIT](https://img.shields.io/github/license/deployhq/pr-radar)](LICENSE)

**One dashboard for every pull request across GitHub, GitLab, and Bitbucket.** CI status, code reviews, deployments, and notifications — right from your browser toolbar. No tab required.

<p>
  <a href="https://chromewebstore.google.com/detail/hkombgibegjffiadmekpiabdakkoidmh"><img src="https://img.shields.io/badge/Install_for_Chrome-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Install for Chrome" /></a>
  <a href="https://addons.mozilla.org/en-US/firefox/addon/pr-radar-by-deployhq/"><img src="https://img.shields.io/badge/Install_for_Firefox-FF7139?style=for-the-badge&logo=firefoxbrowser&logoColor=white" alt="Install for Firefox" /></a>
  <a href="https://microsoftedge.microsoft.com/addons/detail/pr-radar-pr-dashboard-/angljeebomgmgepfiglbedjljgjnenhl"><img src="https://img.shields.io/badge/Install_for_Edge-0078D4?style=for-the-badge&logo=microsoftedge&logoColor=white" alt="Install for Edge" /></a>
</p>

<img width="1119" height="623" alt="PR Radar dashboard showing PRs from GitHub, GitLab, and Bitbucket with CI status badges" src="https://github.com/user-attachments/assets/f70cbb13-89d3-4f20-adf4-0c22e21f5fb4" />

Free and open source, by [DeployHQ](https://www.deployhq.com/?utm_source=pr-radar&utm_medium=github&utm_campaign=readme). [Learn more →](https://www.deployhq.com/features/pr-radar)

## Why PR Radar

- **Multi-provider** — GitHub, GitLab, and Bitbucket in one view. No more juggling tabs.
- **No backend** — Your tokens stay on your device. All API calls go directly from your browser to the platform APIs.
- **Privacy-first** — No analytics, no tracking, no accounts. Just a browser extension.
- **Free and open source** — MIT licensed, free forever. No premium tier, no feature gates.

## Features

- **Unified PR dashboard** — See all open PRs across your repos in one popup
- **Multi-platform** — GitHub, GitLab, and Bitbucket support
- **CI status at a glance** — Know instantly if your checks passed, failed, or are running
- **Unresolved comments** — Accurate count of unresolved review threads
- **Deployment previews** — See deployment status and click through to environment URLs
- **Sound & desktop notifications** — Get alerted when CI finishes, no tab required
- **Review tracking** — See which PRs need your review, and which you've already reviewed. Narrow the Review tab to PRs assigned to you, or to unassigned PRs nobody has claimed yet
- **AI summaries** *(Chrome)* — Optional on-device TL;DR under each PR and a digest of unresolved review threads, powered by Chrome's built-in AI. Runs locally — nothing leaves your browser. Firefox and Edge aren't affected (the option appears disabled with an explanation)
- **Merge from dashboard** — Merge PRs directly with a confirm step (all platforms)
- **Pinned repos** — Star your favorite repos so their PRs always appear at the top
- **Stale PR detection** — Old PRs are dimmed with a nudge to close them (configurable)
- **Background polling** — Works without any tab open, using a personal access token
- **Toolbar badge** — Icon shows pass/fail/running count at a glance
- **Instant load** — Cached data shown immediately, refreshes in background
- **Keyboard shortcuts** — Navigate PRs with `j`/`k`, open with `o`, switch tabs with `1`/`2`/`3`, search with `/`, press `?` for the full list
- **DeployHQ integration** — Optionally connect your [DeployHQ](https://www.deployhq.com/?utm_source=pr-radar&utm_medium=github&utm_campaign=readme) account to deploy directly from the dashboard with server selection
- **Privacy-first** — Your token stays on your device. No backend, no tracking

## Install

### Chrome

[Install from Chrome Web Store](https://chromewebstore.google.com/detail/hkombgibegjffiadmekpiabdakkoidmh) — free, no account required.

### Firefox

[Install from Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/pr-radar-by-deployhq/) — free, no account required.

### Edge

[Install from Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/pr-radar-pr-dashboard-/angljeebomgmgepfiglbedjljgjnenhl) — free, no account required.

### Other Chromium browsers

PR Radar works on any Chromium-based browser — including Brave, Arc, Opera, Vivaldi, and Perplexity. Just install from the [Chrome Web Store](https://chromewebstore.google.com/detail/hkombgibegjffiadmekpiabdakkoidmh).

### Manual install (development)

```bash
git clone https://github.com/deployhq/pr-radar.git
cd pr-radar
npm install
npm run build           # Chrome (default)
npm run build:firefox   # Firefox
npm run build:edge      # Edge
```

**Chrome**: Open `chrome://extensions/` → Enable Developer mode → Load unpacked → select `dist/`

**Firefox**: Open `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → select `dist-firefox/manifest.json`

**Edge**: Open `edge://extensions/` → Enable Developer mode → Load unpacked → select `dist-edge/`

## Setup

1. Click the PR Radar icon in your toolbar
2. Choose a platform to connect (GitHub, GitLab, or Bitbucket)
3. Create a token using the link provided — required scopes are listed in the connect form
4. Paste the token and connect — you're taken straight to the dashboard
5. Go to **Watched Repos** and select the repos you want to monitor
6. Done — your PRs appear instantly

### GitHub

- Create a **classic** personal access token (fine-grained tokens may miss org repos)
- Required scopes: `repo` + `read:org` (pre-filled via the setup link)
- If your org uses SSO, authorize the token for that org after creating it

### GitLab

- Create a personal access token
- Required scopes: `api` + `read_user` (pre-filled via the setup link)

### Bitbucket

- Create an Atlassian API token and enter your email + token
- Required scopes: `read:user:bitbucket`, `read:workspace:bitbucket`, `read:repository:bitbucket`, `read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`

## For Teams

PR Radar works best when your whole team uses it. Share the install link so everyone sees the same review inbox, CI status, and comment threads.

[Install PR Radar →](https://chromewebstore.google.com/detail/hkombgibegjffiadmekpiabdakkoidmh)

## How it works

PR Radar polls platform APIs in the background at a configurable interval (default: 60 seconds). When it detects a CI status change on one of your PRs, it sends a desktop notification and plays a sound.

The popup shows cached data instantly and refreshes in the background — no loading spinners.

### What you see per PR

| Info | GitHub | GitLab | Bitbucket |
|------|--------|--------|-----------|
| CI status | Check Runs + Commit Status | Pipeline status | Pipelines API |
| Unresolved comments | GraphQL `reviewThreads` | Discussion notes | Inline comments |
| Review state | Reviews API | Approvals + discussions | Participants |
| Deployment | Deployments API | Deployments by SHA | — |
| Conflicts | GraphQL mergeable | API field | — |
| Draft detection | API field | API field | — |

### Toolbar badge

| Badge | Meaning |
|-------|---------|
| Green number | PRs with CI passed |
| Red number | PRs with CI failed |
| Blue `...` | CI running |
| Clear | No active PRs |
| Gray `?` | Polling error |

Stale PRs are excluded from the badge count.

## DeployHQ Integration (optional)

PR Radar works perfectly on its own — the DeployHQ integration is entirely opt-in. If you use [DeployHQ](https://www.deployhq.com/?utm_source=pr-radar&utm_medium=github&utm_campaign=readme) for deployments, you can connect your account to:

- **Deploy from the dashboard** — Click Deploy on any PR whose repo matches a DeployHQ project, pick a server or server group, and confirm
- **See deployment status** — A persistent badge shows which server a PR's revision is deployed to, linking directly to the DeployHQ dashboard

To set up: go to **Settings > Accounts > DeployHQ > Connect**, enter your account slug, email, and API key (found in DeployHQ > Settings > Security), and click Connect.

## Settings

- **Desktop notifications** — Toggle on/off
- **Sound alerts** — Choose from Ding, Bell, or Chime
- **Poll interval** — 30s, 1m, 2m, or 5m
- **Stale PR threshold** — Dim PRs older than 14/30/45/60/90 days (or never)
- **Test button** — Verify notifications and sound work

## Tech stack

- TypeScript, React 19, Tailwind CSS 4
- Vite 8 with [vite-plugin-web-extension](https://vite-plugin-web-extension.aklinker1.io/)
- Chrome Manifest V3
- GitHub REST + GraphQL, GitLab REST, Bitbucket REST APIs

## Development

```bash
npm run dev              # Chrome dev (watch mode)
npm run dev:firefox      # Firefox dev (watch mode)
npm run build            # Chrome production build
npm run build:firefox    # Firefox production build
npm run build:edge       # Edge production build
npm run lint             # ESLint
npm run typecheck        # TypeScript check
npm test                 # Run tests
npm run test:watch       # Run tests in watch mode
```

## Accessibility

PR Radar is built with accessibility in mind:

- **Keyboard navigation** — All interactive elements are reachable and operable via keyboard
- **Screen reader support** — ARIA labels, roles, and live regions throughout the UI
- **Semantic HTML** — Proper tab, switch, and checkbox roles; `aria-expanded` for collapsible sections
- **Status announcements** — Loading states, refresh status, and error messages use `aria-live` regions
- **Descriptive labels** — All form inputs, icon-only buttons, and status badges have accessible names
- **Decorative icons hidden** — Emoji and unicode icons are marked `aria-hidden` with text alternatives provided

## Privacy

- Your personal access tokens are stored locally in `chrome.storage.local`
- Tokens are never synced across devices or sent to any server
- All API calls go directly from your browser to the platform APIs
- No analytics, no tracking, no backend

## License

MIT

---

Made with <3 by [DeployHQ](https://www.deployhq.com/?utm_source=pr-radar&utm_medium=github&utm_campaign=readme) — automated deployments made simple.
