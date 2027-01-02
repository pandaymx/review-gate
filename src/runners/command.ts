import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureReviewSummaryBlock } from '../strategy.ts';
import type { ReviewRunner, RunnerContext, RunnerResult } from '../types.ts';

function shellQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function renderCommandTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      return shellQuote(vars[key]);
    }
    return match;
  });
}

export function createCommandRunner(commandTemplate: string): ReviewRunner {
  const firstToken = commandTemplate.trim().split(/\s+/)[0] || 'command';
  return {
    name: 'command',
    modelLabel: firstToken,
    run(ctx: RunnerContext): Promise<RunnerResult> {
      const { cfg, task, prompt, timeoutSeconds, localRepoPath, onProgress } = ctx;
      if (!cfg.runnerCommand.trim()) {
        return Promise.reject(new Error('RUNNER_COMMAND is required when RUNNER_TYPE=command'));
      }

      fs.mkdirSync(cfg.logsDir, { recursive: true });
      fs.mkdirSync(path.dirname(task.reportPath), { recursive: true });
      const promptFile = path.join(cfg.logsDir, `${task.runId}.prompt.md`);
      fs.writeFileSync(promptFile, `${prompt}\n`, 'utf8');

      const vars: Record<string, string> = {
        promptFile,
        reportPath: task.reportPath,
        repo: task.repo,
        pr: String(task.prNumber),
        headSha: task.headSha,
        mode: task.reviewMode,
        timeoutSeconds: String(timeoutSeconds),
        repoDir: localRepoPath || process.cwd(),
        deltaPath: task.deltaPath || '',
      };
      const cmd = renderCommandTemplate(cfg.runnerCommand, vars);
      const startedMs = Date.now();

      onProgress({
        stage: 'starting',
        logSource: path.basename(task.logPath),
        message: `Running command adapter (${firstToken}, mode=${task.reviewMode}, timeout=${timeoutSeconds}s)`,
      });

      return new Promise((resolve, reject) => {
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          RG_PROMPT_FILE: promptFile,
          RG_REPORT_PATH: task.reportPath,
          RG_REPO: task.repo,
          RG_PR: String(task.prNumber),
          RG_HEAD_SHA: task.headSha,
          RG_MODE: task.reviewMode,
          RG_TIMEOUT_SECONDS: String(timeoutSeconds),
          RG_REPO_DIR: localRepoPath || '',
          RG_DELTA_PATH: task.deltaPath || '',
        };

        const child = spawn('/bin/sh', ['-c', cmd], {
          cwd: localRepoPath && fs.existsSync(localRepoPath) ? localRepoPath : cfg.reportsDir,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        let stdout = '';
        let stderr = '';
        const MAX_STDOUT = 512 * 1024;
        const MAX_STDERR = 32 * 1024;
        let reportedReviewing = false;
        let lastStreamProgressAt = 0;

        const emitStreamProgress = (chunkText: string, streamName: string): void => {
          const now = Date.now();
          if (reportedReviewing && now - lastStreamProgressAt < 2000) return;
          reportedReviewing = true;
          lastStreamProgressAt = now;
          const tailLine = chunkText.trim().split(/\r?\n/).pop()?.slice(0, 140) || '';
          onProgress({
            stage: 'reviewing',
            llmTurns: 1,
            message: tailLine ? `[${streamName}] ${tailLine}` : 'Runner emitted output',
          });
        };

        child.stdout.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          if (stdout.length < MAX_STDOUT) {
            stdout = (stdout + text).slice(0, MAX_STDOUT);
          }
          emitStreamProgress(text, 'stdout');
        });
        child.stderr.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          stderr = (stderr + text).slice(-MAX_STDERR);
          emitStreamProgress(text, 'stderr');
        });

        const killTimer = setTimeout(() => {
          onProgress({ level: 'error', message: `Runner exceeded ${timeoutSeconds}s timeout; sending SIGTERM` });
          child.kill('SIGTERM');
          setTimeout(() => child.kill('SIGKILL'), 5000).unref();
        }, (timeoutSeconds + 10) * 1000);

        child.on('error', (err) => {
          clearTimeout(killTimer);
          reject(err);
        });

        child.on('close', (code, signal) => {
          clearTimeout(killTimer);
          const durationMs = Date.now() - startedMs;
          try {
            fs.writeFileSync(task.logPath, `${stdout}\n--- STDERR ---\n${stderr}\n`, 'utf8');
          } catch {
            // Best-effort log persistence
          }

          if (code !== 0) {
            const tail = (stderr || stdout).slice(-500).replace(/\s+/g, ' ').trim();
            reject(new Error(`command runner exited with code=${code} signal=${signal}: ${tail}`));
            return;
          }

          const hasReport = fs.existsSync(task.reportPath) && fs.statSync(task.reportPath).size > 0;
          if (!hasReport && stdout.trim()) {
            const normalized = ensureReviewSummaryBlock(stdout);
            fs.writeFileSync(task.reportPath, `${normalized}\n`, 'utf8');
          }

          if (fs.existsSync(task.reportPath)) {
            const size = fs.statSync(task.reportPath).size;
            onProgress({
              stage: 'writing_report',
              reportBytes: size,
              completedWorkers: 1,
              activeWorkers: 0,
              message: `Report ready (${(size / 1024).toFixed(1)} KB)`,
            });
          }

          resolve({
            durationMs,
            llmTurns: 1,
            maxWorkers: 1,
            stdout: stdout.slice(-4000),
            stderr: stderr.slice(-4000),
          });
        });
      });
    },
  };
}
