import type { PullRequest, CIStatus, Message, PollError, PollErrorKind, Platform, RateLimitInfo } from '@/shared/types';
import { CI_STATUS_LABELS } from '@/shared/constants';
import { getSettings, getAccounts, getWatchedRepos, getCachedPRs, saveCachedPRs, setInstallDate, getDeployHQAccount, saveDeployHQAccount, getDeployHQRepoMapping, saveDeployHQRepoMapping, savePollErrors, saveRateLimits, getRateLimits, saveAccount, setWhatsNewSeenVersion, saveCachedAvailableRepos, setAvailableReposProgress } from '@/shared/storage';
import type { AvailableRepo } from '@/shared/storage';
import * as github from '@/shared/api/github';
import * as gitlab from '@/shared/api/gitlab';
import * as bitbucket from '@/shared/api/bitbucket';
import * as deployhq from '@/shared/api/deployhq';
import { isInReviewTab } from '@/shared/review';

const ALARM_NAME = 'pr-radar-poll';
const STATUS_CACHE_KEY = 'pr_radar_last_statuses';
const COMMENT_CACHE_KEY = 'pr_radar_last_comments';

// === Persisted status tracking ===
// Service workers get killed by Chrome — in-memory maps don't survive.
// Persist to chrome.storage so we can detect changes across restarts.

// Tracks the (status, headSha) we LAST NOTIFIED about per PR. Keying on the head SHA prevents
// re-notifying when a deployment workflow fires after CI on the same commit (passed → running →
// passed cycle). A new commit produces a new SHA, so genuine new events still notify.
interface NotifiedCIState {
  status: CIStatus;
  headSha?: string;
}

async function getLastStatuses(): Promise<Record<string, NotifiedCIState>> {
  const result = await chrome.storage.local.get(STATUS_CACHE_KEY);
  const raw = result[STATUS_CACHE_KEY] ?? {};
  // Migrate the old shape (Record<string, CIStatus>) into the new one. Old 'unknown' entries are
  // dropped so a stale failure sentinel doesn't trigger a one-off notify after the upgrade.
  const migrated: Record<string, NotifiedCIState> = {};
  for (const [id, value] of Object.entries(raw)) {
    if (typeof value === 'string') {
      if (value === 'unknown') continue;
      migrated[id] = { status: value as CIStatus };
    } else if (value && typeof value === 'object' && 'status' in (value as object)) {
      migrated[id] = value as NotifiedCIState;
    }
  }
  return migrated;
}

async function saveLastStatuses(statuses: Record<string, NotifiedCIState>): Promise<void> {
  await chrome.storage.local.set({ [STATUS_CACHE_KEY]: statuses });
}

function shouldNotifyCI(prev: NotifiedCIState, current: NotifiedCIState): boolean {
  // Legacy 'unknown' carried over from older clients — treat as no real signal.
  if (prev.status === 'unknown') return false;
  if (prev.status !== current.status) return true;
  // Same status: only treat it as a new event when both SHAs are known and differ.
  if (prev.headSha && current.headSha && prev.headSha !== current.headSha) return true;
  return false;
}

async function getLastCommentCounts(): Promise<Record<string, number>> {
  const result = await chrome.storage.local.get<Record<string, Record<string, number> | undefined>>(COMMENT_CACHE_KEY);
  return result[COMMENT_CACHE_KEY] ?? {};
}

async function saveLastCommentCounts(counts: Record<string, number>): Promise<void> {
  await chrome.storage.local.set({ [COMMENT_CACHE_KEY]: counts });
}

// === Lifecycle ===

chrome.runtime.onInstalled.addListener((details) => {
  setInstallDate();
  setupPolling();
  // Suppress the "what's new" banner for brand-new users — only people who
  // *update* into a release should see it.
  if (details.reason === 'install') {
    setWhatsNewSeenVersion(chrome.runtime.getManifest().version);
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    pollPRs();
  }
});

// === Available repos ===
// Fetching the full list of watchable repos is slow, so we do it here in the
// service worker (not the popup) and cache the result. Running it here means the
// fetch keeps going even after the popup closes. See issue #23.

let availableReposRefresh: Promise<void> | null = null;

