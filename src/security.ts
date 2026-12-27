import crypto from 'node:crypto';
import net from 'node:net';
import type { IncomingHttpHeaders } from 'node:http';

const SAFE_REPORT_NAME_RE = /^[a-zA-Z0-9._-]+\.md$/;

export type RequestLike = {
  socket?: { remoteAddress?: string | undefined } | null;
  headers?: IncomingHttpHeaders | Record<string, string | string[] | undefined>;
};

export function isAllowedInternalIp(rawIp: string | null | undefined): boolean {
  if (!rawIp) return false;
  let ip = String(rawIp).trim().replace(/^\[|\]$/g, '');
  if (!ip) return false;
  ip = ip.replace(/^::ffff:/i, '').replace(/%[^%]+$/, '');
  if (ip === 'localhost') return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 127) return true;
    if (parts[0] === 10) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '0:0:0:0:0:0:0:1') return true;
    if (/^(fd7a:115c:a1e0:|fe80:)/i.test(lower)) return true;
    return false;
  }
  return false;
}

export function isInternalRequest(req: RequestLike): boolean {
  const peerIp = req?.socket?.remoteAddress || '';
  if (!isAllowedInternalIp(peerIp)) return false;

  const headers = req?.headers || {};
  const rawXff = headers['x-forwarded-for'];
  const xffStr = Array.isArray(rawXff) ? rawXff.join(',') : String(rawXff || '');
  if (xffStr.trim()) {
    const hops = xffStr.split(',').map((s) => s.trim()).filter(Boolean);
    if (hops.length === 0 || hops.some((hop) => !isAllowedInternalIp(hop))) {
      return false;
    }
  }

  const rawRealIp = headers['x-real-ip'];
  const realIpStr = Array.isArray(rawRealIp) ? rawRealIp[0] : String(rawRealIp || '');
  if (realIpStr.trim() && !isAllowedInternalIp(realIpStr.trim())) {
    return false;
  }

  return true;
}

export function verifyHmacSignature(
  secret: string,
  rawBodyBuf: Buffer,
  headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>,
): boolean {
  if (!secret) return false;
  let sigHeader = '';
  for (const name of ['x-forgejo-signature', 'x-gitea-signature', 'x-hub-signature-256']) {
    const raw = headers[name];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value === 'string' && value.trim()) {
      sigHeader = value.trim();
      break;
    }
  }
  if (!sigHeader) return false;
  const providedHex = sigHeader.replace(/^sha256=/i, '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) return false;
  const expectedHex = crypto.createHmac('sha256', secret).update(rawBodyBuf).digest('hex').toLowerCase();
  return crypto.timingSafeEqual(Buffer.from(providedHex, 'hex'), Buffer.from(expectedHex, 'hex'));
}

export function verifyGitLabWebhookToken(
  secret: string,
  headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>,
): boolean {
  if (!secret) return false;
  const raw = headers['x-gitlab-token'];
  const provided = (Array.isArray(raw) ? raw[0] : raw || '').trim();
  if (!provided) return false;
  const expectedBuf = Buffer.from(secret, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function isSafeReportFilename(filename: string): boolean {
  if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
    return false;
  }
  return SAFE_REPORT_NAME_RE.test(filename);
}
