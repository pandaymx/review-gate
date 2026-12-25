import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildReviewTargetUrl,
  decideFormalReviewAction,
  decideReviewStrategy,
  ensureReviewSummaryBlock,
  mapVerdictToCommitStatus,
  normalizeForgejoReviewEvent,
  parseReviewReportSummary,
} from '../src/strategy.ts';

test('decideFormalReviewAction handles disabled, self-PR, dedup, request_changes, and auto-unblock', () => {
  assert.equal(
    decideFormalReviewAction({
      enabled: false,
      verdict: 'REQUEST_CHANGES',
      botLogin: 'review-bot',
      prAuthor: 'alice',
      existingReviews: [],
      headSha: 'abcdef1234567890',
    }).action,
    'noop',
  );

  assert.equal(
    decideFormalReviewAction({
      enabled: true,
      verdict: 'REQUEST_CHANGES',
      botLogin: 'review-bot',
      prAuthor: 'REVIEW-BOT',
      existingReviews: [],
      headSha: 'abcdef1234567890',
    }).action,
    'skipped_self_pr',
  );

  assert.equal(
    decideFormalReviewAction({
      enabled: true,
      verdict: 'REQUEST_CHANGES',
      botLogin: 'review-bot',
      prAuthor: 'alice',
      existingReviews: [
        { id: 1, user: { login: 'review-bot' }, state: 'REQUEST_CHANGES', commit_id: 'abcdef1234567890' },
      ],
      headSha: 'abcdef1234567890',
    }).action,
    'noop_already_requested',
  );

  const unblock = decideFormalReviewAction({
    enabled: true,
    verdict: 'APPROVE',
    botLogin: 'review-bot',
    prAuthor: 'alice',
    existingReviews: [
      { id: 2, user: { login: 'review-bot' }, state: 'REQUEST_CHANGES', commit_id: '111111111111' },
    ],
    headSha: '222222222222',
  });
  assert.equal(unblock.action, 'unblock_approve');
  assert.equal(unblock.event, 'APPROVED');

  assert.equal(
    decideFormalReviewAction({
      enabled: true,
      verdict: 'APPROVE',
      botLogin: 'review-bot',
      prAuthor: 'alice',
      existingReviews: [
        { id: 3, user: { login: 'other-user' }, state: 'REQUEST_CHANGES', commit_id: '111111111111' },
      ],
      headSha: '222222222222',
    }).action,
    'noop',
  );
});

