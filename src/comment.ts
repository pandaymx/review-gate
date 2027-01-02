import { DEFAULT_COMMENT_MARKER_PREFIX, DEFAULT_COMMIT_STATUS_CONTEXT } from './config.ts';
import { parseReviewReportSummary } from './strategy.ts';
import type {
  CommentMarkerMeta,
  CommentPlacementDecision,
  ParsedCommentEntry,
  ReviewMode,
  SeverityCounts,
} from './types.ts';

export const ARCHIVED_MARKER = '<!-- REVIEW_GATE_ARCHIVED_ROUND -->';
export const VISUAL_HEADER_MARKER = '<!-- REVIEW_GATE_VISUAL_HEADER -->';
export const VISUAL_FOOTER_MARKER = '<!-- REVIEW_GATE_VISUAL_FOOTER -->';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function markerNameFromPrefix(markerPrefix: string): string {
  return markerPrefix.replace(/^<!--\s*/, '').trim();
}

export function buildMarkedComment(
  fullRepo: string,
  prNumber: number,
  headSha: string,
  bodyText: string,
  {
    round = 1,
    archived = false,
    markerPrefix = DEFAULT_COMMENT_MARKER_PREFIX,
  }: { round?: number; archived?: boolean; markerPrefix?: string } = {},
): string {
  const safeRound = Number.isInteger(round) && round > 0 ? round : 1;
  const archivedFlag = archived ? ' archived=1' : '';
  const marker = `${markerPrefix} repo=${fullRepo} pr=${prNumber} sha=${(headSha || '').slice(0, 12)} round=${safeRound}${archivedFlag} -->`;
  const trimmed = String(bodyText || '').trim();
  if (trimmed.startsWith(markerPrefix)) return trimmed;
  return `${marker}\n${trimmed}`;
}

export function parseCommentMarker(
  bodyText: string,
  markerPrefix = DEFAULT_COMMENT_MARKER_PREFIX,
): CommentMarkerMeta {
  const text = String(bodyText || '').trim();
  if (!text.startsWith(markerPrefix)) {
    return { matched: false, repo: '', pr: 0, sha: '', round: 0, archived: false };
  }
  const firstLine = text.split(/\r?\n/, 1)[0];
  const markerName = markerNameFromPrefix(markerPrefix);
  const m = firstLine.match(new RegExp(`^<!--\\s*${escapeRegex(markerName)}\\s+([^>]*?)-->`, 'i'));
  if (!m) {
    return { matched: false, repo: '', pr: 0, sha: '', round: 0, archived: false };
  }
  const attrs = m[1];
  const getAttr = (key: string): string => {
    const am = attrs.match(new RegExp(`\\b${key}=([^\\s]+)`, 'i'));
    return am ? am[1] : '';
  };
  const roundRaw = Number.parseInt(getAttr('round'), 10);
  const prRaw = Number.parseInt(getAttr('pr'), 10);
  const archived = getAttr('archived') === '1' || text.includes(ARCHIVED_MARKER);
  return {
    matched: true,
    repo: getAttr('repo'),
    pr: Number.isFinite(prRaw) ? prRaw : 0,
    sha: getAttr('sha'),
    round: Number.isFinite(roundRaw) && roundRaw > 0 ? roundRaw : 1,
    archived,
  };
}

export type CommentLike = {
  id?: number | string | null;
  body?: string;
  html_url?: string;
};

