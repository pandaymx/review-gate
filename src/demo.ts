import fs from 'node:fs';
import path from 'node:path';
import { appendReleaseAudit, saveReleasePreflight, saveReleaseRun } from './release.ts';
import { appendRunHistory, readRunHistory, writeStateAtomic } from './store.ts';
import type {
  OpenPrItem,
  ReleaseGatePolicyFile,
  ReviewStateFile,
  RunHistoryRecord,
} from './types.ts';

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
    {
      repo: 'acme/legal-docs',
      number: 12,
      title: 'feat(legal): add third-party OSS notices and SDK privacy links',
      author: 'maya',
      draft: false,
      head_sha: 'd4e5f60718293a4b5c6d7e8f9012345678901234',
      head_ref: 'feat/oss-notices',
      base_ref: 'main',
      html_url: 'https://git.example.com/acme/legal-docs/pulls/12',
      updated_at: daysAgoIso(0, 8),
      already_reviewed: true,
    },
  ];
}

export function getDemoReleasePolicy(): ReleaseGatePolicyFile {
  return {
    version: 1,
    productionRules: [
      {
        id: 'legal-edge-prod',
        name: 'Legal Static Docs (Edge CDN)',
        repo: 'acme/legal-docs',
        sourceBranch: 'dev',
        branch: 'main',
        target: 'edge-static-cdn',
        effect: 'Merging into main automatically rsyncs static HTML to the public edge CDN.',
        actionType: 'merge_pr',
        mergeMethod: 'squash',
        requireConfirmPhrase: true,
        deployWorkflows: ['deploy.yml'],
        postDeployChecks: [
          {
            id: 'legal-public-manifest',
            name: 'Public CDN Manifest Drift Check',
            url: 'https://legal.example.com/manifest.json',
            expectJsonField: 'published_at',
            compareWithUrl: 'https://legal-staging.example.com/manifest.json',
          },
        ],
        checks: [
          {
            id: 'manifest-health',
            name: 'Static Site Manifest Check',
            type: 'http-artifact',
            required: true,
            urls: ['https://legal.example.com/manifest.json'],
          },
          {
            id: 'blocking-issues',
            name: 'Release-Blocking Issues',
            type: 'forgejo-issues',
            required: true,
            blockerLabels: ['pre-prod', 'release-blocker'],
            warnLabels: ['qa:verify'],
          },
        ],
      },
      {
        id: 'api-prod-cluster',
        name: 'API Gateway Production Rollout',
        repo: 'acme/api-gateway',
        sourceBranch: 'dev',
        tagPattern: 'v*',
        branch: 'main',
        target: 'prod-api-cluster',
        effect: 'Dispatches rolling container deployment to production cluster nodes.',
        actionType: 'workflow_dispatch',
        workflowId: 'deploy-prod.yml',
        requireConfirmPhrase: true,
        deployWorkflows: ['deploy-prod.yml'],
        postDeployChecks: [
          {
            id: 'api-health',
            name: 'Production API Health Check',
            url: 'https://api.example.com/healthz',
            expectJsonField: 'status',
          },
        ],
        checks: [
          {
            id: 'blocking-issues',
            name: 'Open pre-prod & qa:verify Issues',
            type: 'forgejo-issues',
            required: true,
            blockerLabels: ['pre-prod', 'release-blocker'],
            warnLabels: ['qa:verify'],
          },
          {
            id: 'sql-ddl',
            name: 'SQL Migration DDL Risk Scan',
            type: 'sql-migrations',
            required: true,
            dir: 'migrations',
          },
          {
            id: 'sonar-gate',
            name: 'Quality Gate Status',
            type: 'sonar-gate',
            required: true,
            baseUrl: 'https://sonar.example.com',
            projectKey: 'acme-api-gateway',
          },
        ],
      },
    ],
  };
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
  const policyPath = path.join(dataDir, 'release-gate.json');
  const preflightsPath = path.join(dataDir, 'release_preflights.json');
  const auditPath = path.join(dataDir, 'release_audit.jsonl');
  const runsPath = path.join(dataDir, 'release_runs.json');

  if (!fs.existsSync(policyPath)) {
    fs.writeFileSync(policyPath, `${JSON.stringify(getDemoReleasePolicy(), null, 2)}\n`, 'utf8');
  }

  if (!fs.existsSync(preflightsPath)) {
    saveReleasePreflight(preflightsPath, {
      preflightId: 'demo-pf-legal-1',
      ruleId: 'legal-edge-prod',
      ruleName: 'Legal Static Docs (Edge CDN)',
      repo: 'acme/legal-docs',
      ref: 'main',
      prNumber: 12,
      headSha: 'd4e5f60718293a4b5c6d7e8f9012345678901234',
      target: 'edge-static-cdn',
      effect: 'Merging into main automatically rsyncs static HTML to the public edge CDN.',
      decision: 'GO',
      blockers: 0,
      warnings: 0,
      checks: [
        {
          id: 'manifest-health',
          name: 'Static Site Manifest Check',
          type: 'http-artifact',
          status: 'pass',
          blocking: true,
          summary: 'Manifest and static site health check passed (200 OK).',
          details: [],
          durationMs: 64,
        },
        {
          id: 'blocking-issues',
          name: 'Release-Blocking Issues',
          type: 'forgejo-issues',
          status: 'pass',
          blocking: true,
          summary: 'No open release-blocking or QA verification issues.',
          details: [],
          durationMs: 41,
        },
      ],
      evaluatedAt: daysAgoIso(0, 9),
      evaluatedBy: 'demo-seed',
    });

    saveReleasePreflight(preflightsPath, {
      preflightId: 'demo-pf-api-1',
      ruleId: 'api-prod-cluster',
      ruleName: 'API Gateway Production Rollout',
      repo: 'acme/api-gateway',
      ref: 'v1.4.0',
      prNumber: null,
      headSha: '22334455667788990011aabbccddeeff22334455',
      target: 'prod-api-cluster',
      effect: 'Dispatches rolling container deployment to production cluster nodes.',
      decision: 'NO_GO',
      blockers: 1,
      warnings: 2,
      checks: [
        {
          id: 'blocking-issues',
          name: 'Open pre-prod & qa:verify Issues',
          type: 'forgejo-issues',
          status: 'fail',
          blocking: true,
          summary: '1 open release-blocking issue and 1 QA verification issue pending.',
          details: [
            '#104 Rotate webhook HMAC key before prod rollout [pre-prod]',
            '#109 Verify idempotency replay window on staging [qa:verify]',
          ],
          durationMs: 128,
        },
        {
          id: 'sql-ddl',
          name: 'SQL Migration DDL Risk Scan',
          type: 'sql-migrations',
          status: 'warn',
          blocking: true,
          summary: 'Found 1 non-blocking DDL warning across 2 SQL file(s).',
          details: ['V20261227_01__webhook_idx.sql:3 CREATE INDEX without CONCURRENTLY (may lock table)'],
          durationMs: 22,
        },
        {
          id: 'sonar-gate',
          name: 'Quality Gate Status',
          type: 'sonar-gate',
          status: 'pass',
          blocking: true,
          summary: 'SonarQube Quality Gate OK for acme-api-gateway.',
          details: [],
          durationMs: 53,
        },
      ],
      evaluatedAt: daysAgoIso(0, 8),
      evaluatedBy: 'demo-seed',
    });
  }

  if (!fs.existsSync(auditPath)) {
    appendReleaseAudit({
      approvalId: 'demo-rel-001',
      preflightId: 'demo-pf-prev',
      ruleId: 'api-prod-cluster',
      repo: 'acme/api-gateway',
      ref: 'v1.3.2',
      headSha: '00112233445566778899aabbccddeeff00112233',
      target: 'prod-api-cluster',
      effect: 'Dispatches rolling container deployment to production cluster nodes.',
      action: 'approve_and_execute',
      decisionAtApproval: 'GO',
      actor: 'alex',
      reason: 'Scheduled weekly patch release after staging smoke passed.',
      dryRun: false,
      executionStatus: 'executed',
      executionDetail: 'Dispatched deploy-prod.yml on acme/api-gateway@v1.3.2 -> prod-api-cluster.',
      recordedAt: daysAgoIso(3, 14),
    }, auditPath);
    appendReleaseAudit({
      approvalId: 'demo-rel-002',
      preflightId: 'demo-pf-api-1',
      ruleId: 'api-prod-cluster',
      repo: 'acme/api-gateway',
      ref: 'v1.4.0',
      headSha: '22334455667788990011aabbccddeeff22334455',
      target: 'prod-api-cluster',
      effect: 'Dispatches rolling container deployment to production cluster nodes.',
      action: 'reject',
      decisionAtApproval: 'NO_GO',
      actor: 'maya',
      reason: 'Holding v1.4.0 until pre-prod issue #104 is closed.',
      dryRun: false,
      executionStatus: 'rejected',
      executionDetail: 'Rejected by maya; no external action executed.',
      recordedAt: daysAgoIso(1, 17),
    }, auditPath);
  }

  if (!fs.existsSync(runsPath)) {
    const tVerify = daysAgoIso(3, 14);
    const tDrift = daysAgoIso(0, 7);
    const tRej = daysAgoIso(1, 17);
    saveReleaseRun(runsPath, {
      runId: 'demo-rel-001',
      approvalId: 'demo-rel-001',
      preflightId: 'demo-pf-prev',
      ruleId: 'api-prod-cluster',
      ruleName: 'API Gateway Production Rollout',
      repo: 'acme/api-gateway',
      prNumber: null,
      ref: 'v1.3.2',
      headSha: '00112233445566778899aabbccddeeff00112233',
      mergeCommitSha: '00112233445566778899aabbccddeeff00112233',
      target: 'prod-api-cluster',
      action: 'approve_and_execute',
      actor: 'alex',
      reason: 'Scheduled weekly patch release after staging smoke passed.',
      dryRun: false,
      decisionAtApproval: 'GO',
      closedStatus: 'verified',
      currentStage: 'closed',
      stages: [
        { key: 'preflight', label: 'Preflight', status: 'pass', summary: 'GO (B:0 W:0)', finishedAt: tVerify },
        { key: 'approval', label: 'Approval', status: 'pass', summary: 'Approved by alex', finishedAt: tVerify },
        { key: 'merge', label: 'Trigger', status: 'pass', summary: 'Dispatched deploy-prod.yml@v1.3.2', finishedAt: tVerify },
        { key: 'pipeline', label: 'Pipeline', status: 'pass', summary: 'Run #18 passed (3/3 jobs)', finishedAt: tVerify },
        { key: 'verify', label: 'Live Verify', status: 'pass', summary: '1/1 probe passed', finishedAt: tVerify },
        { key: 'closed', label: 'Closed', status: 'pass', summary: 'Deployed and verified end-to-end', finishedAt: tVerify },
      ],
      workflowRun: {
        id: 1800,
        runNumber: 18,
        workflowId: 'deploy-prod.yml',
        status: 'success',
        htmlUrl: 'https://git.example.com/acme/api-gateway/actions/runs/18',
        startedAt: tVerify,
        stoppedAt: tVerify,
        durationMs: 42000,
      },
      jobs: [
        {
          id: 1801,
          name: 'build-image',
          workflowId: 'deploy-prod.yml',
          runNumber: 18,
          status: 'success',
          conclusion: 'success',
          hasLogs: true,
          url: 'https://git.example.com/acme/api-gateway/actions/runs/18',
          startedAt: tVerify,
          updatedAt: tVerify,
          durationMs: 18000,
          steps: [
            { number: 1, name: 'Checkout', status: 'completed', conclusion: 'success', startedAt: tVerify, completedAt: tVerify },
            { number: 2, name: 'Docker build', status: 'completed', conclusion: 'success', startedAt: tVerify, completedAt: tVerify },
            { number: 3, name: 'Push registry', status: 'completed', conclusion: 'success', startedAt: tVerify, completedAt: tVerify },
          ],
        },
        {
          id: 1802,
          name: 'rollout-cluster',
          workflowId: 'deploy-prod.yml',
          runNumber: 18,
          status: 'success',
          conclusion: 'success',
          hasLogs: true,
          url: 'https://git.example.com/acme/api-gateway/actions/runs/18',
          startedAt: tVerify,
          updatedAt: tVerify,
          durationMs: 16000,
          steps: [
            { number: 1, name: 'Apply manifests', status: 'completed', conclusion: 'success', startedAt: tVerify, completedAt: tVerify },
            { number: 2, name: 'Wait rollout', status: 'completed', conclusion: 'success', startedAt: tVerify, completedAt: tVerify },
          ],
        },
        {
          id: 1803,
          name: 'smoke-check',
          workflowId: 'deploy-prod.yml',
          runNumber: 18,
          status: 'success',
          conclusion: 'success',
          hasLogs: true,
          url: 'https://git.example.com/acme/api-gateway/actions/runs/18',
          startedAt: tVerify,
          updatedAt: tVerify,
          durationMs: 8000,
          steps: [
            { number: 1, name: 'Probe /healthz', status: 'completed', conclusion: 'success', startedAt: tVerify, completedAt: tVerify },
          ],
        },
      ],
      verifyResults: [
        { id: 'api-health', name: 'Production API Health Check', url: 'https://api.example.com/healthz', status: 'pass', httpStatus: 200, summary: 'HTTP 200 · status=ok', durationMs: 38 },
      ],
      events: [
        { ts: tVerify, stage: 'approval', level: 'success', message: 'alex approved rollout v1.3.2' },
        { ts: tVerify, stage: 'pipeline', level: 'success', message: 'Run #18 completed (3/3 jobs green)' },
        { ts: tVerify, stage: 'verify', level: 'success', message: 'Production API Health Check: HTTP 200 · status=ok' },
        { ts: tVerify, stage: 'closed', level: 'success', message: 'Release closed and audited.' },
      ],
      startedAt: tVerify,
      updatedAt: tVerify,
      finishedAt: tVerify,
    });
    saveReleaseRun(runsPath, {
      runId: 'demo-rel-003',
      approvalId: 'demo-rel-003',
      preflightId: 'demo-pf-legal-1',
      ruleId: 'legal-edge-prod',
      ruleName: 'Legal Static Docs (Edge CDN)',
      repo: 'acme/legal-docs',
      prNumber: 11,
      ref: 'main',
      headSha: '778899aabbccddeeff00112233445566778899aa',
      mergeCommitSha: '778899aabbccddeeff00112233445566778899aa',
      target: 'edge-static-cdn',
      action: 'approve_and_execute',
      actor: 'maya',
      reason: 'Published updated privacy policy; validating public CDN sync.',
      dryRun: false,
      decisionAtApproval: 'GO',
      closedStatus: 'verify_warn',
      currentStage: 'closed',
      stages: [
        { key: 'preflight', label: 'Preflight', status: 'pass', summary: 'GO (B:0 W:0)', finishedAt: tDrift },
        { key: 'approval', label: 'Approval', status: 'pass', summary: 'Approved by maya', finishedAt: tDrift },
        { key: 'merge', label: 'Trigger', status: 'pass', summary: 'Merged #11 via squash', finishedAt: tDrift },
        { key: 'pipeline', label: 'Pipeline', status: 'pass', summary: 'Run #9 passed (3/3 jobs)', finishedAt: tDrift },
        { key: 'verify', label: 'Live Verify', status: 'fail', summary: '1 probe drifted from baseline', finishedAt: tDrift },
        { key: 'closed', label: 'Closed', status: 'warn', summary: 'Post-deploy drift detected — inspect origin routing', finishedAt: tDrift },
      ],
      workflowRun: {
        id: 900,
        runNumber: 9,
        workflowId: 'deploy.yml',
        status: 'success',
        htmlUrl: 'https://git.example.com/acme/legal-docs/actions/runs/9',
        startedAt: tDrift,
        stoppedAt: tDrift,
        durationMs: 11000,
      },
      jobs: [
        { id: 901, name: 'validate', workflowId: 'deploy.yml', runNumber: 9, status: 'success', url: 'https://git.example.com/acme/legal-docs/actions/runs/9', startedAt: tDrift, updatedAt: tDrift, durationMs: 2000 },
        { id: 902, name: 'deploy-local', workflowId: 'deploy.yml', runNumber: 9, status: 'success', url: 'https://git.example.com/acme/legal-docs/actions/runs/9', startedAt: tDrift, updatedAt: tDrift, durationMs: 3000 },
        { id: 903, name: 'rsync-edge', workflowId: 'deploy.yml', runNumber: 9, status: 'success', url: 'https://git.example.com/acme/legal-docs/actions/runs/9', startedAt: tDrift, updatedAt: tDrift, durationMs: 6000 },
      ],
      verifyResults: [
        { id: 'legal-public-manifest', name: 'Public CDN Manifest Drift Check', url: 'https://legal.example.com/manifest.json', status: 'fail', httpStatus: 200, summary: 'HTTP 200, but published_at=2026-12-03 drifted from baseline (2026-12-27)', durationMs: 92 },
      ],
      events: [
        { ts: tDrift, stage: 'approval', level: 'success', message: 'maya approved PR #11' },
        { ts: tDrift, stage: 'pipeline', level: 'success', message: 'deploy.yml Run #9 completed (3/3 jobs green)' },
        { ts: tDrift, stage: 'verify', level: 'error', message: 'Public CDN Manifest Drift Check: published_at=2026-12-03 != baseline 2026-12-27' },
        { ts: tDrift, stage: 'closed', level: 'warn', message: 'Closed with verification warning — check reverse-proxy origin.' },
      ],
      startedAt: tDrift,
      updatedAt: tDrift,
      finishedAt: tDrift,
    });
    saveReleaseRun(runsPath, {
      runId: 'demo-rel-002',
      approvalId: 'demo-rel-002',
      preflightId: 'demo-pf-api-1',
      ruleId: 'api-prod-cluster',
      ruleName: 'API Gateway Production Rollout',
      repo: 'acme/api-gateway',
      prNumber: null,
      ref: 'v1.4.0',
      headSha: '22334455667788990011aabbccddeeff22334455',
      mergeCommitSha: '',
      target: 'prod-api-cluster',
      action: 'reject',
      actor: 'maya',
      reason: 'Holding v1.4.0 until pre-prod issue #104 is closed.',
      dryRun: false,
      decisionAtApproval: 'NO_GO',
      closedStatus: 'rejected',
      currentStage: 'closed',
      stages: [
        { key: 'preflight', label: 'Preflight', status: 'fail', summary: 'NO_GO (B:1 W:2)', finishedAt: tRej },
        { key: 'approval', label: 'Approval', status: 'fail', summary: 'Rejected by maya', finishedAt: tRej },
        { key: 'merge', label: 'Trigger', status: 'skipped', summary: 'Skipped (rejected)' },
        { key: 'pipeline', label: 'Pipeline', status: 'skipped', summary: 'Skipped (rejected)' },
        { key: 'verify', label: 'Live Verify', status: 'skipped', summary: 'Skipped (rejected)' },
        { key: 'closed', label: 'Closed', status: 'warn', summary: 'Rejected and audited', finishedAt: tRej },
      ],
      workflowRun: null,
      jobs: [],
      verifyResults: [],
      events: [
        { ts: tRej, stage: 'closed', level: 'warn', message: 'Rejected by maya; no external action executed.' },
      ],
      startedAt: tRej,
      updatedAt: tRej,
      finishedAt: tRej,
    });
  }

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
