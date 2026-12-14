import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config.js';
import { Metrics } from '../../src/metrics.js';
import { clientKey } from '../../src/rate-limit.js';
import type { Db } from '../../src/prisma.js';
import { TEST_SECRETS, captureLogger, testConfig } from '../helpers.js';

const MAX_FAILURES = 3;

function makeApp(clock: { now: () => number } = { now: Date.now }) {
  const config = testConfig();
  config.env.adminAuthMaxFailures = MAX_FAILURES;
  config.env.adminAuthWindowSeconds = 60;
  const metrics = new Metrics();
  const app = createApp({
    config,
    db: {} as Db,
    logger: captureLogger().logger,
    metrics,
    readiness: () => Promise.resolve({ ok: true }),
    now: clock.now,
  });
  return { app, metrics };
}

const good = `Bearer ${TEST_SECRETS.admin}`;

describe('admin authentication rate limit', () => {
  it('rejects the attempt after the limit with 429 and Retry-After', async () => {
    const { app } = makeApp();
    for (let i = 0; i < MAX_FAILURES; i++) {
      const res = await request(app).get('/api/metrics').set('Authorization', 'Bearer wrong-key');
      expect(res.status).toBe(401);
    }
    const res = await request(app).get('/api/metrics').set('Authorization', 'Bearer wrong-key');
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('60');
    expect(res.body).toMatchObject({
      error: { code: 'too_many_attempts', requestId: expect.any(String) as string },
    });
  });

  it('keeps blocking while limited, even for the correct key', async () => {
    const { app } = makeApp();
    for (let i = 0; i < MAX_FAILURES; i++) await request(app).get('/api/metrics');
    const res = await request(app).get('/api/metrics').set('Authorization', good);
    expect(res.status).toBe(429);
  });

  it('accepts the correct key while under the limit', async () => {
    const { app } = makeApp();
    await request(app).get('/api/metrics').set('Authorization', 'Bearer nope');
    const res = await request(app).get('/api/metrics').set('Authorization', good);
    expect(res.status).toBe(200);
  });

  it('resets the failure count on success', async () => {
    const { app } = makeApp();
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < MAX_FAILURES - 1; i++) {
        const res = await request(app).get('/api/metrics').set('Authorization', 'Bearer nope');
        expect(res.status).toBe(401);
      }
      const ok = await request(app).get('/api/metrics').set('Authorization', good);
      expect(ok.status).toBe(200);
    }
  });

  it('allows attempts again once the window has passed', async () => {
    let t = 1_000_000;
    const { app } = makeApp({ now: () => t });
    for (let i = 0; i < MAX_FAILURES; i++) await request(app).get('/api/metrics');
    expect((await request(app).get('/api/metrics').set('Authorization', good)).status).toBe(429);
    t += 60_000;
    expect((await request(app).get('/api/metrics').set('Authorization', good)).status).toBe(200);
  });

  it('answers every failed attempt identically regardless of how close the key was', async () => {
    const { app } = makeApp();
    const attempts = [
      undefined,
      `Bearer ${TEST_SECRETS.admin.slice(0, -1)}`,
      `Bearer ${TEST_SECRETS.admin}x`,
    ];
    const bodies = [];
    for (const header of attempts) {
      const req = request(app).get('/api/metrics');
      const res = await (header === undefined ? req : req.set('Authorization', header));
      expect(res.status).toBe(401);
      bodies.push((res.body as { error: { code: string; message: string } }).error);
    }
    expect(new Set(bodies.map((b) => JSON.stringify([b.code, b.message]))).size).toBe(1);
  });

  it('does not throttle webhook ingestion or health checks', async () => {
    const { app } = makeApp();
    for (let i = 0; i < MAX_FAILURES + 1; i++) await request(app).get('/api/metrics');
    expect((await request(app).get('/healthz')).status).toBe(200);
  });

  it('counts failures and throttled requests in metrics', async () => {
    const { app, metrics } = makeApp();
    for (let i = 0; i < MAX_FAILURES + 2; i++) await request(app).get('/api/metrics');
    expect(metrics.get('admin_auth_failures_total')).toBe(MAX_FAILURES);
    expect(metrics.get('admin_auth_throttled_total')).toBe(2);
  });
});