export function decideCommentPlacement({
  existingComments = [],
  headSha = '',
  roundMode = 'per_sha',
  markerPrefix = DEFAULT_COMMENT_MARKER_PREFIX,
}: {
  existingComments?: CommentLike[];
  headSha?: string;
  roundMode?: 'per_sha' | 'overwrite';
  markerPrefix?: string;
} = {}): CommentPlacementDecision {
  const parsedList: ParsedCommentEntry[] = [];
  for (const c of existingComments) {
    if (!c) continue;
    const body = String(c.body || '');
    if (!body.includes(markerPrefix)) continue;
    const meta = parseCommentMarker(body, markerPrefix);
    if (!meta.matched) continue;
    parsedList.push({
      id: c.id ?? null,
      body,
      html_url: c.html_url || '',
      ...meta,
    });
  }

  if (parsedList.length === 0) {
    return { action: 'create', round: 1, targetCommentId: null, archiveComment: null };
  }

  const maxRound = Math.max(0, ...parsedList.map((x) => x.round), parsedList.length);
  const latestActive = [...parsedList].reverse().find((x) => !x.archived) || null;
  const headSha12 = headSha.trim().slice(0, 12);

  if (!latestActive) {
    return { action: 'create', round: maxRound + 1, targetCommentId: null, archiveComment: null };
  }

  if (roundMode === 'overwrite' || (headSha12 && latestActive.sha && latestActive.sha === headSha12)) {
    return { action: 'patch', round: latestActive.round, targetCommentId: latestActive.id, archiveComment: null };
  }

  return { action: 'create_and_archive', round: maxRound + 1, targetCommentId: null, archiveComment: latestActive };
}

export function archivePriorPrComment(
  oldBody: string,
  {
    repo = '',
    prNumber = 0,
    oldRound = 1,
    oldSha = '',
    newRound = 2,
    newSha = '',
    newCommentId = null,
    newCommentUrl = '',
    markerPrefix = DEFAULT_COMMENT_MARKER_PREFIX,
    provider = 'forgejo',
  }: {
    repo?: string;
    prNumber?: number;
    oldRound?: number;
    oldSha?: string;
    newRound?: number;
    newSha?: string;
    newCommentId?: number | string | null;
    newCommentUrl?: string;
    markerPrefix?: string;
    provider?: 'forgejo' | 'gitea' | 'gitlab' | 'github';
  } = {},
): string {
  const raw = String(oldBody || '').trim();
  const markerMeta = parseCommentMarker(raw, markerPrefix);
  if (raw.includes(ARCHIVED_MARKER) || markerMeta.archived) {
    return raw;
  }

  const resolvedRepo = repo || markerMeta.repo;
  const resolvedPr = prNumber || markerMeta.pr;
  const resolvedOldRound = oldRound || markerMeta.round || 1;
  const resolvedOldSha12 = String(oldSha || markerMeta.sha || '').slice(0, 12);
  const oldShort8 = resolvedOldSha12.slice(0, 8) || 'HEAD';
  const newShort8 = newSha.slice(0, 8) || 'LATEST';

  const summary = parseReviewReportSummary(raw);
  const b = summary.counts.blocker;
  const h = summary.counts.high;
  const m = summary.counts.medium;
  const l = summary.counts.low;

  const markerName = markerNameFromPrefix(markerPrefix);
  const bodyWithoutOuterMarker = raw
    .replace(new RegExp(`^<!--\\s*${escapeRegex(markerName)}[^>]*-->\\s*`, 'i'), '')
    .trim();
  const newRef = newCommentUrl
    ? ` · [#${newCommentId || 'latest'}](${newCommentUrl})`
    : (newCommentId ? ` · #${newCommentId}` : '');

  const headerLine = provider === 'gitlab'
    ? `> **Round ${resolvedOldRound} review archived** (\`${oldShort8}\` · \`${summary.verdict}\` · B=${b} / H=${h} / M=${m} / L=${l})`
    : `> [!NOTE]\n> **Round ${resolvedOldRound} review archived** (\`${oldShort8}\` · \`${summary.verdict}\` · B=${b} / H=${h} / M=${m} / L=${l})`;

  return [
    `${markerPrefix} repo=${resolvedRepo} pr=${resolvedPr} sha=${resolvedOldSha12} round=${resolvedOldRound} archived=1 -->`,
    ARCHIVED_MARKER,
    headerLine,
    `> Superseded by **Round ${newRound}** (\`${newShort8}\`${newRef}). Kept for audit history.`,
    '',
    `<details><summary>Expand Round ${resolvedOldRound} report (\`${oldShort8}\`)</summary>`,
    '',
    bodyWithoutOuterMarker,
    '',
    '</details>',
  ].join('\n');
}

