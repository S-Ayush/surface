// PLAN-061 S2, SPEC-061 §4.2 (AC-2, AC-3, AC-4, AC-25): the checks in front of `/mcp` and
// `/mcp/readonly`, in order, on every HTTP method, with and without a cookie. The app has fakes
// behind it (`key-app.ts`); the SDK behind the route is the real one.
import Fastify, { type FastifyBaseLogger } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { MCP_RELEASED, registerMcpRoutes } from '../src/mcp/routes.js';
import { captureLogs } from './helpers.js';
import { keyApp, type KeyApp } from './key-app.js';
import { testConfig } from './helpers.js';

const PATHS = ['/mcp', '/mcp/readonly'] as const;
const ORIGIN = new URL(testConfig().publicUrl).origin;
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

const apps: KeyApp[] = [];
async function make(options: Parameters<typeof keyApp>[0] = {}): Promise<KeyApp> {
  const k = await keyApp(options);
  apps.push(k);
  return k;
}
afterEach(async () => {
  await Promise.all(apps.splice(0).map((k) => k.close()));
});

interface Sent {
  readonly status: number;
  readonly body: string;
  readonly headers: Record<string, unknown>;
}

async function send(
  k: KeyApp,
  method: string,
  url: string,
  { headers = {}, body }: { headers?: Record<string, string>; body?: string | undefined } = {},
): Promise<Sent> {
  const response = await k.app.inject({
    method: method as 'POST',
    url,
    headers,
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.body, headers: response.headers };
}

const JSON_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const post = (k: KeyApp, url: string, headers: Record<string, string>, payload: unknown = LIST) =>
  send(k, 'POST', url, { headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(payload) });
const codeOf = (body: string): string | undefined => {
  if (body === '') return undefined;
  const parsed = JSON.parse(body) as { error?: { code?: unknown } };
  return typeof parsed.error?.code === 'string' ? parsed.error.code : undefined;
};

const METHODS = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'PROPFIND',
  'MKCOL',
  'TRACE',
] as const;

describe('before the release (PLAN-061 S6 turns MCP on)', () => {
  it('answers both addresses with 404 on every method, whatever the key and cookie say', async () => {
    const k = await make({ released: false });
    const { token } = k.keys.add();
    const { cookie } = k.signIn();
    for (const path of PATHS) {
      for (const method of METHODS) {
        const variants: Record<string, string>[] = [{}, bearer(token), { cookie }];
        for (const headers of variants) {
          const sent = await send(k, method, path, { headers });
          expect(sent.status, `${method} ${path}`).toBe(404);
          if (method !== 'HEAD') expect(codeOf(sent.body)).toBe('NOT_FOUND');
        }
      }
    }
    expect(k.workspace.reads).toBe(0);
  });
});

describe('the release constant (PLAN-061 S2, until S6)', () => {
  it('is off, so by default both addresses answer 404 even with a valid key and both switches on', async () => {
    // S6 removes the constant and this test with it.
    expect(MCP_RELEASED).toBe(false);
    const k = await make({ releaseDecidedByCode: true });
    const { token } = k.keys.add();
    for (const path of PATHS) {
      const sent = await post(k, path, bearer(token));
      expect(sent.status).toBe(404);
      expect(codeOf(sent.body)).toBe('NOT_FOUND');
    }
    expect(k.keys.lookups).toEqual([]);
  });
});

