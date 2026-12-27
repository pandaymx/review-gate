import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingHttpHeaders } from 'node:http';
import {
  archivePriorPrComment,
  buildMarkedComment,
  decideCommentPlacement,
  formatVisualPrComment,
} from '../comment.ts';
import { truncateDiffByFile } from '../diff.ts';
import { isAlreadyReviewed, readState } from '../store.ts';
import type {
  CommitStatusState,
  CompareDelta,
  OpenPrItem,
  PrContext,
  ReleasePipelineJob,
  ReleaseWorkflowRunInfo,
  ReviewGateConfig,
  ReviewMode,
  SeverityCounts,
} from '../types.ts';
import { HttpStatusError, isValidHttpUrl } from './common.ts';

const gitlabBotLoginCache = new Map<string, string>();
const LOCK_MARKER_PREFIX = '<!-- review-gate:lock';

export type NormalizedGitLabWebhook =
  | { status: 'ignored'; reason: string }
  | {
      status: 'ok';
      repo: string;
      prNumber: number;
      headSha: string;
      headRef: string;
      baseRef: string;
      title: string;
      htmlUrl: string;
      prAuthor: string;
      draft: boolean;
      action: string;
      changedFilesCount: number;
    };

export type NormalizedPrMeta = {
  headSha: string;
  headRef: string;
  baseRef: string;
  title: string;
  htmlUrl: string;
  author: string;
  changedFilesCount: number;
  draft: boolean;
  state: string;
  merged: boolean;
  mergeCommitSha: string;
};

type GitLabDiffItem = {
  old_path?: string;
  new_path?: string;
  diff?: string;
  new_file?: boolean;
  renamed_file?: boolean;
  deleted_file?: boolean;
};

function getHeader(
  headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>,
  name: string,
): string {
  const raw = headers[name.toLowerCase()] ?? headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' ? value.trim() : '';
}

export function encodeGitLabProject(fullRepo: string): string {
  return encodeURIComponent(String(fullRepo || '').trim().replace(/^\/+|\/+$/g, ''));
}

export function mapCommitStatusToGitLabState(state: CommitStatusState | string): 'pending' | 'success' | 'failed' {
  const norm = String(state || '').trim().toLowerCase();
  if (norm === 'pending') return 'pending';
  if (norm === 'failure' || norm === 'error') return 'failed';
  return 'success';
}

function countDiffLines(diffText: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of String(diffText || '').split(/\r?\n/)) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  return { additions, deletions };
}

function formatGitLabDiffEntry(d: GitLabDiffItem): {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
} {
  const oldPath = String(d.old_path || d.new_path || '').trim();
  const newPath = String(d.new_path || d.old_path || '').trim();
  const status = d.new_file ? 'added' : d.deleted_file ? 'deleted' : d.renamed_file ? 'renamed' : 'modified';
  const rawDiff = String(d.diff || '');
  const { additions, deletions } = countDiffLines(rawDiff);
  const bodyLines = [
    `diff --git a/${oldPath} b/${newPath}`,
    `--- ${d.new_file ? '/dev/null' : `a/${oldPath}`}`,
    `+++ ${d.deleted_file ? '/dev/null' : `b/${newPath}`}`,
  ];
  if (rawDiff.trim()) {
    bodyLines.push(rawDiff.replace(/\s+$/, ''));
  }
  return {
    filename: newPath,
    status,
    additions,
    deletions,
    patch: bodyLines.join('\n'),
  };
}

