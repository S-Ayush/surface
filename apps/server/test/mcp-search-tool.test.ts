// PLAN-061 S3, SPEC-061 §4.4, §4.5 (AC-7, AC-9, AC-17, AC-25, E15, E19): `search_operations`
// through `/mcp` and `/mcp/readonly` with the real SDK and the real registry. No database.
import { OPERATION_DOMAINS, registry } from '@surface/operations';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
  k.queryLimit.denyForSeconds = undefined;
  k.queryLimit.taken = 0;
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

async function call(
  method: string,
  params: Record<string, unknown>,
  { path = '/mcp', bearer = token }: { path?: string; bearer?: string } = {},
): Promise<unknown> {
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
    payload: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: { ...params, _meta: META },
    }),
  });
  return JSON.parse(response.body) as unknown;
}

/** The tool's one text block, parsed. */
async function search(
  args: unknown,
  options?: { path?: string; bearer?: string },
): Promise<{ body: unknown; isError: boolean }> {
  const json = await call('tools/call', { name: 'search_operations', arguments: args }, options);
  const text = at(json, 'result', 'content', 0, 'text');
  if (typeof text !== 'string') throw new Error(`no text in ${JSON.stringify(json)}`);
  return { body: JSON.parse(text) as unknown, isError: at(json, 'result', 'isError') === true };
}

function names(body: unknown): string[] {
  const list = at(body, 'operations');
  return Array.isArray(list) ? list.map((op) => String(at(op, 'name'))) : [];
}

describe('tools/list', () => {
  it('describes the search tool: real schema, read-only hint, and a small description', async () => {
    const json = await call('tools/list', {});
    const tools = at(json, 'result', 'tools');
    if (!Array.isArray(tools)) throw new Error('no tools');
    // `execute_operation` is the second tool; its own tests are in `mcp-execute.test.ts`.
    expect(tools.map((t) => at(t, 'name'))).toEqual(['search_operations', 'execute_operation']);
    const tool: unknown = tools[0];
    expect(at(tool, 'name')).toBe('search_operations');
    expect(at(tool, 'annotations')).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    const props = at(tool, 'inputSchema', 'properties');
    expect(Object.keys(props as object).sort()).toEqual(['domain', 'kind', 'limit', 'query']);
    expect(at(tool, 'inputSchema', 'required')).toEqual(['query']);
    // Roughly four characters a token: the search tool alone stays far below the 1,500 budget.
    expect(JSON.stringify(tool).length / 4).toBeLessThan(600);
  });

  it('offers only queries as a kind on the read-only address', async () => {
    const json = await call('tools/list', {}, { path: '/mcp/readonly' });
    const kind = at(json, 'result', 'tools', 0, 'inputSchema', 'properties', 'kind', 'enum');
    expect(kind).toEqual(['query']);
  });
});

