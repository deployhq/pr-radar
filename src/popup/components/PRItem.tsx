import { useState, useEffect } from 'react';
import type { PullRequest, Message, DeployHQServer, UnresolvedThread } from '@/shared/types';
import type { StackInfo } from '../utils/stacks';
import { isSummarizerSupported, getCachedSummary, generateSummary, summaryCacheKey, generateThreadSummary, threadSummaryCacheKey, prewarmThreadSummary } from '@/shared/ai/summarizer';
import CIBadge from './CIBadge';
import PlatformIcon from './PlatformIcon';

interface PRItemProps {
  pr: PullRequest;
  stalePRDays: number;
  /** Clock reading from the Dashboard, refreshed whenever PR data arrives. */
  now: number;
  pinned?: boolean;
  onMerged?: () => void;
  focused?: boolean;
  stackInfo?: StackInfo;
  parentUnmerged?: boolean;
  parentNumber?: number;
  aiEnabled?: boolean;
}

export default function PRItem({ pr, stalePRDays, now, pinned, onMerged, focused, stackInfo, parentUnmerged, parentNumber, aiEnabled }: PRItemProps) {
  const [mergeState, setMergeState] = useState<'idle' | 'confirm' | 'merging' | 'merged' | 'error'>('idle');
  const [mergeError, setMergeError] = useState('');
  const [branchState, setBranchState] = useState<'idle' | 'confirm' | 'deleting' | 'deleted' | 'error'>('idle');
  const [branchError, setBranchError] = useState('');
  const [deployState, setDeployState] = useState<'idle' | 'loading' | 'selecting' | 'deploying' | 'deployed' | 'error'>('idle');
  const [deployError, setDeployError] = useState('');
  const [servers, setServers] = useState<DeployHQServer[]>([]);
  const [selectedServer, setSelectedServer] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [summaryState, setSummaryState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [threadsExpanded, setThreadsExpanded] = useState(false);
  const [threadSummary, setThreadSummary] = useState<string | null>(null);
  const [threadState, setThreadState] = useState<'idle' | 'loading' | 'done' | 'error' | 'empty'>('idle');
  const description = pr.description?.trim();
  const aiAvailable = Boolean(aiEnabled) && isSummarizerSupported();
  const tldrEnabled = aiAvailable && Boolean(description);
  const threadsAvailable = aiAvailable && pr.unresolvedCommentCount > 0;

  async function toggleThreads() {
    const next = !threadsExpanded;
    setThreadsExpanded(next);
    // Only fetch+summarize on first open; later toggles just show/hide.
    if (!next || threadSummary || threadState === 'loading') return;

    // Prewarm synchronously under this click gesture — create() must run during
    // the activation, before we await the thread fetch below.
    prewarmThreadSummary();

    const cacheKey = threadSummaryCacheKey(pr);
    const cached = await getCachedSummary(cacheKey);
    if (cached) {
      setThreadSummary(cached);
      setThreadState('done');
      return;
    }

    setThreadState('loading');
    try {
      const msg: Message = { type: 'GET_PR_THREADS', payload: { platform: pr.platform, repoFullName: pr.repoFullName, prNumber: pr.number } };
      const res = await chrome.runtime.sendMessage(msg) as { success: boolean; threads: UnresolvedThread[]; message?: string };
      if (!res.success || !res.threads?.length) {
        setThreadState('empty');
        return;
      }
      const result = await generateThreadSummary(cacheKey, res.threads);
      if (result) {
        setThreadSummary(result);
        setThreadState('done');
      } else {
        setThreadState('empty');
      }
    } catch {
      setThreadState('error');
    }
  }

  // Drop the previous TL;DR as soon as its inputs change (adjusting state during
  // render), so an old summary never shows while the new one is looked up.
  const tldrKey = tldrEnabled ? summaryCacheKey(pr) : '';
  const [summaryKey, setSummaryKey] = useState(tldrKey);
  if (summaryKey !== tldrKey) {
    setSummaryKey(tldrKey);
    setSummary(null);
    setSummaryState('idle');
  }

  // Fetch the on-device TL;DR, cache-first. Effect re-runs when the PR or its
  // head SHA changes so a new push refreshes the summary. Degrades silently:
  // on any failure the line simply doesn't render.
  useEffect(() => {
    if (!tldrEnabled) return;
    let cancelled = false;
    (async () => {
      const cached = await getCachedSummary(summaryCacheKey(pr));
      if (cancelled) return;
      if (cached) {
        setSummary(cached);
        setSummaryState('done');
        return;
      }
      setSummaryState('loading');
      try {
        const result = await generateSummary(pr);
        if (cancelled) return;
        if (result) {
          setSummary(result);
          setSummaryState('done');
        } else {
          setSummaryState('idle');
        }
      } catch {
        if (!cancelled) setSummaryState('error');
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tldrEnabled, pr.id, pr.headSha, description]);

  // Reset the thread digest when the PR identity changes (a new push, or a
  // change in unresolved count). Dashboard reuses the row component by pr.id,
  // so without this a stale digest could persist across updates.
  const threadKey = `${pr.id}:${pr.headSha}:${pr.unresolvedCommentCount}`;
  const [digestKey, setDigestKey] = useState(threadKey);
  if (digestKey !== threadKey) {
    setDigestKey(threadKey);
    setThreadsExpanded(false);
    setThreadSummary(null);
    setThreadState('idle');
  }
  const timeAgo = getTimeAgo(pr.updatedAt);
  const isStale = stalePRDays > 0 && (now - new Date(pr.updatedAt).getTime()) > stalePRDays * 86400000;
  // Drafts are NOT dimmed: a draft is your own active work-in-progress, not a
  // de-prioritized PR like stale/reviewed/merged ones. The ✍️ marker already
  // flags it, and dimming made users think their drafts weren't listed (#25).
  const isDimmed = (pr.hasReviewed && !pr.isAuthor) || isStale || pr.isBot || pr.isMerged;
  const isMergeable = !pr.isDraft && !pr.isMerged && !pr.hasConflicts && pr.ciStatus !== 'failed';

  async function handleMerge() {
    setMergeState('merging');
    setMergeError('');
    try {
      const msg: Message = { type: 'MERGE_PR', payload: { platform: pr.platform, repoFullName: pr.repoFullName, prNumber: pr.number } };
      const result = await chrome.runtime.sendMessage(msg) as { success: boolean; message: string };
      if (result.success) {
        setMergeState('merged');
        onMerged?.();
      } else {
        setMergeError(result.message);
        setMergeState('error');
      }
    } catch {
      setMergeError('Failed to send merge request');
      setMergeState('error');
    }
  }

  async function handleDeleteBranch() {
    if (!pr.headRef) return;
    setBranchState('deleting');
    setBranchError('');
    try {
      const msg: Message = { type: 'DELETE_BRANCH', payload: { platform: pr.platform, repoFullName: pr.repoFullName, branch: pr.headRef } };
      const result = await chrome.runtime.sendMessage(msg) as { success: boolean; message: string };
      if (result.success) {
        setBranchState('deleted');
      } else {
        setBranchError(result.message);
        setBranchState('error');
      }
    } catch {
      setBranchError('Failed to delete branch');
      setBranchState('error');
    }
  }

  async function handleDeployClick() {
    setDeployState('loading');
    setDeployError('');
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'GET_DEPLOYHQ_SERVERS',
        payload: { repoFullName: pr.repoFullName },
      } satisfies Message) as { success: boolean; servers: DeployHQServer[]; message?: string };
      if (result.success && result.servers.length > 0) {
        setServers(result.servers);
        setSelectedServer(result.servers[0].identifier);
        setDeployState('selecting');
      } else {
        setDeployError(result.message || 'No servers found');
        setDeployState('error');
      }
    } catch {
      setDeployError('Failed to fetch servers');
      setDeployState('error');
    }
  }

  async function handleDeploy() {
    if (!selectedServer) return;
    const server = servers.find((s) => s.identifier === selectedServer);
    if (!server) return;
    setDeployState('deploying');
    setDeployError('');
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'CREATE_DEPLOYHQ_DEPLOYMENT',
        payload: { repoFullName: pr.repoFullName, serverIdentifier: server.identifier },
      } satisfies Message) as { success: boolean; message: string };
      if (result.success) {
        setDeployState('deployed');
      } else {
        setDeployError(result.message);
        setDeployState('error');
      }
    } catch {
      setDeployError('Failed to create deployment');
      setDeployState('error');
    }
  }

  const stackDepth = stackInfo?.depth ?? 0;
  const inStack = Boolean(stackInfo && stackInfo.total > 1);
  // Stack members share a left accent bar and children indent so dependency
  // direction reads top-down at a glance.
  const stackPaddingClass = inStack && stackDepth > 0 ? 'pl-8 pr-4' : 'px-4';
  const stackBorderClass = inStack
    ? 'border-l-[3px] border-indigo-400/70 dark:border-indigo-500/70'
    : '';

  return (
    <div
      className={`${stackPaddingClass} py-3 border-b border-gray-200 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-800/30 transition-colors ${stackBorderClass} ${isDimmed ? 'opacity-50' : ''} ${focused ? 'ring-1 ring-inset ring-radar-500/60 bg-gray-50 dark:bg-gray-800/40' : ''}`}
    >
      <a
        href={pr.url}
        target="_blank"
        rel="noopener noreferrer"
        className="block cursor-pointer"
      >
        <div className="flex items-start gap-2.5">
          <span className="shrink-0 mt-0.5 w-5 h-5 flex items-center justify-center text-gray-400">
            <PlatformIcon platform={pr.platform} size={18} />
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[13px] text-gray-900 dark:text-gray-200 font-medium leading-tight truncate flex-1 min-w-0">
                {pr.title}
              </span>
              {!pr.isMerged && mergeState === 'idle' && (
                <button
                  disabled={!isMergeable}
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); setMergeState('confirm'); }}
                  title={!isMergeable
                    ? [pr.isDraft && 'Draft PR', pr.hasConflicts && 'Has conflicts', pr.ciStatus === 'failed' && 'CI is failing'].filter(Boolean).join(', ')
                    : 'Merge pull request'}
                  className={`shrink-0 text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border transition-colors w-[52px] text-center ${
                    isMergeable
                      ? 'bg-[#238636] text-white border-[#1f7a32] dark:border-[#2ea043] hover:bg-[#2ea043] cursor-pointer'
                      : 'bg-gray-200 text-gray-500 border-gray-300 dark:bg-[#21262d] dark:text-[#484f58] dark:border-[#30363d] cursor-not-allowed'
                  }`}
                >
                  Merge
                </button>
              )}
              {!pr.isMerged && mergeState === 'confirm' && (
                <span className="shrink-0 flex items-center gap-1">
                  <button
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleMerge(); }}
                    className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#238636] text-white border-[#2ea043] hover:bg-[#2ea043] cursor-pointer transition-colors"
                  >
                    Confirm
                  </button>
                  <button
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); setMergeState('idle'); }}
                    className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#21262d] text-[#c9d1d9] border-[#30363d] hover:bg-[#30363d] cursor-pointer transition-colors"
                  >
                    Cancel
                  </button>
                </span>
              )}
              {!pr.isMerged && mergeState === 'merging' && (
                <span className="shrink-0 text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#21262d] text-[#58a6ff] border-[#30363d]" role="status" aria-label="Merging pull request">
                  Merging...
                </span>
              )}
              {!pr.isMerged && mergeState === 'merged' && (
                <span className="shrink-0 flex items-center gap-1">
                  <span className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#8957e5] text-white border-[#8957e5]">
                    Merged
                  </span>
                  {pr.headRef && branchState === 'idle' && (
                    <button
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); setBranchState('confirm'); }}
                      title={`Delete branch ${pr.headRef}`}
                      className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#21262d] text-[#c9d1d9] border-[#30363d] hover:bg-[#30363d] hover:border-[#8b949e] cursor-pointer transition-colors"
                    >
                      Delete branch
                    </button>
                  )}
                  {pr.headRef && branchState === 'confirm' && (
                    <>
                      <button
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleDeleteBranch(); }}
                        className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#da3633] text-white border-[#f85149] hover:bg-[#f85149] cursor-pointer transition-colors"
                      >
                        Confirm
                      </button>
                      <button
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setBranchState('idle'); }}
                        className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#21262d] text-[#c9d1d9] border-[#30363d] hover:bg-[#30363d] cursor-pointer transition-colors"
                      >
                        Cancel
                      </button>
                    </>
                  )}
                  {branchState === 'deleting' && (
                    <span className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#21262d] text-[#58a6ff] border-[#30363d]">
                      Deleting...
                    </span>
                  )}
                  {branchState === 'deleted' && (
                    <span className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold text-gray-500">
                      Branch deleted
                    </span>
                  )}
                  {branchState === 'error' && (
                    <>
                      <span className="text-[10px] text-red-400 truncate max-w-[100px]" title={branchError}>{branchError}</span>
                      <button
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setBranchState('idle'); }}
                        className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#21262d] text-[#c9d1d9] border-[#30363d] hover:bg-[#30363d] cursor-pointer transition-colors"
                      >
                        Dismiss
                      </button>
                    </>
                  )}
                </span>
              )}
              {!pr.isMerged && mergeState === 'error' && (
                <span className="shrink-0 flex items-center gap-1">
                  <span className="text-[10px] text-red-400 truncate max-w-[100px]" title={mergeError}>{mergeError}</span>
                  <button
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); setMergeState('idle'); }}
                    className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#21262d] text-[#c9d1d9] border-[#30363d] hover:bg-[#30363d] cursor-pointer transition-colors"
                  >
                    Dismiss
                  </button>
                </span>
              )}
            </div>
            <div className="text-[11px] text-gray-500 mt-0.5 flex items-center gap-1.5">
              <span>{pr.repoFullName} #{pr.number}</span>
              <span className="text-gray-400 dark:text-gray-500">by {pr.author}</span>
              {stackInfo && stackInfo.total > 1 && (
                <span
                  className="text-[9px] px-1.5 py-px rounded-sm bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 font-medium"
                  title={parentUnmerged && parentNumber
                    ? `Stack ${stackInfo.position}/${stackInfo.total} — waiting on #${parentNumber}`
                    : parentNumber
                      ? `Stack ${stackInfo.position}/${stackInfo.total} — based on #${parentNumber}`
                      : `Stack ${stackInfo.position}/${stackInfo.total} — base of stack`}
                  aria-label={`Stack position ${stackInfo.position} of ${stackInfo.total}${parentUnmerged && parentNumber ? `, waiting on PR ${parentNumber}` : ''}`}
                >
                  <span aria-hidden="true">&#x1F95E;</span> {stackInfo.position}/{stackInfo.total}
                </span>
              )}
              {pr.isAuthor && (
                <span className="text-[9px] px-1.5 py-px rounded-sm bg-radar-100 dark:bg-radar-900/50 text-radar-700 dark:text-radar-400 font-medium">
                  Author
                </span>
              )}
              {pr.isReviewRequested && !pr.hasReviewed && (
                <span className="text-[9px] px-1.5 py-px rounded-sm bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-400 font-medium">
                  Review
                </span>
              )}
              {pr.hasReviewed && !pr.isAuthor && (
                <span className="text-[9px] px-1.5 py-px rounded-sm bg-gray-100 dark:bg-gray-700/50 text-gray-500 dark:text-gray-400 font-medium">
                  Reviewed
                </span>
              )}
              {pr.isAssignedToMe && !pr.isAuthor ? (
                <span
                  className="text-[9px] px-1.5 py-px rounded-sm bg-sky-100 dark:bg-sky-900/50 text-sky-700 dark:text-sky-400 font-medium"
                  title={`Assigned to ${pr.assignees?.join(', ')}`}
                >
                  Assigned
                </span>
              ) : !pr.isAssignedToMe && pr.assignees && pr.assignees.length > 0 && (
                <span
                  className="text-[9px] px-1.5 py-px rounded-sm bg-gray-100 dark:bg-gray-700/50 text-gray-500 dark:text-gray-400 font-medium truncate max-w-[90px]"
                  title={`Assigned to ${pr.assignees.join(', ')}`}
                >
                  &rarr; {pr.assignees[0]}{pr.assignees.length > 1 ? ` +${pr.assignees.length - 1}` : ''}
                </span>
              )}
              {pr.deployhqProjectId && (
                <span className="ml-auto flex items-center gap-1">
                  {deployState === 'idle' && (
                    <button
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleDeployClick(); }}
                      title="Deploy with DeployHQ"
                      className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#5740cf] text-white border-[#4530a8] dark:border-[#6b54d9] hover:bg-[#6b54d9] cursor-pointer transition-colors w-[52px] text-center"
                    >
                      Deploy
                    </button>
                  )}
                  {deployState === 'loading' && (
                    <span className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#21262d] text-radar-400 border-[#30363d]" role="status" aria-label="Loading servers">
                      <span className="inline-block w-2.5 h-2.5 border-[1.5px] border-radar-400/30 border-t-radar-400 rounded-full animate-spin align-middle" />
                    </span>
                  )}
                  {deployState === 'selecting' && (
                    <>
                      <select
                        value={selectedServer}
                        onChange={(e) => { e.stopPropagation(); setSelectedServer(e.target.value); }}
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
                        className="bg-gray-50 dark:bg-[#12121e] border border-gray-300 dark:border-[#2a2a3e] rounded-md px-1 py-0.5 text-[10px] text-gray-800 dark:text-gray-200 max-w-[140px]"
                        aria-label="Select server"
                      >
                        {servers.map((s) => (
                          <option key={s.identifier} value={s.identifier}>
                            {s.name}{s.serverType === 'server_group' ? ' (Group)' : ''}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleDeploy(); }}
                        className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#5740cf] text-white border-[#4530a8] dark:border-[#6b54d9] hover:bg-[#6b54d9] cursor-pointer transition-colors"
                      >
                        Deploy
                      </button>
                      <button
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setDeployState('idle'); }}
                        className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#21262d] text-[#c9d1d9] border-[#30363d] hover:bg-[#30363d] cursor-pointer transition-colors"
                      >
                        Cancel
                      </button>
                    </>
                  )}
                  {deployState === 'deploying' && (
                    <span className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#21262d] text-radar-400 border-[#30363d]" role="status" aria-label="Deploying">
                      <span className="inline-block w-2.5 h-2.5 border-[1.5px] border-radar-400/30 border-t-radar-400 rounded-full animate-spin align-middle mr-1" />
                      Deploying...
                    </span>
                  )}
                  {deployState === 'deployed' && (
                    <span className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#5740cf] text-white border-[#5740cf]">
                      &#x2714; Deployed
                    </span>
                  )}
                  {deployState === 'error' && (
                    <>
                      <span className="text-[10px] text-red-400 truncate max-w-[120px]" title={deployError}>{deployError}</span>
                      <button
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setDeployState('idle'); }}
                        className="text-[10px] leading-none px-2 py-0.5 rounded-md font-semibold border bg-[#21262d] text-[#c9d1d9] border-[#30363d] hover:bg-[#30363d] cursor-pointer transition-colors"
                      >
                        Dismiss
                      </button>
                    </>
                  )}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 mt-1.5 ml-[30px] flex-wrap">
          <CIBadge status={pr.ciStatus} failedChecks={pr.ciFailedChecks} author={pr.author} durationMs={pr.ciDurationMs} />

          {pr.approvalCount > 0 && (
            <span title={pr.approvedBy ? `Approved by: ${pr.approvedBy.join(', ')}` : undefined}
              aria-label={`${pr.approvalCount} approval${pr.approvalCount > 1 ? 's' : ''}${pr.approvedBy ? ` by ${pr.approvedBy.join(', ')}` : ''}`}>
              <Badge className="bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-400">
                <span aria-hidden="true">&#x1F464;</span> {pr.approvalCount}
              </Badge>
            </span>
          )}

          {pr.reviewStatus === 'changes_requested' && (
            <span title={pr.changesRequestedBy ? `Changes requested by: ${pr.changesRequestedBy.join(', ')}` : undefined}
              aria-label={`Changes requested${pr.changesRequestedBy ? ` by ${pr.changesRequestedBy.join(', ')}` : ''}`}>
              <Badge className="bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-400">
                <span aria-hidden="true">&#x21BB;</span>
              </Badge>
            </span>
          )}

          {pr.unresolvedCommentCount > 0 && (
            threadsAvailable ? (
              <button
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggleThreads(); }}
                aria-expanded={threadsExpanded}
                aria-controls={`thread-summary-${pr.id}`}
                title={pr.unresolvedCommentAuthors ? `Unresolved from: ${pr.unresolvedCommentAuthors.join(', ')} — click to summarize` : 'Click to summarize unresolved threads'}
                aria-label={`${pr.unresolvedCommentCount} unresolved comment${pr.unresolvedCommentCount > 1 ? 's' : ''}, click to summarize`}
              >
                <Badge className="bg-amber-50 dark:bg-gray-800 text-amber-600 dark:text-amber-400 cursor-pointer hover:bg-amber-100 dark:hover:bg-gray-700 transition-colors">
                  <span aria-hidden="true">&#x1F4AC;</span> {pr.unresolvedCommentCount}
                  <span aria-hidden="true" className="text-[8px] ml-0.5">{threadsExpanded ? '▴' : '▾'}</span>
                </Badge>
              </button>
            ) : (
              <span title={pr.unresolvedCommentAuthors ? `Unresolved from: ${pr.unresolvedCommentAuthors.join(', ')}` : undefined}
                aria-label={`${pr.unresolvedCommentCount} unresolved comment${pr.unresolvedCommentCount > 1 ? 's' : ''}${pr.unresolvedCommentAuthors ? ` from ${pr.unresolvedCommentAuthors.join(', ')}` : ''}`}>
                <Badge className="bg-amber-50 dark:bg-gray-800 text-amber-600 dark:text-amber-400">
                  <span aria-hidden="true">&#x1F4AC;</span> {pr.unresolvedCommentCount}
                </Badge>
              </span>
            )
          )}

          {pr.pendingReviewers && pr.pendingReviewers.length > 0 && (
            <span title={`Pending review from: ${pr.pendingReviewers.join(', ')}`}
              aria-label={`${pr.pendingReviewers.length} pending reviewer${pr.pendingReviewers.length > 1 ? 's' : ''}: ${pr.pendingReviewers.join(', ')}`}>
              <Badge className="bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-400">
                <span aria-hidden="true">&#x23F3;</span> {pr.pendingReviewers.length}
              </Badge>
            </span>
          )}

          {pr.hasConflicts && (
            <span title="Conflicts" aria-label="Has merge conflicts">
              <Badge className="bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-400">
                <span aria-hidden="true">&#x26A0;&#xFE0F;</span>
              </Badge>
            </span>
          )}

          {pr.deployment && pr.deployment.status !== 'inactive' && (
            <Badge className={
              pr.deployment.status === 'success' ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-400'
                : pr.deployment.status === 'failure' ? 'bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-400'
                  : 'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-400'
            }>
              <span aria-hidden="true">&#x1F680;</span> <span aria-label={`Deployment ${pr.deployment.status}: ${pr.deployment.environment}`}>{pr.deployment.environment}</span>
            </Badge>
          )}

          {pr.deployhqDeployment && (
            <a
              href={pr.deployhqDeployment.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              title={`Deployed to ${pr.deployhqDeployment.serverName} \u2014 View in DeployHQ`}
              aria-label={`Deployed to ${pr.deployhqDeployment.serverName}`}
            >
              <Badge className="bg-[#5740cf]/15 text-radar-400 hover:bg-[#5740cf]/25 cursor-pointer transition-colors">
                <span aria-hidden="true">&#x1F680;</span> {pr.deployhqDeployment.serverName}
              </Badge>
            </a>
          )}

          {(pr.additions !== undefined || pr.deletions !== undefined) && (
            <Badge className="bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400">
              <span className="text-emerald-600 dark:text-emerald-400">+{pr.additions ?? 0}</span>
              {' '}
              <span className="text-red-600 dark:text-red-400">-{pr.deletions ?? 0}</span>
            </Badge>
          )}

          <span
            className="text-[10px] text-gray-400 dark:text-gray-600 ml-auto"
            title={[
              pinned && 'Pinned repo',
              pr.isMerged && 'This PR was merged — tracking CI',
              pr.isDraft && !pr.isMerged && 'This PR is a draft',
              pr.isBot && !pr.isMerged && 'This PR was created by a bot',
              isStale && !pr.isMerged && 'This PR is stale — consider closing it',
            ].filter(Boolean).join(' · ') || undefined}
          >
            {pinned && <span className="mr-1 text-yellow-400" aria-label="Pinned repo">{'\u2605'}</span>}
            {pr.isMerged && <span className="mr-1" aria-label="Merged">&#x1F500;</span>}
            {pr.isDraft && !pr.isMerged && <span className="mr-1" aria-label="Draft PR">&#x270D;&#xFE0F;</span>}
            {pr.isBot && !pr.isMerged && <span className="mr-1" aria-label="Bot PR">&#x1F916;</span>}
            {isStale && !pr.isMerged && <span className="mr-1" aria-label="Stale PR">&#x1F4A4;</span>}
            <span aria-label={`Updated ${timeAgo}`}>{timeAgo}</span>
          </span>
        </div>

        {pr.deployment?.url && pr.deployment.status === 'success' && (
          <div className="ml-[30px] mt-1 flex items-center gap-1">
            <a
              href={pr.deployment.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[10px] text-radar-400 hover:underline truncate"
              onClick={(e) => e.stopPropagation()}
              aria-label={`Deployment preview: ${pr.deployment.url.replace(/^https?:\/\//, '')}`}
            >
              <span aria-hidden="true">&#x1F517;</span> {pr.deployment.url.replace(/^https?:\/\//, '')}
            </a>
          </div>
        )}
      </a>

      {tldrEnabled && (summaryState === 'loading' || (summaryState === 'done' && summary)) && (
        <div className="ml-[30px] mt-1 flex items-start gap-1 text-[11px] leading-snug">
          <span aria-hidden="true" className="mt-px text-radar-400">{'✨'}</span>
          {summaryState === 'loading' ? (
            <span className="text-gray-400 dark:text-gray-500 italic" role="status" aria-label="Summarizing pull request">
              Summarizing&hellip;
            </span>
          ) : (
            <span className="flex-1 min-w-0 text-gray-600 dark:text-gray-400 wrap-break-word line-clamp-2" title={summary ?? undefined}>
              <span className="sr-only">AI summary: </span>{summary}
            </span>
          )}
        </div>
      )}

      {threadsExpanded && (
        <div
          id={`thread-summary-${pr.id}`}
          aria-live="polite"
          className="ml-[30px] mt-1 rounded-md bg-amber-50/50 dark:bg-gray-800/40 border border-amber-100 dark:border-gray-700/50 px-2.5 py-1.5"
        >
          {threadState === 'loading' && (
            <div className="flex items-center gap-1.5 text-[11px] text-gray-400 dark:text-gray-500 italic" role="status" aria-label="Summarizing unresolved threads">
              <span aria-hidden="true" className="inline-block w-2.5 h-2.5 border-[1.5px] border-gray-400/30 border-t-gray-400 rounded-full animate-spin" />
              Reading threads&hellip;
            </div>
          )}
          {threadState === 'done' && threadSummary && (
            <div className="text-[11px]">
              <div className="flex items-center gap-1 text-gray-500 dark:text-gray-400 font-medium mb-1">
                <span aria-hidden="true" className="text-radar-400">{'✨'}</span>
                {pr.unresolvedCommentCount} unresolved {pr.unresolvedCommentCount === 1 ? 'thread' : 'threads'}
              </div>
              <ul className="list-disc pl-4 space-y-0.5 text-gray-600 dark:text-gray-400">
                {toBullets(threadSummary).map((bullet, i) => (
                  <li key={i} className="wrap-break-word">{bullet}</li>
                ))}
              </ul>
            </div>
          )}
          {threadState === 'empty' && (
            <div className="text-[11px] text-gray-400 dark:text-gray-500 italic">Nothing to summarize.</div>
          )}
          {threadState === 'error' && (
            <div className="text-[11px] text-gray-400 dark:text-gray-500 italic">Couldn&apos;t summarize threads.</div>
          )}
        </div>
      )}

      {description && (
        <div className="ml-[30px] mt-1">
          <button
            onClick={() => setExpanded(!expanded)}
            className="text-[10px] text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 transition-colors cursor-pointer"
            aria-expanded={expanded}
            aria-label={expanded ? 'Hide PR description' : 'Show PR description'}
          >
            <span aria-hidden="true">{expanded ? '\u25BE' : '\u25B8'}</span> {expanded ? 'Hide description' : 'Show description'}
          </button>
          {expanded && (
            <div className="mt-1 text-[11px] text-gray-600 dark:text-gray-400 leading-relaxed whitespace-pre-wrap wrap-break-word max-h-[120px] overflow-y-auto pr-2">
              {description.length > 500 ? `${description.slice(0, 500)}…` : description}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Badge({ children, className }: { children: React.ReactNode; className: string }) {
  return (
    <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold flex items-center gap-1 ${className}`}>
      {children}
    </span>
  );
}

// Split the model's key-points output (markdown bullets, or a plain paragraph
// if it didn't bullet) into clean list items.
function toBullets(text: string): string[] {
  const lines = text
    .split('\n')
    .map((line) => line.replace(/^\s*[-*•]\s*/, '').trim())
    .filter(Boolean);
  return lines.length > 0 ? lines : [text.trim()];
}

function getTimeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