export async function gitlabApi<T = unknown>(
  cfg: ReviewGateConfig,
  apiPath: string,
  {
    method = 'GET',
    body = null,
    accept = 'application/json',
    timeoutMs = 30000,
  }: {
    method?: string;
    body?: unknown;
    accept?: string;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const token = cfg.gitToken || cfg.forgejoToken;
  if (!token) {
    throw new Error('GIT_TOKEN (or FORGEJO_TOKEN) is not configured');
  }
  const baseUrl = (cfg.gitBaseUrl || cfg.forgejoBaseUrl).replace(/\/+$/, '');
  const url = `${baseUrl}${apiPath.startsWith('/') ? apiPath : `/${apiPath}`}`;
  const headers: Record<string, string> = {
    'PRIVATE-TOKEN': token,
    Accept: accept,
  };
  let payload: string | undefined;
  if (body !== null && body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(url, {
    method,
    headers,
    body: payload,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new HttpStatusError(
      `GitLab API ${method} ${apiPath} failed (${res.status}): ${text.slice(0, 400)}`,
      res.status,
    );
  }
  if (accept.includes('json')) {
    return (text.trim() ? JSON.parse(text) : null) as T;
  }
  return text as T;
}

export function parseGitLabWebhook(
  headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>,
  payload: Record<string, unknown>,
): NormalizedGitLabWebhook {
  const rawEvent = getHeader(headers, 'x-gitlab-event').toLowerCase();
  if (rawEvent !== 'merge request hook' && rawEvent !== 'merge_request') {
    return { status: 'ignored', reason: `event=${rawEvent || 'none'}` };
  }

  const attrs = (payload.object_attributes || {}) as {
    iid?: number;
    action?: string;
    draft?: boolean;
    work_in_progress?: boolean;
    title?: string;
    url?: string;
    source_branch?: string;
    target_branch?: string;
    oldrev?: string;
    sha?: string;
    last_commit?: { id?: string };
    author?: { username?: string };
  };

  const actionRaw = String(attrs.action || '').trim().toLowerCase();
  if (!['open', 'reopen', 'update'].includes(actionRaw)) {
    return { status: 'ignored', reason: `event=${rawEvent},action=${actionRaw || 'none'}` };
  }

  if (actionRaw === 'update' && !String(attrs.oldrev || '').trim()) {
    return { status: 'ignored', reason: 'mr_update_without_new_commits' };
  }

  const project = (payload.project || {}) as { path_with_namespace?: string };
  const user = (payload.user || {}) as { username?: string };
  const repo = String(project.path_with_namespace || '').trim();
  const prNumber = Number(attrs.iid || 0);
  const headSha = String(attrs.last_commit?.id || attrs.sha || '').trim();
  const normalizedAction = actionRaw === 'open' ? 'opened' : actionRaw === 'reopen' ? 'reopened' : 'synchronized';

  return {
    status: 'ok',
    repo,
    prNumber,
    headSha,
    headRef: String(attrs.source_branch || ''),
    baseRef: String(attrs.target_branch || ''),
    title: String(attrs.title || ''),
    htmlUrl: String(attrs.url || ''),
    prAuthor: String(user.username || attrs.author?.username || ''),
    draft: Boolean(attrs.draft || attrs.work_in_progress),
    action: normalizedAction,
    changedFilesCount: 0,
  };
}

export async function getGitLabBotLogin(cfg: ReviewGateConfig): Promise<string> {
  const token = cfg.gitToken || cfg.forgejoToken;
  const baseUrl = (cfg.gitBaseUrl || cfg.forgejoBaseUrl).replace(/\/+$/, '');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
  const cacheKey = `${baseUrl}|${tokenHash}`;
  const cached = gitlabBotLoginCache.get(cacheKey);
  if (cached) return cached;
  const user = await gitlabApi<{ username?: string }>(cfg, '/api/v4/user');
  const login = String(user?.username || '').trim();
  if (login) gitlabBotLoginCache.set(cacheKey, login);
  return login;
}

export async function getGitLabMrMeta(
  cfg: ReviewGateConfig,
  fullRepo: string,
  prNumber: number,
): Promise<NormalizedPrMeta> {
  const enc = encodeGitLabProject(fullRepo);
  const mr = await gitlabApi<Record<string, unknown>>(
    cfg,
    `/api/v4/projects/${enc}/merge_requests/${prNumber}`,
  );
  const diffRefs = (mr.diff_refs || {}) as { head_sha?: string };
  const authorObj = (mr.author || {}) as { username?: string };
  const state = String(mr.state || '').toLowerCase();
  return {
    headSha: String(mr.sha || diffRefs.head_sha || '').trim(),
    headRef: String(mr.source_branch || ''),
    baseRef: String(mr.target_branch || ''),
    title: String(mr.title || ''),
    htmlUrl: String(mr.web_url || ''),
    author: String(authorObj.username || ''),
    changedFilesCount: Number.parseInt(String(mr.changes_count || '0'), 10) || 0,
    draft: Boolean(mr.draft || mr.work_in_progress),
    state,
    merged: state === 'merged',
    mergeCommitSha: String(mr.merge_commit_sha || mr.squash_commit_sha || '').trim(),
  };
}

function extractGitLabRepoFromMr(mr: Record<string, unknown>, fallback = ''): string {
  const refs = (mr.references || {}) as { full?: string };
  if (typeof refs.full === 'string' && refs.full.includes('!')) {
    return refs.full.replace(/!\d+$/, '').trim();
  }
  const webUrl = String(mr.web_url || '');
  const m = webUrl.match(/^https?:\/\/[^/]+\/(.+?)\/-\/merge_requests\/\d+/i);
  if (m) return m[1];
  return fallback;
}

export async function listGitLabOpenPrs(
  cfg: ReviewGateConfig,
  { org = cfg.gitOrg || cfg.forgejoOrg, reposFilter = null }: { org?: string; reposFilter?: string[] | null } = {},
): Promise<OpenPrItem[]> {
  const state = readState(cfg.statePath);
  const rawMrs: Array<{ mr: Record<string, unknown>; fallbackRepo: string }> = [];

  if (reposFilter && reposFilter.length > 0) {
    for (const r of reposFilter) {
      const full = r.includes('/') ? r : `${org}/${r}`;
      const enc = encodeGitLabProject(full);
      const list = await gitlabApi<Array<Record<string, unknown>>>(
        cfg,
        `/api/v4/projects/${enc}/merge_requests?state=opened&per_page=50`,
      );
      for (const mr of list || []) {
        rawMrs.push({ mr, fallbackRepo: full });
      }
    }
  } else {
    let loaded = false;
    if (org) {
      try {
        const list = await gitlabApi<Array<Record<string, unknown>>>(
          cfg,
          `/api/v4/groups/${encodeURIComponent(org)}/merge_requests?state=opened&include_subgroups=true&per_page=50`,
        );
        for (const mr of list || []) {
          rawMrs.push({ mr, fallbackRepo: '' });
        }
        loaded = true;
      } catch (err) {
        if (!(err instanceof HttpStatusError && err.status === 404)) throw err;
      }
    }
    if (!loaded) {
      const list = await gitlabApi<Array<Record<string, unknown>>>(
        cfg,
        '/api/v4/merge_requests?state=opened&scope=all&per_page=50',
      );
      const prefix = org ? `${org.replace(/\/+$/, '').toLowerCase()}/` : '';
      for (const mr of list || []) {
        const repoPath = extractGitLabRepoFromMr(mr, '');
        if (!prefix || repoPath.toLowerCase().startsWith(prefix)) {
          rawMrs.push({ mr, fallbackRepo: repoPath });
        }
      }
    }
  }

  const results: OpenPrItem[] = [];
  for (const item of rawMrs) {
    const mr = item.mr;
    const repo = extractGitLabRepoFromMr(mr, item.fallbackRepo);
    const num = Number(mr.iid || 0);
    const diffRefs = (mr.diff_refs || {}) as { head_sha?: string };
    const headSha = String(mr.sha || diffRefs.head_sha || '').trim();
    const authorObj = (mr.author || {}) as { username?: string };
    results.push({
      repo,
      number: num,
      title: String(mr.title || ''),
      author: String(authorObj.username || ''),
      draft: Boolean(mr.draft || mr.work_in_progress),
      head_sha: headSha,
      head_ref: String(mr.source_branch || ''),
      base_ref: String(mr.target_branch || ''),
      html_url: String(mr.web_url || ''),
      updated_at: String(mr.updated_at || ''),
      already_reviewed: isAlreadyReviewed(state, repo, num, headSha),
    });
  }
  results.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return results;
}

async function fetchGitLabMrDiffItems(
  cfg: ReviewGateConfig,
  encProject: string,
  prNumber: number,
): Promise<GitLabDiffItem[]> {
  try {
    const diffs = await gitlabApi<GitLabDiffItem[]>(
      cfg,
      `/api/v4/projects/${encProject}/merge_requests/${prNumber}/diffs?per_page=100`,
    );
    return Array.isArray(diffs) ? diffs : [];
  } catch (err) {
    if (err instanceof HttpStatusError && err.status === 404) {
      const changesResp = await gitlabApi<{ changes?: GitLabDiffItem[] }>(
        cfg,
        `/api/v4/projects/${encProject}/merge_requests/${prNumber}/changes`,
      );
      return Array.isArray(changesResp?.changes) ? changesResp.changes : [];
    }
    throw err;
  }
}

export async function listGitLabMrFiles(
  cfg: ReviewGateConfig,
  fullRepo: string,
  prNumber: number,
): Promise<Array<{ filename: string; status: string }>> {
  const enc = encodeGitLabProject(fullRepo);
  const items = await fetchGitLabMrDiffItems(cfg, enc, prNumber);
  return items.map((d) => {
    const formatted = formatGitLabDiffEntry(d);
    return { filename: formatted.filename, status: formatted.status };
  });
}

export async function fetchGitLabPrContext(
  cfg: ReviewGateConfig,
  {
    fullRepo,
    prNumber,
    maxDiffBytes = 120000,
  }: {
    fullRepo: string;
    prNumber: number;
    maxDiffBytes?: number;
  },
): Promise<PrContext> {
  const enc = encodeGitLabProject(fullRepo);
  const shortName = fullRepo.split('/').filter(Boolean).pop() || fullRepo;
  const localPath = cfg.localProjectsRoot ? path.join(cfg.localProjectsRoot, shortName) : '';
  const localExists = Boolean(localPath && fs.existsSync(localPath));

  const [meta, rawDiffs, commits, notes, discussions] = await Promise.all([
    getGitLabMrMeta(cfg, fullRepo, prNumber),
    fetchGitLabMrDiffItems(cfg, enc, prNumber),
    gitlabApi<Array<{ id?: string; title?: string; message?: string; author_name?: string }>>(
      cfg,
      `/api/v4/projects/${enc}/merge_requests/${prNumber}/commits?per_page=100`,
    ),
    gitlabApi<Array<{ id?: number; body?: string; system?: boolean; author?: { username?: string }; updated_at?: string }>>(
      cfg,
      `/api/v4/projects/${enc}/merge_requests/${prNumber}/notes?per_page=100&sort=asc`,
    ),
    gitlabApi<Array<{ id?: string; notes?: Array<{ id?: number; body?: string; author?: { username?: string }; resolved?: boolean; resolvable?: boolean; created_at?: string }> }>>(
      cfg,
      `/api/v4/projects/${enc}/merge_requests/${prNumber}/discussions?per_page=100`,
    ),
  ]);

  const formattedDiffs = rawDiffs.map(formatGitLabDiffEntry);
  const totalAdditions = formattedDiffs.reduce((s, d) => s + d.additions, 0);
  const totalDeletions = formattedDiffs.reduce((s, d) => s + d.deletions, 0);
  const unifiedDiff = formattedDiffs.map((d) => d.patch).join('\n');
  const diffInfo = truncateDiffByFile(unifiedDiff, maxDiffBytes);

  const mrBodyResp = await gitlabApi<{ description?: string; updated_at?: string }>(
    cfg,
    `/api/v4/projects/${enc}/merge_requests/${prNumber}`,
  ).catch(() => ({ description: '', updated_at: '' }));

  const lockReviews = (Array.isArray(discussions) ? discussions : [])
    .filter((d) => {
      const first = d.notes?.[0];
      return Boolean(first && String(first.body || '').includes(LOCK_MARKER_PREFIX));
    })
    .map((d) => {
      const first = d.notes?.[0];
      const resolved = Boolean(first?.resolved);
      return {
        id: d.id ?? null,
        user: first?.author?.username || '',
        state: resolved ? 'APPROVED' : 'REQUEST_CHANGES',
        body: String(first?.body || '').slice(0, 500),
        submitted_at: first?.created_at || '',
      };
    });

  return {
    provider: 'gitlab',
    repo: fullRepo,
    number: prNumber,
    state: meta.state,
    merged: meta.merged,
    draft: meta.draft,
    title: meta.title,
    body: String(mrBodyResp.description || ''),
    author: meta.author,
    head: { ref: meta.headRef, sha: meta.headSha },
    base: { ref: meta.baseRef },
    html_url: meta.htmlUrl,
    updated_at: String(mrBodyResp.updated_at || ''),
    stats: {
      changed_files: formattedDiffs.length || meta.changedFilesCount,
      additions: totalAdditions,
      deletions: totalDeletions,
    },
    files: formattedDiffs.map((d) => ({
      filename: d.filename,
      status: d.status,
      additions: d.additions,
      deletions: d.deletions,
    })),
    commits: (Array.isArray(commits) ? commits : []).map((c) => ({
      sha: String(c.id || '').slice(0, 12),
      message: String(c.title || c.message || '').split(/\r?\n/)[0].trim(),
      author: String(c.author_name || ''),
    })),
    existing_reviews: lockReviews,
    existing_comments: (Array.isArray(notes) ? notes : [])
      .filter((n) => !n.system)
      .map((n) => ({
        id: n.id ?? null,
        user: n.author?.username || '',
        has_marker: String(n.body || '').includes(cfg.commentMarkerPrefix),
        body_preview: String(n.body || '').slice(0, 300),
        updated_at: n.updated_at || '',
      })),
    local_repo: {
      exists: localExists,
      path: localExists ? localPath : null,
      has_agents_md: localExists && fs.existsSync(path.join(localPath, 'AGENTS.md')),
      has_rules_md: localExists && fs.existsSync(path.join(localPath, '.agent', 'RULES.md')),
    },
    diff_meta: {
      truncated: diffInfo.truncated,
      total_bytes: diffInfo.totalBytes,
      truncated_files: diffInfo.truncatedFiles,
    },
    diff: diffInfo.diff,
  };
}

export async function fetchGitLabCompareDelta(
  cfg: ReviewGateConfig,
  {
    fullRepo,
    baseSha,
    headSha,
    includeDiff = true,
    maxDiffBytes = 80000,
  }: {
    fullRepo: string;
    baseSha: string;
    headSha: string;
    includeDiff?: boolean;
    maxDiffBytes?: number;
  },
): Promise<CompareDelta> {
  const cleanBase = baseSha.trim();
  const cleanHead = headSha.trim();
  if (!cleanBase || !cleanHead) {
    return { ok: false, error: 'baseSha and headSha are required', baseSha: cleanBase, headSha: cleanHead };
  }
  const enc = encodeGitLabProject(fullRepo);

  try {
    type CompareResp = {
      commits?: Array<{
        id?: string;
        title?: string;
        message?: string;
        author_name?: string;
        authored_date?: string;
        committed_date?: string;
        created_at?: string;
      }>;
      diffs?: GitLabDiffItem[];
    };
    const cmp = await gitlabApi<CompareResp>(
      cfg,
      `/api/v4/projects/${enc}/repository/compare?from=${encodeURIComponent(cleanBase)}&to=${encodeURIComponent(cleanHead)}&straight=false`,
    );
    const rawCommits = Array.isArray(cmp?.commits) ? cmp.commits : [];
    const sorted = [...rawCommits].sort((a, b) => {
      const ta = Date.parse(a?.committed_date || a?.authored_date || a?.created_at || '') || 0;
      const tb = Date.parse(b?.committed_date || b?.authored_date || b?.created_at || '') || 0;
      return ta - tb;
    });
    const commits = sorted.map((c) => ({
      sha: String(c.id || ''),
      shortSha: String(c.id || '').slice(0, 8),
      author: String(c.author_name || '').trim(),
      message: String(c.title || c.message || '').split(/\r?\n/)[0].trim(),
    }));
    const rawDiffs = Array.isArray(cmp?.diffs) ? cmp.diffs : [];
    const formattedDiffs = rawDiffs.map(formatGitLabDiffEntry);
    const files = formattedDiffs.map((f) => ({ filename: f.filename, status: f.status }));

    let deltaDiff = '';
    let diffBytes = 0;
    let diffTruncated = false;
    if (includeDiff && formattedDiffs.length > 0) {
      const chunks: string[] = [];
      for (const f of formattedDiffs) {
        const sec = `${f.patch}\n`;
        const secBytes = Buffer.byteLength(sec, 'utf8');
        if (diffBytes + secBytes > maxDiffBytes) {
          const remaining = Math.max(0, maxDiffBytes - diffBytes);
          if (remaining > 120) {
            chunks.push(Buffer.from(sec, 'utf8').subarray(0, remaining).toString('utf8'));
            diffBytes += remaining;
          }
          diffTruncated = true;
          break;
        }
        chunks.push(sec);
        diffBytes += secBytes;
      }
      deltaDiff = chunks.join('\n');
    }

    return {
      ok: true,
      repo: fullRepo,
      baseSha: cleanBase,
      headSha: cleanHead,
      totalCommits: commits.length,
      commits,
      files,
      deltaDiff,
      diffBytes,
      diffTruncated,
    };
  } catch (err) {
    return {
      ok: false,
      repo: fullRepo,
      baseSha: cleanBase,
      headSha: cleanHead,
      error: String(err instanceof Error ? err.message : err).slice(0, 300),
    };
  }
}

export async function postGitLabCommitStatus(
  cfg: ReviewGateConfig,
  {
    fullRepo,
    sha,
    state,
    description = '',
    context = '',
    targetUrl = '',
    dryRun = false,
  }: {
    fullRepo: string;
    sha: string;
    state: CommitStatusState | string;
    description?: string;
    context?: string;
    targetUrl?: string;
    dryRun?: boolean;
  },
): Promise<{
  dry_run?: boolean;
  repo: string;
  sha: string;
  id?: number | null;
  state?: string;
  context?: string;
  description?: string;
  payload?: Record<string, string>;
}> {
  const cleanSha = sha.trim();
  if (!cleanSha) throw new Error('sha is required for commit status');
  const glState = mapCommitStatusToGitLabState(state);
  const name = (context || cfg.commitStatusContext).trim() || cfg.commitStatusContext;
  const payload: Record<string, string> = {
    state: glState,
    name,
    description: description.slice(0, 140),
  };
  if (isValidHttpUrl(targetUrl)) {
    payload.target_url = targetUrl.trim();
  }
  if (dryRun) {
    return { dry_run: true, repo: fullRepo, sha: cleanSha, payload };
  }
  const enc = encodeGitLabProject(fullRepo);
  const res = await gitlabApi<{ id?: number; status?: string }>(
    cfg,
    `/api/v4/projects/${enc}/statuses/${encodeURIComponent(cleanSha)}`,
    { method: 'POST', body: payload },
  );
  return {
    repo: fullRepo,
    sha: cleanSha,
    id: res?.id ?? null,
    state: res?.status || glState,
    context: name,
    description: payload.description,
  };
}

export async function postGitLabIdempotentComment(
  cfg: ReviewGateConfig,
  {
    fullRepo,
    prNumber,
    body,
    headSha = '',
    verdict = 'COMMENT',
    submitReview = false,
    prAuthor = '',
    durationMs = 0,
    visual = true,
    reviewMode = 'full',
    prevSha = '',
    roundMode = 'per_sha',
    prevCounts = null,
    dryRun = false,
  }: {
    fullRepo: string;
    prNumber: number;
    body: string;
    headSha?: string;
    verdict?: string;
    submitReview?: boolean;
    prAuthor?: string;
    durationMs?: number;
    visual?: boolean;
    reviewMode?: ReviewMode;
    prevSha?: string;
    roundMode?: 'per_sha' | 'overwrite';
    prevCounts?: Partial<SeverityCounts> | null;
    dryRun?: boolean;
  },
): Promise<Record<string, unknown>> {
  const botDisplayName = cfg.botLogins[0] || 'review-gate';
  const publicBaseUrl = cfg.gitPublicBaseUrl || cfg.forgejoPublicBaseUrl;

  const renderForRound = (roundNum: number): string => {
    const rendered = visual
      ? formatVisualPrComment({
          fullRepo,
          prNumber,
          headSha,
          verdict,
          body,
          publicBaseUrl,
          durationMs,
          autoCommitStatus: cfg.autoCommitStatus,
          autoRequestChanges: cfg.autoRequestChanges,
          commitStatusContext: cfg.commitStatusContext,
          botDisplayName,
          reviewMode,
          prevSha,
          round: roundNum,
          prevCounts,
          provider: 'gitlab',
        })
      : body;
    return buildMarkedComment(fullRepo, prNumber, headSha, rendered, {
      round: roundNum,
      markerPrefix: cfg.commentMarkerPrefix,
    });
  };

  if (dryRun) {
    const previewBody = renderForRound(1);
    return {
      dry_run: true,
      provider: 'gitlab',
      repo: fullRepo,
      pr: prNumber,
      verdict,
      submit_review: submitReview,
      body_length: previewBody.length,
      marker: previewBody.split('\n')[0],
    };
  }

  const enc = encodeGitLabProject(fullRepo);
  const mrBase = `/api/v4/projects/${enc}/merge_requests/${prNumber}`;
  const notes = await gitlabApi<Array<{ id?: number; body?: string; system?: boolean }>>(
    cfg,
    `${mrBase}/notes?per_page=100&sort=asc`,
  );
  const userNotes = (Array.isArray(notes) ? notes : []).filter((n) => !n.system);
  const placement = decideCommentPlacement({
    existingComments: userNotes.map((n) => ({ id: n.id ?? null, body: n.body || '', html_url: '' })),
    headSha,
    roundMode,
    markerPrefix: cfg.commentMarkerPrefix,
  });
  const markedBody = renderForRound(placement.round);

  let noteRes: { id?: number } | null = null;
  let action: 'created' | 'updated';
  let archivedCommentId: number | string | null = null;
  const noteUrl = (noteId: number | string | null | undefined): string => (
    publicBaseUrl && noteId ? `${publicBaseUrl}/${fullRepo}/-/merge_requests/${prNumber}#note_${noteId}` : ''
  );

  if (placement.action === 'patch' && placement.targetCommentId !== null) {
    noteRes = await gitlabApi<{ id?: number }>(
      cfg,
      `${mrBase}/notes/${placement.targetCommentId}`,
      { method: 'PUT', body: { body: markedBody } },
    );
    action = 'updated';
  } else {
    noteRes = await gitlabApi<{ id?: number }>(
      cfg,
      `${mrBase}/notes`,
      { method: 'POST', body: { body: markedBody } },
    );
    action = 'created';

    if (
      placement.action === 'create_and_archive'
      && placement.archiveComment?.id !== null
      && placement.archiveComment?.id !== undefined
    ) {
      try {
        const archivedBody = archivePriorPrComment(placement.archiveComment.body, {
          repo: fullRepo,
          prNumber,
          oldRound: placement.archiveComment.round,
          oldSha: placement.archiveComment.sha,
          newRound: placement.round,
          newSha: headSha,
          newCommentId: noteRes?.id ?? null,
          newCommentUrl: noteUrl(noteRes?.id),
          markerPrefix: cfg.commentMarkerPrefix,
          provider: 'gitlab',
        });
        await gitlabApi(cfg, `${mrBase}/notes/${placement.archiveComment.id}`, {
          method: 'PUT',
          body: { body: archivedBody },
        });
        archivedCommentId = placement.archiveComment.id;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[gitlab] failed to archive prior note #${placement.archiveComment.id}: ${msg}`);
      }
    }
  }

  let reviewAction = 'noop';
  let reviewReason = submitReview ? '' : 'disabled';
  let reviewId: string | number | null = null;

  if (submitReview) {
    const botLogin = await getGitLabBotLogin(cfg);
    let resolvedAuthor = prAuthor.trim();
    if (!resolvedAuthor) {
      const mrMeta = await getGitLabMrMeta(cfg, fullRepo, prNumber);
      resolvedAuthor = mrMeta.author;
    }

    if (botLogin && resolvedAuthor && botLogin.toLowerCase() === resolvedAuthor.toLowerCase()) {
      reviewAction = 'skipped_self_pr';
      reviewReason = 'bot_is_mr_author';
    } else {
      const discussions = await gitlabApi<Array<{
        id?: string;
        notes?: Array<{
          id?: number;
          body?: string;
          author?: { username?: string };
          resolvable?: boolean;
          resolved?: boolean;
        }>;
      }>>(cfg, `${mrBase}/discussions?per_page=100`);
      const normBot = botLogin.trim().toLowerCase();
      const lockDiscussions = (Array.isArray(discussions) ? discussions : []).filter((d) => {
        const first = d.notes?.[0];
        if (!d.id || !first) return false;
        const author = String(first.author?.username || '').trim().toLowerCase();
        return (!normBot || author === normBot) && String(first.body || '').includes(LOCK_MARKER_PREFIX);
      });
      const unresolvedLocks = lockDiscussions.filter((d) => d.notes?.[0] && d.notes[0].resolved === false);
      const normVerdict = verdict.trim().toUpperCase();
      const shortSha = headSha.slice(0, 8) || 'HEAD';

      if (normVerdict === 'REQUEST_CHANGES') {
        if (unresolvedLocks.length > 0) {
          reviewAction = 'noop_already_requested';
          reviewReason = 'unresolved_lock_discussion_exists';
          reviewId = unresolvedLocks[0].id ?? null;
        } else {
          const lockBody = [
            `${LOCK_MARKER_PREFIX} repo=${fullRepo} pr=${prNumber} sha=${headSha.slice(0, 12)} -->`,
            `Automated review (\`${shortSha}\`) found blocking or high-severity issues (**REQUEST_CHANGES**). Merge is locked by gate policy.`,
            '',
            '- See the review summary note above for full details and verification steps.',
            '- Push a new commit after addressing the findings to trigger automatic re-review and auto-resolve this thread.',
            '- Project Maintainers may manually resolve this thread to bypass in an emergency.',
          ].join('\n');
          const created = await gitlabApi<{ id?: string }>(cfg, `${mrBase}/discussions`, {
            method: 'POST',
            body: { body: lockBody },
          });
          reviewAction = 'request_changes';
          reviewReason = 'blocking_findings';
          reviewId = created?.id ?? null;
        }
      } else if (normVerdict === 'APPROVE' || normVerdict === 'COMMENT') {
        if (unresolvedLocks.length > 0) {
          for (const disc of unresolvedLocks) {
            await gitlabApi(cfg, `${mrBase}/discussions/${encodeURIComponent(String(disc.id))}`, {
              method: 'PUT',
              body: { resolved: true },
            });
          }
          reviewAction = 'unblock_approve';
          reviewReason = normVerdict === 'APPROVE' ? 'resolved_approved' : 'resolved_non_blocking_comments';
          reviewId = unresolvedLocks[0].id ?? null;
        } else {
          reviewAction = 'noop';
          reviewReason = 'no_prior_lock';
        }
      } else {
        reviewAction = 'noop';
        reviewReason = `unsupported_verdict:${normVerdict}`;
      }
    }
  }

  return {
    provider: 'gitlab',
    action,
    repo: fullRepo,
    pr: prNumber,
    round: placement.round,
    archived_comment_id: archivedCommentId,
    comment_id: noteRes?.id ?? null,
    comment_url: noteUrl(noteRes?.id),
    review_id: reviewId,
    review_action: reviewAction,
    review_reason: reviewReason,
  };
}

export async function listGitLabOpenIssues(
  cfg: ReviewGateConfig,
  fullRepo: string,
): Promise<Array<{ number: number; title: string; labels: string[] }>> {
  const enc = encodeGitLabProject(fullRepo);
  const issues = await gitlabApi<Array<{ iid?: number; title?: string; labels?: Array<string | { name?: string }> }>>(
    cfg,
    `/api/v4/projects/${enc}/issues?state=opened&per_page=50`,
  );
  return (Array.isArray(issues) ? issues : []).map((issue) => ({
    number: Number(issue.iid || 0),
    title: String(issue.title || ''),
    labels: (issue.labels || []).map((l) => (typeof l === 'string' ? l : String(l?.name || ''))).filter(Boolean),
  }));
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (typeof t.unref === 'function') t.unref();
  });
}

export async function mergeGitLabMr(
  cfg: ReviewGateConfig,
  fullRepo: string,
  prNumber: number,
  mergeMethod: 'squash' | 'merge' | 'rebase' = 'squash',
  opts: { pollAttempts?: number; pollDelayMs?: number } = {},
): Promise<{ mergeCommitSha: string }> {
  const enc = encodeGitLabProject(fullRepo);
  const res = await gitlabApi<Record<string, unknown>>(
    cfg,
    `/api/v4/projects/${enc}/merge_requests/${prNumber}/merge`,
    {
      method: 'PUT',
      body: {
        squash: mergeMethod === 'squash',
        should_remove_source_branch: true,
      },
    },
  );
  let mergeCommitSha = String(res?.merge_commit_sha || res?.squash_commit_sha || '').trim();
  const attempts = opts.pollAttempts ?? 6;
  const delayMs = opts.pollDelayMs ?? 500;
  for (let i = 0; !mergeCommitSha && i < attempts; i += 1) {
    if (delayMs > 0) await waitMs(delayMs);
    try {
      const mr = await getGitLabMrMeta(cfg, fullRepo, prNumber);
      mergeCommitSha = mr.mergeCommitSha;
    } catch {
      // Retry next poll tick
    }
  }
  return { mergeCommitSha };
}

export async function dispatchGitLabPipeline(
  cfg: ReviewGateConfig,
  fullRepo: string,
  ref: string,
): Promise<{ id?: number; webUrl?: string }> {
  const enc = encodeGitLabProject(fullRepo);
  const res = await gitlabApi<{ id?: number; web_url?: string }>(
    cfg,
    `/api/v4/projects/${enc}/pipeline`,
    { method: 'POST', body: { ref: ref || 'main' } },
  );
  return { id: res?.id, webUrl: res?.web_url };
}

const GL_FAIL_STATUSES = new Set(['failed', 'canceled', 'cancelled']);
const GL_RUNNING_STATUSES = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'manual', 'scheduled']);
const GL_OK_STATUSES = new Set(['success', 'skipped']);

