import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  archivePriorPrComment,
  buildMarkedComment,
  decideCommentPlacement,
  formatVisualPrComment,
} from '../comment.ts';
import { truncateDiffByFile } from '../diff.ts';
import { isAlreadyReviewed, readState } from '../store.ts';
import { decideFormalReviewAction } from '../strategy.ts';
import type {
  CommitStatusState,
  CompareDelta,
  OpenPrItem,
  PrContext,
  ReleaseJobLogResult,
  ReleasePipelineJob,
  ReleasePipelineJobStep,
  ReleaseWorkflowRunInfo,
  ReviewGateConfig,
  ReviewMode,
  SeverityCounts,
} from '../types.ts';
import { HttpStatusError, isValidHttpUrl, splitRepo } from './common.ts';
import type { NormalizedPrMeta } from './gitlab.ts';

const GITHUB_API_VERSION = '2022-11-28';
const ETAG_CACHE_MAX = 200;

const githubBotLoginCache = new Map<string, string>();
const githubEtagCache = new Map<string, { etag: string; data: unknown }>();

export function clearGitHubCache(): void {
  githubEtagCache.clear();
  githubBotLoginCache.clear();
}

function getBaseUrl(cfg: ReviewGateConfig): string {
  const raw = (cfg.gitBaseUrl || 'https://api.github.com').replace(/\/+$/, '');
  return raw;
}

function getPublicBaseUrl(cfg: ReviewGateConfig): string {
  if (cfg.gitPublicBaseUrl) return cfg.gitPublicBaseUrl.replace(/\/+$/, '');
  const apiBase = getBaseUrl(cfg);
  return apiBase === 'https://api.github.com' ? 'https://github.com' : apiBase;
}

function getToken(cfg: ReviewGateConfig): string {
  return cfg.gitToken || cfg.forgejoToken || '';
}

function buildHeaders(token: string, accept: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: accept,
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'User-Agent': 'review-gate/0.6',
  };
}

function setEtagCache(key: string, etag: string, data: unknown): void {
  if (githubEtagCache.size >= ETAG_CACHE_MAX) {
    const oldestKey = githubEtagCache.keys().next().value;
    if (oldestKey !== undefined) githubEtagCache.delete(oldestKey);
  }
  githubEtagCache.set(key, { etag, data });
}

