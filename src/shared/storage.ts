import type { PlatformAccount, WatchedRepo, Platform, DeployHQAccount, PollError, RateLimitInfo, DashboardTab, SortMode, ReviewScope } from './types';
import type { SoundId } from './constants';
import { AI_SUMMARY_CACHE_KEY } from './ai/summarizer';

const ACCOUNTS_KEY = 'pr_radar_accounts';
const SETTINGS_KEY = 'pr_radar_settings';
const REPOS_KEY = 'pr_radar_repos';
export const POLL_ERRORS_KEY = 'pr_radar_poll_errors';
export const RATE_LIMITS_KEY = 'pr_radar_rate_limits';
const POLL_ERRORS_DISMISSED_KEY = 'pr_radar_poll_errors_dismissed_at';
const RATE_LIMIT_DISMISSED_KEY = 'pr_radar_rate_limit_dismissed_at';

// === Settings ===

export type ThemeMode = 'light' | 'dark' | 'system';

export interface Settings {
  pollIntervalSeconds: number;
  notificationsEnabled: boolean;
  soundEnabled: boolean;
  soundId: SoundId;
  soundVolume: number;
  notifyOnComments: boolean;
  notifyOnCommentsTabs: ('mine' | 'review' | 'all')[];
  stalePRDays: number;
  longWaitDays: number;
  theme: ThemeMode;
  lastTab: DashboardTab;
  sortMode: SortMode;
  reviewScope: ReviewScope;
  // Master switch for on-device AI features (Chrome built-in Summarizer):
  // PR TL;DRs and unresolved-thread digests. Opt-in; only takes effect where
  // the Summarizer API is available.
  aiEnabled: boolean;
}

const DEFAULT_SETTINGS: Settings = {
  pollIntervalSeconds: 60,
  notificationsEnabled: true,
  soundEnabled: true,
  soundId: 'ding',
  soundVolume: 0.7,
  notifyOnComments: false,
  notifyOnCommentsTabs: ['mine'],
  stalePRDays: 45,
  longWaitDays: 2,
  theme: 'system',
  lastTab: 'mine',
  sortMode: 'default',
  reviewScope: 'all',
  aiEnabled: false,
};

export async function getSettings(): Promise<Settings> {
  const result = await chrome.storage.local.get<Record<string, Partial<Settings> | undefined>>(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...result[SETTINGS_KEY] };
}

export async function saveSettings(settings: Partial<Settings>): Promise<void> {
  const current = await getSettings();
  await chrome.storage.local.set({
    [SETTINGS_KEY]: { ...current, ...settings },
  });
}

// === Accounts ===

export async function getAccounts(): Promise<PlatformAccount[]> {
  const result = await chrome.storage.local.get<Record<string, PlatformAccount[] | undefined>>(ACCOUNTS_KEY);
  return result[ACCOUNTS_KEY] ?? [];
}

export async function saveAccount(account: PlatformAccount): Promise<void> {
  const accounts = await getAccounts();
  const idx = accounts.findIndex((a) => a.platform === account.platform);
  if (idx >= 0) {
    accounts[idx] = account;
  } else {
    accounts.push(account);
  }
  await chrome.storage.local.set({ [ACCOUNTS_KEY]: accounts });
}

export async function removeAccount(platform: Platform): Promise<void> {
  const accounts = await getAccounts();
  await chrome.storage.local.set({
    [ACCOUNTS_KEY]: accounts.filter((a) => a.platform !== platform),
  });
}

export async function getAccount(platform: Platform): Promise<PlatformAccount | null> {
  const accounts = await getAccounts();
  return accounts.find((a) => a.platform === platform) ?? null;
}

// === Watched repos ===

export async function getWatchedRepos(): Promise<WatchedRepo[]> {
  const result = await chrome.storage.local.get<Record<string, WatchedRepo[] | undefined>>(REPOS_KEY);
  return result[REPOS_KEY] ?? [];
}

export async function saveWatchedRepos(repos: WatchedRepo[]): Promise<void> {
  await chrome.storage.local.set({ [REPOS_KEY]: repos });
}

// === Available repos cache ===
// The full list of repos the user *could* watch. Fetching it is slow (personal
// repos + every org's repos, across each connected platform), so the background
// service worker fetches it and caches the result here. The Repos page renders
// from this cache instantly and lets the refresh run in the background — which
// means it survives the popup being closed. See issue #23.