async function doRefreshAvailableRepos(): Promise<void> {
  const accounts = await getAccounts();
  const repos: AvailableRepo[] = [];
  const failed: Platform[] = [];

  try {
    for (const account of accounts) {
      try {
        if (account.platform === 'github') {
          await setAvailableReposProgress({ platform: 'github' });
          const ghRepos = await github.getUserRepos(account.token, (org) =>
            setAvailableReposProgress({ platform: 'github', detail: org }),
          );
          for (const r of ghRepos) repos.push({ platform: 'github', fullName: r.full_name });
        } else if (account.platform === 'gitlab') {
          await setAvailableReposProgress({ platform: 'gitlab' });
          const glRepos = await gitlab.getUserProjects(account.token);
          for (const r of glRepos) repos.push({ platform: 'gitlab', fullName: r.path_with_namespace });
        } else if (account.platform === 'bitbucket') {
          await setAvailableReposProgress({ platform: 'bitbucket' });
          const bbRepos = await bitbucket.getUserRepositories(account.token);
          for (const r of bbRepos) repos.push({ platform: 'bitbucket', fullName: r.full_name });
        }
      } catch (err) {
        console.error(`[PR Radar] Failed to fetch repos for ${account.platform}:`, err);
        failed.push(account.platform);
      }
    }

    // Only surface an error when nothing loaded — a partial failure still shows
    // the repos we did get.
    const error = repos.length === 0 && failed.length > 0
      ? `Couldn't load repos for: ${failed.join(', ')}`
      : undefined;

    await saveCachedAvailableRepos({ repos, updatedAt: Date.now(), error });
  } finally {
    await setAvailableReposProgress(null);
  }
}

// Deduplicate concurrent refreshes: a popup reopened mid-fetch awaits the same
// in-flight run rather than kicking off a second one.
function refreshAvailableRepos(): Promise<void> {
  if (!availableReposRefresh) {
    availableReposRefresh = doRefreshAvailableRepos().finally(() => {
      availableReposRefresh = null;
    });
  }
  return availableReposRefresh;
}

chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
  if (message.type === 'POLL_NOW') {
    pollPRs().then(() => sendResponse({ done: true }));
    return true; // keep channel open for async sendResponse
  } else if (message.type === 'FETCH_AVAILABLE_REPOS') {
    refreshAvailableRepos().then(() => sendResponse({ done: true }));
    return true; // keep channel open for async sendResponse
  } else if (message.type === 'VERIFY_REPO') {
    const { platform, fullName } = message.payload;
    (async () => {
      const accounts = await getAccounts();
      const account = accounts.find((a) => a.platform === platform);
      if (!account) {
        sendResponse({ success: false, message: `Not connected to ${platform}` });
        return;
      }
      try {
        let canonical: string | null = null;
        if (platform === 'github') {
          canonical = (await github.getRepo(account.token, fullName))?.full_name ?? null;
        } else if (platform === 'gitlab') {
          canonical = (await gitlab.getProject(account.token, fullName))?.path_with_namespace ?? null;
        } else {
          canonical = (await bitbucket.getRepository(account.token, fullName))?.full_name ?? null;
        }
        if (!canonical) {
          sendResponse({ success: false, message: 'Repo not found or not accessible with your token' });
          return;
        }
        sendResponse({ success: true, fullName: canonical });
      } catch (err) {
        sendResponse({ success: false, message: err instanceof Error ? err.message : 'Verification failed' });
      }
    })();
    return true; // keep channel open for async sendResponse
  } else if (message.type === 'REFRESH_SETTINGS') {
    setupPolling();
  } else if (message.type === 'MERGE_PR') {
    const { platform, repoFullName, prNumber } = message.payload;
    (async () => {
      const accounts = await getAccounts();
      const account = accounts.find((a) => a.platform === platform);
      if (!account) {
        sendResponse({ success: false, message: 'Account not found' });
        return;
      }
      let result: { success: boolean; message: string };
      if (platform === 'github') {
        result = await github.mergePullRequest(account.token, repoFullName, prNumber);
      } else if (platform === 'gitlab') {
        result = await gitlab.mergeMergeRequest(account.token, repoFullName, prNumber);
      } else {
        result = await bitbucket.mergePullRequest(account.token, repoFullName, prNumber);
      }
      sendResponse(result);
      if (result.success) pollPRs(); // refresh data
    })();
    return true;
  } else if (message.type === 'DELETE_BRANCH') {
    const { platform, repoFullName, branch } = message.payload;
    (async () => {
      const accounts = await getAccounts();
      const account = accounts.find((a) => a.platform === platform);
      if (!account) {
        sendResponse({ success: false, message: 'Account not found' });
        return;
      }
      if (platform === 'github') {
        const result = await github.deleteBranch(account.token, repoFullName, branch);
        sendResponse(result);
      } else {
        sendResponse({ success: false, message: 'Not supported for this platform' });
      }
    })();
    return true;
  } else if (message.type === 'TEST_NOTIFICATION') {
    chrome.notifications.create(
      `pr-radar-test-${Date.now()}`,
      {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
        title: '\u2705 CI passed',
        message: 'deployhq/pr-radar #1 — This is a test notification',
      },
      (notificationId) => {
        if (chrome.runtime.lastError) {
          console.error('[PR Radar] Notification error:', chrome.runtime.lastError.message);
        } else {
          console.log('[PR Radar] Notification created:', notificationId);
        }
      },
    );
    const settings = getSettings();
    settings.then((s) => {
      if (s.soundEnabled) playSound(s.soundId, s.soundVolume);
    });
  } else if (message.type === 'TEST_DEPLOYHQ') {
    const { slug, email, apiKey } = message.payload;
    (async () => {
      const result = await deployhq.testConnection(slug, email, apiKey);
      if (result.success) {
        await saveDeployHQAccount({
          slug,
          email,
          apiKey,
          connected: true,
          accountName: result.accountName,
        });
      }
      sendResponse(result);
    })();
    return true;
  } else if (message.type === 'GET_DEPLOYHQ_SERVERS') {
    const { repoFullName } = message.payload;
    (async () => {
      const dhqAccount = await getDeployHQAccount();
      if (!dhqAccount?.connected) {
        sendResponse({ success: false, servers: [], message: 'DeployHQ not connected' });
        return;
      }
      const mapping = await getDeployHQRepoMapping();
      const permalink = mapping[repoFullName];
      if (!permalink) {
        sendResponse({ success: false, servers: [], message: 'No matching project' });
        return;
      }
      try {
        const servers = await deployhq.fetchServers(
          dhqAccount.slug, dhqAccount.email, dhqAccount.apiKey, permalink,
        );
        sendResponse({ success: true, servers });
      } catch (err) {
        sendResponse({ success: false, servers: [], message: err instanceof Error ? err.message : 'Failed to fetch servers' });
      }
    })();
    return true;
  } else if (message.type === 'CREATE_DEPLOYHQ_DEPLOYMENT') {
    const { repoFullName, serverIdentifier } = message.payload;
    (async () => {
      const dhqAccount = await getDeployHQAccount();
      if (!dhqAccount?.connected) {
        sendResponse({ success: false, message: 'DeployHQ not connected' });
        return;
      }
      const mapping = await getDeployHQRepoMapping();
      const permalink = mapping[repoFullName];
      if (!permalink) {
        sendResponse({ success: false, message: 'No matching project' });
        return;
      }
      const result = await deployhq.createDeployment(
        dhqAccount.slug, dhqAccount.email, dhqAccount.apiKey, permalink, serverIdentifier,
      );
      sendResponse(result);
      if (result.success) pollPRs();
    })();
    return true;
  } else if (message.type === 'GET_PR_THREADS') {
    const { platform, repoFullName, prNumber } = message.payload;
    (async () => {
      const accounts = await getAccounts();
      const account = accounts.find((a) => a.platform === platform);
      if (!account) {
        sendResponse({ success: false, threads: [], message: 'Account not found' });
        return;
      }
      try {
        let threads;
        if (platform === 'github') {
          threads = await github.fetchUnresolvedThreads(account.token, repoFullName, prNumber);
        } else if (platform === 'gitlab') {
          threads = await gitlab.fetchUnresolvedThreads(account.token, repoFullName, prNumber);
        } else {
          threads = await bitbucket.fetchUnresolvedThreads(account.token, repoFullName, prNumber);
        }
        sendResponse({ success: true, threads });
      } catch (err) {
        sendResponse({ success: false, threads: [], message: err instanceof Error ? err.message : 'Failed to fetch threads' });
      }
    })();
    return true;
  }
});

