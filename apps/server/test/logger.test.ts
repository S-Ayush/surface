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
    ['/team/ENG/all?filter=eyJhbmQiOltdfQ', '/team/ENG/all'],
    [
      '/view/0197a3c2-0000-7000-8000-000000000001/bugs?filter=eyJhbmQiOltdfQ',
      '/view/0197a3c2-0000-7000-8000-000000000001/bugs',
    ],
    [
      '/label/0197a3c2-0000-7000-8000-000000000001?filter=eyJhbmQiOltdfQ',
      '/label/0197a3c2-0000-7000-8000-000000000001',
    ],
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
    // The web router ignores case (TanStack's default), so /Invite/<token> opens the invite page.
    ['/Invite/TOK', `/Invite/${REDACTED}`],
    ['/INVITE/TOK', `/INVITE/${REDACTED}`],
    ['/API/invite/TOK', `/API/invite/${REDACTED}`],
    // Repeated and encoded slashes.
    ['/invite//TOK', `/invite/${REDACTED}`],
    ['/api//invite/TOK', `/api/invite/${REDACTED}`],
    ['/invite%2FTOK', `/invite/${REDACTED}`],
    ['/invite%2fTOK', `/invite/${REDACTED}`],
    ['/api%2Finvite/TOK', `/api/invite/${REDACTED}`],
    // One malformed escape does not stop the valid ones from being decoded; one decode only.
    ['/%69nvite/TOK%ZZ', `/invite/${REDACTED}`],
    ['/%69nvite/TOK%', `/invite/${REDACTED}`],
    ['/%69nvite/%E0%A4%A', `/invite/${REDACTED}`],
    ['/%69nvite%E0/TOK', `/invite%E0/TOK`],
    ['/%2569nvite/TOK', '/%69nvite/TOK'],
    // A fragment is dropped before anything else.
    ['/search#q=PRIV', '/search'],
    ['/api/x?a=1#PRIV', '/api/x?a=1'],
    ['/api/x?a=1&token=t#PRIV', `/api/x?a=1&token=${REDACTED}`],
    ['/invite/TOK#PRIV', `/invite/${REDACTED}`],
    ['/api/x#?token=PRIV', '/api/x'],
    // Escapes that would put a control character in the log stay encoded.
    ['/api/x%0Ay', '/api/x%0Ay'],
    ['/api/x%0d%0a?a=1', '/api/x%0d%0a?a=1'],
    // A path with escapes is logged decoded, once; reserved escapes stay.
    ['/files/a%2Fb?x=1', '/files/a%2Fb?x=1'],
    ['/api/a%20b?x=%20', '/api/a b?x=%20'],
    // Degenerate input.
    ['', '/'],
    ['?', '/'],
    ['http://', '/'],
    ['http://h', '/'],
    // A malformed authority is never trusted to end where it seems to (the failing example of the
    // property below, found with seed 20261202): the whole path is masked.
    ['HTTPS://h:8443invite/ZT0Q', `/${REDACTED}`],
    ['http://u:p@h:8443invite/ZT0Q', `/${REDACTED}`],
    ['http://h:80x/invite/TOK', `/${REDACTED}`],
    ['http://h%2Finvite/TOK', `/${REDACTED}`],
    ['http://h\\invite\\TOK', `/${REDACTED}`],
    ['http://u@v@h/invite/TOK', `/${REDACTED}`],
    // Valid authorities, whatever their form, are stripped and the path is judged as usual.
    ['http://[::1]/invite/TOK', `/invite/${REDACTED}`],
    ['http://[::1]:8080/api/invite/TOK/accept', `/api/invite/${REDACTED}/accept`],
    ['http://u:p@[::1]:80/invite/TOK', `/invite/${REDACTED}`],
    ['http://h:/invite/TOK', `/invite/${REDACTED}`],
    ['HtTp://H/Invite/TOK', `/Invite/${REDACTED}`],
    ['http:///invite/TOK', `/invite/${REDACTED}`],
    ['http://h//invite/TOK', `/invite/${REDACTED}`],
    // Backslashes and dot segments cannot hide a token from the match; ordinary paths stay as sent.
    ['/invite\\TOK', `/invite/${REDACTED}`],
    ['/x/../invite/TOK', `/invite/${REDACTED}`],
    ['/invite/./TOK', `/invite/${REDACTED}`],
    ['/%2e/invite/%2E/TOK', `/invite/${REDACTED}`],
    ['/api/a/./b?x=1', '/api/a/./b?x=1'],
    // A path that is an invite link as sent or once resolved is logged resolved: what `..` cancels
    // (a token that was typed) is not in the text, and every segment after an `invite` is masked.
    ['/invite/TOK/..', '/invite'],
    ['/invite/TOK/../../x', '/x'],
    ['/api/invite/TOK/..', '/api/invite'],
    ['/invite/TOK/..%2f..%2fx', '/x'],
    ['/invite/TOK/%2E%2E', '/invite'],
    ['/invite/TOK/..%2fx', `/invite/${REDACTED}`],
    ['/x/../invite/./TOK/../y', `/invite/${REDACTED}`],
    ['/invite/T1/invite/T2', `/invite/${REDACTED}/invite/${REDACTED}`],
    // This resolves to `/invite/invite/T2`, where a segment after `invite` is itself still shown.
    ['/invite/T1/../invite/T2', `/${REDACTED}`],
    ['/invite/T1/x/../invite/T2/..', `/invite/${REDACTED}/invite`],
    // %5C and %5c are backslashes, so slashes; %252e is one decode short of a dot.
    ['/invite%5CTOK', `/invite/${REDACTED}`],
    ['/invite%5cTOK', `/invite/${REDACTED}`],
    ['/invite/TOK/%252e%252e', `/invite/${REDACTED}/%2e%2e`],
    // A semicolon is part of the token's segment.
    ['/invite/TOK;a=1/accept', `/invite/${REDACTED}/accept`],
    ['/api/invite/TOK;a=1', `/api/invite/${REDACTED}`],
    // A segment that follows an `invite` and is still in the text: nothing is trusted.
    ['/invite/T/T', `/${REDACTED}`],
    ['/invite/invite/TOK', `/${REDACTED}`],
    // A zone id is not in the authority's grammar here, so the path is masked whole; an
    // oversized port is a valid authority (the router answers 400) and the path is judged.
    ['http://[fe80::1%25eth0]/invite/TOK', `/${REDACTED}`],
    ['http://h:99999999999/invite/TOK', `/invite/${REDACTED}`],
    // A host that swallows the word `invite` is a different path, and logs as one.
    ['http://hinvite/TOK', '/TOK'],
  ])('%s → %s', (input, expected) => {
    expect(redactUrl(input)).toBe(expected);
  });
});

