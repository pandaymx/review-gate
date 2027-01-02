import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { HttpStatusError, forgejoApi, getRepoShortName, normalizeRepo, splitRepo } from './forgejo.ts';
import {
  dispatchGitHubWorkflow,
  fetchGitHubJobLog,
  fetchGitHubPipelineStatus,
  listGitHubOpenIssues,
  listGitHubPrFiles,
  mergeGitHubPr,
} from './providers/github.ts';
import {
  dispatchGitLabPipeline,
  fetchGitLabPipelineStatus,
  listGitLabMrFiles,
  listGitLabOpenIssues,
  mergeGitLabMr,
} from './providers/gitlab.ts';
import type {
  LivePreflightProgress,
  OpenPrItem,
  PostDeployCheckSpec,
  ProductionImpactBadge,
  ProductionRule,
  ReleaseApprovalAction,
  ReleaseApprovalRecord,
  ReleaseCheckConfig,
  ReleaseCheckResult,
  ReleaseCheckStatus,
  ReleaseClosedStatus,
  ReleaseDecision,
  ReleaseGatePolicyFile,
  ReleaseGateSnapshot,
  ReleaseJobLogResult,
  ReleasePipelineJob,
  ReleasePreflightReport,
  ReleaseRunEvent,
  ReleaseRunRecord,
  ReleaseStageKey,
  ReleaseStageState,
  ReleaseStageStatus,
  ReleaseVerifyResult,
  ReleaseWorkflowRunInfo,
  ReviewGateConfig,
} from './types.ts';

export class ReleaseGateError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ReleaseGateError';
    this.status = status;
  }
}

export function loadReleasePolicy(filePath: string): ReleaseGatePolicyFile {
  const trimmed = String(filePath || '').trim();
  if (!trimmed || !fs.existsSync(trimmed)) {
    return { productionRules: [] };
  }
  const raw = fs.readFileSync(trimmed, 'utf8');
  const parsed = JSON.parse(raw) as Partial<ReleaseGatePolicyFile>;
  const rules = Array.isArray(parsed.productionRules) ? parsed.productionRules : [];
  return {
    version: typeof parsed.version === 'number' ? parsed.version : 1,
    productionRules: rules.filter((r) => Boolean(r && r.id && r.repo && r.target)),
  };
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

function repoMatches(ruleRepo: string, candidateRepo: string): boolean {
  const rule = ruleRepo.trim().toLowerCase();
  const cand = candidateRepo.trim().toLowerCase();
  if (!rule || !cand) return false;
  if (rule === '*') return true;
  if (rule === cand) return true;
  if (!rule.includes('/') && cand.includes('/')) {
    return cand.split('/').pop() === rule;
  }
  return false;
}

export function matchProductionRule(
  rules: ProductionRule[],
  target: { repo: string; baseRef?: string; tag?: string },
): ProductionRule | null {
  for (const rule of rules) {
    if (!repoMatches(rule.repo, target.repo)) continue;
    if (rule.branch && target.baseRef) {
      if (rule.branch === target.baseRef || globToRegex(rule.branch).test(target.baseRef)) {
        return rule;
      }
    }
    if (rule.tagPattern && target.tag) {
      if (globToRegex(rule.tagPattern).test(target.tag)) {
        return rule;
      }
    }
  }
  return null;
}

export function toProductionImpactBadge(rule: ProductionRule): ProductionImpactBadge {
  return {
    ruleId: rule.id,
    ruleName: rule.name || rule.id,
    target: rule.target,
    effect: rule.effect || `Deploying to ${rule.target}`,
    actionType: rule.actionType || 'merge_pr',
  };
}

export function annotateOpenPrsWithProductionImpact(
  pulls: OpenPrItem[],
  rules: ProductionRule[],
): OpenPrItem[] {
  if (!rules.length) return pulls;
  return pulls.map((pr) => {
    const matched = matchProductionRule(rules, { repo: pr.repo, baseRef: pr.base_ref });
    if (!matched) return pr;
    return {
      ...pr,
      production_impact: toProductionImpactBadge(matched),
    };
  });
}

export function aggregateReleaseDecision(checks: ReleaseCheckResult[]): {
  decision: ReleaseDecision;
  blockers: number;
  warnings: number;
} {
  let blockers = 0;
  let warnings = 0;
  for (const check of checks) {
    if (check.status === 'fail' && check.blocking) blockers += 1;
    else if (check.status === 'warn' || (check.status === 'fail' && !check.blocking)) warnings += 1;
  }
  if (blockers > 0) return { decision: 'NO_GO', blockers, warnings };
  if (warnings > 0) return { decision: 'CONDITIONAL_GO', blockers, warnings };
  return { decision: 'GO', blockers, warnings };
}

function stripSqlComments(sql: string): string {
  const withoutBlock = sql.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
  return withoutBlock.replace(/--[^\n]*/g, '');
}

export function scanSqlMigrationsForRisks(
  sqlItems: Array<{ path: string; content: string }>,
): { status: ReleaseCheckStatus; summary: string; details: string[] } {
  const failHits: string[] = [];
  const warnHits: string[] = [];

  for (const item of sqlItems) {
    const cleaned = stripSqlComments(item.content);
    const lines = cleaned.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const lineNo = i + 1;
      if (/\bDROP\s+TABLE\b/i.test(line)) {
        failHits.push(`${item.path}:${lineNo} destructive DROP TABLE`);
      }
      if (/\bDROP\s+COLUMN\b/i.test(line)) {
        failHits.push(`${item.path}:${lineNo} destructive DROP COLUMN`);
      }
      if (/\bTRUNCATE\s+TABLE\b/i.test(line)) {
        failHits.push(`${item.path}:${lineNo} destructive TRUNCATE TABLE`);
      }
      if (/\bCREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(line) && !/\bCONCURRENTLY\b/i.test(line)) {
        warnHits.push(`${item.path}:${lineNo} CREATE INDEX without CONCURRENTLY (may lock table)`);
      }
      if (/\bALTER\s+TABLE\b/i.test(line) && /\bALTER\s+COLUMN\b/i.test(line) && /\bTYPE\b/i.test(line)) {
        warnHits.push(`${item.path}:${lineNo} ALTER COLUMN TYPE (may rewrite table)`);
      }
    }

    const statements = cleaned.split(';');
    let lineCursor = 1;
    for (const stmt of statements) {
      if (
        /\bALTER\s+TABLE\b[\s\S]*?\bADD\s+(?:COLUMN\s+)?/i.test(stmt)
        && /\bNOT\s+NULL\b/i.test(stmt)
        && !/\bDEFAULT\b/i.test(stmt)
      ) {
        failHits.push(`${item.path}:${lineCursor} ALTER TABLE ADD NOT NULL without DEFAULT`);
      }
      lineCursor += (stmt.match(/\n/g) || []).length;
    }
  }

  const details = [...failHits, ...warnHits];
  if (failHits.length > 0) {
    return {
      status: 'fail',
      summary: `Found ${failHits.length} blocking DDL risk(s) and ${warnHits.length} warning(s) across ${sqlItems.length} SQL file(s).`,
      details,
    };
  }
  if (warnHits.length > 0) {
    return {
      status: 'warn',
      summary: `Found ${warnHits.length} non-blocking DDL warning(s) across ${sqlItems.length} SQL file(s).`,
      details,
    };
  }
  return {
    status: 'pass',
    summary: `Scanned ${sqlItems.length} SQL migration file(s); no destructive DDL detected.`,
    details: [],
  };
}

function collectSqlFilesFromDir(dirPath: string): Array<{ path: string; content: string }> {
  const out: Array<{ path: string; content: string }> = [];
  if (!fs.existsSync(dirPath)) return out;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      for (const nested of collectSqlFilesFromDir(full)) {
        out.push({ path: path.join(entry.name, nested.path), content: nested.content });
      }
    } else if (entry.name.toLowerCase().endsWith('.sql')) {
      out.push({ path: entry.name, content: fs.readFileSync(full, 'utf8') });
    }
  }
  return out;
}

function runShellCheckCommand(
  command: string,
  env: Record<string, string>,
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn('sh', ['-c', command], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, Math.max(1000, timeoutMs));

    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: err.message, timedOut: false });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

function normalizeStatus(raw: unknown, fallback: ReleaseCheckStatus): ReleaseCheckStatus {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'pass' || s === 'ok' || s === 'success') return 'pass';
  if (s === 'warn' || s === 'warning' || s === 'conditional_go') return 'warn';
  if (s === 'fail' || s === 'error' || s === 'no_go') return 'fail';
  if (s === 'skipped' || s === 'skip') return 'skipped';
  return fallback;
}