// === Polling setup ===

async function setupPolling() {
  const settings = await getSettings();
  const periodInMinutes = Math.max(settings.pollIntervalSeconds / 60, 0.5);

  await chrome.alarms.clear(ALARM_NAME);
  chrome.alarms.create(ALARM_NAME, { periodInMinutes });
}

// === Rate limit persistence ===

async function persistRateLimits(): Promise<void> {
  const current = await getRateLimits();
  const next: Record<Platform, RateLimitInfo | undefined> = { ...current };
  const gh = github.getLastRateLimit();
  if (gh) next.github = gh;
  const gl = gitlab.getLastRateLimit();
  if (gl) next.gitlab = gl;
  await saveRateLimits(next);
}

// === Error classification ===

function classifyError(err: unknown): { kind: PollErrorKind; status?: number; message: string } {
  const status = err && typeof err === 'object' && 'status' in err && typeof (err as { status: unknown }).status === 'number'
    ? (err as { status: number }).status
    : undefined;
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();

  if (status === 401) return { kind: 'auth', status, message };
  if (status === 403) {
    if (lower.includes('rate limit') || lower.includes('api rate limit exceeded')) {
      return { kind: 'rate_limit', status, message };
    }
    return { kind: 'forbidden', status, message };
  }
  if (status === 404) return { kind: 'not_found', status, message };
  if (status === 429) return { kind: 'rate_limit', status, message };
  if (status === 504 || status === 408) return { kind: 'timeout', status, message };
  if (status && status >= 500) return { kind: 'server', status, message };
  if (!status && (lower.includes('failed to fetch') || lower.includes('networkerror'))) {
    return { kind: 'network', message };
  }
  return { kind: 'unknown', status, message };
}

// === Main poll loop ===