describe('search_operations', () => {
  it('finds an operation by plain words and gives its schema and an example', async () => {
    const { body, isError } = await search({ query: 'assign an issue to someone', limit: 3 });
    expect(isError).toBe(false);
    expect(names(body)).toContain('issue.update');
    const first = at(body, 'operations', 0);
    expect(at(first, 'input')).toBeDefined();
    expect(at(first, 'description')).toBeTypeOf('string');
  });

  it('lists no internal or system-only operation, through the tool itself', async () => {
    const hidden = registry
      .list()
      .filter((op) => op.internal === true || op.systemOnly === true)
      .map((op) => op.name);
    expect(hidden.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    for (const domain of OPERATION_DOMAINS) {
      if (domain === 'debug') continue;
      for (const name of names((await search({ query: '', domain })).body)) seen.add(name);
    }
    for (const name of hidden) expect(seen.has(name), name).toBe(false);
  });

  it('lists the domains for an empty query and one domain with a domain', async () => {
    const all = await search({ query: '' });
    expect(Array.isArray(at(all.body, 'domains'))).toBe(true);
    const one = await search({ query: '', domain: 'cycle' });
    expect(names(one.body).length).toBeGreaterThan(0);
    expect(names(one.body).every((n) => n.startsWith('cycle.'))).toBe(true);
  });

  it('is not given operations a key without the permission cannot run (AC-7)', async () => {
    const narrow = k.keys.add({ role: 'admin', permissions: ['read'] }).token;
    const { body } = await search({ query: 'create an issue', limit: 10 }, { bearer: narrow });
    const found = names(body);
    expect(found).not.toContain('issue.create');
    const all = await search({ query: '', domain: 'issue' }, { bearer: narrow });
    expect(names(all.body).every((n) => !/\.(create|delete|update)$/.test(n))).toBe(true);
  });

  it('never lists a mutation on /mcp/readonly, whatever the key can do (E19)', async () => {
    const readonly = { path: '/mcp/readonly' };
    for (const query of ['create an issue', 'delete a project', 'comment on an issue']) {
      const { body } = await search({ query, limit: 10 }, readonly);
      const list = at(body, 'operations');
      if (!Array.isArray(list)) throw new Error('expected operations');
      expect(list.every((op) => at(op, 'kind') === 'query')).toBe(true);
    }
    const asked = await search({ query: 'create an issue', kind: 'mutation' }, readonly);
    expect(asked.isError).toBe(true);
    expect(at(asked.body, 'error', 'code')).toBe('INVALID_INPUT');
  });

  it('finds nothing for a create-only key on the read-only address', async () => {
    const createOnly = k.keys.add({ role: 'admin', permissions: ['create_issues'] }).token;
    const { body } = await search(
      { query: 'issue', limit: 10 },
      { path: '/mcp/readonly', bearer: createOnly },
    );
    expect(at(body, 'operations')).toEqual([]);
  });
});

describe('bad arguments', () => {
  it.each([
    ['an extra field', { query: 'x', extra: 1 }],
    ['no query', {}],
    ['a query over 200 characters', { query: 'a'.repeat(201) }],
    ['a limit of 0', { query: 'x', limit: 0 }],
    ['a limit over 10', { query: 'x', limit: 11 }],
    ['a fractional limit', { query: 'x', limit: 1.5 }],
    ['an unknown domain', { query: 'x', domain: 'nope' }],
    ['the debug domain', { query: 'x', domain: 'debug' }],
    ['a limit sent as text', { query: 'x', limit: '5' }],
  ])('answers INVALID_INPUT with the issues for %s, and runs nothing', async (_label, args) => {
    const { body, isError } = await search(args);
    expect(isError).toBe(true);
    // The limit is taken before the arguments are read, so a bad call costs one (E15).
    expect(k.queryLimit.taken).toBe(1);
    expect(at(body, 'error', 'code')).toBe('INVALID_INPUT');
    expect(at(body, 'error', 'correlationId')).toBeTypeOf('string');
    expect(k.calls).toHaveLength(0);
  });
});

describe('arguments that are not an object', () => {
  it('are refused by the protocol layer as invalid params, and take nothing from the limit', async () => {
    const json = await call('tools/call', {
      name: 'search_operations',
      arguments: '{"query":"x"}',
    });
    expect(at(json, 'error', 'code')).toBe(-32602);
    expect(k.queryLimit.taken).toBe(0);
  });
});

describe('the query rate limit (AC-17, E15)', () => {
  it('counts a search as a query, and answers RATE_LIMITED with retryAfter when it is used up', async () => {
    await search({ query: 'issue' });
    expect(k.queryLimit.taken).toBe(1);
    k.queryLimit.denyForSeconds = 7;
    const { body, isError } = await search({ query: 'issue' });
    expect(isError).toBe(true);
    expect(at(body, 'error', 'code')).toBe('RATE_LIMITED');
    expect(at(body, 'error', 'retryAfter')).toBe(7);
  });

  it('answers RATE_LIMITED, not INVALID_INPUT, for bad arguments when the limit is used up (E15)', async () => {
    k.queryLimit.denyForSeconds = 3;
    const { body } = await search({});
    expect(at(body, 'error', 'code')).toBe('RATE_LIMITED');
    expect(at(body, 'error', 'message')).toBe('Too many requests. Try again in 3 s.');
  });

  it('takes nothing from the limit for tools/list or server/discover (AC-25)', async () => {
    await call('tools/list', {});
    await call('server/discover', {});
    expect(k.queryLimit.taken).toBe(0);
  });
});

describe('a failure inside the tool', () => {
  it('answers INTERNAL with a correlation id, and logs a fixed line without the query', async () => {
    const secret = 'needle-query-text';
    const original = k.queryLimit;
    // The limiter throws. That is the only seam to make the handler's try block fail without a
    // database, so this proves the catch-all around everything in it, not each step separately.
    Object.defineProperty(k.queryLimit, 'denyForSeconds', {
      get() {
        throw new Error(`boom ${secret}`);
      },
      configurable: true,
    });
    try {
      const { body, isError } = await search({ query: secret });
      expect(isError).toBe(true);
      expect(at(body, 'error', 'code')).toBe('INTERNAL');
      expect(JSON.stringify(body)).not.toContain(secret);
      expect(JSON.stringify(k.logs.lines)).not.toContain(secret);
      expect(JSON.stringify(k.logs.lines)).toContain('search_operations failed');
    } finally {
      Object.defineProperty(original, 'denyForSeconds', {
        value: undefined,
        writable: true,
        configurable: true,
      });
    }
  });
});

describe('what is logged', () => {
  it('never holds the words that were searched for', async () => {
    await search({ query: 'a-very-particular-phrase' });
    expect(JSON.stringify(k.logs.lines)).not.toContain('a-very-particular-phrase');
  });
});
