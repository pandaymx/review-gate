import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatVisualPrComment, parseCommentMarker } from './comment.ts';
import { fetchCompareDelta, fetchPrContext, postCommitStatus, postIdempotentComment } from './forgejo.ts';
import { buildReviewPrompt } from './prompt.ts';
import { githubApi } from './providers/github.ts';
import { createReviewRunner } from './runners/index.ts';
import {
  decideReviewStrategy,
  mapVerdictToCommitStatus,
  parseReviewReportSummary,
} from './strategy.ts';
import type {
  ReviewGateConfig,
  ReviewMode,
  ReviewRunner,
  ReviewStateEntry,
  ReviewTask,
  ReviewVerdict,
  SeverityCounts,
} from './types.ts';

export type CiAnnotation = {
  level: 'error' | 'warning';
  severity: 'Blocker' | 'High' | 'Medium';
  file: string;
  line: number;
  endLine?: number;
  title: string;
  message: string;
};

export type CiContext = {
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
};

export type CiReviewOptions = {
  repo?: string;
  prNumber?: number;
  mode?: 'auto' | 'incremental' | 'full';
  dryRun?: boolean;
  failOnBlocker?: boolean;
  annotations?: boolean;
  writeSummary?: boolean;
  submitReview?: boolean;
  runner?: ReviewRunner;
  env?: Record<string, string | undefined>;
  stdout?: (line: string) => void;
};

export type CiReviewResult = {
  status: 'completed' | 'skipped_already_reviewed' | 'carried_forward' | 'ignored';
  repo: string;
  pr: number;
  headSha: string;
  reviewMode: ReviewMode;
  verdict: ReviewVerdict | null;
  counts: SeverityCounts;
  annotationsCount: number;
  summaryWritten: boolean;
  exitCode: number;
  reason?: string;
  reportPath?: string;
  commentResult?: Record<string, unknown> | null;
};