export const AVAILABLE_REPOS_CACHE_KEY = 'pr_radar_available_repos';

export interface AvailableRepo {
  platform: Platform;
  fullName: string;
}

export interface AvailableReposCache {
  repos: AvailableRepo[];
  updatedAt: number;
  // Set only when nothing could be loaded (every connected account errored), so
  // the popup can show an error instead of an endless spinner. A partial failure
  // still caches the repos that did load and leaves this undefined.
  error?: string;
}

export async function getCachedAvailableRepos(): Promise<AvailableReposCache | null> {
  const result = await chrome.storage.local.get<Record<string, AvailableReposCache | undefined>>(AVAILABLE_REPOS_CACHE_KEY);
  return result[AVAILABLE_REPOS_CACHE_KEY] ?? null;
}

export async function saveCachedAvailableRepos(cache: AvailableReposCache): Promise<void> {
  await chrome.storage.local.set({ [AVAILABLE_REPOS_CACHE_KEY]: cache });
}

// Live progress for the background available-repos fetch, so the Repos page can
// show "Loading GitHub repos… (some-org)" instead of an opaque spinner. Written
// by the service worker and watched by the popup via chrome.storage.onChanged.
export const AVAILABLE_REPOS_PROGRESS_KEY = 'pr_radar_available_repos_progress';

export interface AvailableReposProgress {
  platform: Platform;
  // Optional finer-grained context, e.g. the org currently being fetched.
  detail?: string;
}

export async function setAvailableReposProgress(progress: AvailableReposProgress | null): Promise<void> {
  if (progress) {
    await chrome.storage.local.set({ [AVAILABLE_REPOS_PROGRESS_KEY]: progress });
  } else {
    await chrome.storage.local.remove(AVAILABLE_REPOS_PROGRESS_KEY);
  }
}

export async function getAvailableReposProgress(): Promise<AvailableReposProgress | null> {
  const result = await chrome.storage.local.get<Record<string, AvailableReposProgress | undefined>>(AVAILABLE_REPOS_PROGRESS_KEY);
  return result[AVAILABLE_REPOS_PROGRESS_KEY] ?? null;
}

// === PR cache ===

import type { PullRequest } from './types';

const PR_CACHE_KEY = 'pr_radar_pr_cache';

export interface PRCache {
  prs: PullRequest[];
  updatedAt: number;
}

export async function getCachedPRs(): Promise<PRCache | null> {
  const result = await chrome.storage.local.get<Record<string, PRCache | undefined>>(PR_CACHE_KEY);
  return result[PR_CACHE_KEY] ?? null;
}

export async function saveCachedPRs(prs: PullRequest[]): Promise<void> {
  await chrome.storage.local.set({
    [PR_CACHE_KEY]: { prs, updatedAt: Date.now() } satisfies PRCache,
  });
}

// === DeployHQ ===

const DEPLOYHQ_ACCOUNT_KEY = 'pr_radar_deployhq';
const DEPLOYHQ_MAPPING_KEY = 'pr_radar_deployhq_mapping';

export async function getDeployHQAccount(): Promise<DeployHQAccount | null> {
  const result = await chrome.storage.local.get<Record<string, DeployHQAccount | undefined>>(DEPLOYHQ_ACCOUNT_KEY);
  return result[DEPLOYHQ_ACCOUNT_KEY] ?? null;
}

export async function saveDeployHQAccount(account: DeployHQAccount): Promise<void> {
  await chrome.storage.local.set({ [DEPLOYHQ_ACCOUNT_KEY]: account });
}

export async function removeDeployHQAccount(): Promise<void> {
  await chrome.storage.local.remove([DEPLOYHQ_ACCOUNT_KEY, DEPLOYHQ_MAPPING_KEY]);
}

export async function getDeployHQRepoMapping(): Promise<Record<string, string>> {
  const result = await chrome.storage.local.get<Record<string, Record<string, string> | undefined>>(DEPLOYHQ_MAPPING_KEY);
  return result[DEPLOYHQ_MAPPING_KEY] ?? {};
}

export async function saveDeployHQRepoMapping(mapping: Record<string, string>): Promise<void> {
  await chrome.storage.local.set({ [DEPLOYHQ_MAPPING_KEY]: mapping });
}

// === Poll errors & rate limits ===

export async function getPollErrors(): Promise<PollError[]> {
  const result = await chrome.storage.local.get<Record<string, PollError[] | undefined>>(POLL_ERRORS_KEY);
  return result[POLL_ERRORS_KEY] ?? [];
}