export function computeRiskMeter(counts: Partial<SeverityCounts> = {}): {
  score: number;
  bar: string;
  level: string;
} {
  const blocker = Math.max(0, Number(counts?.blocker ?? 0) || 0);
  const high = Math.max(0, Number(counts?.high ?? 0) || 0);
  const medium = Math.max(0, Number(counts?.medium ?? 0) || 0);
  const low = Math.max(0, Number(counts?.low ?? 0) || 0);
  const score = Math.min(100, blocker * 40 + high * 18 + medium * 6 + low * 2);
  const filled = Math.round(score / 10);
  const bar = `${'█'.repeat(filled)}${'░'.repeat(10 - filled)}`;
  let level = 'Minimal';
  if (score >= 60) level = 'High';
  else if (score >= 25) level = 'Medium';
  else if (score > 0) level = 'Low';
  return { score, bar, level };
}

export function linkifyCodeLocations(
  markdown: string,
  {
    publicBaseUrl = '',
    fullRepo = '',
    headSha = '',
    provider = 'forgejo',
  }: {
    publicBaseUrl?: string;
    fullRepo?: string;
    headSha?: string;
    provider?: 'forgejo' | 'gitea' | 'gitlab' | 'github';
  } = {},
): string {
  const base = publicBaseUrl.replace(/\/+$/, '');
  const repo = fullRepo.trim();
  const sha = headSha.trim();
  if (!base || !repo || !sha) return String(markdown || '');

  const parts = String(markdown || '').split(/(```[\s\S]*?```)/g);
  const locRe = /(?<!\[)`([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.(?:java|kt|kts|ts|tsx|js|jsx|mjs|go|rs|swift|py|sql|yml|yaml|json|md)):(\d+)(?:-(\d+))?`(?!\]\()/g;

  return parts.map((chunk, idx) => {
    if (idx % 2 === 1) return chunk;
    return chunk.replace(locRe, (_full, filePath: string, startLine: string, endLine?: string) => {
      const anchor = provider === 'gitlab'
        ? (endLine ? `#L${startLine}-${endLine}` : `#L${startLine}`)
        : (endLine ? `#L${startLine}-L${endLine}` : `#L${startLine}`);
      const label = endLine ? `${filePath}:${startLine}-${endLine}` : `${filePath}:${startLine}`;
      const fileUrl = provider === 'gitlab'
        ? `${base}/${repo}/-/blob/${sha}/${filePath}${anchor}`
        : provider === 'github'
          ? `${base}/${repo}/blob/${sha}/${filePath}${anchor}`
          : `${base}/${repo}/src/commit/${sha}/${filePath}${anchor}`;
      return `[\`${label}\`](${fileUrl})`;
    });
  }).join('');
}

export function collapseVerboseSections(markdown: string, counts: Partial<SeverityCounts> = {}): string {
  const lines = String(markdown || '').split(/\r?\n/);
  const out: string[] = [];
  let inCodeFence = false;
  let detailsDepth = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      out.push(line);
      continue;
    }
    if (!inCodeFence) {
      if (/<details(?:\s|>)/i.test(line)) detailsDepth += 1;
      if (/<\/details>/i.test(line)) detailsDepth = Math.max(0, detailsDepth - 1);
    }

    const match = !inCodeFence && detailsDepth === 0
      ? line.match(/^###\s+(?:[🟡🔵]\s*)?(Medium|Low)(?:\b|（|\s|\()/i)
      : null;
    if (!match) {
      out.push(line);
      continue;
    }

    const kind = match[1].toLowerCase();
    let end = i + 1;
    let innerFence = false;
    while (end < lines.length) {
      const cur = lines[end];
      if (/^\s*```/.test(cur)) innerFence = !innerFence;
      if (!innerFence && (/^##\s+/.test(cur) || /^###\s+/.test(cur) || /^---\s*$/.test(cur))) {
        break;
      }
      end += 1;
    }

    const sectionBody = lines.slice(i + 1, end).join('\n').trim();
    if (sectionBody.length <= 400 || sectionBody.includes('<details')) {
      out.push(line);
      continue;
    }

    const itemCount = kind === 'medium' ? Number(counts?.medium ?? 0) : Number(counts?.low ?? 0);
    const labelSuffix = itemCount > 0 ? ` (${itemCount})` : '';
    const summaryTitle = kind === 'medium'
      ? `<b>Medium findings${labelSuffix}</b> — click to expand`
      : `<b>Low suggestions${labelSuffix}</b> — click to expand`;

    out.push(`<details>\n<summary>${summaryTitle}</summary>\n\n${sectionBody}\n\n</details>`);
    out.push('');
    i = end - 1;
  }

  return out.join('\n');
}

export function formatVisualPrComment({
  fullRepo,
  prNumber,
  headSha = '',
  verdict = '',
  counts = null,
  body = '',
  publicBaseUrl = '',
  durationMs = 0,
  autoCommitStatus = true,
  autoRequestChanges = true,
  commitStatusContext = DEFAULT_COMMIT_STATUS_CONTEXT,
  botDisplayName = 'review-gate',
  reviewMode = 'full',
  prevSha = '',
  round = 1,
  prevCounts = null,
  provider = 'forgejo',
}: {
  fullRepo: string;
  prNumber: number;
  headSha?: string;
  verdict?: string;
  counts?: Partial<SeverityCounts> | null;
  body?: string;
  publicBaseUrl?: string;
  durationMs?: number;
  autoCommitStatus?: boolean;
  autoRequestChanges?: boolean;
  commitStatusContext?: string;
  botDisplayName?: string;
  reviewMode?: ReviewMode;
  prevSha?: string;
  round?: number;
  prevCounts?: Partial<SeverityCounts> | null;
  provider?: 'forgejo' | 'gitea' | 'gitlab' | 'github';
}): string {
  const rawBody = String(body || '').trim();
  if (rawBody.includes(VISUAL_HEADER_MARKER)) {
    return rawBody;
  }

  const parsed = parseReviewReportSummary(rawBody);
  const resolvedVerdict = (verdict || parsed.verdict || 'COMMENT').trim().toUpperCase();
  const resolvedCounts = counts && typeof counts === 'object' ? counts : parsed.counts;
  const blocker = Math.max(0, Number(resolvedCounts?.blocker ?? 0) || 0);
  const high = Math.max(0, Number(resolvedCounts?.high ?? 0) || 0);
  const medium = Math.max(0, Number(resolvedCounts?.medium ?? 0) || 0);
  const low = Math.max(0, Number(resolvedCounts?.low ?? 0) || 0);

  const summaryBlockMatch = rawBody.match(/<!--\s*REVIEW_SUMMARY[\s\S]*?-->/i);
  const hiddenSummary = summaryBlockMatch ? summaryBlockMatch[0].trim() : '';
  const bodyWithoutSummary = rawBody.replace(/<!--\s*REVIEW_SUMMARY[\s\S]*?-->\s*/i, '').trim();

  const enhancedBody = linkifyCodeLocations(
    collapseVerboseSections(bodyWithoutSummary, { blocker, high, medium, low }),
    { publicBaseUrl, fullRepo, headSha, provider },
  );

  const base = publicBaseUrl.replace(/\/+$/, '');
  const shortSha = headSha.slice(0, 8) || 'HEAD';
  const commitUrl = base
    ? (provider === 'gitlab'
      ? (headSha ? `${base}/${fullRepo}/-/commit/${headSha}` : `${base}/${fullRepo}/-/merge_requests/${prNumber}`)
      : provider === 'github'
        ? (headSha ? `${base}/${fullRepo}/commit/${headSha}` : `${base}/${fullRepo}/pull/${prNumber}`)
        : (headSha ? `${base}/${fullRepo}/commit/${headSha}` : `${base}/${fullRepo}/pulls/${prNumber}`))
    : '';
  const commitRef = commitUrl ? `[\`${shortSha}\`](${commitUrl})` : `\`${shortSha}\``;
  const meter = computeRiskMeter({ blocker, high, medium, low });

  let alertKind = 'WARNING';
  let headline = 'AI Review Verdict: COMMENT (review suggestions before merging)';
  let gateBadge = '`Pass (with notes)`';
  let statusText = autoCommitStatus ? `\`${commitStatusContext} = success\`` : 'disabled';
  if (resolvedVerdict === 'REQUEST_CHANGES') {
    alertKind = 'CAUTION';
    headline = 'AI Review Verdict: REQUEST_CHANGES (merge blocked)';
    gateBadge = '`Blocked`';
    statusText = autoCommitStatus
      ? `\`${commitStatusContext} = ${provider === 'gitlab' ? 'failed' : 'failure'}\``
      : 'disabled';
    if (autoRequestChanges) {
      statusText += provider === 'gitlab' ? ' · Discussion lock' : ' · Review `REQUEST_CHANGES`';
    }
  } else if (resolvedVerdict === 'APPROVE') {
    alertKind = 'TIP';
    headline = 'AI Review Verdict: APPROVE (ready to merge)';
    gateBadge = '`Passed`';
    statusText = autoCommitStatus ? `\`${commitStatusContext} = success\`` : 'disabled';
  }

  const modeTag = reviewMode === 'incremental' && prevSha
    ? ` · Incremental (\`${prevSha.slice(0, 8)}\` → \`${shortSha}\`)`
    : '';
  const roundTag = round > 1 ? ` · Round ${round}` : '';
  let deltaTag = '';
  if (prevCounts && typeof prevCounts === 'object') {
    const pairs: Array<[string, number, number]> = [
      ['B', Number(prevCounts.blocker ?? 0) || 0, blocker],
      ['H', Number(prevCounts.high ?? 0) || 0, high],
      ['M', Number(prevCounts.medium ?? 0) || 0, medium],
      ['L', Number(prevCounts.low ?? 0) || 0, low],
    ];
    const diffs = pairs
      .filter(([, prevVal, curVal]) => prevVal !== curVal || curVal > 0 || prevVal > 0)
      .map(([lbl, prevVal, curVal]) => `${lbl} \`${prevVal}→${curVal}\``);
    if (diffs.length > 0) {
      deltaTag = ` · Delta: ${diffs.join(' / ')}`;
    }
  }

  const headerLines = [
    hiddenSummary || null,
    VISUAL_HEADER_MARKER,
    provider === 'gitlab' ? null : `> [!${alertKind}]`,
    `> **${headline}**`,
    `> Commit: ${commitRef}${roundTag}${deltaTag}${modeTag} · Risk: \`${meter.bar}\` **${meter.score}/100** (${meter.level}) · Gate: ${statusText}`,
    '',
    '| Blocker | High | Medium | Low | Gate |',
    '| :---: | :---: | :---: | :---: | :---: |',
    `| **${blocker}** | **${high}** | **${medium}** | **${low}** | ${gateBadge} |`,
    '',
    '---',
  ].filter((x): x is string => x !== null).join('\n');

  const durationLabel = durationMs > 0 ? ` · ${Math.round(durationMs / 1000)}s` : '';
  const footerParts = [VISUAL_FOOTER_MARKER];
  if (resolvedVerdict === 'REQUEST_CHANGES') {
    const dismissInstruction = provider === 'gitlab'
      ? `1. Project Maintainers can resolve the \`${botDisplayName}\` lock discussion thread in this MR.`
      : `1. Repository Owners can click **Dismiss review** on the \`${botDisplayName}\` review in this PR.`;
    footerParts.push(
      '',
      '<details>',
      '<summary>False positive or emergency hotfix? Expand override instructions</summary>',
      '',
      dismissInstruction,
      '2. Override the required commit status check (recorded in run history):',
      '```bash',
      `review-gate override-pass --repo ${fullRepo} --pr ${prNumber} --reason "<reason>" --actor owner`,
      '```',
      '',
      '</details>',
    );
  }
  footerParts.push(
    '',
    `<sup>Automated by <code>${botDisplayName}</code> · Commit <code>${shortSha}</code>${durationLabel} · Push a new commit to trigger re-review</sup>`,
  );

  return `${headerLines}\n\n${enhancedBody}\n\n${footerParts.join('\n')}`;
}