export async function githubApi<T = unknown>(
  cfg: ReviewGateConfig,
  apiPath: string,
  {
    method = 'GET',
    body = null,
    accept = 'application/vnd.github+json',
    timeoutMs = 30000,
    useEtag = false,
  }: {
    method?: string;
    body?: unknown;
    accept?: string;
    timeoutMs?: number;
    useEtag?: boolean;
  } = {},
): Promise<T> {
  const token = getToken(cfg);
  if (!token) {
    throw new Error('GIT_TOKEN (or GITHUB_TOKEN) is not configured');
  }
  const baseUrl = getBaseUrl(cfg);
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const url = `${baseUrl}${normalizedPath}`;
  const headers = buildHeaders(token, accept);

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);
  const cacheKey = `${tokenHash}|${accept}|${url}`;
  const upperMethod = method.toUpperCase();
  const cached = upperMethod === 'GET' && useEtag ? githubEtagCache.get(cacheKey) : undefined;
  if (cached?.etag) {
    headers['If-None-Match'] = cached.etag;
  }

  let payload: string | undefined;
  if (body !== null && body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const res = await fetch(url, {
    method: upperMethod,
    headers,
    body: payload,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (res.status === 304 && cached) {
    return cached.data as T;
  }

  const text = await res.text();
  if (!res.ok) {
    throw new HttpStatusError(
      `GitHub API ${upperMethod} ${normalizedPath} failed (${res.status}): ${text.slice(0, 400)}`,
      res.status,
    );
  }

  const parsed = accept.includes('json')
    ? (text.trim() ? JSON.parse(text) : null)
    : text;

  if (upperMethod === 'GET' && useEtag) {
    const etag = res.headers.get('etag');
    if (etag) setEtagCache(cacheKey, etag, parsed);
  }

  return parsed as T;
}

export function normalizeGitHubReviewEvent(event: string): 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT' {
  const norm = String(event || '').trim().toUpperCase();
  if (norm === 'APPROVE' || norm === 'APPROVED') return 'APPROVE';
  if (norm === 'REQUEST_CHANGES') return 'REQUEST_CHANGES';
  return 'COMMENT';
}

export function mapCommitStatusToGitHubState(
  state: CommitStatusState | string,
): 'pending' | 'success' | 'failure' | 'error' {
  const norm = String(state || '').trim().toLowerCase();
  if (norm === 'pending') return 'pending';
  if (norm === 'failure') return 'failure';
  if (norm === 'error') return 'error';
  // GitHub commit statuses do not support "warning"; treat non-blocking warnings as success.
  return 'success';
}

export async function getGitHubBotLogin(cfg: ReviewGateConfig): Promise<string> {
  const token = getToken(cfg);
  const baseUrl = getBaseUrl(cfg);
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
  const cacheKey = `${baseUrl}|${tokenHash}`;
  const cached = githubBotLoginCache.get(cacheKey);
  if (cached) return cached;
  try {
    const user = await githubApi<{ login?: string }>(cfg, '/user');
    const login = String(user?.login || '').trim();
    if (login) {
      githubBotLoginCache.set(cacheKey, login);
      return login;
    }
  } catch (err) {
    if (err instanceof HttpStatusError && err.status === 403) {
      return cfg.botLogins[0] || 'github-actions[bot]';
    }
    throw err;
  }
  return cfg.botLogins[0] || 'github-actions[bot]';
}

type GitHubPrResponse = {
  number?: number;
  title?: string;
  body?: string;
  state?: string;
  merged?: boolean;
  draft?: boolean;
  html_url?: string;
  updated_at?: string;
  changed_files?: number;
  additions?: number;
  deletions?: number;
  merge_commit_sha?: string | null;
  user?: { login?: string };
  head?: { ref?: string; sha?: string; label?: string };
  base?: { ref?: string; sha?: string; label?: string };
};

type GitHubFileItem = {
  filename?: string;
  status?: string;
  additions?: number;
  deletions?: number;
  patch?: string;
  previous_filename?: string;
};

export async function getGitHubPrMeta(
  cfg: ReviewGateConfig,
  fullRepo: string,
  prNumber: number,
): Promise<NormalizedPrMeta> {
  const { owner, repo } = splitRepo(fullRepo);
  const pr = await githubApi<GitHubPrResponse>(
    cfg,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}`,
  );
  return {
    headSha: String(pr.head?.sha || ''),
    headRef: String(pr.head?.ref || ''),
    baseRef: String(pr.base?.ref || ''),
    title: String(pr.title || ''),
    htmlUrl: String(pr.html_url || ''),
    author: String(pr.user?.login || ''),
    changedFilesCount: Number(pr.changed_files || 0),
    draft: Boolean(pr.draft),
    state: String(pr.state || ''),
    merged: Boolean(pr.merged),
    mergeCommitSha: String(pr.merge_commit_sha || ''),
  };
}

export async function listGitHubOpenPrs(
  cfg: ReviewGateConfig,
  { org = cfg.gitOrg || cfg.forgejoOrg, reposFilter = null }: { org?: string; reposFilter?: string[] | null } = {},
): Promise<OpenPrItem[]> {
  const state = readState(cfg.statePath);
  const targetRepos: string[] = [];

  if (reposFilter && reposFilter.length > 0) {
    for (const r of reposFilter) {
      targetRepos.push(r.includes('/') ? r : `${org}/${r}`);
    }
  } else if (org) {
    type RepoLite = { full_name?: string; archived?: boolean; open_issues_count?: number };
    const encOrg = encodeURIComponent(org);
    let repos: RepoLite[] = [];
    try {
      const list = await githubApi<RepoLite[]>(
        cfg,
        `/orgs/${encOrg}/repos?per_page=50&sort=pushed`,
        { useEtag: true },
      );
      repos = Array.isArray(list) ? list : [];
    } catch (err) {
      if (err instanceof HttpStatusError && err.status === 404) {
        const list = await githubApi<RepoLite[]>(
          cfg,
          `/users/${encOrg}/repos?per_page=50&sort=pushed`,
          { useEtag: true },
        );
        repos = Array.isArray(list) ? list : [];
      } else {
        throw err;
      }
    }
    for (const r of repos) {
      if (!r.full_name || r.archived) continue;
      if ((r.open_issues_count ?? 1) > 0) {
        targetRepos.push(r.full_name);
      }
      if (targetRepos.length >= 25) break;
    }
  }

  const results: OpenPrItem[] = [];
  for (const fullRepo of targetRepos) {
    const { owner, repo } = splitRepo(fullRepo);
    const prs = await githubApi<GitHubPrResponse[]>(
      cfg,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&per_page=50`,
      { useEtag: true },
    );
    if (!Array.isArray(prs)) continue;
    for (const pr of prs) {
      const num = Number(pr.number || 0);
      const headSha = String(pr.head?.sha || '');
      results.push({
        repo: fullRepo,
        number: num,
        title: String(pr.title || ''),
        author: String(pr.user?.login || ''),
        draft: Boolean(pr.draft),
        head_sha: headSha,
        head_ref: String(pr.head?.ref || ''),
        base_ref: String(pr.base?.ref || ''),
        html_url: String(pr.html_url || ''),
        updated_at: String(pr.updated_at || ''),
        already_reviewed: isAlreadyReviewed(state, fullRepo, num, headSha),
      });
    }
  }
  results.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return results;
}

function buildUnifiedDiffFromFiles(files: GitHubFileItem[]): string {
  const sections: string[] = [];
  for (const f of files) {
    const newPath = String(f.filename || '').trim();
    if (!newPath) continue;
    const oldPath = String(f.previous_filename || newPath).trim();
    const isAdded = f.status === 'added';
    const isRemoved = f.status === 'removed';
    const lines = [
      `diff --git a/${oldPath} b/${newPath}`,
      `--- ${isAdded ? '/dev/null' : `a/${oldPath}`}`,
      `+++ ${isRemoved ? '/dev/null' : `b/${newPath}`}`,
    ];
    if (f.patch && f.patch.trim()) {
      lines.push(f.patch.replace(/\s+$/, ''));
    }
    sections.push(lines.join('\n'));
  }
  return sections.join('\n');
}