describe('the order of checks (AC-2)', () => {
  it('1: answers 503 on every method until the server is ready, before any other check', async () => {
    const k = await make({ ready: false, config: { mcpEnabled: false } });
    for (const path of PATHS) {
      for (const method of METHODS) {
        const sent = await send(k, method, path, { headers: { origin: 'https://evil.example' } });
        expect(sent.status, `${method} ${path}`).toBe(503);
        if (method !== 'HEAD') expect(codeOf(sent.body)).toBe('UNAVAILABLE');
      }
    }
  });

  it('2: answers 404 on every method when MCP_ENABLED is off, with a cookie too (E24), before the origin and method checks', async () => {
    const k = await make({ config: { mcpEnabled: false } });
    const { cookie, csrf } = k.signIn();
    const { token } = k.keys.add();
    for (const path of PATHS) {
      for (const method of METHODS) {
        const variants: Record<string, string>[] = [
          {},
          { cookie },
          { cookie, 'x-csrf-token': csrf },
          bearer(token),
          { origin: 'https://evil.example' },
        ];
        for (const headers of variants) {
          const sent = await send(k, method, path, { headers });
          expect(sent.status, `${method} ${path}`).toBe(404);
          if (method !== 'HEAD') expect(codeOf(sent.body)).toBe('NOT_FOUND');
        }
      }
    }
    expect(k.counts.sessionLookups).toBe(0);
    expect(k.workspace.reads).toBe(0);
  });

  it('3: refuses a foreign Origin with 403 before the method and the key are looked at', async () => {
    const k = await make();
    for (const path of PATHS) {
      for (const method of ['GET', 'POST', 'DELETE'] as const) {
        const sent = await send(k, method, path, { headers: { origin: 'https://evil.example' } });
        expect(sent.status, `${method} ${path}`).toBe(403);
        expect(codeOf(sent.body)).toBe('FORBIDDEN');
      }
    }
    expect(k.keys.lookups).toEqual([]);
  });

  it('4: answers every method but POST with 405 and Allow: POST, before the key is looked at', async () => {
    const k = await make();
    for (const path of PATHS) {
      for (const method of METHODS.filter((m) => m !== 'POST')) {
        const sent = await send(k, method, path);
        expect(sent.status, `${method} ${path}`).toBe(405);
        expect(sent.headers['allow']).toBe('POST');
      }
    }
    expect(k.keys.lookups).toEqual([]);
  });

  it('5: answers 401 without a valid key, before the workspace switch is read', async () => {
    const k = await make();
    k.workspace.mcpEnabled = false;
    for (const path of PATHS) {
      for (const headers of [{}, bearer('sfc_nope'), { authorization: 'Basic Zm9vOmJhcg==' }]) {
        const sent = await post(k, path, headers);
        expect(sent.status).toBe(401);
        expect(codeOf(sent.body)).toBe('UNAUTHENTICATED');
        expect(sent.headers['www-authenticate']).toBe('Bearer realm="Surface"');
      }
    }
    expect(k.workspace.reads).toBe(0);
  });

  it('1 to 5: answer before the body is read, so a bad body or content type never turns them into 400 or 415', async () => {
    const bodies: [string, string][] = [
      ['application/json', '{not json'],
      ['text/plain', 'hello'],
      ['application/json', 'x'.repeat(1024 * 1024 + 1)],
    ];
    const send3 = async (k: KeyApp, headers: Record<string, string>, path: string) => {
      const out: number[] = [];
      for (const [type, body] of bodies) {
        out.push(
          (await send(k, 'POST', path, { headers: { 'content-type': type, ...headers }, body }))
            .status,
        );
      }
      return out;
    };
    for (const path of PATHS) {
      // 1: not ready.
      const starting = await make({ ready: false });
      expect(await send3(starting, {}, path)).toEqual([503, 503, 503]);
      // 2: MCP_ENABLED off.
      const off = await make({ config: { mcpEnabled: false } });
      expect(await send3(off, {}, path)).toEqual([404, 404, 404]);
      // 3: a foreign Origin.
      const k = await make();
      expect(await send3(k, { origin: 'https://evil.example' }, path)).toEqual([403, 403, 403]);
      // 5: no key, and a wrong one.
      expect(await send3(k, {}, path)).toEqual([401, 401, 401]);
      expect(await send3(k, bearer('sfc_nope'), path)).toEqual([401, 401, 401]);
      expect(k.workspace.reads).toBe(0);
    }
  });

  it('6: answers 403 when MCP is off for the workspace, before the body is read', async () => {
    const k = await make();
    const { token } = k.keys.add();
    k.workspace.mcpEnabled = false;
    for (const path of PATHS) {
      // Not JSON at all, and the wrong type: neither is looked at yet.
      for (const [type, body] of [
        ['application/json', '{not json'],
        ['text/plain', 'hello'],
      ] as const) {
        const sent = await send(k, 'POST', path, {
          headers: { 'content-type': type, ...bearer(token) },
          body,
        });
        expect(sent.status).toBe(403);
        expect(codeOf(sent.body)).toBe('FORBIDDEN');
        expect((JSON.parse(sent.body) as { error: { message: string } }).error.message).toBe(
          'MCP is turned off for this workspace. Ask an Admin to turn it on.',
        );
      }
    }
  });

  it('7: refuses another content type with 415, an oversized body with 413 and invalid JSON with 400 and -32700', async () => {
    const k = await make();
    const { token } = k.keys.add();
    for (const path of PATHS) {
      const text = await send(k, 'POST', path, {
        headers: { 'content-type': 'text/plain', ...bearer(token) },
        body: JSON.stringify(LIST),
      });
      expect(text.status).toBe(415);
      expect(codeOf(text.body)).toBe('INVALID_REQUEST');

      const form = await send(k, 'POST', path, {
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...bearer(token) },
        body: 'a=b',
      });
      expect(form.status).toBe(415);

      const big = await send(k, 'POST', path, {
        headers: { ...JSON_HEADERS, ...bearer(token) },
        body: JSON.stringify({ ...LIST, pad: 'x'.repeat(1024 * 1024) }),
      });
      expect(big.status).toBe(413);
      expect(codeOf(big.body)).toBe('INVALID_REQUEST');

      for (const body of ['{not json', '', '{"jsonrpc":"2.0",', '{"__proto__":{"x":1}}']) {
        const bad = await send(k, 'POST', path, {
          headers: { ...JSON_HEADERS, ...bearer(token) },
          body,
        });
        expect(bad.status, JSON.stringify(body)).toBe(400);
        const parsed = JSON.parse(bad.body) as {
          jsonrpc: string;
          id: null;
          error: { code: number };
        };
        expect(parsed).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32700 } });
      }
    }
  });

  it('accepts a JSON content type with a charset, in any case', async () => {
    const k = await make();
    const { token } = k.keys.add();
    const sent = await send(k, 'POST', '/mcp', {
      headers: {
        ...JSON_HEADERS,
        'content-type': 'Application/JSON; charset=utf-8',
        ...bearer(token),
      },
      body: JSON.stringify(LIST),
    });
    expect(sent.status).toBe(200);
  });
});