export function escapeWorkflowCommandValue(msg: string): string {
  return String(msg || '')
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

export function extractFindingAnnotations(markdown: string, maxCount = 10): CiAnnotation[] {
  const lines = String(markdown || '').split(/\r?\n/);
  const annotations: CiAnnotation[] = [];
  let section: 'Blocker' | 'High' | 'Medium' | null = null;
  let inCodeFence = false;
  const locRe = /`([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?`/;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^```/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    if (/^#{2,3}\s+/.test(line)) {
      if (/\bBlocker\b/i.test(line)) section = 'Blocker';
      else if (/\bHigh\b/i.test(line)) section = 'High';
      else if (/\bMedium\b/i.test(line)) section = 'Medium';
      else section = null;
      continue;
    }

    if (!section) continue;
    const match = line.match(locRe);
    if (!match) continue;
    const file = match[1];
    const lineNo = Number.parseInt(match[2], 10);
    const endLineNo = match[3] ? Number.parseInt(match[3], 10) : undefined;
    if (!Number.isFinite(lineNo) || lineNo <= 0) continue;

    const cleanedMsg = line
      .replace(/^[-*]\s+/, '')
      .replace(locRe, '')
      .replace(/^\s*[-—:·|]+\s*/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 260);
    const message = cleanedMsg || `${section} finding at ${file}:${lineNo}`;
    const level: 'error' | 'warning' = section === 'Medium' ? 'warning' : 'error';

    annotations.push({
      level,
      severity: section,
      file,
      line: lineNo,
      ...(endLineNo && endLineNo >= lineNo ? { endLine: endLineNo } : {}),
      title: `Review Gate (${section})`,
      message,
    });
    if (annotations.length >= maxCount) break;
  }

  return annotations;
}

export function formatWorkflowAnnotation(ann: CiAnnotation): string {
  const props = [
    `file=${ann.file}`,
    `line=${ann.line}`,
    ...(ann.endLine ? [`endLine=${ann.endLine}`] : []),
    `title=${escapeWorkflowCommandValue(ann.title)}`,
  ].join(',');
  return `::${ann.level} ${props}::${escapeWorkflowCommandValue(ann.message)}`;
}

export function resolveCiContextFromEnv(
  env: Record<string, string | undefined>,
  overrides: { repo?: string; prNumber?: number } = {},
): CiContext {
  let event: Record<string, unknown> = {};
  const eventPath = (env.GITHUB_EVENT_PATH || '').trim();
  if (eventPath && fs.existsSync(eventPath)) {
    try {
      event = JSON.parse(fs.readFileSync(eventPath, 'utf8')) as Record<string, unknown>;
    } catch {
      event = {};
    }
  }
  const pr = (event.pull_request || {}) as {
    number?: number;
    title?: string;
    html_url?: string;
    draft?: boolean;
    head?: { sha?: string; ref?: string };
    base?: { ref?: string };
    user?: { login?: string };
  };
  const issue = (event.issue || {}) as { number?: number; title?: string; html_url?: string };
  const repoObj = (event.repository || {}) as { full_name?: string };

  const repo = String(overrides.repo || env.GITHUB_REPOSITORY || repoObj.full_name || '').trim();
  const prNumber = Number(overrides.prNumber || pr.number || issue.number || 0);
  if (!repo || !repo.includes('/')) {
    throw new Error('Repository could not be resolved. Pass --repo <owner/repo> or set GITHUB_REPOSITORY.');
  }
  if (!Number.isFinite(prNumber) || prNumber <= 0) {
    throw new Error('PR number could not be resolved. Pass --pr <num> or run inside a pull_request event with GITHUB_EVENT_PATH.');
  }

  return {
    repo,
    prNumber,
    headSha: String(pr.head?.sha || env.GITHUB_SHA || '').trim(),
    headRef: String(pr.head?.ref || env.GITHUB_HEAD_REF || '').trim(),
    baseRef: String(pr.base?.ref || env.GITHUB_BASE_REF || '').trim(),
    title: String(pr.title || issue.title || '').trim(),
    htmlUrl: String(pr.html_url || issue.html_url || '').trim(),
    prAuthor: String(pr.user?.login || '').trim(),
    draft: Boolean(pr.draft),
    action: String(event.action || 'ci').trim(),
  };
}

export function recoverPreviousReviewFromComments(
  comments: Array<{ id?: number | string | null; body?: string }>,
  {
    repo,
    prNumber,
    markerPrefix,
    tempDir,
  }: {
    repo: string;
    prNumber: number;
    markerPrefix: string;
    tempDir: string;
  },
): { prevReview: Partial<ReviewStateEntry> | null; prevReportPath: string; prevReportExists: boolean } {
  let latest: { id: number | string | null; sha: string; round: number; body: string } | null = null;
  for (const cm of comments || []) {
    const body = String(cm?.body || '');
    if (!body.includes(markerPrefix)) continue;
    const meta = parseCommentMarker(body, markerPrefix);
    if (!meta.matched || meta.archived || !meta.sha) continue;
    latest = {
      id: cm.id ?? null,
      sha: meta.sha,
      round: meta.round,
      body,
    };
  }
  if (!latest) {
    return { prevReview: null, prevReportPath: '', prevReportExists: false };
  }
  const summary = parseReviewReportSummary(latest.body);
  let prevReportPath = '';
  let prevReportExists = false;
  if (tempDir) {
    try {
      fs.mkdirSync(tempDir, { recursive: true });
      prevReportPath = path.join(tempDir, `prev-round-${latest.round}-${latest.sha.slice(0, 12)}.md`);
      fs.writeFileSync(prevReportPath, `${latest.body}\n`, 'utf8');
      prevReportExists = true;
    } catch {
      prevReportPath = '';
      prevReportExists = false;
    }
  }
  return {
    prevReview: {
      repo,
      pr: prNumber,
      status: 'completed',
      head_sha: latest.sha,
      verdict: summary.verdict,
      counts: summary.counts,
      comment_id: latest.id,
      round: latest.round,
      report_path: prevReportPath,
    },
    prevReportPath,
    prevReportExists,
  };
}

export async function runCiReview(
  cfg: ReviewGateConfig,
  options: CiReviewOptions = {},
): Promise<CiReviewResult> {
  const env = options.env ?? process.env;
  const stdout = options.stdout ?? ((line: string) => { process.stdout.write(`${line}\n`); });
  const isGhActions = String(env.GITHUB_ACTIONS || '').toLowerCase() === 'true';
  const emitAnnotations = options.annotations ?? isGhActions;
  const writeSummary = options.writeSummary ?? true;
  const dryRun = Boolean(options.dryRun);
  const failOnBlocker = Boolean(options.failOnBlocker);
  const requestedMode = options.mode ?? 'auto';
  const groupStart = (title: string): void => {
    if (isGhActions || emitAnnotations) stdout(`::group::${title}`);
    else stdout(`--- ${title} ---`);
  };
  const groupEnd = (): void => {
    if (isGhActions || emitAnnotations) stdout('::endgroup::');
  };

  const ctx = resolveCiContextFromEnv(env, {
    repo: options.repo,
    prNumber: options.prNumber,
  });

  if (ctx.draft && !cfg.reviewDraftPrs) {
    stdout(`Ignoring draft PR ${ctx.repo}#${ctx.prNumber} (set REVIEW_DRAFT_PRS=true to review drafts).`);
    return {
      status: 'ignored',
      repo: ctx.repo,
      pr: ctx.prNumber,
      headSha: ctx.headSha,
      reviewMode: 'full',
      verdict: null,
      counts: { blocker: 0, high: 0, medium: 0, low: 0 },
      annotationsCount: 0,
      summaryWritten: false,
      exitCode: 0,
      reason: 'draft_pr',
    };
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'review-gate-ci-'));
  try {
    groupStart(`Review Gate — Context & Strategy (${ctx.repo}#${ctx.prNumber})`);
    const prCtx = await fetchPrContext(cfg, {
      repoInput: ctx.repo,
      prNumber: ctx.prNumber,
      provider: 'github',
    });
    const headSha = ctx.headSha || prCtx.head.sha;
    const headRef = ctx.headRef || prCtx.head.ref;
    const baseRef = ctx.baseRef || prCtx.base.ref;
    const title = ctx.title || prCtx.title;
    const htmlUrl = ctx.htmlUrl || prCtx.html_url;
    const prAuthor = ctx.prAuthor || prCtx.author;

    let rawComments: Array<{ id?: number | string | null; body?: string }> = [];
    try {
      const [owner, repoName] = ctx.repo.split('/');
      const listed = await githubApi<Array<{ id?: number; body?: string }>>(
        cfg,
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/issues/${ctx.prNumber}/comments?per_page=100`,
      );
      rawComments = Array.isArray(listed) ? listed : [];
    } catch {
      rawComments = [];
    }

    const recovered = recoverPreviousReviewFromComments(rawComments, {
      repo: ctx.repo,
      prNumber: ctx.prNumber,
      markerPrefix: cfg.commentMarkerPrefix,
      tempDir: tmpRoot,
    });

    const prevReview = recovered.prevReview;
    const sameHead = Boolean(
      prevReview?.head_sha
      && headSha
      && (prevReview.head_sha === headSha || headSha.startsWith(prevReview.head_sha)),
    );

    const compareInfo = prevReview?.head_sha && headSha && !sameHead && requestedMode !== 'full'
      ? await fetchCompareDelta(cfg, {
          repoInput: ctx.repo,
          baseSha: prevReview.head_sha,
          headSha,
          includeDiff: true,
          maxDiffBytes: 80000,
        })
      : null;

    const strategy = decideReviewStrategy({
      prevReview,
      prevReportExists: recovered.prevReportExists,
      compareInfo,
      prChangedFilesCount: prCtx.stats.changed_files,
      headSha: sameHead && prevReview?.head_sha ? prevReview.head_sha : headSha,
      requestedMode,
      botLogins: cfg.botLogins,
      docPathRegex: cfg.nonLogicDocPathRegex,
    });

    stdout(`PR: ${ctx.repo}#${ctx.prNumber} (${headSha.slice(0, 8)}) | files=${prCtx.stats.changed_files}`);
    stdout(`Strategy: ${strategy.mode} (reason=${strategy.reason})`);
    groupEnd();

    if (strategy.mode === 'skip_already_reviewed' && !dryRun) {
      const verdict = prevReview?.verdict || 'COMMENT';
      const counts = prevReview?.counts || { blocker: 0, high: 0, medium: 0, low: 0 };
      const exitCode = failOnBlocker && verdict === 'REQUEST_CHANGES' ? 1 : 0;
      return {
        status: 'skipped_already_reviewed',
        repo: ctx.repo,
        pr: ctx.prNumber,
        headSha,
        reviewMode: 'full',
        verdict,
        counts,
        annotationsCount: 0,
        summaryWritten: false,
        exitCode,
        reason: strategy.reason,
      };
    }

    if (strategy.mode === 'carry_forward' && !dryRun && prevReview?.verdict) {
      const counts = prevReview.counts || { blocker: 0, high: 0, medium: 0, low: 0 };
      if (cfg.autoCommitStatus) {
        const mapped = mapVerdictToCommitStatus({
          verdict: prevReview.verdict,
          counts,
          statusContext: cfg.commitStatusContext,
          targetUrl: htmlUrl,
          carriedFromSha: prevReview.head_sha,
        });
        await postCommitStatus(cfg, {
          repoInput: ctx.repo,
          sha: headSha,
          state: mapped.state,
          description: mapped.description,
          context: mapped.context,
          targetUrl: mapped.target_url,
        });
      }
      const exitCode = failOnBlocker && prevReview.verdict === 'REQUEST_CHANGES' ? 1 : 0;
      return {
        status: 'carried_forward',
        repo: ctx.repo,
        pr: ctx.prNumber,
        headSha,
        reviewMode: 'carry_forward',
        verdict: prevReview.verdict,
        counts,
        annotationsCount: 0,
        summaryWritten: false,
        exitCode,
        reason: strategy.reason,
      };
    }

    const useIncremental = strategy.mode === 'incremental' && recovered.prevReportExists && Boolean(compareInfo?.ok);
    const reviewMode: 'full' | 'incremental' = useIncremental ? 'incremental' : 'full';
    const repoName = ctx.repo.split('/').pop() || ctx.repo;
    const runId = `ci-${Date.now()}-${repoName}-pr${ctx.prNumber}`;
    const reportPath = path.join(tmpRoot, `${runId}.md`);
    const logPath = path.join(tmpRoot, `${runId}.log`);
    let deltaPath = '';
    if (useIncremental && compareInfo && prevReview) {
      deltaPath = path.join(tmpRoot, `${runId}.delta.json`);
      fs.writeFileSync(deltaPath, `${JSON.stringify({
        repo: ctx.repo,
        pr: ctx.prNumber,
        prev_sha: prevReview.head_sha,
        head_sha: headSha,
        prev_verdict: prevReview.verdict,
        prev_counts: prevReview.counts || {},
        commits: compareInfo.commits || [],
        files: compareInfo.files || [],
        delta_diff: compareInfo.deltaDiff || '',
      }, null, 2)}\n`, 'utf8');
    }

    const task: ReviewTask = {
      runId,
      repo: ctx.repo,
      repoName,
      prNumber: ctx.prNumber,
      headSha,
      headRef,
      baseRef,
      title,
      htmlUrl,
      prAuthor,
      action: ctx.action,
      source: 'github-actions',
      dryRun,
      reviewMode,
      prevSha: useIncremental && prevReview?.head_sha ? prevReview.head_sha : '',
      prevReportPath: useIncremental ? recovered.prevReportPath : '',
      prevCounts: prevReview?.counts ?? null,
      deltaPath,
      deltaSummary: useIncremental && compareInfo
        ? {
            commits: compareInfo.commits?.length || 0,
            files: (compareInfo.files || []).map((f) => f.filename),
            diffBytes: compareInfo.diffBytes || 0,
          }
        : null,
      reportPath,
      logPath,
      enqueuedAt: new Date().toISOString(),
    };

    const runner = options.runner ?? createReviewRunner(cfg);
    const localRepoCandidate = env.GITHUB_WORKSPACE || (cfg.localProjectsRoot ? path.join(cfg.localProjectsRoot, repoName) : '');
    const localRepoPath = localRepoCandidate && fs.existsSync(localRepoCandidate) ? localRepoCandidate : null;
    const prompt = buildReviewPrompt(cfg, task);

    groupStart(`Review Gate — Running ${runner.name} (${runner.modelLabel})`);
    const startedMs = Date.now();
    await runner.run({
      cfg,
      task,
      prompt,
      timeoutSeconds: cfg.runnerTimeoutSeconds,
      localRepoPath,
      prContext: prCtx,
      onProgress: (upd) => {
        if (upd.message) stdout(`[${upd.stage || 'progress'}] ${upd.message}`);
      },
    });
    const durationMs = Date.now() - startedMs;
    groupEnd();

    if (!fs.existsSync(reportPath)) {
      throw new Error(`Expected report file not created: ${reportPath}`);
    }
    const markdown = fs.readFileSync(reportPath, 'utf8');
    const { verdict, counts } = parseReviewReportSummary(markdown);
    const annotations = extractFindingAnnotations(markdown, 10);

    if (emitAnnotations && annotations.length > 0) {
      for (const ann of annotations) {
        stdout(formatWorkflowAnnotation(ann));
      }
    }

    let summaryWritten = false;
    const summaryPath = (env.GITHUB_STEP_SUMMARY || '').trim();
    if (writeSummary && summaryPath) {
      const visual = formatVisualPrComment({
        fullRepo: ctx.repo,
        prNumber: ctx.prNumber,
        headSha,
        verdict,
        counts,
        body: markdown,
        publicBaseUrl: cfg.gitPublicBaseUrl || 'https://github.com',
        durationMs,
        autoCommitStatus: cfg.autoCommitStatus && !dryRun,
        autoRequestChanges: Boolean(options.submitReview ?? cfg.autoRequestChanges) && !dryRun,
        commitStatusContext: cfg.commitStatusContext,
        botDisplayName: cfg.botLogins[0] || 'review-gate',
        reviewMode,
        prevSha: task.prevSha,
        prevCounts: task.prevCounts,
        provider: 'github',
      });
      fs.appendFileSync(summaryPath, `${visual}\n`, 'utf8');
      summaryWritten = true;
    }

    let commentResult: Record<string, unknown> | null = null;
    if (!dryRun && cfg.autoPostPrComment) {
      groupStart('Review Gate — Publish Comment & Status');
      commentResult = await postIdempotentComment(cfg, {
        repoInput: ctx.repo,
        prNumber: ctx.prNumber,
        body: markdown,
        headSha,
        verdict,
        submitReview: Boolean(options.submitReview ?? cfg.autoRequestChanges),
        prAuthor,
        provider: 'github',
        durationMs,
        reviewMode,
        prevSha: task.prevSha,
        prevCounts: task.prevCounts,
        roundMode: 'per_sha',
      });
      stdout(`Comment ${commentResult.action} (round=${commentResult.round ?? '-'}, review=${commentResult.review_action ?? 'noop'})`);
      if (cfg.autoCommitStatus) {
        const mapped = mapVerdictToCommitStatus({
          verdict,
          counts,
          statusContext: cfg.commitStatusContext,
          targetUrl: String(commentResult.comment_url || htmlUrl),
        });
        await postCommitStatus(cfg, {
          repoInput: ctx.repo,
          sha: headSha,
          state: mapped.state,
          description: mapped.description,
          context: mapped.context,
          targetUrl: mapped.target_url,
        }).catch((err) => {
          stdout(`::warning::Failed to update commit status: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
      groupEnd();
    }

    const exitCode = failOnBlocker && verdict === 'REQUEST_CHANGES' ? 1 : 0;
    return {
      status: 'completed',
      repo: ctx.repo,
      pr: ctx.prNumber,
      headSha,
      reviewMode,
      verdict,
      counts,
      annotationsCount: emitAnnotations ? annotations.length : 0,
      summaryWritten,
      exitCode,
      reportPath,
      commentResult,
    };
  } finally {
    if (!dryRun) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
}
