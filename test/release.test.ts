import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import {
  ReleaseGateError,
  aggregateReleaseDecision,
  annotateOpenPrsWithProductionImpact,
  approveAndExecuteRelease,
  evaluatePostDeployCheck,
  matchForgejoPipeline,
  matchProductionRule,
  readReleaseAudit,
  readReleaseRuns,
  runReleaseCheck,
  saveReleasePreflight,
  scanSqlMigrationsForRisks,
} from '../src/release.ts';
import type { OpenPrItem, ProductionRule, ReleaseGatePolicyFile } from '../src/types.ts';

const SAMPLE_RULES: ProductionRule[] = [
  {
    id: 'legal-edge',
    name: 'Legal Docs Edge',
    repo: 'acme/legal-docs',
    branch: 'main',
    target: 'edge-static-cdn',
    effect: 'Syncs static docs to edge CDN.',
    actionType: 'merge_pr',
    requireConfirmPhrase: true,
    checks: [],
  },
  {
    id: 'api-prod',
    name: 'API Prod',
    repo: 'acme/api-gateway',
    tagPattern: 'v*',
    branch: 'release/*',
    target: 'prod-api-cluster',
    effect: 'Rolling prod deployment.',
    actionType: 'workflow_dispatch',
    workflowId: 'deploy-prod.yml',
    requireConfirmPhrase: true,
    checks: [],
  },
];

test('matchProductionRule and annotateOpenPrsWithProductionImpact match branch and tag globs', () => {
  assert.equal(matchProductionRule(SAMPLE_RULES, { repo: 'acme/legal-docs', baseRef: 'main' })?.id, 'legal-edge');
  assert.equal(matchProductionRule(SAMPLE_RULES, { repo: 'acme/legal-docs', baseRef: 'dev' }), null);
  assert.equal(matchProductionRule(SAMPLE_RULES, { repo: 'acme/api-gateway', tag: 'v1.2.3' })?.id, 'api-prod');
  assert.equal(matchProductionRule(SAMPLE_RULES, { repo: 'acme/api-gateway', baseRef: 'release/2026-12' })?.id, 'api-prod');

  const pulls: OpenPrItem[] = [
    {
      repo: 'acme/legal-docs',
      number: 12,
      title: 'legal update',
      author: 'maya',
      draft: false,
      head_sha: 'abc123',
      head_ref: 'feat/oss',
      base_ref: 'main',
      html_url: 'https://git.example.com/acme/legal-docs/pulls/12',
      updated_at: '2026-12-27T00:00:00Z',
      already_reviewed: true,
    },
    {
      repo: 'acme/web-console',
      number: 4,
      title: 'ui tweak',
      author: 'alex',
      draft: false,
      head_sha: 'def456',
      head_ref: 'feat/ui',
      base_ref: 'main',
      html_url: 'https://git.example.com/acme/web-console/pulls/4',
      updated_at: '2026-12-27T00:00:00Z',
      already_reviewed: false,
    },
  ];
  const annotated = annotateOpenPrsWithProductionImpact(pulls, SAMPLE_RULES);
  assert.equal(annotated[0].production_impact?.target, 'edge-static-cdn');
  assert.equal(annotated[1].production_impact, undefined);
});

test('aggregateReleaseDecision differentiates blocking fail vs non-blocking warn', () => {
  assert.equal(aggregateReleaseDecision([]).decision, 'GO');
  assert.equal(
    aggregateReleaseDecision([
      { id: '1', name: 'a', type: 'command', status: 'pass', blocking: true, summary: 'ok', durationMs: 1 },
      { id: '2', name: 'b', type: 'command', status: 'fail', blocking: false, summary: 'opt', durationMs: 1 },
    ]).decision,
    'CONDITIONAL_GO',
  );
  const noGo = aggregateReleaseDecision([
    { id: '1', name: 'a', type: 'forgejo-issues', status: 'fail', blocking: true, summary: 'bad', durationMs: 1 },
    { id: '2', name: 'b', type: 'sql-migrations', status: 'warn', blocking: true, summary: 'warn', durationMs: 1 },
  ]);
  assert.equal(noGo.decision, 'NO_GO');
  assert.equal(noGo.blockers, 1);
  assert.equal(noGo.warnings, 1);
});

