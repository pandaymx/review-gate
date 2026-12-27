import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { forgejoApi, normalizeRepo, splitRepo } from './forgejo.ts';
import type {
  OpenPrItem,
  ProductionImpactBadge,
  ProductionRule,
  ReleaseApprovalAction,
  ReleaseApprovalRecord,
  ReleaseCheckConfig,
  ReleaseCheckResult,
  ReleaseCheckStatus,
  ReleaseDecision,
  ReleaseGatePolicyFile,
  ReleaseGateSnapshot,
  ReleasePreflightReport,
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
    if (check.type === 'forgejo-issues') {
      const norm = normalizeRepo(rule.repo, cfg.forgejoOrg);
      const { owner, repo } = splitRepo(norm.fullRepo);
      const blockerLabels = check.blockerLabels ?? ['pre-prod', 'release-blocker'];
      const warnLabels = check.warnLabels ?? ['qa:verify'];
      const openIssues = await forgejoApi<Array<{ number: number; title: string; labels?: Array<{ name?: string }> }>>(
        cfg,
        `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&type=issues&limit=50`,
      );
      const blockerHits: string[] = [];
      const warnHits: string[] = [];
      for (const issue of openIssues || []) {
        const names = (issue.labels || []).map((l) => String(l.name || '').toLowerCase());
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
      const norm = normalizeRepo(rule.repo, cfg.forgejoOrg);
      const repoName = splitRepo(norm.fullRepo).repo;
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
        const { owner, repo } = splitRepo(norm.fullRepo);
        const files = await forgejoApi<Array<{ filename?: string; status?: string }>>(
          cfg,
          `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${ctx.prNumber}/files`,
        );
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

export function readReleaseAudit(limit = 50, filePath: string): ReleaseApprovalRecord[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
    const out: ReleaseApprovalRecord[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i -= 1) {
      try {
        out.push(JSON.parse(lines[i]) as ReleaseApprovalRecord);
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

function buildDemoPreflightChecks(rule: ProductionRule): ReleaseCheckResult[] {
  const checks = rule.checks || [];
  if (rule.id === 'api-prod-cluster') {
    return checks.map((c) => {
      if (c.type === 'forgejo-issues') {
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
  opts: { demoMode?: boolean } = {},
): Promise<ReleasePreflightReport> {
  const rule = policy.productionRules.find((r) => r.id === req.ruleId);
  if (!rule) {
    throw new ReleaseGateError(404, `Production rule not found: ${req.ruleId}`);
  }
  const ref = (req.ref || rule.branch || rule.tagPattern || 'main').trim();
  const checks = opts.demoMode
    ? buildDemoPreflightChecks(rule)
    : await Promise.all((rule.checks || []).map((check) => runReleaseCheck(cfg, rule, check, {
      ref,
      prNumber: req.prNumber ?? null,
      headSha: req.headSha || '',
    })));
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
  opts: { demoMode?: boolean } = {},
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
  const approvalId = `rel-${Date.now()}-${rule.id}`;
  const actionType = rule.actionType || 'merge_pr';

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
    executionDetail = `[dry-run] Would execute ${actionType} for ${rule.repo}${input.prNumber ? `#${input.prNumber}` : ` (${input.ref || rule.branch || 'main'})`} -> ${rule.target}.`;
  } else {
    try {
      const norm = normalizeRepo(rule.repo, cfg.forgejoOrg);
      const { owner, repo } = splitRepo(norm.fullRepo);
      if (actionType === 'merge_pr') {
        if (!input.prNumber || input.prNumber <= 0) {
          throw new ReleaseGateError(400, 'prNumber is required for merge_pr action.');
        }
        await forgejoApi(
          cfg,
          `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${input.prNumber}/merge`,
          {
            method: 'POST',
            body: {
              Do: rule.mergeMethod || 'squash',
              delete_branch_after_merge: true,
            },
          },
        );
        executionStatus = 'executed';
        executionDetail = `Merged ${norm.fullRepo}#${input.prNumber} via ${rule.mergeMethod || 'squash'} -> ${rule.target}.`;
      } else if (actionType === 'workflow_dispatch') {
        if (!rule.workflowId) {
          throw new ReleaseGateError(400, `workflowId is missing on rule ${rule.id}.`);
        }
        const dispatchRef = (input.ref || rule.branch || 'main').trim();
        await forgejoApi(
          cfg,
          `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(rule.workflowId)}/dispatches`,
          {
            method: 'POST',
            body: { ref: dispatchRef },
          },
        );
        executionStatus = 'executed';
        executionDetail = `Dispatched ${rule.workflowId} on ${norm.fullRepo}@${dispatchRef} -> ${rule.target}.`;
      }
    } catch (err) {
      executionStatus = 'failed';
      executionDetail = err instanceof Error ? err.message : String(err);
      const failedRecord: ReleaseApprovalRecord = {
        approvalId,
        preflightId: latest?.preflightId,
        ruleId: rule.id,
        repo: rule.repo,
        prNumber: input.prNumber ?? latest?.prNumber ?? null,
        ref: input.ref || latest?.ref || rule.branch || '',
        headSha: input.headSha || latest?.headSha || '',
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
        recordedAt: new Date().toISOString(),
      };
      appendReleaseAudit(failedRecord, cfg.releaseAuditPath);
      throw new ReleaseGateError(err instanceof ReleaseGateError ? err.status : 502, executionDetail);
    }
  }

  const record: ReleaseApprovalRecord = {
    approvalId,
    preflightId: latest?.preflightId,
    ruleId: rule.id,
    repo: rule.repo,
    prNumber: input.prNumber ?? latest?.prNumber ?? null,
    ref: input.ref || latest?.ref || rule.branch || '',
    headSha: input.headSha || latest?.headSha || '',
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
    recordedAt: new Date().toISOString(),
  };
  appendReleaseAudit(record, cfg.releaseAuditPath);
  return record;
}

export function buildReleaseGateSnapshot(
  cfg: ReviewGateConfig,
  policy: ReleaseGatePolicyFile,
): ReleaseGateSnapshot {
  const latestPreflights = readReleasePreflights(cfg.releasePreflightsPath);
  const recentApprovals = readReleaseAudit(50, cfg.releaseAuditPath);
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
  return {
    enabled: policy.productionRules.length > 0,
    policyPath: cfg.releasePolicyPath,
    approvalTokenRequired: Boolean(cfg.releaseApprovalToken),
    rules: policy.productionRules,
    latestPreflights,
    recentApprovals,
    summary: {
      rulesCount: policy.productionRules.length,
      go,
      conditionalGo,
      noGo,
      totalApprovals: recentApprovals.length,
    },
  };
}