export async function listGitHubPrFiles(
  cfg: ReviewGateConfig,
  fullRepo: string,
  prNumber: number,
): Promise<Array<{ filename: string; status: string }>> {
  const { owner, repo } = splitRepo(fullRepo);
  const files = await githubApi<GitHubFileItem[]>(
    cfg,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/files?per_page=100`,
  );
  return (Array.isArray(files) ? files : []).map((f) => ({
    filename: String(f.filename || ''),
    status: String(f.status || 'modified'),
  }));
}

export async function fetchGitHubPrContext(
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
  const { owner, repo } = splitRepo(fullRepo);
  const shortName = fullRepo.split('/').filter(Boolean).pop() || fullRepo;
  const localPath = cfg.localProjectsRoot ? path.join(cfg.localProjectsRoot, shortName) : '';
  const localExists = Boolean(localPath && fs.existsSync(localPath));
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  const [pr, files, commits, reviews, comments, rawDiffRes] = await Promise.all([
    githubApi<GitHubPrResponse>(cfg, `${base}/pulls/${prNumber}`),
    githubApi<GitHubFileItem[]>(cfg, `${base}/pulls/${prNumber}/files?per_page=100`),
    githubApi<Array<{ sha?: string; commit?: { message?: string; author?: { name?: string } }; author?: { login?: string } }>>(
      cfg,
      `${base}/pulls/${prNumber}/commits?per_page=100`,
    ),
    githubApi<Array<{ id?: number; user?: { login?: string }; state?: string; body?: string; submitted_at?: string }>>(
      cfg,
      `${base}/pulls/${prNumber}/reviews?per_page=100`,
    ),
    githubApi<Array<{ id?: number; user?: { login?: string }; body?: string; updated_at?: string }>>(
      cfg,
      `${base}/issues/${prNumber}/comments?per_page=100`,
    ),
    githubApi<string>(cfg, `${base}/pulls/${prNumber}`, { accept: 'application/vnd.github.v3.diff' })
      .catch((err) => {
        if (err instanceof HttpStatusError && err.status === 406) {
          return null;
        }
        throw err;
      }),
  ]);

  const fileList = Array.isArray(files) ? files : [];
  const rawDiff = typeof rawDiffRes === 'string'
    ? rawDiffRes
    : buildUnifiedDiffFromFiles(fileList);
  const diffInfo = truncateDiffByFile(rawDiff, maxDiffBytes);

  return {
    provider: 'github',
    repo: fullRepo,
    number: Number(pr.number || prNumber),
    state: String(pr.state || ''),
    merged: Boolean(pr.merged),
    draft: Boolean(pr.draft),
    title: String(pr.title || ''),
    body: String(pr.body || ''),
    author: pr.user?.login || '',
    head: { ref: pr.head?.ref || '', sha: pr.head?.sha || '', label: pr.head?.label || '' },
    base: { ref: pr.base?.ref || '', sha: pr.base?.sha || '', label: pr.base?.label || '' },
    html_url: String(pr.html_url || ''),
    updated_at: String(pr.updated_at || ''),
    stats: {
      changed_files: Number(pr.changed_files ?? fileList.length),
      additions: Number(pr.additions ?? 0),
      deletions: Number(pr.deletions ?? 0),
    },
    files: fileList.map((f) => ({
      filename: String(f.filename || ''),
      status: String(f.status || 'modified'),
      additions: Number(f.additions ?? 0),
      deletions: Number(f.deletions ?? 0),
    })),
    commits: (Array.isArray(commits) ? commits : []).map((c) => ({
      sha: String(c.sha || '').slice(0, 12),
      message: String(c.commit?.message || '').split(/\r?\n/)[0].trim(),
      author: c.author?.login || c.commit?.author?.name || '',
    })),
    existing_reviews: (Array.isArray(reviews) ? reviews : []).map((rv) => ({
      id: rv.id ?? null,
      user: rv.user?.login || '',
      state: rv.state || '',
      body: String(rv.body || '').slice(0, 500),
      submitted_at: rv.submitted_at || '',
    })),
    existing_comments: (Array.isArray(comments) ? comments : []).map((cm) => ({
      id: cm.id ?? null,
      user: cm.user?.login || '',
      has_marker: String(cm.body || '').includes(cfg.commentMarkerPrefix),
      body_preview: String(cm.body || '').slice(0, 300),
      updated_at: cm.updated_at || '',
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

export async function fetchGitHubCompareDelta(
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
  const { owner, repo } = splitRepo(fullRepo);

  try {
    type CompareResp = {
      total_commits?: number;
      commits?: Array<{
        sha?: string;
        author?: { login?: string };
        commit?: { message?: string; author?: { name?: string; date?: string }; committer?: { date?: string } };
      }>;
      files?: GitHubFileItem[];
    };
    const cmp = await githubApi<CompareResp>(
      cfg,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(cleanBase)}...${encodeURIComponent(cleanHead)}`,
    );
    const rawCommits = Array.isArray(cmp?.commits) ? cmp.commits : [];
    const sorted = [...rawCommits].sort((a, b) => {
      const ta = Date.parse(a?.commit?.committer?.date || a?.commit?.author?.date || '') || 0;
      const tb = Date.parse(b?.commit?.committer?.date || b?.commit?.author?.date || '') || 0;
      return ta - tb;
    });
    const commits = sorted.map((c) => ({
      sha: String(c.sha || ''),
      shortSha: String(c.sha || '').slice(0, 8),
      author: String(c.author?.login || c.commit?.author?.name || '').trim(),
      message: String(c.commit?.message || '').split(/\r?\n/)[0].trim(),
    }));
    const rawFiles = Array.isArray(cmp?.files) ? cmp.files : [];
    const files = rawFiles.map((f) => ({
      filename: String(f.filename || ''),
      status: String(f.status || 'modified'),
    }));

    let deltaDiff = '';
    let diffBytes = 0;
    let diffTruncated = false;
    if (includeDiff && rawFiles.length > 0) {
      const chunks: string[] = [];
      for (const f of rawFiles) {
        const newPath = String(f.filename || '').trim();
        if (!newPath) continue;
        const oldPath = String(f.previous_filename || newPath).trim();
        const header = [
          `diff --git a/${oldPath} b/${newPath}`,
          `--- ${f.status === 'added' ? '/dev/null' : `a/${oldPath}`}`,
          `+++ ${f.status === 'removed' ? '/dev/null' : `b/${newPath}`}`,
        ];
        if (f.patch && f.patch.trim()) header.push(f.patch.replace(/\s+$/, ''));
        const section = `${header.join('\n')}\n`;
        const secBytes = Buffer.byteLength(section, 'utf8');
        if (diffBytes + secBytes > maxDiffBytes) {
          const remaining = Math.max(0, maxDiffBytes - diffBytes);
          if (remaining > 120) {
            chunks.push(Buffer.from(section, 'utf8').subarray(0, remaining).toString('utf8'));
            diffBytes += remaining;
          }
          diffTruncated = true;
          break;
        }
        chunks.push(section);
        diffBytes += secBytes;
      }
      deltaDiff = chunks.join('\n');
    }

    return {
      ok: true,
      repo: fullRepo,
      baseSha: cleanBase,
      headSha: cleanHead,
      totalCommits: Number(cmp?.total_commits ?? commits.length),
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

export async function postGitHubCommitStatus(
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
  const ghState = mapCommitStatusToGitHubState(state);
  const resolvedContext = (context || cfg.commitStatusContext).trim() || cfg.commitStatusContext;
  const payload: Record<string, string> = {
    state: ghState,
    description: description.slice(0, 140),
    context: resolvedContext,
  };
  if (isValidHttpUrl(targetUrl)) {
    payload.target_url = targetUrl.trim();
  }
  if (dryRun) {
    return { dry_run: true, repo: fullRepo, sha: cleanSha, payload };
  }
  const { owner, repo } = splitRepo(fullRepo);
  const res = await githubApi<{ id?: number; state?: string }>(
    cfg,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/statuses/${encodeURIComponent(cleanSha)}`,
    { method: 'POST', body: payload },
  );
  return {
    repo: fullRepo,
    sha: cleanSha,
    id: res?.id ?? null,
    state: res?.state || ghState,
    context: resolvedContext,
    description: payload.description,
  };
}

export async function postGitHubIdempotentComment(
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
  const publicBaseUrl = getPublicBaseUrl(cfg);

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
          provider: 'github',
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
      provider: 'github',
      repo: fullRepo,
      pr: prNumber,
      verdict,
      submit_review: submitReview,
      body_length: previewBody.length,
      marker: previewBody.split('\n')[0],
    };
  }

  const { owner, repo } = splitRepo(fullRepo);
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const existing = await githubApi<Array<{ id?: number; body?: string; html_url?: string }>>(
    cfg,
    `${base}/issues/${prNumber}/comments?per_page=100`,
  );
  const placement = decideCommentPlacement({
    existingComments: Array.isArray(existing) ? existing : [],
    headSha,
    roundMode,
    markerPrefix: cfg.commentMarkerPrefix,
  });
  const markedBody = renderForRound(placement.round);

  let commentRes: { id?: number; html_url?: string } | null = null;
  let action: 'created' | 'updated';
  let archivedCommentId: number | string | null = null;

  if (placement.action === 'patch' && placement.targetCommentId !== null) {
    commentRes = await githubApi<{ id?: number; html_url?: string }>(
      cfg,
      `${base}/issues/comments/${placement.targetCommentId}`,
      { method: 'PATCH', body: { body: markedBody } },
    );
    action = 'updated';
  } else {
    commentRes = await githubApi<{ id?: number; html_url?: string }>(
      cfg,
      `${base}/issues/${prNumber}/comments`,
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
          newCommentId: commentRes?.id ?? null,
          newCommentUrl: commentRes?.html_url || '',
          markerPrefix: cfg.commentMarkerPrefix,
          provider: 'github',
        });
        await githubApi(cfg, `${base}/issues/comments/${placement.archiveComment.id}`, {
          method: 'PATCH',
          body: { body: archivedBody },
        });
        archivedCommentId = placement.archiveComment.id;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[github] failed to archive prior comment #${placement.archiveComment.id}: ${msg}`);
      }
    }
  }

  let reviewRes: { id?: number; state?: string } | null = null;
  let reviewAction = 'noop';
  let reviewReason = submitReview ? '' : 'disabled';

  if (submitReview) {
    const botLogin = await getGitHubBotLogin(cfg);
    let resolvedPrAuthor = prAuthor.trim();
    if (!resolvedPrAuthor) {
      const prMeta = await githubApi<{ user?: { login?: string } }>(cfg, `${base}/pulls/${prNumber}`);
      resolvedPrAuthor = String(prMeta?.user?.login || '').trim();
    }
    const existingReviews = await githubApi<Array<{
      id?: number;
      user?: { login?: string };
      state?: string;
      commit_id?: string;
    }>>(cfg, `${base}/pulls/${prNumber}/reviews?per_page=100`);
    const reviewList = Array.isArray(existingReviews) ? existingReviews : [];
    const decision = decideFormalReviewAction({
      enabled: true,
      verdict,
      botLogin,
      prAuthor: resolvedPrAuthor,
      existingReviews: reviewList.map((r) => ({
        ...r,
        dismissed: String(r.state || '').trim().toUpperCase() === 'DISMISSED',
      })),
      headSha,
    });
    reviewAction = decision.action;
    reviewReason = decision.reason;

    const shortSha = headSha.slice(0, 8) || 'HEAD';
    if (decision.action === 'request_changes' || decision.action === 'unblock_approve') {
      const normBot = botLogin.trim().toLowerCase();
      const stalePending = reviewList.filter((r) => (
        r
        && r.id
        && normBot
        && String(r.user?.login || '').trim().toLowerCase() === normBot
        && String(r.state || '').trim().toUpperCase() === 'PENDING'
      ));
      for (const p of stalePending) {
        try {
          await githubApi(cfg, `${base}/pulls/${prNumber}/reviews/${p.id}`, { method: 'DELETE' });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[github] failed to delete stale PENDING review #${p.id} on ${fullRepo}#${prNumber}: ${msg}`);
        }
      }
    }

    try {
      if (decision.action === 'request_changes') {
        const reviewBody = [
          `Automated review (\`${shortSha}\`) found blocking or high-severity issues (**REQUEST_CHANGES**). Merge is locked by gate policy.`,
          '',
          '- See the summary comment above for full details and verification steps.',
          '- Push a new commit after addressing the findings to trigger automatic re-review and unlock.',
          '- Repository Owners may dismiss this review to bypass in an emergency.',
        ].join('\n');
        reviewRes = await githubApi<{ id?: number; state?: string }>(cfg, `${base}/pulls/${prNumber}/reviews`, {
          method: 'POST',
          body: {
            body: reviewBody,
            commit_id: headSha || undefined,
            event: 'REQUEST_CHANGES',
          },
        });
      } else if (decision.action === 'unblock_approve') {
        const note = verdict === 'COMMENT' ? ' (non-blocking notes remain in the summary comment)' : '';
        const reviewBody = `Automated re-review (\`${shortSha}\`) verified previous blocking issues are resolved${note}. Prior \`REQUEST_CHANGES\` lock lifted.`;
        reviewRes = await githubApi<{ id?: number; state?: string }>(cfg, `${base}/pulls/${prNumber}/reviews`, {
          method: 'POST',
          body: {
            body: reviewBody,
            commit_id: headSha || undefined,
            // GitHub expects "APPROVE" (not Forgejo's "APPROVED").
            event: 'APPROVE',
          },
        });
      }
    } catch (err) {
      if (err instanceof HttpStatusError && err.status === 422) {
        console.warn(`[github] skipped formal review on ${fullRepo}#${prNumber} (422): ${err.message}`);
        reviewAction = 'skipped_422';
        reviewReason = 'github_review_422';
      } else {
        throw err;
      }
    }
  }

  return {
    provider: 'github',
    action,
    repo: fullRepo,
    pr: prNumber,
    round: placement.round,
    archived_comment_id: archivedCommentId,
    comment_id: commentRes?.id ?? null,
    comment_url: commentRes?.html_url ?? null,
    review_id: reviewRes?.id ?? null,
    review_action: reviewAction,
    review_reason: reviewReason,
  };
}