describe('redactUrl on invite URLs', () => {
  it('never lets an invite token into the logged URL', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 999 }),
        fc.constantFrom('', 'http://h', 'HTTPS://h:8443', '//', 'http://u:p@h:1'),
        fc.constantFrom('', '/', '//', '/%2F', '%2f'),
        fc.constantFrom('/api', '/%61pi', '/API', '/Api', '/aP%69', ''),
        fc.constantFrom(
          'invite',
          'INVITE',
          'Invite',
          '%69nvite',
          'inv%69te',
          '%49NVITE',
          'in%76ite',
        ),
        fc.constantFrom('/', '//', '%2F', '%2f', '/%2F'),
        fc.constantFrom('', '/accept', '%2Faccept', '/x/y'),
        fc.constantFrom('', '%ZZ', '%', '%E0%A4%A', '%E0'),
        fc.constantFrom('', '?a=1', '?token=1&b=2', '?x#y', '#frag', '?a=1#ZW'),
        (n, origin, lead0, api, word, sep, rest, bad, tail) => {
          const token = `ZT${n}Q`;
          // A host ends at the first `/`. `http://h` + `invite` is the valid host `hinvite`, and
          // `/ZT0Q` is an ordinary path, not an invite token: the router routes exactly that
          // (find-my-way `getPathFromAbsoluteUrl`; fixed example above). Only that origin gets a
          // `/`; every malformed host (`h:8443invite`, `h%2finvite`) is still generated, and
          // `redactUrl` masks those whole.
          const lead = origin === 'http://h' && lead0 === '' && api === '' ? '/' : lead0;
          const url = `${origin}${lead}${api}${api ? sep : ''}${word}${sep}${token}${bad}${rest}${tail}`;
          expect(redactUrl(url)).not.toContain(token);
        },
      ),
      propertyParameters({ seed: 20261202, numRuns: 600 }, { full: true }),
    );
  });
});

describe('redactUrl on very long URLs', () => {
  // Every pattern and loop in `redactUrl` is linear in the URL (no nested quantifiers), so these
  // finish without a time limit; they only have to return.
  const long = 50_000;
  it.each([
    ['a@ in the authority', `http://${'a@'.repeat(long)}/invite/ZT9Q`],
    ['a@ in the path', `/invite/ZT9Q/${'a@'.repeat(long)}`],
    ['% in the path', `/invite/ZT9Q/${'%'.repeat(long)}`],
    ['valid escapes in the path', `/invite/ZT9Q/${'%41'.repeat(long)}`],
    ['% in the query', `/api/x?${'%'.repeat(long)}=1&token=ZT9Q`],
    ['dot segments', `/invite/ZT9Q/${'../'.repeat(long)}`],
    ['slashes', `/invite${'/'.repeat(long)}ZT9Q`],
  ])('returns for %s without the token', (_name, url) => {
    expect(redactUrl(url)).not.toContain('ZT9Q');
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
      propertyParameters({ seed: 20261201, numRuns: 400 }, { full: true }),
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

  // SPEC-060 §4.1, §6.2: a key's stored hash and its token never reach a log line.
  it('censors an API key’s hash and token, as a column name or a camelCase field', () => {
    const logs = captureLogs();
    const log = createLogger({ logLevel: 'info' }, logs.stream);
    const hash = 'f'.repeat(64);
    log.info(
      {
        keyHash: hash,
        row: { id: 'k1', key_hash: hash, keyHash: hash, prefix: 'sfc_AbCd' },
        input: { apiKey: 'sfc_token-in-input', secret: 'sfc_secret-in-output' },
        result: { key: { keyHash: hash }, secret: 'sfc_shown-once' },
      },
      'event',
    );
    const text = logs.text();
    for (const leaked of [hash, 'sfc_token-in-input', 'sfc_secret-in-output', 'sfc_shown-once']) {
      expect(text).not.toContain(leaked);
    }
    expect(logs.lines[0]).toMatchObject({ keyHash: REDACTED });
    expect(logs.lines[0]).toMatchObject({
      row: { id: 'k1', key_hash: REDACTED, keyHash: REDACTED },
    });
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
