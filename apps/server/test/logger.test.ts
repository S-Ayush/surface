// SPEC-004 §10 / AC-11: secrets, tokens and cookies never reach the logs.
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger, REDACTED, redactUrl } from '../src/logger.js';
import { captureLogs, testApp, type TestApp } from './helpers.js';

describe('redactUrl', () => {
  it.each([
    ['/auth/magic?token=abc123', `/auth/magic?token=${REDACTED}`],
    ['/auth/reset?next=/x&TOKEN=abc', `/auth/reset?next=/x&TOKEN=${REDACTED}`],
    [
      '/auth/x?code=1&key=2&secret=3&password=4',
      `/auth/x?code=${REDACTED}&key=${REDACTED}&secret=${REDACTED}&password=${REDACTED}`,
    ],
    ['/invite/inv_9f8e7d', `/invite/${REDACTED}`],
    ['/api/invite/inv_9f8e7d/accept', `/api/invite/${REDACTED}/accept`],
    // SPEC-023 §5.3 item 9, E47: an app route is logged as its path only.
    ['/team/ENG/issues?filter=open', '/team/ENG/issues'],
    ['/search?q=salary', '/search'],
    ['/new?title=x&description=y', '/new'],
    ['/team/ENG/new?title=x', '/team/ENG/new'],
    ['/a?flag&token', '/a'],
    ['/invite/abc?x=1', `/invite/${REDACTED}`],
    // Server paths keep their query, with the credential masking.
    ['/api/a?flag&token', '/api/a?flag&token'],
    ['/api/ops/issue.list?token=x', `/api/ops/issue.list?token=${REDACTED}`],
    ['/mcp?token=x', `/mcp?token=${REDACTED}`],
    ['/healthz?a=1', '/healthz?a=1'],
    ['/metrics?token=x', `/metrics?token=${REDACTED}`],
    ['/healthz', '/healthz'],
    // Absolute-form and network-path request targets, any scheme case, with or without a port.
    ['http://h/invite/TOK', `/invite/${REDACTED}`],
    ['HTTP://h:8080/invite/TOK', `/invite/${REDACTED}`],
    ['https://h/api/invite/TOK/accept', `/api/invite/${REDACTED}/accept`],
    ['HTTPS://h:3000/api/invite/TOK', `/api/invite/${REDACTED}`],
    ['//invite/TOK', `/invite/${REDACTED}`],
    ['//api/invite/TOK/accept', `/api/invite/${REDACTED}/accept`],
    // The router decodes %69 to "i" and still reaches the invite route.
    ['/%69nvite/TOK', `/invite/${REDACTED}`],
    ['/api/%69nvite/TOK/accept', `/api/invite/${REDACTED}/accept`],
    ['/%61pi/invite/TOK', `/api/invite/${REDACTED}`],
    ['/invite/%E0%A4%A', `/invite/${REDACTED}`],
    // User info is never logged.
    ['http://user:pass@h/search?q=x', '/search'],
    ['http://user:pass@h/api/x?token=t', `/api/x?token=${REDACTED}`],
    // Absolute and network-path URLs to server paths keep the credential masking.
    ['http://h:8080/api/x?a=1&token=t', `/api/x?a=1&token=${REDACTED}`],
    ['//search?q=x', '/search'],
    // Routing is case-sensitive, so these are app paths: the safe side drops their query.
    ['/SEARCH?q=x', '/SEARCH'],
    ['/API/x?token=t', '/API/x'],
    // A malformed percent-encoded query never throws and never leaks on an app path.
    ['/search?q=%E0%A4%A', '/search'],
    ['/api/x?q=%E0%A4%A&token=t', `/api/x?q=%E0%A4%A&token=${REDACTED}`],
    ['/api/x?%E0%A4%A=1&token=t', `/api/x?%E0%A4%A=1&token=${REDACTED}`],
    ['/api/nope?token=t', `/api/nope?token=${REDACTED}`],
    // Degenerate input.
    ['', '/'],
    ['?', '/'],
    ['http://', '/'],
    ['http://h', '/'],
  ])('%s → %s', (input, expected) => {
    expect(redactUrl(input)).toBe(expected);
  });
});

describe('redactUrl on server paths', () => {
  // Values are disjoint from the paths, the parameter names and each other: a letter prefix
  // plus a unique index, so one can never appear inside another by chance.
  const NAMES = ['token', 'code', 'secret', 'password', 'key'] as const;
  const PATHS = ['/api/ops/issue.list', '/auth/magic', '/sync/x', '/files/a', '/mcp', '/metrics'];
  it('never lets the value of a sensitive parameter into the logged URL', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PATHS),
        fc.array(
          fc.record({
            name: fc.constantFrom(...NAMES, ...NAMES.map((n) => n.toUpperCase()), 'plain', 'next'),
            upper: fc.boolean(),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        fc.constantFrom('', 'http://h', 'HTTPS://h:8443'),
        (path, params, origin) => {
          const pairs = params.map(
            (p, i) => [p.upper ? p.name.toUpperCase() : p.name, `ZV${i}Q`] as const,
          );
          const logged = redactUrl(
            `${origin}${path}?${pairs.map(([n, v]) => `${n}=${v}`).join('&')}`,
          );
          for (const [name, value] of pairs) {
            const sensitive = (NAMES as readonly string[]).includes(name.toLowerCase());
            if (sensitive) expect(logged).not.toContain(value);
            else expect(logged).toContain(`${name}=${value}`);
          }
        },
      ),
      propertyParameters({ seed: 20261201, numRuns: 400, full: true }),
    );
  });
});

describe('redactUrl on app paths', () => {
  it('never lets the query text of an app path into the logged URL', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('/search', '/new', '/team/ENG/issues', '/my-issues', '/x/y'),
        fc.string({ minLength: 1 }).filter((q) => !q.includes('#')),
        (path, query) => {
          const logged = redactUrl(`${path}?q=${query}`);
          expect(logged).toBe(path);
        },
      ),
      propertyParameters({ seed: 20261130, numRuns: 300 }),
    );
  });
});

describe('log redaction', () => {
  it('censors sensitive keys at any of the first three levels', () => {
    const logs = captureLogs();
    const log = createLogger({ logLevel: 'info' }, logs.stream);
    log.info(
      {
        password: 'pw-top',
        user: { email: 'a@b.c', password: 'pw-nested', token: 'tok-nested' },
        body: { auth: { newPassword: 'pw-deep', apiKey: 'key-deep' } },
        sessionSecret: 'sess',
      },
      'event',
    );
    const text = logs.text();
    for (const secret of ['pw-top', 'pw-nested', 'tok-nested', 'pw-deep', 'key-deep', 'sess"']) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('a@b.c');
    expect(logs.lines[0]).toMatchObject({ level: 'info', msg: 'event', password: REDACTED });
  });

  describe('request logs', () => {
    let t: TestApp;
    afterEach(async () => {
      await t.app.close();
    });

    it('masks tokens in URLs and never logs cookies or authorization headers', async () => {
      t = await testApp();
      await t.app.inject({
        url: '/auth/magic?token=magic-secret-1',
        headers: {
          cookie: 'surface_session=cookie-secret-2',
          authorization: 'Bearer bearer-secret-3',
        },
      });
      const text = t.logs.text();
      expect(text).toContain(`/auth/magic?token=${REDACTED}`);
      for (const secret of ['magic-secret-1', 'cookie-secret-2', 'bearer-secret-3']) {
        expect(text).not.toContain(secret);
      }
      expect(t.logs.lines.find((l) => l.msg === 'incoming request')).toHaveProperty('reqId');
    });
  });
});
