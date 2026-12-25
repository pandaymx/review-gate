import path from 'node:path';
import { DEFAULT_COMMIT_STATUS_CONTEXT, DEFAULT_NON_LOGIC_DOC_PATH_RE } from './config.ts';
import type {
  CommitStatusState,
  CompareDelta,
  FormalReviewDecision,
  RequestedReviewMode,
  ReviewStateEntry,
  ReviewStrategyDecision,
  ReviewVerdict,
  SeverityCounts,
} from './types.ts';

export const INCREMENTAL_MAX_COMMITS = 15;
export const INCREMENTAL_MAX_FILES = 20;
export const INCREMENTAL_MAX_DIFF_BYTES = 60000;

const SAFE_REPORT_FILE_RE = /^[a-zA-Z0-9._-]+\.md$/;
const SAFE_RUN_ID_RE = /^[a-zA-Z0-9._-]+$/;

export function parseReviewReportSummary(markdown: string): {
  verdict: ReviewVerdict;
  counts: SeverityCounts;
} {
  const text = String(markdown || '');
  const verdictMatch = text.match(/VERDICT\s*[:：]\s*\*{0,2}`?(APPROVE|COMMENT|REQUEST_CHANGES)`?\*{0,2}/i);
  const verdictRaw = verdictMatch ? verdictMatch[1].toUpperCase() : 'COMMENT';
  const verdict: ReviewVerdict = verdictRaw === 'APPROVE' || verdictRaw === 'REQUEST_CHANGES'
    ? verdictRaw
    : 'COMMENT';

  const getCount = (label: string): number => {
    const m = text.match(new RegExp(`${label}\\s*[=:]\\s*(\\d+)`, 'i'));
    return m ? Number.parseInt(m[1], 10) : 0;
  };
  let blocker = getCount('Blocker');
  let high = getCount('High');
  let medium = getCount('Medium');
  let low = getCount('Low');

  if (blocker === 0 && high === 0 && medium === 0 && low === 0) {
    const slash = text.match(
      /Blocker\s*\/\s*High\s*\/\s*Medium\s*\/\s*Low[^\d]{0,12}(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)/i,
    );
    if (slash) {
      blocker = Number.parseInt(slash[1], 10);
      high = Number.parseInt(slash[2], 10);
      medium = Number.parseInt(slash[3], 10);
      low = Number.parseInt(slash[4], 10);
    }
  }

  return { verdict, counts: { blocker, high, medium, low } };
}

export function ensureReviewSummaryBlock(markdown: string): string {
  const trimmed = String(markdown || '').trim();
  if (/<!--\s*REVIEW_SUMMARY[\s\S]*?-->/i.test(trimmed)) {
    return trimmed;
  }
  const parsed = parseReviewReportSummary(trimmed);
  const header = [
    '<!-- REVIEW_SUMMARY',
    `VERDICT: ${parsed.verdict}`,
    `COUNTS: Blocker=${parsed.counts.blocker} High=${parsed.counts.high} Medium=${parsed.counts.medium} Low=${parsed.counts.low}`,
    '-->',
  ].join('\n');
  return trimmed ? `${header}\n\n${trimmed}` : header;
}

export type DecideStrategyInput = {
  prevReview?: Partial<ReviewStateEntry> | null;
  prevReportExists?: boolean;
  compareInfo?: CompareDelta | null;
  prChangedFilesCount?: number;
  headSha?: string;
  requestedMode?: RequestedReviewMode | string;
  botLogins?: string[];
  docPathRegex?: RegExp;
};

