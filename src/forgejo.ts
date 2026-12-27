import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  archivePriorPrComment,
  buildMarkedComment,
  decideCommentPlacement,
  formatVisualPrComment,
} from './comment.ts';
import { truncateDiffByFile } from './diff.ts';
import { isAlreadyReviewed, readState } from './store.ts';
import { decideFormalReviewAction, normalizeForgejoReviewEvent } from './strategy.ts';
import type {
  CommitStatusState,
  CompareDelta,
  GitProviderType,
  OpenPrItem,
  PrContext,
  ReviewGateConfig,
  ReviewMode,
  SeverityCounts,
} from './types.ts';
import { HttpStatusError, getRepoShortName, splitRepo } from './providers/common.ts';
import {
  fetchGitLabCompareDelta,
  fetchGitLabPrContext,
  getGitLabBotLogin,
  getGitLabMrMeta,
  listGitLabOpenPrs,
  postGitLabCommitStatus,
  postGitLabIdempotentComment,
} from './providers/gitlab.ts';
import type { NormalizedPrMeta } from './providers/gitlab.ts';

export { HttpStatusError, getRepoShortName, splitRepo };
export type { NormalizedPrMeta };

const VALID_COMMIT_STATES = new Set<CommitStatusState>(['pending', 'success', 'failure', 'error', 'warning']);
const botLoginCache = new Map<string, string>();

export type NormalizedRepo = {
  provider: GitProviderType | 'github';
  fullRepo: string;
  prFromUrl: number | null;
};

export function normalizeRepo(
  repoInput: string,
  defaultOrg = 'acme',
  providerHint?: GitProviderType | 'github',
): NormalizedRepo {
  const raw = String(repoInput || '').trim();
  if (!raw) throw new Error('Repository identifier is required');

  const glUrlMatch = raw.match(/^https?:\/\/([^/]+)\/(.+?)(?:\/-\/merge_requests\/(\d+))(?:\.git)?\/?$/i);
  if (glUrlMatch) {
    return {
      provider: 'gitlab',
      fullRepo: glUrlMatch[2].replace(/\/+$/, ''),
      prFromUrl: glUrlMatch[3] ? Number.parseInt(glUrlMatch[3], 10) : null,
    };
  }

  const prUrlMatch = raw.match(/^https?:\/\/([^/]+)\/(.+?)\/(?:pulls|pull)\/(\d+)(?:\.git)?\/?$/i);
  if (prUrlMatch) {
    const host = prUrlMatch[1].toLowerCase();
    const provider: GitProviderType | 'github' = host.includes('github.com')
      ? 'github'
      : (providerHint || 'forgejo');
    return {
      provider,
      fullRepo: prUrlMatch[2].replace(/\/+$/, ''),
      prFromUrl: prUrlMatch[3] ? Number.parseInt(prUrlMatch[3], 10) : null,
    };
  }

  const repoUrlMatch = raw.match(/^https?:\/\/([^/]+)\/(.+?)(?:\.git)?\/?$/i);
  if (repoUrlMatch) {
    const host = repoUrlMatch[1].toLowerCase();
    const fullRepo = repoUrlMatch[2].replace(/\/+$/, '');
    const provider: GitProviderType | 'github' = host.includes('github.com')
      ? 'github'
      : (providerHint || 'forgejo');
    return { provider, fullRepo, prFromUrl: null };
  }

  const cleaned = raw.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  if (cleaned.includes('/')) {
    const parts = cleaned.split('/').filter(Boolean);
    if (parts.length < 2) throw new Error(`Invalid repository format: ${raw}`);
    return { provider: providerHint || 'forgejo', fullRepo: parts.join('/'), prFromUrl: null };
  }
  return { provider: providerHint || 'forgejo', fullRepo: `${defaultOrg}/${cleaned}`, prFromUrl: null };
}

export async function forgejoApi<T = unknown>(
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
    throw new Error('FORGEJO_TOKEN (or GIT_TOKEN) is not configured');
  }
  const baseUrl = (cfg.gitBaseUrl || cfg.forgejoBaseUrl).replace(/\/+$/, '');
  const url = `${baseUrl}${apiPath.startsWith('/') ? apiPath : `/${apiPath}`}`;
  const headers: Record<string, string> = {
    Authorization: `token ${token}`,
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
      `Forgejo API ${method} ${apiPath} failed (${res.status}): ${text.slice(0, 400)}`,
      res.status,
    );
  }
  if (accept.includes('json')) {
    return (text.trim() ? JSON.parse(text) : null) as T;
  }
  return text as T;
}

