import fs from 'node:fs';
import path from 'node:path';
import type { ReviewGateConfig, ReviewTask } from './types.ts';

export const BUILTIN_REVIEW_GUIDELINES = `# Pull Request Review Instructions

You are a strict, read-only senior software engineer performing a production pull request review.

## Core Rules
- Never modify repository files, create commits, push branches, or merge PRs.
- Ground every finding in the provided diff or local source context.
- Begin every report with this exact machine-readable header:

<!-- REVIEW_SUMMARY
VERDICT: APPROVE|COMMENT|REQUEST_CHANGES
COUNTS: Blocker=X High=Y Medium=Z Low=W
-->

## Verdict Rubric
- REQUEST_CHANGES: Blocker > 0 or High > 0.
- COMMENT: Blocker = 0 and High = 0, with worthwhile Medium or Low notes.
- APPROVE: Clean change with no blocking findings.

## Output Structure
1. Concise intent summary and compact impact table (Area | Risk | Notes).
2. Findings overview table (ID | Severity | Testability | Location | Summary | Key Verification).
3. Detailed findings using \`path/to/file.ext:line\` locations; label every Blocker/High/Medium item [Testable] or [Hard-to-Test] with concrete verification steps and before/after expectations. Group Medium and Low under \`### Medium\` and \`### Low\`.
4. Actionable \`- [ ]\` verification checklist.`;

export function loadReviewGuidelines(cfg: ReviewGateConfig): string {
  if (cfg.reviewPromptFile && fs.existsSync(cfg.reviewPromptFile)) {
    try {
      return fs.readFileSync(cfg.reviewPromptFile, 'utf8').trim();
    } catch {
      // Fallback below
    }
  }
  const bundledPath = path.resolve(process.cwd(), 'prompts', 'default-review.md');
  if (fs.existsSync(bundledPath)) {
    try {
      return fs.readFileSync(bundledPath, 'utf8').trim();
    } catch {
      // Fallback below
    }
  }
  return BUILTIN_REVIEW_GUIDELINES;
}

export function buildReviewPrompt(cfg: ReviewGateConfig, task: ReviewTask): string {
  const guidelines = loadReviewGuidelines(cfg);
  const isIncremental = task.reviewMode === 'incremental' && Boolean(task.prevReportPath) && Boolean(task.deltaPath);
  const prevShort = (task.prevSha || '').slice(0, 8);
  const headShort = (task.headSha || '').slice(0, 8);

  if (isIncremental) {
    return [
      guidelines,
      '',
      '---',
      `# Task: Incremental Delta Re-Review (${prevShort} -> ${headShort})`,
      `Repository: ${task.repo} | PR #${task.prNumber} | Title: ${task.title || 'Untitled'}`,
      `Previous Report: ${task.prevReportPath}`,
      `Delta Context JSON: ${task.deltaPath} (${task.deltaSummary?.commits ?? 0} commits, ${task.deltaSummary?.files.length ?? 0} files)`,
      `Output Report Path: ${task.reportPath}`,
      '',
      'Focus exclusively on:',
      '1. Verifying whether every previous Blocker/High/Medium/Low finding is fixed in the delta diff.',
      '2. Auditing the delta diff for any new regressions or subtle issues (with [Testable]/[Hard-to-Test] verification steps).',
      `Start the report body with a \`## 0. Delta Verification (${prevShort} -> ${headShort})\` table (ID | Prior Severity | Status | Evidence).`,
      'Never modify source code, post comments, or push commits. Write the full Markdown report to Output Report Path.',
    ].join('\n');
  }

  return [
    guidelines,
    '',
    '---',
    `# Task: Full Pull Request Review`,
    `Repository: ${task.repo} | PR #${task.prNumber} | Head: ${task.headSha} | Title: ${task.title || 'Untitled'}`,
    task.htmlUrl ? `PR URL: ${task.htmlUrl}` : '',
    `Output Report Path: ${task.reportPath}`,
    task.dryRun ? 'Mode: DRY-RUN (report only, no PR mutations).' : 'Mode: LIVE (host handles comment, review, and status updates).',
    '',
    'Perform a strict, read-only review and save the complete Markdown report starting with `<!-- REVIEW_SUMMARY ... -->` to Output Report Path.',
  ].filter(Boolean).join('\n');
}
