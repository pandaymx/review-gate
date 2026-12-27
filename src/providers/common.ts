export class HttpStatusError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

export function getRepoShortName(fullRepo: string): string {
  const parts = String(fullRepo || '').split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : String(fullRepo || '');
}

export function splitRepo(fullRepo: string): { owner: string; repo: string } {
  const parts = String(fullRepo || '').split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Expected owner/repo, got: ${fullRepo}`);
  }
  return { owner: parts[0], repo: parts[1] };
}

export function isValidHttpUrl(url: string | null | undefined): boolean {
  const trimmed = String(url || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
