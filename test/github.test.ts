import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  extractFindingAnnotations,
  formatWorkflowAnnotation,
  recoverPreviousReviewFromComments,
  resolveCiContextFromEnv,
  runCiReview,
} from '../src/ci.ts';
import { formatVisualPrComment, linkifyCodeLocations } from '../src/comment.ts';
import { loadConfig } from '../src/config.ts';
import {
  fetchCompareDelta,
  fetchPrContext,
  listOpenPrs,
  normalizeRepo,
  postCommitStatus,
  postIdempotentComment,
} from '../src/forgejo.ts';
import {
  clearGitHubCache,
  fetchGitHubJobLog,
  fetchGitHubPipelineStatus,
  sanitizeAndFormatJobLog,
} from '../src/providers/github.ts';
import {
  approveAndExecuteRelease,
  runReleasePreflight,
  saveReleaseRun,
} from '../src/release.ts';
import { createReviewGateServer } from '../src/server.ts';
import type { ReleaseGatePolicyFile, ReleaseRunRecord, ReviewRunner } from '../src/types.ts';

function startServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; baseUrl: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(payload));
}

function signHmac(secret: string, body: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
}

test('config applies GitHub REST v3 defaults, GITHUB_TOKEN fallback, and pollIntervalSeconds clamping', () => {
  const cfg = loadConfig({
    env: {
      GIT_PROVIDER: 'github',
      GITHUB_TOKEN: 'ghp_test_token',
      GITHUB_REPOSITORY_OWNER: 'pandaymx',
      POLL_INTERVAL_SECONDS: '5',
    },
    envFile: '/nonexistent/.env',
  });
  assert.equal(cfg.gitProvider, 'github');
  assert.equal(cfg.gitBaseUrl, 'https://api.github.com');
  assert.equal(cfg.gitPublicBaseUrl, 'https://github.com');
  assert.equal(cfg.gitToken, 'ghp_test_token');
  assert.equal(cfg.gitOrg, 'pandaymx');
  assert.equal(cfg.pollIntervalSeconds, 15);

  const norm = normalizeRepo('https://github.com/pandaymx/review-gate/pull/42');
  assert.equal(norm.provider, 'github');
  assert.equal(norm.fullRepo, 'pandaymx/review-gate');
  assert.equal(norm.prFromUrl, 42);
});

test('GitHub comment formatting uses /blob and /pull links', () => {
  const linked = linkifyCodeLocations('Check `src/app.ts:12-18` carefully.', {
    publicBaseUrl: 'https://github.com',
    fullRepo: 'pandaymx/demo',
    headSha: 'abcdef1234567890',
    provider: 'github',
  });
  assert.equal(
    linked,
    'Check [`src/app.ts:12-18`](https://github.com/pandaymx/demo/blob/abcdef1234567890/src/app.ts#L12-L18) carefully.',
  );

  const visual = formatVisualPrComment({
    fullRepo: 'pandaymx/demo',
    prNumber: 7,
    headSha: '',
    verdict: 'APPROVE',
    body: 'Clean PR.',
    publicBaseUrl: 'https://github.com',
    provider: 'github',
  });
  assert.ok(visual.includes('https://github.com/pandaymx/demo/pull/7'));
  assert.ok(visual.includes('> [!TIP]'));
});

