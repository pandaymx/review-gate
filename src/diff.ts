export type TruncatedDiffResult = {
  diff: string;
  truncated: boolean;
  totalBytes: number;
  truncatedFiles: string[];
};

export function truncateDiffByFile(diffText: string, maxBytes = 120000): TruncatedDiffResult {
  const safeDiff = diffText || '';
  const totalBytes = Buffer.byteLength(safeDiff, 'utf8');
  if (totalBytes <= maxBytes) {
    return { diff: safeDiff, truncated: false, totalBytes, truncatedFiles: [] };
  }

  const sections = safeDiff.split(/(?=^diff --git )/m).filter(Boolean);
  const kept: string[] = [];
  const truncatedFiles: string[] = [];
  let usedBytes = 0;

  for (const sec of sections) {
    const secBytes = Buffer.byteLength(sec, 'utf8');
    const fileMatch = sec.match(/^diff --git a\/(.+?) b\/(.+?)$/m);
    const filename = fileMatch ? fileMatch[2] : 'unknown';
    if (usedBytes + secBytes <= maxBytes) {
      kept.push(sec);
      usedBytes += secBytes;
    } else if (usedBytes < maxBytes && kept.length === 0) {
      const buf = Buffer.from(sec, 'utf8').subarray(0, Math.max(1024, maxBytes - 256));
      kept.push(`${buf.toString('utf8')}\n... [truncated single file diff: ${filename}]`);
      truncatedFiles.push(filename);
      usedBytes = maxBytes;
    } else {
      truncatedFiles.push(filename);
    }
  }

  const notice = truncatedFiles.length > 0
    ? `\n\n[DIFF TRUNCATED: total=${totalBytes}B > limit=${maxBytes}B; omitted files (${truncatedFiles.length}): ${truncatedFiles.join(', ')}]\n`
    : '';

  return {
    diff: kept.join('') + notice,
    truncated: truncatedFiles.length > 0,
    totalBytes,
    truncatedFiles,
  };
}