async function pollPRs() {
  const accounts = await getAccounts();
  if (accounts.length === 0) {
    updateBadge('disconnected');
    return;
  }

  const watchedRepos = await getWatchedRepos();
  const enabledRepos = watchedRepos.filter((r) => r.enabled);

  if (enabledRepos.length === 0) {
    await saveCachedPRs([]);
    updateBadge('ok');
    return;
  }

  try {
    const allPRs: PullRequest[] = [];
    const pollErrors: PollError[] = [];

    for (const account of accounts) {
      const repos = enabledRepos.filter((r) => r.platform === account.platform);

      // Fetch user's GitHub teams once per poll so we can detect team-based
      // review requests (CODEOWNERS, team assignments) — PR API's
      // requested_reviewers only lists individual users.
      const githubTeams = account.platform === 'github'
        ? await github.getUserTeams(account.token).catch(() => [])
        : [];

      // Backfill Bitbucket userUuid for accounts saved before 0.5.3. Nicknames
      // are user-editable and can drift between /user and PR reviewer payloads,
      // so we match on uuid instead. Persist once so we don't re-fetch each poll.
      if (account.platform === 'bitbucket' && !account.userUuid) {
        try {
          const user = await bitbucket.getAuthenticatedUser(account.token);
          if (user.uuid) {
            account.userUuid = user.uuid;
            await saveAccount(account);
          }
        } catch {
          // Backfill is best-effort; fall through to nickname matching this poll.
        }
      }

      for (const repo of repos) {
        try {
          if (account.platform === 'github') {
            const prs = await github.fetchPullRequests(account.token, repo.fullName, account.username, githubTeams);
            allPRs.push(...prs);
          } else if (account.platform === 'gitlab') {
            const prs = await gitlab.fetchMergeRequests(account.token, repo.fullName, account.username);
            allPRs.push(...prs);
          } else if (account.platform === 'bitbucket') {
            const prs = await bitbucket.fetchPullRequests(account.token, repo.fullName, account.username, account.userUuid);
            allPRs.push(...prs);
          }
        } catch (err) {
          console.error(`Failed to poll ${repo.fullName}:`, err);
          const classified = classifyError(err);
          pollErrors.push({
            platform: account.platform,
            repoFullName: repo.fullName,
            kind: classified.kind,
            status: classified.status,
            message: classified.message,
            timestamp: Date.now(),
          });
        }
      }
    }

    await savePollErrors(pollErrors);
    await persistRateLimits();

    // Check for CI status changes on the user's PRs (skip stale).
    // The store tracks what we LAST NOTIFIED, not what we last saw — non-terminal states
    // (running/pending) carry the prior notified state forward, so a passed → running → passed
    // cycle on the same SHA (e.g. a deployment workflow firing after CI) doesn't re-notify.
    const staleDays = (await getSettings()).stalePRDays;
    const staleThreshold = staleDays > 0 ? staleDays * 86400000 : 0;
    const lastStatuses = await getLastStatuses();
    const newStatuses: Record<string, NotifiedCIState> = {};

    for (const pr of allPRs) {
      if (!pr.isAuthor) continue;
      if (staleThreshold && (Date.now() - new Date(pr.updatedAt).getTime()) > staleThreshold) continue;

      const prev = lastStatuses[pr.id];

      // Transient fetch failure — don't notify, don't update.
      if (pr.ciStatus === 'unknown') {
        if (prev) newStatuses[pr.id] = prev;
        continue;
      }

      // Non-terminal status — don't notify, carry prev forward so dedup survives the cycle.
      const isTerminal = pr.ciStatus === 'passed' || pr.ciStatus === 'failed';
      if (!isTerminal) {
        if (prev) newStatuses[pr.id] = prev;
        continue;
      }

      // Terminal status — notify only when the (status, head SHA) is genuinely new.
      const current: NotifiedCIState = { status: pr.ciStatus, headSha: pr.headSha };
      if (prev && shouldNotifyCI(prev, current)) {
        notifyCIChange(pr);
      }
      newStatuses[pr.id] = current;
    }

    await saveLastStatuses(newStatuses);

    // Check for new unresolved comments on the user's PRs
    const settings0 = await getSettings();
    if (settings0.notifyOnComments) {
      const commentTabs = settings0.notifyOnCommentsTabs;
      const lastComments = await getLastCommentCounts();
      const newComments: Record<string, number> = {};

      for (const pr of allPRs) {
        const inMine = pr.isAuthor;
        const inReview = isInReviewTab(pr);
        const shouldNotify =
          (commentTabs.includes('all')) ||
          (commentTabs.includes('mine') && inMine) ||
          (commentTabs.includes('review') && inReview);
        if (!shouldNotify) continue;
        if (staleThreshold && (Date.now() - new Date(pr.updatedAt).getTime()) > staleThreshold) continue;

        // Comment count fetch failed for this PR — preserve the previous count so a transient
        // 0 doesn't re-notify the same comments when the API recovers.
        if (pr.unresolvedCommentCountKnown === false) {
          const prev = lastComments[pr.id];
          if (prev !== undefined) newComments[pr.id] = prev;
          continue;
        }

        const prevCount = lastComments[pr.id];
        if (prevCount !== undefined && pr.unresolvedCommentCount > prevCount) {
          notifyNewComments(pr, pr.unresolvedCommentCount - prevCount);
        }
        newComments[pr.id] = pr.unresolvedCommentCount;
      }

      await saveLastCommentCounts(newComments);
    }

    // Track recently merged PRs — keep them visible while CI runs
    const MERGED_TTL = 30 * 60 * 1000; // 30 minutes
    const cached = await getCachedPRs();
    const openIds = new Set(allPRs.map((pr) => pr.id));

    if (cached) {
      // Find PRs that disappeared from the open list (authored, reviewed, review-requested, or assigned)
      const disappeared = cached.prs.filter(
        (pr) => !pr.isMerged && !openIds.has(pr.id)
          && (pr.isAuthor || pr.isReviewRequested || pr.hasReviewed || pr.isAssignedToMe),
      );

      for (const pr of disappeared) {
        const account = accounts.find((a) => a.platform === pr.platform);
        if (!account) continue;

        try {
          let merged = false;
          if (pr.platform === 'github') {
            merged = await github.checkIfMerged(account.token, pr.repoFullName, pr.number);
          } else if (pr.platform === 'gitlab') {
            merged = await gitlab.checkIfMerged(account.token, pr.repoFullName, pr.number);
          } else if (pr.platform === 'bitbucket') {
            merged = await bitbucket.checkIfMerged(account.token, pr.repoFullName, pr.number);
          }
          if (merged) {
            allPRs.push({ ...pr, isMerged: true, mergedAt: Date.now() });
          }
        } catch {
          // PR might have been deleted — skip it
        }
      }

      // Keep existing merged PRs that haven't expired and whose CI hasn't settled
      const existingMerged = cached.prs.filter((pr) => pr.isMerged && pr.mergedAt);
      for (const pr of existingMerged) {
        if (openIds.has(pr.id)) continue; // reopened
        if (allPRs.some((p) => p.id === pr.id)) continue; // already re-added above

        const elapsed = Date.now() - (pr.mergedAt ?? 0);
        if (elapsed > MERGED_TTL) continue; // expired

        // Refresh CI status — GitHub has a dedicated endpoint; GitLab/Bitbucket keep last-known status
        const account = accounts.find((a) => a.platform === pr.platform);
        if (pr.platform === 'github' && pr.headSha && account) {
          try {
            const ciResult = await github.refreshCIStatus(account.token, pr.repoFullName, pr.headSha);
            allPRs.push({ ...pr, ciStatus: ciResult.status, ciFailedChecks: ciResult.failedChecks.length > 0 ? ciResult.failedChecks : undefined });
          } catch {
            allPRs.push(pr); // keep with old status
          }
        } else {
          // GitLab/Bitbucket: keep merged PR with last-known CI status during TTL
          allPRs.push(pr);
        }
      }
    }

    // Cache PRs and update badge immediately — don't wait for DeployHQ
    allPRs.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    await saveCachedPRs(allPRs);

    // Update badge based on aggregate state (exclude stale PRs)
    const settings = await getSettings();
    const staleMs = settings.stalePRDays > 0 ? settings.stalePRDays * 86400000 : 0;
    const now = Date.now();
    const myPRs = allPRs.filter((pr) =>
      pr.isAuthor && !pr.isMerged && !pr.isDraft && (!staleMs || (now - new Date(pr.updatedAt).getTime()) < staleMs),
    );
    const failedCount = myPRs.filter((pr) => pr.ciStatus === 'failed').length;
    const passedCount = myPRs.filter((pr) => pr.ciStatus === 'passed').length;
    if (failedCount > 0) {
      updateBadge('failed', failedCount);
    } else if (myPRs.some((pr) => pr.ciStatus === 'running')) {
      updateBadge('running');
    } else if (passedCount > 0) {
      updateBadge('passed', passedCount);
    } else {
      updateBadge('ok');
    }

    // Enrich PRs with DeployHQ data asynchronously — updates cache when done
    enrichWithDeployHQ(allPRs);
  } catch (err) {
    console.error('Poll error:', err);
    updateBadge('error');
  }
}

