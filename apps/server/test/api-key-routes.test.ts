// PLAN-060 S4, SPEC-060 §4.3 (AC-2, AC-3): the route table against the app's real routes, and the
// choice between the cookie and a key over every mix of route, header, cookie and CSRF token, with
// paths written in odd ways. The app has fakes behind it and an executor that echoes who called.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEY_ROUTES, keyRouteOf } from '../src/auth/credential.js';
import { keyApp, type KeyApp } from './key-app.js';

let k: KeyApp;
beforeAll(async () => {
  k = await keyApp();
});
afterAll(async () => {
  await k.close();
});

/** `method url` for every route the app registers, read from Fastify's route tree. */
function registeredRoutes(app: FastifyInstance): { method: string; url: string }[] {
  const out: { method: string; url: string }[] = [];
  const parts: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const match = /^((?:│ {3}| {4})*)[├└]── (\S+)(?: \(([A-Z\-, ]+)\))?$/.exec(line);
    if (match === null) continue;
    const depth = (match[1] ?? '').length / 4;
    parts.length = depth;
    parts[depth] = match[2] ?? '';
    for (const method of (match[3] ?? '').split(', ').filter((m) => m !== '')) {
      out.push({ method, url: parts.join('') });
    }
  }
  return out;
}

/** Routes whose `Authorization` header is ignored, each with the reason it stays out of the table. */
const IGNORES_THE_HEADER = new Set([
  '/healthz',
  '/readyz',
  '/setup',
  '/setup/status',
  '/auth/login',
  '/auth/logout',
  '/auth/session',
  '/auth/capabilities',
  '/auth/magic',
  '/auth/magic-link',
  '/auth/forgot',
  '/auth/reset',
  '/api/invite/:token',
  '/api/invite/:token/accept',
  '/api/openapi.json',
  '*',
]);

