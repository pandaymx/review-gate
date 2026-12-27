import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isAllowedInternalIp,
  isInternalRequest,
  isSafeReportFilename,
  verifyGitLabWebhookToken,
  verifyHmacSignature,
} from '../src/security.ts';

test('isAllowedInternalIp allows loopback, LAN, and Tailscale ranges only', () => {
  const allowed = [
    '127.0.0.1',
    '::1',
    '0:0:0:0:0:0:0:1',
    '::ffff:127.0.0.1',
    'localhost',
    '192.168.1.10',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.254',
    '100.64.0.1',
    '100.100.100.100',
    '100.127.255.254',
    'fd7a:115c:a1e0::1234',
    'fe80::1%eth0',
    '[::1]',
  ];
  for (const ip of allowed) {
    assert.equal(isAllowedInternalIp(ip), true, `expected ${ip} to be allowed`);
  }

  const rejected = [
    '172.15.0.1',
    '172.32.0.1',
    '100.63.255.255',
    '100.128.0.1',
    '8.8.8.8',
    '1.1.1.1',
    '203.0.113.10',
    '2001:db8::1',
    '10.evil.com',
    '',
    '   ',
    null,
    undefined,
  ];
  for (const ip of rejected) {
    assert.equal(isAllowedInternalIp(ip), false, `expected ${String(ip)} to be rejected`);
  }
});

test('isInternalRequest checks peer IP, all X-Forwarded-For hops, and X-Real-IP', () => {
  const mk = (remoteAddress: string, headers: Record<string, string> = {}) => ({
    socket: { remoteAddress },
    headers,
  });

  assert.equal(isInternalRequest(mk('127.0.0.1')), true);
  assert.equal(isInternalRequest(mk('100.64.10.20')), true);
  assert.equal(
    isInternalRequest(mk('127.0.0.1', {
      'x-forwarded-for': '100.64.10.20, 100.64.10.21',
      'x-real-ip': '100.64.10.21',
    })),
    true,
  );

  assert.equal(isInternalRequest(mk('203.0.113.5')), false);
  assert.equal(isInternalRequest(mk('127.0.0.1', { 'x-forwarded-for': '203.0.113.5' })), false);
  assert.equal(isInternalRequest(mk('127.0.0.1', { 'x-forwarded-for': '203.0.113.5, 100.64.10.21' })), false);
  assert.equal(isInternalRequest(mk('127.0.0.1', { 'x-forwarded-for': ' , ' })), false);
  assert.equal(isInternalRequest(mk('127.0.0.1', { 'x-real-ip': '203.0.113.5' })), false);
});

test('verifyHmacSignature validates Forgejo/Gitea/GitHub sha256 signatures', () => {
  const secret = 'test-secret-123';
  const body = Buffer.from('{"action":"opened"}', 'utf8');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');

  assert.equal(verifyHmacSignature(secret, body, { 'x-forgejo-signature': sig }), true);
  assert.equal(verifyHmacSignature(secret, body, { 'x-gitea-signature': sig }), true);
  assert.equal(verifyHmacSignature(secret, body, { 'x-hub-signature-256': `sha256=${sig}` }), true);
  assert.equal(verifyHmacSignature(secret, body, { 'x-forgejo-signature': 'deadbeef' }), false);
  assert.equal(verifyHmacSignature(secret, body, { 'x-forgejo-signature': '0'.repeat(64) }), false);
  assert.equal(verifyHmacSignature('', body, { 'x-forgejo-signature': sig }), false);
});

test('verifyGitLabWebhookToken validates x-gitlab-token in constant time', () => {
  assert.equal(verifyGitLabWebhookToken('gl-secret-xyz', { 'x-gitlab-token': 'gl-secret-xyz' }), true);
  assert.equal(verifyGitLabWebhookToken('gl-secret-xyz', { 'x-gitlab-token': 'gl-secret-xy0' }), false);
  assert.equal(verifyGitLabWebhookToken('gl-secret-xyz', { 'x-gitlab-token': 'short' }), false);
  assert.equal(verifyGitLabWebhookToken('gl-secret-xyz', {}), false);
  assert.equal(verifyGitLabWebhookToken('', { 'x-gitlab-token': 'gl-secret-xyz' }), false);
});

test('isSafeReportFilename blocks traversal and non-markdown files', () => {
  assert.equal(isSafeReportFilename('api-gateway_pr42_abcdef123456.md'), true);
  assert.equal(isSafeReportFilename('../secret.md'), false);
  assert.equal(isSafeReportFilename('sub/report.md'), false);
  assert.equal(isSafeReportFilename('sub\\report.md'), false);
  assert.equal(isSafeReportFilename('report.txt'), false);
  assert.equal(isSafeReportFilename(''), false);
});
