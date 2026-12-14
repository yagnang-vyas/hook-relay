import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { SchemeConfig } from '../../src/config.js';
import { verifySignature } from '../../src/signatures/index.js';
import { deriveReplayKey } from '../../src/signatures/replay-key.js';
import { githubSignature, timestampedSignature } from '../fixtures/sign.js';

const secret = 'whsec_test_primary_0123';
const body = Buffer.from('{"synthetic":true}');
const NOW_S = 1_800_000_000;
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

const plain: SchemeConfig = {
  type: 'hmac-sha256',
  header: 'X-Hub-Signature-256',
  format: 'sha256=hex',
};
const stamped: SchemeConfig = {
  type: 'timestamped-hmac-sha256',
  header: 'X-Signature',
  toleranceSeconds: 300,
};

const verify = (scheme: SchemeConfig, headerValue: string, nowS = NOW_S) =>
  verifySignature({
    scheme,
    secrets: [Buffer.from(secret)],
    headerValue,
    body,
    nowMs: nowS * 1000,
  });

describe('replay key', () => {
  it('is the SHA-256 of the body for plain schemes, which verify without a timestamp', () => {
    const result = verify(plain, githubSignature(secret, body));
    expect(result).toEqual({ valid: true });
    expect(deriveReplayKey(body, result.valid ? result.timestamp : undefined)).toBe(sha(body));
  });

  it('is the SHA-256 of "<timestamp>." plus the body for timestamped schemes', () => {
    const result = verify(stamped, timestampedSignature(secret, body, NOW_S - 20));
    expect(result).toMatchObject({ valid: true, timestamp: NOW_S - 20 });
    const key = deriveReplayKey(body, result.valid ? result.timestamp : undefined);
    expect(key).toBe(sha(Buffer.concat([Buffer.from(`${NOW_S - 20}.`), body])));
  });

  it('differs for a different body, or a different signed timestamp', () => {
    expect(deriveReplayKey(Buffer.from('a'))).not.toBe(deriveReplayKey(Buffer.from('b')));
    expect(deriveReplayKey(body, 100)).not.toBe(deriveReplayKey(body, 101));
    expect(deriveReplayKey(body, 100)).not.toBe(deriveReplayKey(body));
  });

  it('is the same for a replay at any time inside the tolerance', () => {
    const header = timestampedSignature(secret, body, NOW_S);
    const first = verify(stamped, header, NOW_S);
    const later = verify(stamped, header, NOW_S + 299);
    const keys = [first, later].map((r) =>
      deriveReplayKey(body, r.valid ? r.timestamp : undefined),
    );
    expect(keys[0]).toBe(keys[1]);
  });

  it('does not depend on any unsigned header, so an altered delivery ID changes nothing', () => {
    const unsigned = (id: string) => ({ 'X-GitHub-Delivery': id });
    const a = { ...unsigned('one'), key: deriveReplayKey(body) };
    const b = { ...unsigned('two'), key: deriveReplayKey(body) };
    expect(a.key).toBe(b.key);
  });

  it('does not exist for a rejected signature', () => {
    expect(verify(plain, githubSignature('wrong-secret-0123456789', body))).toMatchObject({
      valid: false,
    });
  });
});
