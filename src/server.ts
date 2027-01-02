import fs from 'node:fs';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { EMBEDDED_ASSETS } from './embedded-assets.ts';
import {
  HttpStatusError,
  fetchCompareDelta,
  getPrMeta,
  getRepoShortName,
  listOpenPrs,
  normalizeRepo,
  notifyAlertWebhook,
  postCommitStatus,
  postIdempotentComment,
} from './forgejo.ts';
import { parseGitLabWebhook } from './providers/gitlab.ts';
import { buildReviewPrompt } from './prompt.ts';
import {
  ReleaseGateError,
  annotateOpenPrsWithProductionImpact,
  approveAndExecuteRelease,
  buildReleaseGateSnapshot,
  getActivePreflights,
  getReleaseJobLog,
  loadReleasePolicy,
  readReleaseRuns,
  runReleasePreflight,
  startReleaseRunTracker,
  syncReleaseRunByApprovalId,
} from './release.ts';
import { createReviewRunner } from './runners/index.ts';
import {
  isInternalRequest,
  isSafeReportFilename,
  verifyGitLabWebhookToken,
  verifyHmacSignature,
} from './security.ts';
import {
  appendRunHistory,
  computeDashboardStats,
  isAlreadyReviewed,
  readRunHistory,
  readState,
  seedHistoryFromReports,
  updateReviewState,
} from './store.ts';
import {
  buildReviewTargetUrl,
  decideReviewStrategy,
  mapVerdictToCommitStatus,
  parseReviewReportSummary,
} from './strategy.ts';
import type {
  ActiveProgress,
  DashboardSnapshot,
  OpenPrItem,
  ProgressUpdate,
  ReleaseApprovalAction,
  ReleaseGatePolicyFile,
  ReleaseRunRecord,
  ReviewGateConfig,
  ReviewRunner,
  ReviewTask,
  SeverityCounts,
} from './types.ts';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const ALLOWED_ACTIONS = new Set(['opened', 'reopened', 'synchronize', 'synchronized', 'ready_for_review']);
const ALLOWED_EVENTS = new Set(['pull_request', 'pull_request_sync']);
const OPEN_PRS_CACHE_MS = 15000;

const STATIC_ASSETS: Record<string, { file: string; contentType: string; cache: string }> = {
  '/': { file: 'index.html', contentType: 'text/html; charset=utf-8', cache: 'no-store' },
  '/index.html': { file: 'index.html', contentType: 'text/html; charset=utf-8', cache: 'no-store' },
  '/styles.css': { file: 'styles.css', contentType: 'text/css; charset=utf-8', cache: 'no-cache' },
  '/app.js': { file: 'app.js', contentType: 'application/javascript; charset=utf-8', cache: 'no-cache' },
};

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(`${body}\n`);
}

function sendText(res: ServerResponse, status: number, body: string | Buffer, contentType: string, cache = 'no-store'): void {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': cache,
  });
  res.end(body);
}

function readRawBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error(`Payload exceeds limit of ${maxBytes} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function getHeader(req: IncomingMessage, names: string[]): string {
  for (const name of names) {
    const raw = req.headers[name];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function formatRunId(repoName: string, prNumber: number): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  const slug = repoName.replace(/[^a-zA-Z0-9_-]/g, '-');
  return `${stamp}-${slug}-pr${prNumber}`;
}

function loadStaticAsset(file: string, publicDir: string): string | null {
  const diskPath = path.join(publicDir, file);
  if (fs.existsSync(diskPath)) {
    try {
      return fs.readFileSync(diskPath, 'utf8');
    } catch {
      // Fall through to embedded asset
    }
  }
  return Object.prototype.hasOwnProperty.call(EMBEDDED_ASSETS, file) ? EMBEDDED_ASSETS[file] : null;
}

export type CreateServerOptions = {
  runner?: ReviewRunner;
  demoMode?: boolean;
  demoOpenPrs?: OpenPrItem[];
  publicDir?: string;
  releasePolicy?: ReleaseGatePolicyFile;
};

export type ReviewGateServerHandle = {
  server: http.Server;
  runner: ReviewRunner;
  close: () => Promise<void>;
  getActiveTask: () => ReviewTask | null;
};

export function createReviewGateServer(
  cfg: ReviewGateConfig,
  options: CreateServerOptions = {},
): ReviewGateServerHandle {
  const runner = options.runner ?? createReviewRunner(cfg);
  const demoMode = Boolean(options.demoMode);
  const demoOpenPrs = options.demoOpenPrs ?? [];
  const publicDir = options.publicDir ?? path.resolve(process.cwd(), 'public');
  const releasePolicy = options.releasePolicy ?? loadReleasePolicy(cfg.releasePolicyPath);

  fs.mkdirSync(cfg.reportsDir, { recursive: true });
  fs.mkdirSync(cfg.logsDir, { recursive: true });
  fs.mkdirSync(cfg.deltasDir, { recursive: true });
  if (!demoMode) {
    seedHistoryFromReports(cfg.forgejoOrg, cfg.reportsDir, cfg.historyPath, cfg.forgejoPublicBaseUrl);
  }

  const queue: ReviewTask[] = [];
  const sseClients = new Set<ServerResponse>();
  let activeTask: ReviewTask | null = null;
  let activeProgress: ActiveProgress | null = null;
  let openPrsCache: { ts: number; data: OpenPrItem[] | null } = { ts: 0, data: null };
  let lastProgressBroadcastAt = 0;

  function requireInternalAccess(req: IncomingMessage, res: ServerResponse, label: string): boolean {
    if (cfg.allowPublicDashboard) return true;
    if (!isInternalRequest(req)) {
      sendJson(res, 403, { error: `${label} restricted to local/LAN/Tailscale` });
      return false;
    }
    return true;
  }

  function broadcastSse(event: string, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function pushProgressEvent(progress: ActiveProgress, message: string, level: 'info' | 'warn' | 'error' = 'info'): void {
    const ts = new Date().toISOString();
    progress.lastActivityAt = ts;
    progress.events.push({ ts, level, message });
    if (progress.events.length > 60) {
      progress.events.splice(0, progress.events.length - 60);
    }
  }

  function broadcastProgress(force = false): void {
    if (!activeProgress) return;
    const now = Date.now();
    if (!force && now - lastProgressBroadcastAt < 500) return;
    lastProgressBroadcastAt = now;
    broadcastSse('progress', activeProgress);
  }

  function buildDashboardSnapshot(): DashboardSnapshot {
    const state = readState(cfg.statePath);
    const history = readRunHistory(100, cfg.historyPath);
    return {
      generatedAt: new Date().toISOString(),
      service: {
        status: 'ok',
        port: cfg.port,
        runnerType: runner.name,
        model: runner.modelLabel,
        timeoutSeconds: cfg.runnerTimeoutSeconds,
        autoPostPrComment: cfg.autoPostPrComment,
        autoRequestChanges: cfg.autoRequestChanges,
        autoCommitStatus: cfg.autoCommitStatus,
        commitStatusContext: cfg.commitStatusContext,
        reviewDraftPrs: cfg.reviewDraftPrs,
        pollIntervalSeconds: cfg.pollIntervalSeconds,
        gitProvider: cfg.gitProvider,
        forgejoOrg: cfg.forgejoOrg,
        forgejoPublicBaseUrl: cfg.forgejoPublicBaseUrl,
        dashboardUrl: cfg.dashboardUrl,
        dashboardTitle: cfg.dashboardTitle,
        repoSuggestions: cfg.repoSuggestions,
        demoMode,
      },
      inFlight: activeProgress,
      queue: queue.map((t) => ({
        runId: t.runId,
        repo: t.repo,
        pr: t.prNumber,
        title: t.title,
        headSha: t.headSha,
        source: t.source,
        dryRun: t.dryRun,
        reviewMode: t.reviewMode,
        enqueuedAt: t.enqueuedAt,
      })),
      stats: computeDashboardStats(history, state),
      history,
      releaseGate: buildReleaseGateSnapshot(cfg, releasePolicy),
    };
  }

  async function safePostCommitStatus(params: Parameters<typeof postCommitStatus>[1]): Promise<boolean> {
    if (demoMode) return false;
    try {
      await postCommitStatus(cfg, params);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[server] commit status failed (${params.repoInput}@${params.sha.slice(0, 8)}): ${msg}`);
      return false;
    }
  }

  async function processTask(task: ReviewTask): Promise<void> {
    const shortSha = (task.headSha || 'unknown').slice(0, 12);
    const startMs = Date.now();
    const startedAt = new Date(startMs).toISOString();
    const timeoutSeconds = task.reviewMode === 'incremental'
      ? Math.min(cfg.runnerTimeoutSeconds, 420)
      : cfg.runnerTimeoutSeconds;

    activeProgress = {
      runId: task.runId,
      repo: task.repo,
      pr: task.prNumber,
      title: task.title,
      headSha: task.headSha,
      headRef: task.headRef,
      baseRef: task.baseRef,
      htmlUrl: task.htmlUrl,
      action: task.action,
      source: task.source,
      dryRun: task.dryRun,
      reviewMode: task.reviewMode,
      reportPath: task.reportPath,
      reportFile: path.basename(task.reportPath),
      stage: 'starting',
      startedAt,
      lastActivityAt: startedAt,
      timeoutSeconds,
      llmTurns: 0,
      activeWorkers: 1,
      totalWorkers: 1,
      completedWorkers: 0,
      reportBytes: 0,
      logSource: path.basename(task.logPath),
      events: [],
    };
    broadcastSse('snapshot', buildDashboardSnapshot());

    if (!task.dryRun && !demoMode) {
      updateReviewState(task.repo, task.prNumber, {
        status: 'running',
        head_sha: task.headSha,
        action: task.action,
        source: task.source,
        run_id: task.runId,
      }, cfg.statePath);
    }

    const onProgress = (update: ProgressUpdate): void => {
      if (!activeProgress) return;
      if (update.stage) activeProgress.stage = update.stage;
      if (update.logSource) activeProgress.logSource = update.logSource;
      if (update.llmTurns !== undefined) activeProgress.llmTurns = update.llmTurns;
      if (update.activeWorkers !== undefined) activeProgress.activeWorkers = update.activeWorkers;
      if (update.totalWorkers !== undefined) activeProgress.totalWorkers = update.totalWorkers;
      if (update.completedWorkers !== undefined) activeProgress.completedWorkers = update.completedWorkers;
      if (update.reportBytes !== undefined) activeProgress.reportBytes = update.reportBytes;
      if (update.message) {
        pushProgressEvent(activeProgress, update.message, update.level ?? 'info');
      }
      broadcastProgress(Boolean(update.stage));
    };

    try {
      const localRepoCandidate = cfg.localProjectsRoot ? path.join(cfg.localProjectsRoot, task.repoName) : '';
      const localRepoPath = localRepoCandidate && fs.existsSync(localRepoCandidate) ? localRepoCandidate : null;
      const prompt = buildReviewPrompt(cfg, task);

      await runner.run({
        cfg,
        task,
        prompt,
        timeoutSeconds,
        localRepoPath,
        onProgress,
      });

      if (!fs.existsSync(task.reportPath)) {
        throw new Error(`Expected report file not created: ${task.reportPath}`);
      }
      const markdown = fs.readFileSync(task.reportPath, 'utf8');
      const { verdict, counts } = parseReviewReportSummary(markdown);
      const durationMs = Date.now() - startMs;

      activeProgress.stage = 'publishing';
      activeProgress.reportBytes = Buffer.byteLength(markdown, 'utf8');
      pushProgressEvent(activeProgress, `Completed: ${verdict} (B=${counts.blocker}, H=${counts.high}, M=${counts.medium}, L=${counts.low})`);
      broadcastProgress(true);

      let commentId: number | string | null = null;
      let commentAction = 'skipped';
      let commentUrl = '';
      let commentRound: number | null = null;
      let archivedCommentId: number | string | null = null;
      let alertSent = false;

      if (!task.dryRun && !demoMode && cfg.autoPostPrComment) {
        const postRes = await postIdempotentComment(cfg, {
          repoInput: task.repo,
          prNumber: task.prNumber,
          body: markdown,
          headSha: task.headSha,
          verdict,
          submitReview: cfg.autoRequestChanges,
          prAuthor: task.prAuthor,
          durationMs,
          provider: cfg.gitProvider,
          reviewMode: task.reviewMode,
          prevSha: task.prevSha,
          prevCounts: task.prevCounts,
          roundMode: 'per_sha',
        });
        commentId = (postRes.comment_id as number | string | null | undefined) ?? null;
        commentAction = String(postRes.action || 'posted');
        commentUrl = String(postRes.comment_url || '');
        commentRound = typeof postRes.round === 'number' ? postRes.round : null;
        archivedCommentId = (postRes.archived_comment_id as number | string | null | undefined) ?? null;
        pushProgressEvent(activeProgress, `Posted PR comment (${commentAction}, id=${commentId ?? '-'}, round=${commentRound ?? '-'})`);
      }

      if (!task.dryRun && !demoMode && cfg.autoCommitStatus) {
        const mapped = mapVerdictToCommitStatus({
          verdict,
          counts,
          statusContext: cfg.commitStatusContext,
          targetUrl: buildReviewTargetUrl(cfg.dashboardUrl, {
            runId: task.runId,
            reportFile: path.basename(task.reportPath),
            fallbackUrl: commentUrl || task.htmlUrl,
          }),
        });
        const ok = await safePostCommitStatus({
          repoInput: task.repo,
          sha: task.headSha,
          state: mapped.state,
          description: mapped.description,
          context: mapped.context,
          targetUrl: mapped.target_url,
        });
        if (ok) {
          pushProgressEvent(activeProgress, `Updated commit status: ${mapped.context} = ${mapped.state}`);
        }
      }

      if (!task.dryRun && !demoMode && cfg.alertWebhookUrl && (counts.blocker > 0 || counts.high > 0)) {
        const severity = counts.blocker > 0 ? 'CRITICAL' : 'WARNING';
        const summary = `[${verdict}] ${task.repo}#${task.prNumber} found B=${counts.blocker}, H=${counts.high}, M=${counts.medium}, L=${counts.low}`;
        try {
          await notifyAlertWebhook(cfg, {
            repoInput: task.repo,
            prNumber: task.prNumber,
            title: task.title,
            verdict,
            severity,
            summary,
            htmlUrl: task.htmlUrl,
            reportPath: task.reportPath,
          });
          alertSent = true;
          pushProgressEvent(activeProgress, `Sent ${severity} alert webhook`, 'warn');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          pushProgressEvent(activeProgress, `Alert webhook failed: ${msg.slice(0, 120)}`, 'warn');
        }
      }

      activeProgress.stage = 'completed';
      if (!task.dryRun && !demoMode) {
        updateReviewState(task.repo, task.prNumber, {
          status: 'completed',
          head_sha: task.headSha,
          verdict,
          counts,
          report_path: task.reportPath,
          comment_id: commentId,
          comment_action: commentAction,
          comment_url: commentUrl,
          round: commentRound,
          archived_comment_id: archivedCommentId,
          alert_sent: alertSent,
          duration_ms: durationMs,
          source: task.source,
          review_mode: task.reviewMode,
          prev_sha: task.prevSha,
          base_reviewed_sha: task.headSha,
        }, cfg.statePath);
      }

      appendRunHistory({
        run_id: task.runId,
        repo: task.repo,
        pr: task.prNumber,
        title: task.title,
        head_sha: task.headSha,
        head_ref: task.headRef,
        base_ref: task.baseRef,
        html_url: task.htmlUrl,
        action: task.action,
        source: task.source,
        dry_run: task.dryRun,
        status: 'completed',
        review_mode: task.reviewMode,
        prev_sha: task.prevSha,
        verdict,
        counts,
        report_path: task.reportPath,
        report_file: path.basename(task.reportPath),
        comment_id: commentId,
        comment_action: demoMode ? 'demo' : commentAction,
        round: commentRound,
        archived_comment_id: archivedCommentId,
        alert_sent: alertSent,
        duration_ms: durationMs,
        llm_turns: activeProgress.llmTurns,
        max_workers: activeProgress.totalWorkers,
        started_at: startedAt,
        finished_at: new Date().toISOString(),
      }, cfg.historyPath);

      openPrsCache.ts = 0;
    } catch (err) {
      const durationMs = Date.now() - startMs;
      const errMsg = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      if (activeProgress) {
        activeProgress.stage = 'failed';
        pushProgressEvent(activeProgress, `Failed: ${errMsg}`, 'error');
      }
      if (!task.dryRun && !demoMode) {
        if (cfg.autoCommitStatus) {
          await safePostCommitStatus({
            repoInput: task.repo,
            sha: task.headSha,
            state: 'error',
            description: 'AI review failed or timed out; re-run or override',
            context: cfg.commitStatusContext,
            targetUrl: buildReviewTargetUrl(cfg.dashboardUrl, {
              runId: task.runId,
              fallbackUrl: task.htmlUrl,
            }),
          });
        }
        updateReviewState(task.repo, task.prNumber, {
          status: 'failed',
          head_sha: task.headSha,
          error: errMsg,
          duration_ms: durationMs,
          source: task.source,
        }, cfg.statePath);
      }
      appendRunHistory({
        run_id: task.runId,
        repo: task.repo,
        pr: task.prNumber,
        title: task.title,
        head_sha: task.headSha,
        head_ref: task.headRef,
        base_ref: task.baseRef,
        html_url: task.htmlUrl,
        action: task.action,
        source: task.source,
        dry_run: task.dryRun,
        status: 'failed',
        error: errMsg,
        verdict: null,
        counts: { blocker: 0, high: 0, medium: 0, low: 0 },
        report_path: fs.existsSync(task.reportPath) ? task.reportPath : '',
        report_file: fs.existsSync(task.reportPath) ? path.basename(task.reportPath) : '',
        duration_ms: durationMs,
        llm_turns: activeProgress?.llmTurns || 0,
        max_workers: activeProgress?.totalWorkers || 1,
        started_at: startedAt,
        finished_at: new Date().toISOString(),
      }, cfg.historyPath);
      console.error(`[server] review failed ${task.repo}#${task.prNumber} sha=${shortSha}: ${errMsg}`);
    }
  }

  async function drainQueue(): Promise<void> {
    if (activeTask || queue.length === 0) return;
    const next = queue.shift();
    if (!next) return;
    activeTask = next;
    try {
      await processTask(next);
    } finally {
      activeTask = null;
      activeProgress = null;
      broadcastSse('snapshot', buildDashboardSnapshot());
      if (queue.length > 0) {
        setImmediate(() => { void drainQueue(); });
      }
    }
  }

  function enqueuePrTask(input: {
    repo: string;
    prNumber: number;
    headSha: string;
    headRef?: string;
    baseRef?: string;
    title?: string;
    htmlUrl?: string;
    prAuthor?: string;
    action?: string;
    source?: string;
    dryRun?: boolean;
    reviewMode?: 'full' | 'incremental';
    prevSha?: string;
    prevReportPath?: string;
    prevCounts?: SeverityCounts | null;
    deltaPath?: string;
    deltaSummary?: ReviewTask['deltaSummary'];
    runId?: string;
  }): ReviewTask {
    const repoName = getRepoShortName(input.repo);
    const shortSha = input.headSha.slice(0, 12);
    const resolvedRunId = input.runId || formatRunId(repoName, input.prNumber);
    const suffix = input.dryRun ? '_dryrun.md' : '.md';
    const reportPath = path.join(cfg.reportsDir, `${repoName}_pr${input.prNumber}_${shortSha}${suffix}`);
    const logPath = path.join(cfg.logsDir, `${resolvedRunId}.log`);

    const task: ReviewTask = {
      runId: resolvedRunId,
      repo: input.repo,
      repoName,
      prNumber: input.prNumber,
      headSha: input.headSha,
      headRef: input.headRef || '',
      baseRef: input.baseRef || '',
      title: input.title || '',
      htmlUrl: input.htmlUrl || '',
      prAuthor: input.prAuthor || '',
      action: input.action || 'opened',
      source: input.source || 'webhook',
      dryRun: Boolean(input.dryRun),
      reviewMode: input.reviewMode || 'full',
      prevSha: input.prevSha || '',
      prevReportPath: input.prevReportPath || '',
      prevCounts: input.prevCounts ?? null,
      deltaPath: input.deltaPath || '',
      deltaSummary: input.deltaSummary ?? null,
      reportPath,
      logPath,
      enqueuedAt: new Date().toISOString(),
    };

    const existingIdx = queue.findIndex((t) => t.repo === task.repo && t.prNumber === task.prNumber && t.dryRun === task.dryRun);
    if (existingIdx >= 0) queue[existingIdx] = task;
    else queue.push(task);

    if (!task.dryRun && !demoMode) {
      if (cfg.autoCommitStatus) {
        const desc = task.reviewMode === 'incremental' && task.prevSha
          ? `Running incremental re-review (from ${task.prevSha.slice(0, 8)})`
          : 'AI review in progress; merge locked until complete';
        void safePostCommitStatus({
          repoInput: task.repo,
          sha: task.headSha,
          state: 'pending',
          description: desc.slice(0, 140),
          context: cfg.commitStatusContext,
          targetUrl: buildReviewTargetUrl(cfg.dashboardUrl, { runId: task.runId, fallbackUrl: task.htmlUrl }),
        });
      }
      updateReviewState(task.repo, task.prNumber, {
        status: 'queued',
        head_sha: task.headSha,
        action: task.action,
        source: task.source,
        run_id: task.runId,
        review_mode: task.reviewMode,
        prev_sha: task.prevSha,
        queued_at: task.enqueuedAt,
      }, cfg.statePath);
    }

    broadcastSse('snapshot', buildDashboardSnapshot());
    setImmediate(() => { void drainQueue(); });
    return task;
  }

  async function resolveAndDispatchPrReview(input: {
    repo: string;
    prNumber: number;
    headSha: string;
    headRef?: string;
    baseRef?: string;
    title?: string;
    htmlUrl?: string;
    prAuthor?: string;
    prChangedFilesCount?: number;
    action?: string;
    source?: string;
    dryRun?: boolean;
    requestedMode?: string;
  }): Promise<Record<string, unknown>> {
    const state = readState(cfg.statePath);
    const prevReview = state.reviews[`${input.repo}#${input.prNumber}`] || null;
    const requestedMode = (input.requestedMode || 'auto').trim().toLowerCase();

    if (!input.dryRun && requestedMode !== 'full' && isAlreadyReviewed(state, input.repo, input.prNumber, input.headSha)) {
      if (!demoMode && cfg.autoCommitStatus && prevReview?.verdict) {
        const mapped = mapVerdictToCommitStatus({
          verdict: prevReview.verdict,
          counts: prevReview.counts || {},
          statusContext: cfg.commitStatusContext,
          targetUrl: buildReviewTargetUrl(cfg.dashboardUrl, {
            runId: prevReview.run_id || '',
            reportFile: prevReview.report_path ? path.basename(prevReview.report_path) : '',
            fallbackUrl: prevReview.comment_url || input.htmlUrl || '',
          }),
        });
        await safePostCommitStatus({
          repoInput: input.repo,
          sha: input.headSha,
          state: mapped.state,
          description: mapped.description,
          context: mapped.context,
          targetUrl: mapped.target_url,
        });
      }
      return {
        dispatched: 'already_reviewed',
        repo: input.repo,
        pr: input.prNumber,
        head_sha: input.headSha,
      };
    }

    let compareInfo = null;
    let prevReportExists = false;
    let strategy = decideReviewStrategy({
      prevReview,
      prevReportExists: false,
      compareInfo: null,
      prChangedFilesCount: input.prChangedFilesCount ?? 0,
      headSha: input.headSha,
      requestedMode,
      botLogins: cfg.botLogins,
      docPathRegex: cfg.nonLogicDocPathRegex,
    });

    if (
      !demoMode
      && prevReview?.status === 'completed'
      && prevReview.head_sha
      && prevReview.head_sha !== input.headSha
      && requestedMode !== 'full'
    ) {
      compareInfo = await fetchCompareDelta(cfg, {
        repoInput: input.repo,
        baseSha: prevReview.head_sha,
        headSha: input.headSha,
        includeDiff: true,
        maxDiffBytes: 80000,
      });
      prevReportExists = Boolean(prevReview.report_path && fs.existsSync(prevReview.report_path));
      strategy = decideReviewStrategy({
        prevReview,
        prevReportExists,
        compareInfo,
        prChangedFilesCount: input.prChangedFilesCount ?? 0,
        headSha: input.headSha,
        requestedMode,
        botLogins: cfg.botLogins,
        docPathRegex: cfg.nonLogicDocPathRegex,
      });
    }

    if (strategy.mode === 'carry_forward' && !input.dryRun && prevReview?.verdict) {
      const nowIso = new Date().toISOString();
      if (!demoMode && cfg.autoCommitStatus) {
        const mapped = mapVerdictToCommitStatus({
          verdict: prevReview.verdict,
          counts: prevReview.counts || {},
          statusContext: cfg.commitStatusContext,
          targetUrl: buildReviewTargetUrl(cfg.dashboardUrl, {
            runId: prevReview.run_id || '',
            reportFile: prevReview.report_path ? path.basename(prevReview.report_path) : '',
            fallbackUrl: prevReview.comment_url || input.htmlUrl || '',
          }),
          carriedFromSha: prevReview.head_sha,
        });
        await safePostCommitStatus({
          repoInput: input.repo,
          sha: input.headSha,
          state: mapped.state,
          description: mapped.description,
          context: mapped.context,
          targetUrl: mapped.target_url,
        });
      }
      updateReviewState(input.repo, input.prNumber, {
        status: 'completed',
        head_sha: input.headSha,
        verdict: prevReview.verdict,
        counts: prevReview.counts || { blocker: 0, high: 0, medium: 0, low: 0 },
        report_path: prevReview.report_path || '',
        comment_id: prevReview.comment_id ?? null,
        comment_url: prevReview.comment_url || input.htmlUrl || '',
        review_mode: 'carry_forward',
        carried_from_sha: prevReview.head_sha,
        base_reviewed_sha: strategy.baseReviewedSha,
        action: input.action || 'synchronized',
        source: input.source || 'webhook',
      }, cfg.statePath);
      appendRunHistory({
        run_id: `carry-${formatRunId(getRepoShortName(input.repo), input.prNumber)}`,
        repo: input.repo,
        pr: input.prNumber,
        title: input.title || '',
        head_sha: input.headSha,
        head_ref: input.headRef || '',
        base_ref: input.baseRef || '',
        html_url: input.htmlUrl || '',
        action: input.action || 'synchronized',
        source: input.source || 'webhook',
        dry_run: false,
        status: 'carried_forward',
        review_mode: 'carry_forward',
        carried_from_sha: prevReview.head_sha,
        reason: strategy.reason,
        verdict: prevReview.verdict,
        counts: prevReview.counts || { blocker: 0, high: 0, medium: 0, low: 0 },
        report_path: prevReview.report_path || '',
        report_file: prevReview.report_path ? path.basename(prevReview.report_path) : '',
        comment_id: prevReview.comment_id ?? null,
        comment_action: 'carried_forward',
        alert_sent: false,
        duration_ms: 0,
        llm_turns: 0,
        max_workers: 0,
        started_at: nowIso,
        finished_at: nowIso,
      }, cfg.historyPath);
      broadcastSse('snapshot', buildDashboardSnapshot());
      return {
        dispatched: 'carried_forward',
        repo: input.repo,
        pr: input.prNumber,
        head_sha: input.headSha,
        prev_sha: prevReview.head_sha,
        reason: strategy.reason,
        verdict: prevReview.verdict,
      };
    }

    const repoName = getRepoShortName(input.repo);
    const runId = formatRunId(repoName, input.prNumber);
    const useIncremental = Boolean(
      (strategy.mode === 'incremental' || (strategy.mode === 'carry_forward' && input.dryRun))
      && prevReportExists
      && compareInfo?.ok,
    );

    let deltaPath = '';
    let deltaSummary: ReviewTask['deltaSummary'] = null;
    if (useIncremental && compareInfo && prevReview) {
      fs.mkdirSync(cfg.deltasDir, { recursive: true });
      deltaPath = path.join(cfg.deltasDir, `${runId}.json`);
      fs.writeFileSync(deltaPath, `${JSON.stringify({
        repo: input.repo,
        pr: input.prNumber,
        prev_sha: prevReview.head_sha,
        head_sha: input.headSha,
        prev_verdict: prevReview.verdict,
        prev_counts: prevReview.counts || {},
        prev_report_path: prevReview.report_path,
        commits: compareInfo.commits || [],
        files: compareInfo.files || [],
        diff_bytes: compareInfo.diffBytes || 0,
        diff_truncated: Boolean(compareInfo.diffTruncated),
        delta_diff: compareInfo.deltaDiff || '',
      }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      deltaSummary = {
        commits: compareInfo.commits?.length || 0,
        files: (compareInfo.files || []).map((f) => f.filename),
        diffBytes: compareInfo.diffBytes || 0,
      };
    }

    const prevCountsForNextRound = (
      prevReview?.status === 'completed'
      && prevReview.head_sha
      && prevReview.head_sha !== input.headSha
      && prevReview.counts
    ) ? prevReview.counts : null;

    const task = enqueuePrTask({
      repo: input.repo,
      prNumber: input.prNumber,
      headSha: input.headSha,
      headRef: input.headRef,
      baseRef: input.baseRef,
      title: input.title,
      htmlUrl: input.htmlUrl,
      prAuthor: input.prAuthor,
      action: input.action,
      source: input.source,
      dryRun: input.dryRun,
      reviewMode: useIncremental ? 'incremental' : 'full',
      prevSha: useIncremental && prevReview ? prevReview.head_sha : '',
      prevReportPath: useIncremental && prevReview ? (prevReview.report_path || '') : '',
      prevCounts: prevCountsForNextRound,
      deltaPath,
      deltaSummary,
      runId,
    });

    return {
      dispatched: 'queued',
      strategy: { mode: task.reviewMode, reason: strategy.reason },
      task,
    };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${cfg.port}`);

    if (req.method === 'GET' && STATIC_ASSETS[url.pathname]) {
      if (!requireInternalAccess(req, res, 'dashboard')) return;
      const asset = STATIC_ASSETS[url.pathname];
      const body = loadStaticAsset(asset.file, publicDir);
      if (body === null) {
        sendText(res, 404, 'Not found', 'text/plain; charset=utf-8');
        return;
      }
      sendText(res, 200, body, asset.contentType, asset.cache);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/healthz') {
      if (!requireInternalAccess(req, res, 'healthz')) return;
      const state = readState(cfg.statePath);
      sendJson(res, 200, {
        status: 'ok',
        port: cfg.port,
        runnerType: runner.name,
        model: runner.modelLabel,
        demoMode,
        inFlight: activeTask ? `${activeTask.repo}#${activeTask.prNumber}` : null,
        queueLength: queue.length,
        reviewedCount: Object.keys(state.reviews).length,
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/v1/reviews/recent') {
      if (!requireInternalAccess(req, res, 'reviews/recent')) return;
      const state = readState(cfg.statePath);
      const persisted = Object.values(state.reviews)
        .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
        .slice(0, 20);
      sendJson(res, 200, {
        inFlight: activeTask ? { repo: activeTask.repo, pr: activeTask.prNumber, head_sha: activeTask.headSha, dry_run: activeTask.dryRun } : null,
        queueLength: queue.length,
        recentRuns: readRunHistory(20, cfg.historyPath),
        persistedReviews: persisted,
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/v1/dashboard') {
      if (!requireInternalAccess(req, res, 'dashboard')) return;
      sendJson(res, 200, buildDashboardSnapshot());
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/v1/stream') {
      if (!requireInternalAccess(req, res, 'stream')) return;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      sseClients.add(res);
      res.write(`event: snapshot\ndata: ${JSON.stringify(buildDashboardSnapshot())}\n\n`);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/v1/open-prs') {
      if (!requireInternalAccess(req, res, 'open-prs')) return;
      if (demoMode) {
        const annotated = annotateOpenPrsWithProductionImpact(demoOpenPrs, releasePolicy.productionRules);
        sendJson(res, 200, { org: cfg.forgejoOrg, count: annotated.length, pulls: annotated });
        return;
      }
      try {
        const force = url.searchParams.get('refresh') === '1';
        let pulls = openPrsCache.data;
        if (force || !pulls || Date.now() - openPrsCache.ts > OPEN_PRS_CACHE_MS) {
          pulls = await listOpenPrs(cfg, { org: cfg.forgejoOrg });
          openPrsCache = { ts: Date.now(), data: pulls };
        }
        const annotated = annotateOpenPrsWithProductionImpact(pulls, releasePolicy.productionRules);
        sendJson(res, 200, { org: cfg.forgejoOrg, count: annotated.length, pulls: annotated });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        sendJson(res, 502, { error: `Failed to list open PRs: ${msg}` });
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/v1/release/overview') {
      if (!requireInternalAccess(req, res, 'release/overview')) return;
      sendJson(res, 200, buildReleaseGateSnapshot(cfg, releasePolicy));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/v1/release/runs') {
      if (!requireInternalAccess(req, res, 'release/runs')) return;
      sendJson(res, 200, {
        runs: readReleaseRuns(cfg.releaseRunsPath),
        activePreflights: getActivePreflights(),
      });
      return;
    }

    const jobLogMatch = url.pathname.match(/^\/api\/v1\/release\/runs\/([^/]+)\/jobs\/(\d+)\/log$/);
    if (req.method === 'GET' && jobLogMatch) {
      if (!requireInternalAccess(req, res, 'release/job-log')) return;
      let approvalId = '';
      try {
        approvalId = decodeURIComponent(jobLogMatch[1]);
      } catch {
        sendJson(res, 400, { error: 'invalid approvalId encoding' });
        return;
      }
      const jobId = Number.parseInt(jobLogMatch[2], 10);
      if (!approvalId || !Number.isFinite(jobId) || jobId <= 0) {
        sendJson(res, 400, { error: 'invalid approvalId or jobId' });
        return;
      }
      try {
        const result = await getReleaseJobLog(cfg, approvalId, jobId, { demoMode });
        sendJson(res, 200, result);
      } catch (err) {
        const status = err instanceof ReleaseGateError ? err.status : 502;
        sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/v1/release/sync') {
      if (!requireInternalAccess(req, res, 'release/sync')) return;
      let bodyBuf: Buffer;
      try {
        bodyBuf = await readRawBody(req, 64 * 1024);
      } catch (err) {
        sendJson(res, 413, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(bodyBuf.toString('utf8')) as Record<string, unknown>;
      } catch {
        sendJson(res, 400, { error: 'invalid json body' });
        return;
      }
      const approvalId = String(payload.approvalId || '').trim();
      if (!approvalId) {
        sendJson(res, 400, { error: 'approvalId is required' });
        return;
      }
      const emitRunUpdate = (run: ReleaseRunRecord) => {
        broadcastSse('release_run', run);
        broadcastSse('snapshot', buildDashboardSnapshot());
      };
      try {
        const updated = await syncReleaseRunByApprovalId(cfg, releasePolicy, approvalId, {
          demoMode,
          onRunUpdate: emitRunUpdate,
        });
        broadcastSse('snapshot', buildDashboardSnapshot());
        sendJson(res, 200, updated);
      } catch (err) {
        const status = err instanceof ReleaseGateError ? err.status : 502;
        sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/v1/release/preflight') {
      if (!requireInternalAccess(req, res, 'release/preflight')) return;
      let bodyBuf: Buffer;
      try {
        bodyBuf = await readRawBody(req, 64 * 1024);
      } catch (err) {
        sendJson(res, 413, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(bodyBuf.toString('utf8')) as Record<string, unknown>;
      } catch {
        sendJson(res, 400, { error: 'invalid json body' });
        return;
      }
      const ruleId = String(payload.ruleId || '').trim();
      if (!ruleId) {
        sendJson(res, 400, { error: 'ruleId is required' });
        return;
      }
      try {
        const report = await runReleasePreflight(
          cfg,
          releasePolicy,
          {
            ruleId,
            ref: typeof payload.ref === 'string' ? payload.ref : undefined,
            prNumber: payload.prNumber ? Number(payload.prNumber) : null,
            headSha: typeof payload.headSha === 'string' ? payload.headSha : '',
            evaluatedBy: typeof payload.evaluatedBy === 'string' ? payload.evaluatedBy : 'dashboard',
          },
          {
            demoMode,
            onProgress: (pfProg) => {
              broadcastSse('release_preflight', pfProg);
            },
          },
        );
        broadcastSse('snapshot', buildDashboardSnapshot());
        sendJson(res, 200, report);
      } catch (err) {
        const status = err instanceof ReleaseGateError ? err.status : 502;
        sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/v1/release/approve') {
      if (!requireInternalAccess(req, res, 'release/approve')) return;
      let bodyBuf: Buffer;
      try {
        bodyBuf = await readRawBody(req, 64 * 1024);
      } catch (err) {
        sendJson(res, 413, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(bodyBuf.toString('utf8')) as Record<string, unknown>;
      } catch {
        sendJson(res, 400, { error: 'invalid json body' });
        return;
      }
      const ruleId = String(payload.ruleId || '').trim();
      const rawAction = String(payload.action || 'approve_and_execute').trim();
      const action: ReleaseApprovalAction =
        rawAction === 'reject' || rawAction === 'approve_ack' ? rawAction : 'approve_and_execute';
      if (!ruleId) {
        sendJson(res, 400, { error: 'ruleId is required' });
        return;
      }
      const emitRunUpdate = (run: ReleaseRunRecord) => {
        broadcastSse('release_run', run);
        broadcastSse('snapshot', buildDashboardSnapshot());
      };
      try {
        const record = await approveAndExecuteRelease(
          cfg,
          releasePolicy,
          {
            ruleId,
            prNumber: payload.prNumber ? Number(payload.prNumber) : null,
            ref: typeof payload.ref === 'string' ? payload.ref : undefined,
            headSha: typeof payload.headSha === 'string' ? payload.headSha : '',
            action,
            actor: String(payload.actor || ''),
            reason: String(payload.reason || ''),
            confirmTarget: typeof payload.confirmTarget === 'string' ? payload.confirmTarget : '',
            approvalToken: typeof payload.approvalToken === 'string' ? payload.approvalToken : '',
            overrideNoGo: payload.overrideNoGo === true,
            dryRun: payload.dryRun === true,
          },
          { demoMode, onRunUpdate: emitRunUpdate },
        );
        if (!demoMode && record.executionStatus === 'executed') {
          startReleaseRunTracker(cfg, releasePolicy, record.approvalId, { demoMode, onRunUpdate: emitRunUpdate });
        }
        broadcastSse('snapshot', buildDashboardSnapshot());
        const run = readReleaseRuns(cfg.releaseRunsPath).find((r) => r.approvalId === record.approvalId) || null;
        sendJson(res, 200, { ...record, run });
      } catch (err) {
        const status = err instanceof ReleaseGateError ? err.status : 502;
        sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/v1/reports/')) {
      if (!requireInternalAccess(req, res, 'reports')) return;
      const rawName = url.pathname.slice('/api/v1/reports/'.length);
      let filename = '';
      try {
        filename = decodeURIComponent(rawName);
      } catch {
        sendJson(res, 400, { error: 'invalid report filename encoding' });
        return;
      }
      if (!isSafeReportFilename(filename)) {
        sendJson(res, 400, { error: 'invalid report filename' });
        return;
      }
      const resolvedBase = path.resolve(cfg.reportsDir) + path.sep;
      const resolvedTarget = path.resolve(cfg.reportsDir, filename);
      if (!resolvedTarget.startsWith(resolvedBase) || !fs.existsSync(resolvedTarget)) {
        sendJson(res, 404, { error: 'report not found' });
        return;
      }
      sendText(res, 200, fs.readFileSync(resolvedTarget), 'text/markdown; charset=utf-8', 'no-cache');
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/v1/trigger') {
      if (!requireInternalAccess(req, res, 'manual trigger')) return;
      let bodyBuf: Buffer;
      try {
        bodyBuf = await readRawBody(req, 64 * 1024);
      } catch (err) {
        sendJson(res, 413, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(bodyBuf.toString('utf8')) as Record<string, unknown>;
      } catch {
        sendJson(res, 400, { error: 'invalid json body' });
        return;
      }
      const prNumber = Number(payload.pr);
      if (typeof payload.repo !== 'string' || !payload.repo.trim() || !Number.isFinite(prNumber) || prNumber <= 0) {
        sendJson(res, 400, { error: 'repo and positive pr number are required' });
        return;
      }
      const dryRun = payload.dryRun !== false;
      const requestedMode = typeof payload.mode === 'string' ? payload.mode.trim().toLowerCase() : 'auto';

      try {
        const norm = normalizeRepo(payload.repo, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
        let headSha = '';
        let headRef = '';
        let baseRef = '';
        let title = '';
        let htmlUrl = '';
        let prAuthor = '';
        let changedFilesCount = 0;

        if (demoMode) {
          const demoPr = demoOpenPrs.find((p) => p.repo === norm.fullRepo && p.number === prNumber);
          headSha = demoPr?.head_sha || `demo${String(prNumber).padStart(8, '0')}abcdef1234567890abcdef12`;
          headRef = demoPr?.head_ref || 'feat/demo';
          baseRef = demoPr?.base_ref || 'main';
          title = demoPr?.title || `Demo pull request #${prNumber}`;
          htmlUrl = demoPr?.html_url || '';
          prAuthor = demoPr?.author || 'demo-user';
        } else {
          const prMeta = await getPrMeta(cfg, norm.fullRepo, prNumber);
          headSha = prMeta.headSha;
          if (!headSha) {
            sendJson(res, 400, { error: 'PR/MR head SHA missing from Git provider response' });
            return;
          }
          headRef = prMeta.headRef;
          baseRef = prMeta.baseRef;
          title = prMeta.title;
          htmlUrl = prMeta.htmlUrl;
          prAuthor = prMeta.author;
          changedFilesCount = prMeta.changedFilesCount;
        }

        const dispatch = await resolveAndDispatchPrReview({
          repo: norm.fullRepo,
          prNumber,
          headSha,
          headRef,
          baseRef,
          title,
          htmlUrl,
          prAuthor,
          prChangedFilesCount: changedFilesCount,
          action: 'manual',
          source: demoMode ? 'demo' : 'dashboard',
          dryRun,
          requestedMode,
        });

        if (dispatch.dispatched === 'carried_forward' || dispatch.dispatched === 'already_reviewed') {
          sendJson(res, 200, { status: dispatch.dispatched, ...dispatch });
          return;
        }
        const task = dispatch.task as ReviewTask;
        const strategy = dispatch.strategy as { reason?: string } | undefined;
        sendJson(res, 202, {
          status: 'accepted',
          run_id: task.runId,
          repo: task.repo,
          pr: task.prNumber,
          head_sha: task.headSha,
          dry_run: task.dryRun,
          review_mode: task.reviewMode,
          strategy_reason: strategy?.reason || null,
          report_file: path.basename(task.reportPath),
          queue_length: queue.length,
        });
      } catch (err) {
        const status = err instanceof HttpStatusError && err.status === 404 ? 404 : 502;
        sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/v1/override-status') {
      if (!requireInternalAccess(req, res, 'override-status')) return;
      let bodyBuf: Buffer;
      try {
        bodyBuf = await readRawBody(req, 64 * 1024);
      } catch (err) {
        sendJson(res, 413, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(bodyBuf.toString('utf8')) as Record<string, unknown>;
      } catch {
        sendJson(res, 400, { error: 'invalid json body' });
        return;
      }
      const prNumber = Number(payload.pr);
      const reason = String(payload.reason || '').trim();
      const actor = String(payload.actor || 'owner').trim() || 'owner';
      if (typeof payload.repo !== 'string' || !payload.repo.trim() || !Number.isFinite(prNumber) || prNumber <= 0 || !reason) {
        sendJson(res, 400, { error: 'repo, positive pr number, and reason are required' });
        return;
      }
      try {
        const norm = normalizeRepo(payload.repo, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
        const repoShort = getRepoShortName(norm.fullRepo);
        const prMeta = await getPrMeta(cfg, norm.fullRepo, prNumber);
        const headSha = prMeta.headSha;
        if (!headSha) {
          sendJson(res, 400, { error: 'PR/MR head SHA missing from Git provider response' });
          return;
        }
        const description = `[override by ${actor}] ${reason}`.slice(0, 140);
        const overrideRunId = `override-${Date.now()}-${repoShort}-pr${prNumber}`;
        const stRes = await postCommitStatus(cfg, {
          repoInput: norm.fullRepo,
          sha: headSha,
          state: 'success',
          description,
          context: cfg.commitStatusContext,
          targetUrl: buildReviewTargetUrl(cfg.dashboardUrl, {
            runId: overrideRunId,
            fallbackUrl: prMeta.htmlUrl,
          }),
        });
        appendRunHistory({
          run_id: overrideRunId,
          repo: norm.fullRepo,
          pr: prNumber,
          title: prMeta.title,
          head_sha: headSha,
          html_url: prMeta.htmlUrl,
          action: 'override_pass',
          source: 'dashboard',
          actor,
          reason,
          dry_run: false,
          status: 'overridden',
          verdict: 'OVERRIDE_PASS',
          finished_at: new Date().toISOString(),
        }, cfg.historyPath);
        sendJson(res, 200, {
          status: 'overridden',
          repo: norm.fullRepo,
          pr: prNumber,
          sha: headSha,
          state: 'success',
          context: stRes.context,
          description: stRes.description,
        });
      } catch (err) {
        const status = err instanceof HttpStatusError && err.status === 404 ? 404 : 502;
        sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/v1/review-plan') {
      if (!requireInternalAccess(req, res, 'review-plan')) return;
      let bodyBuf: Buffer;
      try {
        bodyBuf = await readRawBody(req, 64 * 1024);
      } catch (err) {
        sendJson(res, 413, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(bodyBuf.toString('utf8')) as Record<string, unknown>;
      } catch {
        sendJson(res, 400, { error: 'invalid json body' });
        return;
      }
      const prNumber = Number(payload.pr);
      if (typeof payload.repo !== 'string' || !payload.repo.trim() || !Number.isFinite(prNumber) || prNumber <= 0) {
        sendJson(res, 400, { error: 'repo and positive pr number are required' });
        return;
      }
      try {
        const norm = normalizeRepo(payload.repo, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
        const state = readState(cfg.statePath);
        const storedPrev = state.reviews[`${norm.fullRepo}#${prNumber}`] || null;
        let headSha = typeof payload.headSha === 'string' && payload.headSha.trim() ? payload.headSha.trim() : '';
        let changedFilesCount = 0;

        if (!demoMode) {
          const prMeta = await getPrMeta(cfg, norm.fullRepo, prNumber);
          if (!headSha) headSha = prMeta.headSha;
          changedFilesCount = prMeta.changedFilesCount;
        } else if (!headSha) {
          headSha = demoOpenPrs.find((p) => p.repo === norm.fullRepo && p.number === prNumber)?.head_sha || '';
        }

        const baseOverride = typeof payload.baseSha === 'string' && payload.baseSha.trim() ? payload.baseSha.trim() : '';
        const prevReview = baseOverride
          ? {
              ...(storedPrev || { repo: norm.fullRepo, pr: prNumber, updated_at: '' }),
              status: 'completed' as const,
              head_sha: baseOverride,
              verdict: storedPrev?.verdict || 'REQUEST_CHANGES',
            }
          : storedPrev;
        const prevReportExists = Boolean(prevReview?.report_path && fs.existsSync(prevReview.report_path));
        const requestedMode = typeof payload.mode === 'string' ? payload.mode.trim().toLowerCase() : 'auto';
        const shouldCompare = !demoMode && Boolean(prevReview?.head_sha && headSha && prevReview.head_sha !== headSha && requestedMode !== 'full');
        const compareInfo = shouldCompare && prevReview
          ? await fetchCompareDelta(cfg, {
              repoInput: norm.fullRepo,
              baseSha: prevReview.head_sha,
              headSha,
              includeDiff: true,
              maxDiffBytes: 80000,
            })
          : null;
        const decision = decideReviewStrategy({
          prevReview,
          prevReportExists,
          compareInfo,
          prChangedFilesCount: changedFilesCount,
          headSha,
          requestedMode,
          botLogins: cfg.botLogins,
          docPathRegex: cfg.nonLogicDocPathRegex,
        });
        sendJson(res, 200, {
          repo: norm.fullRepo,
          pr: prNumber,
          headSha,
          baseSha: prevReview?.head_sha || null,
          prevReportExists,
          compareOk: compareInfo ? compareInfo.ok : null,
          diffBytes: compareInfo?.diffBytes ?? 0,
          decision,
        });
      } catch (err) {
        const status = err instanceof HttpStatusError && err.status === 404 ? 404 : 502;
        sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (
      req.method === 'POST'
      && (
        url.pathname === '/api/v1/webhooks/forgejo/pr'
        || url.pathname === '/api/v1/webhooks/gitea/pr'
        || url.pathname === '/api/v1/webhooks/gitlab/mr'
        || url.pathname === '/api/v1/webhooks/github/pr'
        || url.pathname === '/api/v1/webhooks/pr'
      )
    ) {
      let rawBody: Buffer;
      try {
        rawBody = await readRawBody(req);
      } catch (err) {
        sendJson(res, 413, { error: err instanceof Error ? err.message : String(err) });
        return;
      }

      const hasForgejoOrGiteaHeader = Boolean(getHeader(req, [
        'x-forgejo-event-type',
        'x-forgejo-event',
        'x-forgejo-signature',
        'x-gitea-event',
        'x-gitea-signature',
        'x-github-event',
        'x-hub-signature-256',
      ]));
      const isGitLabWebhook = url.pathname === '/api/v1/webhooks/gitlab/mr'
        || Boolean(getHeader(req, ['x-gitlab-event', 'x-gitlab-token']))
        || (cfg.gitProvider === 'gitlab' && !hasForgejoOrGiteaHeader);

      if (isGitLabWebhook) {
        if (!cfg.webhookSecret || !verifyGitLabWebhookToken(cfg.webhookSecret, req.headers)) {
          sendJson(res, 401, { error: 'invalid webhook token' });
          return;
        }
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
        } catch {
          sendJson(res, 400, { error: 'invalid json body' });
          return;
        }
        const parsed = parseGitLabWebhook(req.headers, payload);
        if (parsed.status === 'ignored') {
          sendJson(res, 200, { status: 'ignored', reason: parsed.reason });
          return;
        }
        if (parsed.draft && !cfg.reviewDraftPrs) {
          sendJson(res, 200, { status: 'ignored', reason: 'draft_pr' });
          return;
        }
        if (!parsed.repo || !parsed.repo.includes('/') || !Number.isFinite(parsed.prNumber) || parsed.prNumber <= 0 || !parsed.headSha) {
          sendJson(res, 400, { error: 'missing required merge_request fields (project.path_with_namespace/iid/last_commit.id)' });
          return;
        }
        const dryRun = getHeader(req, ['x-review-gate-dry-run']).toLowerCase() === 'true';
        const dispatch = await resolveAndDispatchPrReview({
          repo: parsed.repo,
          prNumber: parsed.prNumber,
          headSha: parsed.headSha,
          headRef: parsed.headRef,
          baseRef: parsed.baseRef,
          title: parsed.title,
          htmlUrl: parsed.htmlUrl,
          prAuthor: parsed.prAuthor,
          prChangedFilesCount: parsed.changedFilesCount,
          action: parsed.action,
          source: 'webhook',
          dryRun,
          requestedMode: 'auto',
        });
        if (dispatch.dispatched === 'already_reviewed' || dispatch.dispatched === 'carried_forward') {
          sendJson(res, 200, { status: dispatch.dispatched, ...dispatch });
          return;
        }
        const task = dispatch.task as ReviewTask;
        const strategy = dispatch.strategy as { reason?: string } | undefined;
        sendJson(res, 202, {
          status: 'accepted',
          run_id: task.runId,
          repo: task.repo,
          pr: task.prNumber,
          head_sha: task.headSha,
          dry_run: task.dryRun,
          review_mode: task.reviewMode,
          strategy_reason: strategy?.reason || null,
          report_path: task.reportPath,
          queue_length: queue.length,
        });
        return;
      }

      if (!cfg.webhookSecret || !verifyHmacSignature(cfg.webhookSecret, rawBody, req.headers)) {
        sendJson(res, 401, { error: 'invalid webhook signature' });
        return;
      }

      const eventType = getHeader(req, ['x-forgejo-event-type', 'x-forgejo-event', 'x-gitea-event', 'x-github-event']).toLowerCase();
      if (eventType === 'ping') {
        sendJson(res, 200, { status: 'pong', event: eventType });
        return;
      }
      if (!ALLOWED_EVENTS.has(eventType)) {
        sendJson(res, 200, { status: 'ignored', reason: `event=${eventType || 'none'}` });
        return;
      }

      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
      } catch {
        sendJson(res, 400, { error: 'invalid json body' });
        return;
      }

      const action = String(payload.action || '').toLowerCase();
      if (!ALLOWED_ACTIONS.has(action)) {
        sendJson(res, 200, { status: 'ignored', reason: `event=${eventType},action=${action || 'none'}` });
        return;
      }

      const pr = (payload.pull_request || {}) as {
        number?: number;
        draft?: boolean;
        title?: string;
        html_url?: string;
        changed_files?: number;
        head?: { sha?: string; ref?: string };
        base?: { ref?: string };
        user?: { login?: string };
      };
      if (pr.draft && !cfg.reviewDraftPrs) {
        sendJson(res, 200, { status: 'ignored', reason: 'draft_pr' });
        return;
      }

      const repoObj = (payload.repository || {}) as { full_name?: string };
      const repo = String(repoObj.full_name || '');
      const prNumber = Number(pr.number || payload.number || 0);
      const headSha = String(pr.head?.sha || '');
      const dryRun = getHeader(req, ['x-review-gate-dry-run']).toLowerCase() === 'true';

      if (!repo || !repo.includes('/') || !Number.isFinite(prNumber) || prNumber <= 0 || !headSha) {
        sendJson(res, 400, { error: 'missing required pull_request fields (repo/number/head.sha)' });
        return;
      }

      const dispatch = await resolveAndDispatchPrReview({
        repo,
        prNumber,
        headSha,
        headRef: String(pr.head?.ref || ''),
        baseRef: String(pr.base?.ref || ''),
        title: String(pr.title || ''),
        htmlUrl: String(pr.html_url || ''),
        prAuthor: String(pr.user?.login || ''),
        prChangedFilesCount: Number(pr.changed_files || 0),
        action,
        source: 'webhook',
        dryRun,
        requestedMode: 'auto',
      });

      if (dispatch.dispatched === 'already_reviewed' || dispatch.dispatched === 'carried_forward') {
        sendJson(res, 200, { status: dispatch.dispatched, ...dispatch });
        return;
      }

      const task = dispatch.task as ReviewTask;
      const strategy = dispatch.strategy as { reason?: string } | undefined;
      sendJson(res, 202, {
        status: 'accepted',
        run_id: task.runId,
        repo: task.repo,
        pr: task.prNumber,
        head_sha: task.headSha,
        dry_run: task.dryRun,
        review_mode: task.reviewMode,
        strategy_reason: strategy?.reason || null,
        report_path: task.reportPath,
        queue_length: queue.length,
      });
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  });

  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(': heartbeat\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 15000);
  heartbeat.unref();

  let pollInFlight = false;
  let pollTimer: NodeJS.Timeout | null = null;
  if (!demoMode && cfg.pollIntervalSeconds > 0) {
    pollTimer = setInterval(() => {
      if (pollInFlight) return;
      pollInFlight = true;
      (async () => {
        try {
          const pulls = await listOpenPrs(cfg, { org: cfg.gitOrg || cfg.forgejoOrg });
          const state = readState(cfg.statePath);
          for (const pr of pulls) {
            if (pr.draft && !cfg.reviewDraftPrs) continue;
            if (!pr.head_sha) continue;
            if (isAlreadyReviewed(state, pr.repo, pr.number, pr.head_sha)) continue;
            const inActive = activeTask
              && activeTask.repo === pr.repo
              && activeTask.prNumber === pr.number
              && activeTask.headSha === pr.head_sha;
            const inQueue = queue.some((t) => (
              t.repo === pr.repo && t.prNumber === pr.number && t.headSha === pr.head_sha
            ));
            if (inActive || inQueue) continue;
            await resolveAndDispatchPrReview({
              repo: pr.repo,
              prNumber: pr.number,
              headSha: pr.head_sha,
              headRef: pr.head_ref,
              baseRef: pr.base_ref,
              title: pr.title,
              htmlUrl: pr.html_url,
              prAuthor: pr.author,
              action: 'poll',
              source: 'poll',
              dryRun: false,
              requestedMode: 'auto',
            });
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[poll] failed to scan open PRs: ${msg}`);
        } finally {
          pollInFlight = false;
        }
      })();
    }, cfg.pollIntervalSeconds * 1000);
    pollTimer.unref();
  }

  const close = (): Promise<void> => new Promise((resolve) => {
    clearInterval(heartbeat);
    if (pollTimer) clearInterval(pollTimer);
    for (const client of sseClients) {
      try { client.end(); } catch { /* ignore */ }
    }
    sseClients.clear();
    server.close(() => resolve());
  });

  return {
    server,
    runner,
    close,
    getActiveTask: () => activeTask,
  };
}