test('GitHub REST v3 full protocol: open PRs fallback, 406 diff fallback, compare, status, comment archival, APPROVE/422 reviews, release gate & ETag 304', async () => {
  clearGitHubCache();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-gh-'));
  const statusPayloads: Array<Record<string, unknown>> = [];
  const reviewPayloads: Array<Record<string, unknown>> = [];
  const comments: Array<{ id: number; body: string; html_url: string }> = [];
  let nextCommentId = 100;
  let force422Review = false;
  let runsCalls = 0;
  let jobsCalls = 0;
  let mergeCalled = false;
  let dispatchCalled = false;

  const mock = await startServer((req, body, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const accept = String(req.headers.accept || '');
    const ifNoneMatch = String(req.headers['if-none-match'] || '');

    if (req.method === 'GET' && reqUrl.pathname === '/user') {
      sendJson(res, 200, { login: 'rg-bot' });
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/orgs/pandaymx/repos') {
      sendJson(res, 404, { message: 'Not Found' });
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/users/pandaymx/repos') {
      sendJson(res, 200, [
        { full_name: 'pandaymx/demo', archived: false, open_issues_count: 2 },
        { full_name: 'pandaymx/archived', archived: true, open_issues_count: 5 },
      ]);
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/pulls') {
      sendJson(res, 200, [
        {
          number: 9,
          title: 'feat: github provider',
          draft: false,
          html_url: 'https://github.com/pandaymx/demo/pull/9',
          updated_at: '2026-12-31T10:00:00Z',
          user: { login: 'alice' },
          head: { sha: '2222222222222222222222222222222222222222', ref: 'feat/gh' },
          base: { ref: 'main' },
        },
      ]);
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/pulls/9') {
      if (accept.includes('v3.diff')) {
        sendJson(res, 406, { message: 'Sorry, the diff exceeded the maximum number of lines' });
        return;
      }
      sendJson(res, 200, {
        number: 9,
        title: 'feat: github provider',
        body: 'Implements GitHub REST v3.',
        state: 'open',
        merged: false,
        draft: false,
        html_url: 'https://github.com/pandaymx/demo/pull/9',
        updated_at: '2026-12-31T10:00:00Z',
        changed_files: 1,
        additions: 3,
        deletions: 1,
        user: { login: 'alice' },
        head: { sha: '2222222222222222222222222222222222222222', ref: 'feat/gh' },
        base: { ref: 'main' },
      });
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/pulls/9/files') {
      sendJson(res, 200, [
        {
          filename: 'src/index.ts',
          status: 'modified',
          additions: 3,
          deletions: 1,
          patch: '@@ -1 +1,3 @@\n-old\n+new\n+line2\n+line3',
        },
      ]);
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/pulls/9/commits') {
      sendJson(res, 200, [
        { sha: '2222222222222222222222222222222222222222', commit: { message: 'feat: add provider' }, author: { login: 'alice' } },
      ]);
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/pulls/9/reviews') {
      sendJson(res, 200, reviewPayloads.map((p, idx) => ({
        id: 500 + idx,
        user: { login: 'rg-bot' },
        state: p.event === 'APPROVE' ? 'APPROVED' : p.event,
        commit_id: p.commit_id,
      })));
      return;
    }
    if (req.method === 'POST' && reqUrl.pathname === '/repos/pandaymx/demo/pulls/9/reviews') {
      if (force422Review) {
        sendJson(res, 422, { message: 'Unprocessable Entity: cannot review own PR' });
        return;
      }
      const parsed = JSON.parse(body) as Record<string, unknown>;
      reviewPayloads.push(parsed);
      sendJson(res, 200, { id: 600 + reviewPayloads.length, state: parsed.event });
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/issues/9/comments') {
      sendJson(res, 200, comments);
      return;
    }
    if (req.method === 'POST' && reqUrl.pathname === '/repos/pandaymx/demo/issues/9/comments') {
      const parsed = JSON.parse(body) as { body: string };
      const cm = {
        id: nextCommentId++,
        body: parsed.body,
        html_url: `https://github.com/pandaymx/demo/pull/9#issuecomment-${nextCommentId - 1}`,
      };
      comments.push(cm);
      sendJson(res, 201, cm);
      return;
    }
    if (req.method === 'PATCH' && reqUrl.pathname.startsWith('/repos/pandaymx/demo/issues/comments/')) {
      const id = Number(reqUrl.pathname.split('/').pop());
      const parsed = JSON.parse(body) as { body: string };
      const existing = comments.find((c) => c.id === id);
      if (existing) existing.body = parsed.body;
      sendJson(res, 200, existing || { id });
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname.startsWith('/repos/pandaymx/demo/compare/')) {
      sendJson(res, 200, {
        total_commits: 1,
        commits: [
          {
            sha: '2222222222222222222222222222222222222222',
            author: { login: 'alice' },
            commit: { message: 'fix: tighten guard', committer: { date: '2026-12-31T10:00:00Z' } },
          },
        ],
        files: [
          { filename: 'src/index.ts', status: 'modified', patch: '@@ -1 +1 @@\n-bad\n+good' },
        ],
      });
      return;
    }
    if (req.method === 'POST' && reqUrl.pathname.startsWith('/repos/pandaymx/demo/statuses/')) {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      statusPayloads.push(parsed);
      sendJson(res, 201, { id: 901, state: parsed.state });
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/issues') {
      sendJson(res, 200, [
        { number: 1, title: 'Real blocker issue', labels: [{ name: 'pre-prod' }] },
        { number: 2, title: 'PR disguised as issue', labels: [{ name: 'pre-prod' }], pull_request: { url: 'x' } },
      ]);
      return;
    }
    if (req.method === 'PUT' && reqUrl.pathname === '/repos/pandaymx/demo/pulls/9/merge') {
      mergeCalled = true;
      sendJson(res, 200, { merged: true, sha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' });
      return;
    }
    if (req.method === 'POST' && reqUrl.pathname === '/repos/pandaymx/demo/actions/workflows/deploy.yml/dispatches') {
      dispatchCalled = true;
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/actions/runs') {
      runsCalls += 1;
      if (ifNoneMatch === '"runs-etag-1"') {
        res.writeHead(304);
        res.end();
        return;
      }
      sendJson(
        res,
        200,
        {
          workflow_runs: [
            {
              id: 777,
              run_number: 12,
              name: 'Deploy Prod',
              path: '.github/workflows/deploy.yml',
              head_sha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
              status: 'completed',
              conclusion: 'failure',
              html_url: 'https://github.com/pandaymx/demo/actions/runs/777',
              run_started_at: '2026-12-31T10:00:00Z',
              updated_at: '2026-12-31T10:00:25Z',
            },
          ],
        },
        { ETag: '"runs-etag-1"' },
      );
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/actions/runs/777/jobs') {
      jobsCalls += 1;
      if (ifNoneMatch === '"jobs-etag-1"') {
        res.writeHead(304);
        res.end();
        return;
      }
      sendJson(
        res,
        200,
        {
          jobs: [
            {
              id: 888,
              name: 'deploy',
              status: 'completed',
              conclusion: 'failure',
              html_url: 'https://github.com/pandaymx/demo/actions/runs/777/job/888',
              started_at: '2026-12-31T10:00:01Z',
              completed_at: '2026-12-31T10:00:24Z',
              steps: [
                { number: 1, name: 'Checkout', status: 'completed', conclusion: 'success', started_at: '2026-12-31T10:00:01Z', completed_at: '2026-12-31T10:00:03Z' },
                { number: 2, name: 'Rollout', status: 'completed', conclusion: 'failure', started_at: '2026-12-31T10:00:04Z', completed_at: '2026-12-31T10:00:24Z' },
              ],
            },
          ],
        },
        { ETag: '"jobs-etag-1"' },
      );
      return;
    }

    sendJson(res, 404, { message: `unexpected ${req.method} ${reqUrl.pathname}` });
  });

  const cfg = loadConfig({
    envFile: '/nonexistent/.env',
    overrides: {
      dataDir: tmpDir,
      gitProvider: 'github',
      gitBaseUrl: mock.baseUrl,
      gitPublicBaseUrl: 'https://github.com',
      gitToken: 'ghp_mock_token',
      gitOrg: 'pandaymx',
    },
  });

  try {
    // 1. Personal account fallback (/orgs 404 -> /users)
    const openPrs = await listOpenPrs(cfg, { org: 'pandaymx' });
    assert.equal(openPrs.length, 1);
    assert.equal(openPrs[0].repo, 'pandaymx/demo');

    // 2. PR context with 406 diff fallback to files[].patch
    const prCtx = await fetchPrContext(cfg, { repoInput: 'pandaymx/demo', prNumber: 9 });
    assert.equal(prCtx.provider, 'github');
    assert.ok(prCtx.diff.includes('diff --git a/src/index.ts b/src/index.ts'));
    assert.ok(prCtx.diff.includes('+line3'));

    // 3. Compare delta
    const delta = await fetchCompareDelta(cfg, {
      repoInput: 'pandaymx/demo',
      baseSha: '1111111111111111111111111111111111111111',
      headSha: '2222222222222222222222222222222222222222',
    });
    assert.equal(delta.ok, true);
    assert.ok((delta.deltaDiff || '').includes('+good'));

    // 4. Commit status: warning maps to success and omits empty target_url
    await postCommitStatus(cfg, {
      repoInput: 'pandaymx/demo',
      sha: '2222222222222222222222222222222222222222',
      state: 'warning',
      description: 'non-blocking note',
      targetUrl: '',
    });
    assert.equal(statusPayloads[0].state, 'success');
    assert.equal('target_url' in statusPayloads[0], false);

    // 5. Round 1 REQUEST_CHANGES, Round 2 archives Round 1 and posts APPROVE (not APPROVED)
    const r1 = await postIdempotentComment(cfg, {
      repoInput: 'pandaymx/demo',
      prNumber: 9,
      headSha: '1111111111111111111111111111111111111111',
      verdict: 'REQUEST_CHANGES',
      submitReview: true,
      body: '<!-- REVIEW_SUMMARY\nVERDICT: REQUEST_CHANGES\nCOUNTS: Blocker=1 High=0 Medium=0 Low=0\n-->\nFix bug.',
    });
    assert.equal(r1.round, 1);
    assert.equal(r1.review_action, 'request_changes');
    assert.equal(reviewPayloads[0].event, 'REQUEST_CHANGES');

    const r2 = await postIdempotentComment(cfg, {
      repoInput: 'pandaymx/demo',
      prNumber: 9,
      headSha: '2222222222222222222222222222222222222222',
      verdict: 'APPROVE',
      submitReview: true,
      body: '<!-- REVIEW_SUMMARY\nVERDICT: APPROVE\nCOUNTS: Blocker=0 High=0 Medium=0 Low=0\n-->\nLooks good.',
    });
    assert.equal(r2.round, 2);
    assert.equal(r2.archived_comment_id, 100);
    assert.equal(r2.review_action, 'unblock_approve');
    assert.equal(reviewPayloads[1].event, 'APPROVE');
    assert.ok(comments[0].body.includes('REVIEW_GATE_ARCHIVED_ROUND'));

    // 6. Graceful 422 skip on formal review
    force422Review = true;
    const r3 = await postIdempotentComment(cfg, {
      repoInput: 'pandaymx/demo',
      prNumber: 9,
      headSha: '3333333333333333333333333333333333333333',
      verdict: 'REQUEST_CHANGES',
      submitReview: true,
      body: '<!-- REVIEW_SUMMARY\nVERDICT: REQUEST_CHANGES\nCOUNTS: Blocker=1 High=0 Medium=0 Low=0\n-->\nSelf PR.',
    });
    assert.equal(r3.review_action, 'skipped_422');

    // 7. Release gate: git-issues filters PRs, merge_pr, workflow_dispatch
    const policy: ReleaseGatePolicyFile = {
      version: 1,
      productionRules: [
        {
          id: 'gh-prod-merge',
          name: 'GH Prod Merge',
          repo: 'pandaymx/demo',
          branch: 'main',
          target: 'prod-gh',
          effect: 'Merges PR and triggers deploy.',
          actionType: 'merge_pr',
          deployWorkflows: ['deploy.yml'],
          checks: [{ id: 'issues', name: 'Issues', type: 'git-issues', required: true }],
        },
        {
          id: 'gh-prod-dispatch',
          name: 'GH Prod Dispatch',
          repo: 'pandaymx/demo',
          branch: 'main',
          target: 'prod-gh-wf',
          effect: 'Dispatches deploy.yml',
          actionType: 'workflow_dispatch',
          workflowId: 'deploy.yml',
        },
      ],
    };
    const pf = await runReleasePreflight(cfg, policy, { ruleId: 'gh-prod-merge', prNumber: 9 });
    assert.equal(pf.decision, 'NO_GO');
    assert.equal(pf.checks[0].details?.length, 1);

    const mergeRec = await approveAndExecuteRelease(cfg, policy, {
      ruleId: 'gh-prod-merge',
      prNumber: 9,
      action: 'approve_and_execute',
      actor: 'owner',
      reason: 'Emergency verified fix overriding pre-prod issue.',
      confirmTarget: 'prod-gh',
      overrideNoGo: true,
    });
    assert.equal(mergeCalled, true);
    assert.equal(mergeRec.mergeCommitSha, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef');

    await approveAndExecuteRelease(cfg, policy, {
      ruleId: 'gh-prod-dispatch',
      ref: 'main',
      action: 'approve_and_execute',
      actor: 'owner',
      reason: 'Manual workflow dispatch verification.',
      confirmTarget: 'prod-gh-wf',
    });
    assert.equal(dispatchCalled, true);

    // 8. Pipeline status maps status+conclusion+steps[] and reuses ETag 304 cache
    const pl1 = await fetchGitHubPipelineStatus(cfg, 'pandaymx/demo', {
      commitSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      deployWorkflows: ['deploy.yml'],
    });
    assert.equal(pl1.pipelineState, 'failed');
    assert.equal(pl1.jobs[0].steps?.length, 2);
    assert.equal(pl1.jobs[0].hasLogs, true);

    const pl2 = await fetchGitHubPipelineStatus(cfg, 'pandaymx/demo', {
      commitSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      deployWorkflows: ['deploy.yml'],
    });
    assert.equal(pl2.pipelineState, 'failed');
    assert.equal(runsCalls, 2);
    assert.equal(jobsCalls, 2);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('fetchGitHubJobLog strips Authorization on 302 redirect, sanitizes ANSI/secrets, handles 404, and serves HTTP endpoint', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-gh-log-'));
  let blobSawAuthHeader = false;
  let blobServerRef: { baseUrl: string; close: () => Promise<void> } | null = null;

  const blobServer = await startServer((req, _body, res) => {
    if (req.headers.authorization) blobSawAuthHeader = true;
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end([
      '##[group]Deploy step',
      '\x1b[32mStarting deploy with token ghp_1234567890abcdef123456\x1b[0m',
      'Authorization: Bearer secret_token_value_1234567890',
      '##[error]Rollout failed with exit code 1',
      '##[endgroup]',
    ].join('\n'));
  });
  blobServerRef = blobServer;

  const apiServer = await startServer((req, _body, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/repos/pandaymx/demo/actions/jobs/501/logs') {
      res.writeHead(302, { Location: `${blobServerRef!.baseUrl}/blob-log.txt` });
      res.end();
      return;
    }
    if (reqUrl.pathname === '/repos/pandaymx/demo/actions/jobs/502/logs') {
      res.writeHead(404);
      res.end();
      return;
    }
    sendJson(res, 404, { message: 'not found' });
  });

  const cfg = loadConfig({
    envFile: '/nonexistent/.env',
    overrides: {
      dataDir: tmpDir,
      gitProvider: 'github',
      gitBaseUrl: apiServer.baseUrl,
      gitPublicBaseUrl: 'https://github.com',
      gitToken: 'ghp_api_only_token',
      gitOrg: 'pandaymx',
      webhookSecret: 'gh-wh-secret',
      runnerType: 'mock',
      mockRunnerDelayMs: 0,
    },
  });

  const seededRun: ReleaseRunRecord = {
    runId: 'rel-log-1',
    approvalId: 'rel-log-1',
    ruleId: 'gh-prod',
    ruleName: 'GH Prod',
    repo: 'pandaymx/demo',
    prNumber: 9,
    ref: 'main',
    headSha: 'abc',
    mergeCommitSha: 'def',
    target: 'prod',
    action: 'approve_and_execute',
    actor: 'owner',
    reason: 'test log endpoint',
    dryRun: false,
    decisionAtApproval: 'GO',
    closedStatus: 'deploy_failed',
    currentStage: 'closed',
    stages: [],
    workflowRun: null,
    jobs: [
      { id: 501, name: 'deploy', workflowId: 'deploy.yml', runNumber: 1, status: 'failure', url: 'https://github.com/pandaymx/demo/actions/runs/1', startedAt: '', updatedAt: '', durationMs: 1000, hasLogs: true },
    ],
    verifyResults: [],
    events: [],
    startedAt: '2026-12-31T10:00:00Z',
    updatedAt: '2026-12-31T10:00:05Z',
    finishedAt: '2026-12-31T10:00:05Z',
  };
  saveReleaseRun(cfg.releaseRunsPath, seededRun);

  const handle = createReviewGateServer(cfg);
  await new Promise<void>((resolve) => handle.server.listen(0, '127.0.0.1', resolve));
  const addr = handle.server.address();
  const srvUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  try {
    // Direct sanitizer check
    const sanitized = sanitizeAndFormatJobLog('\x1b[31mFAIL\x1b[0m github_pat_1234567890abcdefghij');
    assert.ok(!sanitized.excerpt.includes('\x1b['));
    assert.ok(sanitized.excerpt.includes('[REDACTED_GH_PAT]'));

    // 302 redirect strips Authorization
    const logRes = await fetchGitHubJobLog(cfg, 'pandaymx/demo', 501, { jobName: 'deploy', status: 'failure' });
    assert.equal(blobSawAuthHeader, false);
    assert.equal(logRes.available, true);
    assert.ok(logRes.excerpt.includes('[REDACTED_GH_TOKEN]'));
    assert.ok(logRes.excerpt.includes('[REDACTED_TOKEN]'));
    assert.equal(logRes.errorLines.length, 1);

    // 404 returns available=false
    const pendingRes = await fetchGitHubJobLog(cfg, 'pandaymx/demo', 502, { jobName: 'build', status: 'running' });
    assert.equal(pendingRes.available, false);
    assert.ok(pendingRes.note);

    // HTTP job log endpoint guarded by internal IP check
    const okResp = await fetch(`${srvUrl}/api/v1/release/runs/rel-log-1/jobs/501/log`);
    assert.equal(okResp.status, 200);
    const okJson = await okResp.json() as { available: boolean; jobId: number; errorLines: number[] };
    assert.equal(okJson.available, true);
    assert.equal(okJson.jobId, 501);
    assert.equal(okJson.errorLines.length, 1);

    const blockedResp = await fetch(`${srvUrl}/api/v1/release/runs/rel-log-1/jobs/501/log`, {
      headers: { 'X-Forwarded-For': '8.8.8.8' },
    });
    assert.equal(blockedResp.status, 403);

    // Webhook /api/v1/webhooks/github/pr accepts GitHub "synchronize" (without trailing d)
    const whBody = JSON.stringify({
      action: 'synchronize',
      repository: { full_name: 'pandaymx/demo' },
      pull_request: {
        number: 15,
        draft: false,
        title: 'fix: sync event',
        html_url: 'https://github.com/pandaymx/demo/pull/15',
        head: { sha: '4444444444444444444444444444444444444444', ref: 'fix/sync' },
        base: { ref: 'main' },
        user: { login: 'bob' },
      },
    });
    const whResp = await fetch(`${srvUrl}/api/v1/webhooks/github/pr`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'pull_request',
        'X-Hub-Signature-256': signHmac('gh-wh-secret', whBody),
        'X-Review-Gate-Dry-Run': 'true',
      },
      body: whBody,
    });
    assert.equal(whResp.status, 202);
    const whJson = await whResp.json() as { status: string; pr: number };
    assert.equal(whJson.status, 'accepted');
    assert.equal(whJson.pr, 15);
  } finally {
    await handle.close();
    await apiServer.close();
    await blobServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('review-gate ci: stateless comment recovery, annotations, GITHUB_STEP_SUMMARY, and failOnBlocker', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-ci-'));
  const eventPath = path.join(tmpDir, 'event.json');
  const summaryPath = path.join(tmpDir, 'step-summary.md');
  fs.writeFileSync(eventPath, JSON.stringify({
    action: 'synchronize',
    repository: { full_name: 'pandaymx/demo' },
    pull_request: {
      number: 21,
      title: 'feat: ci review',
      draft: false,
      html_url: 'https://github.com/pandaymx/demo/pull/21',
      head: { sha: '2222222222222222222222222222222222222222', ref: 'feat/ci' },
      base: { ref: 'main' },
      user: { login: 'dev' },
    },
  }), 'utf8');

  const parsedCtx = resolveCiContextFromEnv({ GITHUB_EVENT_PATH: eventPath });
  assert.equal(parsedCtx.repo, 'pandaymx/demo');
  assert.equal(parsedCtx.prNumber, 21);

  const sampleMd = [
    '<!-- REVIEW_SUMMARY',
    'VERDICT: REQUEST_CHANGES',
    'COUNTS: Blocker=1 High=0 Medium=1 Low=0',
    '-->',
    '### Blocker',
    '- `src/auth/token.ts:42` Missing signature check%50\nnext line',
    '### Medium',
    '- `src/api/client.ts:18` Add timeout guard',
  ].join('\n');
  const anns = extractFindingAnnotations(sampleMd);
  assert.equal(anns.length, 2);
  assert.equal(anns[0].level, 'error');
  assert.equal(anns[1].level, 'warning');
  const formatted = formatWorkflowAnnotation(anns[0]);
  assert.ok(formatted.startsWith('::error file=src/auth/token.ts,line=42,'));
  assert.ok(formatted.includes('%2550'));

  const recovered = recoverPreviousReviewFromComments(
    [
      {
        id: 10,
        body: '<!-- review-gate:v1 repo=pandaymx/demo pr=21 sha=111111111111 round=1 -->\n<!-- REVIEW_SUMMARY\nVERDICT: REQUEST_CHANGES\nCOUNTS: Blocker=1 High=0 Medium=0 Low=0\n-->\nOld findings.',
      },
    ],
    { repo: 'pandaymx/demo', prNumber: 21, markerPrefix: '<!-- review-gate:v1', tempDir: tmpDir },
  );
  assert.equal(recovered.prevReportExists, true);
  assert.equal(recovered.prevReview?.round, 1);
  assert.equal(recovered.prevReview?.verdict, 'REQUEST_CHANGES');

  const postedComments: Array<{ body: string }> = [];
  const mock = await startServer((req, body, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const accept = String(req.headers.accept || '');
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/pulls/21') {
      if (accept.includes('v3.diff')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('diff --git a/src/auth/token.ts b/src/auth/token.ts\n+export const ok = false;\n');
        return;
      }
      sendJson(res, 200, {
        number: 21,
        title: 'feat: ci review',
        state: 'open',
        changed_files: 1,
        additions: 1,
        deletions: 0,
        user: { login: 'dev' },
        head: { sha: '2222222222222222222222222222222222222222', ref: 'feat/ci' },
        base: { ref: 'main' },
        html_url: 'https://github.com/pandaymx/demo/pull/21',
      });
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/pulls/21/files') {
      sendJson(res, 200, [{ filename: 'src/auth/token.ts', status: 'modified', additions: 1, deletions: 0 }]);
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/pulls/21/commits') {
      sendJson(res, 200, [{ sha: '2222222222222222222222222222222222222222', commit: { message: 'fix: check' }, author: { login: 'dev' } }]);
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/pulls/21/reviews') {
      sendJson(res, 200, []);
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/repos/pandaymx/demo/issues/21/comments') {
      sendJson(res, 200, [
        {
          id: 50,
          body: '<!-- review-gate:v1 repo=pandaymx/demo pr=21 sha=111111111111 round=1 -->\n<!-- REVIEW_SUMMARY\nVERDICT: REQUEST_CHANGES\nCOUNTS: Blocker=1 High=0 Medium=0 Low=0\n-->\nPrior round.',
        },
      ]);
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname.startsWith('/repos/pandaymx/demo/compare/')) {
      sendJson(res, 200, {
        total_commits: 1,
        commits: [
          { sha: '2222222222222222222222222222222222222222', author: { login: 'dev' }, commit: { message: 'fix: check' } },
        ],
        files: [{ filename: 'src/auth/token.ts', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' }],
      });
      return;
    }
    if (req.method === 'POST' && reqUrl.pathname === '/repos/pandaymx/demo/issues/21/comments') {
      const parsed = JSON.parse(body) as { body: string };
      postedComments.push(parsed);
      sendJson(res, 201, { id: 51, body: parsed.body, html_url: 'https://github.com/pandaymx/demo/pull/21#issuecomment-51' });
      return;
    }
    if (req.method === 'PATCH' && reqUrl.pathname === '/repos/pandaymx/demo/issues/comments/50') {
      sendJson(res, 200, { id: 50 });
      return;
    }
    if (req.method === 'POST' && reqUrl.pathname.startsWith('/repos/pandaymx/demo/statuses/')) {
      sendJson(res, 201, { id: 99, state: 'failure' });
      return;
    }
    sendJson(res, 404, { message: `unexpected ${req.method} ${reqUrl.pathname}` });
  });

  const cfg = loadConfig({
    envFile: '/nonexistent/.env',
    overrides: {
      dataDir: tmpDir,
      gitProvider: 'github',
      gitBaseUrl: mock.baseUrl,
      gitPublicBaseUrl: 'https://github.com',
      gitToken: 'ghp_ci_token',
      gitOrg: 'pandaymx',
      autoRequestChanges: false,
    },
  });

  const blockerRunner: ReviewRunner = {
    name: 'test-blocker',
    modelLabel: 'stub',
    async run(ctx) {
      fs.writeFileSync(ctx.task.reportPath, sampleMd, 'utf8');
      return { durationMs: 5, llmTurns: 1, maxWorkers: 1 };
    },
  };

  const logs: string[] = [];
  try {
    const res = await runCiReview(cfg, {
      runner: blockerRunner,
      failOnBlocker: true,
      annotations: true,
      writeSummary: true,
      env: {
        GITHUB_ACTIONS: 'true',
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_STEP_SUMMARY: summaryPath,
      },
      stdout: (line) => logs.push(line),
    });

    assert.equal(res.status, 'completed');
    assert.equal(res.reviewMode, 'incremental');
    assert.equal(res.verdict, 'REQUEST_CHANGES');
    assert.equal(res.exitCode, 1);
    assert.equal(res.annotationsCount, 2);
    assert.equal(res.summaryWritten, true);
    assert.equal(postedComments.length, 1);
    assert.ok(logs.some((l) => l.startsWith('::group::')));
    assert.ok(logs.some((l) => l.startsWith('::error file=src/auth/token.ts,line=42,')));
    assert.ok(fs.readFileSync(summaryPath, 'utf8').includes('REQUEST_CHANGES'));
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
