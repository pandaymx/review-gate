import fs from 'node:fs';
import path from 'node:path';
import { buildMarkedComment, formatVisualPrComment } from './comment.ts';
import { loadConfig } from './config.ts';
import { getDemoReleasePolicy, seedDemoWorkspace } from './demo.ts';
import {
  fetchCompareDelta,
  fetchPrContext,
  getPrMeta,
  getRepoShortName,
  listOpenPrs,
  normalizeRepo,
  notifyAlertWebhook,
  postCommitStatus,
  postIdempotentComment,
  postPullReview,
} from './forgejo.ts';
import type { GitProviderType } from './types.ts';
import { runCiReview } from './ci.ts';
import { loadReleasePolicy, readReleaseAudit, runReleasePreflight } from './release.ts';
import { createReviewGateServer } from './server.ts';
import { appendRunHistory, readState } from './store.ts';
import { buildReviewTargetUrl, decideReviewStrategy } from './strategy.ts';

export const VERSION = '0.6.1';

type ParsedFlags = Record<string, string | boolean>;

function parseArgs(argv: string[]): { cmd: string; flags: ParsedFlags } {
  const cmd = argv[0] || '';
  const flags: ParsedFlags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq > 0) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    }
  }
  return { cmd, flags };
}

function usage(): void {
  process.stderr.write(`review-gate v${VERSION} — Self-hosted AI PR/MR merge gate for GitHub, Forgejo, Gitea & GitLab

Usage: review-gate <command> [options]

Commands:
  serve          [--port <n>] [--host <h>] [--env <file>] [--data-dir <dir>]
  demo           [--port <n>] [--host <h>] [--data-dir <dir>]
  ci             [--repo <o/r>] [--pr <num>] [--mode auto|incremental|full] [--dry-run] [--fail-on-blocker] [--no-annotations] [--no-summary]
  list-open      [--org <org>] [--repos r1,r2]
  fetch          --repo <owner/repo|repo|url> [--pr <num>] [--provider forgejo|gitea|gitlab|github] [--max-diff-bytes 120000] [--out <file>]
  fetch-delta    --repo <owner/repo|repo|url> --base <sha> --head <sha> [--max-diff-bytes 80000] [--no-diff] [--out <file>]
  plan-strategy  --repo <owner/repo|repo|url> --pr <num> [--base <prevSha>] [--head <headSha>] [--mode auto|incremental|full]
  post-comment   --repo <owner/repo|repo|url> --pr <num> --body-file <md> [--head-sha <sha>] [--verdict APPROVE|COMMENT|REQUEST_CHANGES] [--submit-review] [--provider forgejo|gitea|gitlab|github] [--dry-run]
  preview-visual --repo <owner/repo|repo|url> --pr <num> --body-file <md> [--head-sha <sha>] [--verdict <v>] [--out <file>]
  post-review    --repo <owner/repo|repo|url> --pr <num> --review-json <json> [--dry-run]
  post-status    --repo <owner/repo|repo|url> --sha <sha> --state <pending|success|failure|error|warning> [--description <s>] [--context <c>] [--target-url <u>] [--dry-run]
  override-pass  --repo <owner/repo|repo|url> --pr <num> --reason <s> [--actor owner] [--dry-run]
  notify         --repo <owner/repo|repo|url> --pr <num> [--title <s>] --verdict <v> --severity <INFO|WARNING|CRITICAL> --summary <s> [--html-url <u>] [--report <p>] [--dry-run]
  release-check  --rule <id> [--policy <file>] [--pr <num>] [--ref <ref>] [--head-sha <sha>] [--out <file>]
  release-audit  [--limit 20]
`);
}

function strFlag(flags: ParsedFlags, key: string): string {
  return typeof flags[key] === 'string' ? (flags[key] as string) : '';
}

