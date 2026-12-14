import { createHash } from 'node:crypto';

/**
 * Identity of a signed request, built only from material the signature covers: the body for plain
 * HMAC schemes, and `<timestamp>.<body>` (the exact string that was signed) for timestamped ones.
 * Unsigned headers cannot change it, so an altered or dropped delivery-ID header on a captured
 * request still yields the same key.
 */
export function deriveReplayKey(body: Buffer, signedTimestamp?: number): string {
  const hash = createHash('sha256');
  if (signedTimestamp !== undefined) hash.update(`${signedTimestamp}.`);
  return hash.update(body).digest('hex');
}
