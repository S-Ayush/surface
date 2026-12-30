// PLAN-061 S4, SPEC-061 §4.5 (AC-1, AC-6, AC-12, AC-14 for the tool, AC-23 for execute): the
// `execute_operation` tool through `/mcp` and `/mcp/readonly` with the real SDK. The executor is
// a stub that records what reached it: there is no database.
import { getTableColumns } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ExecuteResult } from '../src/executor/execute.js';
import { comments } from '../src/db/schema/comments.js';
import { issueHistory } from '../src/db/schema/issues.js';
import { keyApp, type KeyApp } from './key-app.js';

let k: KeyApp;
let token: string;
beforeAll(async () => {
  k = await keyApp({ realCatalog: true });
  token = k.keys.add({ role: 'admin' }).token;
});
afterAll(async () => {
  await k.close();
});
beforeEach(() => {
  k.calls.length = 0;
  k.executions.length = 0;
  k.exec.answer = undefined;
  k.exec.throws = undefined;
  k.queryLimit.denyForSeconds = undefined;
  k.logs.lines.length = 0;
});

const META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
};

function at(value: unknown, ...path: (string | number)[]): unknown {
  let current = value;
  for (const step of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = Reflect.get(current, step);
  }
  return current;
}

async function rpc(
  method: string,
  params: Record<string, unknown>,
  { path = '/mcp', bearer = token }: { path?: string; bearer?: string } = {},
): Promise<{ status: number; json: unknown }> {
  const response = await k.app.inject({
    method: 'POST',
    url: path,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${bearer}`,
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      ...(typeof params['name'] === 'string' ? { 'mcp-name': params['name'] } : {}),
    },
    payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: META } }),
  });
  return { status: response.statusCode, json: JSON.parse(response.body) as unknown };
}

async function execute(
  args: unknown,
  options?: { path?: string; bearer?: string },
): Promise<{ body: unknown; isError: boolean; text: string }> {
  const { json } = await rpc('tools/call', { name: 'execute_operation', arguments: args }, options);
  const text = at(json, 'result', 'content', 0, 'text');
  if (typeof text !== 'string') throw new Error(`no text in ${JSON.stringify(json)}`);
  return {
    body: JSON.parse(text) as unknown,
    isError: at(json, 'result', 'isError') === true,
    text,
  };
}

describe('tools/list', () => {
  it('lists both tools, with the annotations of §4.5 on /mcp', async () => {
    const { json } = await rpc('tools/list', {});
    const tools = at(json, 'result', 'tools');
    if (!Array.isArray(tools)) throw new Error('no tools');
    expect(tools.map((t) => at(t, 'name'))).toEqual(['search_operations', 'execute_operation']);
    expect(at(tools[1], 'annotations')).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    });
    const props = Object.keys(at(tools[1], 'inputSchema', 'properties') as object).sort();
    expect(props).toEqual(['clientMutationId', 'fields', 'input', 'maxKb', 'operation']);
    expect(at(tools[1], 'inputSchema', 'required')).toEqual(['operation']);
  });

  it('has no clientMutationId and read-only annotations on /mcp/readonly', async () => {
    const { json } = await rpc('tools/list', {}, { path: '/mcp/readonly' });
    const tool = at(json, 'result', 'tools', 1);
    expect(at(tool, 'name')).toBe('execute_operation');
    expect(at(tool, 'annotations')).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    });
    const props = Object.keys(at(tool, 'inputSchema', 'properties') as object).sort();
    expect(props).toEqual(['fields', 'input', 'maxKb', 'operation']);
  });
});

describe('one call reaches the executor once, unchanged (AC-6)', () => {
  it('passes the operation, input, fields and clientMutationId, with the actor kind mcp', async () => {
    const input = { issue: 'ENG-1', title: 'New title' };
    const { body, isError } = await execute({
      operation: 'issue.update',
      input,
      fields: ['title', 'status.name'],
      clientMutationId: 'f6a4e9c0-0000-4000-8000-000000000001',
    });
    expect(isError).toBe(false);
    expect(body).toEqual({ ok: true, result: { calledBy: 'mcp' } });
    expect(k.calls).toHaveLength(1);
    expect(k.calls[0]).toMatchObject({ name: 'issue.update', kind: 'mcp' });
    expect(k.executions[0]).toMatchObject({
      name: 'issue.update',
      input,
      options: {
        fields: ['title', 'status.name'],
        clientMutationId: 'f6a4e9c0-0000-4000-8000-000000000001',
      },
    });
    expect(k.executions[0]?.options?.correlationId).toBeTypeOf('string');
  });

  it('defaults input to an empty object and sends no options that were not given', async () => {
    await execute({ operation: 'workspace.get' });
    expect(k.executions[0]).toMatchObject({ name: 'workspace.get', input: {} });
    // `ip` goes with every call, for the audit log (SPEC-071 §4.4).
    expect(Object.keys(k.executions[0]?.options ?? {})).toEqual(['correlationId', 'ip']);
  });

  it('marks the actor read-only on /mcp/readonly, from the address alone', async () => {
    await execute({ operation: 'issue.get', input: { issue: 'ENG-1' } }, { path: '/mcp/readonly' });
    expect(k.calls[0]).toMatchObject({ kind: 'mcp' });
    expect(k.executions[0]?.readOnly).toBe(true);
    await execute({ operation: 'issue.get', input: { issue: 'ENG-1' } });
    expect(k.executions[1]?.readOnly).toBeUndefined();
  });

  it('passes the executor’s success through with lastSyncId, deprecation and replayed', async () => {
    k.exec.answer = () => ({
      ok: true,
      result: { id: 'x' },
      lastSyncId: 42,
      deprecation: { replacedBy: 'issue.update' },
      replayed: true,
    });
    const { body } = await execute({ operation: 'issue.setTitle', input: {} });
    expect(body).toEqual({
      ok: true,
      result: { id: 'x' },
      lastSyncId: 42,
      deprecation: { replacedBy: 'issue.update' },
      replayed: true,
    });
  });
});

describe('errors (AC-12)', () => {
  it('sends an executor error as the tool’s result with isError, exactly SPEC-003’s shape', async () => {
    const error = {
      code: 'UNKNOWN_OPERATION' as const,
      message: 'There is no operation "issue.crate". Did you mean issue.create?',
      candidates: [{ id: 'issue.create', label: 'Create an issue' }],
      correlationId: 'abc',
    };
    k.exec.answer = (): ExecuteResult => ({ ok: false, error });
    const { body, isError } = await execute({ operation: 'issue.crate' });
    expect(isError).toBe(true);
    expect(body).toEqual({ ok: false, error });
  });

  it('keeps retryAfter on RATE_LIMITED', async () => {
    k.exec.answer = (): ExecuteResult => ({
      ok: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        retryAfter: 9,
        correlationId: 'c',
      },
    });
    const { body } = await execute({ operation: 'issue.get', input: { issue: 'ENG-1' } });
    expect(at(body, 'error', 'retryAfter')).toBe(9);
  });

  it('answers a protocol error, status 200, for a tool that does not exist', async () => {
    const { status, json } = await rpc('tools/call', { name: 'delete_everything', arguments: {} });
    expect(status).toBe(200);
    expect(at(json, 'error', 'code')).toBe(-32602);
  });

  it.each([
    ['no operation', {}],
    ['an empty operation', { operation: '' }],
    ['an extra field', { operation: 'issue.get', extra: 1 }],
    ['input as text that contains JSON', { operation: 'issue.get', input: '{"issue":"ENG-1"}' }],
    ['input as an array', { operation: 'issue.get', input: [] }],
    [
      'more than 50 fields',
      { operation: 'issue.get', fields: Array.from({ length: 51 }, (_, i) => `f${i}`) },
    ],
    ['an empty field', { operation: 'issue.get', fields: [''] }],
    ['an empty clientMutationId', { operation: 'issue.update', clientMutationId: '' }],
    [
      'a clientMutationId over 200 characters',
      { operation: 'issue.update', clientMutationId: 'a'.repeat(201) },
    ],
    ['maxKb 3', { operation: 'issue.get', maxKb: 3 }],
    ['maxKb 513', { operation: 'issue.get', maxKb: 513 }],
    ['a fractional maxKb', { operation: 'issue.get', maxKb: 24.5 }],
  ])('answers INVALID_INPUT with its issues for %s, and runs nothing', async (_label, args) => {
    const { body, isError } = await execute(args);
    expect(isError).toBe(true);
    expect(at(body, 'error', 'code')).toBe('INVALID_INPUT');
    expect(at(body, 'error', 'issues')).toBeInstanceOf(Array);
    expect(at(body, 'error', 'correlationId')).toBeTypeOf('string');
    expect(k.calls).toHaveLength(0);
  });

  it('tells a client who sent JSON as text to send an object', async () => {
    const { body } = await execute({ operation: 'issue.get', input: '{"issue":"ENG-1"}' });
    expect(JSON.stringify(at(body, 'error', 'issues'))).toContain('not as text that contains JSON');
  });

  it('refuses clientMutationId on the read-only address, where the tool has none', async () => {
    const { body, isError } = await execute(
      { operation: 'issue.get', clientMutationId: 'x' },
      { path: '/mcp/readonly' },
    );
    expect(isError).toBe(true);
    expect(at(body, 'error', 'code')).toBe('INVALID_INPUT');
    expect(k.calls).toHaveLength(0);
  });

  it('fits an argument error to maxKb too, even with 50 bad fields at 4 KB', async () => {
    const { text, body } = await execute({
      operation: 'issue.get',
      fields: Array.from({ length: 50 }, () => ''),
      maxKb: 4,
    });
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(4096);
    expect(at(body, 'error', 'code')).toBe('INVALID_INPUT');
  });

  it('never turns a saved change into an error when its answer cannot be sized', async () => {
    // A BigInt can't be written as JSON: sizing throws after the change was saved.
    k.exec.answer = () => ({ ok: true, result: { n: 10n }, lastSyncId: 3 });
    const change = await execute({ operation: 'issue.update', input: {} });
    expect(change.isError).toBe(false);
    expect(change.body).toMatchObject({ ok: true, resultOmitted: { reason: 'too_large' } });
    expect(k.logs.text()).toContain('execute_operation failed');
    // A query has nothing saved: it is an INTERNAL error, with a correlation id.
    const query = await execute({ operation: 'issue.get', input: { issue: 'ENG-1' } });
    expect(query.isError).toBe(true);
    expect(at(query.body, 'error', 'code')).toBe('INTERNAL');
  });

  it('answers INTERNAL with only a correlation id when the executor throws, and logs a fixed line', async () => {
    k.exec.throws = new Error('connection to db.internal:5432 refused, secret=hunter2');
    const { body, isError, text } = await execute({
      operation: 'issue.get',
      input: { issue: 'ENG-1' },
    });
    expect(isError).toBe(true);
    expect(at(body, 'error', 'code')).toBe('INTERNAL');
    expect(at(body, 'error', 'correlationId')).toBeTypeOf('string');
    expect(text).not.toMatch(/hunter2|db\.internal/);
    expect(k.logs.text()).not.toMatch(/hunter2|db\.internal/);
    expect(k.logs.text()).toContain('execute_operation failed');
  });
});

describe('the answer limit, through the tool (§4.6)', () => {
  const big = (kb: number) => 'x'.repeat(kb * 1024);

  it('turns a query that is too large into RESULT_TOO_LARGE, with the size and the limit', async () => {
    k.exec.answer = () => ({ ok: true, result: { text: big(40) } });
    const { body, isError } = await execute({ operation: 'issue.list', input: {} });
    expect(isError).toBe(true);
    expect(at(body, 'error', 'code')).toBe('RESULT_TOO_LARGE');
    expect(at(body, 'error', 'sizeKb')).toBe(41);
    expect(at(body, 'error', 'limitKb')).toBe(24);
    expect(at(body, 'error', 'message')).toContain('set maxKb to 41 or more');
  });

  it('returns the same query whole when maxKb allows it', async () => {
    k.exec.answer = () => ({ ok: true, result: { text: big(40) } });
    const { body, isError } = await execute({ operation: 'issue.list', input: {}, maxKb: 64 });
    expect(isError).toBe(false);
    expect(at(body, 'result', 'text')).toBe(big(40));
  });

  it('keeps a saved change ok: true when its result is too large, and runs it once', async () => {
    k.exec.answer = () => ({ ok: true, result: { text: big(40) }, lastSyncId: 7 });
    const { body, isError } = await execute({
      operation: 'issue.update',
      input: { issue: 'ENG-1', title: 'x' },
      clientMutationId: 'c-1',
    });
    expect(isError).toBe(false);
    expect(body).toMatchObject({
      ok: true,
      lastSyncId: 7,
      resultOmitted: { reason: 'too_large', sizeKb: 41 },
    });
    expect(at(body, 'result')).toBeUndefined();
    expect(k.calls).toHaveLength(1);
  });

  it('applies the new call’s maxKb to a replay (AC-14)', async () => {
    k.exec.answer = () => ({ ok: true, result: { text: big(20) }, lastSyncId: 7, replayed: true });
    const small = await execute({
      operation: 'issue.update',
      input: {},
      maxKb: 4,
      clientMutationId: 'c-1',
    });
    expect(small.body).toMatchObject({
      ok: true,
      replayed: true,
      resultOmitted: { reason: 'too_large' },
    });
    const large = await execute({
      operation: 'issue.update',
      input: {},
      maxKb: 24,
      clientMutationId: 'c-1',
    });
    expect(at(large.body, 'result', 'text')).toBe(big(20));
  });

  it('passes skipped through, and cuts a long list with exact totals (E20)', async () => {
    const skipped = Array.from({ length: 120 }, (_, i) => ({
      index: i,
      code: 'NOT_FOUND',
      message: 'm'.repeat(380),
      issue: `ENG-${i + 1}`,
    }));
    // `fields` names nothing of skipped: the executor still sends it, and MCP keeps it.
    k.exec.answer = () => ({ ok: true, result: { updated: 5, skipped }, lastSyncId: 4 });
    const { body } = await execute({
      operation: 'issue.update',
      input: {},
      fields: ['updated'],
    });
    const kept = at(body, 'result', 'skipped') as unknown[];
    expect(kept.length).toBeLessThan(120);
    expect(at(body, 'result', 'updated')).toBe(5);
    expect(at(body, 'result', 'skippedTotal')).toBe(120);
    expect(at(body, 'result', 'skippedOmitted')).toBe(120 - kept.length);
  });

  it('leaves a replay after access shrank as the executor sent it', async () => {
    const stored = {
      ok: true as const,
      resultOmitted: { reason: 'access_changed' as const, hint: 'h' },
      replayed: true as const,
    };
    k.exec.answer = () => stored;
    const { body } = await execute({
      operation: 'issue.update',
      input: {},
      clientMutationId: 'c-1',
    });
    expect(body).toEqual(stored);
  });
});

describe('attribution (AC-16)', () => {
  // The writes themselves are tested where they happen: `issue-history-writer.test.ts` (both key
  // kinds name the key) and `executor-stages.int.test.ts` (the event keeps kind mcp and the key id).
  it('stores the key’s id in history, and only the actor kind in comments (SPEC-060 §6.2)', () => {
    expect(Object.keys(getTableColumns(issueHistory))).toContain('apiKeyId');
    expect(Object.keys(getTableColumns(comments))).toContain('actorKind');
    expect(Object.keys(getTableColumns(comments)).some((name) => /key/i.test(name))).toBe(false);
  });

  it('gives the executor the actor kind mcp on both addresses, so every write is marked "via MCP"', async () => {
    await execute({ operation: 'issue.get', input: { issue: 'ENG-1' } });
    await execute({ operation: 'issue.get', input: { issue: 'ENG-1' } }, { path: '/mcp/readonly' });
    expect(k.calls.map((call) => call.kind)).toEqual(['mcp', 'mcp']);
  });
});
