import fs from 'node:fs';
import path from 'node:path';
import type {
  DailyTrendItem,
  DashboardStats,
  RepoStatItem,
  ReviewStateEntry,
  ReviewStateFile,
  ReviewVerdict,
  RunHistoryRecord,
  SeverityCounts,
} from './types.ts';
import { parseReviewReportSummary } from './strategy.ts';

export function reviewKey(fullRepo: string, prNumber: number): string {
  return `${fullRepo}#${prNumber}`;
}

export function readState(statePath: string): ReviewStateFile {
  try {
    if (!fs.existsSync(statePath)) return { reviews: {} };
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<ReviewStateFile>;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.reviews !== 'object' || !parsed.reviews) {
      return { reviews: {} };
    }
    return { reviews: parsed.reviews };
  } catch {
    return { reviews: {} };
  }
}

export function writeStateAtomic(state: ReviewStateFile, statePath: string): void {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, statePath);
}

export function updateReviewState(
  fullRepo: string,
  prNumber: number,
  patch: Partial<ReviewStateEntry>,
  statePath: string,
): ReviewStateEntry {
  const state = readState(statePath);
  const key = reviewKey(fullRepo, prNumber);
  const prev = state.reviews[key];
  const updated: ReviewStateEntry = {
    ...prev,
    repo: fullRepo,
    pr: Number(prNumber),
    status: patch.status ?? prev?.status ?? 'queued',
    head_sha: patch.head_sha ?? prev?.head_sha ?? '',
    ...patch,
    updated_at: new Date().toISOString(),
  };
  state.reviews[key] = updated;
  writeStateAtomic(state, statePath);
  return updated;
}

export function isAlreadyReviewed(
  state: ReviewStateFile | null | undefined,
  fullRepo: string,
  prNumber: number,
  headSha: string,
  queuedTimeoutMs = 30 * 60 * 1000,
): boolean {
  const entry = state?.reviews?.[reviewKey(fullRepo, prNumber)];
  if (!entry || !headSha || entry.head_sha !== headSha) return false;
  if (entry.status === 'completed' || entry.status === 'reviewed' || !entry.status) {
    return Boolean(entry.verdict || entry.status === 'completed' || entry.status === 'reviewed');
  }
  if (entry.status === 'queued' || entry.status === 'running') {
    const ts = Date.parse(entry.updated_at || entry.queued_at || '');
    if (Number.isFinite(ts) && Date.now() - ts < queuedTimeoutMs) return true;
    return false;
  }
  return false;
}

export function appendRunHistory(record: RunHistoryRecord, historyPath: string): void {
  fs.mkdirSync(path.dirname(historyPath), { recursive: true });
  const line = `${JSON.stringify({ ...record, recorded_at: record.recorded_at || new Date().toISOString() })}\n`;
  fs.appendFileSync(historyPath, line, { encoding: 'utf8', mode: 0o600 });
}

