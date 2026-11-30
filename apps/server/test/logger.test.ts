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
  ])('%s → %s', (input, expected) => {
    expect(redactUrl(input)).toBe(expected);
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