export async function runReleaseCheck(
  cfg: ReviewGateConfig,
  rule: ProductionRule,
  check: ReleaseCheckConfig,
  ctx: { ref: string; prNumber?: number | null; headSha?: string },
): Promise<ReleaseCheckResult> {
  const started = Date.now();
  const blocking = check.required !== false;

  const finish = (
    status: ReleaseCheckStatus,
    summary: string,
    details: string[] = [],
  ): ReleaseCheckResult => ({
    id: check.id,
    name: check.name || check.id,
    type: check.type,
    status,
    blocking,
    summary,
    details,
    durationMs: Date.now() - started,
  });

  try {
    if (check.type === 'forgejo-issues' || check.type === 'git-issues') {
      const norm = normalizeRepo(rule.repo, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
      const blockerLabels = check.blockerLabels ?? ['pre-prod', 'release-blocker'];
      const warnLabels = check.warnLabels ?? ['qa:verify'];
      let normalizedIssues: Array<{ number: number; title: string; labels: string[] }> = [];
      if (cfg.gitProvider === 'gitlab' || norm.provider === 'gitlab') {
        normalizedIssues = await listGitLabOpenIssues(cfg, norm.fullRepo);
      } else if (cfg.gitProvider === 'github' || norm.provider === 'github') {
        normalizedIssues = await listGitHubOpenIssues(cfg, norm.fullRepo);
      } else {
        const { owner, repo } = splitRepo(norm.fullRepo);
        const openIssues = await forgejoApi<Array<{ number: number; title: string; labels?: Array<{ name?: string }> }>>(
          cfg,
          `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&type=issues&limit=50`,
        );
        normalizedIssues = (openIssues || []).map((issue) => ({
          number: issue.number,
          title: issue.title,
          labels: (issue.labels || []).map((l) => String(l.name || '')).filter(Boolean),
        }));
      }
      const blockerHits: string[] = [];
      const warnHits: string[] = [];
      for (const issue of normalizedIssues) {
        const names = issue.labels.map((l) => l.toLowerCase());
        if (blockerLabels.some((lbl) => names.includes(lbl.toLowerCase()))) {
          blockerHits.push(`#${issue.number} ${issue.title} [${names.join(', ')}]`);
        } else if (warnLabels.some((lbl) => names.includes(lbl.toLowerCase()))) {
          warnHits.push(`#${issue.number} ${issue.title} [${names.join(', ')}]`);
        }
      }
      if (blockerHits.length > 0) {
        return finish('fail', `${blockerHits.length} open release-blocking issue(s) found.`, [...blockerHits, ...warnHits]);
      }
      if (warnHits.length > 0) {
        return finish('warn', `${warnHits.length} open QA verification issue(s) pending.`, warnHits);
      }
      return finish('pass', 'No open release-blocking or QA verification issues.');
    }

    if (check.type === 'sql-migrations') {
      const norm = normalizeRepo(rule.repo, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
      const repoName = getRepoShortName(norm.fullRepo);
      const candidateDir = check.dir
        ? (path.isAbsolute(check.dir)
          ? check.dir
          : (cfg.localProjectsRoot ? path.join(cfg.localProjectsRoot, repoName, check.dir) : ''))
        : '';
      if (candidateDir && fs.existsSync(candidateDir)) {
        const sqlFiles = collectSqlFilesFromDir(candidateDir);
        const res = scanSqlMigrationsForRisks(sqlFiles);
        return finish(res.status, res.summary, res.details);
      }
      if (ctx.prNumber) {
        const files = (cfg.gitProvider === 'gitlab' || norm.provider === 'gitlab')
          ? await listGitLabMrFiles(cfg, norm.fullRepo, ctx.prNumber)
          : (cfg.gitProvider === 'github' || norm.provider === 'github')
            ? await listGitHubPrFiles(cfg, norm.fullRepo, ctx.prNumber)
            : await (async () => {
                const { owner, repo } = splitRepo(norm.fullRepo);
                return forgejoApi<Array<{ filename?: string; status?: string }>>(
                  cfg,
                  `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${ctx.prNumber}/files`,
                );
              })();
        const sqlPaths = (files || [])
          .map((f) => String(f.filename || ''))
          .filter((name) => name.toLowerCase().endsWith('.sql'));
        if (sqlPaths.length === 0) {
          return finish('pass', 'No SQL migration files touched by this PR.');
        }
        return finish('warn', `PR touches ${sqlPaths.length} SQL file(s); configure local dir for static DDL scanning.`, sqlPaths);
      }
      return finish('skipped', 'No local migration directory configured or found.');
    }

    if (check.type === 'http-artifact') {
      const urls = check.urls || [];
      if (urls.length === 0) return finish('skipped', 'No artifact URLs configured.');
      const method = check.method || 'HEAD';
      const timeoutMs = Math.max(1000, check.timeoutMs || 8000);
      const failures: string[] = [];
      const okItems: string[] = [];
      await Promise.all(urls.map(async (targetUrl) => {
        try {
          const resp = await fetch(targetUrl, {
            method,
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (resp.ok) okItems.push(`${resp.status} ${targetUrl}`);
          else failures.push(`HTTP ${resp.status} ${targetUrl}`);
        } catch (err) {
          failures.push(`ERROR ${targetUrl}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }));
      if (failures.length > 0) {
        return finish('fail', `${failures.length}/${urls.length} artifact check(s) failed.`, failures);
      }
      return finish('pass', `All ${urls.length} artifact endpoint(s) responded 2xx.`, okItems);
    }

    if (check.type === 'sonar-gate') {
      const baseUrl = String(check.baseUrl || '').replace(/\/+$/, '');
      const projectKey = String(check.projectKey || '').trim();
      if (!baseUrl || !projectKey) {
        return finish('skipped', 'SonarQube baseUrl or projectKey not configured.');
      }
      const headers: Record<string, string> = {};
      if (check.tokenEnv && process.env[check.tokenEnv]) {
        const rawTok = process.env[check.tokenEnv] as string;
        headers.Authorization = `Basic ${Buffer.from(`${rawTok}:`).toString('base64')}`;
      }
      const resp = await fetch(
        `${baseUrl}/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}`,
        { headers, signal: AbortSignal.timeout(Math.max(1000, check.timeoutMs || 8000)) },
      );
      if (!resp.ok) {
        return finish('fail', `SonarQube API returned HTTP ${resp.status} for ${projectKey}.`);
      }
      const body = await resp.json() as {
        projectStatus?: { status?: string; conditions?: Array<{ metricKey?: string; status?: string; actualValue?: string; errorThreshold?: string }> };
      };
      const gateStatus = String(body.projectStatus?.status || 'UNKNOWN').toUpperCase();
      const nonOk = (body.projectStatus?.conditions || [])
        .filter((c) => c.status && c.status !== 'OK')
        .map((c) => `${c.metricKey}: ${c.actualValue} (threshold ${c.errorThreshold}) [${c.status}]`);
      if (gateStatus === 'OK') {
        return finish('pass', `SonarQube Quality Gate OK for ${projectKey}.`);
      }
      if (gateStatus === 'WARN') {
        return finish('warn', `SonarQube Quality Gate WARN for ${projectKey}.`, nonOk);
      }
      return finish('fail', `SonarQube Quality Gate ${gateStatus} for ${projectKey}.`, nonOk);
    }

    if (check.type === 'command') {
      if (!check.command || !check.command.trim()) {
        return finish('skipped', 'No command configured.');
      }
      const env = {
        RG_RELEASE_RULE_ID: rule.id,
        RG_RELEASE_REPO: rule.repo,
        RG_RELEASE_TARGET: rule.target,
        RG_RELEASE_REF: ctx.ref,
        RG_RELEASE_PR: ctx.prNumber ? String(ctx.prNumber) : '',
        RG_RELEASE_HEAD_SHA: ctx.headSha || '',
      };
      const run = await runShellCheckCommand(check.command, env, check.timeoutMs || 30000);
      if (run.timedOut) {
        return finish('fail', `Probe command timed out after ${check.timeoutMs || 30000}ms.`);
      }
      const trimmedOut = run.stdout.trim();
      if (trimmedOut) {
        try {
          const parsed = JSON.parse(trimmedOut) as { status?: unknown; summary?: unknown; details?: unknown };
          const status = normalizeStatus(parsed.status, run.code === 0 ? 'pass' : 'fail');
          const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
            ? parsed.summary.trim()
            : `Command exited with code ${run.code ?? -1}`;
          const details = Array.isArray(parsed.details)
            ? parsed.details.map((d) => String(d))
            : [];
          return finish(status, summary, details);
        } catch {
          // Non-JSON stdout falls through to exit code semantics
        }
      }
      if (run.code === 0) {
        return finish('pass', trimmedOut ? trimmedOut.split(/\r?\n/)[0].slice(0, 160) : 'Command exited 0.');
      }
      const errDetail = (run.stderr.trim() || trimmedOut).split(/\r?\n/).filter(Boolean).slice(0, 5);
      return finish('fail', `Command exited with code ${run.code ?? -1}.`, errDetail);
    }

    return finish('skipped', `Unsupported check type: ${String(check.type)}`);
  } catch (err) {
    return finish('fail', err instanceof Error ? err.message : String(err));
  }
}

export function readReleasePreflights(filePath: string): Record<string, ReleasePreflightReport> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, ReleasePreflightReport>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveReleasePreflight(filePath: string, report: ReleasePreflightReport): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const existing = readReleasePreflights(filePath);
  existing[report.ruleId] = report;
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(existing, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

const STAGE_DEFS: Array<{ key: ReleaseStageKey; label: string }> = [
  { key: 'preflight', label: 'Preflight' },
  { key: 'approval', label: 'Approval' },
  { key: 'merge', label: 'Trigger' },
  { key: 'pipeline', label: 'Pipeline' },
  { key: 'verify', label: 'Live Verify' },
  { key: 'closed', label: 'Closed' },
];

const activePreflights = new Map<string, LivePreflightProgress>();
const activeTrackers = new Set<string>();
const MAX_RELEASE_RUNS = 50;
const MAX_RUN_EVENTS = 80;
const RUNNING_JOB_STATUSES = new Set(['waiting', 'queued', 'running', 'in_progress', 'blocked', 'pending']);
const FAIL_JOB_STATUSES = new Set(['failure', 'failed', 'cancelled', 'canceled', 'timed_out', 'error']);
const OK_JOB_STATUSES = new Set(['success', 'skipped']);

export function getActivePreflights(): LivePreflightProgress[] {
  return Array.from(activePreflights.values()).map((p) => ({
    ...p,
    steps: p.steps.map((s) => ({ ...s })),
  }));
}

function makeBaseStages(preflight?: ReleasePreflightReport | null): ReleaseStageState[] {
  const pfStatus: ReleaseStageStatus = preflight
    ? (preflight.decision === 'NO_GO' ? 'fail' : (preflight.decision === 'CONDITIONAL_GO' ? 'warn' : 'pass'))
    : 'skipped';
  const pfSummary = preflight
    ? `${preflight.decision} (B:${preflight.blockers} W:${preflight.warnings})`
    : 'No prior preflight snapshot';
  return STAGE_DEFS.map((def) => ({
    key: def.key,
    label: def.label,
    status: def.key === 'preflight' ? pfStatus : 'pending',
    summary: def.key === 'preflight' ? pfSummary : 'Pending',
    ...(def.key === 'preflight' && preflight ? { finishedAt: preflight.evaluatedAt } : {}),
  }));
}

function setStage(
  run: ReleaseRunRecord,
  key: ReleaseStageKey,
  patch: Partial<Omit<ReleaseStageState, 'key' | 'label'>>,
): void {
  const st = run.stages.find((s) => s.key === key);
  if (!st) return;
  Object.assign(st, patch);
}

function appendRunEvent(
  run: ReleaseRunRecord,
  stage: ReleaseStageKey,
  level: ReleaseRunEvent['level'],
  message: string,
  ts: string = new Date().toISOString(),
): void {
  run.events.push({ ts, stage, level, message });
  if (run.events.length > MAX_RUN_EVENTS) {
    run.events.splice(0, run.events.length - MAX_RUN_EVENTS);
  }
  run.updatedAt = ts;
}

export function readReleaseAudit(limit = 50, filePath: string): ReleaseApprovalRecord[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
    const out: ReleaseApprovalRecord[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i -= 1) {
      try {
        const parsed = JSON.parse(lines[i]) as ReleaseApprovalRecord & { recordType?: string };
        if (parsed && parsed.recordType === 'closure') continue;
        out.push(parsed);
      } catch {
        // Skip malformed historical line
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function appendReleaseAudit(record: ReleaseApprovalRecord, filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
}

export function appendReleaseClosureAudit(run: ReleaseRunRecord, filePath: string): void {
  const verifySummary = run.verifyResults.length
    ? run.verifyResults.map((v) => `${v.id}:${v.status}`).join(', ')
    : 'none';
  const entry = {
    recordType: 'closure',
    approvalId: run.approvalId,
    ruleId: run.ruleId,
    repo: run.repo,
    prNumber: run.prNumber ?? null,
    mergeCommitSha: run.mergeCommitSha,
    closedStatus: run.closedStatus,
    workflowRunUrl: run.workflowRun?.htmlUrl || '',
    verifySummary,
    recordedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

export function readReleaseRuns(filePath: string): ReleaseRunRecord[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (parsed as ReleaseRunRecord[])
      .filter((r) => Boolean(r && r.approvalId && r.ruleId))
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  } catch {
    return [];
  }
}

export function saveReleaseRun(filePath: string, run: ReleaseRunRecord): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existing = readReleaseRuns(filePath).filter((r) => r.approvalId !== run.approvalId);
  const next = [run, ...existing]
    .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
    .slice(0, MAX_RELEASE_RUNS);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function shaMatches(candidate: string, target: string): boolean {
  const c = String(candidate || '').trim().toLowerCase();
  const t = String(target || '').trim().toLowerCase();
  if (!c || !t) return false;
  if (c === t) return true;
  const minLen = Math.min(c.length, t.length);
  return minLen >= 7 && (c.startsWith(t) || t.startsWith(c));
}

function parseMs(iso: unknown): number {
  const t = Date.parse(String(iso || ''));
  return Number.isFinite(t) ? t : 0;
}

export function matchForgejoPipeline(
  runsPayload: unknown,
  tasksPayload: unknown,
  opts: { commitSha: string; deployWorkflows?: string[]; branch?: string; sinceMs?: number },
): {
  workflowRun: ReleaseWorkflowRunInfo | null;
  jobs: ReleasePipelineJob[];
  pipelineState: 'waiting' | 'running' | 'success' | 'failed';
} {
  const targetSha = String(opts.commitSha || '').trim();
  const preferred = new Set((opts.deployWorkflows || []).map((w) => w.toLowerCase()));
  const rawRuns = Array.isArray((runsPayload as { workflow_runs?: unknown[] } | null)?.workflow_runs)
    ? ((runsPayload as { workflow_runs: Array<Record<string, unknown>> }).workflow_runs)
    : [];
  const rawTasks = Array.isArray((tasksPayload as { workflow_runs?: unknown[] } | null)?.workflow_runs)
    ? ((tasksPayload as { workflow_runs: Array<Record<string, unknown>> }).workflow_runs)
    : [];

  const matchedRuns = rawRuns
    .filter((r) => {
      if (!shaMatches(String(r.commit_sha || r.head_sha || ''), targetSha)) return false;
      if (opts.sinceMs && r.created) {
        const createdMs = parseMs(r.created);
        if (createdMs > 0 && createdMs < opts.sinceMs - 60_000) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const aPref = preferred.has(String(a.workflow_id || '').toLowerCase()) ? 1 : 0;
      const bPref = preferred.has(String(b.workflow_id || '').toLowerCase()) ? 1 : 0;
      if (aPref !== bPref) return bPref - aPref;
      return Number(b.index_in_repo || b.run_number || b.id || 0) - Number(a.index_in_repo || a.run_number || a.id || 0);
    });

  const best = matchedRuns[0] || null;
  const workflowRun: ReleaseWorkflowRunInfo | null = best
    ? (() => {
        const startedAt = String(best.started || best.created || '');
        const stoppedAt = String(best.stopped || '');
        const rawDur = Number(best.duration || 0);
        const durationMs = rawDur > 0
          ? Math.round(rawDur / 1e6)
          : (startedAt && stoppedAt ? Math.max(0, parseMs(stoppedAt) - parseMs(startedAt)) : 0);
        return {
          id: Number(best.id || 0),
          runNumber: Number(best.index_in_repo || best.run_number || 0),
          workflowId: String(best.workflow_id || ''),
          status: String(best.status || 'waiting').toLowerCase(),
          htmlUrl: String(best.html_url || best.url || ''),
          startedAt,
          stoppedAt,
          durationMs,
        };
      })()
    : null;

  const jobs: ReleasePipelineJob[] = rawTasks
    .filter((t) => {
      if (!shaMatches(String(t.head_sha || t.commit_sha || ''), targetSha)) return false;
      if (workflowRun) {
        const tRunNum = Number(t.run_number || 0);
        const tWf = String(t.workflow_id || '').toLowerCase();
        const wfLower = workflowRun.workflowId.toLowerCase();
        const matchByRun = workflowRun.runNumber > 0 && tRunNum === workflowRun.runNumber;
        const matchByWf = Boolean(wfLower && tWf === wfLower);
        if (!matchByRun && !matchByWf) return false;
      } else if (preferred.size > 0) {
        const tWf = String(t.workflow_id || '').toLowerCase();
        if (tWf && !preferred.has(tWf)) return false;
      }
      return true;
    })
    .map((t) => {
      const startedAt = String(t.run_started_at || t.created_at || '');
      const updatedAt = String(t.updated_at || '');
      const durationMs = startedAt && updatedAt ? Math.max(0, parseMs(updatedAt) - parseMs(startedAt)) : 0;
      return {
        id: Number(t.id || 0),
        name: String(t.name || t.workflow_id || 'job'),
        workflowId: String(t.workflow_id || ''),
        runNumber: Number(t.run_number || workflowRun?.runNumber || 0),
        status: String(t.status || 'waiting').toLowerCase(),
        url: String(t.url || workflowRun?.htmlUrl || ''),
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
  if (FAIL_JOB_STATUSES.has(runSt) || jobStatuses.some((s) => FAIL_JOB_STATUSES.has(s))) {
    return { workflowRun, jobs, pipelineState: 'failed' };
  }
  if (RUNNING_JOB_STATUSES.has(runSt) || jobStatuses.some((s) => RUNNING_JOB_STATUSES.has(s))) {
    return { workflowRun, jobs, pipelineState: 'running' };
  }
  if (
    (OK_JOB_STATUSES.has(runSt) || (!runSt && jobs.length > 0))
    && jobStatuses.every((s) => OK_JOB_STATUSES.has(s))
  ) {
    return { workflowRun, jobs, pipelineState: 'success' };
  }
  return { workflowRun, jobs, pipelineState: 'running' };
}

function getJsonField(obj: unknown, dotPath: string): unknown {
  const parts = String(dotPath || '').split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const key of parts) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

export type HttpProbeResponse = {
  status: number;
  body: string;
  durationMs: number;
  error?: string;
};

export type HttpProbeFn = (spec: PostDeployCheckSpec) => Promise<HttpProbeResponse>;

export function runHttpProbe(spec: PostDeployCheckSpec): Promise<HttpProbeResponse> {
  const started = Date.now();
  return new Promise((resolve) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(spec.url);
    } catch (err) {
      resolve({
        status: 0,
        body: '',
        durationMs: Date.now() - started,
        error: `Invalid URL: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
    const isHttps = parsedUrl.protocol === 'https:';
    const lib = isHttps ? https : http;
    const port = parsedUrl.port ? Number(parsedUrl.port) : (isHttps ? 443 : 80);
    const timeoutMs = spec.timeoutMs && spec.timeoutMs > 0 ? spec.timeoutMs : 8000;
    const maxBytes = 256 * 1024;
    let settled = false;
    const done = (res: HttpProbeResponse) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const reqOpts: https.RequestOptions = {
      host: spec.connectHost || parsedUrl.hostname,
      port,
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      method: 'GET',
      headers: {
        Host: parsedUrl.hostname,
        'User-Agent': 'review-gate/0.3',
        Accept: 'application/json,text/html,*/*',
      },
      timeout: timeoutMs,
      ...(isHttps
        ? {
            servername: parsedUrl.hostname,
            rejectUnauthorized: !spec.connectHost,
          }
        : {}),
    };

    const req = lib.request(reqOpts, (res) => {
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer) => {
        if (total >= maxBytes) return;
        const remain = maxBytes - total;
        chunks.push(chunk.length > remain ? chunk.subarray(0, remain) : chunk);
        total += Math.min(chunk.length, remain);
      });
      res.on('end', () => {
        done({
          status: res.statusCode || 0,
          body: Buffer.concat(chunks).toString('utf8'),
          durationMs: Date.now() - started,
        });
      });
      res.on('error', (err) => {
        done({ status: res.statusCode || 0, body: '', durationMs: Date.now() - started, error: err.message });
      });
    });

    req.on('timeout', () => { req.destroy(new Error(`Timeout after ${timeoutMs}ms`)); });
    req.on('error', (err) => { done({ status: 0, body: '', durationMs: Date.now() - started, error: err.message }); });
    req.end();
  });
}

export async function evaluatePostDeployCheck(
  spec: PostDeployCheckSpec,
  fetchFn: HttpProbeFn = runHttpProbe,
): Promise<ReleaseVerifyResult> {
  const started = Date.now();
  const primary = await fetchFn(spec);
  if (primary.error) {
    return {
      id: spec.id,
      name: spec.name,
      url: spec.url,
      status: 'fail',
      httpStatus: primary.status || null,
      summary: `Request failed: ${primary.error}`,
      durationMs: primary.durationMs || (Date.now() - started),
    };
  }
  if (primary.status < 200 || primary.status >= 300) {
    return {
      id: spec.id,
      name: spec.name,
      url: spec.url,
      status: 'fail',
      httpStatus: primary.status,
      summary: `HTTP ${primary.status} (expected 2xx)`,
      durationMs: primary.durationMs || (Date.now() - started),
    };
  }
  const field = spec.expectJsonField ? String(spec.expectJsonField).trim() : '';
  if (!field) {
    return {
      id: spec.id,
      name: spec.name,
      url: spec.url,
      status: 'pass',
      httpStatus: primary.status,
      summary: `HTTP ${primary.status}`,
      durationMs: primary.durationMs || (Date.now() - started),
    };
  }
  let primaryJson: unknown;
  try {
    primaryJson = JSON.parse(primary.body);
  } catch {
    return {
      id: spec.id,
      name: spec.name,
      url: spec.url,
      status: 'fail',
      httpStatus: primary.status,
      summary: `HTTP ${primary.status}, invalid JSON; unable to read ${field}`,
      durationMs: primary.durationMs || (Date.now() - started),
    };
  }
  const actualVal = getJsonField(primaryJson, field);
  const actual = actualVal === undefined || actualVal === null ? '' : String(actualVal);
  if (!spec.compareWithUrl) {
    return {
      id: spec.id,
      name: spec.name,
      url: spec.url,
      status: 'pass',
      httpStatus: primary.status,
      summary: `HTTP ${primary.status}${actual ? ` · ${field}=${actual}` : ''}`,
      durationMs: primary.durationMs || (Date.now() - started),
    };
  }
  const baseline = await fetchFn({ ...spec, url: spec.compareWithUrl, connectHost: spec.compareConnectHost });
  if (baseline.error || baseline.status < 200 || baseline.status >= 300) {
    return {
      id: spec.id,
      name: spec.name,
      url: spec.url,
      status: 'warn',
      httpStatus: primary.status,
      summary: `HTTP ${primary.status} · ${field}=${actual} (baseline unreachable: ${baseline.error || `HTTP ${baseline.status}`})`,
      durationMs: Date.now() - started,
    };
  }
  let baseJson: unknown;
  try {
    baseJson = JSON.parse(baseline.body);
  } catch {
    return {
      id: spec.id,
      name: spec.name,
      url: spec.url,
      status: 'warn',
      httpStatus: primary.status,
      summary: `HTTP ${primary.status} · ${field}=${actual} (baseline returned invalid JSON)`,
      durationMs: Date.now() - started,
    };
  }
  const expectedVal = getJsonField(baseJson, field);
  const expected = expectedVal === undefined || expectedVal === null ? '' : String(expectedVal);
  if (actual !== expected) {
    return {
      id: spec.id,
      name: spec.name,
      url: spec.url,
      status: 'fail',
      httpStatus: primary.status,
      summary: `HTTP ${primary.status}, but ${field}=${actual || '<empty>'} drifted from baseline (${expected || '<empty>'})`,
      durationMs: Date.now() - started,
    };
  }
  return {
    id: spec.id,
    name: spec.name,
    url: spec.url,
    status: 'pass',
    httpStatus: primary.status,
    summary: `HTTP ${primary.status} · ${field}=${actual} (matches baseline)`,
    durationMs: Date.now() - started,
  };
}

export async function runPostDeployChecks(
  rule: ProductionRule,
  fetchFn: HttpProbeFn = runHttpProbe,
): Promise<ReleaseVerifyResult[]> {
  const specs = Array.isArray(rule.postDeployChecks) ? rule.postDeployChecks : [];
  if (!specs.length) return [];
  return Promise.all(specs.map((spec) => evaluatePostDeployCheck(spec, fetchFn)));
}

function buildDemoPreflightChecks(rule: ProductionRule): ReleaseCheckResult[] {
  const checks = rule.checks || [];
  if (rule.id === 'api-prod-cluster') {
    return checks.map((c) => {
      if (c.type === 'forgejo-issues' || c.type === 'git-issues') {
        return {
          id: c.id,
          name: c.name,
          type: c.type,
          status: 'fail',
          blocking: c.required !== false,
          summary: '1 open release-blocking issue and 1 QA verification issue pending.',
          details: [
            '#104 Rotate webhook HMAC key before prod rollout [pre-prod]',
            '#109 Verify idempotency replay window on staging [qa:verify]',
          ],
          durationMs: 142,
        };
      }
      if (c.type === 'sql-migrations') {
        return {
          id: c.id,
          name: c.name,
          type: c.type,
          status: 'warn',
          blocking: c.required !== false,
          summary: 'Found 1 non-blocking DDL warning across 2 SQL file(s).',
          details: ['V20261227_01__webhook_idx.sql:3 CREATE INDEX without CONCURRENTLY (may lock table)'],
          durationMs: 38,
        };
      }
      return {
        id: c.id,
        name: c.name,
        type: c.type,
        status: 'pass',
        blocking: c.required !== false,
        summary: 'Demo check passed.',
        details: [],
        durationMs: 65,
      };
    });
  }

  return checks.map((c) => ({
    id: c.id,
    name: c.name,
    type: c.type,
    status: 'pass',
    blocking: c.required !== false,
    summary: c.type === 'http-artifact'
      ? 'Manifest and static site health check passed (200 OK).'
      : 'No open release blockers found.',
    details: [],
    durationMs: 74,
  }));
}

export async function runReleasePreflight(
  cfg: ReviewGateConfig,
  policy: ReleaseGatePolicyFile,
  req: { ruleId: string; ref?: string; prNumber?: number | null; headSha?: string; evaluatedBy?: string },
  opts: { demoMode?: boolean; onProgress?: (progress: LivePreflightProgress) => void } = {},
): Promise<ReleasePreflightReport> {
  const rule = policy.productionRules.find((r) => r.id === req.ruleId);
  if (!rule) {
    throw new ReleaseGateError(404, `Production rule not found: ${req.ruleId}`);
  }
  const ref = (req.ref || rule.branch || rule.tagPattern || 'main').trim();
  const checkDefs = rule.checks || [];
  const progress: LivePreflightProgress = {
    ruleId: rule.id,
    ruleName: rule.name || rule.id,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    totalProbes: checkDefs.length,
    completedProbes: 0,
    currentProbe: '',
    steps: checkDefs.map((c) => ({ id: c.id, name: c.name, status: 'pending', summary: 'Pending', durationMs: 0 })),
  };
  const emitProgress = () => {
    progress.updatedAt = new Date().toISOString();
    activePreflights.set(rule.id, progress);
    opts.onProgress?.({ ...progress, steps: progress.steps.map((s) => ({ ...s })) });
  };
  emitProgress();

  let checks: ReleaseCheckResult[] = [];
  try {
    if (opts.demoMode) {
      checks = buildDemoPreflightChecks(rule);
      for (let i = 0; i < checks.length; i += 1) {
        if (progress.steps[i]) {
          progress.steps[i].status = checks[i].status === 'pass' ? 'pass' : (checks[i].status === 'warn' ? 'warn' : (checks[i].status === 'fail' ? 'fail' : 'skipped'));
          progress.steps[i].summary = checks[i].summary;
          progress.steps[i].durationMs = checks[i].durationMs;
        }
      }
      progress.completedProbes = checks.length;
    } else {
      for (let i = 0; i < checkDefs.length; i += 1) {
        const def = checkDefs[i];
        progress.currentProbe = def.id;
        progress.steps[i].status = 'running';
        progress.steps[i].summary = 'Running…';
        emitProgress();
        const res = await runReleaseCheck(cfg, rule, def, {
          ref,
          prNumber: req.prNumber ?? null,
          headSha: req.headSha || '',
        });
        checks.push(res);
        progress.steps[i].status = res.status === 'pass' ? 'pass' : (res.status === 'warn' ? 'warn' : (res.status === 'fail' ? 'fail' : 'skipped'));
        progress.steps[i].summary = res.summary;
        progress.steps[i].durationMs = res.durationMs;
        progress.completedProbes = i + 1;
        emitProgress();
      }
    }
  } finally {
    activePreflights.delete(rule.id);
    opts.onProgress?.({
      ...progress,
      currentProbe: '',
      updatedAt: new Date().toISOString(),
      steps: progress.steps.map((s) => ({ ...s })),
    });
  }
  const agg = aggregateReleaseDecision(checks);
  const report: ReleasePreflightReport = {
    preflightId: `pf-${Date.now()}-${rule.id}`,
    ruleId: rule.id,
    ruleName: rule.name || rule.id,
    repo: rule.repo,
    ref,
    prNumber: req.prNumber ?? null,
    headSha: req.headSha || '',
    target: rule.target,
    effect: rule.effect || `Deploying to ${rule.target}`,
    decision: agg.decision,
    blockers: agg.blockers,
    warnings: agg.warnings,
    checks,
    evaluatedAt: new Date().toISOString(),
    evaluatedBy: req.evaluatedBy?.trim() || 'dashboard',
  };
  saveReleasePreflight(cfg.releasePreflightsPath, report);
  return report;
}

function timingSafeTokenMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function approveAndExecuteRelease(
  cfg: ReviewGateConfig,
  policy: ReleaseGatePolicyFile,
  input: {
    ruleId: string;
    prNumber?: number | null;
    ref?: string;
    headSha?: string;
    action: ReleaseApprovalAction;
    actor: string;
    reason: string;
    confirmTarget?: string;
    approvalToken?: string;
    overrideNoGo?: boolean;
    dryRun?: boolean;
  },
  opts: { demoMode?: boolean; onRunUpdate?: (run: ReleaseRunRecord) => void } = {},
): Promise<ReleaseApprovalRecord> {
  const rule = policy.productionRules.find((r) => r.id === input.ruleId);
  if (!rule) {
    throw new ReleaseGateError(404, `Production rule not found: ${input.ruleId}`);
  }
  const actor = String(input.actor || '').trim();
  const reason = String(input.reason || '').trim();
  if (!actor) throw new ReleaseGateError(400, 'Approver (actor) is required.');
  if (reason.length < 4) throw new ReleaseGateError(400, 'Approval reason must be at least 4 characters.');

  if (cfg.releaseApprovalToken) {
    const provided = String(input.approvalToken || '');
    if (!provided || !timingSafeTokenMatch(cfg.releaseApprovalToken, provided)) {
      throw new ReleaseGateError(403, 'Invalid release approval token.');
    }
  }

  const latest = readReleasePreflights(cfg.releasePreflightsPath)[rule.id];
  const decisionAtApproval: ReleaseDecision = latest?.decision || 'CONDITIONAL_GO';

  if (input.action !== 'reject') {
    if (rule.requireConfirmPhrase !== false && String(input.confirmTarget || '').trim() !== rule.target) {
      throw new ReleaseGateError(400, `Confirmation phrase mismatch. Type "${rule.target}" exactly to confirm.`);
    }
    if (decisionAtApproval === 'NO_GO') {
      if (!input.overrideNoGo) {
        throw new ReleaseGateError(409, 'Release gate is NO_GO. Resolve blocking checks or explicitly enable overrideNoGo with a detailed reason (>=10 chars).');
      }
      if (reason.length < 10) {
        throw new ReleaseGateError(400, 'Overriding a NO_GO decision requires a reason of at least 10 characters.');
      }
    }
  }

  const dryRun = Boolean(input.dryRun || opts.demoMode);
  const nowIso = new Date().toISOString();
  const approvalId = `rel-${Date.now()}-${rule.id}`;
  const actionType = rule.actionType || 'merge_pr';
  const prNumber = input.prNumber ?? latest?.prNumber ?? null;
  const ref = input.ref || latest?.ref || rule.branch || '';
  const headSha = input.headSha || latest?.headSha || '';
  let mergeCommitSha = '';

  let executionStatus: ReleaseApprovalRecord['executionStatus'] = 'recorded';
  let executionDetail = '';

  if (input.action === 'reject') {
    executionStatus = 'rejected';
    executionDetail = `Rejected by ${actor}; no external action executed.`;
  } else if (input.action === 'approve_ack' || actionType === 'manual_ack') {
    executionStatus = dryRun ? 'dry_run' : 'recorded';
    executionDetail = dryRun
      ? `[dry-run] Acknowledged release for ${rule.target}.`
      : `Release acknowledgement recorded for ${rule.target}.`;
  } else if (dryRun) {
    executionStatus = 'dry_run';
    executionDetail = `[dry-run] Would execute ${actionType} for ${rule.repo}${prNumber ? `#${prNumber}` : ` (${ref || 'main'})`} -> ${rule.target}.`;
  } else {
    try {
      const norm = normalizeRepo(rule.repo, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
      const isGitLab = cfg.gitProvider === 'gitlab' || norm.provider === 'gitlab';
      const isGitHub = cfg.gitProvider === 'github' || norm.provider === 'github';
      if (actionType === 'merge_pr') {
        if (!prNumber || prNumber <= 0) {
          throw new ReleaseGateError(400, 'prNumber is required for merge_pr action.');
        }
        if (isGitLab) {
          const merged = await mergeGitLabMr(cfg, norm.fullRepo, prNumber, rule.mergeMethod || 'squash');
          mergeCommitSha = merged.mergeCommitSha || headSha;
        } else if (isGitHub) {
          const merged = await mergeGitHubPr(cfg, norm.fullRepo, prNumber, rule.mergeMethod || 'squash');
          mergeCommitSha = merged.mergeCommitSha || headSha;
        } else {
          const { owner, repo } = splitRepo(norm.fullRepo);
          await forgejoApi(
            cfg,
            `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/merge`,
            {
              method: 'POST',
              body: {
                Do: rule.mergeMethod || 'squash',
                delete_branch_after_merge: true,
              },
            },
          );
          try {
            const mergedPr = await forgejoApi(
              cfg,
              `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}`,
            ) as Record<string, unknown> | null;
            mergeCommitSha = String(mergedPr?.merge_commit_sha || '').trim() || headSha;
          } catch {
            mergeCommitSha = headSha;
          }
        }
        executionStatus = 'executed';
        executionDetail = `Merged ${norm.fullRepo}${isGitLab ? '!' : '#'}${prNumber}${mergeCommitSha ? ` (${mergeCommitSha.slice(0, 8)})` : ''} via ${rule.mergeMethod || 'squash'} -> ${rule.target}.`;
      } else if (actionType === 'workflow_dispatch') {
        const dispatchRef = (ref || 'main').trim();
        if (isGitLab) {
          const pl = await dispatchGitLabPipeline(cfg, norm.fullRepo, dispatchRef);
          executionStatus = 'executed';
          executionDetail = `Triggered GitLab pipeline${pl.id ? ` #${pl.id}` : ''} on ${norm.fullRepo}@${dispatchRef} -> ${rule.target}.`;
        } else if (isGitHub) {
          if (!rule.workflowId) {
            throw new ReleaseGateError(400, `workflowId is missing on rule ${rule.id}.`);
          }
          await dispatchGitHubWorkflow(cfg, norm.fullRepo, rule.workflowId, dispatchRef);
          executionStatus = 'executed';
          executionDetail = `Dispatched GitHub workflow ${rule.workflowId} on ${norm.fullRepo}@${dispatchRef} -> ${rule.target}.`;
        } else {
          if (!rule.workflowId) {
            throw new ReleaseGateError(400, `workflowId is missing on rule ${rule.id}.`);
          }
          const { owner, repo } = splitRepo(norm.fullRepo);
          try {
            await forgejoApi(
              cfg,
              `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(rule.workflowId)}/dispatches`,
              {
                method: 'POST',
                body: { ref: dispatchRef },
              },
            );
          } catch (dispatchErr) {
            if (dispatchErr instanceof HttpStatusError && (dispatchErr.status === 404 || dispatchErr.status === 405)) {
              throw new ReleaseGateError(
                dispatchErr.status,
                `workflow_dispatch API requires Forgejo or Gitea >= 1.23 (${dispatchErr.message})`,
              );
            }
            throw dispatchErr;
          }
          executionStatus = 'executed';
          executionDetail = `Dispatched ${rule.workflowId} on ${norm.fullRepo}@${dispatchRef} -> ${rule.target}.`;
        }
      }
    } catch (err) {
      executionStatus = 'failed';
      executionDetail = err instanceof Error ? err.message : String(err);
      const failedAt = new Date().toISOString();
      const failedRecord: ReleaseApprovalRecord = {
        approvalId,
        preflightId: latest?.preflightId,
        ruleId: rule.id,
        repo: rule.repo,
        prNumber,
        ref,
        headSha,
        target: rule.target,
        effect: rule.effect || '',
        action: input.action,
        decisionAtApproval,
        overrideNoGo: Boolean(input.overrideNoGo),
        actor,
        reason,
        dryRun: false,
        executionStatus,
        executionDetail,
        recordedAt: failedAt,
      };
      appendReleaseAudit(failedRecord, cfg.releaseAuditPath);
      const failedRun: ReleaseRunRecord = {
        runId: approvalId,
        approvalId,
        preflightId: latest?.preflightId,
        ruleId: rule.id,
        ruleName: rule.name || rule.id,
        repo: rule.repo,
        prNumber,
        ref,
        headSha,
        mergeCommitSha: '',
        target: rule.target,
        action: input.action,
        actor,
        reason,
        dryRun: false,
        decisionAtApproval,
        overrideNoGo: Boolean(input.overrideNoGo),
        closedStatus: 'merge_failed',
        currentStage: 'merge',
        stages: makeBaseStages(latest),
        workflowRun: null,
        jobs: [],
        verifyResults: [],
        events: [],
        startedAt: nowIso,
        updatedAt: failedAt,
        finishedAt: failedAt,
      };
      setStage(failedRun, 'approval', { status: 'pass', summary: `Approved by ${actor}`, finishedAt: nowIso });
      setStage(failedRun, 'merge', { status: 'fail', summary: executionDetail, startedAt: nowIso, finishedAt: failedAt });
      setStage(failedRun, 'pipeline', { status: 'skipped', summary: 'Skipped after trigger failure' });
      setStage(failedRun, 'verify', { status: 'skipped', summary: 'Skipped after trigger failure' });
      setStage(failedRun, 'closed', { status: 'fail', summary: 'Execution failed', finishedAt: failedAt });
      appendRunEvent(failedRun, 'merge', 'error', executionDetail, failedAt);
      saveReleaseRun(cfg.releaseRunsPath, failedRun);
      opts.onRunUpdate?.(failedRun);
      throw new ReleaseGateError(err instanceof ReleaseGateError ? err.status : 502, executionDetail);
    }
  }

  const finishedAt = new Date().toISOString();
  const record: ReleaseApprovalRecord = {
    approvalId,
    preflightId: latest?.preflightId,
    ruleId: rule.id,
    repo: rule.repo,
    prNumber,
    ref,
    headSha,
    ...(mergeCommitSha ? { mergeCommitSha } : {}),
    target: rule.target,
    effect: rule.effect || '',
    action: input.action,
    decisionAtApproval,
    overrideNoGo: Boolean(input.overrideNoGo),
    actor,
    reason,
    dryRun,
    executionStatus,
    executionDetail,
    recordedAt: finishedAt,
  };
  appendReleaseAudit(record, cfg.releaseAuditPath);

  const isExecuted = executionStatus === 'executed';
  const closedStatus: ReleaseClosedStatus = isExecuted
    ? 'running'
    : (executionStatus === 'rejected' ? 'rejected' : (executionStatus === 'dry_run' ? 'dry_run' : 'recorded'));

  const run: ReleaseRunRecord = {
    runId: approvalId,
    approvalId,
    preflightId: latest?.preflightId,
    ruleId: rule.id,
    ruleName: rule.name || rule.id,
    repo: rule.repo,
    prNumber,
    ref,
    headSha,
    mergeCommitSha,
    target: rule.target,
    action: input.action,
    actor,
    reason,
    dryRun,
    decisionAtApproval,
    overrideNoGo: Boolean(input.overrideNoGo),
    closedStatus,
    currentStage: isExecuted ? 'pipeline' : 'closed',
    stages: makeBaseStages(latest),
    workflowRun: null,
    jobs: [],
    verifyResults: [],
    events: [],
    startedAt: nowIso,
    updatedAt: finishedAt,
    finishedAt: isExecuted ? '' : finishedAt,
  };
  if (isExecuted) {
    const providerLabel = cfg.gitProvider === 'github'
      ? 'GitHub Actions'
      : cfg.gitProvider === 'gitlab'
        ? 'GitLab CI'
        : 'Forgejo Actions';
    setStage(run, 'approval', { status: 'pass', summary: `Approved by ${actor}`, finishedAt: nowIso });
    setStage(run, 'merge', { status: 'pass', summary: executionDetail, startedAt: nowIso, finishedAt });
    setStage(run, 'pipeline', { status: 'running', summary: 'Waiting for CI/CD pipeline trigger…', startedAt: finishedAt });
    appendRunEvent(run, 'approval', 'success', `${actor}: ${reason}`, nowIso);
    appendRunEvent(run, 'merge', 'success', executionDetail, finishedAt);
    appendRunEvent(run, 'pipeline', 'info', `Polling ${providerLabel} workflow run…`, finishedAt);
  } else if (closedStatus === 'rejected') {
    setStage(run, 'approval', { status: 'fail', summary: `Rejected by ${actor}`, finishedAt });
    setStage(run, 'merge', { status: 'skipped', summary: 'Skipped (rejected)' });
    setStage(run, 'pipeline', { status: 'skipped', summary: 'Skipped (rejected)' });
    setStage(run, 'verify', { status: 'skipped', summary: 'Skipped (rejected)' });
    setStage(run, 'closed', { status: 'warn', summary: 'Rejected and audited', finishedAt });
    appendRunEvent(run, 'closed', 'warn', executionDetail, finishedAt);
  } else if (closedStatus === 'dry_run') {
    setStage(run, 'approval', { status: 'pass', summary: `Dry-run by ${actor}`, finishedAt });
    setStage(run, 'merge', { status: 'skipped', summary: 'Dry-run (no external call)' });
    setStage(run, 'pipeline', { status: 'skipped', summary: 'Dry-run (no workflow triggered)' });
    setStage(run, 'verify', { status: 'skipped', summary: 'Dry-run (no live probe)' });
    setStage(run, 'closed', { status: 'pass', summary: 'Dry-run recorded to audit ledger', finishedAt });
    appendRunEvent(run, 'closed', 'info', executionDetail, finishedAt);
  } else {
    setStage(run, 'approval', { status: 'pass', summary: `Acknowledged by ${actor}`, finishedAt });
    setStage(run, 'merge', { status: 'skipped', summary: 'Manual acknowledgement mode' });
    setStage(run, 'pipeline', { status: 'skipped', summary: 'No automated PR merge bound' });
    setStage(run, 'verify', { status: 'skipped', summary: 'Verify manually after rollout' });
    setStage(run, 'closed', { status: 'pass', summary: 'Recorded to immutable audit ledger', finishedAt });
    appendRunEvent(run, 'closed', 'success', executionDetail, finishedAt);
  }
  saveReleaseRun(cfg.releaseRunsPath, run);
  opts.onRunUpdate?.(run);
  return record;
}

export type ReleaseTrackerOptions = {
  demoMode?: boolean;
  onRunUpdate?: (run: ReleaseRunRecord) => void;
  fetchProbeFn?: HttpProbeFn;
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (typeof t.unref === 'function') t.unref();
  });
}

async function finalizeRunWithVerification(
  cfg: ReviewGateConfig,
  run: ReleaseRunRecord,
  rule: ProductionRule | undefined,
  opts: ReleaseTrackerOptions,
  pipelineWarnMessage?: string,
  appendClosure = true,
): Promise<ReleaseRunRecord> {
  const checks = rule?.postDeployChecks || [];
  if (pipelineWarnMessage) {
    setStage(run, 'pipeline', { status: 'warn', summary: pipelineWarnMessage, finishedAt: new Date().toISOString() });
    appendRunEvent(run, 'pipeline', 'warn', pipelineWarnMessage);
  }
  run.currentStage = 'verify';
  setStage(run, 'verify', {
    status: 'running',
    summary: checks.length ? `Running ${checks.length} live verification probe(s)…` : 'No post-deploy probes configured',
    startedAt: new Date().toISOString(),
  });
  saveReleaseRun(cfg.releaseRunsPath, run);
  opts.onRunUpdate?.(run);

  let results: ReleaseVerifyResult[] = [];
  if (rule && checks.length > 0) {
    results = await runPostDeployChecks(rule, opts.fetchProbeFn);
    run.verifyResults = results;
    for (const vr of results) {
      appendRunEvent(run, 'verify', vr.status === 'pass' ? 'success' : (vr.status === 'warn' ? 'warn' : 'error'), `${vr.name}: ${vr.summary}`);
    }
  } else {
    run.verifyResults = [];
  }

  const finishedAt = new Date().toISOString();
  const hasFail = results.some((r) => r.status === 'fail');
  const hasWarn = results.some((r) => r.status === 'warn');
  if (!checks.length) {
    setStage(run, 'verify', { status: 'skipped', summary: 'No post-deploy probes configured', finishedAt });
    setStage(run, 'closed', {
      status: pipelineWarnMessage ? 'warn' : 'pass',
      summary: pipelineWarnMessage ? 'No pipeline detected; verify manually' : 'Pipeline completed and closed',
      finishedAt,
    });
    run.closedStatus = pipelineWarnMessage ? 'verify_warn' : 'verified';
  } else if (hasFail) {
    setStage(run, 'verify', { status: 'fail', summary: `${results.filter((r) => r.status === 'fail').length} probe(s) failed`, finishedAt });
    setStage(run, 'closed', { status: 'warn', summary: 'Pipeline passed, but live verification detected drift/failure', finishedAt });
    run.closedStatus = 'verify_warn';
  } else if (hasWarn) {
    setStage(run, 'verify', { status: 'warn', summary: 'Verification returned warnings', finishedAt });
    setStage(run, 'closed', { status: 'warn', summary: 'Closed with verification warnings', finishedAt });
    run.closedStatus = 'verify_warn';
  } else {
    setStage(run, 'verify', { status: 'pass', summary: `${results.length}/${results.length} probe(s) passed`, finishedAt });
    setStage(run, 'closed', { status: 'pass', summary: 'Deployed and verified end-to-end', finishedAt });
    run.closedStatus = 'verified';
  }
  run.currentStage = 'closed';
  run.finishedAt = finishedAt;
  run.updatedAt = finishedAt;
  saveReleaseRun(cfg.releaseRunsPath, run);
  if (appendClosure) appendReleaseClosureAudit(run, cfg.releaseAuditPath);
  opts.onRunUpdate?.(run);
  return run;
}

async function syncReleaseRunOnce(
  cfg: ReviewGateConfig,
  run: ReleaseRunRecord,
  rule: ProductionRule | undefined,
  opts: ReleaseTrackerOptions,
): Promise<{ run: ReleaseRunRecord; pipelineState: 'waiting' | 'running' | 'success' | 'failed' }> {
  const norm = normalizeRepo(run.repo, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
  const targetSha = run.mergeCommitSha || run.headSha;
  if (!targetSha) return { run, pipelineState: 'waiting' };

  let matched: {
    workflowRun: ReleaseWorkflowRunInfo | null;
    jobs: ReleasePipelineJob[];
    pipelineState: 'waiting' | 'running' | 'success' | 'failed';
  };
  if (cfg.gitProvider === 'gitlab' || norm.provider === 'gitlab') {
    matched = await fetchGitLabPipelineStatus(cfg, norm.fullRepo, {
      commitSha: targetSha,
      sinceMs: parseMs(run.startedAt),
    });
  } else if (cfg.gitProvider === 'github' || norm.provider === 'github') {
    matched = await fetchGitHubPipelineStatus(cfg, norm.fullRepo, {
      commitSha: targetSha,
      deployWorkflows: rule?.deployWorkflows,
      sinceMs: parseMs(run.startedAt),
    });
  } else {
    const { owner, repo } = splitRepo(norm.fullRepo);
    const [runsRes, tasksRes] = await Promise.allSettled([
      forgejoApi(cfg, `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?limit=15`),
      forgejoApi(cfg, `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/tasks?limit=30`),
    ]);
    let runsPayload: unknown = { workflow_runs: [] };
    if (runsRes.status === 'fulfilled') {
      runsPayload = runsRes.value;
    } else if (!(runsRes.reason instanceof HttpStatusError && runsRes.reason.status === 404)) {
      throw runsRes.reason;
    }
    let tasksPayload: unknown = { workflow_runs: [] };
    if (tasksRes.status === 'fulfilled') {
      tasksPayload = tasksRes.value;
    } else if (!(tasksRes.reason instanceof HttpStatusError && tasksRes.reason.status === 404)) {
      throw tasksRes.reason;
    }
    matched = matchForgejoPipeline(runsPayload, tasksPayload, {
      commitSha: targetSha,
      deployWorkflows: rule?.deployWorkflows,
      branch: run.ref,
      sinceMs: parseMs(run.startedAt),
    });
  }
  // Record step transitions for jobs carrying step snapshots (e.g. GitHub Actions).
  const prevStepState = new Map<string, string>();
  for (const prevJob of run.jobs || []) {
    for (const st of prevJob.steps || []) {
      prevStepState.set(`${prevJob.id}:${st.number}`, `${st.status}:${st.conclusion}`);
    }
  }
  for (const nextJob of matched.jobs || []) {
    for (const st of nextJob.steps || []) {
      const key = `${nextJob.id}:${st.number}`;
      const sig = `${st.status}:${st.conclusion}`;
      if (prevStepState.get(key) === sig) continue;
      if (st.status === 'in_progress') {
        appendRunEvent(run, 'pipeline', 'info', `[${nextJob.name}] Running step ${st.number}: ${st.name}`);
      } else if (st.status === 'completed' && st.conclusion && st.conclusion !== 'skipped') {
        const lvl = st.conclusion === 'success' ? 'success' : 'error';
        appendRunEvent(run, 'pipeline', lvl, `[${nextJob.name}] Step ${st.number} ${st.name} (${st.conclusion})`);
      }
    }
  }
  if (matched.workflowRun) run.workflowRun = matched.workflowRun;
  if (matched.jobs.length > 0 || run.jobs.length === 0) run.jobs = matched.jobs;
  if (matched.pipelineState === 'running') {
    setStage(run, 'pipeline', { status: 'running', summary: `Run #${run.workflowRun?.runNumber || '-'} running` });
  } else if (matched.pipelineState === 'success') {
    setStage(run, 'pipeline', { status: 'pass', summary: `Run #${run.workflowRun?.runNumber || '-'} passed (${run.jobs.length} jobs)` });
  } else if (matched.pipelineState === 'failed') {
    setStage(run, 'pipeline', { status: 'fail', summary: `Run #${run.workflowRun?.runNumber || '-'} failed` });
  }
  run.updatedAt = new Date().toISOString();
  saveReleaseRun(cfg.releaseRunsPath, run);
  opts.onRunUpdate?.(run);
  return { run, pipelineState: matched.pipelineState };
}

export function startReleaseRunTracker(
  cfg: ReviewGateConfig,
  policy: ReleaseGatePolicyFile,
  approvalId: string,
  opts: ReleaseTrackerOptions = {},
): void {
  if (opts.demoMode || !approvalId || activeTrackers.has(approvalId)) return;
  activeTrackers.add(approvalId);
  (async () => {
    const startMs = Date.now();
    try {
      while (Date.now() - startMs < 15 * 60_000) {
        const current = readReleaseRuns(cfg.releaseRunsPath).find((r) => r.approvalId === approvalId);
        if (!current || current.closedStatus !== 'running') return;
        const rule = policy.productionRules.find((r) => r.id === current.ruleId);
        const res = await syncReleaseRunOnce(cfg, current, rule, opts);
        if (res.pipelineState === 'failed') {
          await appendFailedGitHubLogEvent(cfg, current);
          const finishedAt = new Date().toISOString();
          setStage(current, 'verify', { status: 'skipped', summary: 'Skipped after pipeline failure', finishedAt });
          setStage(current, 'closed', { status: 'fail', summary: 'Pipeline failed', finishedAt });
          current.closedStatus = 'deploy_failed';
          current.currentStage = 'closed';
          current.finishedAt = finishedAt;
          current.updatedAt = finishedAt;
          appendRunEvent(current, 'closed', 'error', 'Deployment pipeline failed.', finishedAt);
          saveReleaseRun(cfg.releaseRunsPath, current);
          appendReleaseClosureAudit(current, cfg.releaseAuditPath);
          opts.onRunUpdate?.(current);
          return;
        }
        if (res.pipelineState === 'success') {
          await finalizeRunWithVerification(cfg, current, rule, opts);
          return;
        }
        if (res.pipelineState === 'waiting' && Date.now() - startMs >= 60_000) {
          await finalizeRunWithVerification(cfg, current, rule, opts, 'No CI/CD workflow triggered within 60s');
          return;
        }
        await delay(Date.now() - startMs < 120_000 ? 3000 : 5000);
      }
    } catch {
      // Tracker errors are non-fatal
    } finally {
      activeTrackers.delete(approvalId);
    }
  })().catch(() => { activeTrackers.delete(approvalId); });
}

export async function syncReleaseRunByApprovalId(
  cfg: ReviewGateConfig,
  policy: ReleaseGatePolicyFile,
  approvalId: string,
  opts: ReleaseTrackerOptions = {},
): Promise<ReleaseRunRecord> {
  const run = readReleaseRuns(cfg.releaseRunsPath).find((r) => r.approvalId === approvalId);
  if (!run) {
    throw new ReleaseGateError(404, `Release run not found: ${approvalId}`);
  }
  if (opts.demoMode || run.action !== 'approve_and_execute' || run.dryRun || run.closedStatus === 'merge_failed' || run.closedStatus === 'rejected') {
    return run;
  }
  const rule = policy.productionRules.find((r) => r.id === run.ruleId);
  const prevClosed = run.closedStatus;
  const res = await syncReleaseRunOnce(cfg, run, rule, opts);
  if (res.pipelineState === 'failed') {
    await appendFailedGitHubLogEvent(cfg, run);
    const finishedAt = new Date().toISOString();
    setStage(run, 'verify', { status: 'skipped', summary: 'Skipped after pipeline failure', finishedAt });
    setStage(run, 'closed', { status: 'fail', summary: 'Pipeline failed', finishedAt });
    run.closedStatus = 'deploy_failed';
    run.currentStage = 'closed';
    run.finishedAt = finishedAt;
    run.updatedAt = finishedAt;
    saveReleaseRun(cfg.releaseRunsPath, run);
    if (prevClosed === 'running' || prevClosed !== run.closedStatus) appendReleaseClosureAudit(run, cfg.releaseAuditPath);
    opts.onRunUpdate?.(run);
    return run;
  }
  if (res.pipelineState === 'success') {
    return finalizeRunWithVerification(cfg, run, rule, opts, undefined, prevClosed === 'running');
  }
  startReleaseRunTracker(cfg, policy, approvalId, opts);
  return run;
}

async function appendFailedGitHubLogEvent(cfg: ReviewGateConfig, run: ReleaseRunRecord): Promise<void> {
  try {
    const norm = normalizeRepo(run.repo, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
    if (cfg.gitProvider !== 'github' && norm.provider !== 'github') return;
    const failedJob = (run.jobs || []).find((j) => FAIL_JOB_STATUSES.has(String(j.status || '').toLowerCase()));
    if (!failedJob) return;
    const logRes = await fetchGitHubJobLog(cfg, norm.fullRepo, failedJob.id, {
      jobName: failedJob.name,
      htmlUrl: failedJob.url,
      status: failedJob.status,
      maxLines: 200,
    });
    if (logRes.available && logRes.errorLines.length > 0) {
      const lines = logRes.excerpt.split(/\r?\n/);
      const firstErr = (lines[logRes.errorLines[0] - 1] || '').trim().slice(0, 220);
      if (firstErr) {
        appendRunEvent(run, 'pipeline', 'error', `[${failedJob.name}] ${firstErr}`);
      }
    }
  } catch {
    // Best-effort log summary on pipeline failure
  }
}

export async function getReleaseJobLog(
  cfg: ReviewGateConfig,
  approvalId: string,
  jobId: number,
  opts: { demoMode?: boolean } = {},
): Promise<ReleaseJobLogResult> {
  const run = readReleaseRuns(cfg.releaseRunsPath).find((r) => r.approvalId === approvalId);
  if (!run) {
    throw new ReleaseGateError(404, `Release run not found: ${approvalId}`);
  }
  const job = (run.jobs || []).find((j) => j.id === jobId);
  if (!job) {
    throw new ReleaseGateError(404, `Job ${jobId} not found in release run ${approvalId}`);
  }
  const fetchedAt = new Date().toISOString();
  if (opts.demoMode) {
    const isFail = FAIL_JOB_STATUSES.has(String(job.status || '').toLowerCase());
    const excerpt = isFail
      ? [
          `##[group]Run ${job.name}`,
          '2026-12-31T08:12:01.000Z Checking out repository...',
          '2026-12-31T08:12:04.120Z Deploying container image v1.4.0 to prod-api-cluster',
          '##[warning]Rolling update health check took longer than 10s',
          '##[error]Readiness probe failed on pod api-gateway-7d8f9c: HTTP 503',
          '2026-12-31T08:12:19.450Z Process completed with exit code 1.',
          '##[endgroup]',
        ].join('\n')
      : [
          `##[group]Run ${job.name}`,
          `2026-12-31T08:10:01.000Z Starting job ${job.name} (run #${job.runNumber})`,
          `2026-12-31T08:10:03.220Z Target environment: ${run.target}`,
          `2026-12-31T08:10:09.840Z Verifying deployment checksum for ${run.mergeCommitSha.slice(0, 8)}`,
          `2026-12-31T08:10:12.100Z Completed ${job.name} cleanly (exit code 0).`,
          '##[endgroup]',
        ].join('\n');
    const lines = excerpt.split('\n');
    const errorLines = lines
      .map((l, idx) => (/##\[error\]|\bERROR\b|FAILED/.test(l) ? idx + 1 : 0))
      .filter((n) => n > 0);
    return {
      jobId: job.id,
      jobName: job.name,
      provider: cfg.gitProvider === 'github' ? 'github' : cfg.gitProvider,
      status: job.status,
      available: true,
      truncated: false,
      totalLines: lines.length,
      errorLines,
      excerpt,
      htmlUrl: job.url || '',
      fetchedAt,
      note: 'Demo log preview.',
    };
  }

  const norm = normalizeRepo(run.repo, cfg.gitOrg || cfg.forgejoOrg, cfg.gitProvider);
  if (cfg.gitProvider === 'github' || norm.provider === 'github') {
    const cachedPath = path.join(cfg.logsDir, `gh-job-${job.id}.log`);
    try {
      return await fetchGitHubJobLog(cfg, norm.fullRepo, job.id, {
        jobName: job.name,
        htmlUrl: job.url,
        status: job.status,
      });
    } catch (err) {
      if (fs.existsSync(cachedPath)) {
        const cached = fs.readFileSync(cachedPath, 'utf8').replace(/\n$/, '');
        const lines = cached.split(/\r?\n/);
        const errorLines = lines
          .map((l, idx) => (/##\[error\]|\bERROR\b|FAILED/.test(l) ? idx + 1 : 0))
          .filter((n) => n > 0);
        return {
          jobId: job.id,
          jobName: job.name,
          provider: 'github',
          status: job.status,
          available: true,
          truncated: false,
          totalLines: lines.length,
          errorLines,
          excerpt: cached,
          htmlUrl: job.url || '',
          fetchedAt,
          note: `Served from local cache (${err instanceof Error ? err.message : String(err)}).`,
        };
      }
      throw err;
    }
  }

  return {
    jobId: job.id,
    jobName: job.name,
    provider: norm.provider === 'gitlab' ? 'gitlab' : cfg.gitProvider,
    status: job.status,
    available: false,
    truncated: false,
    totalLines: 0,
    errorLines: [],
    excerpt: '',
    htmlUrl: job.url || '',
    fetchedAt,
    note: 'Inline job log viewer is supported for GitHub Actions; use the external job link for this provider.',
  };
}

export function buildReleaseGateSnapshot(
  cfg: ReviewGateConfig,
  policy: ReleaseGatePolicyFile,
): ReleaseGateSnapshot {
  const latestPreflights = readReleasePreflights(cfg.releasePreflightsPath);
  const runs = readReleaseRuns(cfg.releaseRunsPath).slice(0, 30);
  const runsByApproval = new Map(runs.map((r) => [r.approvalId, r]));
  const recentApprovals = readReleaseAudit(50, cfg.releaseAuditPath).map((a) => {
    const matched = runsByApproval.get(a.approvalId);
    if (!matched) return a;
    return {
      ...a,
      closedStatus: matched.closedStatus,
      workflowRunUrl: matched.workflowRun?.htmlUrl || a.workflowRunUrl,
    };
  });
  let go = 0;
  let conditionalGo = 0;
  let noGo = 0;
  for (const rule of policy.productionRules) {
    const pf = latestPreflights[rule.id];
    if (!pf) continue;
    if (pf.decision === 'GO') go += 1;
    else if (pf.decision === 'CONDITIONAL_GO') conditionalGo += 1;
    else if (pf.decision === 'NO_GO') noGo += 1;
  }
  let activeRuns = 0;
  let verified = 0;
  let verifyWarn = 0;
  let deployFailed = 0;
  for (const r of runs) {
    if (r.closedStatus === 'running') activeRuns += 1;
    else if (r.closedStatus === 'verified') verified += 1;
    else if (r.closedStatus === 'verify_warn') verifyWarn += 1;
    else if (r.closedStatus === 'deploy_failed') deployFailed += 1;
  }
  return {
    enabled: policy.productionRules.length > 0,
    policyPath: cfg.releasePolicyPath,
    approvalTokenRequired: Boolean(cfg.releaseApprovalToken),
    rules: policy.productionRules,
    latestPreflights,
    recentApprovals,
    runs,
    activePreflights: getActivePreflights(),
    summary: {
      rulesCount: policy.productionRules.length,
      go,
      conditionalGo,
      noGo,
      totalApprovals: recentApprovals.length,
      activeRuns,
      verified,
      verifyWarn,
      deployFailed,
    },
  };
}
