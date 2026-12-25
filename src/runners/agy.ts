import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ReviewRunner, RunnerContext, RunnerResult } from '../types.ts';

export function createAgyRunner(modelLabel: string): ReviewRunner {
  return {
    name: 'agy',
    modelLabel: modelLabel || 'default',
    run(ctx: RunnerContext): Promise<RunnerResult> {
      const { cfg, task, prompt, timeoutSeconds, localRepoPath, onProgress } = ctx;
      const args: string[] = [];
      if (cfg.agyAgent) args.push('--agent', cfg.agyAgent);
      if (cfg.agyModel) args.push('--model', cfg.agyModel);
      if (cfg.agyEffort) args.push('--effort', cfg.agyEffort);
      args.push('--print-timeout', `${timeoutSeconds}s`);
      args.push('--log-file', task.logPath);
      if (localRepoPath && fs.existsSync(localRepoPath)) {
        args.push('--add-dir', localRepoPath);
      }
      args.push('--dangerously-skip-permissions', `--print=${prompt}`);

      const startedMs = Date.now();
      let logOffset = 0;
      let logRemainder = '';
      let lastReportBytes = 0;
      let llmTurns = 0;
      const workerSet = new Set<string>();
      const completedStreamIds = new Set<string>();

      const pollProgress = (): void => {
        try {
          if (fs.existsSync(task.logPath)) {
            const st = fs.statSync(task.logPath);
            if (st.size > logOffset) {
              const toRead = Math.min(st.size - logOffset, 256 * 1024);
              const fd = fs.openSync(task.logPath, 'r');
              const buf = Buffer.alloc(toRead);
              const readBytes = fs.readSync(fd, buf, 0, toRead, logOffset);
              fs.closeSync(fd);
              logOffset += readBytes;

              const chunk = logRemainder + buf.subarray(0, readBytes).toString('utf8');
              const lines = chunk.split(/\r?\n/);
              logRemainder = lines.pop() || '';

              for (const line of lines) {
                if (!line) continue;
                if (line.includes('Starting language server process')) {
                  onProgress({ stage: 'reviewing', message: 'Language server started; loading context' });
                } else if (line.includes('streamGenerateContent')) {
                  const gidMatch = line.match(/^[IWEF]\d{4}\s+[\d:.]+\s+(\d+)\s+/);
                  const gid = gidMatch ? gidMatch[1] : 'main';
                  workerSet.add(gid);
                  llmTurns += 1;
                  const activeWorkers = Math.max(1, workerSet.size - completedStreamIds.size);
                  onProgress({
                    stage: workerSet.size >= 2 ? 'parallel_subagents' : 'reviewing',
                    llmTurns,
                    totalWorkers: workerSet.size,
                    activeWorkers,
                    completedWorkers: completedStreamIds.size,
                    message: llmTurns === 1 || llmTurns % 5 === 0
                      ? `Inference turn ${llmTurns} (${activeWorkers} active channel(s))`
                      : undefined,
                  });
                } else if (line.includes('Stream goroutine exited for ')) {
                  const sm = line.match(/Stream goroutine exited for ([a-zA-Z0-9-]+)/);
                  const sid = sm ? sm[1] : `stream-${completedStreamIds.size + 1}`;
                  if (!completedStreamIds.has(sid)) {
                    completedStreamIds.add(sid);
                    onProgress({
                      completedWorkers: completedStreamIds.size,
                      activeWorkers: Math.max(0, workerSet.size - completedStreamIds.size),
                      message: `Worker channel completed (${completedStreamIds.size}/${Math.max(workerSet.size, completedStreamIds.size)})`,
                    });
                  }
                } else if (line.includes('print timeout after')) {
                  onProgress({ level: 'warn', message: 'Reached print_timeout limit; finalizing' });
                }
              }
            }
          }
        } catch {
          // Ignore transient log read errors
        }

        try {
          if (fs.existsSync(task.reportPath)) {
            const size = fs.statSync(task.reportPath).size;
            if (size > 0 && size !== lastReportBytes) {
              lastReportBytes = size;
              onProgress({
                stage: 'writing_report',
                reportBytes: size,
                message: `Report updated (${(size / 1024).toFixed(1)} KB)`,
              });
            }
          }
        } catch {
          // ignore
        }
      };

      return new Promise((resolve, reject) => {
        fs.mkdirSync(cfg.logsDir, { recursive: true });
        onProgress({
          stage: 'starting',
          logSource: path.basename(task.logPath),
          message: `Launching ${cfg.agyBin} (mode=${task.reviewMode}, model=${cfg.agyModel || 'default'}, timeout=${timeoutSeconds}s)`,
        });

        const child = spawn(cfg.agyBin, args, {
          cwd: cfg.reportsDir,
          env: process.env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        const poller = setInterval(pollProgress, 1000);
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d: Buffer) => {
          stdout = (stdout + d.toString('utf8')).slice(-16000);
        });
        child.stderr.on('data', (d: Buffer) => {
          stderr = (stderr + d.toString('utf8')).slice(-16000);
        });

        const killTimer = setTimeout(() => {
          onProgress({ level: 'error', message: 'Exceeded hard timeout; sending SIGTERM' });
          child.kill('SIGTERM');
          setTimeout(() => child.kill('SIGKILL'), 5000).unref();
        }, (timeoutSeconds + 30) * 1000);

        child.on('error', (err) => {
          clearInterval(poller);
          clearTimeout(killTimer);
          reject(err);
        });

        child.on('close', (code, signal) => {
          clearInterval(poller);
          clearTimeout(killTimer);
          pollProgress();
          const durationMs = Date.now() - startedMs;
          if (code === 0) {
            resolve({
              durationMs,
              llmTurns,
              maxWorkers: Math.max(1, workerSet.size),
              stdout,
              stderr,
            });
          } else {
            const tail = (stderr || stdout).slice(-500).replace(/\s+/g, ' ').trim();
            reject(new Error(`agy exited with code=${code} signal=${signal}: ${tail}`));
          }
        });
      });
    },
  };
}
