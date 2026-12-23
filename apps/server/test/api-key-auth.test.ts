// PLAN-060 S4, SPEC-060 §4.3, §4.4, §5.5 item 5, §6.2, §10 (AC-4, AC-5, AC-15 request logs, AC-26,
// the unit half of AC-10): signing in with a key, through the whole app and fakes.
import { request as httpRequest } from 'node:http';
import { encodeSocketConnectParams, SOCKET_PATH, CloseCode } from '@surface/sync-protocol';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashApiKeyToken } from '../src/auth/api-keys.js';
import { INVALID_KEY_MESSAGE } from '../src/auth/credential.js';
import { KEY_TOUCH_EVERY_MS, pgApiKeyStore } from '../src/auth/key-auth.js';
import { actorFor, captureLogs } from './helpers.js';
import { keyApp, type KeyApp } from './key-app.js';
import { scriptedPool, skipExecutor } from './skip-fixtures.js';

let k: KeyApp;
beforeEach(async () => {
  k = await keyApp();
});
afterEach(async () => {
  await k.close();
});

const call = (headers: Record<string, string>, url = '/api/ops/issue.get', method = 'POST') =>
  k.app.inject({
    method: method as 'POST',
    url,
    headers,
    payload: method === 'POST' ? {} : undefined,
  });

/** A body without the correlation id, which is the only part that may differ. */
function withoutCorrelation(body: string): unknown {
  const parsed = JSON.parse(body) as { error: Record<string, unknown> };
  const { correlationId: _correlationId, ...error } = parsed.error;
  return { ...parsed, error };
}

describe('an invalid key (AC-4)', () => {
  it('gets one answer for a malformed, unknown, revoked and inactive-owner key, and no lookup for a malformed one', async () => {
    const revoked = k.keys.add({ revoked: true });
    const inactive = k.keys.add({ ownerActive: false });
    const unknown = `sfc_${'B'.repeat(43)}`;
    const tokens = [
      'sfc_',
      'sfc_short',
      `sfc_${'!'.repeat(43)}`,
      `sfc_${'B'.repeat(44)}`,
      unknown,
      revoked.token,
      inactive.token,
    ];
    const answers = [];
    const lookupsBefore = k.keys.lookups.length;
    for (const token of tokens) {
      const res = await call({ authorization: `Bearer ${token}` });
      expect(res.statusCode).toBe(401);
      answers.push({
        body: withoutCorrelation(res.body),
        www: res.headers['www-authenticate'],
        cache: res.headers['cache-control'],
        vary: res.headers['vary'],
        cookie: res.headers['set-cookie'],
      });
    }
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0]).toEqual({
      body: {
        ok: false,
        error: { code: 'UNAUTHENTICATED', message: INVALID_KEY_MESSAGE },
      },
      www: 'Bearer realm="Surface"',
      cache: 'no-store',
      vary: 'Authorization, Cookie',
      cookie: undefined,
    });
    // Only the three well-formed tokens reached the database.
    expect(k.keys.lookups.length - lookupsBefore).toBe(3);
  });

  it('is still 503 while the server starts', async () => {
    const starting = await keyApp({ ready: false });
    try {
      const res = await starting.app.inject({
        method: 'POST',
        url: '/api/ops/issue.get',
        headers: { authorization: `Bearer sfc_${'B'.repeat(43)}` },
        payload: {},
      });
      expect(res.statusCode).toBe(503);
      expect(starting.keys.lookups).toEqual([]);
    } finally {
      await starting.close();
    }
  });
});

