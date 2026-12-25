import fs from 'node:fs';
import path from 'node:path';
import { appendRunHistory, readRunHistory, writeStateAtomic } from './store.ts';
import type { OpenPrItem, ReviewStateFile, RunHistoryRecord } from './types.ts';

function daysAgoIso(days: number, hourOffset = 10): string {
  const d = new Date(Date.now() - days * 86400000);
  d.setUTCHours(hourOffset, 15, 0, 0);
  return d.toISOString();
}

export function getDemoOpenPrs(): OpenPrItem[] {
  return [
    {
      repo: 'acme/api-gateway',
      number: 42,
      title: 'feat(webhooks): add idempotency guard for billing callback handler',
      author: 'alex',
      draft: false,
      head_sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      head_ref: 'feat/webhook-idempotency',
      base_ref: 'main',
      html_url: 'https://git.example.com/acme/api-gateway/pulls/42',
      updated_at: daysAgoIso(0, 9),
      already_reviewed: false,
    },
    {
      repo: 'acme/web-console',
      number: 19,
      title: 'perf(dashboard): memoize chart series aggregation on resize',
      author: 'maya',
      draft: false,
      head_sha: 'b2c3d4e5f60718293a4b5c6d7e8f901234567890',
      head_ref: 'perf/chart-memo',
      base_ref: 'main',
      html_url: 'https://git.example.com/acme/web-console/pulls/19',
      updated_at: daysAgoIso(1, 14),
      already_reviewed: false,
    },
    {
      repo: 'acme/mobile-sdk',
      number: 7,
      title: 'fix(retry): bound exponential backoff under offline reconnects',
      author: 'devon',
      draft: false,
      head_sha: 'c3d4e5f60718293a4b5c6d7e8f90123456789012',
      head_ref: 'fix/retry-backoff',
      base_ref: 'main',
      html_url: 'https://git.example.com/acme/mobile-sdk/pulls/7',
      updated_at: daysAgoIso(2, 16),
      already_reviewed: true,
    },
  ];
}

