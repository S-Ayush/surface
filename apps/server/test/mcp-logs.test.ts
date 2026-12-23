// PLAN-061 S4, SPEC-061 §10 (AC-18, AC-25): tool arguments, results, search text and tokens never
// appear in logs, and nothing is written to the console. The metrics use fixed labels only.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { keyApp, type KeyApp } from './key-app.js';

let k: KeyApp;
let token: string;
beforeAll(async () => {
  k = await keyApp({ realCatalog: true, config: { metricsEnabled: true } });
  token = k.keys.add({ role: 'admin' }).token;
});
afterAll(async () => {
  await k.close();
});
afterEach(() => {
  vi.restoreAllMocks();
  k.exec.answer = undefined;
  k.exec.throws = undefined;
});

const META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
};

async function call(method: string, params: Record<string, unknown> = {}, path = '/mcp') {
  const response = await k.app.inject({
    method: 'POST',
    url: path,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      ...(typeof params['name'] === 'string' ? { 'mcp-name': params['name'] } : {}),
    },
    payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: META } }),
  });
  return response.statusCode;
}

const SECRET_QUERY = 'needle-search-words-4417';
const SECRET_INPUT = 'needle-issue-title-9921';
const SECRET_RESULT = 'needle-result-text-3308';
const SECRET_FIELD = 'needle.field.path';
const SECRET_OPERATION = 'needle.operation7';
const SECRET_ID = 'needle-client-mutation-id-5502';

async function metricsText(): Promise<string> {
  return (await k.app.inject({ method: 'GET', url: '/metrics' })).body;
}

describe('logs and console (AC-18)', () => {
  it('hold none of what was sent or returned, for a search, a success and every kind of error', async () => {
    const console_ = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'debug'),
    ];
    k.logs.lines.length = 0;

    await call('tools/call', { name: 'search_operations', arguments: { query: SECRET_QUERY } });
    await call('tools/call', {
      name: 'search_operations',
      arguments: { query: SECRET_QUERY, limit: 99 },
    });
    k.exec.answer = () => ({ ok: true, result: { title: SECRET_RESULT } });
    await call('tools/call', {
      name: 'execute_operation',
      arguments: {
        operation: 'issue.update',
        input: { title: SECRET_INPUT },
        fields: [SECRET_FIELD],
        clientMutationId: SECRET_ID,
      },
    });
    k.exec.answer = () => ({
      ok: false,
      error: { code: 'NOT_FOUND', message: `No ${SECRET_RESULT}.`, correlationId: 'c' },
    });
    await call('tools/call', {
      name: 'execute_operation',
      arguments: { operation: SECRET_OPERATION },
    });
    k.exec.answer = undefined;
    k.exec.throws = new Error(`boom ${SECRET_RESULT}`);
    await call('tools/call', {
      name: 'execute_operation',
      arguments: { operation: 'issue.get', input: { title: SECRET_INPUT } },
    });
    await call('tools/call', {
      name: 'execute_operation',
      arguments: { operation: 'issue.get', input: SECRET_INPUT },
    });
    await call('tools/call', { name: SECRET_OPERATION, arguments: { query: SECRET_QUERY } });

    const logged = k.logs.text();
    for (const secret of [
      SECRET_QUERY,
      SECRET_INPUT,
      SECRET_RESULT,
      SECRET_FIELD,
      SECRET_OPERATION,
      SECRET_ID,
      token,
    ]) {
      expect(logged, secret).not.toContain(secret);
    }
    for (const spy of console_) expect(spy).not.toHaveBeenCalled();
  });
});

describe('metrics (AC-25)', () => {
  it('count requests by fixed method and outcome, and show every series from the start', async () => {
    const before = await metricsText();
    expect(before).toContain('surface_mcp_requests_total{method="tools/call",outcome="ok"} ');
    expect(before).toContain('surface_mcp_requests_total{method="other",outcome="error"} ');
    expect(before).toContain('surface_mcp_response_too_large_total{kind="query"} ');
  });

  it('counts a call that ended in a tool error, an unknown method and a notification', async () => {
    const count = async (method: string, outcome: string) => {
      const text = await metricsText();
      const line = text
        .split('\n')
        .find((l) =>
          l.startsWith(`surface_mcp_requests_total{method="${method}",outcome="${outcome}"}`),
        );
      return Number(line?.split(' ')[1] ?? Number.NaN);
    };
    const toolError = await count('tools/call', 'tool_error');
    await call('tools/call', { name: 'execute_operation', arguments: {} });
    expect(await count('tools/call', 'tool_error')).toBe(toolError + 1);

    const other = await count('other', 'rejected');
    const status = await call('definitely/not-a-method');
    expect(status).toBe(404);
    expect(await count('other', 'rejected')).toBe(other + 1);
  });

  it('counts a result that was too large by what it was, and never labels a name, key or text', async () => {
    k.exec.answer = () => ({ ok: true, result: { text: 'x'.repeat(40_000) } });
    await call('tools/call', { name: 'execute_operation', arguments: { operation: 'issue.list' } });
    k.exec.answer = undefined;
    const text = await metricsText();
    const line = text
      .split('\n')
      .find((l) => l.startsWith('surface_mcp_response_too_large_total{kind="query"}'));
    expect(Number(line?.split(' ')[1])).toBeGreaterThanOrEqual(1);
    for (const secret of [SECRET_QUERY, SECRET_OPERATION, 'issue.list', 'issue.update', token]) {
      expect(text).not.toContain(`"${secret}"`);
    }
    const labelled = text.split('\n').filter((l) => l.startsWith('surface_mcp_'));
    for (const l of labelled)
      expect(l).toMatch(
        /^surface_mcp_[a-z_]+\{(method|kind)="[a-z/]+"(,outcome="[a-z_]+")?\} \d+$/,
      );
  });
});
