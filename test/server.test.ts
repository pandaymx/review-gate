import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { seedDemoWorkspace } from '../src/demo.ts';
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
  const handle = createReviewGateServer(cfg, { demoMode: true, demoOpenPrs });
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
    for (const p of ['/', '/healthz', '/api/v1/dashboard', '/api/v1/reviews/recent', '/api/v1/open-prs', '/api/v1/stream', '/api/v1/reports/test.md']) {
      const blocked = await fetch(`${baseUrl}${p}`, {
        headers: { 'X-Forwarded-For': '203.0.113.9' },
      });
      assert.equal(blocked.status, 403, `expected 403 for ${p} with public X-Forwarded-For`);
    }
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
  } finally {
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
