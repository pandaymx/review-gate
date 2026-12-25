import fs from 'node:fs';
import path from 'node:path';
import { fetchPrContext } from '../forgejo.ts';
import { isAllowedInternalIp } from '../security.ts';
import { ensureReviewSummaryBlock } from '../strategy.ts';
import type { ReviewRunner, RunnerContext, RunnerResult } from '../types.ts';

function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return isAllowedInternalIp(parsed.hostname);
  } catch {
    return false;
  }
}

export function createOpenAiCompatibleRunner(modelName: string): ReviewRunner {
  return {
    name: 'openai-compatible',
    modelLabel: modelName || 'gpt-4o-mini',
    async run(ctx: RunnerContext): Promise<RunnerResult> {
      const { cfg, task, prompt, timeoutSeconds, onProgress } = ctx;
      const startedMs = Date.now();

      if (!cfg.llmApiKey && !isLocalBaseUrl(cfg.llmBaseUrl)) {
        throw new Error('LLM_API_KEY is required for non-local LLM_BASE_URL endpoints');
      }

      onProgress({ stage: 'starting', message: `Preparing openai-compatible request (${cfg.llmModel})` });

      let userPayload = '';
      if (task.reviewMode === 'incremental' && task.prevReportPath && task.deltaPath) {
        const prevReport = fs.existsSync(task.prevReportPath)
          ? fs.readFileSync(task.prevReportPath, 'utf8').slice(0, 24000)
          : '(previous report unavailable)';
        const deltaJson = fs.existsSync(task.deltaPath)
          ? fs.readFileSync(task.deltaPath, 'utf8').slice(0, 90000)
          : '{}';
        userPayload = [
          `# Incremental Delta Re-Review: ${task.repo}#${task.prNumber}`,
          `Title: ${task.title}`,
          `Range: ${task.prevSha.slice(0, 8)} -> ${task.headSha.slice(0, 8)}`,
          '',
          '## Previous Report',
          prevReport,
          '',
          '## Delta Context (JSON)',
          '```json',
          deltaJson,
          '```',
        ].join('\n');
      } else {
        onProgress({ stage: 'reviewing', message: `Fetching PR context for ${task.repo}#${task.prNumber}` });
        const prCtx = ctx.prContext ?? await fetchPrContext(cfg, {
          repoInput: task.repo,
          prNumber: task.prNumber,
          maxDiffBytes: 100000,
        });
        const filesList = prCtx.files
          .map((f) => `- \`${f.filename}\` (${f.status}, +${f.additions}/-${f.deletions})`)
          .join('\n');
        const commitsList = prCtx.commits
          .map((c) => `- \`${c.sha}\` ${c.message} (${c.author})`)
          .join('\n');

        userPayload = [
          `# Pull Request: ${prCtx.repo}#${prCtx.number} — ${prCtx.title}`,
          `Author: ${prCtx.author} | Branch: \`${prCtx.head.ref}\` -> \`${prCtx.base.ref}\` | Head: \`${prCtx.head.sha}\``,
          `Stats: ${prCtx.stats.changed_files} files, +${prCtx.stats.additions}/-${prCtx.stats.deletions}`,
          prCtx.body ? `\n## Description\n${prCtx.body.slice(0, 6000)}` : '',
          filesList ? `\n## Changed Files\n${filesList}` : '',
          commitsList ? `\n## Commits\n${commitsList}` : '',
          '',
          '## Unified Diff',
          '```diff',
          prCtx.diff || '(empty diff)',
          '```',
        ].filter(Boolean).join('\n');
      }

      onProgress({
        stage: 'reviewing',
        llmTurns: 1,
        activeWorkers: 1,
        totalWorkers: 1,
        message: `Calling ${cfg.llmBaseUrl}/chat/completions (model=${cfg.llmModel})`,
      });

      const endpoint = `${cfg.llmBaseUrl.replace(/\/+$/, '')}/chat/completions`;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (cfg.llmApiKey) {
        headers.Authorization = `Bearer ${cfg.llmApiKey}`;
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: cfg.llmModel,
          temperature: cfg.llmTemperature,
          max_tokens: cfg.llmMaxTokens,
          messages: [
            { role: 'system', content: prompt },
            { role: 'user', content: userPayload },
          ],
        }),
        signal: AbortSignal.timeout(timeoutSeconds * 1000),
      });

      const rawText = await res.text();
      if (!res.ok) {
        throw new Error(`LLM API returned HTTP ${res.status}: ${rawText.slice(0, 400)}`);
      }

      type ChatCompletion = {
        choices?: Array<{
          message?: {
            content?: string | Array<{ type?: string; text?: string }>;
          };
        }>;
      };
      const data = JSON.parse(rawText) as ChatCompletion;
      const contentRaw = data.choices?.[0]?.message?.content;
      const content = typeof contentRaw === 'string'
        ? contentRaw
        : Array.isArray(contentRaw)
          ? contentRaw.map((part) => part.text || '').join('')
          : '';
      if (!content.trim()) {
        throw new Error('LLM API returned empty completion content');
      }

      const report = ensureReviewSummaryBlock(content);
      fs.mkdirSync(path.dirname(task.reportPath), { recursive: true });
      fs.writeFileSync(task.reportPath, `${report}\n`, 'utf8');
      const reportBytes = Buffer.byteLength(report, 'utf8');

      onProgress({
        stage: 'writing_report',
        reportBytes,
        completedWorkers: 1,
        activeWorkers: 0,
        message: `Report saved (${(reportBytes / 1024).toFixed(1)} KB)`,
      });

      return {
        durationMs: Date.now() - startedMs,
        llmTurns: 1,
        maxWorkers: 1,
      };
    },
  };
}