// === DeployHQ background enrichment ===

async function enrichWithDeployHQ(prs: PullRequest[]) {
  const dhqAccount = await getDeployHQAccount();
  if (!dhqAccount?.connected) return;

  try {
    const projects = await deployhq.fetchProjects(
      dhqAccount.slug, dhqAccount.email, dhqAccount.apiKey,
    );
    const mapping: Record<string, string> = {};
    let changed = false;

    for (const pr of prs) {
      const project = deployhq.matchRepoToProject(pr.repoFullName, pr.platform, projects);
      if (project) {
        pr.deployhqProjectId = project.permalink;
        mapping[pr.repoFullName] = project.permalink;
        changed = true;
      }
    }

    await saveDeployHQRepoMapping(mapping);

    // Fetch latest deployments for matched projects
    const checkedPermalinks = new Set<string>();
    const deploymentsByPermalink: Record<string, Array<{ endRevision: string; serverName: string; url: string }>> = {};

    for (const pr of prs) {
      if (!pr.deployhqProjectId || !pr.headSha) continue;
      const permalink = pr.deployhqProjectId;
      if (!checkedPermalinks.has(permalink)) {
        checkedPermalinks.add(permalink);
        deploymentsByPermalink[permalink] = await deployhq.fetchLatestDeployments(
          dhqAccount.slug, dhqAccount.email, dhqAccount.apiKey, permalink,
        );
      }
      const deployments = deploymentsByPermalink[permalink] || [];
      const match = deployments.find((d) => d.endRevision === pr.headSha);
      if (match) {
        pr.deployhqDeployment = { serverName: match.serverName, url: match.url };
        changed = true;
      }
    }

    // Update cache with enriched data if anything changed
    if (changed) {
      await saveCachedPRs(prs);
    }
  } catch (err) {
    console.error('[PR Radar] DeployHQ enrichment failed:', err);
  }
}

