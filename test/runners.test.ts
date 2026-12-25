import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { createCommandRunner, renderCommandTemplate } from '../src/runners/command.ts';
import { createMockRunner } from '../src/runners/mock.ts';
import { createOpenAiCompatibleRunner } from '../src/runners/openai-compatible.ts';
import type { PrContext, ReviewTask } from '../src/types.ts';

function makeTempTask(tmpDir: string, prNumber = 42): ReviewTask {
  return {
    runId: `test-run-${prNumber}`,
    repo: 'acme/api-gateway',
    repoName: 'api-gateway',
    prNumber,
    headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    headRef: 'feat/test',
    baseRef: 'main',
    title: 'feat: test change',
    htmlUrl: `https://git.example.com/acme/api-gateway/pulls/${prNumber}`,
    prAuthor: 'alice',
    action: 'opened',
    source: 'test',
    dryRun: true,
    reviewMode: 'full',
    prevSha: '',
    prevReportPath: '',
    prevCounts: null,
    deltaPath: '',
    deltaSummary: null,
    reportPath: path.join(tmpDir, 'reports', `api-gateway_pr${prNumber}.md`),
    logPath: path.join(tmpDir, 'logs', `test-run-${prNumber}.log`),
    enqueuedAt: new Date().toISOString(),
  };
}

test('renderCommandTemplate escapes shell-sensitive placeholder values', () => {
  const rendered = renderCommandTemplate('echo {repo} {pr} {reportPath}', {
    repo: "acme/repo';echo pwned",
    pr: '42',
    reportPath: '/tmp/out file.md',
  });
  assert.equal(rendered, "echo 'acme/repo'\\'';echo pwned' '42' '/tmp/out file.md'");
});

test('mock runner writes structured report with REVIEW_SUMMARY', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-mock-'));
  try {
    const cfg = loadConfig({ overrides: { dataDir: tmpDir, runnerType: 'mock', mockRunnerDelayMs: 0 } });
    const task = makeTempTask(tmpDir, 42);
    const runner = createMockRunner(0);
    const res = await runner.run({
      cfg,
      task,
      prompt: 'Review PR',
      timeoutSeconds: 30,
      localRepoPath: null,
      onProgress: () => {},
    });
    assert.ok(res.durationMs >= 1);
    const md = fs.readFileSync(task.reportPath, 'utf8');
    assert.match(md, /<!-- REVIEW_SUMMARY/);
    assert.match(md, /VERDICT: REQUEST_CHANGES/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('command runner executes a real shell command and captures stdout when reportPath is not written', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-cmd-'));
  try {
    const command = 'printf "<!-- REVIEW_SUMMARY\\nVERDICT: APPROVE\\nCOUNTS: Blocker=0 High=0 Medium=0 Low=0\\n-->\\n## Summary\\nChecked %s #%s\\n" {repo} {pr}';
    const cfg = loadConfig({ overrides: { dataDir: tmpDir, runnerType: 'command', runnerCommand: command } });
    const task = makeTempTask(tmpDir, 7);
    const runner = createCommandRunner(command);
    await runner.run({
      cfg,
      task,
      prompt: 'Review PR',
      timeoutSeconds: 30,
      localRepoPath: null,
      onProgress: () => {},
    });
    const md = fs.readFileSync(task.reportPath, 'utf8');
    assert.match(md, /VERDICT: APPROVE/);
    assert.match(md, /Checked acme\/api-gateway #7/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('openai-compatible runner calls /chat/completions against a local mock server', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-openai-'));
  let receivedModel = '';
  let receivedAuth = '';
  const mockApi = http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      receivedAuth = String(req.headers.authorization || '');
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
      receivedModel = body.model || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: '## Summary\nClean patch.\nVERDICT: APPROVE\nBlocker=0 High=0 Medium=0 Low=1',
          },
        }],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockApi.listen(0, '127.0.0.1', () => resolve()));
  const addr = mockApi.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const cfg = loadConfig({
      overrides: {
        dataDir: tmpDir,
        runnerType: 'openai-compatible',
        llmBaseUrl: `http://127.0.0.1:${port}/v1`,
        llmApiKey: 'test-key-local',
        llmModel: 'mock-llm-v1',
      },
    });
    const task = makeTempTask(tmpDir, 11);
    const prContext: PrContext = {
      provider: 'forgejo',
      repo: task.repo,
      number: task.prNumber,
      state: 'open',
      merged: false,
      draft: false,
      title: task.title,
      body: 'Body text',
      author: 'alice',
      head: { ref: 'feat/test', sha: task.headSha },
      base: { ref: 'main' },
      html_url: task.htmlUrl,
      stats: { changed_files: 1, additions: 3, deletions: 1 },
      files: [{ filename: 'src/app.ts', status: 'modified', additions: 3, deletions: 1 }],
      commits: [{ sha: 'a1b2c3d4e5f6', message: 'feat: test', author: 'alice' }],
      existing_reviews: [],
      existing_comments: [],
      local_repo: { exists: false, path: null, has_agents_md: false, has_rules_md: false },
      diff_meta: { truncated: false, total_bytes: 40, truncated_files: [] },
      diff: 'diff --git a/src/app.ts b/src/app.ts\n+export const ok = true;\n',
    };
    const runner = createOpenAiCompatibleRunner(cfg.llmModel);
    await runner.run({
      cfg,
      task,
      prompt: 'Review strictly.',
      timeoutSeconds: 30,
      localRepoPath: null,
      prContext,
      onProgress: () => {},
    });
    assert.equal(receivedModel, 'mock-llm-v1');
    assert.equal(receivedAuth, 'Bearer test-key-local');
    const md = fs.readFileSync(task.reportPath, 'utf8');
    assert.match(md, /^<!-- REVIEW_SUMMARY/);
    assert.match(md, /VERDICT: APPROVE/);
  } finally {
    await new Promise<void>((resolve) => mockApi.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