export function seedDemoWorkspace(dataDir: string): OpenPrItem[] {
  const reportsDir = path.join(dataDir, 'reports');
  const logsDir = path.join(dataDir, 'logs');
  const deltasDir = path.join(dataDir, 'deltas');
  const statePath = path.join(dataDir, 'reviewed_state.json');
  const historyPath = path.join(dataDir, 'run_history.jsonl');

  fs.mkdirSync(reportsDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(deltasDir, { recursive: true });

  const existing = readRunHistory(10, historyPath);
  if (existing.length > 0) {
    return getDemoOpenPrs();
  }

  const sampleReports: Record<string, string> = {
    'api-gateway_pr38_112233445566.md': `<!-- REVIEW_SUMMARY
VERDICT: REQUEST_CHANGES
COUNTS: Blocker=1 High=1 Medium=2 Low=1
-->

## Summary
Introduced dynamic tenant routing in \`src/router/tenant.ts\`. Found a missing allowlist check on header overrides that permits cross-tenant routing.

| Area | Risk | Notes |
| :--- | :---: | :--- |
| Tenant routing | High | Header override bypasses verified JWT claim |
| Metrics | Low | Added latency histogram bucket |

## Findings Overview
| ID | Severity | Testability | Location | Summary | Key Verification |
| :--- | :---: | :---: | :--- | :--- | :--- |
| B-01 | Blocker | [Hard-to-Test] | \`src/router/tenant.ts:52\` | Unchecked \`X-Tenant-ID\` header enables tenant spoofing | Cross-tenant integration test |
| H-01 | High | [Testable] | \`src/router/cache.ts:88\` | Cache key omits tenant scope | Unit test with two tenants |

### Blocker
#### B-01 \`[Hard-to-Test]\` Cross-tenant header override bypasses auth scope
- Location: \`src/router/tenant.ts:52\`
- Verification: Send a signed request for tenant A with header \`X-Tenant-ID: tenant-b\`. Before fix, upstream receives tenant B context. After fix, ignore client header for non-admin scopes and assert HTTP \`403\` on mismatch.

## Verification Checklist
- [ ] Enforce JWT tenant claim precedence over client headers.
- [ ] Include tenant ID in route cache keys.
`,
    'api-gateway_pr38_223344556677.md': `<!-- REVIEW_SUMMARY
VERDICT: APPROVE
COUNTS: Blocker=0 High=0 Medium=1 Low=1
-->

## 0. Delta Verification (\`11223344\` -> \`22334455\`)
| ID | Prior Severity | Status | Evidence |
| :--- | :---: | :---: | :--- |
| B-01 | Blocker | Fixed | Header override restricted to verified admin scope (\`src/router/tenant.ts:58\`). |
| H-01 | High | Fixed | Cache key now prefixes \`tenantId\` (\`src/router/cache.ts:91\`). |

### Medium
- \`src/router/tenant.ts:71\` Emit a structured audit warning when a non-admin caller supplies a conflicting tenant header.

### Low
- \`README.md:42\` Mention the admin-only override rule in routing docs.

## Verification Checklist
- [x] Cross-tenant spoof test returns \`403\`.
- [x] Cache isolation unit test passes.
`,
    'web-console_pr16_334455667788.md': `<!-- REVIEW_SUMMARY
VERDICT: COMMENT
COUNTS: Blocker=0 High=0 Medium=1 Low=2
-->

## Summary
Refactored table column sorting to preserve active filters across route reloads.

| Area | Risk | Notes |
| :--- | :---: | :--- |
| URL state | Medium | Query param array encoding edge case |
| Styling | Low | Minor responsive alignment polish |

### Medium
- \`src/components/DataTable.tsx:104\` Guard against duplicate sort keys when hydrating from URL search params.

### Low
- \`src/components/DataTable.tsx:145\` Reuse shared \`formatDate\` helper.
- \`src/styles/table.css:28\` Prefer logical margin property for RTL readiness.
`,
    'mobile-sdk_pr7_c3d4e5f60718.md': `<!-- REVIEW_SUMMARY
VERDICT: APPROVE
COUNTS: Blocker=0 High=0 Medium=0 Low=1
-->

## Summary
Bounded reconnect backoff delays at 30 seconds with deterministic jitter support for offline mobile clients.

### Low
- \`src/retry/backoff.ts:34\` Add a brief doc comment noting that jitter prevents thundering herds after tower handoffs.

## Verification Checklist
- [x] Backoff ceiling verified for attempt counts 1..50.
`,
  };

  for (const [file, content] of Object.entries(sampleReports)) {
    fs.writeFileSync(path.join(reportsDir, file), content, 'utf8');
  }

  const seedRuns: RunHistoryRecord[] = [
    {
      run_id: 'demo-run-001',
      repo: 'acme/api-gateway',
      pr: 38,
      title: 'feat(router): add dynamic tenant routing',
      head_sha: '11223344556677889900aabbccddeeff11223344',
      head_ref: 'feat/tenant-routing',
      base_ref: 'main',
      html_url: 'https://git.example.com/acme/api-gateway/pulls/38',
      action: 'opened',
      source: 'webhook',
      dry_run: false,
      status: 'completed',
      review_mode: 'full',
      verdict: 'REQUEST_CHANGES',
      counts: { blocker: 1, high: 1, medium: 2, low: 1 },
      report_path: path.join(reportsDir, 'api-gateway_pr38_112233445566.md'),
      report_file: 'api-gateway_pr38_112233445566.md',
      comment_id: 101,
      comment_action: 'created',
      round: 1,
      alert_sent: true,
      duration_ms: 41200,
      llm_turns: 4,
      max_workers: 2,
      started_at: daysAgoIso(9, 10),
      finished_at: daysAgoIso(9, 10),
    },
    {
      run_id: 'demo-run-002',
      repo: 'acme/api-gateway',
      pr: 38,
      title: 'feat(router): add dynamic tenant routing',
      head_sha: '22334455667788990011aabbccddeeff22334455',
      head_ref: 'feat/tenant-routing',
      base_ref: 'main',
      html_url: 'https://git.example.com/acme/api-gateway/pulls/38',
      action: 'synchronized',
      source: 'webhook',
      dry_run: false,
      status: 'completed',
      review_mode: 'incremental',
      prev_sha: '11223344556677889900aabbccddeeff11223344',
      verdict: 'APPROVE',
      counts: { blocker: 0, high: 0, medium: 1, low: 1 },
      report_path: path.join(reportsDir, 'api-gateway_pr38_223344556677.md'),
      report_file: 'api-gateway_pr38_223344556677.md',
      comment_id: 102,
      comment_action: 'created',
      round: 2,
      archived_comment_id: 101,
      alert_sent: false,
      duration_ms: 14800,
      llm_turns: 2,
      max_workers: 1,
      started_at: daysAgoIso(8, 11),
      finished_at: daysAgoIso(8, 11),
    },
    {
      run_id: 'demo-run-003',
      repo: 'acme/api-gateway',
      pr: 38,
      title: 'feat(router): add dynamic tenant routing',
      head_sha: '33445566778899001122aabbccddeeff33445566',
      head_ref: 'feat/tenant-routing',
      base_ref: 'main',
      html_url: 'https://git.example.com/acme/api-gateway/pulls/38',
      action: 'synchronized',
      source: 'webhook',
      dry_run: false,
      status: 'carried_forward',
      review_mode: 'carry_forward',
      carried_from_sha: '22334455667788990011aabbccddeeff22334455',
      reason: 'ai_fix_format_only',
      verdict: 'APPROVE',
      counts: { blocker: 0, high: 0, medium: 1, low: 1 },
      report_path: path.join(reportsDir, 'api-gateway_pr38_223344556677.md'),
      report_file: 'api-gateway_pr38_223344556677.md',
      comment_id: 102,
      comment_action: 'carried_forward',
      alert_sent: false,
      duration_ms: 0,
      llm_turns: 0,
      max_workers: 0,
      started_at: daysAgoIso(7, 15),
      finished_at: daysAgoIso(7, 15),
    },
    {
      run_id: 'demo-run-004',
      repo: 'acme/web-console',
      pr: 16,
      title: 'feat(table): persist sorting in URL search params',
      head_sha: '3344556677889900aabbccddeeff001122334455',
      head_ref: 'feat/url-sorting',
      base_ref: 'main',
      html_url: 'https://git.example.com/acme/web-console/pulls/16',
      action: 'opened',
      source: 'webhook',
      dry_run: false,
      status: 'completed',
      review_mode: 'full',
      verdict: 'COMMENT',
      counts: { blocker: 0, high: 0, medium: 1, low: 2 },
      report_path: path.join(reportsDir, 'web-console_pr16_334455667788.md'),
      report_file: 'web-console_pr16_334455667788.md',
      comment_id: 201,
      comment_action: 'created',
      round: 1,
      alert_sent: false,
      duration_ms: 22600,
      llm_turns: 2,
      max_workers: 1,
      started_at: daysAgoIso(4, 13),
      finished_at: daysAgoIso(4, 13),
    },
    {
      run_id: 'demo-run-005',
      repo: 'acme/mobile-sdk',
      pr: 7,
      title: 'fix(retry): bound exponential backoff under offline reconnects',
      head_sha: 'c3d4e5f60718293a4b5c6d7e8f90123456789012',
      head_ref: 'fix/retry-backoff',
      base_ref: 'main',
      html_url: 'https://git.example.com/acme/mobile-sdk/pulls/7',
      action: 'opened',
      source: 'webhook',
      dry_run: false,
      status: 'completed',
      review_mode: 'full',
      verdict: 'APPROVE',
      counts: { blocker: 0, high: 0, medium: 0, low: 1 },
      report_path: path.join(reportsDir, 'mobile-sdk_pr7_c3d4e5f60718.md'),
      report_file: 'mobile-sdk_pr7_c3d4e5f60718.md',
      comment_id: 301,
      comment_action: 'created',
      round: 1,
      alert_sent: false,
      duration_ms: 17900,
      llm_turns: 2,
      max_workers: 1,
      started_at: daysAgoIso(2, 16),
      finished_at: daysAgoIso(2, 16),
    },
  ];

  for (const run of seedRuns) {
    appendRunHistory(run, historyPath);
  }

  const state: ReviewStateFile = {
    reviews: {
      'acme/api-gateway#38': {
        repo: 'acme/api-gateway',
        pr: 38,
        status: 'completed',
        head_sha: '33445566778899001122aabbccddeeff33445566',
        verdict: 'APPROVE',
        counts: { blocker: 0, high: 0, medium: 1, low: 1 },
        report_path: path.join(reportsDir, 'api-gateway_pr38_223344556677.md'),
        comment_id: 102,
        round: 2,
        review_mode: 'carry_forward',
        carried_from_sha: '22334455667788990011aabbccddeeff22334455',
        base_reviewed_sha: '22334455667788990011aabbccddeeff22334455',
        updated_at: daysAgoIso(7, 15),
      },
      'acme/web-console#16': {
        repo: 'acme/web-console',
        pr: 16,
        status: 'completed',
        head_sha: '3344556677889900aabbccddeeff001122334455',
        verdict: 'COMMENT',
        counts: { blocker: 0, high: 0, medium: 1, low: 2 },
        report_path: path.join(reportsDir, 'web-console_pr16_334455667788.md'),
        comment_id: 201,
        round: 1,
        review_mode: 'full',
        updated_at: daysAgoIso(4, 13),
      },
      'acme/mobile-sdk#7': {
        repo: 'acme/mobile-sdk',
        pr: 7,
        status: 'completed',
        head_sha: 'c3d4e5f60718293a4b5c6d7e8f90123456789012',
        verdict: 'APPROVE',
        counts: { blocker: 0, high: 0, medium: 0, low: 1 },
        report_path: path.join(reportsDir, 'mobile-sdk_pr7_c3d4e5f60718.md'),
        comment_id: 301,
        round: 1,
        review_mode: 'full',
        updated_at: daysAgoIso(2, 16),
      },
    },
  };
  writeStateAtomic(state, statePath);

  return getDemoOpenPrs();
}