export function readRunHistory(limit = 200, historyPath: string): RunHistoryRecord[] {
  try {
    if (!fs.existsSync(historyPath)) return [];
    const lines = fs.readFileSync(historyPath, 'utf8').split(/\r?\n/);
    const out: RunHistoryRecord[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i -= 1) {
      const t = lines[i].trim();
      if (!t) continue;
      try {
        out.push(JSON.parse(t) as RunHistoryRecord);
      } catch {
        // Skip malformed history line
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function seedHistoryFromReports(
  defaultOrg: string,
  reportsDir: string,
  historyPath: string,
  publicBaseUrl = '',
): number {
  if (!fs.existsSync(reportsDir)) return 0;
  const existing = readRunHistory(500, historyPath);
  const knownFiles = new Set(existing.map((r) => r.report_file).filter(Boolean));
  const cleanBase = publicBaseUrl.replace(/\/+$/, '');
  const items: RunHistoryRecord[] = [];

  for (const name of fs.readdirSync(reportsDir)) {
    if (!name.endsWith('.md') || knownFiles.has(name)) continue;
    const match = name.match(/^([a-zA-Z0-9._-]+?)_pr(\d+)(?:_([0-9a-f]{7,40}))?(?:_([a-z0-9_]+))?\.md$/i);
    if (!match) continue;
    const repoName = match[1];
    const prNum = Number.parseInt(match[2], 10);
    const sha = match[3] || '';
    const suffix = match[4] || '';
    const fullPath = path.join(reportsDir, name);
    try {
      const st = fs.statSync(fullPath);
      const md = fs.readFileSync(fullPath, 'utf8');
      const summary = parseReviewReportSummary(md);
      const ts = new Date(st.mtimeMs).toISOString();
      items.push({
        run_id: `seed-${name.replace(/\.md$/, '')}`,
        repo: `${defaultOrg}/${repoName}`,
        pr: prNum,
        head_sha: sha,
        html_url: cleanBase && prNum > 0 ? `${cleanBase}/${defaultOrg}/${repoName}/pulls/${prNum}` : '',
        action: suffix.includes('dryrun') ? 'dryrun' : 'seed',
        source: 'history',
        dry_run: suffix.includes('dryrun'),
        status: 'completed',
        verdict: summary.verdict,
        counts: summary.counts,
        report_path: fullPath,
        report_file: name,
        comment_action: 'skipped',
        alert_sent: false,
        duration_ms: 0,
        started_at: ts,
        finished_at: ts,
      });
    } catch {
      // Ignore unreadable historical report
    }
  }

  items.sort((a, b) => String(a.finished_at || '').localeCompare(String(b.finished_at || '')));
  for (const item of items) appendRunHistory(item, historyPath);
  return items.length;
}

export function computeDashboardStats(
  history: RunHistoryRecord[] = [],
  state: ReviewStateFile = { reviews: {} },
): DashboardStats {
  const totalRuns = history.length;
  let realRuns = 0;
  let dryRuns = 0;
  let completedRuns = 0;
  let failedRuns = 0;
  const durations: number[] = [];
  const verdictCounts: Record<ReviewVerdict, number> = {
    APPROVE: 0,
    COMMENT: 0,
    REQUEST_CHANGES: 0,
  };
  const severityTotals: SeverityCounts = { blocker: 0, high: 0, medium: 0, low: 0 };
  const repoMap = new Map<string, {
    repo: string;
    runs: number;
    durationSum: number;
    durationCount: number;
    counts: SeverityCounts;
    lastAt: string;
  }>();
  const dayMap = new Map<string, DailyTrendItem>();

  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400000);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    dayMap.set(key, { date: key, runs: 0, riskHits: 0 });
  }

  for (const item of history) {
    if (item.dry_run) dryRuns += 1;
    else realRuns += 1;

    if (item.status === 'failed') failedRuns += 1;
    else completedRuns += 1;

    if (typeof item.duration_ms === 'number' && Number.isFinite(item.duration_ms) && item.duration_ms > 0) {
      durations.push(item.duration_ms);
    }

    if (item.verdict === 'APPROVE' || item.verdict === 'COMMENT' || item.verdict === 'REQUEST_CHANGES') {
      verdictCounts[item.verdict] += 1;
    }

    const c = item.counts;
    const b = Number(c?.blocker || 0);
    const h = Number(c?.high || 0);
    const m = Number(c?.medium || 0);
    const l = Number(c?.low || 0);
    severityTotals.blocker += b;
    severityTotals.high += h;
    severityTotals.medium += m;
    severityTotals.low += l;

    const repo = item.repo || 'unknown';
    let rm = repoMap.get(repo);
    if (!rm) {
      rm = {
        repo,
        runs: 0,
        durationSum: 0,
        durationCount: 0,
        counts: { blocker: 0, high: 0, medium: 0, low: 0 },
        lastAt: '',
      };
      repoMap.set(repo, rm);
    }
    rm.runs += 1;
    if (typeof item.duration_ms === 'number' && Number.isFinite(item.duration_ms) && item.duration_ms > 0) {
      rm.durationSum += item.duration_ms;
      rm.durationCount += 1;
    }
    rm.counts.blocker += b;
    rm.counts.high += h;
    rm.counts.medium += m;
    rm.counts.low += l;
    const ts = item.finished_at || item.started_at || '';
    if (ts > rm.lastAt) rm.lastAt = ts;

    if (ts) {
      const dt = new Date(ts);
      if (!Number.isNaN(dt.getTime())) {
        const dkey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
        const dm = dayMap.get(dkey);
        if (dm) {
          dm.runs += 1;
          dm.riskHits += b + h;
        }
      }
    }
  }

  durations.sort((a, b) => a - b);
  const avgDurationMs = durations.length > 0
    ? Math.round(durations.reduce((s, v) => s + v, 0) / durations.length)
    : 0;
  const p90DurationMs = durations.length > 0
    ? durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.9))]
    : 0;
  const successRate = totalRuns > 0 ? Math.round((completedRuns / totalRuns) * 100) : 0;

  const byRepo: RepoStatItem[] = [...repoMap.values()]
    .map((r) => ({
      repo: r.repo,
      runs: r.runs,
      avgDurationMs: r.durationCount > 0 ? Math.round(r.durationSum / r.durationCount) : 0,
      counts: r.counts,
      lastAt: r.lastAt,
    }))
    .sort((a, b) => b.runs - a.runs || b.lastAt.localeCompare(a.lastAt));

  return {
    totalRuns,
    realRuns,
    dryRuns,
    completedRuns,
    failedRuns,
    successRate,
    avgDurationMs,
    p90DurationMs,
    verdictCounts,
    severityTotals,
    uniqueTrackedPrs: Object.keys(state?.reviews || {}).length,
    byRepo,
    dailyTrend: [...dayMap.values()],
  };
}