describe('a failure inside the adapter', () => {
  it('answers 500 in JSON-RPC and logs a fixed line, never the text of what was thrown', async () => {
    const logs = captureLogs();
    const logger: FastifyBaseLogger = createLogger(testConfig({ logLevel: 'info' }), logs.stream);
    const lifecycle = new Lifecycle();
    lifecycle.markReady();
    const app = Fastify({ loggerInstance: logger });
    registerMcpRoutes(app, {
      lifecycle,
      enabled: true,
      allowedOrigin: ORIGIN,
      version: '0.0.0',
      released: true,
      caller: () => Promise.resolve({ userId: 'u', actor: {} as never }),
      workspaceEnabled: () => Promise.resolve(true),
      answer: () => Promise.reject(new Error('tool secret-tool-name exploded for id leak-id-1')),
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: JSON_HEADERS,
        payload: JSON.stringify(LIST),
      });
      expect(response.statusCode).toBe(500);
      expect(JSON.parse(response.body) as unknown).toMatchObject({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32603 },
      });
      expect(response.body).not.toContain('secret-tool-name');
      expect(logs.text()).toContain('the MCP adapter failed');
      expect(logs.text()).not.toContain('secret-tool-name');
      expect(logs.text()).not.toContain('leak-id-1');
    } finally {
      await app.close();
    }
  });
});

describe('the Origin check (AC-3)', () => {
  it('lets a request without an Origin through, and one with exactly the origin of SURFACE_URL', async () => {
    const k = await make();
    const { token } = k.keys.add();
    for (const path of PATHS) {
      expect((await post(k, path, bearer(token))).status).toBe(200);
      expect((await post(k, path, { ...bearer(token), origin: ORIGIN })).status).toBe(200);
    }
  });

  it('refuses null, another port, another scheme, a look-alike domain and a path or slash on the right one', async () => {
    const k = await make();
    const { token } = k.keys.add();
    const url = new URL(ORIGIN);
    const bad = [
      'null',
      '',
      `${url.protocol}//${url.hostname}:9999`,
      `${url.protocol === 'https:' ? 'http:' : 'https:'}//${url.host}`,
      `${ORIGIN}.evil.example`,
      `${url.protocol}//evil-${url.host}`,
      `${ORIGIN}/`,
      `${ORIGIN}/mcp`,
      ORIGIN.toUpperCase(),
    ];
    for (const origin of bad) {
      for (const path of PATHS) {
        const sent = await post(k, path, { ...bearer(token), origin });
        expect(sent.status, JSON.stringify(origin)).toBe(403);
      }
    }
  });
});