export async function postGitHubPullReview(
  cfg: ReviewGateConfig,
  {
    fullRepo,
    prNumber,
    reviewPayload,
    dryRun = false,
  }: {
    fullRepo: string;
    prNumber: number;
    reviewPayload: { body?: string; commit_id?: string; event?: string; comments?: unknown[] };
    dryRun?: boolean;
  },
): Promise<Record<string, unknown>> {
  const payload = {
    body: reviewPayload.body || '',
    commit_id: reviewPayload.commit_id || undefined,
    event: normalizeGitHubReviewEvent(reviewPayload.event || 'COMMENT'),
    comments: Array.isArray(reviewPayload.comments) ? reviewPayload.comments : [],
  };
  if (dryRun) {
    return {
      dry_run: true,
      provider: 'github',
      repo: fullRepo,
      pr: prNumber,
      event: payload.event,
      commit_id: payload.commit_id || null,
      comments_count: payload.comments.length,
    };
  }
  const { owner, repo } = splitRepo(fullRepo);
  const res = await githubApi<{ id?: number; state?: string }>(
    cfg,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/reviews`,
    { method: 'POST', body: payload },
  );
  return {
    provider: 'github',
    repo: fullRepo,
    pr: prNumber,
    review_id: res?.id ?? null,
    state: res?.state ?? null,
  };
}

export async function listGitHubOpenIssues(
  cfg: ReviewGateConfig,
  fullRepo: string,
): Promise<Array<{ number: number; title: string; labels: string[] }>> {
  const { owner, repo } = splitRepo(fullRepo);
  const items = await githubApi<Array<{
    number?: number;
    title?: string;
    labels?: Array<string | { name?: string }>;
    pull_request?: unknown;
  }>>(cfg, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&per_page=50`);
  // GitHub's /issues endpoint includes PRs; exclude items carrying pull_request.
  return (Array.isArray(items) ? items : [])
    .filter((item) => !item.pull_request)
    .map((issue) => ({
      number: Number(issue.number || 0),
      title: String(issue.title || ''),
      labels: (issue.labels || []).map((l) => (typeof l === 'string' ? l : String(l?.name || ''))).filter(Boolean),
    }));
}