export async function savePollErrors(errors: PollError[]): Promise<void> {
  await chrome.storage.local.set({ [POLL_ERRORS_KEY]: errors });
}

export async function getRateLimits(): Promise<Record<Platform, RateLimitInfo | undefined>> {
  const result = await chrome.storage.local.get<Record<string, Partial<Record<Platform, RateLimitInfo>> | undefined>>(RATE_LIMITS_KEY);
  return { github: undefined, gitlab: undefined, bitbucket: undefined, ...result[RATE_LIMITS_KEY] };
}

export async function saveRateLimits(limits: Record<Platform, RateLimitInfo | undefined>): Promise<void> {
  await chrome.storage.local.set({ [RATE_LIMITS_KEY]: limits });
}

export async function getPollErrorsDismissedAt(): Promise<number> {
  const result = await chrome.storage.local.get<Record<string, number | undefined>>(POLL_ERRORS_DISMISSED_KEY);
  return result[POLL_ERRORS_DISMISSED_KEY] ?? 0;
}

export async function dismissPollErrors(): Promise<void> {
  await chrome.storage.local.set({ [POLL_ERRORS_DISMISSED_KEY]: Date.now() });
}

export async function getRateLimitDismissedAt(): Promise<number> {
  const result = await chrome.storage.local.get<Record<string, number | undefined>>(RATE_LIMIT_DISMISSED_KEY);
  return result[RATE_LIMIT_DISMISSED_KEY] ?? 0;
}

export async function dismissRateLimitWarning(): Promise<void> {
  await chrome.storage.local.set({ [RATE_LIMIT_DISMISSED_KEY]: Date.now() });
}

// === Install date & star prompt ===

const INSTALL_DATE_KEY = 'pr_radar_install_date';
const STAR_PROMPT_DISMISSED_KEY = 'pr_radar_star_dismissed';
const WHATS_NEW_SEEN_VERSION_KEY = 'pr_radar_whats_new_seen_version';

export async function clearAll(): Promise<void> {
  await chrome.storage.local.remove([
    ACCOUNTS_KEY,
    SETTINGS_KEY,
    REPOS_KEY,
    PR_CACHE_KEY,
    INSTALL_DATE_KEY,
    STAR_PROMPT_DISMISSED_KEY,
    WHATS_NEW_SEEN_VERSION_KEY,
    DEPLOYHQ_ACCOUNT_KEY,
    DEPLOYHQ_MAPPING_KEY,
    POLL_ERRORS_KEY,
    RATE_LIMITS_KEY,
    POLL_ERRORS_DISMISSED_KEY,
    RATE_LIMIT_DISMISSED_KEY,
    AI_SUMMARY_CACHE_KEY,
    AVAILABLE_REPOS_CACHE_KEY,
    AVAILABLE_REPOS_PROGRESS_KEY,
  ]);
}

export async function getInstallDate(): Promise<number | null> {
  const result = await chrome.storage.local.get<Record<string, number | undefined>>(INSTALL_DATE_KEY);
  return result[INSTALL_DATE_KEY] ?? null;
}

export async function setInstallDate(): Promise<void> {
  const existing = await getInstallDate();
  if (!existing) {
    await chrome.storage.local.set({ [INSTALL_DATE_KEY]: Date.now() });
  }
}

export async function isStarPromptDismissed(): Promise<boolean> {
  const result = await chrome.storage.local.get(STAR_PROMPT_DISMISSED_KEY);
  return result[STAR_PROMPT_DISMISSED_KEY] === true;
}

export async function dismissStarPrompt(): Promise<void> {
  await chrome.storage.local.set({ [STAR_PROMPT_DISMISSED_KEY]: true });
}

// === What's-new banner ===
// The version the user last acknowledged. The banner shows when this differs
// from the running extension version; fresh installs are stamped with the
// current version so new users never see "what's new" for the release they
// installed at.
export async function getWhatsNewSeenVersion(): Promise<string | null> {
  const result = await chrome.storage.local.get<Record<string, string | undefined>>(WHATS_NEW_SEEN_VERSION_KEY);
  return result[WHATS_NEW_SEEN_VERSION_KEY] ?? null;
}

export async function setWhatsNewSeenVersion(version: string): Promise<void> {
  await chrome.storage.local.set({ [WHATS_NEW_SEEN_VERSION_KEY]: version });
}