describe('a valid key (SPEC-060 §4.3, §4.4)', () => {
  it('acts as its owner, as an api actor with its own scope, with no-store and Vary', async () => {
    const { token, key } = k.keys.add({
      role: 'admin',
      permissions: ['read'],
      memberships: [{ teamId: 'team-a', private: true }],
    });
    const res = await call({ authorization: `Bearer ${token}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['vary']).toBe('Authorization, Cookie');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(k.calls).toEqual([
      {
        name: 'issue.get',
        kind: 'api',
        userId: key.userId,
        apiKeyId: key.keyId,
        role: 'admin',
        memberOf: ['team-a'],
      },
    ]);
  });

  it('acts as the key’s owner when the cookie belongs to someone else, and ignores the cookie (E1)', async () => {
    const { token, key } = k.keys.add();
    const person = k.signIn();
    const before = k.counts.sessionLookups;
    await call({ authorization: `Bearer ${token}`, cookie: person.cookie });
    expect(k.calls.map((c) => c.userId)).toEqual([key.userId]);
    expect(k.counts.sessionLookups).toBe(before);
  });

  it('treats a Basic or foreign Bearer header as absent: the cookie and its CSRF check apply (E3)', async () => {
    const person = k.signIn();
    for (const authorization of ['Basic dXNlcjpwYXNz', 'Bearer eyJhbGciOiJIUzI1NiJ9.e30.x']) {
      const refused = await call({ authorization, cookie: person.cookie });
      expect(refused.statusCode).toBe(403);
      expect(refused.json<{ error: { code: string } }>().error.code).toBe('CSRF_INVALID');
      const allowed = await call({
        authorization,
        cookie: person.cookie,
        'x-csrf-token': person.csrf,
      });
      expect(allowed.statusCode).toBe(200);
    }
    expect(k.calls.map((c) => [c.kind, c.userId])).toEqual([
      ['user', person.userId],
      ['user', person.userId],
    ]);
    expect(k.keys.lookups).toEqual([]);
  });

  it('never accepts a key in a query string (E5)', async () => {
    const { token } = k.keys.add();
    const res = await k.app.inject({ method: 'GET', url: `/api/ops?key=${token}&token=${token}` });
    expect(res.statusCode).toBe(401);
    expect(k.keys.lookups).toEqual([]);
  });
});

describe('two Authorization headers (E6)', () => {
  /** Sent as two header lines, which `inject` can't do. Node keeps only the first. */
  async function twoHeaders(first: string, second: string): Promise<number> {
    if (!k.app.server.listening) await k.app.listen({ port: 0, host: '127.0.0.1' });
    const address = k.app.server.address();
    if (address === null || typeof address === 'string') throw new Error('not listening');
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port: address.port, path: '/api/ops/issue.get', method: 'POST' },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      // An array makes Node send two header lines; the server keeps the first.
      req.setHeader('authorization', [first, second]);
      req.setHeader('content-type', 'application/json');
      req.on('error', reject);
      req.end('{}');
    });
  }

  it('reads the first header only, and never both as two credentials', async () => {
    const { token } = k.keys.add();
    const garbage = `Bearer sfc_${'C'.repeat(43)}`;
    expect(await twoHeaders(`Bearer ${token}`, garbage)).toBe(200);
    expect(await twoHeaders(garbage, `Bearer ${token}`)).toBe(401);
  });

  it('reads a comma-separated list as one malformed key', async () => {
    const { token } = k.keys.add();
    const res = await call({ authorization: `Bearer ${token}, Bearer ${token}` });
    expect(res.statusCode).toBe(401);
  });
});

describe('what applies from the next request (AC-5, E7)', () => {
  it('applies a role change, a team change, a revocation and a deactivation at once', async () => {
    const { token, key } = k.keys.add({ role: 'admin' });
    const headers = { authorization: `Bearer ${token}` };
    await call(headers);
    key.role = 'member';
    key.memberships = [{ teamId: 'sec', private: true }];
    await call(headers);
    key.memberships = [];
    await call(headers);
    expect(k.calls.map((c) => [c.role, c.memberOf])).toEqual([
      ['admin', []],
      ['member', ['sec']],
      ['member', []],
    ]);
    key.ownerActive = false;
    expect((await call(headers)).statusCode).toBe(401);
    key.ownerActive = true;
    expect((await call(headers)).statusCode).toBe(200);
    key.revoked = true;
    expect((await call(headers)).statusCode).toBe(401);
  });

  it('writes lastUsedAt at most every 5 minutes, and a failed write does not fail the request', async () => {
    const { token, key } = k.keys.add();
    const headers = { authorization: `Bearer ${token}` };
    for (let i = 0; i < 4; i += 1) {
      expect((await call(headers)).statusCode).toBe(200);
      await k.credentials.settled();
    }
    expect(k.keys.touches).toHaveLength(1);
    k.clock.now = new Date(k.clock.now.getTime() + KEY_TOUCH_EVERY_MS - 1000);
    await call(headers);
    await k.credentials.settled();
    expect(k.keys.touches).toHaveLength(1);
    k.clock.now = new Date(k.clock.now.getTime() + 2000);
    await call(headers);
    await k.credentials.settled();
    expect(k.keys.touches).toHaveLength(2);

    k.keys.failTouch = true;
    k.clock.now = new Date(k.clock.now.getTime() + 2 * KEY_TOUCH_EVERY_MS);
    const res = await call(headers);
    await k.credentials.settled();
    expect(res.statusCode).toBe(200);
    const warning = k.logs.lines.find(
      (line) => line['msg'] === 'could not record the key’s last use',
    );
    expect(warning).toMatchObject({ level: 'warn', apiKeyId: key.keyId });
    expect(k.logs.text()).not.toContain(token);
  });
});

describe('/sync/* with a key (SPEC-060 §4.3, §5.5 item 5)', () => {
  const sync: [string, 'GET' | 'POST'][] = [
    ['/sync/bootstrap', 'GET'],
    ['/sync/content', 'GET'],
    ['/sync/mutate', 'POST'],
  ];

  it.each(sync)('is 403 for a valid key and sends no data: %s', async (url, method) => {
    const { token } = k.keys.add();
    const person = k.signIn();
    const res = await call(
      { authorization: `Bearer ${token}`, cookie: person.cookie },
      url,
      method,
    );
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(Object.keys(res.json<object>())).toEqual(['ok', 'error']);
  });

  it.each(sync)('is 401 for an invalid key, even with a valid cookie: %s', async (url, method) => {
    const person = k.signIn();
    const res = await call(
      { authorization: `Bearer sfc_${'D'.repeat(43)}`, cookie: person.cookie },
      url,
      method,
    );
    expect(res.statusCode).toBe(401);
  });

  it('refuses a valid key before the upgrade on /sync/ws', async () => {
    const { token } = k.keys.add();
    const res = await call({ authorization: `Bearer ${token}` }, SOCKET_PATH, 'GET');
    expect(res.statusCode).toBe(403);
  });

  it('accepts an invalid key on /sync/ws and closes it with 4001, like a missing session', async () => {
    const url = await k.app.listen({ port: 0, host: '127.0.0.1' });
    const person = k.signIn();
    const params = encodeSocketConnectParams({
      since: 0,
      clientId: '0190a0c0-0000-7000-8000-000000000001',
      userId: person.userId,
      schemaHash: 'x'.repeat(8),
    });
    const code = await new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(`${url.replace(/^http/, 'ws')}${SOCKET_PATH}?${params}`, {
        headers: { authorization: `Bearer sfc_${'E'.repeat(43)}`, cookie: person.cookie },
      });
      socket.addEventListener('close', (event) => resolve(event.code));
      socket.addEventListener('error', () => reject(new Error('socket error')));
    });
    expect(code).toBe(CloseCode.SessionRevoked);
  });
});

describe('metrics and logs (AC-26, AC-15)', () => {
  it('counts accepted and rejected keys, with no label for a key or a person', async () => {
    const withMetrics = await keyApp({ config: { metricsEnabled: true } });
    try {
      const { token } = withMetrics.keys.add();
      const send = (authorization: string) =>
        withMetrics.app.inject({
          method: 'POST',
          url: '/api/ops/issue.get',
          headers: { authorization },
          payload: {},
        });
      await send(`Bearer ${token}`);
      await send(`Bearer ${token}`);
      await send(`Bearer sfc_${'F'.repeat(43)}`);
      await send('Basic abc');
      const metrics = (await withMetrics.app.inject({ url: '/metrics' })).body;
      const lines = metrics
        .split('\n')
        .filter((line) => line.startsWith('surface_api_key_auth_total'));
      expect(lines).toEqual([
        'surface_api_key_auth_total{outcome="ok"} 2',
        'surface_api_key_auth_total{outcome="rejected"} 1',
      ]);
    } finally {
      await withMetrics.close();
    }
  });

  it('never writes a token or its hash to a log, for accepted and rejected requests', async () => {
    const { token } = k.keys.add();
    const bad = `sfc_${'G'.repeat(43)}`;
    await call({ authorization: `Bearer ${token}` });
    await call({ authorization: `Bearer ${bad}` });
    await call({ authorization: `Bearer ${token}, Bearer ${bad}` });
    k.keys.failTouch = true;
    k.clock.now = new Date(k.clock.now.getTime() + 2 * KEY_TOUCH_EVERY_MS);
    await call({ authorization: `Bearer ${token}` });
    await k.credentials.settled();
    const text = k.logs.text();
    for (const secret of [token, bad, hashApiKeyToken(token), hashApiKeyToken(bad)]) {
      expect(text).not.toContain(secret);
    }
    expect(k.logs.lines.length).toBeGreaterThan(0);
  });

  it('adds apiKeyId to the operation log line of a key, and none for a session', async () => {
    const logs = captureLogs();
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, {}, { log: pino({ level: 'info' }, logs.stream) });
    const key = actorFor(
      { id: 'u1' },
      {
        kind: 'api',
        apiKey: { id: 'key-1', permissions: null, teamIds: null, allowDestructive: false },
      },
    );
    await executor.execute('issue.plainSkippedFixture', {}, key);
    await executor.execute('issue.plainSkippedFixture', {}, actorFor({ id: 'u1' }));
    const lines = logs.lines.filter((line) => line['msg'] === 'operation');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ actorKind: 'api', apiKeyId: 'key-1' });
    expect(lines[1]).not.toHaveProperty('apiKeyId');
  });
});

describe('a key lookup that fails', () => {
  it('answers 500 and keeps the hash out of the response and every log line', async () => {
    const { token } = k.keys.add();
    const hash = hashApiKeyToken(token);
    // What Drizzle throws: the SQL and its parameters are on the error, in `message` too.
    k.keys.failLookup = Object.assign(
      new Error(`Failed query: SELECT … WHERE key_hash = $1\nparams: ${hash}`),
      { query: 'SELECT … WHERE key_hash = $1', params: [hash] },
    );
    const response = await call({ authorization: `Bearer ${token}` });
    expect(response.statusCode).toBe(500);
    for (const text of [response.body, k.logs.text()]) {
      expect(text).not.toContain(hash);
      expect(text).not.toContain(token);
    }
    expect(k.logs.text()).toContain('could not look up an API key');
  });
});

describe('a stored key row that is malformed (§5.6)', () => {
  const row = {
    id: 'key-1',
    user_id: 'user-1',
    role: 'member',
    permissions: ['read'],
    team_ids: null,
    allow_destructive: false,
    last_used_at: null,
    memberships: [],
    public_teams: [],
  };
  const lookup = (over: Record<string, unknown>) =>
    pgApiKeyStore({
      query: () => Promise.resolve({ rows: [{ ...row, ...over }] }),
    } as never).lookup('hash');

  it('reads a valid row', async () => {
    await expect(lookup({})).resolves.toMatchObject({ keyId: 'key-1', permissions: ['read'] });
  });

  it.each([
    ['an empty permission list', { permissions: [] }],
    ['an unknown permission', { permissions: ['read', 'bogus'] }],
    ['a permission list that is not a list', { permissions: 'read' }],
  ])('refuses %s, never reading it as more access', async (_name, over) => {
    await expect(lookup(over)).rejects.toThrow();
  });
});