test('scanSqlMigrationsForRisks flags destructive DDL and ignores SQL comments', () => {
  const safe = scanSqlMigrationsForRisks([
    {
      path: 'V1__safe.sql',
      content: `-- DROP TABLE old_users;\n/* TRUNCATE TABLE temp_logs; */\nCREATE INDEX CONCURRENTLY idx_u ON users (email);\nALTER TABLE users ADD COLUMN nick TEXT NOT NULL DEFAULT '';`,
    },
  ]);
  assert.equal(safe.status, 'pass');

  const warn = scanSqlMigrationsForRisks([
    {
      path: 'V2__lock.sql',
      content: `CREATE INDEX idx_u ON users (email);\n`,
    },
  ]);
  assert.equal(warn.status, 'warn');

  const fail = scanSqlMigrationsForRisks([
    {
      path: 'V3__drop.sql',
      content: `ALTER TABLE users ADD COLUMN age INT NOT NULL;\nDROP COLUMN legacy_flag;\n`,
    },
  ]);
  assert.equal(fail.status, 'fail');
  assert.ok(fail.details.some((d) => d.includes('NOT NULL without DEFAULT')));
  assert.ok(fail.details.some((d) => d.includes('DROP COLUMN')));
});

test('runReleaseCheck command probe parses JSON output and enforces exit codes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-cmd-probe-'));
  const cfg = loadConfig({ overrides: { dataDir: tmpDir } });
  try {
    const jsonOk = await runReleaseCheck(
      cfg,
      SAMPLE_RULES[0],
      {
        id: 'probe-json',
        name: 'JSON Probe',
        type: 'command',
        command: `node -e "console.log(JSON.stringify({status:'warn',summary:'1 pending check',details:['item-1']}))"`,
      },
      { ref: 'main', prNumber: 12 },
    );
    assert.equal(jsonOk.status, 'warn');
    assert.equal(jsonOk.summary, '1 pending check');
    assert.deepEqual(jsonOk.details, ['item-1']);

    const exitFail = await runReleaseCheck(
      cfg,
      SAMPLE_RULES[0],
      {
        id: 'probe-fail',
        name: 'Fail Probe',
        type: 'command',
        command: 'exit 1',
      },
      { ref: 'main' },
    );
    assert.equal(exitFail.status, 'fail');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('approveAndExecuteRelease enforces confirmTarget, approval token, and NO_GO override guards', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-approve-'));
  const cfg = loadConfig({
    overrides: {
      dataDir: tmpDir,
      releaseApprovalToken: 'secret-token-123',
    },
  });
  const policy: ReleaseGatePolicyFile = { productionRules: SAMPLE_RULES };

  try {
    saveReleasePreflight(cfg.releasePreflightsPath, {
      preflightId: 'pf-1',
      ruleId: 'api-prod',
      ruleName: 'API Prod',
      repo: 'acme/api-gateway',
      ref: 'v1.4.0',
      target: 'prod-api-cluster',
      effect: 'Rolling prod deployment.',
      decision: 'NO_GO',
      blockers: 1,
      warnings: 0,
      checks: [],
      evaluatedAt: new Date().toISOString(),
      evaluatedBy: 'test',
    });

    await assert.rejects(
      () => approveAndExecuteRelease(cfg, policy, {
        ruleId: 'api-prod',
        action: 'approve_and_execute',
        actor: 'owner',
        reason: 'Valid long reason for rollout',
        confirmTarget: 'prod-api-cluster',
        approvalToken: 'wrong-token',
        overrideNoGo: true,
        dryRun: true,
      }),
      (err: unknown) => err instanceof ReleaseGateError && err.status === 403,
    );

    await assert.rejects(
      () => approveAndExecuteRelease(cfg, policy, {
        ruleId: 'api-prod',
        action: 'approve_and_execute',
        actor: 'owner',
        reason: 'Valid long reason for rollout',
        confirmTarget: 'wrong-target',
        approvalToken: 'secret-token-123',
        overrideNoGo: true,
        dryRun: true,
      }),
      (err: unknown) => err instanceof ReleaseGateError && err.status === 400,
    );

    await assert.rejects(
      () => approveAndExecuteRelease(cfg, policy, {
        ruleId: 'api-prod',
        action: 'approve_and_execute',
        actor: 'owner',
        reason: 'Valid long reason for rollout',
        confirmTarget: 'prod-api-cluster',
        approvalToken: 'secret-token-123',
        overrideNoGo: false,
        dryRun: true,
      }),
      (err: unknown) => err instanceof ReleaseGateError && err.status === 409,
    );

    const overrideRec = await approveAndExecuteRelease(cfg, policy, {
      ruleId: 'api-prod',
      ref: 'v1.4.0',
      action: 'approve_and_execute',
      actor: 'owner',
      reason: 'Emergency hotfix explicitly approved by incident lead',
      confirmTarget: 'prod-api-cluster',
      approvalToken: 'secret-token-123',
      overrideNoGo: true,
      dryRun: true,
    });
    assert.equal(overrideRec.executionStatus, 'dry_run');
    assert.equal(overrideRec.overrideNoGo, true);

    const rejected = await approveAndExecuteRelease(cfg, policy, {
      ruleId: 'api-prod',
      action: 'reject',
      actor: 'reviewer',
      reason: 'Wait for blocker resolution',
      approvalToken: 'secret-token-123',
      dryRun: true,
    });
    assert.equal(rejected.executionStatus, 'rejected');

    const audit = readReleaseAudit(10, cfg.releaseAuditPath);
    assert.equal(audit.length, 2);
    assert.equal(audit[0].executionStatus, 'rejected');
    assert.equal(audit[1].overrideNoGo, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('matchForgejoPipeline matches runs/tasks by commitSha, sorts jobs ascending, and classifies states', () => {
  const sha = 'abcdef1234567890abcdef1234567890abcdef12';
  const wait = matchForgejoPipeline({ workflow_runs: [] }, { workflow_runs: [] }, { commitSha: sha });
  assert.equal(wait.pipelineState, 'waiting');

  const ok = matchForgejoPipeline(
    { workflow_runs: [{ id: 10, index_in_repo: 5, workflow_id: 'deploy.yml', commit_sha: sha, status: 'success', duration: 9_000_000_000 }] },
    {
      workflow_runs: [
        { id: 102, name: 'rsync-edge', workflow_id: 'deploy.yml', run_number: 5, head_sha: sha, status: 'success' },
        { id: 101, name: 'validate', workflow_id: 'deploy.yml', run_number: 5, head_sha: sha, status: 'success' },
      ],
    },
    { commitSha: sha, deployWorkflows: ['deploy.yml'] },
  );
  assert.equal(ok.pipelineState, 'success');
  assert.deepEqual(ok.jobs.map((j) => j.id), [101, 102]);
  assert.equal(ok.workflowRun?.durationMs, 9000);

  const fail = matchForgejoPipeline(
    { workflow_runs: [{ id: 11, index_in_repo: 6, workflow_id: 'deploy.yml', commit_sha: sha, status: 'success' }] },
    { workflow_runs: [{ id: 111, name: 'rsync-edge', workflow_id: 'deploy.yml', run_number: 6, head_sha: sha, status: 'failure' }] },
    { commitSha: sha, deployWorkflows: ['deploy.yml'] },
  );
  assert.equal(fail.pipelineState, 'failed');
});

test('evaluatePostDeployCheck detects matching fields and flags baseline drift', async () => {
  const ok = await evaluatePostDeployCheck(
    { id: 'h1', name: 'Health', url: 'https://api.example.com/healthz', expectJsonField: 'status' },
    async () => ({ status: 200, body: JSON.stringify({ status: 'ok' }), durationMs: 10 }),
  );
  assert.equal(ok.status, 'pass');

  const drift = await evaluatePostDeployCheck(
    {
      id: 'm1',
      name: 'Manifest Drift',
      url: 'https://legal.example.com/manifest.json',
      expectJsonField: 'published_at',
      compareWithUrl: 'https://legal-staging.example.com/manifest.json',
    },
    async (spec) => ({
      status: 200,
      body: JSON.stringify({ published_at: spec.url.includes('staging') ? '2026-12-27' : '2026-12-03' }),
      durationMs: 15,
    }),
  );
  assert.equal(drift.status, 'fail');
  assert.match(drift.summary, /drifted/);
});

test('approveAndExecuteRelease supports approve_ack without PR number and persists 6-stage run', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-ack-'));
  const cfg = loadConfig({ overrides: { dataDir: tmpDir } });
  const policy: ReleaseGatePolicyFile = { productionRules: SAMPLE_RULES };
  try {
    const rec = await approveAndExecuteRelease(cfg, policy, {
      ruleId: 'legal-edge',
      prNumber: null,
      action: 'approve_ack',
      actor: 'owner',
      reason: 'Manual tag release acknowledgment',
      confirmTarget: 'edge-static-cdn',
      dryRun: false,
    });
    assert.equal(rec.executionStatus, 'recorded');
    const runs = readReleaseRuns(cfg.releaseRunsPath);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].closedStatus, 'recorded');
    assert.equal(runs[0].stages.length, 6);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
