// PLAN-060 S4, SPEC-060 §4.3 (AC-3, the pure half): which credential a request uses. The same
// function picks it for the CSRF hook and for the resolver, so these are the rules both follow.
// The app-level half, with real paths and a real session, is `api-key-routes.test.ts`.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { newApiKeyToken } from '../src/auth/api-keys.js';
import {
  bearerKeyToken,
  credentialFor,
  isInvalidKey,
  isMcpArea,
  INVALID_KEY,
  KEY_ROUTES,
  keyRouteOf,
} from '../src/auth/credential.js';

const { token } = newApiKeyToken();

describe('bearerKeyToken (SPEC-060 §4.3 rule 1)', () => {
  it.each([
    [`Bearer ${token}`, token],
    [`bearer ${token}`, token],
    [`BEARER ${token}`, token],
    [`Bearer\t${token}`, token],
    [`Bearer ${token}  `, token],
    ['Bearer sfc_', 'sfc_'],
  ])('reads %j as a key', (header, expected) => {
    expect(bearerKeyToken(header)).toBe(expected);
  });

  it.each([
    undefined,
    '',
    'Basic dXNlcjpwYXNz',
    'Bearer eyJhbGciOiJIUzI1NiJ9.e30.x',
    `Bearer SFC_${token.slice(4)}`,
    `Token ${token}`,
    token,
    ` ${token}`.slice(1),
    'Bearer',
    `Bearerx ${token}`,
    ['Bearer sfc_a', 'Bearer sfc_b'],
    42,
  ])('treats %j as no key', (header) => {
    expect(bearerKeyToken(header)).toBeUndefined();
  });

  it('keeps a comma-separated list whole, so it is one malformed key and never two (E6)', () => {
    const list = `Bearer ${token}, Bearer ${token}`;
    expect(bearerKeyToken(list)).toBe(`${token}, Bearer ${token}`);
  });

  it('reads a header padded to the size limit in bounded time, and drops trailing blanks', () => {
    // A regex that backtracks over a long run of blanks takes about half a second here, before any
    // authentication (found in review). 16,000 is what Node's header limit allows.
    const padded = `Bearer ${token}${' '.repeat(16_000)}x`;
    const start = performance.now();
    expect(bearerKeyToken(padded)).toBe(`${token}${' '.repeat(16_000)}x`);
    expect(performance.now() - start).toBeLessThan(50);
    expect(bearerKeyToken(`Bearer ${token} \t `)).toBe(token);
  });
});

describe('the route table (SPEC-060 §4.3)', () => {
  it('takes a key on the operation, file and sync routes and nowhere else', () => {
    const hits = (method: string, url: string) => keyRouteOf(method, url)?.area;
    expect(hits('POST', '/api/ops/:name')).toBe('ops');
    expect(hits('GET', '/api/ops')).toBe('ops');
    expect(hits('GET', '/files/:id')).toBe('download');
    expect(hits('POST', '/files/upload')).toBe('upload');
    for (const url of ['/sync/bootstrap', '/sync/content', '/sync/ws']) {
      expect(hits('GET', url)).toBe('sync');
    }
    expect(hits('POST', '/sync/mutate')).toBe('sync');
    for (const url of ['/auth/logout', '/auth/login', '/setup', '/api/openapi.json', '/metrics']) {
      expect(hits('POST', url)).toBeUndefined();
      expect(hits('GET', url)).toBeUndefined();
    }
    // Both MCP addresses take a key on every method (PLAN-061 S2).
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PROPFIND']) {
      expect(hits(method, '/mcp')).toBe('mcp');
      expect(hits(method, '/mcp/readonly')).toBe('mcp-readonly');
    }
    for (const url of ['/mcp/', '/mcpx', '/mcp/other', '/mcp/readonly/']) {
      expect(hits('POST', url)).toBeUndefined();
    }
    expect(hits('POST', '/api/ops')).toBeUndefined();
    expect(hits('GET', '/api/ops/:name')).toBeUndefined();
    expect(keyRouteOf('GET', undefined)).toBeUndefined();
  });

  it('counts the HEAD that Fastify adds to a GET route as that GET, so it never falls back to the cookie', () => {
    for (const route of KEY_ROUTES.filter((r) => r.methods.includes('GET'))) {
      expect(keyRouteOf('HEAD', route.url)).toBe(route);
    }
    expect(keyRouteOf('HEAD', '/api/ops/:name')).toBeUndefined();
  });
});

describe('credentialFor (AC-3, property)', () => {
  const methods = fc.constantFrom('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS');
  const urls = fc.oneof(
    fc.constantFrom(...KEY_ROUTES.map((route) => route.url)),
    fc.constantFrom('/auth/logout', '/', '/mcp', '/api/ops/', '//api/ops', '/api/ops/%3Aname'),
    fc.string({ maxLength: 20 }),
    fc.constant(undefined),
  );
  const headers = fc.oneof(
    fc.constant(undefined),
    fc.constantFrom(
      `Bearer ${token}`,
      `bearer ${token}`,
      'Basic abc',
      'Bearer other',
      'Bearer sfc_x,Bearer sfc_y',
    ),
    fc.string({ maxLength: 30 }).map((rest) => `Bearer sfc_${rest}`),
    fc.string({ maxLength: 40 }),
  );

  it('uses a key exactly when the route takes one and the header is a key, and never both credentials', () => {
    fc.assert(
      fc.property(methods, urls, headers, (method, url, authorization) => {
        const used = credentialFor({
          method,
          routeOptions: { url },
          headers: { authorization },
        });
        const route = keyRouteOf(method, url);
        const key = bearerKeyToken(authorization);
        if (route !== undefined && key !== undefined) {
          expect(used).toMatchObject({ use: 'key', token: key });
        } else if (route !== undefined && isMcpArea(route.area)) {
          // The MCP addresses never fall back to the cookie.
          expect(used).toEqual({ use: 'none', area: route.area });
        } else {
          expect(used).toEqual({ use: 'session' });
        }
      }),
      propertyParameters({ seed: 60_041, numRuns: 500 }, { full: true }),
    );
  });
});

describe('the invalid-key marker', () => {
  it('is recognised and nothing else is', () => {
    expect(isInvalidKey(INVALID_KEY)).toBe(true);
    for (const other of [
      undefined,
      null,
      {},
      { invalidKey: false },
      'invalidKey',
      { userId: 'u' },
    ]) {
      expect(isInvalidKey(other)).toBe(false);
    }
  });
});