export async function mergeGitHubPr(
  cfg: ReviewGateConfig,
  fullRepo: string,
  prNumber: number,
  mergeMethod: 'squash' | 'merge' | 'rebase' = 'squash',
): Promise<{ mergeCommitSha: string }> {
  const { owner, repo } = splitRepo(fullRepo);
  const res = await githubApi<{ sha?: string }>(
    cfg,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/merge`,
    {
      method: 'PUT',
      body: { merge_method: mergeMethod },
    },
  );
  return { mergeCommitSha: String(res?.sha || '').trim() };
}

export async function dispatchGitHubWorkflow(
  cfg: ReviewGateConfig,
  fullRepo: string,
  workflowId: string,
  ref: string,
): Promise<{ ok: boolean }> {
  const { owner, repo } = splitRepo(fullRepo);
  await githubApi(
    cfg,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`,
    {
      method: 'POST',
      body: { ref: ref || 'main' },
    },
  );
  return { ok: true };
}

const GH_FAIL_CONCLUSIONS = new Set([
  'failure',
  'cancelled',
  'canceled',
  'timed_out',
  'action_required',
  'startup_failure',
]);
const GH_OK_CONCLUSIONS = new Set(['success', 'skipped', 'neutral']);
const GH_RUNNING_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);

function parseMs(iso: unknown): number {
  const t = Date.parse(String(iso || ''));
  return Number.isFinite(t) ? t : 0;
}

