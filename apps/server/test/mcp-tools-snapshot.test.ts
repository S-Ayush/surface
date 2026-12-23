// PLAN-061 S4, SPEC-061 §4.3, §4.5 (AC-5): each address has exactly two tools. A snapshot for each
// pins their names, schemas, descriptions and annotations, and the instructions. A change to any of
// them is a change to what every client's model reads, so it shows up in review.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { instructionsFor } from '../src/mcp/server.js';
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

async function toolsOf(path: string): Promise<unknown[]> {
  const response = await k.app.inject({
    method: 'POST',
    url: path,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': 'tools/list',
    },
    payload: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': {},
          'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
        },
      },
    }),
  });
  const tools: unknown = (JSON.parse(response.body) as { result?: { tools?: unknown } }).result
    ?.tools;
  if (!Array.isArray(tools)) throw new Error('no tools');
  return tools as unknown[];
}

/** About four characters a token, as the spec estimates. */
const tokens = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4);
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

describe.each([
  ['/mcp', false],
  ['/mcp/readonly', true],
])('%s', (path, readOnly) => {
  const file = path === '/mcp' ? 'mcp' : 'mcp-readonly';

  it('has exactly search_operations and execute_operation, pinned by a snapshot', async () => {
    const tools = await toolsOf(path);
    expect(tools.map((tool) => (tool as { name: string }).name)).toEqual([
      'search_operations',
      'execute_operation',
    ]);
    await expect(`${JSON.stringify(tools, null, 2)}\n`).toMatchFileSnapshot(
      `__snapshots__/${file}-tools.json`,
    );
  });

  it('lists tools in under 1,500 estimated tokens', async () => {
    expect(tokens(await toolsOf(path))).toBeLessThan(1500);
  });

  it('has pinned instructions, under 150 words, and no workspace data', async () => {
    const text = instructionsFor(readOnly);
    expect(words(text)).toBeLessThan(150);
    await expect(`${text}\n`).toMatchFileSnapshot(`__snapshots__/${file}-instructions.txt`);
    // Nothing that came from the workspace: no key, no id, no address.
    expect(text).not.toMatch(/https?:\/\/|[0-9a-f]{8}-[0-9a-f]{4}|sfc_/);
  });
});