// === Notifications ===

async function notifyCIChange(pr: PullRequest) {
  const settings = await getSettings();

  if (settings.notificationsEnabled) {
    const statusEmoji =
      pr.ciStatus === 'passed' ? '\u2705'
        : pr.ciStatus === 'failed' ? '\u274C'
          : pr.ciStatus === 'running' ? '\uD83D\uDD35'
            : '\u26A0\uFE0F';
    const title = `${statusEmoji} ${CI_STATUS_LABELS[pr.ciStatus]}`;

    chrome.notifications.create(`pr-radar-${pr.id}-${Date.now()}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title,
      message: `${pr.repoFullName} #${pr.number}\n${pr.title}`,
    });
  }

  if (settings.soundEnabled && (pr.ciStatus === 'passed' || pr.ciStatus === 'failed')) {
    playSound(settings.soundId, settings.soundVolume);
  }
}

async function notifyNewComments(pr: PullRequest, newCount: number) {
  const settings = await getSettings();

  if (settings.notificationsEnabled) {
    chrome.notifications.create(`pr-radar-comment-${pr.id}-${Date.now()}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title: `${newCount} new unresolved comment${newCount > 1 ? 's' : ''}`,
      message: `${pr.repoFullName} #${pr.number}\n${pr.title}`,
    });
  }

  if (settings.soundEnabled) {
    playSound(settings.soundId, settings.soundVolume);
  }
}

// === Sound ===

// Chrome: offscreen document (service workers can't play audio)
// Firefox: Web Audio API (no offscreen API, but background supports AudioContext)

async function playSound(soundId: string, volume?: number) {
  try {
    if (__BROWSER__ === 'firefox') {
      await playSoundWebAudio(soundId, volume ?? 0.7);
    } else {
      await playSoundOffscreen(soundId, volume ?? 0.7);
    }
  } catch {
    // Audio playback not available — ignore
  }
}

// Chrome path: offscreen document
async function playSoundOffscreen(soundId: string, volume: number) {
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });
  if (existingContexts.length === 0) {
    await chrome.offscreen.createDocument({
      url: chrome.runtime.getURL('offscreen.html'),
      reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
      justification: 'Play notification sounds',
    });
  }
  await new Promise((r) => setTimeout(r, 100));
  await chrome.runtime.sendMessage({ type: 'PLAY_SOUND', soundId, volume });
}

// Firefox path: Web Audio API in background script
async function playSoundWebAudio(soundId: string, volume: number) {
  const src = `sounds/${soundId}.mp3`;
  const url = chrome.runtime.getURL(src);
  const response = await fetch(url);
  const arrayBuffer = await response.arrayBuffer();
  const ctx = new AudioContext();
  const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;
  const gainNode = ctx.createGain();
  gainNode.gain.value = volume;
  source.connect(gainNode);
  gainNode.connect(ctx.destination);
  source.start();
}

// === Badge ===

type BadgeState = 'running' | 'failed' | 'passed' | 'ok' | 'error' | 'disconnected';

function updateBadge(state: BadgeState, count?: number) {
  switch (state) {
    case 'running':
      chrome.action.setBadgeText({ text: '...' });
      chrome.action.setBadgeBackgroundColor({ color: '#3b82f6' });
      break;
    case 'failed':
      chrome.action.setBadgeText({ text: count ? String(count) : '!' });
      chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
      break;
    case 'passed':
      chrome.action.setBadgeText({ text: count ? String(count) : '\u2713' });
      chrome.action.setBadgeBackgroundColor({ color: '#22c55e' });
      break;
    case 'error':
      chrome.action.setBadgeText({ text: '?' });
      chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
      break;
    case 'ok':
    case 'disconnected':
      chrome.action.setBadgeText({ text: '' });
      break;
  }
}