describe('cookies have no effect (AC-4)', () => {
  it('never looks up a session, sets a cookie or asks for a CSRF token, whatever else is sent', async () => {
    const k = await make();
    const { token } = k.keys.add();
    const { cookie, csrf } = k.signIn();
    const cases: [string, Record<string, string>][] = [
      ['cookie alone', { cookie }],
      ['cookie and csrf', { cookie, 'x-csrf-token': csrf }],
      ['cookie and a valid key', { cookie, ...bearer(token) }],
      ['cookie and an invalid key', { cookie, ...bearer('sfc_nope') }],
      ['cookie and Basic', { cookie, authorization: 'Basic Zm9vOmJhcg==' }],
      ['cookie and another bearer token', { cookie, authorization: 'Bearer abc.def.ghi' }],
      ['another bearer token alone', { authorization: 'Bearer abc.def.ghi' }],
    ];
    for (const path of PATHS) {
      for (const [name, headers] of cases) {
        const sent = await post(k, path, headers);
        const validKey = name === 'cookie and a valid key';
        expect(sent.status, `${name} ${path}`).toBe(validKey ? 200 : 401);
        expect(sent.headers['set-cookie'], name).toBeUndefined();
        if (!validKey) expect(codeOf(sent.body)).toBe('UNAUTHENTICATED');
      }
    }
    expect(k.counts.sessionLookups).toBe(0);
  });

  it('never asks for a CSRF token on a method that changes data, with a cookie and no key', async () => {
    const k = await make();
    const { cookie } = k.signIn();
    for (const path of PATHS) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        const sent = await send(k, method, path, { headers: { cookie } });
        expect(sent.status, `${method} ${path}`).toBe(method === 'POST' ? 401 : 405);
        expect(codeOf(sent.body)).not.toBe('CSRF_INVALID');
      }
    }
    expect(k.counts.sessionLookups).toBe(0);
  });
});

describe('the switches apply from the next request (§3.3)', () => {
  it('reads the workspace switch on every request', async () => {
    const k = await make();
    const { token } = k.keys.add();
    expect((await post(k, '/mcp', bearer(token))).status).toBe(200);
    k.workspace.mcpEnabled = false;
    expect((await post(k, '/mcp', bearer(token))).status).toBe(403);
    expect((await post(k, '/mcp/readonly', bearer(token))).status).toBe(403);
    k.workspace.mcpEnabled = true;
    expect((await post(k, '/mcp', bearer(token))).status).toBe(200);
    expect(k.workspace.reads).toBe(4);
  });

  it('answers 401 from the next call once the key is revoked (E4)', async () => {
    const k = await make();
    const { token, key } = k.keys.add();
    expect((await post(k, '/mcp', bearer(token))).status).toBe(200);
    key.revoked = true;
    expect((await post(k, '/mcp', bearer(token))).status).toBe(401);
  });
});

describe('the neighbouring paths (AC-25)', () => {
  it('answers /mcpx, /mcp/ and /mcp/other with 404 and never reaches the route', async () => {
    const k = await make();
    const { token } = k.keys.add();
    for (const path of [
      '/mcpx',
      '/mcp/',
      '/mcp/other',
      '/mcp/readonly/',
      '/mcp/readonlyx',
      '/MCP',
    ]) {
      for (const method of ['GET', 'POST', 'DELETE'] as const) {
        const sent = await send(k, method, path, {
          headers: { ...(method === 'POST' ? JSON_HEADERS : {}), ...bearer(token) },
          body: method === 'POST' ? JSON.stringify(LIST) : undefined,
        });
        expect(sent.status, `${method} ${path}`).toBe(404);
        expect(codeOf(sent.body), `${method} ${path}`).toBe('NOT_FOUND');
      }
    }
    expect(k.workspace.reads).toBe(0);
  });
});

describe('every response', () => {
  it('has Cache-Control: no-store and an X-Request-Id, whichever check answered', async () => {
    const k = await make();
    const { token } = k.keys.add();
    const sent = [
      await post(k, '/mcp', bearer(token)),
      await post(k, '/mcp', {}),
      await send(k, 'GET', '/mcp'),
      await post(k, '/mcp', { origin: 'https://evil.example' }),
      await send(k, 'POST', '/mcp', { headers: { ...JSON_HEADERS, ...bearer(token) }, body: '{' }),
      await send(k, 'POST', '/mcp', {
        headers: { 'content-type': 'text/plain', ...bearer(token) },
        body: 'x',
      }),
    ];
    for (const one of sent) {
      expect(one.headers['cache-control']).toBe('no-store');
      expect(one.headers['x-request-id']).toEqual(expect.any(String));
    }
    k.workspace.mcpEnabled = false;
    const off = await post(k, '/mcp', bearer(token));
    expect(off.headers['cache-control']).toBe('no-store');
  });

  it('keeps the key, its hash and the request body out of the logs', async () => {
    const k = await make();
    const { token } = k.keys.add();
    await post(k, '/mcp', bearer(token), { ...LIST, params: { secretMarker: 'sm-12345' } });
    await post(k, '/mcp', bearer('sfc_wrong'));
    const text = k.logs.text();
    expect(text).not.toContain(token);
    expect(text).not.toContain(k.keys.hashOf(token));
    expect(text).not.toContain('sm-12345');
  });
});
