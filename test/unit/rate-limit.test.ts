import { describe, expect, it } from 'vitest';
import { FailureLimiter } from '../../src/rate-limit.js';

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe('FailureLimiter', () => {
  it('blocks a key only after maxFailures failures', () => {
    const c = clock();
    const limiter = new FailureLimiter({ maxFailures: 3, windowMs: 60_000, now: c.now });
    for (let i = 0; i < 3; i++) {
      expect(limiter.retryAfterSeconds('a')).toBe(0);
      limiter.recordFailure('a');
    }
    expect(limiter.retryAfterSeconds('a')).toBe(60);
    expect(limiter.retryAfterSeconds('b')).toBe(0);
  });

  it('reports the remaining wait and unblocks when the window ends', () => {
    const c = clock();
    const limiter = new FailureLimiter({ maxFailures: 1, windowMs: 60_000, now: c.now });
    limiter.recordFailure('a');
    c.advance(45_500);
    expect(limiter.retryAfterSeconds('a')).toBe(15);
    c.advance(14_500);
    expect(limiter.retryAfterSeconds('a')).toBe(0);
    expect(limiter.size).toBe(0);
  });

  it('starts a fresh count after the window has passed', () => {
    const c = clock();
    const limiter = new FailureLimiter({ maxFailures: 2, windowMs: 1_000, now: c.now });
    limiter.recordFailure('a');
    c.advance(1_000);
    limiter.recordFailure('a');
    expect(limiter.retryAfterSeconds('a')).toBe(0);
  });

  it('clears a key on reset', () => {
    const limiter = new FailureLimiter({ maxFailures: 2, windowMs: 60_000 });
    limiter.recordFailure('a');
    limiter.reset('a');
    limiter.recordFailure('a');
    expect(limiter.retryAfterSeconds('a')).toBe(0);
  });

  it('keeps memory bounded, dropping expired keys first and then the oldest', () => {
    const c = clock();
    const limiter = new FailureLimiter({
      maxFailures: 5,
      windowMs: 1_000,
      maxKeys: 100,
      now: c.now,
    });
    for (let i = 0; i < 100; i++) limiter.recordFailure(`old-${i}`);
    c.advance(1_000);
    limiter.recordFailure('fresh');
    expect(limiter.size).toBe(1);

    for (let i = 0; i < 10_000; i++) {
      limiter.recordFailure(`ip-${i}`);
      expect(limiter.size).toBeLessThanOrEqual(100);
    }
    expect(limiter.size).toBe(100);
  });

  describe('when the table is full', () => {
    const make = (c: ReturnType<typeof clock>) =>
      new FailureLimiter({ maxFailures: 2, windowMs: 60_000, maxKeys: 3, now: c.now });

    it('drops expired entries before anything else', () => {
      const c = clock();
      const limiter = make(c);
      limiter.recordFailure('blocked');
      limiter.recordFailure('blocked');
      limiter.recordFailure('stale');
      c.advance(30_000);
      limiter.recordFailure('young');
      c.advance(30_000);
      limiter.recordFailure('new');
      expect(limiter.size).toBe(2);
      expect(limiter.retryAfterSeconds('young')).toBe(0);
      limiter.recordFailure('young');
      limiter.recordFailure('young');
      expect(limiter.retryAfterSeconds('young')).toBeGreaterThan(0);
    });

    it('then drops the oldest unblocked entry and never a blocked one', () => {
      const c = clock();
      const limiter = make(c);
      limiter.recordFailure('blocked');
      limiter.recordFailure('blocked');
      limiter.recordFailure('old');
      limiter.recordFailure('newer');
      limiter.recordFailure('incoming');
      expect(limiter.size).toBe(3);
      expect(limiter.retryAfterSeconds('blocked')).toBeGreaterThan(0);
      limiter.recordFailure('old');
      expect(limiter.retryAfterSeconds('old')).toBe(0);
      limiter.recordFailure('newer');
      expect(limiter.retryAfterSeconds('newer')).toBe(0);
    });

    it('stops tracking new keys when every tracked key is blocked', () => {
      const c = clock();
      const limiter = make(c);
      for (const key of ['a', 'b', 'c']) {
        limiter.recordFailure(key);
        limiter.recordFailure(key);
      }
      limiter.recordFailure('d');
      limiter.recordFailure('d');
      limiter.recordFailure('d');
      expect(limiter.size).toBe(3);
      expect(limiter.retryAfterSeconds('d')).toBe(0);
      for (const key of ['a', 'b', 'c']) {
        expect(limiter.retryAfterSeconds(key)).toBeGreaterThan(0);
      }
    });

    it('tracks new keys again once blocked entries expire', () => {
      const c = clock();
      const limiter = make(c);
      for (const key of ['a', 'b', 'c']) {
        limiter.recordFailure(key);
        limiter.recordFailure(key);
      }
      c.advance(60_000);
      limiter.recordFailure('d');
      expect(limiter.size).toBe(1);
    });
  });
});
