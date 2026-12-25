import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ARCHIVED_MARKER,
  archivePriorPrComment,
  collapseVerboseSections,
  computeRiskMeter,
  decideCommentPlacement,
  formatVisualPrComment,
  linkifyCodeLocations,
  parseCommentMarker,
} from '../src/comment.ts';

test('computeRiskMeter calculates bounded score and risk level', () => {
  assert.equal(computeRiskMeter({ blocker: 0, high: 0, medium: 0, low: 0 }).level, 'Minimal');
  assert.equal(computeRiskMeter({ blocker: 0, high: 0, medium: 1, low: 1 }).level, 'Low');
  assert.equal(computeRiskMeter({ blocker: 0, high: 2, medium: 0, low: 0 }).level, 'Medium');
  const max = computeRiskMeter({ blocker: 5, high: 5, medium: 5, low: 5 });
  assert.equal(max.score, 100);
  assert.equal(max.level, 'High');
});

test('linkifyCodeLocations converts file:line outside fenced code blocks only', () => {
  const md = [
    'See `src/router/auth.ts:42-50` for details.',
    '```ts',
    '// `src/router/auth.ts:10` should not be linkified',
    '```',
  ].join('\n');
  const out = linkifyCodeLocations(md, {
    publicBaseUrl: 'https://git.example.com',
    fullRepo: 'acme/api-gateway',
    headSha: 'deadbeef1234',
  });
  assert.match(out, /\[`src\/router\/auth\.ts:42-50`\]\(https:\/\/git\.example\.com\/acme\/api-gateway\/src\/commit\/deadbeef1234\/src\/router\/auth\.ts#L42-L50\)/);
  assert.match(out, /\/\/ `src\/router\/auth\.ts:10` should not be linkified/);
});

test('collapseVerboseSections wraps long Medium sections idempotently', () => {
  const filler = 'Check retry bounds and ensure deterministic backoff behavior under fault injection. '.repeat(8);
  const md = `### Medium\n${filler}\n\n## Checklist\n- [ ] done`;
  const once = collapseVerboseSections(md, { medium: 2 });
  assert.match(once, /<details>/);
  assert.match(once, /Medium findings \(2\)/);
  assert.equal(collapseVerboseSections(once, { medium: 2 }), once);
});

test('round-based placement, archival, and visual PR formatting', () => {
  const first = decideCommentPlacement({ existingComments: [], headSha: 'aaaa111122223333' });
  assert.equal(first.action, 'create');
  assert.equal(first.round, 1);

  const sameSha = decideCommentPlacement({
    existingComments: [
      { id: 10, body: '<!-- review-gate:v1 repo=acme/api-gateway pr=42 sha=aaaa11112222 round=1 -->\n# R1' },
    ],
    headSha: 'aaaa111122223333',
  });
  assert.equal(sameSha.action, 'patch');
  assert.equal(sameSha.round, 1);
  assert.equal(sameSha.targetCommentId, 10);

  const nextSha = decideCommentPlacement({
    existingComments: [
      { id: 10, body: '<!-- review-gate:v1 repo=acme/api-gateway pr=42 sha=aaaa11112222 round=1 -->\n# R1' },
    ],
    headSha: 'bbbb333344445555',
  });
  assert.equal(nextSha.action, 'create_and_archive');
  assert.equal(nextSha.round, 2);
  assert.equal(nextSha.archiveComment?.id, 10);

  const oldBody = [
    '<!-- review-gate:v1 repo=acme/api-gateway pr=42 sha=aaaa11112222 round=1 -->',
    '<!-- REVIEW_SUMMARY',
    'VERDICT: REQUEST_CHANGES',
    'COUNTS: Blocker=1 High=1 Medium=0 Low=0',
    '-->',
    '# Old Report',
  ].join('\n');
  const archived = archivePriorPrComment(oldBody, {
    repo: 'acme/api-gateway',
    prNumber: 42,
    oldRound: 1,
    oldSha: 'aaaa11112222',
    newRound: 2,
    newSha: 'bbbb33334444',
    newCommentId: 12,
    newCommentUrl: 'https://git.example.com/acme/api-gateway/pulls/42#issuecomment-12',
  });
  assert.equal(parseCommentMarker(archived).archived, true);
  assert.ok(archived.includes(ARCHIVED_MARKER));
  assert.match(archived, /Round 1 review archived/);
  assert.equal(archivePriorPrComment(archived, { newRound: 3 }), archived);

  const round2 = formatVisualPrComment({
    fullRepo: 'acme/api-gateway',
    prNumber: 42,
    headSha: 'bbbb33334444',
    verdict: 'REQUEST_CHANGES',
    counts: { blocker: 0, high: 1, medium: 0, low: 0 },
    body: '# Round 2',
    publicBaseUrl: 'https://git.example.com',
    round: 2,
    prevCounts: { blocker: 1, high: 1, medium: 0, low: 0 },
    botDisplayName: 'review-bot',
    commitStatusContext: 'Review Gate',
  });
  assert.match(round2, /Round 2/);
  assert.match(round2, /Delta: B `1→0` \/ H `1→1`/);
  assert.match(round2, /review-gate override-pass --repo acme\/api-gateway --pr 42/);
  assert.equal(formatVisualPrComment({ fullRepo: 'acme/api-gateway', prNumber: 42, body: round2 }), round2);
});