export async function getPrMeta(
  cfg: ReviewGateConfig,
  repoInput: string,
  prNumber: number,
  provider?: GitProviderType | null,
): Promise<NormalizedPrMeta> {
  const norm = normalizeRepo(repoInput, cfg.gitOrg || cfg.forgejoOrg, provider || cfg.gitProvider);
  const resolved = provider || (norm.provider === 'gitlab' ? 'gitlab' : cfg.gitProvider);
  if (resolved === 'gitlab') {
    return getGitLabMrMeta(cfg, norm.fullRepo, prNumber);
  }
  const { owner, repo } = splitRepo(norm.fullRepo);
  const pr = await forgejoApi<{
    head?: { sha?: string; ref?: string };
    base?: { ref?: string };
    title?: string;
    html_url?: string;
    user?: { login?: string };
    changed_files?: number;
    draft?: boolean;
    state?: string;
    merged?: boolean;
    merge_commit_sha?: string;
  }>(cfg, `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}`);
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

export async function listOpenPrs(
  cfg: ReviewGateConfig,
  { org = cfg.gitOrg || cfg.forgejoOrg, reposFilter = null }: { org?: string; reposFilter?: string[] | null } = {},
): Promise<OpenPrItem[]> {
  if (cfg.gitProvider === 'gitlab') {
    return listGitLabOpenPrs(cfg, { org, reposFilter });
  }
  const state = readState(cfg.statePath);
  const repoSet = reposFilter && reposFilter.length > 0
    ? new Set(reposFilter.map((r) => (r.includes('/') ? r : `${org}/${r}`)))
    : null;

  type RepoLite = { full_name?: string; name?: string; open_pr_counter?: number; archived?: boolean };
  const targetRepos: RepoLite[] = [];

  if (repoSet) {
    for (const full of repoSet) {
      const { repo } = splitRepo(full);
      targetRepos.push({ full_name: full, name: repo, open_pr_counter: 1 });
    }
  } else {
    let page = 1;
    while (page <= 20) {
      const batch = await forgejoApi<RepoLite[]>(
        cfg,
        `/api/v1/orgs/${encodeURIComponent(org)}/repos?limit=50&page=${page}`,
      );
      if (!Array.isArray(batch) || batch.length === 0) break;
      for (const r of batch) {
        if ((r.open_pr_counter || 0) > 0 && !r.archived) {
          targetRepos.push(r);
        }
      }
      if (batch.length < 50) break;
      page += 1;
    }
  }

  type ForgejoPr = {
    number: number;
    title?: string;
    draft?: boolean;
    html_url?: string;
    updated_at?: string;
    user?: { login?: string };
    head?: { sha?: string; ref?: string };
    base?: { ref?: string };
  };

  const results: OpenPrItem[] = [];
  for (const r of targetRepos) {
    const fullRepo = r.full_name || `${org}/${r.name || ''}`;
    const { owner, repo } = splitRepo(fullRepo);
    const prs = await forgejoApi<ForgejoPr[]>(
      cfg,
      `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&limit=50`,
    );
    if (!Array.isArray(prs)) continue;
    for (const pr of prs) {
      const headSha = pr.head?.sha || '';
      results.push({
        repo: fullRepo,
        number: pr.number,
        title: pr.title || '',
        author: pr.user?.login || '',
        draft: Boolean(pr.draft),
        head_sha: headSha,
        head_ref: pr.head?.ref || '',
        base_ref: pr.base?.ref || '',
        html_url: pr.html_url || '',
        updated_at: pr.updated_at || '',
        already_reviewed: isAlreadyReviewed(state, fullRepo, pr.number, headSha),
      });
    }
  }
  results.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return results;
}

export async function fetchPrContext(
  cfg: ReviewGateConfig,
  {
    repoInput,
    prNumber = null,
    provider = null,
    maxDiffBytes = 120000,
  }: {
    repoInput: string;
    prNumber?: number | null;
    provider?: GitProviderType | 'github' | null;
    maxDiffBytes?: number;
  },
): Promise<PrContext> {
  const norm = normalizeRepo(repoInput, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
  const resolvedProvider = provider || norm.provider;
  const resolvedPr = prNumber || norm.prFromUrl;
  if (!resolvedPr || !Number.isFinite(Number(resolvedPr))) {
    throw new Error('PR number (--pr) is required');
  }
  const num = Number(resolvedPr);
  const fullRepo = norm.fullRepo;
  if (resolvedProvider === 'gitlab') {
    return fetchGitLabPrContext(cfg, { fullRepo, prNumber: num, maxDiffBytes });
  }
  const { owner, repo } = splitRepo(fullRepo);
  const localPath = cfg.localProjectsRoot ? path.join(cfg.localProjectsRoot, getRepoShortName(fullRepo)) : '';
  const localExists = Boolean(localPath && fs.existsSync(localPath));

  if (resolvedProvider === 'github') {
    const fields =
      'number,title,body,author,state,isDraft,headRefName,headRefOid,baseRefName,url,files,commits,comments,reviews,additions,deletions,changedFiles,updatedAt';
    const rawMeta = execFileSync('gh', ['pr', 'view', String(num), '--repo', fullRepo, '--json', fields], {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    });
    const meta = JSON.parse(rawMeta) as Record<string, unknown>;
    const rawDiff = execFileSync('gh', ['pr', 'diff', String(num), '--repo', fullRepo], {
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
    });
    const diffInfo = truncateDiffByFile(rawDiff, maxDiffBytes);
    const files = (meta.files as Array<{ path: string; additions?: number; deletions?: number }> | undefined) || [];
    const commits = (meta.commits as Array<{ oid?: string; messageHeadline?: string; authors?: Array<{ login?: string; name?: string }> }> | undefined) || [];
    const reviews = (meta.reviews as Array<{ id?: string; author?: { login?: string }; state?: string; body?: string }> | undefined) || [];
    const comments = (meta.comments as Array<{ id?: string; author?: { login?: string }; body?: string }> | undefined) || [];

    return {
      provider: 'github',
      repo: fullRepo,
      number: Number(meta.number),
      state: String(meta.state || '').toLowerCase(),
      merged: String(meta.state || '').toLowerCase() === 'merged',
      draft: Boolean(meta.isDraft),
      title: String(meta.title || ''),
      body: String(meta.body || ''),
      author: (meta.author as { login?: string } | undefined)?.login || '',
      head: { ref: String(meta.headRefName || ''), sha: String(meta.headRefOid || '') },
      base: { ref: String(meta.baseRefName || '') },
      html_url: String(meta.url || ''),
      stats: {
        changed_files: Number(meta.changedFiles ?? files.length),
        additions: Number(meta.additions ?? 0),
        deletions: Number(meta.deletions ?? 0),
      },
      files: files.map((f) => ({
        filename: f.path,
        status: 'changed',
        additions: f.additions ?? 0,
        deletions: f.deletions ?? 0,
      })),
      commits: commits.map((c) => ({
        sha: (c.oid || '').slice(0, 12),
        message: (c.messageHeadline || '').trim(),
        author: c.authors?.[0]?.login || c.authors?.[0]?.name || '',
      })),
      existing_reviews: reviews.map((rv) => ({
        id: rv.id ?? null,
        user: rv.author?.login || '',
        state: rv.state || '',
        body: (rv.body || '').slice(0, 500),
      })),
      existing_comments: comments.map((cm) => ({
        id: cm.id ?? null,
        user: cm.author?.login || '',
        has_marker: String(cm.body || '').includes(cfg.commentMarkerPrefix),
        body_preview: String(cm.body || '').slice(0, 300),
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

  const base = `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const [pr, files, commits, reviews, comments, rawDiff] = await Promise.all([
    forgejoApi<Record<string, unknown>>(cfg, `${base}/pulls/${num}`),
    forgejoApi<Array<{ filename: string; status: string; additions?: number; deletions?: number }>>(cfg, `${base}/pulls/${num}/files`),
    forgejoApi<Array<{ sha?: string; commit?: { message?: string; author?: { name?: string } }; author?: { login?: string } }>>(cfg, `${base}/pulls/${num}/commits`),
    forgejoApi<Array<{ id?: number; user?: { login?: string }; state?: string; body?: string; submitted_at?: string }>>(cfg, `${base}/pulls/${num}/reviews`),
    forgejoApi<Array<{ id?: number; user?: { login?: string }; body?: string; updated_at?: string }>>(cfg, `${base}/issues/${num}/comments`),
    forgejoApi<string>(cfg, `${base}/pulls/${num}.diff`, { accept: 'text/plain' }),
  ]);

  const diffInfo = truncateDiffByFile(rawDiff, maxDiffBytes);
  const prHead = (pr.head || {}) as { ref?: string; sha?: string; label?: string };
  const prBase = (pr.base || {}) as { ref?: string; sha?: string; label?: string };
  const prUser = (pr.user || {}) as { login?: string };

  return {
    provider: resolvedProvider === 'gitea' ? 'gitea' : 'forgejo',
    repo: fullRepo,
    number: Number(pr.number),
    state: String(pr.state || ''),
    merged: Boolean(pr.merged),
    draft: Boolean(pr.draft),
    title: String(pr.title || ''),
    body: String(pr.body || ''),
    author: prUser.login || '',
    head: { ref: prHead.ref || '', sha: prHead.sha || '', label: prHead.label || '' },
    base: { ref: prBase.ref || '', sha: prBase.sha || '', label: prBase.label || '' },
    html_url: String(pr.html_url || ''),
    updated_at: String(pr.updated_at || ''),
    stats: {
      changed_files: Number(pr.changed_files ?? (Array.isArray(files) ? files.length : 0)),
      additions: Number(pr.additions ?? 0),
      deletions: Number(pr.deletions ?? 0),
    },
    files: Array.isArray(files)
      ? files.map((f) => ({
          filename: f.filename,
          status: f.status,
          additions: f.additions ?? 0,
          deletions: f.deletions ?? 0,
        }))
      : [],
    commits: Array.isArray(commits)
      ? commits.map((c) => ({
          sha: (c.sha || '').slice(0, 12),
          message: (c.commit?.message || '').split('\n')[0],
          author: c.author?.login || c.commit?.author?.name || '',
        }))
      : [],
    existing_reviews: Array.isArray(reviews)
      ? reviews.map((rv) => ({
          id: rv.id ?? null,
          user: rv.user?.login || '',
          state: rv.state || '',
          body: (rv.body || '').slice(0, 500),
          submitted_at: rv.submitted_at || '',
        }))
      : [],
    existing_comments: Array.isArray(comments)
      ? comments.map((cm) => ({
          id: cm.id ?? null,
          user: cm.user?.login || '',
          has_marker: String(cm.body || '').includes(cfg.commentMarkerPrefix),
          body_preview: String(cm.body || '').slice(0, 300),
          updated_at: cm.updated_at || '',
        }))
      : [],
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

export async function fetchCompareDelta(
  cfg: ReviewGateConfig,
  {
    repoInput,
    baseSha,
    headSha,
    includeDiff = true,
    maxDiffBytes = 80000,
  }: {
    repoInput: string;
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
  const norm = normalizeRepo(repoInput, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
  const fullRepo = norm.fullRepo;
  if (norm.provider === 'gitlab') {
    return fetchGitLabCompareDelta(cfg, { fullRepo, baseSha: cleanBase, headSha: cleanHead, includeDiff, maxDiffBytes });
  }
  const { owner, repo } = splitRepo(fullRepo);
  const basePath = `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  try {
    type RawCommit = {
      sha?: string;
      author?: { login?: string };
      commit?: { message?: string; author?: { name?: string; date?: string }; committer?: { date?: string } };
      parents?: Array<{ sha?: string }>;
      files?: Array<{ filename?: string; status?: string }>;
    };
    type CompareResponse = {
      total_commits?: number;
      commits?: RawCommit[];
      files?: Array<{ filename?: string; status?: string }>;
    };

    let cmp: CompareResponse;
    try {
      cmp = await forgejoApi<CompareResponse>(
        cfg,
        `${basePath}/compare/${encodeURIComponent(cleanBase)}...${encodeURIComponent(cleanHead)}`,
      );
    } catch (cmpErr) {
      if (!(cmpErr instanceof HttpStatusError && cmpErr.status === 404)) {
        throw cmpErr;
      }
      // Gitea 1.22 returns 404 BaseNotExist for raw commit SHAs on /compare/{base}...{head}.
      // Fall back to walking linear first-parent ancestry via /git/commits/{sha} (max 15 commits).
      const walked: RawCommit[] = [];
      const fileMap = new Map<string, string>();
      const baseLower = cleanBase.toLowerCase();
      let cursor = cleanHead;
      let reachedBase = false;
      for (let step = 0; step < 15 && cursor; step += 1) {
        const curLower = cursor.toLowerCase();
        if (curLower === baseLower || (baseLower.length >= 7 && curLower.startsWith(baseLower))) {
          reachedBase = true;
          break;
        }
        const commitObj = await forgejoApi<RawCommit>(
          cfg,
          `${basePath}/git/commits/${encodeURIComponent(cursor)}`,
        );
        walked.push(commitObj);
        for (const f of commitObj.files || []) {
          if (f?.filename && !fileMap.has(f.filename)) {
            fileMap.set(f.filename, String(f.status || 'modified'));
          }
        }
        const parents = Array.isArray(commitObj.parents) ? commitObj.parents : [];
        if (parents.length !== 1 || !parents[0]?.sha) {
          break;
        }
        const parentSha = String(parents[0].sha);
        const parentLower = parentSha.toLowerCase();
        if (parentLower === baseLower || (baseLower.length >= 7 && parentLower.startsWith(baseLower))) {
          reachedBase = true;
          break;
        }
        cursor = parentSha;
      }
      if (!reachedBase || walked.length === 0) {
        throw cmpErr;
      }
      walked.reverse();
      cmp = {
        total_commits: walked.length,
        commits: walked,
        files: [...fileMap.entries()].map(([filename, status]) => ({ filename, status })),
      };
    }

    const rawCommits = Array.isArray(cmp?.commits) ? cmp.commits : [];
    const sortedCommits = [...rawCommits].sort((a, b) => {
      const ta = Date.parse(a?.commit?.committer?.date || a?.commit?.author?.date || '') || 0;
      const tb = Date.parse(b?.commit?.committer?.date || b?.commit?.author?.date || '') || 0;
      return ta - tb;
    });
    const commits = sortedCommits.map((c) => ({
      sha: String(c?.sha || ''),
      shortSha: String(c?.sha || '').slice(0, 8),
      author: String(c?.author?.login || c?.commit?.author?.name || '').trim(),
      message: String(c?.commit?.message || '').split(/\r?\n/)[0].trim(),
    }));
    const files = Array.isArray(cmp?.files)
      ? cmp.files.map((f) => ({
          filename: String(f?.filename || ''),
          status: String(f?.status || 'modified'),
        }))
      : [];
    const totalCommits = Number(cmp?.total_commits ?? commits.length);

    let deltaDiff = '';
    let diffBytes = 0;
    let diffTruncated = false;

    if (includeDiff && commits.length > 0 && commits.length <= 15) {
      const chunks: string[] = [];
      for (const c of commits) {
        if (!c.sha) continue;
        const rawDiff = await forgejoApi<string>(
          cfg,
          `${basePath}/git/commits/${encodeURIComponent(c.sha)}.diff`,
          { accept: 'text/plain' },
        );
        const section = `# Commit ${c.shortSha} (${c.author || 'unknown'}): ${c.message}\n${String(rawDiff || '').trimEnd()}\n`;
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
      totalCommits,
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

export async function postCommitStatus(
  cfg: ReviewGateConfig,
  {
    repoInput,
    sha,
    state,
    description = '',
    context = '',
    targetUrl = '',
    dryRun = false,
  }: {
    repoInput: string;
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
  const cleanState = state.trim().toLowerCase() as CommitStatusState;
  if (!VALID_COMMIT_STATES.has(cleanState)) {
    throw new Error(`Invalid commit status state: ${state}`);
  }
  const norm = normalizeRepo(repoInput, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
  const fullRepo = norm.fullRepo;
  if (norm.provider === 'gitlab') {
    return postGitLabCommitStatus(cfg, {
      fullRepo,
      sha: cleanSha,
      state: cleanState,
      description,
      context,
      targetUrl,
      dryRun,
    });
  }
  const { owner, repo } = splitRepo(fullRepo);
  const payload = {
    state: cleanState,
    description: description.slice(0, 140),
    context: (context || cfg.commitStatusContext).trim() || cfg.commitStatusContext,
    target_url: targetUrl || '',
  };
  if (dryRun) {
    return { dry_run: true, repo: fullRepo, sha: cleanSha, payload };
  }
  const res = await forgejoApi<{ id?: number; status?: string }>(
    cfg,
    `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/statuses/${encodeURIComponent(cleanSha)}`,
    { method: 'POST', body: payload },
  );
  return {
    repo: fullRepo,
    sha: cleanSha,
    id: res?.id ?? null,
    state: res?.status || cleanState,
    context: payload.context,
    description: payload.description,
  };
}

export async function getAuthenticatedBotLogin(cfg: ReviewGateConfig): Promise<string> {
  if (cfg.gitProvider === 'gitlab') {
    return getGitLabBotLogin(cfg);
  }
  const token = cfg.gitToken || cfg.forgejoToken;
  const baseUrl = (cfg.gitBaseUrl || cfg.forgejoBaseUrl).replace(/\/+$/, '');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
  const cacheKey = `${baseUrl}|${tokenHash}`;
  const cached = botLoginCache.get(cacheKey);
  if (cached) return cached;
  const user = await forgejoApi<{ login?: string }>(cfg, '/api/v1/user');
  const login = String(user?.login || '').trim();
  if (login) botLoginCache.set(cacheKey, login);
  return login;
}

export async function postIdempotentComment(
  cfg: ReviewGateConfig,
  {
    repoInput,
    prNumber,
    body,
    headSha = '',
    verdict = 'COMMENT',
    submitReview = false,
    prAuthor = '',
    provider = null,
    durationMs = 0,
    visual = true,
    reviewMode = 'full',
    prevSha = '',
    roundMode = 'per_sha',
    prevCounts = null,
    dryRun = false,
  }: {
    repoInput: string;
    prNumber?: number;
    body: string;
    headSha?: string;
    verdict?: string;
    submitReview?: boolean;
    prAuthor?: string;
    provider?: GitProviderType | 'github' | null;
    durationMs?: number;
    visual?: boolean;
    reviewMode?: ReviewMode;
    prevSha?: string;
    roundMode?: 'per_sha' | 'overwrite';
    prevCounts?: Partial<SeverityCounts> | null;
    dryRun?: boolean;
  },
): Promise<Record<string, unknown>> {
  const norm = normalizeRepo(repoInput, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
  const resolvedProvider = provider || norm.provider;
  const num = Number(prNumber || norm.prFromUrl);
  const fullRepo = norm.fullRepo;
  if (resolvedProvider === 'gitlab') {
    return postGitLabIdempotentComment(cfg, {
      fullRepo,
      prNumber: num,
      body,
      headSha,
      verdict,
      submitReview,
      prAuthor,
      durationMs,
      visual,
      reviewMode,
      prevSha,
      roundMode,
      prevCounts,
      dryRun,
    });
  }
  const botDisplayName = cfg.botLogins[0] || 'review-gate';

  const renderForRound = (roundNum: number): string => {
    const rendered = (resolvedProvider === 'forgejo' || resolvedProvider === 'gitea') && visual
      ? formatVisualPrComment({
          fullRepo,
          prNumber: num,
          headSha,
          verdict,
          body,
          publicBaseUrl: cfg.gitPublicBaseUrl || cfg.forgejoPublicBaseUrl,
          durationMs,
          autoCommitStatus: cfg.autoCommitStatus,
          autoRequestChanges: cfg.autoRequestChanges,
          commitStatusContext: cfg.commitStatusContext,
          botDisplayName,
          reviewMode,
          prevSha,
          round: roundNum,
          prevCounts,
          provider: resolvedProvider,
        })
      : body;
    return buildMarkedComment(fullRepo, num, headSha, rendered, {
      round: roundNum,
      markerPrefix: cfg.commentMarkerPrefix,
    });
  };

  if (dryRun) {
    const previewBody = renderForRound(1);
    return {
      dry_run: true,
      provider: resolvedProvider,
      repo: fullRepo,
      pr: num,
      verdict,
      submit_review: submitReview,
      body_length: previewBody.length,
      marker: previewBody.split('\n')[0],
    };
  }

  if (resolvedProvider === 'github') {
    const markedBody = renderForRound(1);
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    const tmpFile = path.join(cfg.dataDir, `.gh_comment_${process.pid}_${Date.now()}.md`);
    fs.writeFileSync(tmpFile, markedBody, 'utf8');
    try {
      const existingRaw = execFileSync('gh', ['pr', 'view', String(num), '--repo', fullRepo, '--json', 'comments'], {
        encoding: 'utf8',
      });
      const existing = (JSON.parse(existingRaw).comments || []) as Array<{ body?: string }>;
      const hasPrev = existing.some((c) => String(c.body || '').includes(cfg.commentMarkerPrefix));
      const args = ['pr', 'comment', String(num), '--repo', fullRepo, '--body-file', tmpFile];
      if (hasPrev) args.push('--edit-last');
      execFileSync('gh', args, { encoding: 'utf8' });
      return {
        provider: 'github',
        action: hasPrev ? 'updated' : 'created',
        repo: fullRepo,
        pr: num,
        round: 1,
        archived_comment_id: null,
      };
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  }

  const { owner, repo } = splitRepo(fullRepo);
  const base = `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const existing = await forgejoApi<Array<{ id?: number; body?: string; html_url?: string }>>(
    cfg,
    `${base}/issues/${num}/comments`,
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
    commentRes = await forgejoApi<{ id?: number; html_url?: string }>(
      cfg,
      `${base}/issues/comments/${placement.targetCommentId}`,
      { method: 'PATCH', body: { body: markedBody } },
    );
    action = 'updated';
  } else {
    commentRes = await forgejoApi<{ id?: number; html_url?: string }>(
      cfg,
      `${base}/issues/${num}/comments`,
      { method: 'POST', body: { body: markedBody } },
    );
    action = 'created';

    if (placement.action === 'create_and_archive' && placement.archiveComment?.id !== null && placement.archiveComment?.id !== undefined) {
      try {
        const archivedBody = archivePriorPrComment(placement.archiveComment.body, {
          repo: fullRepo,
          prNumber: num,
          oldRound: placement.archiveComment.round,
          oldSha: placement.archiveComment.sha,
          newRound: placement.round,
          newSha: headSha,
          newCommentId: commentRes?.id ?? null,
          newCommentUrl: commentRes?.html_url || '',
          markerPrefix: cfg.commentMarkerPrefix,
          provider: resolvedProvider,
        });
        await forgejoApi(cfg, `${base}/issues/comments/${placement.archiveComment.id}`, {
          method: 'PATCH',
          body: { body: archivedBody },
        });
        archivedCommentId = placement.archiveComment.id;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[forgejo] failed to archive prior comment #${placement.archiveComment.id}: ${msg}`);
      }
    }
  }

  let reviewRes: { id?: number; state?: string } | null = null;
  let reviewAction = 'noop';
  let reviewReason = submitReview ? '' : 'disabled';
  if (submitReview) {
    const botLogin = await getAuthenticatedBotLogin(cfg);
    let resolvedPrAuthor = prAuthor.trim();
    if (!resolvedPrAuthor) {
      const prMeta = await forgejoApi<{ user?: { login?: string } }>(cfg, `${base}/pulls/${num}`);
      resolvedPrAuthor = String(prMeta?.user?.login || '').trim();
    }
    const existingReviews = await forgejoApi<Array<{ id?: number; dismissed?: boolean; user?: { login?: string }; state?: string; commit_id?: string }>>(
      cfg,
      `${base}/pulls/${num}/reviews`,
    );
    const reviewList = Array.isArray(existingReviews) ? existingReviews : [];
    const decision = decideFormalReviewAction({
      enabled: true,
      verdict,
      botLogin,
      prAuthor: resolvedPrAuthor,
      existingReviews: reviewList,
      headSha,
    });
    reviewAction = decision.action;
    reviewReason = decision.reason;

    const shortSha = headSha.slice(0, 8) || 'HEAD';
    if (decision.action === 'request_changes' || decision.action === 'unblock_approve') {
      const normBot = botLogin.trim().toLowerCase();
      const stalePending = reviewList.filter((r) => (
        r
        && !r.dismissed
        && r.id
        && normBot
        && String(r.user?.login || '').trim().toLowerCase() === normBot
        && String(r.state || '').trim().toUpperCase() === 'PENDING'
      ));
      for (const p of stalePending) {
        try {
          await forgejoApi(cfg, `${base}/pulls/${num}/reviews/${p.id}`, { method: 'DELETE' });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[forgejo] failed to delete stale PENDING review #${p.id} on ${fullRepo}#${num}: ${msg}`);
        }
      }
    }

    if (decision.action === 'request_changes') {
      const reviewBody = [
        `Automated review (\`${shortSha}\`) found blocking or high-severity issues (**REQUEST_CHANGES**). Merge is locked by gate policy.`,
        '',
        '- See the summary comment above for full details and verification steps.',
        '- Push a new commit after addressing the findings to trigger automatic re-review and unlock.',
        '- Repository Owners may click **Dismiss review** to bypass in an emergency.',
      ].join('\n');
      reviewRes = await forgejoApi<{ id?: number; state?: string }>(cfg, `${base}/pulls/${num}/reviews`, {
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
      reviewRes = await forgejoApi<{ id?: number; state?: string }>(cfg, `${base}/pulls/${num}/reviews`, {
        method: 'POST',
        body: {
          body: reviewBody,
          commit_id: headSha || undefined,
          event: 'APPROVED',
        },
      });
    }

    if (reviewRes && String(reviewRes.state || '').trim().toUpperCase() === 'PENDING') {
      console.warn(`[forgejo] unexpected PENDING state for review #${reviewRes.id ?? '-'} on ${fullRepo}#${num} (action=${decision.action})`);
    }
  }

  return {
    provider: resolvedProvider === 'gitea' ? 'gitea' : 'forgejo',
    action,
    repo: fullRepo,
    pr: num,
    round: placement.round,
    archived_comment_id: archivedCommentId,
    comment_id: commentRes?.id ?? null,
    comment_url: commentRes?.html_url ?? null,
    review_id: reviewRes?.id ?? null,
    review_action: reviewAction,
    review_reason: reviewReason,
  };
}

export async function postPullReview(
  cfg: ReviewGateConfig,
  {
    repoInput,
    prNumber,
    reviewPayload,
    dryRun = false,
  }: {
    repoInput: string;
    prNumber?: number;
    reviewPayload: { body?: string; commit_id?: string; event?: string; comments?: unknown[] };
    dryRun?: boolean;
  },
): Promise<Record<string, unknown>> {
  const norm = normalizeRepo(repoInput, cfg.forgejoOrg);
  const num = Number(prNumber || norm.prFromUrl);
  const fullRepo = norm.fullRepo;
  const { owner, repo } = splitRepo(fullRepo);
  const payload = {
    body: reviewPayload.body || '',
    commit_id: reviewPayload.commit_id || undefined,
    event: normalizeForgejoReviewEvent(reviewPayload.event || 'COMMENT'),
    comments: Array.isArray(reviewPayload.comments) ? reviewPayload.comments : [],
  };
  if (dryRun) {
    return {
      dry_run: true,
      repo: fullRepo,
      pr: num,
      event: payload.event,
      commit_id: payload.commit_id || null,
      comments_count: payload.comments.length,
    };
  }
  const res = await forgejoApi<{ id?: number; state?: string }>(
    cfg,
    `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${num}/reviews`,
    { method: 'POST', body: payload },
  );
  return {
    repo: fullRepo,
    pr: num,
    review_id: res?.id ?? null,
    state: res?.state ?? null,
  };
}

export async function notifyAlertWebhook(
  cfg: ReviewGateConfig,
  {
    repoInput,
    prNumber,
    title = '',
    verdict = 'COMMENT',
    severity = 'WARNING',
    summary = '',
    htmlUrl = '',
    reportPath = '',
    dryRun = false,
  }: {
    repoInput: string;
    prNumber?: number;
    title?: string;
    verdict?: string;
    severity?: string;
    summary?: string;
    htmlUrl?: string;
    reportPath?: string;
    dryRun?: boolean;
  },
): Promise<Record<string, unknown> | null> {
  if (!cfg.alertWebhookUrl) return null;
  const norm = normalizeRepo(repoInput, cfg.forgejoOrg);
  const fullRepo = norm.fullRepo;
  const num = Number(prNumber || norm.prFromUrl);
  const sev = ['INFO', 'WARNING', 'CRITICAL'].includes(severity.toUpperCase())
    ? severity.toUpperCase()
    : 'WARNING';
  const payload = {
    source: 'review-gate',
    repo: fullRepo,
    pr: num,
    title,
    verdict,
    severity: sev,
    message: summary || `[${verdict}] ${fullRepo}#${num} ${title}`.trim(),
    url: htmlUrl,
    report: reportPath,
    timestamp: new Date().toISOString(),
  };

  if (dryRun) {
    return {
      dry_run: true,
      endpoint: cfg.alertWebhookUrl,
      hasToken: Boolean(cfg.alertWebhookToken),
      payload,
    };
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.alertWebhookToken) {
    headers.Authorization = `Bearer ${cfg.alertWebhookToken}`;
    headers['X-API-Key'] = cfg.alertWebhookToken;
  }

  const res = await fetch(cfg.alertWebhookUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Alert webhook failed with HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  return { status: res.status, response: text.trim() ? text.slice(0, 500) : null };
}
