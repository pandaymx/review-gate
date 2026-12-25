import fs from 'node:fs';
import path from 'node:path';
import type { ReviewRunner, RunnerContext, RunnerResult } from '../types.ts';

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function buildMockReportMarkdown(task: RunnerContext['task']): string {
  const shortSha = (task.headSha || '00000000').slice(0, 8);
  const isClean = task.prNumber % 2 === 1;
  const verdict = isClean ? 'APPROVE' : 'REQUEST_CHANGES';
  const counts = isClean
    ? { blocker: 0, high: 0, medium: 1, low: 1 }
    : { blocker: 0, high: 1, medium: 1, low: 1 };

  const deltaSection = task.reviewMode === 'incremental'
    ? [
        `## 0. Delta Verification (\`${(task.prevSha || '').slice(0, 8)}\` -> \`${shortSha}\`)`,
        '',
        '| ID | Prior Severity | Status | Evidence |',
        '| :--- | :---: | :---: | :--- |',
        '| H-01 | High | Verified Fixed | Guard added before state mutation in handler. |',
        '',
      ]
    : [];

  const body = isClean
    ? [
        '## Summary',
        `Automated mock review for \`${task.repo}#${task.prNumber}\` (\`${shortSha}\`). Changes are scoped, readable, and preserve backwards compatibility.`,
        '',
        '| Area | Risk | Notes |',
        '| :--- | :---: | :--- |',
        '| Core logic | Low | Pure helper extraction with clear boundary checks |',
        '| Tests | Low | Covered happy path and edge inputs |',
        '',
        '### Medium',
        '- `src/handlers/profile.ts:44` Consider reusing the shared timeout constant instead of a magic number.',
        '',
        '### Low',
        '- `docs/api.md:18` Update example payload timestamp to ISO-8601 UTC format.',
        '',
        '## Verification Checklist',
        '- [x] Unit tests cover empty and boundary payloads.',
        '- [ ] Confirm rollout notes mention default timeout behavior.',
      ]
    : [
        '## Summary',
        `Automated mock review for \`${task.repo}#${task.prNumber}\` (\`${shortSha}\`). Found one high-severity idempotency gap that should be resolved before merge.`,
        '',
        '| Area | Risk | Notes |',
        '| :--- | :---: | :--- |',
        '| Webhook handler | High | Missing replay protection on duplicate delivery |',
        '| Storage | Medium | Lock contention possible under burst retries |',
        '| Observability | Low | Structured request id missing on warn log |',
        '',
        '## Findings Overview',
        '| ID | Severity | Testability | Location | Summary | Key Verification |',
        '| :--- | :---: | :---: | :--- | :--- | :--- |',
        '| H-01 | High | [Hard-to-Test] | `src/webhooks/billing.ts:72` | Duplicate callback triggers double credit | Concurrent POST replay test |',
        '| M-01 | Medium | [Testable] | `src/store/ledger.ts:118` | Retry loop lacks jittered backoff | Fake timer unit test |',
        '| L-01 | Low | [Testable] | `src/logger.ts:29` | Include eventId on warn logs | Snapshot assertion |',
        '',
        '### High',
        '#### H-01 `[Hard-to-Test]` Duplicate webhook replay can double-apply balance update',
        '- Location: `src/webhooks/billing.ts:72`',
        '- Verification: Send two identical signed POST requests concurrently via `Promise.all`; before fix both return `200` and insert two ledger entries. After fix, enforce a unique constraint on `event_id` so the second request returns `200` with zero duplicate writes.',
        '',
        '### Medium',
        'Add bounded exponential backoff with jitter in `src/store/ledger.ts:118` so transient database serialization errors do not synchronize retries across workers. Consider keeping `maxRetries` configurable via environment variable and asserting retry intervals with mocked timers in the unit test suite. Document the retry ceiling in the service configuration reference so operators can tune timeouts accurately during incident drills and capacity reviews.',
        '',
        '## Verification Checklist',
        '- [ ] Add unique index on `ledger_events(event_id)` and handle conflict idempotently.',
        '- [ ] Run concurrent replay test verifying exactly one ledger row is inserted.',
        '- [ ] Add structured `eventId` field to webhook warning logs.',
      ];

  return [
    '<!-- REVIEW_SUMMARY',
    `VERDICT: ${verdict}`,
    `COUNTS: Blocker=${counts.blocker} High=${counts.high} Medium=${counts.medium} Low=${counts.low}`,
    '-->',
    '',
    ...deltaSection,
    ...body,
  ].join('\n');
}

export function createMockRunner(delayMs = 200): ReviewRunner {
  return {
    name: 'mock',
    modelLabel: 'demo-mock',
    async run(ctx: RunnerContext): Promise<RunnerResult> {
      const startedMs = Date.now();
      const stepDelay = Math.max(0, ctx.cfg.mockRunnerDelayMs || delayMs);

      ctx.onProgress({
        stage: 'starting',
        logSource: 'mock-runner',
        message: `Starting mock review for ${ctx.task.repo}#${ctx.task.prNumber} (mode=${ctx.task.reviewMode})`,
      });
      await sleep(stepDelay);

      ctx.onProgress({
        stage: 'reviewing',
        llmTurns: 1,
        activeWorkers: 1,
        totalWorkers: 1,
        message: 'Analyzing PR diff and risk matrix',
      });
      await sleep(stepDelay);

      const markdown = buildMockReportMarkdown(ctx.task);
      fs.mkdirSync(path.dirname(ctx.task.reportPath), { recursive: true });
      fs.writeFileSync(ctx.task.reportPath, `${markdown}\n`, 'utf8');
      const reportBytes = Buffer.byteLength(markdown, 'utf8');

      ctx.onProgress({
        stage: 'writing_report',
        llmTurns: 2,
        completedWorkers: 1,
        activeWorkers: 0,
        reportBytes,
        message: `Mock report written (${(reportBytes / 1024).toFixed(1)} KB)`,
      });
      await sleep(Math.floor(stepDelay / 2));

      return {
        durationMs: Math.max(1, Date.now() - startedMs),
        llmTurns: 2,
        maxWorkers: 1,
      };
    },
  };
}