test('decideReviewStrategy covers carry_forward, incremental, full fallback, and dedup', () => {
  const prev = {
    status: 'completed' as const,
    head_sha: 'aaaa11112222',
    base_reviewed_sha: 'aaaa11112222',
    verdict: 'APPROVE' as const,
    report_path: '/tmp/prev.md',
  };

  assert.equal(
    decideReviewStrategy({ prevReview: null, headSha: 'bbbb' }).mode,
    'full',
  );
  assert.equal(
    decideReviewStrategy({ prevReview: prev, headSha: 'aaaa11112222' }).mode,
    'skip_already_reviewed',
  );

  const carryStyle = decideReviewStrategy({
    prevReview: prev,
    prevReportExists: true,
    headSha: 'bbbb33334444',
    botLogins: ['review-bot'],
    compareInfo: {
      ok: true,
      baseSha: prev.head_sha,
      headSha: 'bbbb33334444',
      totalCommits: 1,
      commits: [{ sha: 'bbbb33334444', shortSha: 'bbbb3333', author: 'review-bot', message: 'style(ai-fix): format files' }],
      files: [{ filename: 'src/index.ts', status: 'modified' }],
      diffBytes: 1200,
    },
  });
  assert.equal(carryStyle.mode, 'carry_forward');
  assert.equal(carryStyle.reason, 'ai_fix_format_only');

  const carryDocs = decideReviewStrategy({
    prevReview: prev,
    prevReportExists: true,
    headSha: 'cccc55556666',
    botLogins: ['review-bot'],
    compareInfo: {
      ok: true,
      baseSha: prev.head_sha,
      headSha: 'cccc55556666',
      totalCommits: 1,
      commits: [{ sha: 'cccc55556666', shortSha: 'cccc5555', author: 'review-bot', message: 'chore(ai-fix): update docs' }],
      files: [{ filename: 'docs/guide.md', status: 'modified' }],
      diffBytes: 800,
    },
  });
  assert.equal(carryDocs.mode, 'carry_forward');
  assert.equal(carryDocs.reason, 'ai_fix_doc_only');

  const inc = decideReviewStrategy({
    prevReview: prev,
    prevReportExists: true,
    headSha: 'dddd77778888',
    prChangedFilesCount: 10,
    compareInfo: {
      ok: true,
      baseSha: prev.head_sha,
      headSha: 'dddd77778888',
      totalCommits: 2,
      commits: [{ sha: 'dddd77778888', shortSha: 'dddd7777', author: 'alice', message: 'fix: handle null' }],
      files: [{ filename: 'src/handler.ts', status: 'modified' }],
      diffBytes: 2400,
    },
  });
  assert.equal(inc.mode, 'incremental');

  const fallbackLarge = decideReviewStrategy({
    prevReview: prev,
    prevReportExists: true,
    headSha: 'eeee99990000',
    compareInfo: {
      ok: true,
      baseSha: prev.head_sha,
      headSha: 'eeee99990000',
      totalCommits: 1,
      commits: [{ sha: 'eeee99990000', shortSha: 'eeee9999', author: 'alice', message: 'refactor: huge diff' }],
      files: [{ filename: 'src/all.ts', status: 'modified' }],
      diffBytes: 90000,
    },
  });
  assert.equal(fallbackLarge.mode, 'full');
  assert.equal(fallbackLarge.reason, 'delta_exceeds_incremental_threshold');
});

test('mapVerdictToCommitStatus, parseReviewReportSummary, ensureReviewSummaryBlock, and buildReviewTargetUrl', () => {
  const blocked = mapVerdictToCommitStatus({
    verdict: 'REQUEST_CHANGES',
    counts: { blocker: 1, high: 2, medium: 0, low: 0 },
    statusContext: 'Review Gate',
    carriedFromSha: 'abcdef123456',
  });
  assert.equal(blocked.state, 'failure');
  assert.match(blocked.description, /^\[carried abcdef12\] Blocked/);
  assert.ok(blocked.description.length <= 140);

  const parsed = parseReviewReportSummary('<!-- REVIEW_SUMMARY\nVERDICT: REQUEST_CHANGES\nCOUNTS: Blocker=1 High=2 Medium=3 Low=4\n-->');
  assert.equal(parsed.verdict, 'REQUEST_CHANGES');
  assert.deepEqual(parsed.counts, { blocker: 1, high: 2, medium: 3, low: 4 });

  const wrapped = ensureReviewSummaryBlock('## Summary\nLooks good.');
  assert.match(wrapped, /^<!-- REVIEW_SUMMARY/);

  assert.equal(
    buildReviewTargetUrl('https://pr-review.example.com/', {
      runId: 'run-123',
      reportFile: '/data/reports/api-gateway_pr42_abcdef.md',
    }),
    'https://pr-review.example.com/?report=api-gateway_pr42_abcdef.md&run=run-123',
  );
  assert.equal(
    buildReviewTargetUrl('', { fallbackUrl: 'https://git.example.com/acme/repo/pulls/1' }),
    'https://git.example.com/acme/repo/pulls/1',
  );
});

test('normalizeForgejoReviewEvent maps APPROVE to APPROVED for Forgejo API', () => {
  assert.equal(normalizeForgejoReviewEvent('APPROVE'), 'APPROVED');
  assert.equal(normalizeForgejoReviewEvent('approve'), 'APPROVED');
  assert.equal(normalizeForgejoReviewEvent('APPROVED'), 'APPROVED');
  assert.equal(normalizeForgejoReviewEvent('REQUEST_CHANGES'), 'REQUEST_CHANGES');
  assert.equal(normalizeForgejoReviewEvent('COMMENT'), 'COMMENT');
  assert.equal(normalizeForgejoReviewEvent(''), 'COMMENT');
});
