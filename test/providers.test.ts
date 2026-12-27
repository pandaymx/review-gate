import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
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
  matchGitLabPipeline,
  mergeGitLabMr,
} from '../src/providers/gitlab.ts';
import {
  approveAndExecuteRelease,
  runReleasePreflight,
  saveReleaseRun,
  syncReleaseRunByApprovalId,
} from '../src/release.ts';
import { createReviewGateServer } from '../src/server.ts';
import type { ReleaseGatePolicyFile, ReleaseRunRecord } from '../src/types.ts';

function startJsonServer(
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

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

test('config supports GIT_* aliases with full FORGEJO_* backward compatibility', () => {
  const glCfg = loadConfig({
    env: {
      GIT_PROVIDER: 'gitlab',
      GIT_BASE_URL: 'https://gitlab.example.com/',
      GIT_TOKEN: 'glpat-test',
      GIT_ORG: 'acme-group',
    },
    envFile: '/nonexistent/.env',
  });
  assert.equal(glCfg.gitProvider, 'gitlab');
  assert.equal(glCfg.gitBaseUrl, 'https://gitlab.example.com');
  assert.equal(glCfg.forgejoBaseUrl, 'https://gitlab.example.com');
  assert.equal(glCfg.gitToken, 'glpat-test');
  assert.equal(glCfg.forgejoToken, 'glpat-test');
  assert.equal(glCfg.gitOrg, 'acme-group');
  assert.equal(glCfg.forgejoOrg, 'acme-group');

  const fjCfg = loadConfig({
    env: {
      FORGEJO_BASE_URL: 'https://git.example.com/',
      FORGEJO_TOKEN: 'fj-token',
      FORGEJO_ORG: 'legacy-org',
    },
    envFile: '/nonexistent/.env',
  });
  assert.equal(fjCfg.gitProvider, 'forgejo');
  assert.equal(fjCfg.gitBaseUrl, 'https://git.example.com');
  assert.equal(fjCfg.gitToken, 'fj-token');
  assert.equal(fjCfg.gitOrg, 'legacy-org');

  const normGl = normalizeRepo('https://gitlab.example.com/acme/platform/api/-/merge_requests/12');
  assert.equal(normGl.provider, 'gitlab');
  assert.equal(normGl.fullRepo, 'acme/platform/api');
  assert.equal(normGl.prFromUrl, 12);

  const normSub = normalizeRepo('acme/platform/api', 'acme', 'gitlab');
  assert.equal(normSub.provider, 'gitlab');
  assert.equal(normSub.fullRepo, 'acme/platform/api');
});

test('Gitea 1.22 fallback handles /actions/runs 404 via /actions/tasks and accepts gitea webhook', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-gitea-'));
  const mock = await startJsonServer((req, _body, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/api/v1/repos/acme/demo/actions/runs') {
      sendJson(res, 404, { message: 'Not Found' });
      return;
    }
    if (reqUrl.pathname.startsWith('/api/v1/repos/acme/demo/compare/')) {
      sendJson(res, 404, { message: 'BaseNotExist' });
      return;
    }
    if (reqUrl.pathname === '/api/v1/repos/acme/demo/git/commits/bbb2222222.diff') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('diff --git a/src/a.ts b/src/a.ts\n+export const x = 1;\n');
      return;
    }
    if (reqUrl.pathname === '/api/v1/repos/acme/demo/git/commits/bbb2222222') {
      sendJson(res, 200, {
        sha: 'bbb2222222',
        author: { login: 'dev' },
        commit: { message: 'fix: guard edge case', author: { name: 'dev', date: '2026-12-27T01:00:00Z' } },
        parents: [{ sha: 'aaa1111111' }],
        files: [{ filename: 'src/a.ts', status: 'modified' }],
      });
      return;
    }
    if (reqUrl.pathname === '/api/v1/repos/acme/demo/actions/tasks') {
      sendJson(res, 200, {
        workflow_runs: [
          {
            id: 101,
            name: 'deploy',
            workflow_id: 'deploy.yml',
            run_number: 7,
            head_sha: 'aabbccddeeff00112233445566778899aabbccdd',
            status: 'success',
            url: 'http://127.0.0.1/acme/demo/actions/runs/7',
            run_started_at: '2026-12-27T01:00:00Z',
            updated_at: '2026-12-27T01:00:12Z',
          },
        ],
      });
      return;
    }
    sendJson(res, 404, { message: `unexpected ${reqUrl.pathname}` });
  });

  const cfg = loadConfig({
    envFile: '/nonexistent/.env',
    overrides: {
      dataDir: tmpDir,
      gitProvider: 'gitea',
      gitBaseUrl: mock.baseUrl,
      gitPublicBaseUrl: mock.baseUrl,
      gitToken: 'gitea-tok',
      gitOrg: 'acme',
      webhookSecret: 'gitea-wh-secret',
      runnerType: 'mock',
      mockRunnerDelayMs: 0,
    },
  });

  const policy: ReleaseGatePolicyFile = {
    productionRules: [
      {
        id: 'demo-gitea-prod',
        name: 'Demo Gitea Prod',
        repo: 'acme/demo',
        branch: 'main',
        target: 'gitea-prod',
        effect: 'Deploy demo app',
        actionType: 'merge_pr',
      },
    ],
  };

  const initialRun: ReleaseRunRecord = {
    runId: 'rel-gitea-1',
    approvalId: 'rel-gitea-1',
    ruleId: 'demo-gitea-prod',
    ruleName: 'Demo Gitea Prod',
    repo: 'acme/demo',
    prNumber: 5,
    ref: 'main',
    headSha: 'aabbccddeeff00112233445566778899aabbccdd',
    mergeCommitSha: 'aabbccddeeff00112233445566778899aabbccdd',
    target: 'gitea-prod',
    action: 'approve_and_execute',
    actor: 'alice',
    reason: 'release ok',
    dryRun: false,
    decisionAtApproval: 'GO',
    closedStatus: 'running',
    currentStage: 'pipeline',
    stages: [
      { key: 'preflight', label: 'Preflight', status: 'pass', summary: 'GO' },
      { key: 'approval', label: 'Approval', status: 'pass', summary: 'Approved' },
      { key: 'merge', label: 'Trigger', status: 'pass', summary: 'Merged' },
      { key: 'pipeline', label: 'Pipeline', status: 'running', summary: 'Polling' },
      { key: 'verify', label: 'Live Verify', status: 'pending', summary: 'Pending' },
      { key: 'closed', label: 'Closed', status: 'pending', summary: 'Pending' },
    ],
    workflowRun: null,
    jobs: [],
    verifyResults: [],
    events: [],
    startedAt: '2026-12-27T00:59:50Z',
    updatedAt: '2026-12-27T00:59:50Z',
    finishedAt: '',
  };
  saveReleaseRun(cfg.releaseRunsPath, initialRun);

  const serverHandle = createReviewGateServer(cfg, { releasePolicy: policy });
  await new Promise<void>((resolve) => serverHandle.server.listen(0, '127.0.0.1', () => resolve()));
  const srvAddr = serverHandle.server.address();
  const srvPort = typeof srvAddr === 'object' && srvAddr ? srvAddr.port : 0;

  try {
    const synced = await syncReleaseRunByApprovalId(cfg, policy, 'rel-gitea-1');
    assert.equal(synced.closedStatus, 'verified');
    assert.equal(synced.jobs.length, 1);
    assert.equal(synced.jobs[0].status, 'success');

    const deltaFallback = await fetchCompareDelta(cfg, {
      repoInput: 'acme/demo',
      baseSha: 'aaa1111111',
      headSha: 'bbb2222222',
    });
    assert.equal(deltaFallback.ok, true);
    assert.equal(deltaFallback.totalCommits, 1);
    assert.equal(deltaFallback.files?.[0]?.filename, 'src/a.ts');
    assert.match(deltaFallback.deltaDiff || '', /export const x = 1/);

    // Also verify graceful degradation when BOTH /actions/runs and /actions/tasks return 404 (Gitea 1.22)
    const noActionsMock = await startJsonServer((_req, _body, res) => {
      sendJson(res, 404, { message: '404 page not found' });
    });
    try {
      const noActCfg = loadConfig({
        envFile: '/nonexistent/.env',
        overrides: {
          dataDir: tmpDir,
          gitProvider: 'gitea',
          gitBaseUrl: noActionsMock.baseUrl,
          gitPublicBaseUrl: noActionsMock.baseUrl,
          gitToken: 'gitea-tok',
          gitOrg: 'acme',
        },
      });
      const r2: ReleaseRunRecord = { ...initialRun, runId: 'rel-gitea-404', approvalId: 'rel-gitea-404', closedStatus: 'running' };
      saveReleaseRun(noActCfg.releaseRunsPath, r2);
      const synced404 = await syncReleaseRunByApprovalId(noActCfg, policy, 'rel-gitea-404');
      assert.equal(synced404.closedStatus, 'running');
      assert.equal(synced404.jobs.length, 0);
    } finally {
      await noActionsMock.close();
    }

    const pingBody = JSON.stringify({ zen: 'gitea ping' });
    const sig = crypto.createHmac('sha256', 'gitea-wh-secret').update(pingBody).digest('hex');
    const whResp = await fetch(`http://127.0.0.1:${srvPort}/api/v1/webhooks/gitea/pr`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-gitea-event': 'ping',
        'x-gitea-signature': sig,
      },
      body: pingBody,
    });
    assert.equal(whResp.status, 200);
    assert.deepEqual(await whResp.json(), { status: 'pong', event: 'ping' });
  } finally {
    await serverHandle.close();
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GitLab REST v4 full protocol: subgroups, webhook oldrev guard, notes archival, discussion lock/unlock, and release pipeline', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-gitlab-'));
  const encSub = encodeURIComponent('acme/platform/api-gateway');
  const seenAuthHeaders: string[] = [];
  const postedStatuses: Array<Record<string, unknown>> = [];
  const notes: Array<{ id: number; body: string; system: boolean; author: { username: string } }> = [];
  const discussions: Array<{
    id: string;
    notes: Array<{ id: number; body: string; author: { username: string }; resolvable: boolean; resolved: boolean }>;
  }> = [];
  let issueOpen = true;
  let mergeGetCount = 0;

  const mock = await startJsonServer((req, bodyText, res) => {
    seenAuthHeaders.push(String(req.headers['private-token'] || ''));
    const rawUrl = req.url || '/';
    const parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
    const rawPath = rawUrl.split('?')[0];
    const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};

    if (rawPath === '/api/v4/user') {
      sendJson(res, 200, { username: 'review-bot' });
      return;
    }
    if (rawPath === '/api/v4/groups/acme/merge_requests') {
      sendJson(res, 200, [
        {
          iid: 12,
          title: 'Subgroup MR',
          draft: false,
          sha: '1111222233334444',
          source_branch: 'feat/gl',
          target_branch: 'main',
          web_url: 'http://127.0.0.1/acme/platform/api-gateway/-/merge_requests/12',
          updated_at: '2026-12-27T02:00:00Z',
          author: { username: 'alice' },
          references: { full: 'acme/platform/api-gateway!12' },
        },
      ]);
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/merge_requests/12` && req.method === 'GET') {
      mergeGetCount += 1;
      sendJson(res, 200, {
        iid: 12,
        title: 'Subgroup MR',
        description: 'MR description',
        state: mergeGetCount > 2 ? 'merged' : 'opened',
        draft: false,
        sha: '1111222233334444',
        merge_commit_sha: mergeGetCount >= 3 ? '9999aaaabbbbcccc' : null,
        source_branch: 'feat/gl',
        target_branch: 'main',
        web_url: 'http://127.0.0.1/acme/platform/api-gateway/-/merge_requests/12',
        author: { username: 'alice' },
        changes_count: '1',
        updated_at: '2026-12-27T02:00:00Z',
      });
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/merge_requests/12/diffs`) {
      sendJson(res, 200, [
        {
          old_path: 'src/index.ts',
          new_path: 'src/index.ts',
          new_file: false,
          renamed_file: false,
          deleted_file: false,
          diff: '@@ -1,1 +1,2 @@\n const a = 1;\n+const b = 2;\n',
        },
      ]);
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/merge_requests/12/commits`) {
      sendJson(res, 200, [{ id: '1111222233334444', title: 'feat: add b', author_name: 'alice' }]);
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/merge_requests/12/notes` && req.method === 'GET') {
      sendJson(res, 200, notes);
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/merge_requests/12/notes` && req.method === 'POST') {
      const nextId = notes.length + 1;
      const entry = {
        id: nextId,
        body: String(body.body || ''),
        system: false,
        author: { username: 'review-bot' },
      };
      notes.push(entry);
      sendJson(res, 201, entry);
      return;
    }
    const putNoteMatch = rawPath.match(new RegExp(`^/api/v4/projects/${encSub}/merge_requests/12/notes/(\\d+)$`));
    if (putNoteMatch && req.method === 'PUT') {
      const target = notes.find((n) => n.id === Number(putNoteMatch[1]));
      if (target) target.body = String(body.body || '');
      sendJson(res, 200, target || {});
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/merge_requests/12/discussions` && req.method === 'GET') {
      sendJson(res, 200, discussions);
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/merge_requests/12/discussions` && req.method === 'POST') {
      const disc = {
        id: `disc-${discussions.length + 1}`,
        notes: [
          {
            id: 500 + discussions.length,
            body: String(body.body || ''),
            author: { username: 'review-bot' },
            resolvable: true,
            resolved: false,
          },
        ],
      };
      discussions.push(disc);
      sendJson(res, 201, disc);
      return;
    }
    const putDiscMatch = rawPath.match(new RegExp(`^/api/v4/projects/${encSub}/merge_requests/12/discussions/([^/]+)$`));
    if (putDiscMatch && req.method === 'PUT') {
      const target = discussions.find((d) => d.id === decodeURIComponent(putDiscMatch[1]));
      if (target && target.notes[0]) target.notes[0].resolved = Boolean(body.resolved);
      sendJson(res, 200, target || {});
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/repository/compare`) {
      sendJson(res, 200, {
        commits: [
          {
            id: '5555666677778888',
            title: 'fix: handle replay',
            author_name: 'alice',
            committed_date: '2026-12-27T02:05:00Z',
          },
        ],
        diffs: [
          {
            old_path: 'src/index.ts',
            new_path: 'src/index.ts',
            diff: '@@ -1,2 +1,3 @@\n const a = 1;\n const b = 2;\n+export const c = 3;\n',
          },
        ],
      });
      return;
    }
    if (rawPath.startsWith(`/api/v4/projects/${encSub}/statuses/`) && req.method === 'POST') {
      postedStatuses.push(body);
      sendJson(res, 201, { id: postedStatuses.length, status: body.state });
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/issues`) {
      sendJson(res, 200, issueOpen ? [{ iid: 9, title: 'Rotate secret', labels: ['pre-prod'] }] : []);
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/merge_requests/12/merge` && req.method === 'PUT') {
      sendJson(res, 200, { iid: 12, state: 'merged', merge_commit_sha: null });
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/pipelines` && parsedUrl.searchParams.get('sha')) {
      const nowMs = Date.now();
      sendJson(res, 200, [
        {
          id: 77,
          iid: 14,
          sha: '9999aaaabbbbcccc',
          status: 'success',
          web_url: 'http://127.0.0.1/acme/platform/api-gateway/-/pipelines/77',
          duration: 18,
          created_at: new Date(nowMs).toISOString(),
          started_at: new Date(nowMs + 1000).toISOString(),
          finished_at: new Date(nowMs + 19000).toISOString(),
        },
      ]);
      return;
    }
    if (rawPath === `/api/v4/projects/${encSub}/pipelines/77/jobs`) {
      const nowMs = Date.now();
      sendJson(res, 200, [
        {
          id: 801,
          name: 'deploy-prod',
          stage: 'deploy',
          status: 'success',
          web_url: 'http://127.0.0.1/acme/platform/api-gateway/-/jobs/801',
          duration: 12,
          created_at: new Date(nowMs + 1000).toISOString(),
          started_at: new Date(nowMs + 7000).toISOString(),
          finished_at: new Date(nowMs + 19000).toISOString(),
        },
      ]);
      return;
    }
    sendJson(res, 404, { message: `unexpected ${req.method} ${rawPath}` });
  });

  const cfg = loadConfig({
    envFile: '/nonexistent/.env',
    overrides: {
      dataDir: tmpDir,
      gitProvider: 'gitlab',
      gitBaseUrl: mock.baseUrl,
      gitPublicBaseUrl: mock.baseUrl,
      gitToken: 'glpat-secret',
      gitOrg: 'acme',
      webhookSecret: 'gl-wh-secret',
      runnerType: 'mock',
      mockRunnerDelayMs: 0,
      autoPostPrComment: false,
      autoCommitStatus: false,
    },
  });

  const policy: ReleaseGatePolicyFile = {
    productionRules: [
      {
        id: 'gl-api-prod',
        name: 'GitLab API Prod',
        repo: 'acme/platform/api-gateway',
        branch: 'main',
        target: 'gl-prod-cluster',
        effect: 'Deploy subgroup API',
        actionType: 'merge_pr',
        checks: [{ id: 'issues', name: 'Open Issues', type: 'git-issues', required: true }],
      },
    ],
  };

  const serverHandle = createReviewGateServer(cfg, { releasePolicy: policy });
  await new Promise<void>((resolve) => serverHandle.server.listen(0, '127.0.0.1', () => resolve()));
  const srvAddr = serverHandle.server.address();
  const srvPort = typeof srvAddr === 'object' && srvAddr ? srvAddr.port : 0;

  try {
    // 1. Subgroup list & context & compare
    const openPrs = await listOpenPrs(cfg, { org: 'acme' });
    assert.equal(openPrs.length, 1);
    assert.equal(openPrs[0].repo, 'acme/platform/api-gateway');
    assert.equal(openPrs[0].number, 12);

    const ctx = await fetchPrContext(cfg, { repoInput: 'acme/platform/api-gateway', prNumber: 12 });
    assert.equal(ctx.provider, 'gitlab');
    assert.match(ctx.diff, /diff --git a\/src\/index\.ts b\/src\/index\.ts/);
    assert.equal(ctx.stats.additions, 1);

    const delta = await fetchCompareDelta(cfg, {
      repoInput: 'acme/platform/api-gateway',
      baseSha: '1111222233334444',
      headSha: '5555666677778888',
    });
    assert.equal(delta.ok, true);
    assert.equal(delta.commits?.length, 1);
    assert.match(delta.deltaDiff || '', /export const c = 3/);

    // 2. Round 1 REQUEST_CHANGES -> note + lock discussion; Round 2 APPROVE -> archive + auto-resolve discussion
    const r1 = await postIdempotentComment(cfg, {
      repoInput: 'acme/platform/api-gateway',
      prNumber: 12,
      headSha: '1111222233334444',
      verdict: 'REQUEST_CHANGES',
      body: '<!-- REVIEW_SUMMARY\nVERDICT: REQUEST_CHANGES\nCOUNTS: Blocker=0 High=1 Medium=0 Low=0\n-->\nSee `src/index.ts:2`.',
      submitReview: true,
      prAuthor: 'alice',
    });
    assert.equal(r1.provider, 'gitlab');
    assert.equal(r1.round, 1);
    assert.equal(r1.review_action, 'request_changes');
    assert.equal(discussions.length, 1);
    assert.equal(discussions[0].notes[0].resolved, false);
    assert.doesNotMatch(notes[0].body, /\[!CAUTION\]/);

    const r2 = await postIdempotentComment(cfg, {
      repoInput: 'acme/platform/api-gateway',
      prNumber: 12,
      headSha: '5555666677778888',
      verdict: 'APPROVE',
      body: '<!-- REVIEW_SUMMARY\nVERDICT: APPROVE\nCOUNTS: Blocker=0 High=0 Medium=0 Low=0\n-->\nAll fixed.',
      submitReview: true,
      prAuthor: 'alice',
    });
    assert.equal(r2.round, 2);
    assert.equal(r2.archived_comment_id, 1);
    assert.equal(r2.review_action, 'unblock_approve');
    assert.equal(discussions[0].notes[0].resolved, true);
    assert.match(notes[0].body, /Round 1 review archived/);
    assert.doesNotMatch(notes[0].body, /\[!NOTE\]/);

    // 3. Commit status maps failure->failed and omits empty target_url
    await postCommitStatus(cfg, {
      repoInput: 'acme/platform/api-gateway',
      sha: '1111222233334444',
      state: 'failure',
      description: 'Blocked',
      targetUrl: '',
    });
    assert.equal(postedStatuses[0].state, 'failed');
    assert.equal(postedStatuses[0].name, 'Review Gate');
    assert.equal('target_url' in postedStatuses[0], false);

    // 4. Webhook token auth and oldrev anti-noise filter
    const mrUpdateNoOldrev = JSON.stringify({
      object_kind: 'merge_request',
      project: { path_with_namespace: 'acme/platform/api-gateway' },
      user: { username: 'alice' },
      object_attributes: {
        iid: 12,
        action: 'update',
        title: 'Renamed title',
        source_branch: 'feat/gl',
        target_branch: 'main',
        last_commit: { id: '5555666677778888' },
      },
    });
    const badTokResp = await fetch(`http://127.0.0.1:${srvPort}/api/v1/webhooks/gitlab/mr`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-gitlab-event': 'Merge Request Hook',
        'x-gitlab-token': 'wrong',
      },
      body: mrUpdateNoOldrev,
    });
    assert.equal(badTokResp.status, 401);

    const ignoredResp = await fetch(`http://127.0.0.1:${srvPort}/api/v1/webhooks/gitlab/mr`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-gitlab-event': 'Merge Request Hook',
        'x-gitlab-token': 'gl-wh-secret',
      },
      body: mrUpdateNoOldrev,
    });
    assert.equal(ignoredResp.status, 200);
    assert.deepEqual(await ignoredResp.json(), { status: 'ignored', reason: 'mr_update_without_new_commits' });

    const mrUpdateWithOldrev = JSON.stringify({
      object_kind: 'merge_request',
      project: { path_with_namespace: 'acme/platform/api-gateway' },
      user: { username: 'alice' },
      object_attributes: {
        iid: 12,
        action: 'update',
        oldrev: '1111222233334444',
        title: 'Updated code',
        source_branch: 'feat/gl',
        target_branch: 'main',
        last_commit: { id: '5555666677778888' },
      },
    });
    const acceptedResp = await fetch(`http://127.0.0.1:${srvPort}/api/v1/webhooks/gitlab/mr`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-gitlab-event': 'Merge Request Hook',
        'x-gitlab-token': 'gl-wh-secret',
        'x-review-gate-dry-run': 'true',
      },
      body: mrUpdateWithOldrev,
    });
    assert.equal(acceptedResp.status, 202);
    const acceptedJson = await acceptedResp.json() as { status: string; repo: string; pr: number };
    assert.equal(acceptedJson.status, 'accepted');
    assert.equal(acceptedJson.repo, 'acme/platform/api-gateway');
    assert.equal(acceptedJson.pr, 12);

    // 5. Release Gate git-issues preflight, async merge_commit_sha poll, and pipeline sync
    const noGoPf = await runReleasePreflight(cfg, policy, { ruleId: 'gl-api-prod', prNumber: 12 });
    assert.equal(noGoPf.decision, 'NO_GO');

    issueOpen = false;
    const goPf = await runReleasePreflight(cfg, policy, { ruleId: 'gl-api-prod', prNumber: 12 });
    assert.equal(goPf.decision, 'GO');

    const polled = await mergeGitLabMr(cfg, 'acme/platform/api-gateway', 12, 'squash', { pollAttempts: 4, pollDelayMs: 5 });
    assert.equal(polled.mergeCommitSha, '9999aaaabbbbcccc');

    const approval = await approveAndExecuteRelease(cfg, policy, {
      ruleId: 'gl-api-prod',
      prNumber: 12,
      action: 'approve_and_execute',
      actor: 'alice',
      reason: 'verified and approved',
      confirmTarget: 'gl-prod-cluster',
    });
    assert.equal(approval.executionStatus, 'executed');
    assert.equal(approval.mergeCommitSha, '9999aaaabbbbcccc');

    const synced = await syncReleaseRunByApprovalId(cfg, policy, approval.approvalId);
    assert.equal(synced.closedStatus, 'verified');
    assert.equal(synced.jobs.length, 1);
    assert.equal(synced.jobs[0].name, 'deploy-prod');

    const pureMatch = matchGitLabPipeline(
      [{ id: 10, iid: 3, sha: '9999aaaabbbbcccc', status: 'running', duration: 5 }],
      [{ id: 20, name: 'build', stage: 'build', status: 'running', duration: 5 }],
      { commitSha: '9999aaaabbbbcccc' },
    );
    assert.equal(pureMatch.pipelineState, 'running');
    assert.equal(pureMatch.workflowRun?.durationMs, 5000);

    assert.ok(seenAuthHeaders.every((tok) => tok === 'glpat-secret'));
  } finally {
    await serverHandle.close();
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