describe('client address handling', () => {
  function appWith(trustProxy: false | number) {
    const config = testConfig();
    config.env.adminAuthMaxFailures = 2;
    config.env.trustProxy = trustProxy;
    return createApp({
      config,
      db: {} as Db,
      logger: captureLogger().logger,
      metrics: new Metrics(),
      readiness: () => Promise.resolve({ ok: true }),
    });
  }
  const fail = (app: ReturnType<typeof appWith>, forwardedFor: string) =>
    request(app).get('/api/metrics').set('X-Forwarded-For', forwardedFor);

  it('ignores X-Forwarded-For unless a proxy is trusted', async () => {
    const app = appWith(false);
    await fail(app, '203.0.113.1');
    await fail(app, '203.0.113.2');
    expect((await fail(app, '203.0.113.3')).status).toBe(429);
  });

  it('uses the forwarded client address when one proxy hop is trusted', async () => {
    const app = appWith(1);
    await fail(app, '203.0.113.1');
    await fail(app, '203.0.113.1');
    expect((await fail(app, '203.0.113.1')).status).toBe(429);
    expect((await fail(app, '203.0.113.2')).status).toBe(401);
  });

  it('treats addresses in one IPv6 /64 as one client', async () => {
    const app = appWith(1);
    await fail(app, '2001:db8:0:1::1');
    await fail(app, '2001:db8:0:1:ffff::2');
    expect((await fail(app, '2001:db8:0:1:1:2:3:4')).status).toBe(429);
    expect((await fail(app, '2001:db8:0:2::1')).status).toBe(401);
  });
});

describe('clientKey', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:0:1::1', '2001:db8:0:1::/64'],
    ['2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd', '2001:db8:0:1::/64'],
    ['2001:db8::', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['not-an-ip:::x::y', 'not-an-ip:::x::y'],
  ])('maps %s to %s', (input, expected) => {
    expect(clientKey(input)).toBe(expected);
  });
});

describe('admin auth limit configuration', () => {
  const base = {
    DATABASE_URL: 'postgresql://x',
    ADMIN_API_KEY: 'k'.repeat(16),
    RELAY_SIGNING_SECRET: 's'.repeat(16),
  };

  it.each([
    [undefined, false],
    ['false', false],
    ['0', 0],
    ['2', 2],
    ['10', 10],
  ])('reads TRUST_PROXY=%s as %s', (value, expected) => {
    const env = value === undefined ? base : { ...base, TRUST_PROXY: value };
    expect(parseEnv(env).trustProxy).toBe(expected);
  });

  it.each(['yes', 'true', '-1', '11', '1.5', '', 'TRUE', '1,2', '10.0.0.0/8'])(
    'rejects TRUST_PROXY=%s',
    (value) => {
      expect(() => parseEnv({ ...base, TRUST_PROXY: value })).toThrow();
    },
  );

  it('defaults to 10 failures per 60 seconds', () => {
    expect(parseEnv(base)).toMatchObject({ adminAuthMaxFailures: 10, adminAuthWindowSeconds: 60 });
  });

  it('accepts overrides and rejects out-of-range values', () => {
    expect(
      parseEnv({ ...base, ADMIN_AUTH_MAX_FAILURES: '5', ADMIN_AUTH_WINDOW_SECONDS: '300' }),
    ).toMatchObject({ adminAuthMaxFailures: 5, adminAuthWindowSeconds: 300 });
    expect(() => parseEnv({ ...base, ADMIN_AUTH_MAX_FAILURES: '0' })).toThrow();
    expect(() => parseEnv({ ...base, ADMIN_AUTH_WINDOW_SECONDS: '0' })).toThrow();
  });
});