describe('the route table against the app (AC-2)', () => {
  it('lists only routes the app has', () => {
    const have = registeredRoutes(k.app);
    for (const route of KEY_ROUTES) {
      // `*` is the MCP routes: registered for every method (PLAN-061 S2, SPEC-061 §4.2).
      const methods = route.methods.includes('*')
        ? ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'PROPFIND', 'MKCOL']
        : route.methods;
      for (const method of methods) {
        expect(have, `${method} ${route.url}`).toContainEqual({ method, url: route.url });
      }
    }
  });

  it('puts every route the app has on one side or the other, so a new route fails until it is listed', () => {
    const unlisted = registeredRoutes(k.app)
      .filter(({ method, url }) => keyRouteOf(method, url) === undefined)
      .filter(({ url }) => !IGNORES_THE_HEADER.has(url))
      .map(({ method, url }) => `${method} ${url}`);
    expect(unlisted).toEqual([]);
  });

  it('has no stale entry on the ignore side', () => {
    const urls = new Set(registeredRoutes(k.app).map((route) => route.url));
    expect([...IGNORES_THE_HEADER].filter((url) => !urls.has(url))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// AC-3: one credential per request, over odd paths

const PATHS = [
  '/api/ops',
  '/api/ops/',
  '/api/ops/issue.get',
  '/api/ops/%69ssue.get',
  '/api/ops/issue.get/',
  '/api/ops/issue.get?x=1',
  '/api//ops/issue.get',
  '//api/ops/issue.get',
  '/API/ops/issue.get',
  '/api/ops/a/b',
  '/files/abc',
  '/files/abc/',
  '/files/upload',
  '/files/upload/',
  '/files//upload',
  '/files/upload?purpose=attachment',
  '/sync/mutate',
  '/sync/mutate/',
  '/sync/bootstrap',
  '/sync/content',
  '/sync/nothing',
  '/auth/logout',
  '/auth/session',
  '/auth/capabilities',
  '/api/openapi.json',
  '/mcp',
  '/mcp/readonly',
  '/somewhere/else',
];
/** The error code in a response body, or undefined for an empty one (HEAD) or a success. */
function codeOf(body: string): string | undefined {
  if (body === '') return undefined;
  const parsed: unknown = JSON.parse(body);
  const error: unknown =
    typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'error') : undefined;
  const code: unknown =
    typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined;
  return typeof code === 'string' ? code : undefined;
}

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'] as const;

/** Written out here, apart from the table: the paths and methods where a key is looked at. */
function takesAKey(method: string, rawPath: string): boolean {
  const path = rawPath.split('?')[0] ?? '';
  const read = method === 'GET' || method === 'HEAD';
  if (/^\/api\/ops$/.test(path)) return read;
  if (/^\/api\/ops\/[^/]+$/.test(path)) return method === 'POST';
  if (path === '/files/upload') return method === 'POST' || read;
  if (/^\/files\/[^/]+$/.test(path)) return read;
  if (/^\/sync\/(bootstrap|content|ws)$/.test(path)) return read;
  if (path === '/sync/mutate') return method === 'POST';
  // The MCP addresses take a key on every method (the route answers a wrong method itself).
  return isMcp(path);
}

/** `/mcp` and `/mcp/readonly`: keys only, and the cookie is never read, with or without a key. */
const isMcp = (path: string): boolean => path === '/mcp' || path === '/mcp/readonly';

describe('one credential per request (AC-3, property)', () => {
  it('never reads the cookie for a key on a key route, never reads a key anywhere else, and skips CSRF only for the first', async () => {
    const { token } = k.keys.add({ role: 'admin' });
    const bad = `sfc_${'A'.repeat(43)}`;
    const headers = [
      undefined,
      `Bearer ${token}`,
      `bearer ${token}`,
      `Bearer ${bad}`,
      `Bearer ${token}, Bearer ${token}`,
      'Basic dXNlcjpwYXNz',
      'Bearer eyJhbGciOiJIUzI1NiJ9.e30.x',
    ] as const;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...METHODS),
        fc.constantFrom(...PATHS),
        fc.constantFrom(...headers),
        fc.boolean(),
        fc.boolean(),
        async (method, path, authorization, withCookie, withCsrf) => {
          const person = k.signIn();
          const key = authorization?.toLowerCase().startsWith('bearer sfc_') === true;
          const onKeyRoute = takesAKey(method, path);
          const sessionBefore = k.counts.sessionLookups;
          const keysBefore = k.keys.lookups.length;
          const touchesBefore = k.sessions.touches.length;
          const res = await k.app.inject({
            method,
            url: path,
            headers: {
              ...(authorization === undefined ? {} : { authorization }),
              ...(withCookie ? { cookie: person.cookie } : {}),
              ...(withCsrf ? { 'x-csrf-token': person.csrf } : {}),
            },
            ...(method === 'POST' || method === 'PUT' ? { payload: {} } : {}),
          });
          const sessionReads = k.counts.sessionLookups - sessionBefore;
          const keyReads = k.keys.lookups.length - keysBefore;
          const usesKey = key && onKeyRoute;
          const cookieIgnored = usesKey || isMcp(path.split('?')[0] ?? '');

          // At most one credential: both are never read for one request.
          expect(sessionReads > 0 && keyReads > 0).toBe(false);
          if (cookieIgnored) {
            // The cookie is ignored completely: no session read, extended or set.
            expect(sessionReads).toBe(0);
            expect(k.sessions.touches.length).toBe(touchesBefore);
            expect(res.headers['set-cookie']).toBeUndefined();
            expect(codeOf(res.body)).not.toBe('CSRF_INVALID');
          } else {
            // A key is never looked up where it doesn't count.
            expect(keyReads).toBe(0);
          }
          // The CSRF check is skipped only where a key is the credential, or on the MCP routes.
          const unsafe = method !== 'GET' && method !== 'HEAD';
          const exempt = path.startsWith('/auth/login') || path.startsWith('/setup');
          if (unsafe && withCookie && !withCsrf && !cookieIgnored && !exempt) {
            expect(res.statusCode).toBe(403);
            expect(codeOf(res.body)).toBe('CSRF_INVALID');
          }
        },
      ),
      propertyParameters({ seed: 60_042, numRuns: 400 }, { full: true }),
    );
  });

  it('answers an invalid key 401 on a route that takes one, even with a valid session cookie (E2)', async () => {
    const person = k.signIn();
    const res = await k.app.inject({
      method: 'POST',
      url: '/api/ops/issue.get',
      headers: { authorization: `Bearer sfc_${'A'.repeat(43)}`, cookie: person.cookie },
      payload: {},
    });
    expect(res.statusCode).toBe(401);
    expect(k.calls).not.toContainEqual(expect.objectContaining({ userId: person.userId }));
  });

  it('keeps the CSRF check for an `sfc_` header on /auth/logout (E4)', async () => {
    const person = k.signIn();
    const { token } = k.keys.add();
    const res = await k.app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { authorization: `Bearer ${token}`, cookie: person.cookie },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('CSRF_INVALID');
  });
});