export async function runCli(argv: string[]): Promise<void> {
  const { cmd, flags } = parseArgs(argv);
  if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    usage();
    process.exitCode = cmd ? 0 : 1;
    return;
  }

  const envFile = strFlag(flags, 'env') || undefined;
  const dataDirOverride = strFlag(flags, 'data-dir') || undefined;
  const portOverride = strFlag(flags, 'port') ? Number.parseInt(strFlag(flags, 'port'), 10) : undefined;
  const hostOverride = strFlag(flags, 'host') || undefined;

  if (cmd === 'serve' || cmd === 'demo') {
    const isDemo = cmd === 'demo';
    const baseCfg = loadConfig({
      envFile,
      overrides: {
        ...(dataDirOverride ? { dataDir: dataDirOverride } : isDemo ? { dataDir: path.resolve(process.cwd(), '.demo-data') } : {}),
        ...(portOverride && Number.isFinite(portOverride) ? { port: portOverride } : {}),
        ...(hostOverride ? { host: hostOverride } : {}),
        ...(isDemo ? { runnerType: 'mock', mockRunnerDelayMs: 250, forgejoOrg: 'acme', dashboardTitle: 'Review Gate (Demo)' } : {}),
      },
    });
    const demoOpenPrs = isDemo ? seedDemoWorkspace(baseCfg.dataDir) : [];
    const handle = createReviewGateServer(baseCfg, {
      demoMode: isDemo,
      demoOpenPrs,
      releasePolicy: isDemo ? getDemoReleasePolicy() : undefined,
    });

    const shutdown = (sig: string): void => {
      console.log(`[review-gate] received ${sig}, shutting down`);
      void handle.close().then(() => process.exit(0));
      setTimeout(() => process.exit(0), 5000).unref();
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    handle.server.listen(baseCfg.port, baseCfg.host, () => {
      const displayHost = baseCfg.host === '0.0.0.0' ? '127.0.0.1' : baseCfg.host;
      console.log(`[review-gate] v${VERSION} ${isDemo ? 'DEMO' : 'server'} listening on http://${displayHost}:${baseCfg.port} (runner=${handle.runner.name}, model=${handle.runner.modelLabel}, data=${baseCfg.dataDir})`);
    });
    return;
  }

  const cfg = loadConfig({
    envFile,
    overrides: dataDirOverride ? { dataDir: dataDirOverride } : undefined,
  });

  switch (cmd) {
    case 'ci': {
      const ciCfg = loadConfig({
        envFile,
        overrides: {
          gitProvider: 'github',
          ...(dataDirOverride ? { dataDir: dataDirOverride } : {}),
        },
      });
      const modeRaw = strFlag(flags, 'mode') || 'auto';
      const mode: 'auto' | 'incremental' | 'full' =
        modeRaw === 'incremental' || modeRaw === 'full' ? modeRaw : 'auto';
      const result = await runCiReview(ciCfg, {
        repo: strFlag(flags, 'repo') || undefined,
        prNumber: strFlag(flags, 'pr') ? Number.parseInt(strFlag(flags, 'pr'), 10) : undefined,
        mode,
        dryRun: Boolean(flags['dry-run']),
        failOnBlocker: Boolean(flags['fail-on-blocker']),
        annotations: flags['no-annotations'] ? false : undefined,
        writeSummary: !flags['no-summary'],
      });
      if (result.exitCode !== 0) {
        process.exitCode = result.exitCode;
      }
      break;
    }

    case 'list-open': {
      const org = strFlag(flags, 'org') || cfg.forgejoOrg;
      const reposRaw = strFlag(flags, 'repos');
      const reposFilter = reposRaw ? reposRaw.split(',').map((s) => s.trim()).filter(Boolean) : null;
      const pulls = await listOpenPrs(cfg, { org, reposFilter });
      process.stdout.write(`${JSON.stringify({ org, count: pulls.length, pulls }, null, 2)}\n`);
      break;
    }

    case 'fetch': {
      const repoInput = strFlag(flags, 'repo');
      if (!repoInput) throw new Error('--repo is required');
      const maxDiffBytes = strFlag(flags, 'max-diff-bytes') ? Number.parseInt(strFlag(flags, 'max-diff-bytes'), 10) : 120000;
      const providerRaw = strFlag(flags, 'provider');
      const provider: GitProviderType | 'github' | null =
        providerRaw === 'github' || providerRaw === 'forgejo' || providerRaw === 'gitea' || providerRaw === 'gitlab'
          ? providerRaw
          : null;
      const data = await fetchPrContext(cfg, {
        repoInput,
        prNumber: strFlag(flags, 'pr') ? Number(strFlag(flags, 'pr')) : null,
        provider,
        maxDiffBytes: Number.isFinite(maxDiffBytes) ? maxDiffBytes : 120000,
      });
      const json = JSON.stringify(data, null, 2);
      const out = strFlag(flags, 'out');
      if (out) {
        fs.writeFileSync(out, `${json}\n`, 'utf8');
        process.stdout.write(`${JSON.stringify({ saved: out, repo: data.repo, pr: data.number, files: data.files.length, truncated: data.diff_meta.truncated })}\n`);
      } else {
        process.stdout.write(`${json}\n`);
      }
      break;
    }

    case 'fetch-delta': {
      const repoInput = strFlag(flags, 'repo');
      const base = strFlag(flags, 'base');
      const head = strFlag(flags, 'head');
      if (!repoInput || !base || !head) throw new Error('--repo, --base, and --head are required');
      const maxDiffBytes = strFlag(flags, 'max-diff-bytes') ? Number.parseInt(strFlag(flags, 'max-diff-bytes'), 10) : 80000;
      const data = await fetchCompareDelta(cfg, {
        repoInput,
        baseSha: base,
        headSha: head,
        includeDiff: !flags['no-diff'],
        maxDiffBytes: Number.isFinite(maxDiffBytes) ? maxDiffBytes : 80000,
      });
      const json = JSON.stringify(data, null, 2);
      const out = strFlag(flags, 'out');
      if (out) {
        fs.writeFileSync(out, `${json}\n`, 'utf8');
        process.stdout.write(`${JSON.stringify({ saved: out, ok: data.ok, commits: data.commits?.length || 0, files: data.files?.length || 0, diffBytes: data.diffBytes || 0 })}\n`);
      } else {
        process.stdout.write(`${json}\n`);
      }
      break;
    }

    case 'plan-strategy': {
      const repoInput = strFlag(flags, 'repo');
      const prRaw = strFlag(flags, 'pr');
      if (!repoInput || !prRaw) throw new Error('--repo and --pr are required');
      const norm = normalizeRepo(repoInput, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
      const prNum = Number(prRaw);
      const prMeta = await getPrMeta(cfg, norm.fullRepo, prNum);
      const state = readState(cfg.statePath);
      const storedPrev = state.reviews[`${norm.fullRepo}#${prNum}`] || null;
      const headSha = strFlag(flags, 'head') || prMeta.headSha;
      const baseOverride = strFlag(flags, 'base');
      const prevReview = baseOverride
        ? {
            ...(storedPrev || { repo: norm.fullRepo, pr: prNum, updated_at: '' }),
            status: 'completed' as const,
            head_sha: baseOverride,
            verdict: storedPrev?.verdict || 'REQUEST_CHANGES',
          }
        : storedPrev;
      const prevReportExists = Boolean(prevReview?.report_path && fs.existsSync(prevReview.report_path));
      const requestedMode = strFlag(flags, 'mode') || 'auto';
      const shouldCompare = Boolean(prevReview?.head_sha && headSha && prevReview.head_sha !== headSha && requestedMode !== 'full');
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
        prChangedFilesCount: prMeta.changedFilesCount,
        headSha,
        requestedMode,
        botLogins: cfg.botLogins,
        docPathRegex: cfg.nonLogicDocPathRegex,
      });
      process.stdout.write(`${JSON.stringify({
        repo: norm.fullRepo,
        pr: prNum,
        headSha,
        baseSha: prevReview?.head_sha || null,
        prevReportExists,
        compareOk: compareInfo ? compareInfo.ok : null,
        diffBytes: compareInfo?.diffBytes ?? 0,
        decision,
      }, null, 2)}\n`);
      break;
    }

    case 'post-comment': {
      const repoInput = strFlag(flags, 'repo');
      const prRaw = strFlag(flags, 'pr');
      const bodyFile = strFlag(flags, 'body-file');
      if (!repoInput || !prRaw || !bodyFile) throw new Error('--repo, --pr, and --body-file are required');
      const body = fs.readFileSync(bodyFile, 'utf8');
      const providerRaw = strFlag(flags, 'provider');
      const provider: GitProviderType | 'github' | null =
        providerRaw === 'github' || providerRaw === 'forgejo' || providerRaw === 'gitea' || providerRaw === 'gitlab'
          ? providerRaw
          : null;
      const res = await postIdempotentComment(cfg, {
        repoInput,
        prNumber: Number(prRaw),
        body,
        headSha: strFlag(flags, 'head-sha'),
        verdict: (strFlag(flags, 'verdict') || 'COMMENT').toUpperCase(),
        submitReview: Boolean(flags['submit-review']),
        provider,
        dryRun: Boolean(flags['dry-run']),
      });
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      break;
    }

    case 'preview-visual': {
      const repoInput = strFlag(flags, 'repo');
      const prRaw = strFlag(flags, 'pr');
      const bodyFile = strFlag(flags, 'body-file');
      if (!repoInput || !prRaw || !bodyFile) throw new Error('--repo, --pr, and --body-file are required');
      const norm = normalizeRepo(repoInput, cfg.forgejoOrg);
      const prNum = Number(prRaw);
      const body = fs.readFileSync(bodyFile, 'utf8');
      const headSha = strFlag(flags, 'head-sha');
      const visualBody = formatVisualPrComment({
        fullRepo: norm.fullRepo,
        prNumber: prNum,
        headSha,
        verdict: strFlag(flags, 'verdict').toUpperCase(),
        body,
        publicBaseUrl: cfg.forgejoPublicBaseUrl,
        autoCommitStatus: cfg.autoCommitStatus,
        autoRequestChanges: cfg.autoRequestChanges,
        commitStatusContext: cfg.commitStatusContext,
        botDisplayName: cfg.botLogins[0] || 'review-gate',
      });
      const marked = buildMarkedComment(norm.fullRepo, prNum, headSha, visualBody, {
        markerPrefix: cfg.commentMarkerPrefix,
      });
      const out = strFlag(flags, 'out');
      if (out) {
        fs.writeFileSync(out, `${marked}\n`, 'utf8');
        process.stdout.write(`${JSON.stringify({ ok: true, out, bytes: Buffer.byteLength(marked, 'utf8') })}\n`);
      } else {
        process.stdout.write(`${marked}\n`);
      }
      break;
    }

    case 'post-review': {
      const repoInput = strFlag(flags, 'repo');
      const prRaw = strFlag(flags, 'pr');
      const reviewFile = strFlag(flags, 'review-json');
      if (!repoInput || !prRaw || !reviewFile) throw new Error('--repo, --pr, and --review-json are required');
      const reviewPayload = JSON.parse(fs.readFileSync(reviewFile, 'utf8')) as {
        body?: string;
        commit_id?: string;
        event?: string;
        comments?: unknown[];
      };
      const res = await postPullReview(cfg, {
        repoInput,
        prNumber: Number(prRaw),
        reviewPayload,
        dryRun: Boolean(flags['dry-run']),
      });
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      break;
    }

    case 'post-status': {
      const repoInput = strFlag(flags, 'repo');
      const sha = strFlag(flags, 'sha');
      const state = strFlag(flags, 'state');
      if (!repoInput || !sha || !state) throw new Error('--repo, --sha, and --state are required');
      const res = await postCommitStatus(cfg, {
        repoInput,
        sha,
        state,
        description: strFlag(flags, 'description'),
        context: strFlag(flags, 'context'),
        targetUrl: strFlag(flags, 'target-url'),
        dryRun: Boolean(flags['dry-run']),
      });
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      break;
    }

    case 'override-pass': {
      const repoInput = strFlag(flags, 'repo');
      const prRaw = strFlag(flags, 'pr');
      const reason = strFlag(flags, 'reason').trim();
      if (!repoInput || !prRaw || !reason) throw new Error('--repo, --pr, and --reason are required');
      const actor = strFlag(flags, 'actor') || 'owner';
      const norm = normalizeRepo(repoInput, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
      const prNum = Number(prRaw);
      const repoShort = getRepoShortName(norm.fullRepo);
      const prMeta = await getPrMeta(cfg, norm.fullRepo, prNum);
      const headSha = prMeta.headSha;
      if (!headSha) throw new Error('PR/MR head SHA missing');
      const overrideRunId = `override-${Date.now()}-${repoShort}-pr${prNum}`;
      const res = await postCommitStatus(cfg, {
        repoInput: norm.fullRepo,
        sha: headSha,
        state: 'success',
        description: `[override by ${actor}] ${reason}`.slice(0, 140),
        context: cfg.commitStatusContext,
        targetUrl: buildReviewTargetUrl(cfg.dashboardUrl, { runId: overrideRunId, fallbackUrl: prMeta.htmlUrl }),
        dryRun: Boolean(flags['dry-run']),
      });
      if (!flags['dry-run']) {
        appendRunHistory({
          run_id: overrideRunId,
          repo: norm.fullRepo,
          pr: prNum,
          title: prMeta.title,
          head_sha: headSha,
          html_url: prMeta.htmlUrl,
          action: 'override_pass',
          source: 'cli',
          actor,
          reason,
          dry_run: false,
          status: 'overridden',
          verdict: 'OVERRIDE_PASS',
          finished_at: new Date().toISOString(),
        }, cfg.historyPath);
      }
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      break;
    }

    case 'notify': {
      const repoInput = strFlag(flags, 'repo');
      const prRaw = strFlag(flags, 'pr');
      if (!repoInput || !prRaw) throw new Error('--repo and --pr are required');
      const res = await notifyAlertWebhook(cfg, {
        repoInput,
        prNumber: Number(prRaw),
        title: strFlag(flags, 'title'),
        verdict: strFlag(flags, 'verdict') || 'COMMENT',
        severity: strFlag(flags, 'severity') || 'WARNING',
        summary: strFlag(flags, 'summary'),
        htmlUrl: strFlag(flags, 'html-url'),
        reportPath: strFlag(flags, 'report'),
        dryRun: Boolean(flags['dry-run']),
      });
      process.stdout.write(`${JSON.stringify(res ?? { skipped: true, reason: 'ALERT_WEBHOOK_URL not configured' }, null, 2)}\n`);
      break;
    }

    case 'release-check': {
      const ruleId = strFlag(flags, 'rule');
      if (!ruleId) throw new Error('--rule is required');
      const policyPath = strFlag(flags, 'policy') || cfg.releasePolicyPath;
      const policy = loadReleasePolicy(policyPath);
      const report = await runReleasePreflight(cfg, policy, {
        ruleId,
        ref: strFlag(flags, 'ref') || undefined,
        prNumber: strFlag(flags, 'pr') ? Number.parseInt(strFlag(flags, 'pr'), 10) : null,
        headSha: strFlag(flags, 'head-sha') || '',
        evaluatedBy: 'cli',
      });
      const json = `${JSON.stringify(report, null, 2)}\n`;
      const out = strFlag(flags, 'out');
      if (out) {
        fs.writeFileSync(out, json, 'utf8');
        process.stdout.write(`${JSON.stringify({ saved: out, ruleId, decision: report.decision, blockers: report.blockers, warnings: report.warnings })}\n`);
      } else {
        process.stdout.write(json);
      }
      if (report.decision === 'NO_GO') process.exitCode = 2;
      break;
    }

    case 'release-audit': {
      const limitRaw = strFlag(flags, 'limit') ? Number.parseInt(strFlag(flags, 'limit'), 10) : 20;
      const records = readReleaseAudit(Number.isFinite(limitRaw) ? limitRaw : 20, cfg.releaseAuditPath);
      process.stdout.write(`${JSON.stringify({ count: records.length, records }, null, 2)}\n`);
      break;
    }

    default:
      usage();
      throw new Error(`Unknown command: ${cmd}`);
  }
}