export function decideReviewStrategy({
  prevReview = null,
  prevReportExists = false,
  compareInfo = null,
  prChangedFilesCount = 0,
  headSha = '',
  requestedMode = 'auto',
  botLogins = ['review-bot'],
  docPathRegex = DEFAULT_NON_LOGIC_DOC_PATH_RE,
}: DecideStrategyInput = {}): ReviewStrategyDecision {
  const reqMode = String(requestedMode || 'auto').trim().toLowerCase();
  if (reqMode === 'full') {
    return { mode: 'full', reason: 'explicit_full_requested' };
  }
  if (!prevReview || prevReview.status !== 'completed' || !prevReview.head_sha || !prevReview.verdict) {
    return { mode: 'full', reason: 'no_prior_completed_review' };
  }
  if (headSha && prevReview.head_sha === headSha) {
    return { mode: 'skip_already_reviewed', reason: 'same_head_sha' };
  }
  if (!compareInfo || !compareInfo.ok || !Array.isArray(compareInfo.commits) || compareInfo.commits.length === 0) {
    return { mode: 'full', reason: 'compare_unavailable_or_rebased' };
  }

  const commits = compareInfo.commits;
  const files = Array.isArray(compareInfo.files) ? compareInfo.files : [];
  const botSet = new Set(botLogins.map((s) => s.trim().toLowerCase()).filter(Boolean));

  if (reqMode !== 'incremental') {
    const allAutoFixBot = commits.every((c) => (
      botSet.has(String(c?.author || '').trim().toLowerCase())
      && /^(chore|style)\(ai-fix\):/i.test(String(c?.message || '').trim())
    ));
    if (allAutoFixBot) {
      const allStyleFix = commits.every((c) => /^style\(ai-fix\):/i.test(String(c?.message || '').trim()));
      const allDocFiles = files.length > 0 && files.every((f) => docPathRegex.test(String(f?.filename || '')));
      if (allStyleFix || allDocFiles) {
        return {
          mode: 'carry_forward',
          reason: allStyleFix ? 'ai_fix_format_only' : 'ai_fix_doc_only',
          prevSha: prevReview.head_sha,
          baseReviewedSha: prevReview.base_reviewed_sha || prevReview.head_sha,
          deltaCommits: commits,
          deltaFiles: files.map((f) => f.filename),
        };
      }
    }
  }

  if (!prevReportExists) {
    return { mode: 'full', reason: 'prev_report_missing' };
  }

  const totalCommits = Number(compareInfo.totalCommits ?? commits.length);
  const diffBytes = Number(compareInfo.diffBytes || 0);
  const ratioTooHigh = files.length > 8 && prChangedFilesCount > 0 && files.length / prChangedFilesCount >= 0.7;

  if (
    totalCommits >= 1
    && totalCommits <= INCREMENTAL_MAX_COMMITS
    && files.length >= 1
    && files.length <= INCREMENTAL_MAX_FILES
    && diffBytes <= INCREMENTAL_MAX_DIFF_BYTES
    && !ratioTooHigh
  ) {
    return {
      mode: 'incremental',
      reason: 'delta_re_review',
      prevSha: prevReview.head_sha,
      prevReportPath: prevReview.report_path,
      deltaCommits: commits,
      deltaFiles: files.map((f) => f.filename),
      diffBytes,
    };
  }

  return { mode: 'full', reason: 'delta_exceeds_incremental_threshold' };
}

export function mapVerdictToCommitStatus({
  verdict = 'COMMENT',
  counts = {},
  statusContext = DEFAULT_COMMIT_STATUS_CONTEXT,
  targetUrl = '',
  carriedFromSha = '',
}: {
  verdict?: string;
  counts?: Partial<SeverityCounts>;
  statusContext?: string;
  targetUrl?: string;
  carriedFromSha?: string;
} = {}): {
  state: CommitStatusState;
  description: string;
  context: string;
  target_url: string;
} {
  const normVerdict = String(verdict || 'COMMENT').trim().toUpperCase();
  const blocker = Number(counts?.blocker ?? 0) || 0;
  const high = Number(counts?.high ?? 0) || 0;
  const medium = Number(counts?.medium ?? 0) || 0;
  const low = Number(counts?.low ?? 0) || 0;

  let state: CommitStatusState = 'success';
  let description = `Passed (no blockers; Medium=${medium}, Low=${low})`;
  if (normVerdict === 'REQUEST_CHANGES') {
    state = 'failure';
    description = `Blocked (Blocker=${blocker}, High=${high}); push a fix to re-run`;
  } else if (normVerdict === 'APPROVE') {
    state = 'success';
    description = 'Approved (Blocker=0, High=0)';
  }
  const prefix = carriedFromSha ? `[carried ${carriedFromSha.slice(0, 8)}] ` : '';
  return {
    state,
    description: `${prefix}${description}`.slice(0, 140),
    context: statusContext.trim() || DEFAULT_COMMIT_STATUS_CONTEXT,
    target_url: targetUrl || '',
  };
}

