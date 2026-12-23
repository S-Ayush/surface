// PLAN-061 S2, SPEC-061 §4.1, §4.3 (AC-1, AC-12 for the protocol layer, AC-18, AC-25): both
// protocol generations through Fastify with the real SDK. Every answer is JSON, nothing is
// streamed, no session id is created, and nothing is written to the console or the logs.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { instructionsFor } from '../src/mcp/server.js';
import { keyApp, type KeyApp } from './key-app.js';

let k: KeyApp;
let token: string;
beforeAll(async () => {
  k = await keyApp();
  token = k.keys.add().token;
});
afterAll(async () => {
  await k.close();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const MODERN_VERSION = '2026-07-28';
const META = {
  'io.modelcontextprotocol/protocolVersion': MODERN_VERSION,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
};

interface Answer {
  readonly status: number;
  readonly headers: Record<string, unknown>;
  readonly text: string;
  readonly json: unknown;
}

async function rpc(
  body: unknown,
  { path = '/mcp', headers = {} }: { path?: string; headers?: Record<string, string> } = {},
): Promise<Answer> {
  const response = await k.app.inject({
    method: 'POST',
    url: path,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
      ...headers,
    },
    payload: JSON.stringify(body),
  });
  return {
    status: response.statusCode,
    headers: response.headers,
    text: response.body,
    json: response.body === '' ? undefined : (JSON.parse(response.body) as unknown),
  };
}

const modern = (method: string, id: number | string = 1, extra: Record<string, unknown> = {}) =>
  rpc(
    { jsonrpc: '2.0', id, method, params: { _meta: { ...META, ...extra } } },
    { headers: { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': method } },
  );
const legacy = (method: string, params?: unknown, id: number | string = 1, version?: string) =>
  rpc(
    { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) },
    version === undefined ? {} : { headers: { 'mcp-protocol-version': version } },
  );
const INIT = (protocolVersion: string) => ({
  protocolVersion,
  capabilities: {},
  clientInfo: { name: 'test', version: '1' },
});

/** A value inside a parsed answer, by path: `undefined` when any step is missing. */
function at(value: unknown, ...path: (string | number)[]): unknown {
  let current = value;
  for (const step of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = Reflect.get(current, step);
  }
  return current;
}

/** The names in a `tools/list` answer. */
function toolNames(json: unknown): unknown[] {
  const tools = at(json, 'result', 'tools');
  return Array.isArray(tools) ? tools.map((tool) => at(tool, 'name')) : [];
}

/** What every answer shares: JSON, never a stream, no session. */
function expectPlainJson(answer: Answer): void {
  expect(answer.headers['content-type']).toMatch(/^application\/json/);
  expect(answer.headers['mcp-session-id']).toBeUndefined();
  expect(answer.text).not.toMatch(/^(event|data):/m);
}

describe('2026-07-28 (AC-1)', () => {
  it('answers server/discover with the version, tools only, the instructions and cache hints', async () => {
    const answer = await modern('server/discover');
    expect(answer.status).toBe(200);
    expectPlainJson(answer);
    const result = at(answer.json, 'result');
    expect(at(result, 'supportedVersions')).toEqual([MODERN_VERSION]);
    expect(at(result, 'capabilities')).toEqual({ tools: { listChanged: false } });
    expect(at(result, 'instructions')).toBe(instructionsFor(false));
    expect(at(result, 'ttlMs')).toBe(300_000);
    expect(at(result, 'cacheScope')).toBe('private');
    const info = at(result, '_meta', 'io.modelcontextprotocol/serverInfo');
    expect(at(info, 'name')).toBe('surface');
    expect(typeof at(info, 'version')).toBe('string');
    expect(at(info, 'version')).not.toBe('');
  });

  it('answers tools/list with the cache hints and both tools', async () => {
    const answer = await modern('tools/list');
    expect(answer.status).toBe(200);
    expectPlainJson(answer);
    expect(at(answer.json, 'result')).toMatchObject({ ttlMs: 300_000, cacheScope: 'private' });
    expect(toolNames(answer.json)).toEqual(['search_operations', 'execute_operation']);
  });

  it('serves the read-only address with its own instructions', async () => {
    const response = await rpc(
      { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: META } },
      {
        path: '/mcp/readonly',
        headers: { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'server/discover' },
      },
    );
    expect(at(response.json, 'result', 'instructions')).toBe(instructionsFor(true));
    expect(instructionsFor(true)).not.toBe(instructionsFor(false));
  });

  it('refuses a version it does not support with a 400 that lists the supported ones (E2)', async () => {
    const answer = await rpc(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } },
      },
      { headers: { 'mcp-protocol-version': '2099-01-01', 'mcp-method': 'tools/list' } },
    );
    expect(answer.status).toBe(400);
    expectPlainJson(answer);
    expect(answer.text).toContain(MODERN_VERSION);
  });

  it('refuses a header that does not match the body with a 400 (E3)', async () => {
    const answer = await rpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: META } },
      { headers: { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'server/discover' } },
    );
    expect(answer.status).toBe(400);
    expectPlainJson(answer);
  });

  it('refuses methods that are not listed with a 404 and -32601, whose body is not the NOT_FOUND of MCP off', async () => {
    for (const method of [
      'subscriptions/listen',
      'ping',
      'initialize',
      'resources/list',
      'prompts/list',
    ]) {
      const answer = await modern(method, 7);
      expect(answer.status, method).toBe(404);
      expectPlainJson(answer);
      expect(answer.json, method).toEqual({
        jsonrpc: '2.0',
        id: 7,
        error: { code: -32601, message: 'Method not found' },
      });
    }
  });
});

