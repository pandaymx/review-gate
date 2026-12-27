import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { getDemoReleasePolicy, seedDemoWorkspace } from '../src/demo.ts';
import { EMBEDDED_ASSETS } from '../src/embedded-assets.ts';
import { createReviewGateServer } from '../src/server.ts';

test('embedded assets stay synced with public directory', () => {
  const publicDir = path.resolve(process.cwd(), 'public');
  for (const file of ['index.html', 'styles.css', 'app.js']) {
    const onDisk = fs.readFileSync(path.join(publicDir, file), 'utf8');
    assert.equal(EMBEDDED_ASSETS[file], onDisk, `embedded asset ${file} is out of sync; run bun run sync:assets`);
  }
});

test('server enforces internal IP guard, HMAC webhook auth, SSE stream, and mock trigger workflow', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-server-'));
  const webhookSecret = 'whsec-unit-test';
  const cfg = loadConfig({
    overrides: {
      dataDir: tmpDir,
      runnerType: 'mock',
      mockRunnerDelayMs: 0,
      webhookSecret,
      forgejoOrg: 'acme',
    },
  });
  const demoOpenPrs = seedDemoWorkspace(tmpDir);
  const handle = createReviewGateServer(cfg, {
    demoMode: true,
    demoOpenPrs,
    releasePolicy: getDemoReleasePolicy(),
  });
  await new Promise<void>((resolve) => handle.server.listen(0, '127.0.0.1', () => resolve()));
  const addr = handle.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Local read-only routes allowed
    const rootResp = await fetch(`${baseUrl}/`);
    assert.equal(rootResp.status, 200);
    assert.match(await rootResp.text(), /Review Gate/);

    const healthResp = await fetch(`${baseUrl}/healthz`);
    assert.equal(healthResp.status, 200);
    const healthJson = await healthResp.json() as { status: string; runnerType: string; demoMode: boolean };
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.runnerType, 'mock');
    assert.equal(healthJson.demoMode, true);

    const dashResp = await fetch(`${baseUrl}/api/v1/dashboard`);
    assert.equal(dashResp.status, 200);
    const dashJson = await dashResp.json() as { stats: { totalRuns: number } };
    assert.equal(dashJson.stats.totalRuns, 5);

    // 2. Public forwarded headers rejected with 403 across static & read-only routes
    for (const p of ['/', '/healthz', '/api/v1/dashboard', '/api/v1/reviews/recent', '/api/v1/open-prs', '/api/v1/stream', '/api/v1/reports/test.md', '/api/v1/release/overview', '/api/v1/release/runs']) {
      const blocked = await fetch(`${baseUrl}${p}`, {
        headers: { 'X-Forwarded-For': '203.0.113.9' },
      });
      assert.equal(blocked.status, 403, `expected 403 for ${p} with public X-Forwarded-For`);
    }
    const blockedSync = await fetch(`${baseUrl}/api/v1/release/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9' },
      body: JSON.stringify({ approvalId: 'demo-rel-001' }),
    });
    assert.equal(blockedSync.status, 403);
    const blockedApprove = await fetch(`${baseUrl}/api/v1/release/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9' },
      body: JSON.stringify({ ruleId: 'legal-edge-prod' }),
    });
    assert.equal(blockedApprove.status, 403);
    const blockedMultiHop = await fetch(`${baseUrl}/api/v1/dashboard`, {
      headers: { 'X-Forwarded-For': '203.0.113.9, 100.64.10.20' },
    });
    assert.equal(blockedMultiHop.status, 403);
    const blockedRealIp = await fetch(`${baseUrl}/api/v1/dashboard`, {
      headers: { 'X-Real-IP': '203.0.113.9' },
    });
    assert.equal(blockedRealIp.status, 403);

    // 3. Tailscale forwarded headers allowed
    const tsAllowed = await fetch(`${baseUrl}/api/v1/dashboard`, {
      headers: { 'X-Forwarded-For': '100.64.10.20', 'X-Real-IP': '100.64.10.20' },
    });
    assert.equal(tsAllowed.status, 200);

    // 4. SSE snapshot works
    const sseResp = await fetch(`${baseUrl}/api/v1/stream`, { signal: AbortSignal.timeout(2000) });
    assert.equal(sseResp.status, 200);
    const reader = sseResp.body?.getReader();
    assert.ok(reader);
    const firstChunk = await reader.read();
    const sseText = new TextDecoder().decode(firstChunk.value);
    assert.match(sseText, /^event: snapshot\ndata: /);
    await reader.cancel();

    // 5. Webhook HMAC authentication (401 on bad signature, 200 pong on valid ping)
    const pingBody = JSON.stringify({ zen: 'keep it simple' });
    const badWh = await fetch(`${baseUrl}/api/v1/webhooks/forgejo/pr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forgejo-event': 'ping' },
      body: pingBody,
    });
    assert.equal(badWh.status, 401);

    const goodSig = crypto.createHmac('sha256', webhookSecret).update(pingBody).digest('hex');
    const goodWh = await fetch(`${baseUrl}/api/v1/webhooks/forgejo/pr`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-forgejo-event': 'ping',
        'x-forgejo-signature': goodSig,
      },
      body: pingBody,
    });
    assert.equal(goodWh.status, 200);
    const pingRes = await goodWh.json() as { status: string };
    assert.equal(pingRes.status, 'pong');

    // 6. Manual dry-run trigger completes and exposes report
    const trigResp = await fetch(`${baseUrl}/api/v1/trigger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'acme/api-gateway', pr: 42, dryRun: true }),
    });
    assert.equal(trigResp.status, 202);
    const trigJson = await trigResp.json() as { report_file: string };
    assert.ok(trigJson.report_file);

    let reportReady = false;
    for (let i = 0; i < 30; i += 1) {
      const r = await fetch(`${baseUrl}/api/v1/reports/${encodeURIComponent(trigJson.report_file)}`);
      if (r.status === 200) {
        const text = await r.text();
        assert.match(text, /VERDICT: REQUEST_CHANGES/);
        reportReady = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(reportReady, true, 'expected mock review report to become readable');

    // 7. Release Gate endpoints annotate production PRs, run preflight, and audit approvals
    const openResp = await fetch(`${baseUrl}/api/v1/open-prs`);
    assert.equal(openResp.status, 200);
    const openJson = await openResp.json() as { pulls: Array<{ repo: string; production_impact?: { target: string } }> };
    const legalPr = openJson.pulls.find((p) => p.repo === 'acme/legal-docs');
    assert.equal(legalPr?.production_impact?.target, 'edge-static-cdn');

    const pfResp = await fetch(`${baseUrl}/api/v1/release/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ruleId: 'legal-edge-prod', prNumber: 12 }),
    });
    assert.equal(pfResp.status, 200);
    const pfJson = await pfResp.json() as { decision: string };
    assert.equal(pfJson.decision, 'GO');

    const badConfirm = await fetch(`${baseUrl}/api/v1/release/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ruleId: 'legal-edge-prod',
        prNumber: 12,
        action: 'approve_and_execute',
        actor: 'owner',
        reason: 'Ready to publish legal update',
        confirmTarget: 'wrong-name',
        dryRun: true,
      }),
    });
    assert.equal(badConfirm.status, 400);

    const goodApprove = await fetch(`${baseUrl}/api/v1/release/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ruleId: 'legal-edge-prod',
        prNumber: 12,
        action: 'approve_and_execute',
        actor: 'owner',
        reason: 'Verified static manifest and licenses',
        confirmTarget: 'edge-static-cdn',
        dryRun: true,
      }),
    });
    assert.equal(goodApprove.status, 200);
    const approveJson = await goodApprove.json() as { executionStatus: string };
    assert.equal(approveJson.executionStatus, 'dry_run');

    const ovResp = await fetch(`${baseUrl}/api/v1/release/overview`);
    assert.equal(ovResp.status, 200);
    const ovJson = await ovResp.json() as { summary: { rulesCount: number; totalApprovals: number; verified: number; verifyWarn: number } };
    assert.equal(ovJson.summary.rulesCount, 2);
    assert.equal(ovJson.summary.totalApprovals, 3);
    assert.equal(ovJson.summary.verified, 1);
    assert.equal(ovJson.summary.verifyWarn, 1);

    const runsResp = await fetch(`${baseUrl}/api/v1/release/runs`);
    assert.equal(runsResp.status, 200);
    const runsJson = await runsResp.json() as { runs: Array<{ approvalId: string }> };
    assert.ok(runsJson.runs.some((r) => r.approvalId === 'demo-rel-003'));

    const syncResp = await fetch(`${baseUrl}/api/v1/release/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalId: 'demo-rel-003' }),
    });
    assert.equal(syncResp.status, 200);
    const syncJson = await syncResp.json() as { closedStatus: string };
    assert.equal(syncJson.closedStatus, 'verify_warn');
  } finally {
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