export type ExistingReviewLike = {
  id?: number | string | null;
  dismissed?: boolean;
  user?: { login?: string } | null;
  state?: string;
  commit_id?: string;
};

export function normalizeForgejoReviewEvent(event: string): string {
  const norm = String(event || '').trim().toUpperCase();
  if (!norm) return 'COMMENT';
  if (norm === 'APPROVE') return 'APPROVED';
  return norm;
}

export function decideFormalReviewAction({
  enabled = false,
  verdict = 'COMMENT',
  botLogin = '',
  prAuthor = '',
  existingReviews = [],
  headSha = '',
}: {
  enabled?: boolean;
  verdict?: string;
  botLogin?: string;
  prAuthor?: string;
  existingReviews?: ExistingReviewLike[];
  headSha?: string;
} = {}): FormalReviewDecision {
  if (!enabled) {
    return { action: 'noop', reason: 'disabled' };
  }
  const normBot = botLogin.trim().toLowerCase();
  const normAuthor = prAuthor.trim().toLowerCase();
  if (normBot && normAuthor && normBot === normAuthor) {
    return { action: 'skipped_self_pr', reason: 'bot_is_pr_author' };
  }

  let latestDecisive: ExistingReviewLike | null = null;
  for (const r of existingReviews) {
    if (!r || r.dismissed) continue;
    const reviewer = String(r.user?.login || '').trim().toLowerCase();
    if (!normBot || reviewer !== normBot) continue;
    const state = String(r.state || '').trim().toUpperCase();
    if (state === 'REQUEST_CHANGES' || state === 'APPROVED' || state === 'APPROVE') {
      latestDecisive = r;
    }
  }

  const normVerdict = verdict.trim().toUpperCase();
  const latestState = String(latestDecisive?.state || '').trim().toUpperCase();
  const shortSha = headSha.trim().slice(0, 12);

  if (normVerdict === 'REQUEST_CHANGES') {
    if (
      latestDecisive
      && latestState === 'REQUEST_CHANGES'
      && shortSha
      && String(latestDecisive.commit_id || '').startsWith(shortSha)
    ) {
      return {
        action: 'noop_already_requested',
        reason: 'already_requested_for_sha',
        priorReviewId: latestDecisive.id ?? null,
      };
    }
    return {
      action: 'request_changes',
      event: 'REQUEST_CHANGES',
      reason: 'blocking_findings',
    };
  }

  if (normVerdict === 'APPROVE' || normVerdict === 'COMMENT') {
    if (latestDecisive && latestState === 'REQUEST_CHANGES') {
      return {
        action: 'unblock_approve',
        event: 'APPROVED',
        reason: normVerdict === 'APPROVE' ? 'resolved_approved' : 'resolved_non_blocking_comments',
        priorReviewId: latestDecisive.id ?? null,
      };
    }
    return { action: 'noop', reason: 'no_prior_block' };
  }

  return { action: 'noop', reason: `unsupported_verdict:${normVerdict}` };
}

export function buildReviewTargetUrl(
  dashboardUrl: string,
  {
    runId = '',
    reportFile = '',
    fallbackUrl = '',
  }: { runId?: string; reportFile?: string; fallbackUrl?: string } = {},
): string {
  const base = String(dashboardUrl || '').trim().replace(/\/+$/, '');
  if (!base) {
    return fallbackUrl || '';
  }
  const params = new URLSearchParams();
  const cleanReport = reportFile ? path.basename(reportFile.trim()) : '';
  if (cleanReport && !cleanReport.includes('..') && SAFE_REPORT_FILE_RE.test(cleanReport)) {
    params.set('report', cleanReport);
  }
  const cleanRunId = runId.trim();
  if (cleanRunId && !cleanRunId.includes('..') && SAFE_RUN_ID_RE.test(cleanRunId)) {
    params.set('run', cleanRunId);
  }
  const qs = params.toString();
  return `${base}/${qs ? `?${qs}` : ''}`;
}