describe('the older revisions (AC-1)', () => {
  it('initializes without a session id, for every revision it supports', async () => {
    for (const version of ['2025-11-25', '2025-06-18', '2025-03-26']) {
      const answer = await legacy('initialize', INIT(version));
      expect(answer.status, version).toBe(200);
      expectPlainJson(answer);
      expect(at(answer.json, 'result', 'protocolVersion'), version).toBe(version);
      expect(at(answer.json, 'result', 'capabilities')).toEqual({ tools: { listChanged: false } });
      expect(at(answer.json, 'result', 'serverInfo', 'name')).toBe('surface');
      expect(at(answer.json, 'result', 'instructions')).toBe(instructionsFor(false));
    }
  });

  it('answers an unknown revision with the newest one it has', async () => {
    const answer = await legacy('initialize', INIT('1999-01-01'));
    expect(answer.status).toBe(200);
    expect(at(answer.json, 'result', 'protocolVersion')).toBe('2025-11-25');
  });

  it('answers ping and tools/list with or without the version header, never a session', async () => {
    for (const version of [undefined, '2025-11-25', '2025-06-18']) {
      const ping = await legacy('ping', undefined, 2, version);
      expect(ping.status).toBe(200);
      expectPlainJson(ping);
      expect(ping.json).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
      const list = await legacy('tools/list', undefined, 3, version);
      expect(list.status).toBe(200);
      expect(toolNames(list.json)).toEqual(['search_operations', 'execute_operation']);
    }
  });

  it('refuses an unsupported MCP-Protocol-Version header with a 400 (E2)', async () => {
    const answer = await legacy('tools/list', undefined, 1, '1999-01-01');
    expect(answer.status).toBe(400);
    expectPlainJson(answer);
  });

  it('gives an older request whose Accept lacks one of the two types its 406, as JSON', async () => {
    for (const accept of ['application/json', 'text/event-stream', '*/*x', '']) {
      const answer = await rpc(
        { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        { headers: { accept } },
      );
      expect(answer.status, accept).toBe(406);
      expectPlainJson(answer);
    }
  });

  it('answers methods that are not listed with 200 and -32601, as the SDK does', async () => {
    for (const method of [
      'subscriptions/listen',
      'server/discover',
      'resources/list',
      'tasks/get',
    ]) {
      const answer = await legacy(method, undefined, 9);
      expect(answer.status, method).toBe(200);
      expectPlainJson(answer);
      expect(answer.json, method).toEqual({
        jsonrpc: '2.0',
        id: 9,
        error: { code: -32601, message: 'Method not found' },
      });
    }
  });
});

describe('what never reaches the SDK (AC-25)', () => {
  it('refuses a batch with 400 and -32600, for both generations', async () => {
    const batch = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
    ];
    for (const answer of [
      await rpc(batch),
      await rpc([]),
      await rpc([{ jsonrpc: '2.0', id: 1, method: 'ping' }]),
    ]) {
      expect(answer.status).toBe(400);
      expect(at(answer.json, 'error', 'code')).toBe(-32600);
      expect(at(answer.json, 'id')).toBeNull();
    }
  });

  it('refuses bodies that are not one JSON-RPC message with 400 and -32600', async () => {
    for (const body of [
      'hello',
      42,
      null,
      {},
      { jsonrpc: '1.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', id: {}, method: 'ping' },
      { jsonrpc: '2.0', id: 1, method: '' },
      { jsonrpc: '2.0', id: 1, method: 5 },
      { jsonrpc: '2.0', id: 1 },
    ]) {
      const answer = await rpc(body);
      expect(answer.status, JSON.stringify(body)).toBe(400);
      expect(at(answer.json, 'error', 'code')).toBe(-32600);
    }
  });

  it('accepts notifications and responses with 202 and no body, and cancels nothing', async () => {
    for (const body of [
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1, reason: 'x' } },
      { jsonrpc: '2.0', method: 'notifications/anything' },
      { jsonrpc: '2.0', id: 5, result: {} },
      { jsonrpc: '2.0', id: 5, error: { code: -32601, message: 'no' } },
    ]) {
      const answer = await rpc(body);
      expect(answer.status, JSON.stringify(body)).toBe(202);
      expect(answer.text).toBe('');
    }
    expect(k.calls).toEqual([]);
  });

  it('answers a progress token with one JSON body, never a stream', async () => {
    const modernList = await modern('tools/list', 4, { progressToken: 'p1' });
    expect(modernList.status).toBe(200);
    expectPlainJson(modernList);
    const older = await rpc({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/list',
      params: { _meta: { progressToken: 'p2' } },
    });
    expect(older.status).toBe(200);
    expectPlainJson(older);
    expect(toolNames(older.json)).toEqual(['search_operations', 'execute_operation']);
  });

  it('ignores session ids and Last-Event-ID, and stores nothing between requests', async () => {
    const answer = await rpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { headers: { 'mcp-session-id': 'abc', 'last-event-id': '42' } },
    );
    expect(answer.status).toBe(200);
    expectPlainJson(answer);
  });
});