function parseMs(iso: unknown): number {
  const t = Date.parse(String(iso || ''));
  return Number.isFinite(t) ? t : 0;
}

export function matchGitLabPipeline(
  pipelinesPayload: unknown,
  jobsPayload: unknown,
  opts: { commitSha: string; sinceMs?: number },
): {
  workflowRun: ReleaseWorkflowRunInfo | null;
  jobs: ReleasePipelineJob[];
  pipelineState: 'waiting' | 'running' | 'success' | 'failed';
} {
  const targetSha = String(opts.commitSha || '').trim().toLowerCase();
  const rawPipelines = Array.isArray(pipelinesPayload)
    ? (pipelinesPayload as Array<Record<string, unknown>>)
    : [];
  const rawJobs = Array.isArray(jobsPayload)
    ? (jobsPayload as Array<Record<string, unknown>>)
    : [];

  const matched = rawPipelines
    .filter((p) => {
      const sha = String(p.sha || '').trim().toLowerCase();
      if (!sha || !targetSha) return false;
      const minLen = Math.min(sha.length, targetSha.length);
      if (sha !== targetSha && !(minLen >= 7 && (sha.startsWith(targetSha) || targetSha.startsWith(sha)))) {
        return false;
      }
      if (opts.sinceMs && p.created_at) {
        const createdMs = parseMs(p.created_at);
        if (createdMs > 0 && createdMs < opts.sinceMs - 60_000) return false;
      }
      return true;
    })
    .sort((a, b) => Number(b.id || 0) - Number(a.id || 0));

  const best = matched[0] || null;
  const workflowRun: ReleaseWorkflowRunInfo | null = best
    ? (() => {
        const startedAt = String(best.started_at || best.created_at || '');
        const stoppedAt = String(best.finished_at || '');
        const rawSec = Number(best.duration || 0);
        const durationMs = rawSec > 0
          ? Math.round(rawSec * 1000)
          : (startedAt && stoppedAt ? Math.max(0, parseMs(stoppedAt) - parseMs(startedAt)) : 0);
        return {
          id: Number(best.id || 0),
          runNumber: Number(best.iid || best.id || 0),
          workflowId: 'gitlab-ci',
          status: String(best.status || 'pending').toLowerCase(),
          htmlUrl: String(best.web_url || ''),
          startedAt,
          stoppedAt,
          durationMs,
        };
      })()
    : null;

  const jobs: ReleasePipelineJob[] = rawJobs
    .map((j) => {
      const startedAt = String(j.started_at || j.created_at || '');
      const updatedAt = String(j.finished_at || j.started_at || j.created_at || '');
      const rawSec = Number(j.duration || 0);
      const durationMs = rawSec > 0
        ? Math.round(rawSec * 1000)
        : (startedAt && updatedAt ? Math.max(0, parseMs(updatedAt) - parseMs(startedAt)) : 0);
      return {
        id: Number(j.id || 0),
        name: String(j.name || j.stage || 'job'),
        workflowId: String(j.stage || 'gitlab-ci'),
        runNumber: workflowRun?.runNumber || 0,
        status: String(j.status || 'pending').toLowerCase(),
        url: String(j.web_url || workflowRun?.htmlUrl || ''),
        startedAt,
        updatedAt,
        durationMs,
      };
    })
    .sort((a, b) => a.id - b.id);

  if (!workflowRun && jobs.length === 0) {
    return { workflowRun: null, jobs: [], pipelineState: 'waiting' };
  }

  const runSt = workflowRun?.status || '';
  const jobStatuses = jobs.map((j) => j.status);
  if (GL_FAIL_STATUSES.has(runSt) || jobStatuses.some((s) => GL_FAIL_STATUSES.has(s))) {
    return { workflowRun, jobs, pipelineState: 'failed' };
  }
  if (GL_RUNNING_STATUSES.has(runSt) || jobStatuses.some((s) => GL_RUNNING_STATUSES.has(s))) {
    return { workflowRun, jobs, pipelineState: 'running' };
  }
  if (
    (GL_OK_STATUSES.has(runSt) || (!runSt && jobs.length > 0))
    && jobStatuses.every((s) => GL_OK_STATUSES.has(s))
  ) {
    return { workflowRun, jobs, pipelineState: 'success' };
  }
  return { workflowRun, jobs, pipelineState: 'running' };
}

export async function fetchGitLabPipelineStatus(
  cfg: ReviewGateConfig,
  fullRepo: string,
  opts: { commitSha: string; sinceMs?: number },
): Promise<{
  workflowRun: ReleaseWorkflowRunInfo | null;
  jobs: ReleasePipelineJob[];
  pipelineState: 'waiting' | 'running' | 'success' | 'failed';
}> {
  const enc = encodeGitLabProject(fullRepo);
  const pipelines = await gitlabApi<Array<Record<string, unknown>>>(
    cfg,
    `/api/v4/projects/${enc}/pipelines?sha=${encodeURIComponent(opts.commitSha)}&per_page=15`,
  );
  const initial = matchGitLabPipeline(pipelines, [], opts);
  if (!initial.workflowRun?.id) return initial;
  const jobs = await gitlabApi<Array<Record<string, unknown>>>(
    cfg,
    `/api/v4/projects/${enc}/pipelines/${initial.workflowRun.id}/jobs?per_page=50`,
  );
  return matchGitLabPipeline(pipelines, jobs, opts);
}