function shaMatches(candidate: string, target: string): boolean {
  const c = String(candidate || '').trim().toLowerCase();
  const t = String(target || '').trim().toLowerCase();
  if (!c || !t) return false;
  if (c === t) return true;
  const minLen = Math.min(c.length, t.length);
  return minLen >= 7 && (c.startsWith(t) || t.startsWith(c));
}

function normalizeGitHubRunStatus(status: string, conclusion: string): string {
  const st = status.toLowerCase();
  const cc = conclusion.toLowerCase();
  if (st === 'completed') {
    if (GH_OK_CONCLUSIONS.has(cc)) return cc === 'neutral' ? 'success' : cc;
    if (GH_FAIL_CONCLUSIONS.has(cc)) return cc;
    return cc || 'success';
  }
  if (st === 'in_progress') return 'running';
  return st || 'queued';
}

export function matchGitHubPipeline(
  runsPayload: unknown,
  jobsPayload: unknown,
  opts: { commitSha: string; deployWorkflows?: string[]; sinceMs?: number },
): {
  workflowRun: ReleaseWorkflowRunInfo | null;
  jobs: ReleasePipelineJob[];
  pipelineState: 'waiting' | 'running' | 'success' | 'failed';
} {
  const targetSha = String(opts.commitSha || '').trim();
  const preferred = new Set((opts.deployWorkflows || []).map((w) => w.toLowerCase()));
  const rawRuns = Array.isArray((runsPayload as { workflow_runs?: unknown[] } | null)?.workflow_runs)
    ? (runsPayload as { workflow_runs: Array<Record<string, unknown>> }).workflow_runs
    : [];
  const rawJobs = Array.isArray((jobsPayload as { jobs?: unknown[] } | null)?.jobs)
    ? (jobsPayload as { jobs: Array<Record<string, unknown>> }).jobs
    : [];

  const isPreferred = (r: Record<string, unknown>): boolean => {
    if (preferred.size === 0) return false;
    const wfPath = String(r.path || '').toLowerCase();
    const wfBase = wfPath.split('/').pop() || '';
    const wfName = String(r.name || '').toLowerCase();
    return preferred.has(wfPath) || preferred.has(wfBase) || preferred.has(wfName);
  };

  const matchedRuns = rawRuns
    .filter((r) => {
      if (!shaMatches(String(r.head_sha || ''), targetSha)) return false;
      if (opts.sinceMs && r.created_at) {
        const createdMs = parseMs(r.created_at);
        if (createdMs > 0 && createdMs < opts.sinceMs - 60_000) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const aPref = isPreferred(a) ? 1 : 0;
      const bPref = isPreferred(b) ? 1 : 0;
      if (aPref !== bPref) return bPref - aPref;
      return Number(b.run_number || b.id || 0) - Number(a.run_number || a.id || 0);
    });

  const best = matchedRuns[0] || null;
  const workflowRun: ReleaseWorkflowRunInfo | null = best
    ? (() => {
        const startedAt = String(best.run_started_at || best.created_at || '');
        const stoppedAt = String(best.status === 'completed' ? (best.updated_at || '') : '');
        const durationMs = startedAt && stoppedAt ? Math.max(0, parseMs(stoppedAt) - parseMs(startedAt)) : 0;
        const rawPath = String(best.path || '');
        const wfLabel = rawPath ? (rawPath.split('/').pop() || rawPath) : String(best.name || 'github-actions');
        const unifiedStatus = normalizeGitHubRunStatus(String(best.status || ''), String(best.conclusion || ''));
        return {
          id: Number(best.id || 0),
          runNumber: Number(best.run_number || best.id || 0),
          workflowId: wfLabel,
          status: unifiedStatus,
          htmlUrl: String(best.html_url || ''),
          startedAt,
          stoppedAt,
          durationMs,
        };
      })()
    : null;

  const jobs: ReleasePipelineJob[] = rawJobs
    .map((j) => {
      const rawStatus = String(j.status || 'queued').toLowerCase();
      const rawConclusion = String(j.conclusion || '').toLowerCase();
      const startedAt = String(j.started_at || j.created_at || '');
      const updatedAt = String(j.completed_at || j.started_at || '');
      const durationMs = startedAt && updatedAt ? Math.max(0, parseMs(updatedAt) - parseMs(startedAt)) : 0;
      const rawSteps = Array.isArray(j.steps) ? (j.steps as Array<Record<string, unknown>>) : [];
      const steps: ReleasePipelineJobStep[] = rawSteps.map((s) => ({
        number: Number(s.number || 0),
        name: String(s.name || ''),
        status: String(s.status || '').toLowerCase(),
        conclusion: String(s.conclusion || '').toLowerCase(),
        startedAt: String(s.started_at || ''),
        completedAt: String(s.completed_at || ''),
      }));
      return {
        id: Number(j.id || 0),
        name: String(j.name || 'job'),
        workflowId: workflowRun?.workflowId || String(j.workflow_name || 'github-actions'),
        runNumber: workflowRun?.runNumber || 0,
        status: normalizeGitHubRunStatus(rawStatus, rawConclusion),
        conclusion: rawConclusion,
        url: String(j.html_url || workflowRun?.htmlUrl || ''),
        startedAt,
        updatedAt,
        durationMs,
        steps,
        hasLogs: rawStatus === 'completed',
      };
    })
    .sort((a, b) => a.id - b.id);

  if (!workflowRun && jobs.length === 0) {
    return { workflowRun: null, jobs: [], pipelineState: 'waiting' };
  }

  const runRawStatus = String(best?.status || '').toLowerCase();
  const runRawConclusion = String(best?.conclusion || '').toLowerCase();
  const jobStatuses = jobs.map((j) => j.status);

  if (
    GH_FAIL_CONCLUSIONS.has(runRawConclusion)
    || jobStatuses.some((s) => GH_FAIL_CONCLUSIONS.has(s))
  ) {
    return { workflowRun, jobs, pipelineState: 'failed' };
  }
  if (
    GH_RUNNING_STATUSES.has(runRawStatus)
    || jobStatuses.some((s) => s === 'running' || GH_RUNNING_STATUSES.has(s))
  ) {
    return { workflowRun, jobs, pipelineState: 'running' };
  }
  if (
    (runRawStatus === 'completed' && GH_OK_CONCLUSIONS.has(runRawConclusion))
    || (!best && jobs.length > 0 && jobStatuses.every((s) => GH_OK_CONCLUSIONS.has(s)))
  ) {
    return { workflowRun, jobs, pipelineState: 'success' };
  }
  return { workflowRun, jobs, pipelineState: 'running' };
}

export async function fetchGitHubPipelineStatus(
  cfg: ReviewGateConfig,
  fullRepo: string,
  opts: { commitSha: string; deployWorkflows?: string[]; sinceMs?: number },
): Promise<{
  workflowRun: ReleaseWorkflowRunInfo | null;
  jobs: ReleasePipelineJob[];
  pipelineState: 'waiting' | 'running' | 'success' | 'failed';
}> {
  const { owner, repo } = splitRepo(fullRepo);
  const runsPayload = await githubApi<Record<string, unknown>>(
    cfg,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?head_sha=${encodeURIComponent(opts.commitSha)}&per_page=15`,
    { useEtag: true },
  );
  const initial = matchGitHubPipeline(runsPayload, { jobs: [] }, opts);
  if (!initial.workflowRun?.id) return initial;
  const jobsPayload = await githubApi<Record<string, unknown>>(
    cfg,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${initial.workflowRun.id}/jobs?per_page=50`,
    { useEtag: true },
  );
  return matchGitHubPipeline(runsPayload, jobsPayload, opts);
}

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const ERROR_LINE_RE = /##\[error\]|\bERROR\b|FAILED|AssertionError|TypeError/;

function redactSecrets(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/gh[pousr]_[A-Za-z0-9_]{16,}/g, '[REDACTED_GH_TOKEN]')
    .replace(/github_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED_GH_PAT]')
    .replace(/sk-[A-Za-z0-9_-]{16,}/g, '[REDACTED_API_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, '$1[REDACTED_TOKEN]');
}

export function sanitizeAndFormatJobLog(
  rawText: string,
  { maxLines = 400, maxBytes = 512 * 1024 }: { maxLines?: number; maxBytes?: number } = {},
): { excerpt: string; totalLines: number; truncated: boolean; errorLines: number[] } {
  const cleaned = redactSecrets(String(rawText || '').replace(ANSI_RE, ''));
  let allLines = cleaned.split(/\r?\n/);
  // Drop trailing empty line from final newline.
  if (allLines.length > 1 && allLines[allLines.length - 1] === '') {
    allLines.pop();
  }
  const totalLines = allLines.length;
  let truncated = false;

  if (Buffer.byteLength(cleaned, 'utf8') > maxBytes) {
    truncated = true;
    const rawTail = Buffer.from(cleaned, 'utf8');
    const tailText = rawTail.subarray(Math.max(0, rawTail.length - maxBytes)).toString('utf8');
    const firstErrIdx = allLines.findIndex((l) => l.includes('##[error]'));
    if (firstErrIdx >= 0 && firstErrIdx < Math.max(0, totalLines - maxLines)) {
      const start = Math.max(0, firstErrIdx - 10);
      const end = Math.min(totalLines, firstErrIdx + 30);
      const headChunk = allLines.slice(start, end);
      const tailLines = tailText.split(/\r?\n/);
      allLines = [
        `... (truncated ${start} earlier lines) ...`,
        ...headChunk,
        '... (omitted middle output) ...',
        ...tailLines.slice(Math.max(0, tailLines.length - Math.max(40, maxLines - headChunk.length - 2))),
      ];
    } else {
      allLines = tailText.split(/\r?\n/);
    }
  }

  let displayLines = allLines;
  if (displayLines.length > maxLines) {
    truncated = true;
    const firstErrIdx = displayLines.findIndex((l) => l.includes('##[error]'));
    if (firstErrIdx >= 0 && firstErrIdx < displayLines.length - maxLines) {
      const headStart = Math.max(0, firstErrIdx - 10);
      const headEnd = Math.min(displayLines.length, firstErrIdx + 30);
      const headSlice = displayLines.slice(headStart, headEnd);
      const tailBudget = Math.max(40, maxLines - headSlice.length - 2);
      displayLines = [
        `... (showing around first ##[error] at line ${firstErrIdx + 1}) ...`,
        ...headSlice,
        `... (omitted lines up to tail) ...`,
        ...displayLines.slice(-tailBudget),
      ];
    } else {
      displayLines = [
        `... (truncated ${displayLines.length - maxLines} earlier lines) ...`,
        ...displayLines.slice(-(maxLines - 1)),
      ];
    }
  }

  const errorLines: number[] = [];
  for (let i = 0; i < displayLines.length; i += 1) {
    if (ERROR_LINE_RE.test(displayLines[i])) {
      errorLines.push(i + 1);
    }
  }

  return {
    excerpt: displayLines.join('\n'),
    totalLines,
    truncated,
    errorLines,
  };
}

export async function fetchGitHubJobLog(
  cfg: ReviewGateConfig,
  fullRepo: string,
  jobId: number,
  {
    jobName = '',
    htmlUrl = '',
    status = '',
    maxLines = 400,
  }: {
    jobName?: string;
    htmlUrl?: string;
    status?: string;
    maxLines?: number;
  } = {},
): Promise<ReleaseJobLogResult> {
  const token = getToken(cfg);
  const fetchedAt = new Date().toISOString();
  if (!token) {
    throw new Error('GIT_TOKEN (or GITHUB_TOKEN) is not configured');
  }
  const { owner, repo } = splitRepo(fullRepo);
  const baseUrl = getBaseUrl(cfg);
  const apiUrl = `${baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/jobs/${jobId}/logs`;
  const headers = buildHeaders(token, 'application/vnd.github+json');

  // Use redirect: 'manual' so Authorization is NEVER forwarded to Azure Blob SAS URLs.
  const res = await fetch(apiUrl, {
    method: 'GET',
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(30000),
  });

  if (res.status === 404 || res.status === 410) {
    return {
      jobId,
      jobName: jobName || `job-${jobId}`,
      provider: 'github',
      status: status || 'unknown',
      available: false,
      truncated: false,
      totalLines: 0,
      errorLines: [],
      excerpt: '',
      htmlUrl,
      fetchedAt,
      note: res.status === 404
        ? 'Job log not available yet (GitHub only exposes logs after a job completes).'
        : 'Job log has expired on GitHub.',
    };
  }

  let rawText = '';
  if (res.status === 301 || res.status === 302 || res.status === 303 || res.status === 307 || res.status === 308) {
    const location = res.headers.get('location') || '';
    if (!isValidHttpUrl(location)) {
      throw new HttpStatusError(`GitHub job log redirect missing valid Location header (${res.status})`, res.status);
    }
    const blobRes = await fetch(location, {
      method: 'GET',
      signal: AbortSignal.timeout(30000),
    });
    if (!blobRes.ok) {
      throw new HttpStatusError(`Failed to download GitHub job log blob (${blobRes.status})`, blobRes.status);
    }
    rawText = await blobRes.text();
  } else if (res.ok) {
    rawText = await res.text();
  } else {
    const errText = await res.text().catch(() => '');
    throw new HttpStatusError(
      `GitHub API GET /actions/jobs/${jobId}/logs failed (${res.status}): ${errText.slice(0, 300)}`,
      res.status,
    );
  }

  const formatted = sanitizeAndFormatJobLog(rawText, { maxLines });
  try {
    fs.mkdirSync(cfg.logsDir, { recursive: true });
    fs.writeFileSync(path.join(cfg.logsDir, `gh-job-${jobId}.log`), `${formatted.excerpt}\n`, 'utf8');
  } catch {
    // Best-effort log caching
  }

  return {
    jobId,
    jobName: jobName || `job-${jobId}`,
    provider: 'github',
    status: status || 'completed',
    available: true,
    truncated: formatted.truncated,
    totalLines: formatted.totalLines,
    errorLines: formatted.errorLines,
    excerpt: formatted.excerpt,
    htmlUrl,
    fetchedAt,
  };
}