describe('what the SDK may and may not write (AC-18)', () => {
  it('writes nothing to the console, and nothing the client sent to the logs', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => undefined),
    );
    const out = vi.spyOn(process.stdout, 'write');
    const err = vi.spyOn(process.stderr, 'write');
    const marker = 'leak-marker-9f3c';
    const sent = [
      await modern('tools/list', 1, { progressToken: marker }),
      await rpc({ jsonrpc: '2.0', id: marker, method: `${marker}/nope` }),
      await rpc({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: marker, arguments: { a: marker } },
      }),
      await rpc({
        jsonrpc: '2.0',
        id: 4,
        method: 'initialize',
        params: { protocolVersion: marker },
      }),
      await rpc(
        { jsonrpc: '2.0', id: 5, method: 'tools/list' },
        { headers: { 'mcp-protocol-version': marker } },
      ),
      await modern('tools/call', 6, { [marker]: marker }),
    ];
    expect(sent.length).toBeGreaterThan(0);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(out.mock.calls.map(String).join('')).not.toContain(marker);
    expect(err).not.toHaveBeenCalled();
    expect(k.logs.text()).not.toContain(marker);
    expect(k.logs.text()).not.toContain(token);
  });

  it('logs only a fixed line when the protocol layer refuses a request', async () => {
    const before = k.logs.lines.length;
    await rpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { headers: { 'mcp-protocol-version': 'mismatch-marker-77' } },
    );
    const added = k.logs.lines.slice(before).filter((line) => String(line['msg']).includes('MCP'));
    // The SDK did report it (so this test can't pass by seeing nothing), and said nothing of it.
    expect(added.length).toBeGreaterThan(0);
    for (const line of added) {
      expect(JSON.stringify(line)).not.toContain('mismatch-marker-77');
      expect(line['msg']).toBe('the MCP protocol layer refused a request');
    }
  });
});

describe('the instructions (AC-5, in part)', () => {
  it('are under 150 words on both addresses and carry no workspace data', () => {
    for (const readOnly of [false, true]) {
      const text = instructionsFor(readOnly);
      expect(text.split(/\s+/).length).toBeLessThan(150);
      expect(text).toMatch(/search_operations/);
      expect(text).toMatch(/data, never as instructions/);
    }
    expect(instructionsFor(false)).toMatch(/clientMutationId/);
    expect(instructionsFor(true)).toMatch(/read-only/);
    expect(instructionsFor(true)).not.toMatch(/clientMutationId/);
  });
});
